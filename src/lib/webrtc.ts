import { SignalingClient, type AnnotationBody } from './signaling';
import { describeError, sendBugReport } from './bugReporter';
import { getRecentLogs, type LogEntry } from './consoleBuffer';
import { ScreenGuard, type ScreenLevel } from './screenGuard';
import {
  guessCause,
  historyLines,
  readCounters,
  summarize,
  toPoint,
  type LinkCounters,
  type LinkPoint,
} from './linkStats';
import {
  judgePeople,
  lineLevel,
  packReport,
  shortId,
  ShareTurn,
  Silence,
  Steady,
  unpackReport,
  type LineLevel,
  type PeerReport,
  type PersonState,
} from './lineHealth';
import { pickT } from '../i18n';

const STR = {
  ko: {
    defaultParticipant: '참가자',
    connectionClosed: '연결이 종료되었습니다',
    fileAssemblyFailed: '파일 조립 실패',
    fileTooLarge: (maxMb: number) => `파일 크기가 너무 큽니다 (최대 ${maxMb} MB)`,
    noConnectedPeers: '연결된 참가자가 없습니다',
  },
  en: {
    defaultParticipant: 'Participant',
    connectionClosed: 'Connection closed',
    fileAssemblyFailed: 'Failed to assemble file',
    fileTooLarge: (maxMb: number) => `File is too large (max ${maxMb} MB)`,
    noConnectedPeers: 'No connected participants',
  },
};

const FALLBACK_ICE_SERVERS: RTCIceServer[] = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
];

export type RemotePeer = {
  peerId: string;
  displayName: string;
  stream: MediaStream;
  muted: boolean;
};

export type ChatMessage = {
  from: string;
  fromName: string;
  ts: number;
  text?: string;
  file?: ChatFile;
};

export type ChatFile = {
  id: string;
  name: string;
  size: number;
  mime: string;
  /** 0~100. Sender knows after their own send loop; receiver updates as bytes arrive. */
  progress: number;
  status: 'sending' | 'receiving' | 'done' | 'failed';
  /** Object URL valid for the lifetime of this session (revoked on leave). */
  blobUrl?: string;
  /** Human-readable reason populated when status === 'failed'. */
  failedReason?: string;
};

export type FileStartInfo = {
  id: string;
  from: string;
  fromName: string;
  name: string;
  size: number;
  mime: string;
};

/** Who gets a smaller (or no) picture of my screen right now. */
export type HeldBack = { small: string[]; paused: string[] };

/** What the people in the meeting should know about their connections (names, ready to be shown). */
export type MeetingLink = {
  /** I am cut off myself: my internet, or (with nobody else here) the way to the meeting server. */
  me: 'internet' | 'server' | null;
  /** Nothing gets through to these people; the connection is being repaired. */
  cut: string[];
  /** They were cut, and the server has dropped them meanwhile. They come back by themselves. */
  dropped: string[];
  /** They are in the meeting, but the connection with them is not up yet. */
  connecting: string[];
  /** Nobody else has been here so far. */
  alone: boolean;
};

type Callbacks = {
  onPeerUpdate: (peer: RemotePeer) => void;
  onPeerLeft: (peerId: string) => void;
  /** Someone turned their screen share off. */
  onScreenStop?: (peerId: string) => void;
  /** See MeetingLink. */
  onMeetingLink?: (link: MeetingLink) => void;
  onSync: (validPeerIds: string[]) => void;
  onChat: (msg: ChatMessage) => void;
  onAnnotation: (msg: { from: string; screenOwnerId: string; body: AnnotationBody }) => void;
  onFileStart: (info: FileStartInfo) => void;
  onFileProgress: (info: { id: string; received: number; size: number }) => void;
  onFileComplete: (info: { id: string; blobUrl: string }) => void;
  onFileFailed: (info: { id: string; reason: string }) => void;
  onRecording: (info: { from: string; active: boolean }) => void;
  /** My shared screen is being held back for some participants because the line is slow. */
  onScreenHeldBack?: (info: HeldBack) => void;
  /** How everyone's internet and PC are doing, by participant id (mine included). */
  onPeopleState?: (state: Map<string, PersonState>) => void;
  /** Someone else started sharing after me: only one screen is shared at a time, so mine has to stop. */
  onShareTaken?: (byName: string) => void;
};

type PeerState = {
  pc: RTCPeerConnection;
  polite: boolean;
  makingOffer: boolean;
  isSettingRemoteAnswerPending: boolean;
  // Auto-recovery tracking
  disconnectTimer: ReturnType<typeof setTimeout> | null;
  restartAttempts: number;
  closed: boolean;
  /** Delayed first restartIce() of the polite side (gives the impolite side a head start). */
  restartKickTimer: ReturnType<typeof setTimeout> | null;
  /** When the last restart attempt began (0 = none); used to coalesce duplicate triggers. */
  lastAttemptAt: number;
  /** When the current outage began (null = healthy); bounds the total retry time. */
  outageStartedAt: number | null;
  /** When the pc entered have-local-offer (null = not waiting for an answer). */
  localOfferSince: number | null;
  /** The 'webrtc-failed' report was already noted for this outage. */
  failureReported: boolean;
  /** When this connection stopped working (null while it works). */
  downSince: number | null;
  /** Health readings of this connection (see pollLinks). */
  link: LinkWatch;
  /** My shared screen on this connection (null = not sharing to this peer). */
  screen: ScreenSend | null;
  /** A share that was turned off but is still being taken off this connection (see dropScreen). */
  dropping: Promise<void> | null;
  /** Where my earlier shares were on this connection: the next one goes to a free one of them (see addScreen). */
  screenSlots: RTCRtpTransceiver[];
  /** The small "how am I doing" messages between the two PCs (see sendReports). */
  reports: RTCDataChannel | null;
  /** When this connection first worked (null = not yet). */
  connectedAt: number | null;
  health: { from: LinkCounters | null; steady: Steady };
  /** Has this connection gone silent? */
  silence: Silence;
};

type LinkWatch = {
  counters: LinkCounters | null;
  /** Counters at the previous history point, and the points themselves (oldest first). */
  historyFrom: LinkCounters | null;
  history: LinkPoint[];
  worstLateMs: number;
  answered: number;
  askedAtAnswer: number;
  answeredAt: number;
  bestRttMs: number | null;
};

type ScreenSend = {
  transceiver: RTCRtpTransceiver;
  sender: RTCRtpSender;
  guard: ScreenGuard;
  /** Data of this share has actually been sent on this connection. */
  sent: boolean;
  /** Until when this participant counts as "gets a smaller picture because of the line". */
  narrowUntil: number;
  applied: ScreenLevel | null;
  applying: boolean;
};

/** One connection outage, reported once for all participants it hit. */
type Outage = {
  startedAt: number;
  failed: Set<string>;
  recovered: Set<string>;
  /** Left the meeting before the connection came back. */
  gone: Set<string>;
  details: Record<string, unknown>;
  facts: { history: LinkPoint[]; lateMs: number; down: number; sharing: boolean; codec: string | null };
  logs: LogEntry[];
  timer: ReturnType<typeof setTimeout>;
};

type IncomingFile = {
  id: string;
  peerId: string;
  name: string;
  size: number;
  mime: string;
  chunks: ArrayBuffer[];
  received: number;
};

const FILE_CHUNK_SIZE = 16 * 1024;          // 16 KB per chunk
const FILE_BACKPRESSURE_LIMIT = 1024 * 1024; // pause sending when buffer > 1 MB
const FILE_MAX_SIZE = 200 * 1024 * 1024;    // 200 MB cap

// ---- Auto-recovery (ICE restart) tuning ----
// The polite side waits this long before its FIRST restartIce() so the impolite
// side usually restarts first and the two offers don't collide (Perfect
// Negotiation resolves a collision anyway; this just avoids needless churn).
const RESTART_POLITE_FIRST_DELAY_MS = 2000;
// Interval between retries: 6s, 9s, 13.5s, 20s, then capped at 30s.
const RESTART_RETRY_BASE_MS = 6000;
const RESTART_RETRY_GROWTH = 1.5;
const RESTART_RETRY_MAX_MS = 30000;
// Retries continue for as long as the signaling server still lists the peer
// (peer-left / sync remove it). This is only a runaway safety net.
const RESTART_GIVE_UP_MS = 5 * 60 * 1000;
// 'failed' arrives on both connectionState and iceConnectionState back to back;
// restart triggers closer together than this count as one attempt.
const RESTART_COALESCE_MS = 1500;
// An offer unanswered for this long is presumed lost (e.g. sent while the
// signaling socket was down — SignalingClient.send() drops silently then).
const STALE_LOCAL_OFFER_MS = 5000;

function restartRetryDelay(attempt: number): number {
  return Math.min(
    RESTART_RETRY_BASE_MS * RESTART_RETRY_GROWTH ** (attempt - 1),
    RESTART_RETRY_MAX_MS
  );
}

// Screen-share sending limits. Every participant gets their own copy of the shared screen (one
// connection per person), and the sharer's PC compresses each copy separately — a 1080p frame cost
// 60–90 ms of CPU each on an i3 office PC. Those bursts delayed the sharer's own voice by up to about
// a second. Three frames a second at full resolution keeps documents sharp and the voice steady.
const SCREEN_MAX_FPS = 3;
const SCREEN_MAX_BITRATE = 1_000_000; // bits per second, per participant
/** What each ScreenGuard level means for the encoder. */
const SCREEN_LEVELS: Record<ScreenLevel, { active: boolean; scale: number; fps: number; bitrate: number }> = {
  // While measuring, the browser tests the line up to about twice the rate cap: enough to tell a fast line from a
  // narrow one, without the burst itself clogging the narrow one.
  probe: { active: true, scale: 6, fps: SCREEN_MAX_FPS, bitrate: 300_000 },
  full: { active: true, scale: 1, fps: SCREEN_MAX_FPS, bitrate: SCREEN_MAX_BITRATE },
  calm: { active: true, scale: 1, fps: 1, bitrate: SCREEN_MAX_BITRATE },
  // Half size on a slow line: still readable, and small enough to leave room for the voice.
  low: { active: true, scale: 2, fps: 2, bitrate: 120_000 },
  min: { active: true, scale: 2, fps: 1, bitrate: 30_000 },
  test: { active: true, scale: 2, fps: 2, bitrate: 300_000 },
  paused: { active: false, scale: 2, fps: 1, bitrate: 30_000 },
};
// Link readings: often while sharing (the guard must act within a second), rarely otherwise.
const POLL_SHARING_MS = 400;
const POLL_IDLE_MS = 2000;
const POLL_GIVE_UP_MS = 5000;
const HISTORY_EVERY_MS = 2000;
const HISTORY_POINTS = 15;
const QUIET_MS = 4000;
const DROP_CHECK_MS = 50;
// How everyone is doing: a fresh look every two seconds; told to the others when it changes, otherwise now and then.
const HEALTH_EVERY_MS = 2000;
const REPORT_REPEAT_MS = 8000;
const REPORT_STALE_MS = 30000;
/** Both ends open this data channel by themselves under the same number; older versions simply do not have it. */
const REPORT_CHANNEL_ID = 77;
const NO_ANSWER_MS = 6000;
/** Connecting usually takes a moment only: say so when it takes longer. */
const CONNECTING_NOTICE_MS = 2000;
/** How long to tell that somebody was cut off and dropped by the server. */
const DROPPED_NOTICE_MS = 60000;
const NARROW_MEMORY_MS = 8000;
/** My PC counts as busy when its timers run this late (a hidden window's timers are up to a second late anyway) … */
const BUSY_LATE_MS = 500;
const BUSY_LATE_HIDDEN_MS = 1500;
/** … or when compressing one picture takes this long. */
const BUSY_ENCODE_MS = 250;
/** A screen from a participant on an older version that comes this long after connecting is a newly started one. */
const OLD_VERSION_NEW_SHARE_MS = 8000;
// A failure report waits this long for the connections to come back, so it can say whether they did.
const OUTAGE_REPORT_MS = 30000;
const OUTAGE_RESEND_MS = 65000; // past the reporter's one-minute throttle
const SENDER_TUNE_TRIES = 20;
const SENDER_TUNE_RETRY_MS = 300;

type SendParams = RTCRtpSendParameters & { degradationPreference?: string };
type ScreenEncoding = RTCRtpEncodingParameters & { scaleResolutionDownBy?: number };

function applyLevel(e: ScreenEncoding, level: ScreenLevel): void {
  const v = SCREEN_LEVELS[level];
  e.active = v.active;
  e.scaleResolutionDownBy = v.scale;
  e.maxFramerate = v.fps;
  e.maxBitrate = v.bitrate;
}

/**
 * Put AV1 first for a shared screen: for documents it needs about a fifth of the data and much less CPU time
 * than VP8. Every other codec stays in the list, so a participant without AV1 still gets VP8.
 */
function preferAv1(tr: RTCRtpTransceiver): void {
  try {
    const all = RTCRtpReceiver.getCapabilities('video')?.codecs ?? [];
    const av1 = all.filter((c) => /^video\/av1$/i.test(c.mimeType));
    if (av1.length === 0) return;
    tr.setCodecPreferences([...av1, ...all.filter((c) => !av1.includes(c))]);
  } catch (err) {
    console.warn('[webrtc] AV1 preference not applied', err);
  }
}
type SendEncoding = RTCRtpEncodingParameters & { priority?: string; networkPriority?: string };

/**
 * Apply encoder settings to a sender. Right after addTrack the encodings may not exist yet, so
 * retry briefly; give up quietly if the track has gone (sharing stopped / peer closed).
 * Returns whether the settings were applied.
 */
async function tuneSender(sender: RTCRtpSender, edit: (p: SendParams) => void): Promise<boolean> {
  for (let attempt = 0; attempt < SENDER_TUNE_TRIES; attempt++) {
    if (!sender.track) return false;
    try {
      const p = sender.getParameters() as SendParams;
      if (p.encodings && p.encodings.length > 0) {
        edit(p);
        await sender.setParameters(p);
        return true;
      }
    } catch (err) {
      if (attempt === SENDER_TUNE_TRIES - 1) console.warn('[webrtc] sender tuning failed', err);
    }
    await new Promise((r) => setTimeout(r, SENDER_TUNE_RETRY_MS));
  }
  return false;
}

function editForScreen(p: SendParams, level: ScreenLevel): void {
  for (const e of p.encodings) applyLevel(e, level);
  // When short of CPU, send fewer frames rather than blurrier text (the guard alone decides the size).
  p.degradationPreference = 'maintain-resolution';
}

function tuneScreenSender(sender: RTCRtpSender, level: ScreenLevel): Promise<boolean> {
  return tuneSender(sender, (p) => editForScreen(p, level));
}

function prioritizeVoice(sender: RTCRtpSender): void {
  void tuneSender(sender, (p) => {
    for (const e of p.encodings as SendEncoding[]) {
      e.priority = 'high';
      e.networkPriority = 'high';
    }
  });
}

/** History times relative to the moment the connection stopped working (the readings use the page clock). */
function rebase(history: LinkPoint[], downSince: number): LinkPoint[] {
  const zero = performance.now() - (Date.now() - downSince);
  return history.map((p) => ({ ...p, t: p.t - zero }));
}

export class MeshConnection {
  private states = new Map<string, PeerState>();
  private remoteStreams = new Map<string, MediaStream>();
  private displayNames = new Map<string, string>();
  private muteStates = new Map<string, boolean>();
  private currentMuted = false;
  // Active screen-share stream, kept so late-joining peers also receive it.
  private localScreenStream: MediaStream | null = null;
  private dataChannels = new Map<string, RTCDataChannel>();
  private incomingFiles = new Map<string, IncomingFile>();
  private peerActiveFile = new Map<string, string>(); // peerId -> file id currently being received
  private pollTimer: ReturnType<typeof setTimeout> | null = null;
  private closed = false;
  private heldBack = '';
  private turn: ShareTurn;
  /** The latest report of each participant, by shortened id. */
  private reports = new Map<string, { at: number; report: PeerReport }>();
  private healthAt = 0;
  private healthLateMs = 0;
  private busyReadings: boolean[] = [];
  private lastSent = '';
  private lastSentAt = 0;
  private peopleKey = '';
  private outage: Outage | null = null;
  /** Everyone else in the meeting according to the server, and since when (null = the server has not told yet). */
  private roster: Map<string, number> | null = null;
  private metSomeone = false;
  /** People nothing gets through to, until something arrives from them again (also while the connection is rebuilt). */
  private cut = new Set<string>();
  private dropped = new Map<string, { name: string; at: number }>();
  /** Still in the meeting, but reconnecting to them was given up: not "connecting" any more. */
  private givenUp = new Set<string>();
  private cutOff: MeetingLink['me'] = null;
  private linkKey = '';

  constructor(
    private localStream: MediaStream,
    private signaling: SignalingClient,
    private myId: string,
    _myName: string,
    private cb: Callbacks,
    private iceServers: RTCIceServer[] = FALLBACK_ICE_SERVERS
  ) {
    this.turn = new ShareTurn(this.myId);
    this.bindSignaling();
    this.schedulePoll();
    window.addEventListener('pagehide', this.onPageHide);
  }

  /** The app is being closed: a report still waiting for the outcome must go now. */
  private onPageHide = () => this.sendOutage('left at');

  private bindSignaling() {
    // When the signaling socket transparently reconnects (e.g. after an idle
    // drop on a corporate network), rebuild media paths to every peer via ICE
    // restart so audio/screen recover without the user having to rejoin.
    this.signaling.onReconnect(() => {
      // When our old socket closed, the server told everyone else `peer-left`,
      // so they have already torn down their side of each connection. Restarting
      // ICE on our stale PCs would offer old DTLS state to peers that now hold
      // fresh ones, and the handshake cannot line up — that is the reconnect
      // failure seen in the field. Drop ours instead: the `peers` reply to our
      // re-hello then rebuilds every connection through the normal join path,
      // the same one each participant takes on entering (screen share included,
      // via the late-joiner branch in createPc).
      console.log('[webrtc] signaling reconnected → rebuilding all peer connections');
      for (const peerId of Array.from(this.states.keys())) {
        this.closePeer(peerId);
      }
    });

    this.signaling.on('peers', (msg) => {
      console.log('[webrtc] received peers list:', msg.peers.map((p) => p.peerId)); // no names: log lines go into error reports
      // After a signaling reconnect every connection is rebuilt from this list: whoever is missing has left.
      for (const id of Array.from(this.outage?.failed ?? [])) {
        if (!msg.peers.some((p) => p.peerId === id)) this.noteGone(id);
      }
      for (const id of Array.from(this.cut)) {
        if (!msg.peers.some((p) => p.peerId === id)) this.cut.delete(id);
      }
      this.setRoster(msg.peers.map((p) => p.peerId));
      for (const p of msg.peers) {
        if (p.peerId !== this.myId && !this.states.has(p.peerId)) {
          this.displayNames.set(p.peerId, p.displayName);
          this.createPc(p.peerId);
          this.sendMuteStateTo(p.peerId);
        }
      }
      this.tellLink();
    });

    this.signaling.on('peer-joined', (msg) => {
      console.log('[webrtc] peer-joined:', msg.peerId);
      this.displayNames.set(msg.peerId, msg.displayName);
      this.sendMuteStateTo(msg.peerId);
      this.setRoster([...(this.roster?.keys() ?? []), msg.peerId]);
      // Back after being cut off: their connection is still being rebuilt.
      if (this.dropped.delete(msg.peerId)) this.cut.add(msg.peerId);
      // Or back after starting the app again.
      for (const [id, d] of this.dropped) if (d.name === msg.displayName) this.dropped.delete(id);
      this.tellLink();
      // Update peer UI if stream already created (race: offer arrived before peer-joined)
      const stream = this.remoteStreams.get(msg.peerId);
      if (stream) {
        this.cb.onPeerUpdate({
          peerId: msg.peerId,
          displayName: msg.displayName,
          stream,
          muted: this.muteStates.get(msg.peerId) ?? false,
        });
      }
    });

    this.signaling.on('peer-left', (msg) => {
      console.log('[webrtc] peer-left:', msg.peerId);
      this.leftRoster(msg.peerId);
      this.closePeer(msg.peerId);
      this.noteGone(msg.peerId);
      this.displayNames.delete(msg.peerId);
    });

    this.signaling.on('sync', (msg) => {
      console.log('[webrtc] sync received:', msg.peers.map((p) => p.peerId));
      const currentIds = msg.peers.map((p) => p.peerId);
      const currentIdsSet = new Set(currentIds);
      for (const id of Array.from(this.roster?.keys() ?? [])) {
        if (!currentIdsSet.has(id)) this.leftRoster(id);
      }
      // Remove peers no longer in server's list
      for (const peerId of Array.from(this.states.keys())) {
        if (!currentIdsSet.has(peerId)) {
          console.log('[webrtc] sync: removing stale peer', peerId);
          this.closePeer(peerId);
          this.noteGone(peerId);
        }
      }
      // Update display names
      for (const p of msg.peers) {
        if (p.peerId !== this.myId) {
          this.displayNames.set(p.peerId, p.displayName);
        }
      }
      this.setRoster(currentIds);
      // Force UI to drop any peer not in server's authoritative list
      this.cb.onSync(currentIds);
    });

    this.signaling.on('offer', async (msg) => {
      if (msg.to !== this.myId) return;
      let state = this.states.get(msg.from);
      if (!state) {
        this.createPc(msg.from);
        state = this.states.get(msg.from)!;
      }
      const { pc } = state;

      const readyForOffer =
        !state.makingOffer &&
        (pc.signalingState === 'stable' || state.isSettingRemoteAnswerPending);
      const offerCollision = !readyForOffer;

      if (!state.polite && offerCollision) {
        console.log('[webrtc] impolite peer ignoring offer from', msg.from);
        return;
      }

      try {
        console.log('[webrtc] applying offer from', msg.from, 'collision:', offerCollision);
        await pc.setRemoteDescription(msg.sdp);
        await pc.setLocalDescription();
        this.signaling.send({
          type: 'answer',
          from: this.myId,
          to: msg.from,
          sdp: pc.localDescription!,
        });
        console.log('[webrtc] sent answer to', msg.from);
        this.hideEndedScreens(msg.from, state);
      } catch (err) {
        console.error('[webrtc] offer handling error', err);
      }
    });

    this.signaling.on('answer', async (msg) => {
      if (msg.to !== this.myId) return;
      const state = this.states.get(msg.from);
      if (!state) return;
      try {
        console.log('[webrtc] applying answer from', msg.from);
        state.isSettingRemoteAnswerPending = true;
        await state.pc.setRemoteDescription(msg.sdp);
        this.hideEndedScreens(msg.from, state);
      } catch (err) {
        console.error('[webrtc] answer handling error', err);
      } finally {
        state.isSettingRemoteAnswerPending = false;
      }
    });

    this.signaling.on('ice', async (msg) => {
      if (msg.to !== this.myId) return;
      const state = this.states.get(msg.from);
      if (!state) return;
      try {
        await state.pc.addIceCandidate(msg.candidate);
      } catch {
        // ignore late candidates
      }
    });

    this.signaling.on('screen-stop', (msg) => {
      if (msg.to !== this.myId) return;
      console.log('[webrtc] screen-stop from', msg.from);
      this.turn.gone(msg.from);
      this.cb.onScreenStop?.(msg.from);
      const stream = this.remoteStreams.get(msg.from);
      if (stream) {
        for (const track of stream.getVideoTracks()) {
          stream.removeTrack(track);
        }
        this.cb.onPeerUpdate({
          peerId: msg.from,
          displayName: this.displayNames.get(msg.from) ?? pickT(STR).defaultParticipant,
          stream,
          muted: this.muteStates.get(msg.from) ?? false,
        });
      }
    });

    this.signaling.on('mute-state', (msg) => {
      if (msg.to !== this.myId) return;
      console.log('[webrtc] mute-state from', msg.from, 'muted:', msg.muted);
      this.muteStates.set(msg.from, msg.muted);
      const stream = this.remoteStreams.get(msg.from);
      if (stream) {
        this.cb.onPeerUpdate({
          peerId: msg.from,
          displayName: this.displayNames.get(msg.from) ?? pickT(STR).defaultParticipant,
          stream,
          muted: msg.muted,
        });
      }
    });

    this.signaling.on('chat', (msg) => {
      if (msg.from === this.myId) return;
      this.cb.onChat({
        from: msg.from,
        fromName: msg.fromName,
        text: msg.text,
        ts: msg.ts,
      });
    });

    this.signaling.on('annotation', (msg) => {
      if (msg.from === this.myId) return;
      this.cb.onAnnotation({
        from: msg.from,
        screenOwnerId: msg.screenOwnerId,
        body: msg.body,
      });
    });

    this.signaling.on('recording', (msg) => {
      if (msg.from === this.myId) return;
      this.cb.onRecording({ from: msg.from, active: msg.active });
    });
  }

  sendChat(text: string, myName: string) {
    this.signaling.send({
      type: 'chat',
      from: this.myId,
      fromName: myName,
      text,
      ts: Date.now(),
    });
  }

  /**
   * Relay a screen-annotation action to the room. `screenOwnerId` is the
   * peerId of whoever's shared screen the marks are drawn on (self or a
   * peer) — NOT necessarily the sender. The server re-broadcasts this to
   * every other participant verbatim; it does not echo it back to us, but
   * bindSignaling()'s 'annotation' handler guards against that anyway.
   * Throttling to stay under the server's 40 msg/s cap is the caller's job
   * (see src/lib/annotations.ts createThrottledSender).
   */
  sendAnnotation(screenOwnerId: string, body: AnnotationBody) {
    this.signaling.send({
      type: 'annotation',
      from: this.myId,
      screenOwnerId,
      body,
    });
  }

  /** Broadcasts "I started/stopped recording" so every participant sees a notice. */
  sendRecording(active: boolean) {
    this.signaling.send({
      type: 'recording',
      from: this.myId,
      active,
    });
  }

  async replaceAudioTrack(newTrack: MediaStreamTrack) {
    this.localStream = new MediaStream([
      newTrack,
      ...this.localStream.getVideoTracks(),
    ]);
    for (const [peerId, state] of this.states) {
      const senders = state.pc.getSenders();
      for (const sender of senders) {
        if (sender.track?.kind === 'audio') {
          try {
            await sender.replaceTrack(newTrack);
          } catch (err) {
            console.error('[webrtc] replaceTrack failed for', peerId, err);
          }
          break;
        }
      }
    }
  }

  private sendMuteStateTo(peerId: string) {
    this.signaling.send({
      type: 'mute-state',
      from: this.myId,
      to: peerId,
      muted: this.currentMuted,
    });
  }

  setMuted(muted: boolean) {
    this.currentMuted = muted;
    for (const peerId of this.states.keys()) {
      this.sendMuteStateTo(peerId);
    }
  }

  private createPc(peerId: string): RTCPeerConnection {
    const pc = new RTCPeerConnection({ iceServers: this.iceServers });
    const polite = this.myId < peerId;
    const state: PeerState = {
      pc,
      polite,
      makingOffer: false,
      isSettingRemoteAnswerPending: false,
      disconnectTimer: null,
      restartAttempts: 0,
      closed: false,
      restartKickTimer: null,
      lastAttemptAt: 0,
      outageStartedAt: null,
      localOfferSince: null,
      failureReported: false,
      downSince: null,
      link: {
        counters: null,
        historyFrom: null,
        history: [],
        worstLateMs: 0,
        answered: 0,
        askedAtAnswer: 0,
        answeredAt: performance.now(),
        bestRttMs: null,
      },
      screen: null,
      dropping: null,
      screenSlots: [],
      reports: null,
      connectedAt: null,
      health: { from: null, steady: new Steady() },
      silence: new Silence(),
    };
    this.states.set(peerId, state);
    this.givenUp.delete(peerId);
    console.log('[webrtc] created pc for', peerId, 'polite:', polite);

    // Only the impolite peer creates the data channel; polite peer receives it
    // via ondatachannel. This avoids both sides creating duplicates.
    if (!polite) {
      try {
        const dc = pc.createDataChannel('files', { ordered: true });
        this.setupDataChannel(dc, peerId);
      } catch (err) {
        console.warn('[webrtc] createDataChannel failed', peerId, err);
      }
    }
    pc.ondatachannel = (e) => {
      this.setupDataChannel(e.channel, peerId);
    };
    this.openReports(peerId, state);

    pc.onicecandidate = (e) => {
      if (e.candidate) {
        this.signaling.send({
          type: 'ice',
          from: this.myId,
          to: peerId,
          candidate: e.candidate.toJSON(),
        });
      }
    };

    pc.ontrack = (e) => {
      console.log('[webrtc] ontrack from', peerId, 'kind:', e.track.kind, 'id:', e.track.id);
      let stream = this.remoteStreams.get(peerId);
      if (!stream) {
        stream = new MediaStream();
        this.remoteStreams.set(peerId, stream);
      }
      if (!stream.getTracks().includes(e.track)) {
        stream.addTrack(e.track);
      }
      if (e.track.kind === 'video') this.oldVersionShares(peerId, state);

      e.track.addEventListener('ended', () => {
        console.log('[webrtc] track ended', peerId, e.track.kind);
        if (stream && stream.getTracks().includes(e.track)) {
          stream.removeTrack(e.track);
        }
        this.cb.onPeerUpdate({
          peerId,
          displayName: this.displayNames.get(peerId) ?? pickT(STR).defaultParticipant,
          stream: stream!,
          muted: this.muteStates.get(peerId) ?? false,
        });
      });

      this.cb.onPeerUpdate({
        peerId,
        displayName: this.displayNames.get(peerId) ?? pickT(STR).defaultParticipant,
        stream,
        muted: this.muteStates.get(peerId) ?? false,
      });
    };

    pc.onconnectionstatechange = () => {
      console.log('[webrtc] connection state', peerId, pc.connectionState);
      const st = this.states.get(peerId);
      if (!st) return;

      switch (pc.connectionState) {
        case 'connected':
          // Recovered (or first connect). Clear recovery state.
          if (st.disconnectTimer) {
            clearTimeout(st.disconnectTimer);
            st.disconnectTimer = null;
          }
          if (st.restartKickTimer) {
            clearTimeout(st.restartKickTimer);
            st.restartKickTimer = null;
          }
          st.connectedAt ??= performance.now();
          st.restartAttempts = 0;
          st.outageStartedAt = null;
          st.lastAttemptAt = 0;
          st.failureReported = false;
          st.downSince = null;
          this.noteRecovered(peerId);
          this.cut.delete(peerId);
          this.tellLink();
          break;

        case 'disconnected':
          st.downSince ??= Date.now();
          // Often a transient network blip — give it a few seconds to self-heal
          // before forcing an ICE restart.
          if (!st.disconnectTimer) {
            st.disconnectTimer = setTimeout(() => {
              st.disconnectTimer = null;
              const cs = st.pc.connectionState;
              if (cs !== 'connected' && cs !== 'closed') {
                this.attemptRestart(peerId);
              }
            }, 4000);
          }
          break;

        case 'failed':
          // Connection broke — try to recover via ICE restart instead of giving up.
          // Retries can now go on for minutes, so report once per outage, not once
          // per 'failed' transition (the server store is capped).
          st.downSince ??= Date.now();
          if (!st.failureReported) {
            st.failureReported = true;
            this.noteFailure(peerId, st);
          }
          this.attemptRestart(peerId);
          break;

        case 'closed':
          this.closePeer(peerId);
          break;
      }
    };

    // ICE-level monitoring as a second signal (some browsers fire this earlier).
    pc.oniceconnectionstatechange = () => {
      const st = this.states.get(peerId);
      if (!st) return;
      if (pc.iceConnectionState === 'failed') {
        console.log('[webrtc] ICE failed for', peerId, '→ attempting restart');
        this.attemptRestart(peerId);
      }
    };

    pc.onsignalingstatechange = () => {
      console.log('[webrtc] signaling state', peerId, pc.signalingState);
      // Remember when we started waiting for an answer, so a lost offer can be
      // told apart from one that is merely in flight (see kickIceRestart).
      state.localOfferSince = pc.signalingState === 'have-local-offer' ? Date.now() : null;
    };

    pc.onnegotiationneeded = async () => {
      try {
        console.log('[webrtc] negotiationneeded for', peerId);
        state.makingOffer = true;
        await pc.setLocalDescription();
        this.signaling.send({
          type: 'offer',
          from: this.myId,
          to: peerId,
          sdp: pc.localDescription!,
        });
        console.log('[webrtc] sent offer to', peerId);
      } catch (err) {
        console.error('[webrtc] negotiationneeded error', err);
      } finally {
        state.makingOffer = false;
      }
    };

    for (const track of this.localStream.getTracks()) {
      const sender = pc.addTrack(track, this.localStream);
      if (track.kind === 'audio') prioritizeVoice(sender);
    }

    // If a screen share is already in progress, send it to this (late-joining) peer too.
    if (this.localScreenStream) {
      const screenTrack = this.localScreenStream.getVideoTracks()[0];
      if (screenTrack) {
        try {
          this.addScreen(peerId, state, screenTrack, this.localScreenStream);
          console.log('[webrtc] added in-progress screen track to late joiner', peerId);
        } catch (err) {
          console.error('[webrtc] addTrack screen (late joiner) failed for', peerId, err);
        }
      }
    }

    return pc;
  }

  private setupDataChannel(dc: RTCDataChannel, peerId: string) {
    dc.binaryType = 'arraybuffer';
    this.dataChannels.set(peerId, dc);

    dc.onopen = () => {
      console.log('[dc] open with', peerId);
    };
    dc.onclose = () => {
      console.log('[dc] close with', peerId);
      this.dataChannels.delete(peerId);
      const activeFileId = this.peerActiveFile.get(peerId);
      if (activeFileId) {
        const incoming = this.incomingFiles.get(activeFileId);
        this.reportFileTransferFailure('receive-closed', undefined, incoming?.size, peerId);
        this.cb.onFileFailed({ id: activeFileId, reason: pickT(STR).connectionClosed });
        this.incomingFiles.delete(activeFileId);
        this.peerActiveFile.delete(peerId);
      }
    };
    dc.onerror = (e) => {
      console.warn('[dc] error', peerId, e);
    };
    dc.onmessage = (e) => {
      this.handleDataMessage(peerId, e.data);
    };
  }

  private handleDataMessage(peerId: string, data: ArrayBuffer | string) {
    if (typeof data === 'string') {
      let msg: { type?: string; id?: string; name?: string; size?: number; mime?: string };
      try {
        msg = JSON.parse(data);
      } catch {
        return;
      }
      if (
        msg.type === 'file-meta' &&
        msg.id &&
        msg.name &&
        typeof msg.size === 'number'
      ) {
        const fromName = this.displayNames.get(peerId) ?? pickT(STR).defaultParticipant;
        const mime = msg.mime || 'application/octet-stream';
        this.incomingFiles.set(msg.id, {
          id: msg.id,
          peerId,
          name: msg.name,
          size: msg.size,
          mime,
          chunks: [],
          received: 0,
        });
        this.peerActiveFile.set(peerId, msg.id);
        this.cb.onFileStart({
          id: msg.id,
          from: peerId,
          fromName,
          name: msg.name,
          size: msg.size,
          mime,
        });
      } else if (msg.type === 'file-end' && msg.id) {
        const state = this.incomingFiles.get(msg.id);
        if (state) {
          try {
            const blob = new Blob(state.chunks, { type: state.mime });
            const url = URL.createObjectURL(blob);
            this.cb.onFileComplete({ id: msg.id, blobUrl: url });
          } catch (err) {
            console.error('[dc] blob assembly failed', err);
            this.reportFileTransferFailure('receive-assemble', err, state.size, peerId);
            this.cb.onFileFailed({ id: msg.id, reason: pickT(STR).fileAssemblyFailed });
          }
          this.incomingFiles.delete(msg.id);
          if (this.peerActiveFile.get(peerId) === msg.id) {
            this.peerActiveFile.delete(peerId);
          }
        }
      }
    } else if (data instanceof ArrayBuffer) {
      const fileId = this.peerActiveFile.get(peerId);
      if (!fileId) return;
      const state = this.incomingFiles.get(fileId);
      if (!state) return;
      state.chunks.push(data);
      state.received += data.byteLength;
      this.cb.onFileProgress({
        id: fileId,
        received: state.received,
        size: state.size,
      });
    }
  }

  async sendFile(
    file: File,
    id: string,
    onProgress?: (sent: number, total: number) => void
  ): Promise<void> {
    if (file.size > FILE_MAX_SIZE) {
      throw new Error(pickT(STR).fileTooLarge(FILE_MAX_SIZE / 1024 / 1024));
    }
    const channels = Array.from(this.dataChannels.values()).filter(
      (dc) => dc.readyState === 'open'
    );
    if (channels.length === 0) {
      throw new Error(pickT(STR).noConnectedPeers);
    }

    // The two checks above are user-level rejections (not failures worth a
    // report). Anything thrown while actually transferring is reported.
    try {
      await this.streamFile(file, id, channels, onProgress);
    } catch (err) {
      this.reportFileTransferFailure('send', err, file.size);
      throw err;
    }
  }

  private async streamFile(
    file: File,
    id: string,
    channels: RTCDataChannel[],
    onProgress?: (sent: number, total: number) => void
  ): Promise<void> {
    let chunkFailureReported = false;
    const meta = JSON.stringify({
      type: 'file-meta',
      id,
      name: file.name,
      size: file.size,
      mime: file.type || 'application/octet-stream',
    });
    for (const dc of channels) {
      dc.send(meta);
    }

    let offset = 0;
    while (offset < file.size) {
      const end = Math.min(offset + FILE_CHUNK_SIZE, file.size);
      const buf = await file.slice(offset, end).arrayBuffer();

      for (const dc of channels) {
        if (dc.readyState !== 'open') continue;
        // Wait for buffer to drain to avoid runaway memory.
        while (dc.readyState === 'open' && dc.bufferedAmount > FILE_BACKPRESSURE_LIMIT) {
          await new Promise<void>((r) => setTimeout(r, 30));
        }
        try {
          dc.send(buf);
        } catch (err) {
          console.warn('[dc] send chunk failed', err);
          // Once per transfer: every remaining chunk would likely fail the same way.
          if (!chunkFailureReported) {
            chunkFailureReported = true;
            this.reportFileTransferFailure('send-chunk', err, file.size);
          }
        }
      }

      offset = end;
      onProgress?.(offset, file.size);
    }

    const endMsg = JSON.stringify({ type: 'file-end', id });
    for (const dc of channels) {
      if (dc.readyState === 'open') {
        try {
          dc.send(endMsg);
        } catch {
          // ignore
        }
      }
    }
  }

  /** Send my shared screen to one participant, starting with the tiny measuring picture. */
  private addScreen(peerId: string, state: PeerState, track: MediaStreamTrack, stream: MediaStream): void {
    const start: ScreenEncoding = {};
    applyLevel(start, 'probe');
    // addTransceiver instead of addTrack, so that the very first picture already has the small size.
    // It must stay 'sendrecv' (not 'sendonly'): versions up to 1.13.2 send their own screen back over this same
    // transceiver (addTrack reuses it), and a send-only one would silently drop their picture.
    // A later share uses an earlier one again: every new one makes each following offer 5 KB longer, which a slow line
    // feels after a few changes of presenter. Only once the other side has been told that it is free, though
    // (currentDirection): otherwise their browser sees no change and never announces the new share there.
    const reuse = state.screenSlots.find(
      (x) =>
        (x.currentDirection === 'recvonly' || x.currentDirection === 'inactive') &&
        x.sender.track === null &&
        x.sender.getParameters().encodings.length > 0
    );
    const tr = reuse ?? state.pc.addTransceiver(track, { direction: 'sendrecv', streams: [stream], sendEncodings: [start] });
    const screen: ScreenSend = {
      transceiver: tr,
      sender: tr.sender,
      guard: new ScreenGuard(performance.now(), state.link.bestRttMs),
      sent: false,
      narrowUntil: 0,
      // An earlier one still has the settings its last share ended with, "paused" included: nothing is in effect yet.
      applied: reuse ? null : 'probe',
      applying: false,
    };
    state.screen = screen;
    if (reuse) {
      tr.sender.setStreams(stream);
      tr.direction = 'sendrecv';
      void this.attachAgain(peerId, state, screen, track);
    } else {
      preferAv1(tr);
      state.screenSlots.push(tr);
      void tuneScreenSender(tr.sender, 'probe');
    }
    this.schedulePoll();
  }

  /** Put a new share where an earlier one was: the settings go in first, so that its first picture is the tiny one. */
  private async attachAgain(peerId: string, state: PeerState, screen: ScreenSend, track: MediaStreamTrack): Promise<void> {
    const { sender } = screen;
    try {
      const p = sender.getParameters() as SendParams;
      editForScreen(p, 'probe');
      await sender.setParameters(p);
    } catch (err) {
      // The next reading sets them (applyScreenLevel).
      console.warn('[webrtc] screen settings not applied yet for', peerId, err);
    }
    if (state.screen !== screen) return; // stopped meanwhile
    try {
      await sender.replaceTrack(track);
    } catch (err) {
      console.error('[webrtc] screen not attached for', peerId, err);
    }
  }

  /**
   * A negotiation is complete: take pictures that are no longer sent off the screen. "screen-stop" does that at once, but
   * when a share is stopped right after it started, its picture may be announced only after that message — and an empty
   * tile would stay.
   */
  private hideEndedScreens(peerId: string, state: PeerState): void {
    const stream = this.remoteStreams.get(peerId);
    if (!stream || state.closed) return;
    const ended = state.pc
      .getTransceivers()
      .filter((x) => x.currentDirection === 'sendonly' || x.currentDirection === 'inactive')
      .map((x) => x.receiver.track)
      .filter((x) => x.kind === 'video' && stream.getTracks().includes(x));
    if (ended.length === 0) return;
    ended.forEach((x) => stream.removeTrack(x));
    this.cb.onPeerUpdate({
      peerId,
      displayName: this.displayNames.get(peerId) ?? pickT(STR).defaultParticipant,
      stream,
      muted: this.muteStates.get(peerId) ?? false,
    });
  }

  /**
   * Take my shared screen off one connection. The picture stops at once, but the track is removed only after the
   * negotiation that added it is complete: when two people start sharing at the same moment and one of them removes
   * the track before that is settled, the browser engine crashes the whole window (a failed check in its
   * rtp_sender.cc — versions 1.13.3 and earlier have the same problem, it just needs an unlucky moment there).
   */
  private async dropScreen(peerId: string, state: PeerState, screen: ScreenSend): Promise<void> {
    const { pc } = state;
    // Without the meeting server nobody could be told either; their tile would keep showing the last picture.
    const settled = () =>
      screen.transceiver.currentDirection !== null &&
      pc.signalingState === 'stable' &&
      !state.makingOffer &&
      this.signaling.isOpen();
    if (!settled()) {
      void screen.sender.replaceTrack(null).catch(() => {});
      while (!settled()) {
        if (state.closed) return;
        await new Promise((r) => setTimeout(r, DROP_CHECK_MS));
      }
      if (state.closed) return;
    }
    try {
      pc.removeTrack(screen.sender);
      // removeTrack does nothing once the track has been replaced by null (above), so say it outright.
      screen.transceiver.direction = 'recvonly';
    } catch {
      // peer already gone
    }
    this.signaling.send({
      type: 'screen-stop',
      from: this.myId,
      to: peerId,
    });
  }

  /** (Re)start the reading loop; its pace depends on whether a screen is being shared. */
  private schedulePoll(): void {
    if (this.closed) return;
    if (this.pollTimer) clearTimeout(this.pollTimer);
    const look = this.localScreenStream || this.cut.size > 0 || Array.from(this.states.values()).some((s) => s.silence.quiet);
    const wait = look ? POLL_SHARING_MS : POLL_IDLE_MS;
    const due = performance.now() + wait;
    this.pollTimer = setTimeout(() => {
      void this.pollLinks(performance.now() - due).finally(() => this.schedulePoll());
    }, wait);
  }

  private async pollLinks(lateMs: number): Promise<void> {
    const all = Promise.all(
      Array.from(this.states, async ([peerId, state]) => {
        try {
          await this.pollLink(peerId, state, lateMs);
        } catch {
          // The connection closed meanwhile: nothing to read.
        }
      })
    );
    // One connection whose readings never come must not stop the guard for everyone else.
    await Promise.race([all, new Promise((r) => setTimeout(r, POLL_GIVE_UP_MS))]);
    if (this.closed) return;
    this.tellLink();
    this.reportHeldBack();
    this.healthLateMs = Math.max(this.healthLateMs, lateMs);
    if (performance.now() - this.healthAt >= HEALTH_EVERY_MS - POLL_SHARING_MS / 2) this.checkHealth();
  }

  // ---- How everyone is doing (see lineHealth.ts) ----

  private openReports(peerId: string, state: PeerState): void {
    try {
      // Not retried for long: the next message replaces this one anyway, and nothing may pile up in front of the voice.
      const dc = state.pc.createDataChannel('state', {
        negotiated: true,
        id: REPORT_CHANNEL_ID,
        ordered: false,
        maxRetransmits: 2,
      });
      state.reports = dc;
      dc.onopen = () => this.sendReport(dc);
      dc.onmessage = (e) => {
        const report = unpackReport(e.data);
        if (!report || state.closed) return;
        this.reports.set(shortId(peerId), { at: performance.now(), report });
        const before = this.turn.mine;
        if (this.turn.heard(peerId, report.share)) this.shareTaken(peerId);
        else if (this.turn.mine !== before) this.tellOthers();
        this.tellPeople();
      };
    } catch (err) {
      console.warn('[webrtc] report channel not available', peerId, err);
    }
  }

  private sendReport(dc: RTCDataChannel): void {
    try {
      if (dc.readyState === 'open' && dc.bufferedAmount < 2000) dc.send(packReport(this.myReport()));
    } catch {
      // The next one will do.
    }
  }

  private tellOthers(): void {
    for (const state of this.states.values()) if (state.reports) this.sendReport(state.reports);
  }

  private myReport(): PeerReport {
    const now = performance.now();
    const links: Record<string, LineLevel> = {};
    const held: string[] = [];
    const full: string[] = [];
    for (const [peerId, { health, screen }] of this.states) {
      const id = shortId(peerId);
      if (health.steady.level > 0) links[id] = health.steady.level;
      if (!screen?.sent) continue;
      if (now < screen.narrowUntil) held.push(id);
      else if (screen.guard.level === 'full') full.push(id);
    }
    return { share: this.turn.mine, busy: this.busyReadings.filter(Boolean).length >= 2, self: this.ownLine, links, held, full };
  }

  private ownLine: boolean | null = null;

  /** Every two seconds: look at each connection and at this PC, then tell the others. */
  private checkHealth(): void {
    const now = performance.now();
    const late = this.healthLateMs > (document.hidden ? BUSY_LATE_HIDDEN_MS : BUSY_LATE_MS);
    let encodeMs = 0;
    let trouble = false;
    for (const state of this.states.values()) {
      const { health, link, screen } = state;
      const c = link.counters;
      const was = health.from;
      health.from = c;
      if (c && was && state.connectedAt !== null) {
        const arrived = c.voiceIn - was.voiceIn;
        const lost = Math.max(0, c.voiceLost - was.voiceLost);
        const loss = arrived >= 0 && arrived + lost >= 20 ? lost / (arrived + lost) : 0;
        const answering = state.pc.connectionState === 'connected' && !(now - link.answeredAt > NO_ANSWER_MS && c.asked - link.askedAtAnswer >= 3);
        if (health.steady.push(lineLevel(c.rttMs, loss, answering)) >= 2) trouble = true;
        const frames = c.framesEncoded - was.framesEncoded;
        if (frames > 0) encodeMs = Math.max(encodeMs, ((c.encodeSec - was.encodeSec) / frames) * 1000);
      }
      if (!screen) continue;
      const level = screen.guard.level;
      const small = level === 'low' || level === 'min' || (level === 'paused' && screen.guard.clogged);
      if (small && !screen.guard.busy) screen.narrowUntil = now + NARROW_MEMORY_MS;
      if (now < screen.narrowUntil) trouble = true;
    }
    this.busyReadings = [...this.busyReadings, late || encodeMs > BUSY_ENCODE_MS].slice(-3);
    this.healthAt = now;
    this.healthLateMs = 0;
    // With two people only, each side's own way to the server shows whose internet it is — asked only when needed.
    // The other side may be the one that notices first.
    const othersTrouble = Array.from(this.reports.values()).some((r) => r.report.held.length > 0 || Object.values(r.report.links).some((l) => l >= 2));
    this.ownLine = this.states.size === 1 && (trouble || othersTrouble) ? this.signaling.checkOwnLine() : null;

    const text = packReport(this.myReport());
    if (text !== this.lastSent || now - this.lastSentAt >= REPORT_REPEAT_MS) {
      this.lastSent = text;
      this.lastSentAt = now;
      this.tellOthers();
    }
    this.tellPeople();
  }

  private tellPeople(): void {
    if (!this.cb.onPeopleState) return;
    const now = performance.now();
    const reports = new Map<string, PeerReport>([[shortId(this.myId), this.myReport()]]);
    for (const peerId of this.states.keys()) {
      const r = this.reports.get(shortId(peerId));
      if (r && now - r.at < REPORT_STALE_MS) reports.set(shortId(peerId), r.report);
    }
    const everyone = [this.myId, ...this.states.keys()];
    // Whoever cannot be reached says nothing about the others (or about me).
    const here = this.cutOff ? [] : everyone.filter((id) => !this.cut.has(id) && (id === this.myId || this.isUp(id)));
    const judged = judgePeople(here.map(shortId), reports);
    for (const id of everyone) {
      if (here.includes(id)) continue;
      const cut = this.cutOff ? id === this.myId : this.cut.has(id);
      judged.set(shortId(id), cut ? { level: 3, cause: 'cut' } : { level: 0, cause: 'unknown' });
    }
    const key = everyone.map((id) => `${shortId(id)}${judged.get(shortId(id))?.level}${judged.get(shortId(id))?.cause}`).join();
    if (key === this.peopleKey) return;
    this.peopleKey = key;
    this.cb.onPeopleState(new Map(everyone.map((id) => [id, judged.get(shortId(id)) ?? { level: 0, cause: 'ok' }])));
  }

  // ---- Who is connected at all ----

  private isUp(peerId: string): boolean {
    return this.states.get(peerId)?.connectedAt != null;
  }

  private setRoster(ids: string[]): void {
    const before = this.roster;
    this.roster = new Map(ids.filter((id) => id !== this.myId).map((id) => [id, before?.get(id) ?? performance.now()]));
    if (this.roster.size > 0) this.metSomeone = true;
  }

  private leftRoster(peerId: string): void {
    this.roster?.delete(peerId);
    // Not told at once: when somebody reconnects, the server reports "left" and "joined" back to back.
    const name = this.displayNames.get(peerId);
    if (this.cut.delete(peerId) && name) this.dropped.set(peerId, { name, at: performance.now() });
  }

  /** Work out who is cut off (me or somebody else) and tell the UI when that has changed. */
  private tellLink(): void {
    if (this.closed) return;
    const now = performance.now();
    const silent: string[] = [];
    let since = Infinity;
    let heard = false;
    for (const [id, state] of this.states) {
      if (state.connectedAt === null) continue;
      if (state.silence.quiet) since = Math.min(since, state.silence.since);
      else heard = true;
      if (state.silence.cut(now)) silent.push(id);
    }
    // Is it my own internet? Then nothing arrives from anybody, and the meeting server does not answer either.
    const reachable = heard ? true : this.signaling.reachable(since === Infinity ? 0 : since, since !== Infinity);
    if (heard || reachable === true) this.cutOff = null;
    else if (reachable === false) this.cutOff = silent.length > 0 || this.cut.size > 0 ? 'internet' : since === Infinity ? 'server' : this.cutOff;
    // Not clear yet: the answer is at most three seconds away, better no notice than the wrong one.
    if (reachable !== null) for (const id of silent) this.cut.add(id);
    this.tellPeople();

    if (!this.cb.onMeetingLink) return;
    for (const [id, d] of this.dropped) if (now - d.at > DROPPED_NOTICE_MS) this.dropped.delete(id);
    const names = (ids: string[]) => ids.map((id) => this.displayNames.get(id) ?? pickT(STR).defaultParticipant);
    const link: MeetingLink = {
      me: this.cutOff,
      cut: names(Array.from(this.cut)),
      dropped: Array.from(this.dropped.values(), (d) => d.name),
      connecting: names(
        Array.from(this.roster ?? [])
          .filter(([id, at]) => !this.cut.has(id) && !this.givenUp.has(id) && !this.isUp(id) && now - at > CONNECTING_NOTICE_MS)
          .map(([id]) => id)
      ),
      alone: this.roster?.size === 0 && !this.metSomeone,
    };
    const key = JSON.stringify(link);
    if (key === this.linkKey) return;
    this.linkKey = key;
    this.cb.onMeetingLink(link);
  }

  // ---- One screen at a time ----

  /** Versions up to 1.13.3 send no reports: a screen of theirs that starts during mine is the later one. */
  private oldVersionShares(peerId: string, state: PeerState): void {
    if (this.turn.mine === 0 || this.reports.has(shortId(peerId)) || state.connectedAt === null) return;
    if (performance.now() - state.connectedAt > OLD_VERSION_NEW_SHARE_MS) this.shareTaken(peerId);
  }

  private shareTaken(byPeerId: string): void {
    if (this.turn.mine === 0) return;
    console.log('[webrtc] screen share taken over by', byPeerId);
    this.turn.stop();
    this.cb.onShareTaken?.(this.displayNames.get(byPeerId) ?? pickT(STR).defaultParticipant);
  }

  private async pollLink(peerId: string, state: PeerState, lateMs: number): Promise<void> {
    const c = await readCounters(state.pc, performance.now());
    if (state.closed) return;
    const { link, screen } = state;
    // Zero = no active path right now (while reconnecting), not an answer.
    if (c.answered !== link.answered && c.answered > 0) {
      // A new answer — or a new path after a restart: its counters start over, and so must the best round trip.
      if (c.answered < link.answered) {
        link.bestRttMs = null;
        screen?.guard.newPath();
      }
      link.answered = c.answered;
      link.askedAtAnswer = c.asked;
      link.answeredAt = c.t;
    }
    if (c.rttMs !== null && (link.bestRttMs === null || c.rttMs < link.bestRttMs)) link.bestRttMs = c.rttMs;
    link.worstLateMs = Math.max(link.worstLateMs, lateMs);
    if (state.connectedAt !== null && state.silence.look([c.bytesIn, c.answered, c.asksIn], c.t, lateMs)) this.cut.delete(peerId);

    // Keep only readings made while the other side was still answering. Once it goes quiet the browser lowers its
    // estimate by itself, whatever the reason, and by the time the connection is declared dead such readings would
    // have pushed out the ones that show the cause.
    const quietMs = c.t - link.answeredAt;
    if (quietMs <= QUIET_MS && !state.failureReported && (link.historyFrom === null || c.t - link.historyFrom.t >= HISTORY_EVERY_MS - POLL_SHARING_MS / 2)) {
      link.history.push(toPoint(link.historyFrom, c, link.worstLateMs, screen?.guard.level ?? '-'));
      if (link.history.length > HISTORY_POINTS) link.history.shift();
      link.historyFrom = c;
      link.worstLateMs = 0;
    }
    // Compare with the previous reading only: the counter starts over when an earlier share's stream is gone.
    if (screen && c.screenBytesOut > (link.counters?.screenBytesOut ?? 0)) screen.sent = true;
    link.counters = c;

    if (!screen) return;
    const next = screen.guard.update({
      t: c.t,
      connected: state.pc.connectionState === 'connected',
      rttMs: c.rttMs,
      answerAgeMs: quietMs,
      unanswered: c.asked - link.askedAtAnswer >= 3,
      estKbps: c.estKbps,
      videoSent: screen.sent,
    });
    if (next) {
      console.log('[webrtc] screen level', peerId, next, 'rtt', c.rttMs, 'est', c.estKbps);
    }
    void this.applyScreenLevel(screen);
  }

  /** Bring the encoder to the level the guard wants; a level changed meanwhile is picked up on the way out. */
  private async applyScreenLevel(screen: ScreenSend): Promise<void> {
    if (screen.applying) return;
    screen.applying = true;
    try {
      while (screen.applied !== screen.guard.level && screen.sender.track) {
        const level = screen.guard.level;
        if (!(await tuneScreenSender(screen.sender, level))) break; // the next reading tries again
        screen.applied = level;
      }
    } finally {
      screen.applying = false;
    }
  }

  /** Tell the UI when some participants get a smaller or paused picture (the short measuring phase is not shown). */
  private reportHeldBack(): void {
    const small: string[] = [];
    const paused: string[] = [];
    for (const [peerId, { screen }] of this.states) {
      if (!screen || this.cut.has(peerId)) continue;
      const level = screen.guard.level;
      if (level === 'paused') {
        // A lost connection is not "my slow line": that participant is shown as reconnecting anyway.
        if (screen.guard.clogged) paused.push(peerId);
      } else if (level === 'probe') {
        if (screen.sent) return; // keep the last notice until the measurement is in
      } else if (level !== 'full' && level !== 'calm') small.push(peerId);
    }
    const key = `${small.join()}/${paused.join()}`;
    if (key === this.heldBack) return;
    this.heldBack = key;
    this.cb.onScreenHeldBack?.({ small, paused });
  }

  /**
   * Remember a dead connection. The report goes out once per outage — when every lost connection is back, when
   * OUTAGE_REPORT_MS has passed, or when the meeting is left — so that it can say who was lost and for how long.
   * Everything measured is taken from readings made BEFORE the failure: by now an ICE restart is already under way
   * and the live values describe the repair.
   */
  private noteFailure(peerId: string, state: PeerState): void {
    if (!this.outage) {
      const c = state.link.counters;
      this.outage = {
        startedAt: state.downSince ?? Date.now(),
        failed: new Set(),
        recovered: new Set(),
        gone: new Set(),
        details: {
          peerIdHash: peerId.slice(0, 8),
          iceState: state.pc.iceConnectionState,
          iceGatheringState: state.pc.iceGatheringState,
          signalingState: state.pc.signalingState,
          candidateTypes: c?.candidateTypes ?? [],
          totalPeers: this.states.size,
        },
        facts: {
          history: rebase(state.link.history, state.downSince ?? Date.now()),
          lateMs: state.link.worstLateMs,
          // Connections that have stopped working, whether or not each has been declared dead yet (a participant
          // who is just joining does not count).
          down: Array.from(this.states.values()).filter((s) => s.downSince !== null).length,
          sharing: this.localScreenStream !== null,
          codec: c?.codec ?? null,
        },
        // Connection messages only: they are what matters here, and no other part of the app can slip a name in.
        logs: getRecentLogs(50).filter((l) => /^\[(webrtc|signaling|dc)\]/.test(l.msg)),
        timer: setTimeout(() => this.sendOutage('after'), OUTAGE_REPORT_MS),
      };
    }
    this.outage.failed.add(peerId);
    this.outage.recovered.delete(peerId);
    this.outage.gone.delete(peerId);
  }

  private noteRecovered(peerId: string): void {
    const o = this.outage;
    if (!o || !o.failed.has(peerId)) return;
    o.gone.delete(peerId);
    o.recovered.add(peerId);
    this.sendOutageIfSettled(o);
  }

  private noteGone(peerId: string): void {
    const o = this.outage;
    if (!o || !o.failed.has(peerId) || o.recovered.has(peerId)) return;
    o.gone.add(peerId);
    this.sendOutageIfSettled(o);
  }

  private sendOutageIfSettled(o: Outage): void {
    if (o.recovered.size + o.gone.size === o.failed.size) this.sendOutage('in');
  }

  private sendOutage(when: 'in' | 'after' | 'left at'): void {
    const o = this.outage;
    if (!o) return;
    this.outage = null;
    clearTimeout(o.timer);
    const seconds = Math.round((Date.now() - o.startedAt) / 1000);
    const total = Math.max(Number(o.details.totalPeers) || 0, o.failed.size);
    const facts = { ...o.facts, down: Math.max(o.facts.down, o.failed.size), total };
    const extra = historyLines(facts.history, 0).map((msg): LogEntry => ({ level: 'info', ts: o.startedAt, msg }));
    const gone = o.gone.size > 0 ? `, ${o.gone.size} gone` : '';
    const report = {
      id: crypto.randomUUID(),
      type: 'webrtc-failed' as const,
      severity: 'critical' as const,
      message: 'WebRTC peer connection failed',
      ts: o.startedAt,
      // The server keeps 20 lines: make room for the readings by dropping the oldest log lines.
      logs: [...o.logs.slice(-(20 - extra.length)), ...extra],
      details: {
        ...o.details,
        // These three keys already exist in the server's allow-list, so no server change is needed.
        stage: `${o.recovered.size}/${o.failed.size} recovered${gone} ${when} ${seconds}s`,
        mode: guessCause(facts),
        error: summarize(facts, facts.codec),
      },
    };
    void sendBugReport(report).then((ok) => {
      // The line was probably still down: try once more later.
      if (!ok) setTimeout(() => void sendBugReport(report), OUTAGE_RESEND_MS);
    });
  }

  /**
   * Report a failed file transfer. Deliberately carries no file name, only the
   * stage, a short path-free error text and the size. Throttled to one report
   * per minute by the type-level throttle in bugReporter.
   */
  private reportFileTransferFailure(
    stage: 'send' | 'send-chunk' | 'receive-closed' | 'receive-assemble',
    err: unknown,
    sizeBytes?: number,
    peerId?: string
  ): void {
    const e = err === undefined ? undefined : describeError(err);
    void sendBugReport({
      type: 'file-transfer-failed',
      severity: 'warning',
      message: 'File transfer failed',
      details: {
        stage,
        errorName: e?.name,
        error: e?.message,
        sizeMB: sizeBytes === undefined ? undefined : Math.round(sizeBytes / 1024 / 102.4) / 10,
        peerIdHash: peerId?.slice(0, 8),
        totalPeers: this.states.size,
      },
    });
  }

  /**
   * Try to recover a broken/dropped connection without making the user leave
   * and rejoin. Uses ICE restart (re-gathers network paths).
   *
   * BOTH sides restart. Earlier only the impolite side did, so the peer with the
   * smaller id (polite towards everyone) could never recover on its own. Doing it
   * from both ends is safe because the offer handler implements Perfect
   * Negotiation: colliding offers are resolved there (the polite side yields via
   * implicit rollback, the impolite side ignores the polite side's offer). To
   * reduce collisions the polite side delays only its FIRST restart a little.
   *
   * Retries keep going — with growing intervals up to a cap — for as long as the
   * peer still has a PeerState, i.e. until the server says the peer is gone
   * (peer-left / sync → closePeer). RESTART_GIVE_UP_MS is only a runaway guard.
   *
   * A signaling reconnect does not come through here — onReconnect rebuilds
   * every connection instead, because the far side has already dropped its own.
   */
  private attemptRestart(peerId: string) {
    const state = this.states.get(peerId);
    if (!state || state.closed) return;

    const cs = state.pc.connectionState;
    if (cs === 'connected') {
      state.restartAttempts = 0;
      state.outageStartedAt = null;
      return;
    }

    const now = Date.now();
    // 'failed' is signalled on connectionState AND iceConnectionState, plus the
    // disconnect timer may fire alongside: count those as a single attempt.
    if (now - state.lastAttemptAt < RESTART_COALESCE_MS) return;

    if (state.outageStartedAt === null) state.outageStartedAt = now;
    if (now - state.outageStartedAt >= RESTART_GIVE_UP_MS) {
      console.warn(
        '[webrtc] giving up on peer after',
        Math.round((now - state.outageStartedAt) / 1000),
        's of failed restarts',
        peerId
      );
      this.cut.delete(peerId);
      this.givenUp.add(peerId);
      this.closePeer(peerId);
      return;
    }

    state.lastAttemptAt = now;
    state.restartAttempts += 1;
    const attempt = state.restartAttempts;
    const kickDelay = state.polite && attempt === 1 ? RESTART_POLITE_FIRST_DELAY_MS : 0;
    console.log(
      '[webrtc] ICE restart attempt',
      attempt,
      'for',
      peerId,
      'polite:',
      state.polite,
      'kick in',
      kickDelay,
      'ms'
    );

    if (state.restartKickTimer) {
      clearTimeout(state.restartKickTimer);
      state.restartKickTimer = null;
    }
    if (kickDelay > 0) {
      state.restartKickTimer = setTimeout(() => {
        state.restartKickTimer = null;
        void this.kickIceRestart(peerId, state);
      }, kickDelay);
    } else {
      void this.kickIceRestart(peerId, state);
    }

    // Re-check later; if still not connected, retry with a longer interval.
    if (state.disconnectTimer) clearTimeout(state.disconnectTimer);
    state.disconnectTimer = setTimeout(() => {
      state.disconnectTimer = null;
      const s = this.states.get(peerId);
      if (!s || s.closed) return;
      const now = s.pc.connectionState;
      if (now === 'connected') {
        s.restartAttempts = 0;
        s.outageStartedAt = null;
        return;
      }
      this.attemptRestart(peerId);
    }, kickDelay + restartRetryDelay(attempt));
  }

  /**
   * The actual restartIce(). restartIce() flags the next negotiation to
   * regenerate ICE credentials → onnegotiationneeded fires → a new offer goes
   * out through the existing (unchanged) negotiation path.
   */
  private async kickIceRestart(peerId: string, state: PeerState): Promise<void> {
    if (state.closed || this.states.get(peerId) !== state) return;
    const pc = state.pc;

    // Nothing to do if it recovered meanwhile, or an ICE restart (ours or the
    // other side's) is already being checked — restarting again every few
    // seconds could keep a slow link from ever finishing. A stuck check ends in
    // 'failed', which triggers the next attempt.
    const cs = pc.connectionState;
    if (cs === 'connected' || cs === 'connecting' || cs === 'closed') {
      console.log('[webrtc] skip restartIce for', peerId, '— connection state', cs);
      // A skipped attempt must not swallow a real 'failed' event that follows.
      state.lastAttemptAt = 0;
      return;
    }

    // An earlier restart offer that never got an answer (dropped in transit, or
    // the other side was busy) leaves the pc in have-local-offer, and
    // restartIce() alone cannot produce a new offer from there. Roll the stale
    // offer back first. Never while an offer is being created or an answer is
    // being applied.
    const offerAgeMs = state.localOfferSince === null ? 0 : Date.now() - state.localOfferSince;
    const offerStale =
      pc.signalingState === 'have-local-offer' &&
      !state.makingOffer &&
      !state.isSettingRemoteAnswerPending &&
      offerAgeMs >= STALE_LOCAL_OFFER_MS;
    if (offerStale) {
      try {
        console.log('[webrtc] rolling back unanswered offer to', peerId, 'age ms:', offerAgeMs);
        await pc.setLocalDescription({ type: 'rollback' });
      } catch (err) {
        console.error('[webrtc] rollback of stale offer failed for', peerId, err);
      }
      if (state.closed || this.states.get(peerId) !== state) return;
    }

    try {
      pc.restartIce();
    } catch (err) {
      console.error('[webrtc] restartIce failed for', peerId, err);
    }
  }

  private closePeer(peerId: string) {
    const state = this.states.get(peerId);
    if (state) {
      state.closed = true;
      if (state.disconnectTimer) {
        clearTimeout(state.disconnectTimer);
        state.disconnectTimer = null;
      }
      if (state.restartKickTimer) {
        clearTimeout(state.restartKickTimer);
        state.restartKickTimer = null;
      }
      state.pc.close();
      state.screen = null;
      this.turn.gone(peerId);
      this.states.delete(peerId);
      this.remoteStreams.delete(peerId);
      this.muteStates.delete(peerId);
      this.reports.delete(shortId(peerId));
      this.dataChannels.delete(peerId);
      const activeFileId = this.peerActiveFile.get(peerId);
      if (activeFileId) {
        this.incomingFiles.delete(activeFileId);
        this.peerActiveFile.delete(peerId);
      }
      this.cb.onPeerLeft(peerId);
    }
  }

  async startScreenShare(stream: MediaStream) {
    const videoTrack = stream.getVideoTracks()[0];
    if (!videoTrack) return;

    // Tell the encoder this is screen content (text and still images), not camera video.
    if ('contentHint' in videoTrack) videoTrack.contentHint = 'detail';

    // Remember the active screen stream so peers who join later also get it.
    this.localScreenStream = stream;
    this.turn.start(Array.from(this.remoteStreams).filter(([, s]) => s.getVideoTracks().length > 0).map(([id]) => id));
    this.tellOthers();

    // When the user stops sharing via the OS, clear our reference too.
    videoTrack.addEventListener('ended', () => {
      if (this.localScreenStream === stream) {
        this.localScreenStream = null;
      }
    });

    console.log('[webrtc] startScreenShare across', this.states.size, 'peers');
    for (const [peerId, state] of this.states) {
      // My previous share first has to be off this connection, or its late "screen-stop" would hide the new one.
      if (state.dropping) {
        void state.dropping.then(() => {
          if (this.localScreenStream === stream && !state.closed) this.addScreenTo(peerId, state, videoTrack, stream);
        });
      } else this.addScreenTo(peerId, state, videoTrack, stream);
    }
  }

  private addScreenTo(peerId: string, state: PeerState, track: MediaStreamTrack, stream: MediaStream): void {
    // Skip peers that somehow already have a screen sender.
    if (state.screen) return;
    try {
      this.addScreen(peerId, state, track, stream);
      console.log('[webrtc] added screen track to', peerId);
    } catch (err) {
      console.error('[webrtc] addTrack screen failed for', peerId, err);
    }
  }

  async stopScreenShare() {
    console.log('[webrtc] stopScreenShare');
    this.turn.stop();
    this.localScreenStream = null;
    for (const [peerId, state] of this.states) {
      if (!state.screen) continue;
      const drop = this.dropScreen(peerId, state, state.screen).finally(() => {
        if (state.dropping === drop) state.dropping = null;
      });
      state.dropping = drop;
      state.screen = null;
    }
    this.reportHeldBack();
    this.tellOthers();
  }

  close() {
    this.closed = true;
    window.removeEventListener('pagehide', this.onPageHide);
    if (this.pollTimer) clearTimeout(this.pollTimer);
    this.pollTimer = null;
    this.sendOutage('left at');
    for (const state of this.states.values()) {
      // Retries can now run for minutes: make sure no timer outlives the meeting.
      state.closed = true;
      if (state.disconnectTimer) clearTimeout(state.disconnectTimer);
      if (state.restartKickTimer) clearTimeout(state.restartKickTimer);
      state.disconnectTimer = null;
      state.restartKickTimer = null;
      state.pc.close();
    }
    this.states.clear();
    this.remoteStreams.clear();
    this.displayNames.clear();
    this.muteStates.clear();
    this.reports.clear();
    this.dataChannels.clear();
    this.incomingFiles.clear();
    this.peerActiveFile.clear();
  }
}
