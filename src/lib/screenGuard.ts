/**
 * Decides how much of the shared screen to send to ONE participant, so that a slow internet line
 * never drowns the voice.
 *
 * Why: on a narrow line the very first full-size picture already puts 2–3 seconds of data in front of
 * the voice, and the backlog then grows until the connection itself is declared dead. Reacting after
 * the fact is too late (a full router queue takes half a minute to drain), so every share starts with
 * a tiny picture while the browser measures the line, and only then goes to full size.
 *
 *   probe  → tiny picture, one to two seconds, while the line is measured
 *   full   → normal sharing (full resolution)
 *   low    → half resolution at a small rate: readable, and leaves the line to the voice
 *   min    → the same at the smallest useful rate, for lines that barely carry the voice
 *   test   → half resolution with the rate cap lifted, so the line can be measured again
 *   paused → nothing is sent until the backlog has drained (only when the line is too narrow for both)
 *
 * Pure logic (no timers, no WebRTC objects) so it can be tested on its own.
 */
export type ScreenLevel = 'probe' | 'full' | 'low' | 'min' | 'test' | 'paused';

export type LinkSample = {
  /** Monotonic time in ms. */
  t: number;
  connected: boolean;
  /** Latest measured round trip in ms (null = none yet). */
  rttMs: number | null;
  /** How long ago the last round-trip answer arrived. */
  answerAgeMs: number;
  /** True when several checks were sent since that answer (one lost packet on a weak line is not silence). */
  unanswered: boolean;
  /** The browser's estimate of what this connection can send, in kbps (null = unknown). */
  estKbps: number | null;
  /** True once screen data has actually been sent on this connection. */
  videoSent: boolean;
};

/** Measuring: wait at least / at most this long after the first screen data went out. */
const PROBE_MIN_MS = 700;
const PROBE_MAX_MS = 2500;
/** An estimate this high needs no further waiting; delays then come from a busy PC, not from the line. */
const FAST_KBPS = 450;
/** Estimates at or above this (kbps) mean full resolution is safe; below it the line is treated as narrow. */
const FULL_MIN_KBPS = 170;
/** Below this there is hardly anything left beside the voice. */
const LOW_MIN_KBPS = 100;
/** Round trip this far above the best one seen = data is piling up somewhere on the way. */
const RTT_RISE_MS = 700;
/** On a line known to be fast, only an extreme delay counts: then it is a busy PC, not the line. */
const RTT_RISE_FAST_MS = 3000;
const RTT_OK_RISE_MS = 250;
/** No answer at all for this long = same conclusion, without waiting for the late answer. */
const SILENT_MS = 4500;
/** Stay paused at least this long, then resume once the round trip is back to normal. */
const PAUSE_MIN_MS = 2500;
/**
 * Round trip settled at a higher value (the route may simply have changed): accept it as the new normal
 * after this long, provided it is not so high that a backlog is the likelier explanation.
 */
const PAUSE_MAX_MS = 20000;
const REBASE_MAX_MS = 1500;
/** How long to stay small before measuring again; doubles each time the line proves narrow. */
const LOW_HOLD_MS = 15000;
const LOW_HOLD_MAX_MS = 120000;
/** The estimate has clearly recovered: no need to sit out the rest of that time. */
const EARLY_KBPS = 220;
const EARLY_MS = 5000;
/** After this long at full size without trouble, earlier trouble no longer counts. */
const STABLE_MS = 60000;

export class ScreenGuard {
  level: ScreenLevel = 'probe';
  private since: number;
  private sentSince: number | null = null;
  private bestRtt: number | null = null;
  private lowHoldMs = LOW_HOLD_MS;
  private weakCount = 0;
  /** The last pause came from a backlog (not from a lost connection). */
  clogged = false;
  private slowedBefore = false;
  private lastEst: number | null = null;

  constructor(now: number, bestRttMs: number | null = null) {
    this.since = now;
    this.bestRtt = bestRttMs;
  }

  /** The connection took a new path: what was measured on the old one says nothing about it. */
  newPath(): void {
    this.bestRtt = null;
    this.lastEst = null;
  }

  /** Feed one measurement; returns the new level when it changes, otherwise null. */
  update(sample: LinkSample): ScreenLevel | null {
    // The estimate is briefly missing while the connection is being renegotiated: go by the last one.
    this.lastEst = sample.estKbps ?? this.lastEst;
    const s = { ...sample, estKbps: this.lastEst };
    if (s.rttMs !== null && (this.bestRtt === null || s.rttMs < this.bestRtt)) this.bestRtt = s.rttMs;
    const rise = s.rttMs === null || this.bestRtt === null ? 0 : s.rttMs - this.bestRtt;
    const age = s.t - this.since;

    if (this.level === 'paused') {
      // Only an answer that arrived after the pause began says anything about the backlog.
      if (!s.connected || age < PAUSE_MIN_MS || s.rttMs === null || s.answerAgeMs >= age) return null;
      if (rise >= RTT_OK_RISE_MS) {
        if (age < PAUSE_MAX_MS || s.rttMs >= REBASE_MAX_MS) return null;
        this.bestRtt = s.rttMs;
      }
      // After a lost connection the estimate says nothing (it sinks by itself meanwhile), so measure afresh.
      // A line that clogged restarts small.
      if (fast(s) || !this.clogged) return this.go('probe', s.t);
      return this.go(s.estKbps !== null && s.estKbps >= FULL_MIN_KBPS ? 'low' : 'min', s.t);
    }

    // Before the first picture is out there is nothing to take back (a participant who is still connecting included).
    if (this.level === 'probe' && !s.videoSent) return null;

    const slow = rise > (fast(s) ? RTT_RISE_FAST_MS : RTT_RISE_MS);
    const roomy = s.estKbps !== null && s.estKbps >= FULL_MIN_KBPS;
    const stuck = !roomy && (slow || (s.unanswered && s.answerAgeMs > SILENT_MS));
    if (!s.connected || stuck) {
      this.clogged = stuck;
      if (stuck) this.longerHold();
      return this.go('paused', s.t);
    }
    // The line has room for a small picture, so the delay may just as well come from a busy PC: keep the picture
    // going, but smaller (less data and less work).
    if (slow && this.level !== 'low' && this.level !== 'min') {
      if (this.slowedBefore) this.longerHold();
      this.slowedBefore = true;
      return this.go('low', s.t);
    }

    switch (this.level) {
      case 'probe':
        if (this.sentSince === null) this.sentSince = s.t;
        return this.judge(s, s.t - this.sentSince);
      case 'test':
        return this.judge(s, age);
      case 'full':
        if (age >= STABLE_MS) {
          this.lowHoldMs = LOW_HOLD_MS;
          this.slowedBefore = false;
        }
        return this.weak(s, LOW_MIN_KBPS) ? this.go('low', s.t) : null;
      case 'low':
      case 'min':
        if (age >= this.lowHoldMs) return this.go('test', s.t);
        // Not after a slowdown at full size: there the estimate was fine to begin with.
        return !this.slowedBefore && age >= EARLY_MS && s.estKbps !== null && s.estKbps >= EARLY_KBPS
          ? this.go('test', s.t)
          : null;
    }
  }

  /** Enough measured to choose a size? */
  private judge(s: LinkSample, measuredMs: number): ScreenLevel | null {
    if (fast(s)) return this.go('full', s.t);
    // The first estimates after a start are rough, so wait for them to settle: the tiny picture costs next to nothing.
    if (measuredMs < PROBE_MIN_MS || (measuredMs < PROBE_MAX_MS && !this.weak(s, LOW_MIN_KBPS / 2))) return null;
    // No estimate at all (never seen in practice): behave as before this guard existed.
    if (s.estKbps === null || s.estKbps >= FULL_MIN_KBPS) return this.go('full', s.t);
    if (this.level === 'test') this.longerHold();
    return this.go(s.estKbps < LOW_MIN_KBPS ? 'min' : 'low', s.t);
  }

  /** Estimate below the limit twice in a row. */
  private weak(s: LinkSample, limit: number): boolean {
    this.weakCount = s.estKbps !== null && s.estKbps < limit ? this.weakCount + 1 : 0;
    return this.weakCount >= 2;
  }

  private longerHold(): void {
    this.lowHoldMs = Math.min(this.lowHoldMs * 2, LOW_HOLD_MAX_MS);
  }

  private go(level: ScreenLevel, t: number): ScreenLevel {
    this.level = level;
    this.since = t;
    this.sentSince = null;
    this.weakCount = 0;
    return level;
  }
}

function fast(s: LinkSample): boolean {
  return s.estKbps !== null && s.estKbps >= FAST_KBPS;
}
