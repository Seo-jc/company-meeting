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
 *   calm   → full resolution, but one picture a second: on a narrowish line each picture then gets enough data to be
 *            readable (three a second arrive smeared, with remains of the previous page showing wrong digits)
 *   low    → half resolution at a small rate: readable, and leaves the line to the voice
 *   min    → the same at the smallest useful rate, for lines that barely carry the voice
 *   test   → half resolution with the rate cap lifted, so the line can be measured again
 *   paused → nothing is sent until the backlog has drained (only when the line is too narrow for both)
 *
 * Pure logic (no timers, no WebRTC objects) so it can be tested on its own.
 */
export type ScreenLevel = 'probe' | 'full' | 'calm' | 'low' | 'min' | 'test' | 'paused';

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
/**
 * Between that and this: full resolution with fewer pictures; back to normal only well above it. Measured with a
 * scrolling spreadsheet: at 600 kbps three pictures a second smear, at 1,000 they are sharp (and arrive sooner).
 */
const CALM_BELOW_KBPS = 600;
const CALM_LEAVE_KBPS = 750;
/**
 * For this long, because the estimate dips now and then on a good line too. Counted in time, not in readings: while
 * another program covers the window (normal when presenting), readings come only once a second.
 */
const CALM_MS = 1600;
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
/**
 * How long to stay small before measuring again. Short at first, because most trouble is a jam of a few seconds;
 * doubles with every further trouble, because measuring a line that really is narrow costs the voice.
 */
const LOW_HOLD_MS = 5000;
const LOW_HOLD_MAX_MS = 120000;
/** Every this long at full size without trouble, one earlier trouble is forgiven. */
const FORGIVE_MS = 20000;
/** The estimate has clearly recovered: no need to sit out the rest of that time. */
const EARLY_KBPS = 220;
const EARLY_MS = 5000;
/** During the first troubles (a passing jam is likelier than a narrow line) full resolution comes back even sooner. */
const QUICK_MS = 2000;
const QUICK_TROUBLES = 2;
/**
 * The line was fast this recently: then a jam has most likely passed as soon as the round trip is normal again. The
 * browser's estimate however takes 10–20 seconds to climb back, and hardly moves while next to nothing is sent. So
 * carry on in full resolution at once and do not go by the estimate for a while; the round trip still stops the
 * picture within a second or two if the line is not free after all.
 */
const RECENTLY_FAST_MS = 60000;
const COMEBACK_MS = 20000;

export class ScreenGuard {
  level: ScreenLevel = 'probe';
  private since: number;
  private sentSince: number | null = null;
  private bestRtt: number | null = null;
  private troubles = 0;
  private weakCount = 0;
  private calmFrom: number | null = null;
  /** The picture was made smaller although the line is fast: a PC that cannot keep up is the likelier cause. */
  busy = false;
  private slowed = false;
  /** The last pause came from a backlog (not from a lost connection). */
  clogged = false;
  private lastEst: number | null = null;
  private fastAt = -Infinity;
  /** Best round trip on the path before this one, until this one has proved to be fast as well. */
  private formerRtt: number | null = null;
  /** This `calm` follows a passing jam (see RECENTLY_FAST_MS). */
  private comeback = false;

  constructor(now: number, bestRttMs: number | null = null) {
    this.since = now;
    this.bestRtt = bestRttMs;
  }

  /**
   * The connection took a new path: what was measured on the old one says nothing about it. A jam alone can cause that,
   * though — so if the new path answers as quickly as the old one did, it is most likely the same line (see passing).
   */
  newPath(): void {
    // The lower one: in a jam the path may change twice, and what was seen in between is the jam.
    this.formerRtt = Math.min(this.formerRtt ?? Infinity, this.bestRtt ?? Infinity);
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
    if (fast(s)) {
      this.fastAt = s.t;
      this.formerRtt = null;
    }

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
      if (this.passing(s)) return this.comeBack(s.t);
      return this.go(s.estKbps !== null && s.estKbps >= FULL_MIN_KBPS ? 'low' : 'min', s.t);
    }

    // Before the first picture is out there is nothing to take back (a participant who is still connecting included).
    if (this.level === 'probe' && !s.videoSent) return null;

    const slow = rise > (fast(s) ? RTT_RISE_FAST_MS : RTT_RISE_MS);
    const roomy = s.estKbps !== null && s.estKbps >= FULL_MIN_KBPS;
    const stuck = !roomy && (slow || (s.unanswered && s.answerAgeMs > SILENT_MS));
    if (!s.connected || stuck) {
      this.clogged = stuck;
      if (stuck) this.trouble(age);
      return this.go('paused', s.t);
    }
    // The line has room for a small picture, so the delay may just as well come from a busy PC: keep the picture
    // going, but smaller (less data and less work).
    if (slow && this.level !== 'low' && this.level !== 'min') {
      this.trouble(age);
      this.slowed = true;
      this.busy = fast(s);
      return this.go('low', s.t);
    }

    switch (this.level) {
      case 'probe':
        if (this.sentSince === null) this.sentSince = s.t;
        return this.judge(s, s.t - this.sentSince);
      case 'test':
        return this.judge(s, age);
      case 'full':
      case 'calm':
        if (!(this.comeback && age < COMEBACK_MS) && this.weak(s, LOW_MIN_KBPS)) {
          this.trouble(age);
          return this.go('low', s.t);
        }
        return this.pace(s);
      case 'low':
      case 'min':
        if (age >= this.holdMs()) return this.go('test', s.t);
        // Not after a slowdown with a good estimate: there it was fine to begin with.
        if (this.slowed || s.estKbps === null) return null;
        if (this.troubles <= QUICK_TROUBLES && age >= QUICK_MS && rise < RTT_OK_RISE_MS && !s.unanswered) {
          if (this.passing(s)) return this.comeBack(s.t);
          if (roomy) return this.go('calm', s.t);
        }
        return age >= EARLY_MS && s.estKbps >= EARLY_KBPS ? this.go('test', s.t) : null;
    }
  }

  /** Enough measured to choose a size? */
  private judge(s: LinkSample, measuredMs: number): ScreenLevel | null {
    if (fast(s)) return this.go('full', s.t);
    // The first estimates after a start are rough, so wait for them to settle: the tiny picture costs next to nothing.
    if (measuredMs < PROBE_MIN_MS || (measuredMs < PROBE_MAX_MS && !this.weak(s, LOW_MIN_KBPS / 2))) return null;
    // No estimate at all (never seen in practice): behave as before this guard existed.
    if (s.estKbps === null) return this.go('full', s.t);
    if (s.estKbps >= FULL_MIN_KBPS) return this.go('calm', s.t);
    this.trouble(0);
    return this.go(s.estKbps < LOW_MIN_KBPS ? 'min' : 'low', s.t);
  }

  /** Most likely a jam that has passed, on a line that is fast otherwise? */
  private passing(s: LinkSample): boolean {
    const sameLine = this.formerRtt === null || (s.rttMs !== null && s.rttMs - this.formerRtt < RTT_OK_RISE_MS);
    return sameLine && this.troubles <= QUICK_TROUBLES && s.t - this.fastAt < RECENTLY_FAST_MS;
  }

  private comeBack(t: number): ScreenLevel {
    this.go('calm', t);
    this.comeback = true;
    return this.level;
  }

  /** Estimate below the limit twice in a row. */
  private weak(s: LinkSample, limit: number): boolean {
    this.weakCount = s.estKbps !== null && s.estKbps < limit ? this.weakCount + 1 : 0;
    return this.weakCount >= 2;
  }

  /** Full resolution: three pictures a second, or one on a narrowish line? */
  private pace(s: LinkSample): ScreenLevel | null {
    const calm = this.level === 'calm';
    const change = s.estKbps !== null && (calm ? s.estKbps >= CALM_LEAVE_KBPS : s.estKbps < CALM_BELOW_KBPS);
    if (!change) this.calmFrom = null;
    else this.calmFrom ??= s.t;
    if (this.calmFrom === null || s.t - this.calmFrom < CALM_MS) return null;
    // The size stays the same, so time spent without trouble keeps counting.
    const since = this.since;
    this.go(calm ? 'full' : 'calm', s.t);
    this.since = since;
    return this.level;
  }

  /** The picture has to become smaller. `okMs` = how long it had been at this level. */
  private trouble(okMs: number): void {
    this.slowed = false;
    this.busy = false;
    // Already small: still the same trouble.
    if (this.level === 'low' || this.level === 'min') return;
    // The time during which the estimate was not looked at proves nothing.
    const proven = this.comeback ? okMs - COMEBACK_MS : okMs;
    const forgiven = this.level === 'full' || this.level === 'calm' ? Math.max(0, Math.floor(proven / FORGIVE_MS)) : 0;
    this.troubles = Math.max(0, this.troubles - forgiven) + 1;
  }

  private holdMs(): number {
    return Math.min(LOW_HOLD_MS * 2 ** Math.max(0, this.troubles - 1), LOW_HOLD_MAX_MS);
  }

  private go(level: ScreenLevel, t: number): ScreenLevel {
    this.level = level;
    this.since = t;
    this.sentSince = null;
    this.weakCount = 0;
    this.calmFrom = null;
    this.comeback = false;
    return level;
  }
}

function fast(s: LinkSample): boolean {
  return s.estKbps !== null && s.estKbps >= FAST_KBPS;
}
