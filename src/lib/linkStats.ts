/**
 * Small readings of one peer connection's health, kept so that a failure report can say what the line
 * and the PC looked like BEFORE the connection died. Numbers only — no names, addresses or content.
 */

/** Raw counters of one connection at one moment. */
export type LinkCounters = {
  t: number;
  rttMs: number | null;
  /** Connectivity checks sent / answered on the active path. */
  asked: number;
  answered: number;
  /** Connectivity checks from the other side, and everything else that arrived from there. */
  asksIn: number;
  bytesIn: number;
  estKbps: number | null;
  screenBytesOut: number;
  screenBytesIn: number;
  framesEncoded: number;
  encodeSec: number;
  /** Voice packets that arrived / went missing on the way here. */
  voiceIn: number;
  voiceLost: number;
  codec: string | null;
  candidateTypes: string[];
};

/** One line of history, derived from two consecutive counters. */
export type LinkPoint = {
  t: number;
  rttMs: number | null;
  estKbps: number | null;
  outKbps: number;
  inKbps: number;
  encMs: number | null;
  /** How late this PC ran our timer — a direct sign of an overloaded PC. */
  lateMs: number;
  level: string;
};

type AnyStat = Record<string, unknown> & { id: string; type: string };

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

export async function readCounters(pc: RTCPeerConnection, t: number): Promise<LinkCounters> {
  const c: LinkCounters = {
    t,
    rttMs: null,
    asked: 0,
    answered: 0,
    asksIn: 0,
    bytesIn: 0,
    estKbps: null,
    screenBytesOut: 0,
    screenBytesIn: 0,
    framesEncoded: 0,
    encodeSec: 0,
    voiceIn: 0,
    voiceLost: 0,
    codec: null,
    candidateTypes: [],
  };
  const byId = new Map<string, AnyStat>();
  (await pc.getStats()).forEach((s) => byId.set(s.id, s as AnyStat));
  const types = new Set<string>();
  let selectedId: string | null = null;
  for (const s of byId.values()) {
    if (s.type === 'transport' && typeof s.selectedCandidatePairId === 'string') {
      selectedId = s.selectedCandidatePairId;
    }
    if (s.type === 'transport') c.bytesIn += num(s.bytesReceived);
  }
  for (const s of byId.values()) {
    if (s.type === 'local-candidate' || s.type === 'remote-candidate') {
      if (typeof s.candidateType === 'string') types.add(s.candidateType);
    } else if (s.type === 'candidate-pair' && s.id === selectedId) {
      if (typeof s.currentRoundTripTime === 'number') c.rttMs = Math.round(s.currentRoundTripTime * 1000);
      if (typeof s.availableOutgoingBitrate === 'number') c.estKbps = Math.round(s.availableOutgoingBitrate / 1000);
      c.asked = num(s.requestsSent);
      c.answered = num(s.responsesReceived);
      c.asksIn = num(s.requestsReceived);
    } else if (s.type === 'outbound-rtp' && s.kind === 'video') {
      c.screenBytesOut += num(s.bytesSent);
      c.framesEncoded += num(s.framesEncoded);
      c.encodeSec += num(s.totalEncodeTime);
      const codec = typeof s.codecId === 'string' ? byId.get(s.codecId) : undefined;
      if (typeof codec?.mimeType === 'string' && num(s.bytesSent) > 0) {
        c.codec = codec.mimeType.replace(/^video\//i, '');
      }
    } else if (s.type === 'inbound-rtp' && s.kind === 'video') {
      c.screenBytesIn += num(s.bytesReceived);
    } else if (s.type === 'inbound-rtp' && s.kind === 'audio') {
      c.voiceIn += num(s.packetsReceived);
      c.voiceLost += num(s.packetsLost);
    }
  }
  c.candidateTypes = Array.from(types);
  return c;
}

export function toPoint(
  prev: LinkCounters | null,
  cur: LinkCounters,
  lateMs: number,
  level: string
): LinkPoint {
  const sec = prev ? Math.max(0.001, (cur.t - prev.t) / 1000) : 1;
  // Counters restart when a share ends and a new one begins: never report a negative rate.
  const rate = (a: number, b: number) => Math.max(0, Math.round(((b - a) * 8) / sec / 1000));
  const frames = prev ? cur.framesEncoded - prev.framesEncoded : 0;
  return {
    t: cur.t,
    rttMs: cur.rttMs,
    estKbps: cur.estKbps,
    outKbps: prev ? rate(prev.screenBytesOut, cur.screenBytesOut) : 0,
    inKbps: prev ? rate(prev.screenBytesIn, cur.screenBytesIn) : 0,
    encMs: prev && frames > 0 ? Math.max(0, Math.round(((cur.encodeSec - prev.encodeSec) / frames) * 1000)) : null,
    lateMs: Math.max(0, Math.round(lateMs)),
    level,
  };
}

/** Best guess at why a connection died. Short codes: the server keeps at most 16 characters. */
export type FailureCause = 'narrow-uplink' | 'pc-busy' | 'own-network' | 'other-side' | 'unknown';

export type FailureFacts = {
  /** Readings made while the other side was still answering. */
  history: LinkPoint[];
  /** The worst lateness of our timer after the last of them. */
  lateMs: number;
  sharing: boolean;
  /** How many of this PC's connections died together, out of how many. */
  down: number;
  total: number;
};

const BUSY_LATE_MS = 1500;
const BUSY_ENCODE_MS = 400;
const NARROW_KBPS = 150;
const BUSY_BLIND_LATE_MS = 3000;
const BACKLOG_MS = 1500;

export function guessCause(f: FailureFacts): FailureCause {
  const h = f.history;
  if (h.length === 0) return 'unknown';
  const tail = h.slice(-8);
  const est = tail.map((p) => p.estKbps).filter((x): x is number => x !== null);
  const rtt = tail.map((p) => p.rttMs).filter((x): x is number => x !== null);
  const base = Math.min(...h.map((p) => p.rttMs ?? Infinity));
  const backlog = rtt.length > 0 && Math.max(...rtt) - base > BACKLOG_MS;
  const narrow = est.length > 0 && Math.min(...est) < NARROW_KBPS;
  const busy = tail.filter((p) => p.lateMs > BUSY_LATE_MS || (p.encMs ?? 0) > BUSY_ENCODE_MS).length >= 2;
  if (busy || f.lateMs > BUSY_BLIND_LATE_MS) return 'pc-busy';
  if (f.sharing && (narrow || backlog)) return 'narrow-uplink';
  if (f.total >= 2 && f.down >= f.total) return 'own-network';
  if (f.total >= 2) return 'other-side';
  return 'unknown';
}

const show = (v: number | null) => (v === null ? '-' : String(v));

/** One-line summary: first reading > ten seconds before > last reading. At most 300 characters are kept by the server. */
export function summarize(f: FailureFacts, codec: string | null): string {
  const h = f.history;
  const head = `down ${f.down}/${f.total} share=${f.sharing ? 'me' : 'no'} codec=${codec ?? '-'}`;
  if (h.length === 0) return head;
  const pick = [h[0], h[Math.max(0, h.length - 6)], h[h.length - 1]];
  const row = (k: keyof LinkPoint) => pick.map((p) => show(p[k] as number | null)).join('>');
  return (
    `${head} lvl=${pick.map((p) => p.level).join('>')} rtt ${row('rttMs')}ms est ${row('estKbps')}kbps ` +
    `out ${row('outKbps')} in ${row('inKbps')}kbps enc ${row('encMs')}ms late ${row('lateMs')}>${Math.round(f.lateMs)}ms`
  ).slice(0, 300);
}

/** The history as a few log lines (the server keeps 400 characters per line). */
export function historyLines(h: LinkPoint[], failedAt: number): string[] {
  const lines: string[] = [];
  for (let i = 0; i < h.length; i += 4) {
    lines.push(
      '[link] ' +
        h
          .slice(i, i + 4)
          .map(
            (p) =>
              `${Math.round((p.t - failedAt) / 1000)}s ${p.level} rtt${show(p.rttMs)} est${show(p.estKbps)} ` +
              `out${p.outKbps} in${p.inKbps} enc${show(p.encMs)} late${p.lateMs}`
          )
          .join(' | ')
    );
  }
  return lines;
}
