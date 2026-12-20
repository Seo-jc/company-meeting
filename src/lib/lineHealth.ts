/**
 * Who is slow? — and whose screen is on? Pure logic (no timers, no WebRTC objects) so it can be tested on its own.
 *
 * One PC alone cannot tell whose internet is slow: a bad connection looks the same from both ends. So every
 * participant tells the others how its own connections look (PeerReport, a few bytes every few seconds, straight
 * from PC to PC), and everyone works out the same answer: a person is slow when ALL of their connections are bad.
 */

/** 0 = good, 1 = fair, 2 = unstable, 3 = slow. */
export type LineLevel = 0 | 1 | 2 | 3;

/** What one participant tells the others. Numbers only — no names, addresses or content. */
export type PeerReport = {
  /** Number of the sender's current screen share (0 = not sharing). A later share has a higher number. */
  share: number;
  /** The sender's PC cannot keep up. */
  busy: boolean;
  /** The sender's own way to the meeting server is slow (null = not measured). */
  self: boolean | null;
  /** The sender's connections that are not good, by shortened participant id. */
  links: Record<string, LineLevel>;
  /** While sharing: who gets a smaller picture because the line is too narrow … */
  held: string[];
  /** … and who gets the full one. */
  full: string[];
};

/** Enough of a participant id to tell people in one meeting apart. */
export const shortId = (peerId: string): string => peerId.slice(0, 8);

// ---------------------------------------------------------------- one connection

const RTT_MS = [200, 400, 1000];
const LOSS = [0.02, 0.05, 0.15];

/** Level of one connection from one reading (about two seconds). */
export function lineLevel(rttMs: number | null, loss: number, answering: boolean): LineLevel {
  if (!answering) return 3;
  const rate = (v: number, steps: number[]) => steps.filter((s) => v > s).length;
  return Math.max(rttMs === null ? 0 : rate(rttMs, RTT_MS), rate(loss, LOSS)) as LineLevel;
}

/** Worse after two bad readings in a row, better after three good ones: a single hiccup does not move the bars. */
export class Steady {
  level: LineLevel = 0;
  private last: LineLevel[] = [];

  push(now: LineLevel): LineLevel {
    this.last = [...this.last, now].slice(-3);
    const worse = this.last.length >= 2 ? (Math.min(...this.last.slice(-2)) as LineLevel) : 0;
    if (worse > this.level) this.level = worse;
    else if (this.last.length === 3) this.level = Math.min(this.level, Math.max(...this.last)) as LineLevel;
    return this.level;
  }
}

/** Nothing at all for this long, over several looks = cut. A narrow line, or one blocked for a moment, lets something through. */
const CUT_MS = 6000;
const CUT_LOOKS = 3;
/** A look that came this late: the PC itself was stuck (or asleep), which says nothing about the line. */
const STUCK_MS = 1000;

/** Has a connection gone silent? Fed with counters that grow whenever anything arrives from the other side. */
export class Silence {
  private last: number[] | null = null;
  private heardAt = 0;
  private looks = 0;

  /** Returns true when something has arrived since the look before. Counters that start over are no arrival. */
  look(counters: number[], now: number, lateMs = 0): boolean {
    const heard = this.last === null || counters.some((v, i) => v > this.last![i]);
    this.last = counters;
    if (heard) {
      this.heardAt = now;
      this.looks = 0;
    } else {
      this.looks++;
      if (lateMs > STUCK_MS) this.heardAt += lateMs;
    }
    return heard;
  }

  /** Nothing new at the last look: worth looking more often. */
  get quiet(): boolean {
    return this.looks > 0;
  }

  /** When something last arrived. */
  get since(): number {
    return this.heardAt;
  }

  cut(now: number): boolean {
    return this.looks >= CUT_LOOKS && now - this.heardAt >= CUT_MS;
  }
}

// ---------------------------------------------------------------- one person

export type LineCause =
  | 'ok'
  /** This person's internet. */
  | 'line'
  /** This person's PC cannot keep up (not the internet). */
  | 'pc'
  /** The connection is bad, but nothing shows which side. */
  | 'between'
  /** Nothing gets through to this person any more. */
  | 'cut'
  /** Nothing is known about this person right now (not connected yet, or my own internet is cut). */
  | 'unknown';

export type PersonState = { level: LineLevel; cause: LineCause };

/**
 * The state of everyone in the meeting, by shortened id. `reports` holds the latest report of each participant
 * (my own included); participants on an older version have none and are judged from what the others say.
 */
export function judgePeople(people: string[], reports: Map<string, PeerReport>): Map<string, PersonState> {
  /** The connection between two people: the worse of what both ends say; null = neither end reports. */
  const link = (a: string, b: string): LineLevel | null => {
    const ra = reports.get(a);
    const rb = reports.get(b);
    if (!ra && !rb) return null;
    const held = ra?.held.includes(b) || rb?.held.includes(a) ? 3 : 0;
    return Math.max(held, ra?.links[b] ?? 0, rb?.links[a] ?? 0) as LineLevel;
  };
  const out = new Map<string, PersonState>();

  if (people.length === 2) {
    // One connection only, so the bars alone cannot tell the sides apart. Each side's way to the meeting server can.
    const [a, b] = people;
    const level = link(a, b) ?? 0;
    const slowA = reports.get(a)?.self === true;
    const slowB = reports.get(b)?.self === true;
    const mine = (slow: boolean): PersonState =>
      level < 2 ? { level, cause: 'ok' } : slowA || slowB ? { level: slow ? level : 0, cause: slow ? 'line' : 'ok' } : { level, cause: 'between' };
    out.set(a, mine(slowA));
    out.set(b, mine(slowB));
  } else {
    for (const p of people) {
      const known = people
        .filter((q) => q !== p)
        .map((q) => ({ q, level: link(p, q) }))
        .filter((x): x is { q: string; level: LineLevel } => x.level !== null);
      const level = known.length === 0 ? 0 : (Math.min(...known.map((x) => x.level)) as LineLevel);
      // A single known connection is no proof against this person unless the other end is fine with someone else.
      const proof =
        known.length > 1 ||
        people.some((r) => r !== p && r !== known[0]?.q && (link(known[0]?.q ?? '', r) ?? 3) < 2);
      out.set(p, { level, cause: level < 2 ? 'ok' : proof ? 'line' : 'between' });
    }
    // A shared screen shows it directly: if one viewer gets the full picture and another cannot, it is that viewer's line.
    for (const [sharer, r] of reports) {
      if (!people.includes(sharer) || r.share === 0) continue;
      const held = r.held.filter((x) => people.includes(x));
      if (held.length === 0) continue;
      if (r.full.some((x) => people.includes(x))) {
        for (const h of held) out.set(h, { level: 3, cause: 'line' });
      } else if (held.length > 1 && held.length === people.length - 1) {
        // Nobody gets a good picture. (If only some are held back, the others may have the slow-paced full one.)
        out.set(sharer, { level: 3, cause: 'line' });
        for (const h of held) if (!reports.get(h)?.self) out.set(h, { level: 0, cause: 'ok' });
      }
    }
  }

  // Measured directly on that PC, and a busy PC also answers late — so it explains the bad connection too.
  for (const p of people) {
    if (reports.get(p)?.busy) out.set(p, { level: out.get(p)?.level ?? 0, cause: 'pc' });
  }
  return out;
}

// ---------------------------------------------------------------- one screen at a time

/**
 * Only one screen is shared at a time, and the latest one wins. Every share gets a number one higher than any seen
 * so far; whoever shares and hears of a higher number stops. Two people pressing at the same moment get the same
 * number — then the higher id wins, so exactly one of the two stays.
 */
export class ShareTurn {
  /** My share's number (0 = not sharing). */
  mine = 0;
  private highest = 0;
  /** Whose screen was already on when I started: their number may reach me only afterwards. */
  private replaced = new Set<string>();

  private myId: string;

  constructor(myId: string) {
    this.myId = myId;
  }

  /** I start sharing; `showing` = the people whose screen I can see right now. */
  start(showing: string[]): void {
    this.mine = ++this.highest;
    this.replaced = new Set(showing);
  }

  stop(): void {
    this.mine = 0;
    this.replaced.clear();
  }

  /** A participant's screen is gone: a screen from them after this is a new one. */
  gone(peerId: string): void {
    this.replaced.delete(peerId);
  }

  /** Someone reports their share number. Returns true when I have to stop because theirs is the later one. */
  heard(peerId: string, share: number): boolean {
    this.highest = Math.max(this.highest, share);
    if (share === 0) this.gone(peerId);
    if (this.mine === 0 || share === 0) return false;
    if (share < this.mine || (share === this.mine && peerId < this.myId)) return false;
    if (this.replaced.delete(peerId)) {
      // Their screen was on before mine, I just had not heard its number yet: mine is the later one. Only once per
      // person, or two people who each think so would outbid each other forever.
      this.mine = ++this.highest;
      return false;
    }
    return true;
  }
}

// ---------------------------------------------------------------- on the wire

/** Keep it tiny: it shares the line with the voice. */
export function packReport(r: PeerReport): string {
  return JSON.stringify({
    t: 'state',
    s: r.share || undefined,
    b: r.busy ? 1 : undefined,
    i: r.self === null ? undefined : r.self ? 1 : 0,
    l: Object.keys(r.links).length > 0 ? r.links : undefined,
    h: r.held.length > 0 ? r.held : undefined,
    f: r.full.length > 0 ? r.full : undefined,
  });
}

const ids = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.length <= 8).slice(0, 50) : [];

/** Null for anything that is not a report (a later version may send more; unknown parts are ignored). */
export function unpackReport(text: unknown): PeerReport | null {
  if (typeof text !== 'string' || text.length > 4000) return null;
  let m: Record<string, unknown>;
  try {
    m = JSON.parse(text) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (typeof m !== 'object' || m === null || m.t !== 'state') return null;
  const links: Record<string, LineLevel> = {};
  if (typeof m.l === 'object' && m.l !== null) {
    for (const [id, v] of Object.entries(m.l).slice(0, 50)) {
      if (id.length <= 8 && (v === 1 || v === 2 || v === 3)) links[id] = v;
    }
  }
  const share = typeof m.s === 'number' && Number.isSafeInteger(m.s) && m.s > 0 && m.s < 1e9 ? m.s : 0;
  return {
    share,
    busy: m.b === 1,
    self: m.i === 1 ? true : m.i === 0 ? false : null,
    links,
    held: ids(m.h),
    full: ids(m.f),
  };
}
