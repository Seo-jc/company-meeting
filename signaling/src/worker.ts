export interface Env {
  ROOMS: DurableObjectNamespace;
  BUG_REPORTS: DurableObjectNamespace;
  PRESENCE: DurableObjectNamespace;
  SETTINGS: DurableObjectNamespace;
  GEMINI_API_KEY?: string;
  ADMIN_PASSWORD?: string;
  TURN_TOKEN_ID?: string;
  TURN_TOKEN_SECRET?: string;
  /** B-stage: read-only key for PikRadar. Unset = the read-only path simply does not exist. */
  RADAR_READ_KEY?: string;
}

// ---------- B-stage helpers (PikRadar) ----------

/** Shown in place of the masked IP: the IP (even masked) is neither stored nor sent any more [M1]. */
const IP_MASK_PLACEHOLDER = '—';

/** Day boundary = Korea time (UTC+9, fixed offset) [M3]. Never call toISOString() on a local-time value without the shift. */
const KST_OFFSET_MS = 9 * 3600 * 1000;
function dayKey(ts: number): string {
  return new Date(ts + KST_OFFSET_MS).toISOString().slice(0, 10);
}
function kstHour(ts: number): number {
  return new Date(ts + KST_OFFSET_MS).getUTCHours();
}

const VERSION_RE = /^\d{1,4}(\.\d{1,4}){0,3}$/;
const REPORT_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;
const COUNTRY_RE = /^[A-Z0-9]{2}$/;
const ROOM_CODE_RE = /^[A-Z0-9]{4,10}$/;

/**
 * App version from the WebSocket upgrade's User-Agent: "<name>/<x.y.z> Chrome/..." (Electron puts the app
 * name/version right before Chrome). A plain browser has "Gecko) Chrome/", which does not match. null = unreadable.
 */
function parseAppVersion(ua: string | null | undefined): string | null {
  if (!ua) return null;
  const m = /(?:^|\s)[A-Za-z][\w.-]*\/(\d{1,4}\.\d{1,4}\.\d{1,4})\s+Chrome\//.exec(ua);
  return m && VERSION_RE.test(m[1]) ? m[1] : null;
}

/** Cut to `max` UTF-16 units without leaving half a surrogate pair at the end. */
function cut(s: string, max: number): string {
  if (s.length <= max) return s;
  let out = s.slice(0, max);
  const last = out.charCodeAt(out.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) out = out.slice(0, -1);
  return out;
}

/**
 * Best-effort removal of OS user-folder names (not a guarantee) [M10]. The name runs up to the next separator,
 * so spaces, Hangul and %XX are covered: C:\Users\x\, C:\\Users\\x\\, C:/Users/x/, file:///C:/Users/%ED%99%8D/, /Users/x/, /home/x/.
 */
const USER_DIR_RE = /([\\/]Users[\\/]+)([^\\/\r\n"'`<>|:*?]{1,80})/gi;
const HOME_DIR_RE = /(\/home\/)([^\\/\s"'`<>|:*?]{1,80})/gi;
const PATH_HINT_RE = /sers|home/i; // fast exit — case-insensitive, like the two patterns it guards (C:\USERS\x\ must not slip through)
function scrubPaths(s: string): string {
  if (!PATH_HINT_RE.test(s)) return s;
  return s.replace(USER_DIR_RE, '$1<user>').replace(HOME_DIR_RE, '$1<user>');
}

/**
 * Best-effort removal of OTHER PARTICIPANTS' display names from an app console line (not a guarantee).
 * The app's console buffer joins the arguments of console.log with spaces and turns objects into JSON, then
 * cuts the line at 400 chars (so a value can end without its closing quote). Two shapes carry names:
 *   [webrtc] received peers list: [{"peerId":"…","displayName":"홍길동"}]   -> JSON key, any key named like a name
 *   [webrtc] peer-joined: <peerId> <displayName>                          -> the name is the rest of the line
 * plus the same keys written in object notation (displayName: 'x'). Linear time: no nested quantifiers.
 */
const NAME_KEYS = 'displayName|peerName|userName|participantName|speakerName|submitterName';
const NAME_JSON_RE = new RegExp('("(?:' + NAME_KEYS + ')"\\s*:\\s*")((?:[^"\\\\]|\\\\.)*)', 'g');
const NAME_OBJ_RE = new RegExp('\\b((?:' + NAME_KEYS + ')\\s*[:=]\\s*)(?:\'[^\']*\'?|"[^"]*"?|[^,;}\\]\\r\\n]+)', 'g');
const PEER_JOINED_RE = /(peer-joined:[ \t]{0,8}\S{1,100}[ \t]{1,8})[\s\S]+/g; // bounded runs: no quadratic backtracking
const NAME_PLACEHOLDER = '<name>';
function scrubNames(s: string): string {
  if (s.indexOf('ame') < 0 && s.indexOf('peer-joined') < 0) return s;
  return s
    .replace(NAME_JSON_RE, '$1' + NAME_PLACEHOLDER)
    .replace(NAME_OBJ_RE, (_m, k: string) => k + NAME_PLACEHOLDER)
    .replace(PEER_JOINED_RE, '$1' + NAME_PLACEHOLDER);
}

/** First 4 characters of a client-chosen id, for logs (the whole id is a handle other peers can see — keep it out of logs). */
function shortId(v: unknown): string {
  return typeof v === 'string' ? v.slice(0, 4) : '';
}

/** Scrub every string inside a JSON-ish value (bounded depth), dropping __proto__-style keys. */
function scrubDeep(v: unknown, depth = 0): unknown {
  if (typeof v === 'string') return scrubPaths(v);
  if (depth > 6 || v === null || typeof v !== 'object') return typeof v === 'number' || typeof v === 'boolean' ? v : null;
  if (Array.isArray(v)) return v.slice(0, 50).map((x) => scrubDeep(x, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    out[scrubPaths(k)] = scrubDeep(x, depth + 1);
  }
  return out;
}

const LIMITS = {
  type: 40, severity: 16, message: 500, os: 40, arch: 16, locale: 16, tz: 64, userAgent: 300,
  roomCodeMasked: 10, userDescription: 3000, feedbackCategory: 40, submitterName: 60,
  detailsJson: 4000, logsMax: 20, logLevel: 8, logMsg: 400,
};

/** A clean, scrubbed string field (only strings are accepted; anything else is left out). */
function strField(v: unknown, max: number): string | undefined {
  if (typeof v !== 'string') return undefined;
  return cut(scrubPaths(cut(v, max + 200)), max);
}

/** A console line: user-folder names AND other participants' display names are removed before it is cut and stored. */
function logMsgField(v: unknown): string {
  if (typeof v !== 'string') return '';
  return cut(scrubNames(scrubPaths(cut(v, LIMITS.logMsg * 2))), LIMITS.logMsg);
}

/**
 * `details` allow-list. Every key the app (company-meeting v1.13.0) really sends, checked at its call sites:
 *   webrtc.ts:810  webrtc-failed        iceState iceGatheringState signalingState candidateTypes relayAvailable totalPeers
 *                                       + peerIdHash, peerName  <- NOT kept: peerName is ANOTHER participant's display name
 *   webrtc.ts:842  file-transfer-failed stage errorName error sizeMB totalPeers  (+ peerIdHash, not kept)
 *   MeetingRoom.tsx:871 screen-share    errorName error mode
 *   UpdateNotification.tsx:12 update    stage errorName error
 *   bugReporter.ts:208 js-error         filename lineno colno stack ; :240 unhandled-rejection  stack
 * Anything else (the app's future keys, a forged body) is dropped: a name can no longer ride along in a key we never
 * looked at. kind: s = string (cut to n, path-scrubbed), n = finite number, b = boolean, a = array of short strings.
 */
const DETAILS_ALLOW: Record<string, { kind: 's' | 'n' | 'b' | 'a'; max?: number }> = {
  stage: { kind: 's', max: 40 }, errorName: { kind: 's', max: 60 }, error: { kind: 's', max: 300 }, mode: { kind: 's', max: 16 },
  iceState: { kind: 's', max: 32 }, iceGatheringState: { kind: 's', max: 32 }, signalingState: { kind: 's', max: 32 },
  candidateTypes: { kind: 'a', max: 20 }, relayAvailable: { kind: 'b' }, totalPeers: { kind: 'n' }, sizeMB: { kind: 'n' },
  filename: { kind: 's', max: 300 }, lineno: { kind: 'n' }, colno: { kind: 'n' }, stack: { kind: 's', max: 1600 },
};
function pickDetails(d: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(DETAILS_ALLOW)) {
    if (!Object.prototype.hasOwnProperty.call(d, k)) continue;
    const spec = DETAILS_ALLOW[k];
    const v = d[k];
    if (spec.kind === 's') {
      if (typeof v === 'string') out[k] = cut(scrubPaths(cut(v, (spec.max as number) + 200)), spec.max as number);
    } else if (spec.kind === 'n') {
      if (typeof v === 'number' && Number.isFinite(v)) out[k] = v;
    } else if (spec.kind === 'b') {
      if (typeof v === 'boolean') out[k] = v;
    } else if (Array.isArray(v)) {
      out[k] = v.slice(0, 10).filter((x): x is string => typeof x === 'string').map((x) => cut(x, spec.max as number));
    }
  }
  return out;
}

/**
 * Build the stored report from an allow-list of fields [M7, M10]. Unknown fields are dropped;
 * server fields (id/ts/seq/epoch/read) are added by the caller, last.
 */
function buildReportFields(raw: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const put = (k: string, v: unknown) => {
    if (v !== undefined) out[k] = v;
  };
  put('type', strField(raw.type, LIMITS.type));
  put('severity', strField(raw.severity, LIMITS.severity));
  put('message', strField(raw.message, LIMITS.message));
  if (raw.appVersion !== undefined) {
    out.appVersion = typeof raw.appVersion === 'string' && VERSION_RE.test(raw.appVersion) ? raw.appVersion : '?';
  }
  put('os', strField(raw.os, LIMITS.os));
  put('arch', strField(raw.arch, LIMITS.arch));
  put('locale', strField(raw.locale, LIMITS.locale));
  put('tz', strField(raw.tz, LIMITS.tz));
  put('userAgent', strField(raw.userAgent, LIMITS.userAgent));
  put('roomCodeMasked', strField(raw.roomCodeMasked, LIMITS.roomCodeMasked));
  if (Number.isInteger(raw.participantCount) && (raw.participantCount as number) >= 0 && (raw.participantCount as number) <= 999) {
    out.participantCount = raw.participantCount;
  }
  if (raw.details !== undefined) {
    let details: Record<string, unknown> = {};
    if (raw.details && typeof raw.details === 'object' && !Array.isArray(raw.details)) {
      let size = Infinity;
      try {
        size = JSON.stringify(raw.details).length;
      } catch {
        // stays Infinity -> {}
      }
      if (size <= LIMITS.detailsJson) details = pickDetails(raw.details as Record<string, unknown>);
    }
    out.details = details;
  }
  put('userDescription', strField(raw.userDescription, LIMITS.userDescription));
  put('feedbackCategory', strField(raw.feedbackCategory, LIMITS.feedbackCategory));
  put('submitterName', strField(raw.submitterName, LIMITS.submitterName));
  if (Array.isArray(raw.logs)) {
    const logs: Array<{ level: string; ts: number; msg: string }> = [];
    for (const l of raw.logs.slice(0, LIMITS.logsMax)) {
      if (!l || typeof l !== 'object') continue;
      const e = l as Record<string, unknown>;
      logs.push({
        level: strField(e.level, LIMITS.logLevel) ?? '',
        ts: typeof e.ts === 'number' && Number.isFinite(e.ts) ? e.ts : 0,
        msg: logMsgField(e.msg),
      });
    }
    out.logs = logs;
  }
  return out;
}

/** Report time = what the app sent, clamped to [now-30d, now]; missing/odd -> now. [M7] */
function clampReportTs(v: unknown, now: number): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return now;
  return Math.min(now, Math.max(now - 30 * 86400_000, Math.floor(v)));
}

function randomToken(len: number): string {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789';
  const bytes = crypto.getRandomValues(new Uint8Array(len));
  let s = '';
  for (const b of bytes) s += alphabet[b % alphabet.length];
  return s;
}

/**
 * Fixed one-minute windows per key, in the Durable Object's memory only. Nothing here is stored, logged or
 * returned: the key is the IP/64 string handed over by the front door. A request refused here is NOT counted.
 */
class RateBuckets {
  private map = new Map<string, { count: number; start: number }>();
  private lastSweep = 0;
  constructor(private maxKeys = 10_000) {}
  /** 0 = allowed (and counted), otherwise the number of seconds to wait. */
  take(key: string, limit: number, now: number): number {
    if (now - this.lastSweep > 10_000) {
      this.lastSweep = now;
      for (const [k, v] of this.map) if (now - v.start >= 60_000) this.map.delete(k);
    }
    const b = this.map.get(key);
    if (b && now - b.start < 60_000) {
      if (b.count >= limit) return Math.max(1, Math.ceil((b.start + 60_000 - now) / 1000));
      b.count++;
      return 0;
    }
    if (!b && this.map.size >= this.maxKeys) {
      const first = this.map.keys().next().value;
      if (first !== undefined) this.map.delete(first);
    }
    this.map.set(key, { count: 1, start: now });
    return 0;
  }
}

/** Ceiling on annotation messages per connection per second. */
const ANNOTATION_MAX_PER_SEC = 40;
const ANNOTATION_KINDS = ['point', 'stroke', 'shape', 'text', 'clear', 'permission'];
const ANNOTATION_MAX_POINTS = 800;
const ANNOTATION_MAX_TEXT = 200;

/** A normalized coordinate: a finite number inside the video frame. */
function isUnit(n: unknown): boolean {
  return typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 1;
}

/**
 * Annotations are relayed untouched, so anything malformed is dropped here
 * rather than left for every client to defend against.
 */
function isValidAnnotation(msg: any): boolean {
  if (typeof msg.screenOwnerId !== 'string' || !msg.screenOwnerId) return false;
  const body = msg.body;
  if (!body || typeof body !== 'object') return false;
  if (!ANNOTATION_KINDS.includes(body.kind)) return false;

  switch (body.kind) {
    case 'point':
      return isUnit(body.x) && isUnit(body.y);
    case 'stroke':
      if (typeof body.id !== 'string') return false;
      if (body.phase !== 'update' && body.phase !== 'end') return false;
      if (!Array.isArray(body.pts)) return false;
      if (body.pts.length === 0 || body.pts.length % 2 !== 0) return false;
      if (body.pts.length > ANNOTATION_MAX_POINTS * 2) return false;
      return body.pts.every(isUnit);
    case 'shape':
      if (typeof body.id !== 'string') return false;
      if (body.tool !== 'arrow' && body.tool !== 'rect') return false;
      return isUnit(body.x1) && isUnit(body.y1) && isUnit(body.x2) && isUnit(body.y2);
    case 'text':
      if (typeof body.id !== 'string') return false;
      if (typeof body.text !== 'string' || body.text.length > ANNOTATION_MAX_TEXT) return false;
      return isUnit(body.x) && isUnit(body.y);
    case 'clear':
      return body.scope === 'mine' || body.scope === 'all';
    case 'permission':
      return typeof body.allowed === 'boolean';
    default:
      return false;
  }
}

/**
 * Meeting minutes (Yjs) relay. The server never stores or inspects the content:
 * it only checks the envelope, caps the size and rate, and forwards it. `data`
 * is the base64 of a Yjs state vector (sync1) / diff (sync2) / update (update).
 */
const MINUTES_KINDS = ['sync1', 'sync2', 'update'];
const MINUTES_MAX_PER_SEC = 30;
// Per-connection byte budget (sum of `data` lengths) per second. The message count alone does not
// bound the traffic: 30 x 200,000 chars is ~6 MB/s from one sender, every byte of it fanned out to
// the whole room. One full-document sync2 (<= ~1 MB) still fits, three per second at most.
const MINUTES_MAX_BYTES_PER_SEC = 3_000_000;
// NOTE: the real ceiling is lower than this constant. workerd closes a WebSocket (1009) when one
// message exceeds 1 MiB (1,048,576 bytes) BEFORE this code runs, so a sync2 above ~1,048,000
// chars never gets here — the sender is disconnected instead. (Measured on local workerd 3.114;
// production limit not confirmed.) The client (src/lib/minutes/provider.ts) therefore stops at
// 1,000,000 chars per JSON message and never sends more.
const MINUTES_MAX_DATA_SYNC2 = 1_500_000;
const MINUTES_MAX_DATA_OTHER = 200_000;
const BASE64_BODY = /^[A-Za-z0-9+/]+={0,2}$/;

function isValidMinutes(msg: any): boolean {
  if (typeof msg.kind !== 'string' || !MINUTES_KINDS.includes(msg.kind)) return false;
  // `to` is optional (absent/null = broadcast); when present it must name a peer.
  if (msg.to != null && (typeof msg.to !== 'string' || msg.to.length === 0)) return false;
  if (typeof msg.data !== 'string' || msg.data.length === 0) return false;
  const max = msg.kind === 'sync2' ? MINUTES_MAX_DATA_SYNC2 : MINUTES_MAX_DATA_OTHER;
  if (msg.data.length > max) return false;
  return BASE64_BODY.test(msg.data);
}

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

// ---------- hello (joining a room) ----------
// peerId is made by the client (crypto.randomUUID). It is not a secret — every other peer is told it —
// so on its own it proves nothing. The client therefore also sends a random `sessionKey` that only it
// knows; a second connection claiming the same peerId replaces the first only if the key matches.
// (The app makes UUIDs, but only the size and "no control characters" are enforced so no client version is locked out.)
// eslint-disable-next-line no-control-regex
const PEER_ID_RE = /^[^\u0000-\u001f\u007f]{1,64}$/;
const SESSION_KEY_RE = /^[A-Za-z0-9_-]{16,64}$/;
const DISPLAY_NAME_MAX = 100;
/** How long a departed peer's key is remembered, so its peerId cannot be taken over the moment it drops. */
const RECENT_KEY_TTL_MS = 2 * 60 * 1000;

// ---------- admin password gate (shared by every endpoint that takes ADMIN_PASSWORD) ----------

/**
 * The address the failed-attempt counter is keyed on. IPv4 as is; IPv6 reduced to its /64 so that
 * rotating the host part of an address (a /64 is one subscriber's) does not reset the counter.
 */
function clientKeyOf(request: Request): string {
  const ip = (request.headers.get('CF-Connecting-IP') ?? '').trim().toLowerCase();
  if (!ip) return 'unknown';
  if (!ip.includes(':')) return ip;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(ip);
  if (mapped) return mapped[1];
  const bare = ip.split('%')[0];
  const dbl = bare.indexOf('::');
  const head = (dbl < 0 ? bare : bare.slice(0, dbl)).split(':').filter((g) => g !== '');
  const tail = dbl < 0 ? [] : bare.slice(dbl + 2).split(':').filter((g) => g !== '');
  const groups = dbl < 0 ? head : [...head, ...Array(Math.max(0, 8 - head.length - tail.length)).fill('0'), ...tail];
  return 'v6:' + groups.slice(0, 4).map((g) => g.padStart(4, '0')).join(':');
}

/**
 * Checks the admin password through SettingsDO, which keeps the failed-attempt counter (a Worker isolate's
 * memory is neither shared nor durable). Returns null when the password is right, else the Response to send.
 * `unconfigured`: what to answer when ADMIN_PASSWORD is not set — 'say' = 503 (as /api/auth always did),
 * 'hide' = the same 401 as a wrong password (as the other endpoints always did).
 */
async function requireAdmin(
  request: Request,
  env: Env,
  password: unknown,
  unconfigured: 'say' | 'hide',
  /** 'read' = the read-only PikRadar key is accepted as well (list/presence/stats only). Default: admin only. */
  scope: 'admin' | 'read' = 'admin'
): Promise<Response | null> {
  const obj = env.SETTINGS.get(env.SETTINGS.idFromName('global'));
  const resp = await obj.fetch(
    new Request('https://internal/verify', {
      method: 'POST',
      body: JSON.stringify({ password: typeof password === 'string' ? password : '', scope }),
      // Set here, never taken from the caller: it keys the failed-attempt limit.
      headers: { 'X-Client-Ip': clientKeyOf(request) },
    })
  );
  if (resp.ok) return null;
  const json = { 'Content-Type': 'application/json', ...CORS_HEADERS };
  if (resp.status === 429) {
    const headers: Record<string, string> = { ...json };
    const retryAfter = resp.headers.get('Retry-After');
    if (retryAfter) headers['Retry-After'] = retryAfter;
    return new Response(await resp.text(), { status: 429, headers });
  }
  if (resp.status === 503 && unconfigured === 'say') {
    return new Response(JSON.stringify({ error: 'admin not configured' }), { status: 503, headers: json });
  }
  return new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401, headers: json });
}

const SUMMARY_PROMPT = `너는 한국어 회의록 요약 보조자다. 주어진 한국어 회의 발화록을 읽고 핵심 안건과 Action Item을 추출한다.

규칙:
- 출력은 반드시 JSON 객체. 다른 텍스트나 마크다운 금지.
- 형식: {"bullets":["핵심1","핵심2",...],"actions":["담당자: 할 일 (기한)",...]}
- bullets: 회의에서 논의된 주요 안건/결정사항. 3~6개. 각 항목 1줄, 50자 이내.
- actions: 명확하게 "누가 무엇을 한다"가 드러나는 항목만. 없으면 빈 배열 [].
- 발화록에 없는 내용은 추측하지 말 것.
- 정중한 어조의 명사형 종결 ("논의함", "검토 예정").

발화록:
`;

async function handleSummarize(request: Request, env: Env): Promise<Response> {
  const apiKey = (env.GEMINI_API_KEY ?? '').trim();
  if (!apiKey) {
    return new Response(
      JSON.stringify({ error: 'GEMINI_API_KEY not configured' }),
      { status: 503, headers: { 'Content-Type': 'application/json', ...CORS_HEADERS } }
    );
  }

  let body: any;
  try {
    body = await request.json();
  } catch {
    return new Response(
      JSON.stringify({ error: 'Invalid JSON' }),
      { status: 400, headers: { 'Content-Type': 'application/json', ...CORS_HEADERS } }
    );
  }

  const items = Array.isArray(body?.transcripts) ? body.transcripts : [];
  if (items.length === 0) {
    return new Response(
      JSON.stringify({ bullets: [], actions: [] }),
      { headers: { 'Content-Type': 'application/json', ...CORS_HEADERS } }
    );
  }

  const transcriptText = items
    .map((t: any) => `[${t.time}] ${t.speaker}: ${t.text}`)
    .join('\n');

  const fullPrompt = SUMMARY_PROMPT + transcriptText;

  const geminiUrl = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${apiKey}`;
  const geminiBody = {
    contents: [{ parts: [{ text: fullPrompt }] }],
    generationConfig: {
      temperature: 0.3,
      responseMimeType: 'application/json',
    },
  };

  try {
    const geminiResp = await fetch(geminiUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(geminiBody),
    });

    if (!geminiResp.ok) {
      const errText = await geminiResp.text();
      console.error('Gemini API error', geminiResp.status, errText);
      return new Response(
        JSON.stringify({ error: `Gemini API ${geminiResp.status}` }),
        { status: 502, headers: { 'Content-Type': 'application/json', ...CORS_HEADERS } }
      );
    }

    const result: any = await geminiResp.json();
    const text =
      result?.candidates?.[0]?.content?.parts?.[0]?.text ?? '{}';

    let parsed: any = {};
    try {
      parsed = JSON.parse(text);
    } catch {
      // Try to extract JSON from text
      const m = text.match(/\{[\s\S]*\}/);
      if (m) {
        try {
          parsed = JSON.parse(m[0]);
        } catch {
          parsed = {};
        }
      }
    }

    const bullets = Array.isArray(parsed.bullets) ? parsed.bullets : [];
    const actions = Array.isArray(parsed.actions) ? parsed.actions : [];

    return new Response(JSON.stringify({ bullets, actions }), {
      headers: { 'Content-Type': 'application/json', ...CORS_HEADERS },
    });
  } catch (err) {
    console.error('Summarize error', err);
    return new Response(
      JSON.stringify({ error: 'Internal error' }),
      { status: 500, headers: { 'Content-Type': 'application/json', ...CORS_HEADERS } }
    );
  }
}

/** logo <= 400,000 chars + name/docNo/password and JSON overhead, with headroom. */
const COMPANY_MAX_BODY_BYTES = 450_000;
/** Public bug-report body ceiling. Above this the body is dropped unparsed (200 + dropped) [M7]. */
const REPORT_MAX_BODY_BYTES = 256 * 1024;
/** An over-limit report body is read-and-discarded up to this much so the sender receives the reply (see readTextLimited). */
const REPORT_DRAIN_BYTES = 4 * 1024 * 1024;

const PING_MAX_BODY_BYTES = 1024;
const PING_DRAIN_BYTES = 16 * 1024;
const INSTALL_ID_RE = /^[A-Za-z0-9-]{8,64}$/;
const INSTALL_OS_MAX = 40;
/** Keeps only plain label characters, trims, and caps the length. */
function cleanOs(v: unknown): string {
  if (typeof v !== 'string') return '';
  return cut(v.replace(/[^A-Za-z0-9 ._()\-]/g, '').trim(), INSTALL_OS_MAX);
}

function jsonHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return { 'Content-Type': 'application/json', ...CORS_HEADERS, ...extra };
}

/**
 * Body of an admin-door request as a plain object. A broken body, JSON `null`, a number, a string or an array all become {}
 * (so `payload.password` is undefined and the door answers 401, never a 500 from reading a property of null).
 */
async function readAdminPayload(request: Request): Promise<Record<string, unknown>> {
  try {
    const p: unknown = await request.json();
    if (!p || typeof p !== 'object' || Array.isArray(p)) return {};
    return p as Record<string, unknown>;
  } catch {
    return {};
  }
}

/**
 * Read a request body as text, giving up (null) once it exceeds `maxBytes`.
 * Checks Content-Length first, then counts while streaming, so a chunked body
 * with no declared length cannot be buffered without bound.
 */
async function readTextLimited(request: Request, maxBytes: number, drainBytes = 0): Promise<string | null> {
  const declared = Number(request.headers.get('Content-Length'));
  // drainBytes > 0: an over-limit body is still read and thrown away (up to drainBytes) before answering, so the
  // sender gets the reply instead of a reset connection. Nothing over the limit is ever kept in memory.
  const drain = async (reader: ReadableStreamDefaultReader<Uint8Array>, already: number) => {
    let seen = already;
    try {
      while (seen <= drainBytes) {
        const { done, value } = await reader.read();
        if (done) return;
        seen += value.byteLength;
      }
      await reader.cancel();
    } catch {
      // ignore
    }
  };
  if (Number.isFinite(declared) && declared > maxBytes) {
    if (drainBytes > 0 && request.body) await drain(request.body.getReader(), 0);
    return null;
  }
  if (!request.body) return '';
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      if (drainBytes > 0) {
        await drain(reader, total);
      } else {
        try {
          await reader.cancel();
        } catch {
          // ignore
        }
      }
      return null;
    }
    chunks.push(value);
  }
  const buf = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    buf.set(c, offset);
    offset += c.byteLength;
  }
  return new TextDecoder().decode(buf);
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    // CORS preflight
    if (request.method === 'OPTIONS') {
      return new Response(null, { headers: CORS_HEADERS });
    }

    if (url.pathname === '/health') {
      return new Response('ok');
    }

    // ============== AI summary: not wired up ==============
    // The summary routes are intentionally not exposed. The client must never
    // receive GEMINI_API_KEY — credentials stay server-side. When this feature
    // is built for real, call Gemini from the Worker and put the route behind
    // authentication, the way /api/bugs and /api/presence are.
    // handleSummarize()/SUMMARY_PROMPT are kept below only as a starting point.

    // ============== TURN credentials proxy ==============
    if (url.pathname === '/api/turn-credentials' && request.method === 'GET') {
      const tokenId = (env.TURN_TOKEN_ID ?? '').trim();
      const tokenSecret = (env.TURN_TOKEN_SECRET ?? '').trim();
      if (!tokenId || !tokenSecret) {
        return new Response(JSON.stringify({ enabled: false }), {
          headers: { 'Content-Type': 'application/json', ...CORS_HEADERS },
        });
      }
      try {
        const resp = await fetch(
          `https://rtc.live.cloudflare.com/v1/turn/keys/${tokenId}/credentials/generate`,
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${tokenSecret}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ ttl: 86400 }),
          }
        );
        if (!resp.ok) {
          const txt = await resp.text();
          console.error('TURN credential gen failed', resp.status, txt);
          return new Response(JSON.stringify({ enabled: false, error: 'upstream' }), {
            headers: { 'Content-Type': 'application/json', ...CORS_HEADERS },
          });
        }
        const data = (await resp.json()) as {
          iceServers?: { urls?: string | string[]; username?: string; credential?: string };
        };
        return new Response(JSON.stringify({ enabled: true, iceServers: data.iceServers }), {
          headers: { 'Content-Type': 'application/json', ...CORS_HEADERS },
        });
      } catch (err) {
        console.error('TURN credential error', err);
        return new Response(JSON.stringify({ enabled: false, error: 'exception' }), {
          headers: { 'Content-Type': 'application/json', ...CORS_HEADERS },
        });
      }
    }
    // ============== End TURN ==============

    // ============== Bug reports API ==============
    if (url.pathname === '/api/report' && request.method === 'POST') {
      // Oversized bodies are dropped unparsed: 200 + dropped (never 4xx — the app would resend forever) [M7].
      const body = await readTextLimited(request, REPORT_MAX_BODY_BYTES, REPORT_DRAIN_BYTES);
      if (body === null) {
        return new Response(JSON.stringify({ dropped: true }), { headers: jsonHeaders() });
      }
      const id = env.BUG_REPORTS.idFromName('global');
      const obj = env.BUG_REPORTS.get(id);
      const resp = await obj.fetch(
        // A fresh internal request: the IP/64 header is set here, never copied from the caller.
        new Request('https://internal/add', {
          method: 'POST',
          body,
          headers: { 'X-Radar-Ip64': clientKeyOf(request) },
        })
      );
      const text = await resp.text();
      const extra: Record<string, string> = {};
      const retryAfter = resp.headers.get('Retry-After');
      if (retryAfter) extra['Retry-After'] = retryAfter;
      return new Response(text, { status: resp.status, headers: jsonHeaders(extra) });
    }

    if (url.pathname === '/api/bugs' && request.method === 'POST') {
      const payload = await readAdminPayload(request);
      const denied = await requireAdmin(request, env, payload.password, 'hide', 'read');
      if (denied) return denied;
      const id = env.BUG_REPORTS.idFromName('global');
      const obj = env.BUG_REPORTS.get(id);
      const limitN = Number(payload.limit ?? 50);
      const offsetN = Number(payload.offset ?? 0);
      const qs = new URLSearchParams({
        limit: String(Number.isFinite(limitN) ? Math.min(1000, Math.max(1, Math.floor(limitN))) : 50),
        offset: String(Number.isFinite(offsetN) ? Math.max(0, Math.floor(offsetN)) : 0),
      });
      if (typeof payload.since_seq === 'number' && Number.isInteger(payload.since_seq) && payload.since_seq >= 0) {
        qs.set('since_seq', String(payload.since_seq));
      }
      const resp = await obj.fetch(new Request(`https://internal/list?${qs}`));
      const text = await resp.text();
      return new Response(text, {
        status: resp.status,
        headers: { 'Content-Type': 'application/json', ...CORS_HEADERS },
      });
    }

    if (url.pathname.startsWith('/api/bugs/') && request.method === 'POST') {
      const payload = await readAdminPayload(request);
      // Admin only, whatever the action: this one path both marks-as-read AND deletes [M9].
      const denied = await requireAdmin(request, env, payload.password, 'hide', 'admin');
      if (denied) return denied;
      const action = payload.action ?? 'read';
      if (action !== 'read' && action !== 'delete') {
        return new Response(JSON.stringify({ error: 'bad action' }), { status: 400, headers: jsonHeaders() });
      }
      const reportId = url.pathname.split('/')[3];
      const id = env.BUG_REPORTS.idFromName('global');
      const obj = env.BUG_REPORTS.get(id);
      const resp = await obj.fetch(
        new Request(`https://internal/${action}/${reportId}`, { method: 'POST' })
      );
      const text = await resp.text();
      return new Response(text, {
        status: resp.status,
        headers: { 'Content-Type': 'application/json', ...CORS_HEADERS },
      });
    }

    if (url.pathname === '/api/auth' && request.method === 'POST') {
      const payload = await readAdminPayload(request);
      const denied = await requireAdmin(request, env, payload.password, 'say');
      if (denied) return denied;
      return new Response(JSON.stringify({ ok: true }), {
        headers: { 'Content-Type': 'application/json', ...CORS_HEADERS },
      });
    }
    // ============== End bug reports API ==============

    // ============== Install ping (public, anonymous) ==============
    // Size and shape are checked here only; counting happens in PresenceDO. Anything unusable is answered 200 + dropped
    // (never 4xx).
    if (url.pathname === '/api/ping' && request.method === 'POST') {
      const dropped = () => new Response(JSON.stringify({ ok: true, dropped: true }), { headers: jsonHeaders() });
      let text: string | null;
      try {
        text = await readTextLimited(request, PING_MAX_BODY_BYTES, PING_DRAIN_BYTES);
      } catch {
        return dropped(); // e.g. the connection dropped while the body was being sent
      }
      if (text === null) return dropped();
      let raw: unknown;
      try {
        raw = JSON.parse(text);
      } catch {
        return dropped();
      }
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return dropped();
      const r = raw as Record<string, unknown>;
      if (typeof r.id !== 'string' || !INSTALL_ID_RE.test(r.id)) return dropped();
      const clean = {
        id: r.id,
        version: typeof r.version === 'string' && VERSION_RE.test(r.version) ? r.version : '?',
        os: cleanOs(r.os),
      };
      try {
        const resp = await env.PRESENCE.get(env.PRESENCE.idFromName('global')).fetch(
          new Request('https://internal/ping', {
            method: 'POST',
            body: JSON.stringify(clean),
            // A fresh internal request: the IP/64 header is set here (memory-only counting in the object), never copied from the caller.
            headers: { 'X-Radar-Ip64': clientKeyOf(request) },
          })
        );
        if (!resp.ok) return dropped();
        return new Response(await resp.text(), { headers: jsonHeaders() });
      } catch {
        return dropped();
      }
    }
    // ============== End install ping ==============

    // ============== Presence (realtime, NOT persisted) ==============
    if (url.pathname === '/api/presence' && request.method === 'POST') {
      const payload = await readAdminPayload(request);
      const denied = await requireAdmin(request, env, payload.password, 'hide', 'read');
      if (denied) return denied;
      // 1) Ask PresenceDO which rooms currently have participants (codes only).
      const presId = env.PRESENCE.idFromName('global');
      const pres = env.PRESENCE.get(presId);
      const activeResp = await pres.fetch(new Request('https://internal/active-rooms?limit=' + MAX_PRESENCE_ROOMS));
      const { rooms, roomsOmitted, participantsOmitted } = (await activeResp.json()) as { rooms: string[]; roomsOmitted?: number; participantsOmitted?: number };

      // 2) Fan out to each active room and collect LIVE participant info.
      //    This data lives only in the live WebSocket attachment — nothing stored.
      const all: Array<Record<string, unknown>> = [];
      await Promise.all(
        rooms.map(async (code) => {
          try {
            const rid = env.ROOMS.idFromName(code);
            const r = env.ROOMS.get(rid);
            const resp = await r.fetch(new Request('https://internal/presence'));
            if (!resp.ok) return;
            const data = (await resp.json()) as { participants: Array<Record<string, unknown>> };
            for (const p of data.participants) {
              all.push({ ...p, roomCode: code });
            }
            // Nobody in the room (judged by live sockets): drop a counter a missed "leave" left behind,
            // so dead rooms do not make every poll wake their Room objects [M6].
            if (data.participants.length === 0) {
              await pres.fetch(
                new Request('https://internal/room-empty', {
                  method: 'POST',
                  body: JSON.stringify({ roomCode: code }),
                })
              );
            }
          } catch {
            // room may have just emptied; skip
          }
        })
      );

      return new Response(
        JSON.stringify({ api: 2, now: Date.now(), participants: all, roomsOmitted: roomsOmitted ?? 0, participantsOmitted: participantsOmitted ?? 0 }),
        {
          headers: {
            'Content-Type': 'application/json',
            'Cache-Control': 'no-store',
            ...CORS_HEADERS,
          },
        }
      );
    }

    if (url.pathname === '/api/stats' && request.method === 'POST') {
      const payload = await readAdminPayload(request);
      const denied = await requireAdmin(request, env, payload.password, 'hide', 'read');
      if (denied) return denied;
      const presId = env.PRESENCE.idFromName('global');
      const pres = env.PRESENCE.get(presId);
      const resp = await pres.fetch(new Request('https://internal/stats'));
      let text = await resp.text();
      // `throttled` = days -> how many public writes were refused or held back by the write budgets. PresenceDO
      // (join/leave) and BugReportsDO (reports) each count their own; the two are added up per day here.
      if (resp.ok) {
        try {
          const j = JSON.parse(text) as Record<string, unknown>;
          const mine = (j.throttled ?? {}) as Record<string, number>;
          let other: Record<string, number> = {};
          let fails: Record<string, number> = {};
          try {
            const rr = await env.BUG_REPORTS.get(env.BUG_REPORTS.idFromName('global')).fetch(new Request('https://internal/throttled'));
            if (rr.ok) other = ((await rr.json()) as { throttled?: Record<string, number> }).throttled ?? {};
          } catch {
            // the reports object is unreachable: the presence part alone is still true
          }
          try {
            const sr = await env.SETTINGS.get(env.SETTINGS.idFromName('global')).fetch(new Request('https://internal/throttled'));
            if (sr.ok) fails = ((await sr.json()) as { throttled?: Record<string, number> }).throttled ?? {};
          } catch {
            // same for the wrong-password budget
          }
          j.throttled = mergeThrottled(mergeThrottled(mine, other), fails);
          // Same refusals split by cause (one object each): report = /api/report, presence = join/leave, auth = wrong-password records.
          // A cause with no refusal has no key.
          const by: Record<string, Record<string, number>> = {};
          for (const [cause, m] of [['report', mergeThrottled(other, {})], ['presence', mergeThrottled(mine, {})], ['auth', mergeThrottled(fails, {})]] as const) {
            if (Object.keys(m).length > 0) by[cause] = m;
          }
          j.throttledBy = by;
          text = JSON.stringify(j);
        } catch {
          // not JSON: pass it on untouched
        }
      }
      return new Response(text, {
        status: resp.status,
        headers: { 'Content-Type': 'application/json', ...CORS_HEADERS },
      });
    }
    // ============== End presence/stats ==============

    // ============== Company form settings (logo / name / doc no.) ==============
    // Public read (every PC fetches it, then caches); admin-only write.
    if (url.pathname === '/api/company' && request.method === 'GET') {
      const obj = env.SETTINGS.get(env.SETTINGS.idFromName('global'));
      const resp = await obj.fetch(new Request('https://internal/get'));
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        ...CORS_HEADERS,
      };
      if (resp.ok) headers['Cache-Control'] = 'max-age=60';
      return new Response(await resp.text(), { status: resp.status, headers });
    }

    if (url.pathname === '/api/company' && request.method === 'POST') {
      // Cap the body before buffering it: only the logo is large (<= 400,000 chars).
      const text = await readTextLimited(request, COMPANY_MAX_BODY_BYTES);
      if (text === null) {
        return new Response(JSON.stringify({ error: 'payload too large' }), {
          status: 413,
          headers: { 'Content-Type': 'application/json', ...CORS_HEADERS },
        });
      }
      const obj = env.SETTINGS.get(env.SETTINGS.idFromName('global'));
      const resp = await obj.fetch(
        new Request('https://internal/set', {
          method: 'POST',
          body: text,
          // Set here, never taken from the caller: it keys the failed-attempt limit.
          headers: { 'X-Client-Ip': clientKeyOf(request) },
        })
      );
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        ...CORS_HEADERS,
      };
      const retryAfter = resp.headers.get('Retry-After');
      if (retryAfter) headers['Retry-After'] = retryAfter;
      return new Response(await resp.text(), { status: resp.status, headers });
    }
    // ============== End company settings ==============

    const debugMatch = url.pathname.match(/^\/room\/([A-Z0-9]{4,10})\/debug$/);
    if (debugMatch) {
      const id = env.ROOMS.idFromName(debugMatch[1]);
      return env.ROOMS.get(id).fetch(request);
    }

    const match = url.pathname.match(/^\/room\/([A-Z0-9]{4,10})$/);
    if (!match) return new Response('Not found', { status: 404 });

    const roomCode = match[1];
    const id = env.ROOMS.idFromName(roomCode);
    const room = env.ROOMS.get(id);
    return room.fetch(request);
  },
};

type Geo = {
  country: string | null;
  city: string | null;
  region: string | null;
  /** Older sockets (accepted before B) may still carry this in their attachment; it is never read or sent. */
  ipMasked?: string;
};

/** What the upgrade request knew, kept per socket until 'hello' (no peerId here, so getAttachment() sees null) [M5]. */
type PreHello = { geo: Geo; appVersion: string | null; roomCode: string };

type Attachment =
  | {
      peerId: string;
      displayName: string;
      geo?: Geo;
      connectedAt?: number;
      /** The client's secret for this peerId (see PEER_ID_RE). Never sent to anyone. Absent for older clients. */
      sessionKey?: string;
      /** App version read from the upgrade's User-Agent; absent/null when unreadable [M2]. */
      appVersion?: string | null;
      /** Kept in the socket so a Room that slept still knows its code when this socket leaves [M6]. */
      roomCode?: string;
    }
  | null;

export class Room {
  private state: DurableObjectState;
  private env: Env;
  private roomCode = '';
  // peerId -> session key of a peer that just left, so the id cannot be taken over while the real owner reconnects.
  // Memory only: a room that went to sleep simply forgets, which only loosens this extra guard.
  private recentKeys = new Map<string, { key: string; until: number }>();
  // (B: the single shared `pendingGeo` slot is gone — what the upgrade saw is kept per socket, see PreHello.)
  // Annotation flood protection, per connection. Cleared when the socket closes.
  private annotationRate = new Map<WebSocket, { count: number; windowStart: number }>();
  // Same idea for meeting-minutes sync messages.
  private minutesRate = new Map<WebSocket, { count: number; windowStart: number }>();
  private minutesBytes = new Map<WebSocket, { bytes: number; windowStart: number }>();

  constructor(state: DurableObjectState, env: Env) {
    this.state = state;
    this.env = env;
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    // Internal: live presence list for this room (admin fan-out). Not persisted.
    if (url.pathname === '/presence') {
      const participants = this.state
        .getWebSockets()
        .map((ws) => {
          const att = this.getAttachment(ws);
          if (!att?.peerId) return null;
          return {
            displayName: att.displayName,
            country: att.geo?.country ?? null,
            city: att.geo?.city ?? null,
            region: att.geo?.region ?? null,
            ipMasked: IP_MASK_PLACEHOLDER,
            connectedAt: att.connectedAt ?? null,
            appVersion: att.appVersion ?? null,
          };
        })
        .filter((p) => p !== null);
      return new Response(JSON.stringify({ participants }), {
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
      });
    }

    if (url.pathname.endsWith('/debug') && request.method === 'GET') {
      const sockets = this.state.getWebSockets();
      // Only count peers that completed 'hello' (have attachment) — real participants.
      const peers = sockets
        .map((ws) => {
          const att = this.getAttachment(ws);
          // No display names and no peerId: this URL needs no login, room codes are guessable, and an
          // older client without a session key could lose its seat to someone who knows the peerId [M1, OQ-5].
          return att?.peerId ? {} : null;
        })
        .filter((p) => p !== null);
      return new Response(
        JSON.stringify({ wsCount: peers.length }, null, 2),
        {
          headers: {
            'Content-Type': 'application/json',
            'Cache-Control': 'no-store',
            ...CORS_HEADERS,
          },
        }
      );
    }

    const upgrade = request.headers.get('Upgrade');
    if (upgrade !== 'websocket') {
      return new Response('Expected WebSocket', { status: 400 });
    }

    // Capture room code from URL (/room/CODE) so we can report to presence.
    const codeMatch = url.pathname.match(/\/room\/([A-Z0-9]{4,10})/);
    if (codeMatch) this.roomCode = codeMatch[1];

    // Capture geo from Cloudflare edge metadata (available on the upgrade request) and the app version from the
    // User-Agent. Kept on THIS socket, not in a field shared by the whole room: two people joining at once used
    // to swap countries/cities [M5]. The masked IP is no longer kept at all [M1].
    const cf = (request as Request & { cf?: Record<string, unknown> }).cf;
    const pre: PreHello = {
      geo: {
        country: (cf?.country as string) ?? null,
        city: (cf?.city as string) ?? null,
        region: (cf?.region as string) ?? null,
      },
      appVersion: parseAppVersion(request.headers.get('User-Agent')),
      roomCode: this.roomCode,
    };

    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];

    this.state.acceptWebSocket(server);
    try {
      // No peerId in it -> getAttachment() still reports "not joined yet".
      server.serializeAttachment({ pre });
    } catch (err) {
      console.error('[Room] could not keep pre-hello info', err);
    }
    console.log('[Room] accepted new WebSocket, total:', this.state.getWebSockets().length);
    return new Response(null, { status: 101, webSocket: client });
  }

  private getAttachment(ws: WebSocket): Attachment {
    try {
      const a = ws.deserializeAttachment();
      return a && typeof a === 'object' && 'peerId' in a ? (a as Attachment) : null;
    } catch {
      return null;
    }
  }

  /**
   * The room code for presence reporting. `this.roomCode` lives in memory only and is empty after the Room slept,
   * which silently dropped every "leave" (and its minutes) [M6]; the code kept in the socket's attachment survives.
   */
  private roomCodeFor(att: Attachment | null): string {
    const fromAtt = att?.roomCode;
    if (fromAtt && ROOM_CODE_RE.test(fromAtt)) return fromAtt;
    if (this.roomCode) return this.roomCode;
    // Newer runtimes expose the name an id was made from; harmless when absent.
    const name = (this.state.id as unknown as { name?: string }).name;
    return name && ROOM_CODE_RE.test(name) ? name : '';
  }

  /** Sockets that completed 'hello', not counting `except` (the one that is leaving). */
  private joinedSocketCount(except?: WebSocket): number {
    let n = 0;
    for (const s of this.state.getWebSockets()) {
      if (s === except) continue;
      if (this.getAttachment(s)?.peerId) n++;
    }
    return n;
  }

  private async reportPresence(
    action: 'join' | 'leave',
    roomCode: string,
    info: { country: string | null; durationMs?: number; appVersion?: string | null; remaining?: number }
  ): Promise<void> {
    if (!roomCode) return;
    try {
      const presId = this.env.PRESENCE.idFromName('global');
      const pres = this.env.PRESENCE.get(presId);
      await pres.fetch(
        new Request(`https://internal/${action}`, {
          method: 'POST',
          body: JSON.stringify({ roomCode, ...info }),
        })
      );
    } catch (err) {
      console.error('[Room] presence report failed', err);
    }
  }

  private broadcastExcept(skip: WebSocket, payload: unknown) {
    const text = JSON.stringify(payload);
    let sent = 0;
    for (const ws of this.state.getWebSockets()) {
      if (ws === skip) continue;
      try {
        ws.send(text);
        sent++;
      } catch (err) {
        console.error('[Room] broadcast send failed', err);
      }
    }
    console.log('[Room] broadcast', (payload as any).type, 'to', sent, 'peers');
  }

  private broadcastSync() {
    const peers: Array<{ peerId: string; displayName: string }> = [];
    for (const ws of this.state.getWebSockets()) {
      const att = this.getAttachment(ws);
      if (att) peers.push({ peerId: att.peerId, displayName: att.displayName });
    }
    const text = JSON.stringify({ type: 'sync', peers });
    for (const ws of this.state.getWebSockets()) {
      try {
        ws.send(text);
      } catch {
        // ignore
      }
    }
    console.log('[Room] broadcast sync with', peers.length, 'peers');
  }

  private sendToPeerId(targetPeerId: string, payload: unknown) {
    const text = JSON.stringify(payload);
    for (const ws of this.state.getWebSockets()) {
      const att = this.getAttachment(ws);
      if (att?.peerId === targetPeerId) {
        try {
          ws.send(text);
        } catch (err) {
          console.error('[Room] sendToPeerId failed', err);
        }
        return;
      }
    }
    console.warn('[Room] sendToPeerId: target not found', shortId(targetPeerId));
  }

  async webSocketMessage(ws: WebSocket, message: ArrayBuffer | string) {
    let msg: any;
    try {
      const text =
        typeof message === 'string' ? message : new TextDecoder().decode(message);
      msg = JSON.parse(text);
    } catch {
      return;
    }

    // Keepalive: client pings periodically to keep the (otherwise idle) WebSocket
    // alive through NAT/proxy idle timeouts. Reply with pong.
    if (msg.type === 'ping') {
      try {
        ws.send(JSON.stringify({ type: 'pong' }));
      } catch {
        // ignore
      }
      return;
    }

    if (msg.type === 'hello') {
      // Shape check: ids and names come from the client, and are echoed to every peer.
      if (typeof msg.peerId !== 'string' || !PEER_ID_RE.test(msg.peerId)) return;
      msg.displayName = typeof msg.displayName === 'string' ? msg.displayName.slice(0, DISPLAY_NAME_MAX) : '';
      const sessionKey: string | undefined =
        typeof msg.sessionKey === 'string' && SESSION_KEY_RE.test(msg.sessionKey) ? msg.sessionKey : undefined;
      console.log('[Room] hello from', shortId(msg.peerId));

      // Whose peerId is this? Another connection may take it over only with the same session key, otherwise
      // anyone who has seen the peers list could kick a participant out and then speak as them
      // (the `from` checks below only compare against this id).
      const now0 = Date.now();
      const recent = this.recentKeys.get(msg.peerId);
      let taken = !!recent && recent.until > now0 && recent.key !== sessionKey;
      if (!taken) {
        for (const other of this.state.getWebSockets()) {
          if (other === ws) continue;
          const prev = this.getAttachment(other);
          if (prev && prev.peerId === msg.peerId && prev.sessionKey && prev.sessionKey !== sessionKey) {
            taken = true;
            break;
          }
        }
      }
      if (taken) {
        console.warn('[Room] hello refused: peer id already in use by another session', shortId(msg.peerId));
        try {
          ws.close(1008, 'peer id in use');
        } catch {
          // already gone
        }
        return;
      }
      this.recentKeys.delete(msg.peerId);

      // Retire any earlier session of this same peer. A dropped network leaves
      // the old socket half-open here until a send to it fails; when it finally
      // closes, announcing `peer-left` then would tear down the connections the
      // peer has just rebuilt over its new socket. Announce the old session's
      // exit now — before the fresh offers arrive, so everyone drops their stale
      // connection first — and detach it so its eventual close stays silent.
      const retired = new Set<WebSocket>();
      for (const other of this.state.getWebSockets()) {
        if (other === ws) continue;
        const prev = this.getAttachment(other);
        if (!prev || prev.peerId !== msg.peerId) continue;
        other.serializeAttachment(null);
        this.annotationRate.delete(other);
        this.minutesRate.delete(other);
        this.minutesBytes.delete(other);
        // No `remaining`: the same peer is joining again right now, so this is a plain -1 (not "the room is empty").
        void this.reportPresence('leave', this.roomCodeFor(prev), {
          country: prev.geo?.country ?? null,
          durationMs: prev.connectedAt ? Date.now() - prev.connectedAt : 0,
        });
        try {
          other.close(1000, 'replaced by a newer session');
        } catch {
          // already gone
        }
        retired.add(other);
      }
      if (retired.size > 0) {
        console.log('[Room] retired', retired.size, 'stale session(s) of', shortId(msg.peerId));
        const leftText = JSON.stringify({ type: 'peer-left', peerId: msg.peerId });
        for (const other of this.state.getWebSockets()) {
          if (other === ws || retired.has(other)) continue;
          try {
            other.send(leftText);
          } catch {
            // a dead socket is cleaned up by its own close
          }
        }
      }

      const connectedAt = Date.now();
      // Take over what THIS socket's own upgrade saw (geo, app version, room code). A repeated hello on an
      // already-joined socket inherits from its current attachment [M5].
      let prior: any = null;
      try {
        prior = ws.deserializeAttachment();
      } catch {
        prior = null;
      }
      const pre: Partial<PreHello> | undefined =
        prior && typeof prior === 'object' ? (prior.pre ?? (prior.peerId ? prior : undefined)) : undefined;
      const geo: Geo | undefined = pre?.geo
        ? { country: pre.geo.country ?? null, city: pre.geo.city ?? null, region: pre.geo.region ?? null }
        : undefined;
      const appVersion: string | null = pre?.appVersion ?? null;
      const roomCode = (pre?.roomCode && ROOM_CODE_RE.test(pre.roomCode) ? pre.roomCode : '') || this.roomCodeFor(null);
      ws.serializeAttachment({
        peerId: msg.peerId,
        displayName: msg.displayName,
        geo,
        connectedAt,
        ...(sessionKey ? { sessionKey } : {}),
        appVersion,
        ...(roomCode ? { roomCode } : {}),
      });
      // Report to presence/stats (anonymous: only country + version + duration counters).
      void this.reportPresence('join', roomCode, { country: geo?.country ?? null, appVersion });

      const others: Array<{ peerId: string; displayName: string }> = [];
      for (const other of this.state.getWebSockets()) {
        if (other === ws) continue;
        const a = this.getAttachment(other);
        if (a) others.push({ peerId: a.peerId, displayName: a.displayName });
      }

      try {
        ws.send(JSON.stringify({ type: 'peers', peers: others }));
      } catch {
        // ignore
      }

      this.broadcastExcept(ws, {
        type: 'peer-joined',
        peerId: msg.peerId,
        displayName: msg.displayName,
      });
      this.broadcastSync();
      return;
    }

    if (msg.type === 'bye') {
      const att = this.getAttachment(ws);
      console.log('[Room] bye from', shortId(att?.peerId));
      if (att) {
        const durationMs = att.connectedAt ? Date.now() - att.connectedAt : 0;
        void this.reportPresence('leave', this.roomCodeFor(att), {
          country: att.geo?.country ?? null,
          durationMs,
          remaining: this.joinedSocketCount(ws),
        });
        ws.serializeAttachment(null);
        this.rememberKey(att);
        this.broadcastExcept(ws, { type: 'peer-left', peerId: att.peerId });
      }
      try {
        ws.close(1000, 'bye');
      } catch {
        // ignore
      }
      this.broadcastSync();
      return;
    }

    if (
      msg.type === 'offer' ||
      msg.type === 'answer' ||
      msg.type === 'ice' ||
      msg.type === 'screen-stop' ||
      msg.type === 'mute-state'
    ) {
      if (typeof msg.to === 'string') {
        this.sendToPeerId(msg.to, msg);
      }
      return;
    }

    if (msg.type === 'chat' || msg.type === 'transcript') {
      this.broadcastExcept(ws, msg);
      return;
    }

    // Screen annotations. Relayed rather than stored, like chat: a peer joining
    // later does not see marks drawn before it arrived.
    if (msg.type === 'annotation') {
      if (!this.allowAnnotation(ws)) return;
      // The sender does not get to claim someone else's identity.
      const att = this.getAttachment(ws);
      if (!att?.peerId || msg.from !== att.peerId) return;
      if (!isValidAnnotation(msg)) return;
      this.broadcastExcept(ws, msg);
      return;
    }

    // Someone started or stopped recording. Everyone in the room is told, so
    // nobody is recorded without a visible indicator.
    if (msg.type === 'recording') {
      const att = this.getAttachment(ws);
      if (!att?.peerId || msg.from !== att.peerId) return;
      if (typeof msg.active !== 'boolean') return;
      this.broadcastExcept(ws, { type: 'recording', from: msg.from, active: msg.active });
      return;
    }

    // Meeting-minutes (Yjs) sync. Relayed only — never stored and never logged,
    // since the content is the meeting itself. Rebuilt from the checked fields so
    // nothing else the sender attached rides along.
    if (msg.type === 'minutes') {
      if (!this.allowRate(this.minutesRate, ws, MINUTES_MAX_PER_SEC)) return;
      // The sender does not get to claim someone else's identity.
      const att = this.getAttachment(ws);
      if (!att?.peerId || msg.from !== att.peerId) return;
      if (!isValidMinutes(msg)) return;
      if (!this.allowMinutesBytes(ws, msg.data.length)) return;
      const out: Record<string, unknown> = {
        type: 'minutes',
        from: att.peerId,
        kind: msg.kind,
        data: msg.data,
      };
      if (msg.to != null) {
        if (msg.to === att.peerId) return;
        out.to = msg.to;
        this.sendToPeerId(msg.to, out);
      } else {
        this.broadcastToPeersExcept(ws, out);
      }
      return;
    }
  }

  /**
   * Like broadcastExcept, but only to connections that have completed 'hello':
   * a socket that merely opened the room URL must not receive meeting content.
   */
  private broadcastToPeersExcept(skip: WebSocket, payload: unknown) {
    const text = JSON.stringify(payload);
    for (const ws of this.state.getWebSockets()) {
      if (ws === skip) continue;
      if (!this.getAttachment(ws)?.peerId) continue;
      try {
        ws.send(text);
      } catch {
        // a dead socket is cleaned up by its own close
      }
    }
  }

  /** Remember who owned a peerId for a short while after it left (see recentKeys). */
  private rememberKey(att: NonNullable<Attachment>): void {
    if (!att.sessionKey) return;
    const now = Date.now();
    if (this.recentKeys.size > 200) {
      for (const [id, v] of this.recentKeys) if (v.until <= now) this.recentKeys.delete(id);
    }
    this.recentKeys.set(att.peerId, { key: att.sessionKey, until: now + RECENT_KEY_TTL_MS });
  }

  /**
   * Fixed one-second window, per connection. Clients throttle themselves well
   * below these caps; they only stop a runaway or hostile sender.
   */
  private allowRate(
    buckets: Map<WebSocket, { count: number; windowStart: number }>,
    ws: WebSocket,
    maxPerSec: number
  ): boolean {
    const now = Date.now();
    const bucket = buckets.get(ws);
    if (!bucket || now - bucket.windowStart >= 1000) {
      buckets.set(ws, { count: 1, windowStart: now });
      return true;
    }
    if (bucket.count >= maxPerSec) return false;
    bucket.count++;
    return true;
  }

  /** Per-connection cap on how many bytes of minutes data one socket may push per second. */
  private allowMinutesBytes(ws: WebSocket, len: number): boolean {
    const now = Date.now();
    const bucket = this.minutesBytes.get(ws);
    if (!bucket || now - bucket.windowStart >= 1000) {
      this.minutesBytes.set(ws, { bytes: len, windowStart: now });
      return true;
    }
    if (bucket.bytes + len > MINUTES_MAX_BYTES_PER_SEC) return false;
    bucket.bytes += len;
    return true;
  }

  /** Per-connection cap on annotation messages. */
  private allowAnnotation(ws: WebSocket): boolean {
    return this.allowRate(this.annotationRate, ws, ANNOTATION_MAX_PER_SEC);
  }

  async webSocketClose(
    ws: WebSocket,
    code: number,
    reason: string,
    wasClean: boolean
  ) {
    const att = this.getAttachment(ws);
    console.log('[Room] webSocketClose', { code, reason, wasClean, peerId: shortId(att?.peerId) });
    this.annotationRate.delete(ws);
    this.minutesRate.delete(ws);
    this.minutesBytes.delete(ws);
    if (att) {
      const durationMs = att.connectedAt ? Date.now() - att.connectedAt : 0;
      void this.reportPresence('leave', this.roomCodeFor(att), {
        country: att.geo?.country ?? null,
        durationMs,
        remaining: this.joinedSocketCount(ws),
      });
      ws.serializeAttachment(null);
      this.rememberKey(att);
      this.broadcastExcept(ws, { type: 'peer-left', peerId: att.peerId });
    }
    this.broadcastSync();
  }

  async webSocketError(ws: WebSocket, error: unknown) {
    const att = this.getAttachment(ws);
    console.log('[Room] webSocketError', { peerId: shortId(att?.peerId), error: String(error) });
    await this.webSocketClose(ws, 1006, 'error', false);
  }
}

// ============== Public write budget (shared by BugReportsDO and PresenceDO) ==============
// The free plan allows 100,000 rows written per DAY for the whole account (PikPDF, PikStep and PikMeeting workers together).
// Anyone on the internet can reach /api/report, the room WebSocket (hello -> PresenceDO /join, close -> /leave) with no
// login, so each object counts the ROWS its public paths write, per UTC hour and per Korea-time day, and refuses/holds
// back what is over. Numbers and the arithmetic: README_M.md §9.
const BUDGET_HOUR_MS = 3600_000;
const BUDGET_KEEP_DAYS = 400;
const BUDGET_FLUSH_MS = 60_000; // standalone saves (only the refusal counters change) happen at most once a minute
/** At most this many rooms are asked per /api/presence call (each is one Room object request): anyone can open sockets in hundreds of rooms. Largest rooms first, then the most recent. */
const MAX_PRESENCE_ROOMS = 10;
const REPORT_BUDGET_HOUR = 1500; // rows per hour  — reports (= 214 reports)
const REPORT_BUDGET_DAY = 8000; //  rows per day
const PRESENCE_BUDGET_HOUR = 3000; // rows per hour — join/leave bookkeeping (a 30-person meeting with 9 reconnects each = 270 pairs ≈ 1,600 rows)
const PRESENCE_BUDGET_DAY = 12000; //  rows per day
const FAIL_BUDGET_HOUR = 150; // rows per hour — wrong-password records (SettingsDO `fail:`), see checkAdmin
const FAIL_BUDGET_DAY = 1000; // rows per day
const MEM_FAIL_MAX_KEYS = 10_000; // memory lock table size cap
/** While that table is full, NEW clients share this many fixed slots (client hash % slots): each slot counts its own 10 per window, memory only. */
const MEM_FAIL_SLOTS = 1024;
const FAIL_RECORD_ROWS = 3; // fail: put 1 + meta:budget 1 (same put) + the fail: row's later prune delete 1
const BUDGET_KEY = 'meta:budget';

type BudgetState = { hr: number; h: number; day: string; d: number; thr: Record<string, number> };

/** Add two {day: n} maps (the refusal counters of the two objects) — days with 0 are left out, days sorted. */
function mergeThrottled(a: Record<string, number>, b: Record<string, number>): Record<string, number> {
  const sum: Record<string, number> = {};
  for (const m of [a, b]) {
    for (const [k, v] of Object.entries(m ?? {})) if (/^\d{4}-\d{2}-\d{2}$/.test(k) && typeof v === 'number' && v > 0) sum[k] = (sum[k] ?? 0) + v;
  }
  const out: Record<string, number> = {};
  for (const k of Object.keys(sum).sort()) out[k] = sum[k];
  return out;
}

/**
 * Counters live in memory and are saved WITH the data they pay for (same put, +1 row), so a restart can never forget rows
 * that were already written — a standalone, once-a-minute save would let a sender burst, wait for the object to be
 * evicted, and burst again. Only a refusal (which writes nothing else) is saved on its own, at most once a minute.
 */
class WriteBudget {
  private s: BudgetState = { hr: 0, h: 0, day: '', d: 0, thr: {} };
  private dirty = false;
  private flushAt: number;
  constructor(private hourMax: number, private dayMax: number, now: number) {
    this.flushAt = now; // the first standalone save is a minute after waking, never right at wake-up
  }
  load(raw: unknown): void {
    const nn = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) && x >= 0 ? Math.floor(x) : 0);
    this.s = { hr: 0, h: 0, day: '', d: 0, thr: {} };
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      const r = raw as Record<string, unknown>;
      this.s = { hr: nn(r.hr), h: nn(r.h), day: typeof r.day === 'string' ? r.day.slice(0, 10) : '', d: nn(r.d), thr: {} };
      if (r.thr && typeof r.thr === 'object' && !Array.isArray(r.thr)) {
        for (const [k, v] of Object.entries(r.thr as Record<string, unknown>)) if (/^\d{4}-\d{2}-\d{2}$/.test(k) && nn(v) > 0) this.s.thr[k] = nn(v);
      }
    }
  }
  private roll(now: number): string {
    const hr = Math.floor(now / BUDGET_HOUR_MS);
    // The budget ledger's "day" is the UTC date: the free plan's written-rows limit resets at UTC 00:00, so a Korea-date day would let one UTC day spend two daily budgets (verify2 cost2-1). Display keys (throttled, throttledBy) stay Korea dates.
    const dk = dayKey(now);
    const ud = new Date(now).toISOString().slice(0, 10);
    if (this.s.hr !== hr) {
      this.s.hr = hr;
      this.s.h = 0;
    }
    if (this.s.day !== ud) {
      this.s.day = ud;
      this.s.d = 0;
    }
    return dk;
  }
  /** Would `rows` fit right now? Same test as check() but nothing is counted. */
  fits(rows: number, now: number): boolean {
    this.roll(now);
    return this.s.h + rows <= this.hourMax && this.s.d + rows <= this.dayMax;
  }
  /** null = there is room for `rows` more written rows. Otherwise the seconds to the next hour boundary (a refusal is counted). */
  check(rows: number, now: number): number | null {
    const dk = this.roll(now);
    if (this.s.h + rows <= this.hourMax && this.s.d + rows <= this.dayMax) return null;
    this.s.thr[dk] = (this.s.thr[dk] ?? 0) + 1;
    this.dirty = true;
    return Math.max(1, Math.ceil(((this.s.hr + 1) * BUDGET_HOUR_MS - now) / 1000));
  }
  /** Count a refusal made for another reason next to the budget refusals (saved with the next put, like check()). */
  noteRefusal(now: number): void {
    const dk = this.roll(now);
    this.s.thr[dk] = (this.s.thr[dk] ?? 0) + 1;
    this.dirty = true;
  }
  /** The counters as they will be once `rows` more rows are written — stored in the same put as the data. */
  after(rows: number, now: number): BudgetState {
    this.roll(now);
    const cutoff = dayKey(now - BUDGET_KEEP_DAYS * 86400_000);
    const thr: Record<string, number> = {};
    for (const [k, v] of Object.entries(this.s.thr)) if (k >= cutoff) thr[k] = v;
    return { hr: this.s.hr, h: this.s.h + rows, day: this.s.day, d: this.s.d + rows, thr };
  }
  /** Call only after the put that carried `after(rows)` succeeded. */
  commit(rows: number, now: number): void {
    this.roll(now);
    this.s.h += rows;
    this.s.d += rows;
    this.dirty = false; // everything, refusal counters included, went out with that put
  }
  throttledOut(): Record<string, number> {
    return mergeThrottled(this.s.thr, {});
  }
  /** The counters were saved by some other put (the hold row): nothing is left unsaved. */
  markSaved(now: number): void {
    this.dirty = false;
    this.flushAt = now;
  }
  /** Save refusal counters on their own (1 row), at most once a minute. A failed save leaves them for the next try. */
  async flushIfDue(storage: DurableObjectStorage, now: number): Promise<void> {
    if (!this.dirty || now - this.flushAt < BUDGET_FLUSH_MS) return;
    this.flushAt = now;
    this.dirty = false;
    try {
      await storage.put(BUDGET_KEY, this.after(0, now));
    } catch {
      this.dirty = true;
    }
  }
}

// ============== Bug Reports Durable Object ==============
const MAX_REPORTS = 500; // trim oldest beyond this
/**
 * Durable Object storage: put(entries) / delete(keys) take at most 128 keys per call (Cloudflare docs; the local miniflare does not
 * enforce it, so a call that is too big would only fail after deploy). Any call whose key count is not tiny and fixed goes through
 * these helpers, 100 keys per call. The small fixed puts (a report + rid + counters + budget = 6 keys, counters, budget …) stay
 * single calls: they are far below the limit and must stay atomic.
 */
const STORAGE_CHUNK = 100;
async function putChunked(storage: DurableObjectStorage, entries: Record<string, unknown>): Promise<void> {
  const keys = Object.keys(entries);
  for (let i = 0; i < keys.length; i += STORAGE_CHUNK) {
    const part: Record<string, unknown> = {};
    for (const k of keys.slice(i, i + STORAGE_CHUNK)) part[k] = entries[k];
    await storage.put(part);
  }
}
async function deleteChunked(storage: DurableObjectStorage, keys: string[]): Promise<void> {
  for (let i = 0; i < keys.length; i += STORAGE_CHUNK) await storage.delete(keys.slice(i, i + STORAGE_CHUNK));
}
const BUILD_ID = 'pikradar-m-2026-11-08c'; // changes with every deploy: the first wake after it makes a full count (counts only, deletes nothing)
/** A full count already attempted for the same build and the same newest report this recently is not repeated. */
const ATTEMPT_SKIP_MS = 60_000;
const RECOUNT_EVERY_MS = 10 * 60_000; // otherwise at most one full count per 10 minutes (stored time: waking the object often adds nothing) — also catches an older version rolled back onto this storage that read/deleted a report other than the newest
/** Rows one stored report costs: 7 written at once (report, rid, meta:seq, meta:count, meta:unread, meta:tail, meta:budget) + 1 when its rid is pruned two hours later = 8; a full store adds the trim: delete 1 + meta 2 = 3 (11 in all). */
const REPORT_ROWS = 8;
const REPORT_TRIM_ROWS = 3;
const REPORT_RATE_PER_MIN = 120; // per IP/64, counted in memory only [M7]
const RID_TTL_MS = 2 * 3600_000; // how long "same id = same report" is remembered
const RID_PURGE_EVERY_MS = 3600_000;
const REPORT_KEY_RE = /^report:(\d{1,15}):/;

type StoredReport = Record<string, unknown> & { id?: string; ts?: number; seq?: number; read?: boolean };

/**
 * What /list hands out for one stored report. Reports saved by this build always carry a string `epoch` and were cleaned on
 * the way in (buildReportFields), so they go out as stored. A report saved BEFORE this build has no `epoch` and is the raw
 * body the app sent (unknown keys, un-scrubbed console lines): it is rebuilt through the same allow-list on the way out, so
 * neither admin nor read key ever sees more than a new report would show. Only the response changes — stored rows are not
 * rewritten (no extra writes), they are simply pushed out by the 500-report cap (MAX_REPORTS) in time.
 */
function reportView(value: StoredReport): StoredReport {
  if (typeof value.epoch === 'string') return value;
  const out: StoredReport = { ...buildReportFields(value) };
  if (typeof value.id === 'string') out.id = value.id;
  if (typeof value.ts === 'number') out.ts = value.ts;
  if (typeof value.seq === 'number') out.seq = value.seq;
  out.read = value.read === true;
  return out;
}

function reportKey(serverTime: number, id: string): string {
  return `report:${Math.floor(serverTime).toString().padStart(15, '0')}:${id}`;
}

/**
 * Stored layout (old keys unchanged, new keys only added):
 *   report:<15-digit server time>:<id>  the report         (old code reads these)
 *   meta:count / meta:unread            counters, re-counted whenever this object wakes up
 *   meta:seq                            last number handed out — never re-counted (a deleted report leaves no trace)
 *   meta:epoch                          storage name tag; a wiped storage gets a new one
 *   rid:<id>                            "this id was already stored" (pruned hourly)
 * Order, seq and trimming all follow the order the SERVER received reports; `ts` is the app's (clamped) time.
 */
export class BugReportsDO {
  private state: DurableObjectState;
  private rates = new RateBuckets();
  private ready = false;
  private forceRecount = false;
  /** When this object last started a FORCED full count (memory only) and, while a forced count is being held back, the earliest time it may run. */
  private lastForcedAttempt = 0;
  private recountNotBefore = 0;
  private count = 0;
  private unread = 0;
  private lastRidPurge = 0;
  private bud = new WriteBudget(REPORT_BUDGET_HOUR, REPORT_BUDGET_DAY, Date.now());
  private budLoaded = false;

  constructor(state: DurableObjectState) {
    this.state = state;
  }

  private async ensureBudget(): Promise<void> {
    if (this.budLoaded) return;
    this.bud.load(await this.state.storage.get(BUDGET_KEY));
    this.budLoaded = true;
  }

  private json(status: number, body: unknown, extra: Record<string, string> = {}): Response {
    return new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json', ...extra },
    });
  }

  /** Storage name tag, created on first use. */
  private async getEpoch(): Promise<string> {
    let e = await this.state.storage.get<string>('meta:epoch');
    if (typeof e !== 'string' || !/^[a-z0-9]{8,32}$/.test(e)) {
      e = randomToken(12);
      await this.state.storage.put('meta:epoch', e);
    }
    return e;
  }

  /**
   * First use after this object (re)started — i.e. after every deploy/rollback and every wake-up — re-count the
   * counters from what is really stored, so a rollback window cannot leave them wrong. Reads each report once.
   * Also repairs reports an older version stored with a time in the future (they would sort as "newest" forever).
   */
  private async ensureReady(): Promise<void> {
    if (this.ready && !(this.forceRecount && Date.now() >= this.recountNotBefore)) return;
    const now = Date.now();
    // Waking up costs a handful of rows, not the whole store: the counters are read from their meta rows and trusted when
    //  - this build wrote them (meta:build = BUILD_ID — a deploy changes it),
    //  - the newest stored report is still the one the last add recorded (meta:tail — an older version rolled back onto this
    //    storage stores reports without it, so the difference shows at once),
    //  - the last full count is under 10 minutes old (meta:recalc_at; at most 144 counts a day however often it is woken), and nothing failed since (forceRecount).
    // Otherwise the full count below runs (reads every report once, ≤ 500 rows) and records the three marks. An unauthenticated
    // sender can wake this object every few seconds; that must not cost 500 rows each time (verify2 cost2-2).
    const st = this.state.storage;
    const g = await st.get<unknown>(['meta:count', 'meta:unread', 'meta:seq', 'meta:epoch', 'meta:build', 'meta:recalc_at', 'meta:tail', 'meta:rid_purge', 'meta:attempt']);
    // When the rid: rows were last pruned is kept too: otherwise every wake-up would list them all (≈ 8 hours of reports) at its first add.
    const rp = g.get('meta:rid_purge');
    this.lastRidPurge = typeof rp === 'number' && rp <= now ? rp : 0;
    const newest = await st.list({ prefix: 'report:', reverse: true, limit: 1 });
    const tailNow = newest.size ? Array.from(newest.keys())[0] : '';
    const c0 = g.get('meta:count');
    const u0 = g.get('meta:unread');
    const r0 = g.get('meta:recalc_at');
    const e0 = g.get('meta:epoch');
    const light =
      !this.forceRecount &&
      typeof c0 === 'number' && typeof u0 === 'number' && typeof g.get('meta:seq') === 'number' &&
      typeof e0 === 'string' && /^[a-z0-9]{8,32}$/.test(e0) &&
      g.get('meta:build') === BUILD_ID &&
      typeof r0 === 'number' && now - r0 >= 0 && now - r0 < RECOUNT_EVERY_MS &&
      (g.get('meta:tail') ?? '') === tailNow;
    if (light) {
      this.count = c0 as number;
      this.unread = u0 as number;
      this.ready = true;
      return;
    }
    // Mark the attempt BEFORE reading the store: one row, written alone. If even that write fails (the daily written-rows limit is
    // used up, a transient error) the full count is skipped and the request is answered with the stored counters (fail closed) —
    // otherwise every request of an object whose writes fail would re-read every report (≈ 500 rows each; verify3 cost3-1).
    // The mark is {time, build, tail}: when the marks of a finished count cannot be written (a partial outage: this one row goes
    // through, the bundle does not), the build still differs on every wake — so a count already attempted for the SAME build and
    // the SAME newest report less than a minute ago is not repeated (a new build, or a changed tail after a rollback, passes).
    const at = g.get('meta:attempt') as { t?: unknown; b?: unknown; k?: unknown } | undefined;
    if (
      !this.forceRecount && at && typeof at === 'object' && typeof at.t === 'number' && at.b === BUILD_ID && at.k === tailNow &&
      now - at.t >= 0 && now - at.t < ATTEMPT_SKIP_MS
    ) {
      this.count = typeof c0 === 'number' ? c0 : 0;
      this.unread = typeof u0 === 'number' ? u0 : 0;
      this.ready = true;
      return;
    }
    // A forced count (a delete/put failed halfway): the first one runs at once, but a second within a minute of it is held (verify4
    // cost4-1): if deletes keep failing, every stored report would otherwise cost a full count (≈ 500 reports + marks). While held
    // the counters come from their stored rows and the add path does not trim (it must not delete real reports on counters it
    // cannot trust); the forced count runs once the minute is over.
    if (this.forceRecount && this.lastForcedAttempt > 0 && now - this.lastForcedAttempt >= 0 && now - this.lastForcedAttempt < ATTEMPT_SKIP_MS) {
      this.count = typeof c0 === 'number' ? c0 : this.count;
      this.unread = typeof u0 === 'number' ? u0 : this.unread;
      this.recountNotBefore = this.lastForcedAttempt + ATTEMPT_SKIP_MS;
      this.ready = true;
      return;
    }
    if (this.forceRecount) this.lastForcedAttempt = now;
    try {
      await st.put('meta:attempt', { t: now, b: BUILD_ID, k: tailNow });
    } catch {
      this.count = typeof c0 === 'number' ? c0 : 0;
      this.unread = typeof u0 === 'number' ? u0 : 0;
      this.ready = true;
      return;
    }
    const all = await this.state.storage.list<StoredReport>({ prefix: 'report:' });
    let count = 0;
    let unread = 0;
    const moves: Array<[string, string, StoredReport]> = [];
    for (const [key, value] of all) {
      count++;
      if (!value.read) unread++;
      const m = REPORT_KEY_RE.exec(key);
      if (m && Number(m[1]) > now + 60_000) {
        const id = typeof value.id === 'string' && value.id ? value.id : key.slice(key.indexOf(':', 7) + 1);
        const ts = typeof value.ts === 'number' ? Math.min(value.ts, now) : now;
        moves.push([key, reportKey(now, id), { ...value, ts }]);
      }
    }
    if (moves.length > 0) {
      try {
        const puts: Record<string, StoredReport> = {};
        for (const [, nk, v] of moves) puts[nk] = v;
        await putChunked(this.state.storage, puts);
        await deleteChunked(this.state.storage, moves.map((m) => m[0]));
      } catch {
        // repaired by a later count
      }
    }
    const metaPuts: Record<string, unknown> = {};
    const storedCount = await this.state.storage.get<number>('meta:count');
    const storedUnread = await this.state.storage.get<number>('meta:unread');
    if (storedCount !== count) metaPuts['meta:count'] = count;
    if (storedUnread !== unread) metaPuts['meta:unread'] = unread;
    if ((await this.state.storage.get('meta:seq')) === undefined) metaPuts['meta:seq'] = 0;
    // The three marks of a full count (see the top of this function). The tail is the newest report AFTER any repair above.
    const fresh = await this.state.storage.list({ prefix: 'report:', reverse: true, limit: 1 });
    metaPuts['meta:build'] = BUILD_ID;
    metaPuts['meta:recalc_at'] = now;
    metaPuts['meta:tail'] = fresh.size ? Array.from(fresh.keys())[0] : '';
    // A failed write here must not leave this object un-ready (it would count again on the next request): serve what was just counted.
    try {
      await this.state.storage.put(metaPuts);
      await this.getEpoch();
    } catch {
      // the marks are written by a later count
    }
    this.count = count;
    this.unread = unread;
    this.forceRecount = false;
    this.ready = true;
  }

  /** The memory counters can't be trusted (a write failed halfway): the next request makes a full count. */
  private invalidate(): void {
    this.ready = false;
    this.forceRecount = true;
  }

  private async purgeRids(now: number): Promise<void> {
    if (now - this.lastRidPurge < RID_PURGE_EVERY_MS) return;
    this.lastRidPurge = now;
    const all = await this.state.storage.list<{ t?: number }>({ prefix: 'rid:' });
    const old: string[] = [];
    for (const [k, v] of all) if (!v || typeof v.t !== 'number' || now - v.t >= RID_TTL_MS) old.push(k);
    if (old.length > 0) await deleteChunked(this.state.storage, old);
    await this.state.storage.put('meta:rid_purge', now); // once an hour: lets a later wake-up skip the listing
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;

    if (path === '/add' && request.method === 'POST') {
      const now = Date.now();
      // Per-IP/64 limit, in memory only. The key is handed over by the front door and is never stored or logged.
      const wait = this.rates.take(
        'report:' + (request.headers.get('X-Radar-Ip64') ?? 'unknown'),
        REPORT_RATE_PER_MIN,
        now
      );
      if (wait > 0) {
        return this.json(429, { error: 'rate limited', retryAfter: wait }, { 'Retry-After': String(wait) });
      }
      let raw: unknown;
      try {
        raw = await request.json();
      } catch {
        return this.json(400, { error: 'invalid json' });
      }
      // Not a JSON object: nothing usable, but never a 4xx the app would resend forever.
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return this.json(200, { dropped: true });
      const report = raw as Record<string, unknown>;

      await this.ensureReady();
      await this.ensureBudget();

      const idGiven = typeof report.id === 'string' && REPORT_ID_RE.test(report.id);
      const id = idGiven ? (report.id as string) : crypto.randomUUID();
      if (idGiven) {
        // Same id again (a resend) = the same report: answer with the first one's time, store nothing (and it costs no budget).
        const seen = await this.state.storage.get<{ key: string; ts: number }>('rid:' + id);
        if (seen && typeof seen.key === 'string' && (await this.state.storage.get(seen.key)) !== undefined) {
          return this.json(200, { id, ts: seen.ts, dup: true });
        }
      }

      // Whole-object write budget (cost-2): over it -> 429 + Retry-After. Unlike a too-big/odd body this is "wait a while",
      // so it is a 429 (the app drops a non-2xx report — see README_M.md §9: 200 would also mark it delivered).
      const rows = REPORT_ROWS + (this.count >= MAX_REPORTS ? REPORT_TRIM_ROWS : 0);
      const busy = this.bud.check(rows, now);
      if (busy !== null) {
        await this.bud.flushIfDue(this.state.storage, now);
        return this.json(429, { error: 'busy', retryAfter: busy }, { 'Retry-After': String(busy) });
      }

      const ts = clampReportTs(report.ts, now);
      const epoch = await this.getEpoch();
      const seq = ((await this.state.storage.get<number>('meta:seq')) ?? 0) + 1;
      // Allow-list fields first, server fields LAST so a body cannot choose its own seq/epoch/read.
      const stored: StoredReport = { ...buildReportFields(report), id, ts, seq, epoch, read: false };
      const key = reportKey(now, id);
      // The in-memory counters change only AFTER the put went through. (Before, they were raised first: every failed
      // put — e.g. the daily written-rows limit — left them higher, and the next good report then "trimmed" real ones.)
      const newCount = this.count + 1;
      const newUnread = this.unread + 1;
      try {
        await this.state.storage.put({
          [key]: stored,
          ['rid:' + id]: { key, ts, t: now },
          'meta:seq': seq,
          'meta:count': newCount,
          'meta:unread': newUnread,
          'meta:tail': key,
          [BUDGET_KEY]: this.bud.after(rows, now),
        });
      } catch {
        this.invalidate(); // do not trust the memory counters: the next request counts again from what is stored
        return this.json(500, { error: 'storage' });
      }
      this.count = newCount;
      this.unread = newUnread;
      this.bud.commit(rows, now);

      // Trim the oldest beyond MAX_REPORTS — only the overflow is read, never the whole store. The report is already
      // stored, so a failure here is not the sender's problem: forget the counters and let the next request recount.
      if (this.count > MAX_REPORTS && !this.forceRecount) { // held (forced count pending): the counters are not trusted, no trimming
        try {
          const over = this.count - MAX_REPORTS;
          // At most 25 per request: while deletes keep failing the overflow grows, and listing all of it every time would cost O(overflow) rows (verify4 cost4-1).
          const oldest = await this.state.storage.list<StoredReport>({ prefix: 'report:', limit: Math.min(over, 25) });
          const keys = Array.from(oldest.keys());
          let unreadGone = 0;
          for (const v of oldest.values()) if (!v.read) unreadGone++;
          if (keys.length > 0) {
            await this.state.storage.delete(keys);
            const c2 = this.count - keys.length;
            const u2 = this.unread - unreadGone;
            await this.state.storage.put({ 'meta:count': c2, 'meta:unread': u2 });
            this.count = c2;
            this.unread = u2;
          }
        } catch {
          this.invalidate();
        }
      }
      try {
        await this.purgeRids(now);
      } catch {
        // pruned on a later request
      }

      return this.json(200, { id, ts });
    }

    // Internal: the refusal counters ({"YYYY-MM-DD": n}, Korea-time days) for /api/stats `throttled`.
    if (path === '/throttled' && request.method === 'GET') {
      await this.ensureBudget();
      return this.json(200, { throttled: this.bud.throttledOut() });
    }

    if (path === '/list' && request.method === 'GET') {
      const limit = Math.min(1000, Math.max(1, parseInt(url.searchParams.get('limit') ?? '50') || 50));
      const offset = Math.max(0, parseInt(url.searchParams.get('offset') ?? '0') || 0);
      const sinceRaw = url.searchParams.get('since_seq');
      const since = sinceRaw !== null && /^\d+$/.test(sinceRaw) ? Number(sinceRaw) : null;
      await this.ensureReady();
      // One pass, newest-received first: total, unread and the smallest stored seq come out of the same read.
      const items = await this.state.storage.list<StoredReport>({ prefix: 'report:', reverse: true });
      let total = 0;
      let unread = 0;
      let minSeq = Infinity;
      let skipped = 0;
      const reports: StoredReport[] = [];
      for (const [, value] of items) {
        total++;
        if (!value.read) unread++;
        const hasSeq = typeof value.seq === 'number';
        if (hasSeq && (value.seq as number) < minSeq) minSeq = value.seq as number;
        if (since !== null && !(hasSeq && (value.seq as number) > since)) continue;
        if (skipped < offset) {
          skipped++;
          continue;
        }
        if (reports.length < limit) reports.push(reportView(value));
      }
      const maxSeq = (await this.state.storage.get<number>('meta:seq')) ?? 0;
      return this.json(200, {
        api: 2,
        now: Date.now(),
        reports,
        unread,
        total,
        max_seq: maxSeq,
        min_seq: Number.isFinite(minSeq) ? minSeq : maxSeq + 1,
        epoch: await this.getEpoch(),
      });
    }

    const readMatch = path.match(/^\/read\/(.+)$/);
    if (readMatch && request.method === 'POST') {
      await this.ensureReady();
      const targetId = readMatch[1];
      const items = await this.state.storage.list<StoredReport>({ prefix: 'report:' });
      for (const [key, value] of items) {
        if (value.id === targetId) {
          if (!value.read) {
            const u = Math.max(0, this.unread - 1);
            try {
              await this.state.storage.put({ [key]: { ...value, read: true }, 'meta:unread': u });
            } catch {
              this.invalidate();
              return this.json(500, { error: 'storage' });
            }
            this.unread = u;
          }
          return this.json(200, { ok: true });
        }
      }
      return this.json(404, { error: 'not found' });
    }

    const deleteMatch = path.match(/^\/delete\/(.+)$/);
    if (deleteMatch && request.method === 'POST') {
      await this.ensureReady();
      const targetId = deleteMatch[1];
      const items = await this.state.storage.list<StoredReport>({ prefix: 'report:' });
      for (const [key, value] of items) {
        if (value.id === targetId) {
          // seq/max_seq are left alone on purpose: a deleted newest report is simply "gone" to PikRadar.
          const c2 = Math.max(0, this.count - 1);
          const u2 = value.read ? this.unread : Math.max(0, this.unread - 1);
          try {
            await this.state.storage.delete(key);
            await this.state.storage.put({ 'meta:count': c2, 'meta:unread': u2 });
          } catch {
            this.invalidate();
            return this.json(500, { error: 'storage' });
          }
          this.count = c2;
          this.unread = u2;
          return this.json(200, { ok: true });
        }
      }
      return this.json(404, { error: 'not found' });
    }

    return new Response('Not found', { status: 404 });
  }
}

// ============== Presence Durable Object ==============
// Tracks ONLY:
//   - active room codes + per-room participant counts (codes/numbers — not personal)
//   - anonymous aggregate stats (counters by country/day — no names, no IPs)
// Realtime personal data (name/IP/location) is NEVER stored here; it lives only
// in each Room's live WebSocket attachment and is fetched on-demand by admin.
const STATS_DAY_RETENTION = 400; // keep last 400 days of daily stats, auto-trim [M3]
const VERSION_TOP_N = 20; // per-day version names kept apart; the rest are summed into "기타" [M2]

type StatsShape = {
  totalJoins: number;
  totalMinutes: number;
  byCountry: Record<string, number>;
  byDay: Record<string, { joins: number; minutes: number }>;
  byHour: Record<string, number>; // 0-23 → join count (Korea time since B)
};

/**
 * Added by B under its own storage key ('stats2'), so the old 'stats' value keeps its exact shape and an
 * older Worker rolled back onto this storage still reads it.
 */
type Stats2Shape = {
  /** First Korea-time day written by this version. Day keys before it are UTC. null = nothing written yet. */
  since: string | null;
  byCountryDay: Record<string, Record<string, number>>;
  byVersionDay: Record<string, Record<string, number>>;
};

/** Newest `keep` keys survive (YYYY-MM-DD sorts as text). */
function trimDays<T>(m: Record<string, T>, keep: number): void {
  const days = Object.keys(m).sort();
  if (days.length > keep) for (const d of days.slice(0, days.length - keep)) delete m[d];
}

/** Count one join under today's version, top-N names + "기타" so a day's value has a bounded number of keys. */
function addVersionCount(day: Record<string, number>, versionIn: unknown): void {
  const v = typeof versionIn === 'string' && VERSION_RE.test(versionIn) ? versionIn : '?';
  const named = Object.keys(day).filter((k) => k !== '?' && k !== '기타');
  const name = v === '?' || named.includes(v) || named.length < VERSION_TOP_N ? v : '기타';
  day[name] = (day[name] ?? 0) + 1;
}

/** One row holding the whole held presence state (roomCounts + stats + stats2) while the write budget is used up. */
const HOLD_KEY = 'meta:hold';
const HOLD_EVERY_MS = 60_000;
const HOLD_DELAY_MS = 3_000; // the first refusal waits this long so a whole burst (a meeting joining) goes into one hold row
type HoldShape = { t: number; counts: Record<string, number>; stats: StatsShape; s2: Stats2Shape };

/** Most room codes remembered at once: anyone can open /room/<any code>, so the room counter must not grow without end. */
const MAX_ROOM_COUNTS = 5000;

// Install counting (kept apart from the meeting stats above: own storage keys, own write budget, no hold/dirty logic).
// All install records live in ONE storage value (INST_KEY), so a wake-up reads 2 rows (this + the budget) however many installs
// there are, and every write is 2 rows (this + the budget). One row per install would cost up to INST_MAX row reads per wake-up.
// Size: INST_MAX records at the longest id/version/os are about 0.2 MB. That fits SQLite-backed objects (key + value up to 8 MB,
// Cloudflare limits page); a KV-backed object rejects values over 128 KiB, so moving PresenceDO off SQLite needs this value split up.
const INST_KEY = 'meta:installs';
const INST_ROWS = 2; // rows per write: INST_KEY + INST_BUDGET_KEY
const INST_BUDGET_KEY = 'meta:budget:ping';
const INST_MAX = 1000;
const INST_BUDGET_HOUR = 1000; // rows per hour
const INST_BUDGET_DAY = 6000; // rows per day
const INST_STALE_DAYS = 90;
const PING_IP_PER_MIN = 300;
const PING_IP_NEW_PER_DAY = 300;
const PING_MAP_MAX = 5000;
/**
 * One installation. first/last = ms; last = time of the last stored signal (stored at most once per Korea date unless version/os change);
 * count = number of Korea dates on which a signal was stored (not the number of signals).
 */
type InstRecord = { first: number; last: number; count: number; version: string; os: string };
/** The value stored under INST_KEY. since = first Korea date a record was stored (null = none yet); skipped = signals left out because of the cap. */
type InstBlob = { since: string | null; skipped: number; recs: Record<string, InstRecord> };

export class PresenceDO {
  private state: DurableObjectState;
  // Install counting state (memory copy of the INST_KEY value; loaded once per wake-up).
  private instLoaded: Promise<void> | null = null;
  private inst = new Map<string, InstRecord>();
  private instSince: string | null = null;
  private instSkipped = 0;
  private instBud = new WriteBudget(INST_BUDGET_HOUR, INST_BUDGET_DAY, Date.now());
  // Per IP/64, memory only (never stored or returned).
  private pingMin = new Map<string, { start: number; n: number }>();
  private pingDay = new Map<string, { day: string; n: number }>();
  // The three stored values live in memory once loaded (this object is their only writer). Every join/leave changes
  // memory and is written through at once while the write budget has room; over the budget the change is only held in
  // memory (dirty) and goes out with the next write that fits. Nothing is lost unless the object is evicted while holding.
  private loaded = false;
  private counts: Record<string, number> = {};
  private stats: StatsShape = { totalJoins: 0, totalMinutes: 0, byCountry: {}, byDay: {}, byHour: {} };
  private s2: Stats2Shape = { since: null, byCountryDay: {}, byVersionDay: {} };
  private dirty = { counts: false, stats: false, s2: false };
  private bud = new WriteBudget(PRESENCE_BUDGET_HOUR, PRESENCE_BUDGET_DAY, Date.now());
  private holdExists = false;
  private lastHold = 0;
  private held = false; // something is waiting in memory because the budget refused it
  private holdWaiting = false;

  constructor(state: DurableObjectState) {
    this.state = state;
  }

  private async load(): Promise<void> {
    if (this.loaded) return;
    const st = this.state.storage;
    const counts = await st.get<Record<string, number>>('roomCounts');
    const stats = await st.get<StatsShape>('stats');
    const s2 = await st.get<Stats2Shape>('stats2');
    const bud = await st.get(BUDGET_KEY);
    const hold = await st.get<HoldShape | null>(HOLD_KEY);
    if (this.loaded) return; // another request got here first (it may already have changed memory)
    this.counts = counts ?? {};
    if (stats) this.stats = stats;
    if (s2) this.s2 = s2;
    this.bud.load(bud);
    if (hold && typeof hold === 'object' && hold.counts && hold.stats && hold.s2 && typeof hold.t === 'number') {
      // A held snapshot is newer than the three keys (a normal write clears it in the same put): carry on from it.
      this.counts = hold.counts;
      this.stats = hold.stats;
      this.s2 = hold.s2;
      this.holdExists = true;
      this.lastHold = hold.t; // once a minute at most, even across wake-ups
      this.dirty = { counts: true, stats: true, s2: true };
      this.held = true;
    }
    this.loaded = true;
  }

  /**
   * Write what changed, in one put together with the budget counters. When the budget is used up the change stays in
   * memory — and (so a restart loses at most a minute) the whole held state is saved as ONE row, `meta:hold`, at most
   * once a minute (+ the budget row = 2 rows/min = 2,880/day at the very most).
   */
  private async persist(now: number): Promise<void> {
    const puts: Record<string, unknown> = {};
    if (this.dirty.counts) puts['roomCounts'] = this.counts;
    if (this.dirty.stats) puts['stats'] = this.stats;
    if (this.dirty.s2) puts['stats2'] = this.s2;
    const n = Object.keys(puts).length;
    if (n === 0) return;
    const rows = n + 1 + (this.holdExists ? 1 : 0); // + the budget row (+ the hold row being cleared)
    if (this.bud.check(rows, now) !== null) {
      await this.persistHoldSoon(now);
      this.held = true;
      return; // held in memory (and, at most once a minute, in the hold row)
    }
    puts[BUDGET_KEY] = this.bud.after(rows, now);
    if (this.holdExists) puts[HOLD_KEY] = null; // the three keys are current again: the hold is void
    try {
      await this.state.storage.put(puts);
    } catch {
      console.error('[PresenceDO] write failed; kept in memory');
      this.held = true;
      return; // stays dirty, tried again with the next write (or the next poll)
    }
    this.bud.commit(rows, now);
    this.holdExists = false;
    this.held = false;
    this.dirty = { counts: false, stats: false, s2: false };
  }

  /**
   * Reads (PikRadar polls /api/stats every ~30 s) also move held changes out: the normal write if the budget has room again,
   * otherwise the once-a-minute hold row. Without this a burst followed by silence would sit in memory until the object is
   * evicted. Nothing happens unless something is held; a poll never counts as a refusal.
   */
  private async settleHeld(now: number): Promise<void> {
    if (!this.held) return;
    const rows = (this.dirty.counts ? 1 : 0) + (this.dirty.stats ? 1 : 0) + (this.dirty.s2 ? 1 : 0) + 1 + (this.holdExists ? 1 : 0);
    if (this.bud.fits(rows, now)) await this.persist(now);
    else await this.persistHold(now);
  }

  /**
   * First refusal while a hold is due: wait a moment (the caller is the Room's fire-and-forget report, nobody is waiting; the
   * request keeps this object alive), then save whatever has piled up. Further refusals meanwhile just join in.
   */
  private async persistHoldSoon(now: number): Promise<void> {
    if (this.holdWaiting || now - this.lastHold < HOLD_EVERY_MS) return;
    this.holdWaiting = true;
    try {
      await new Promise<void>((r) => setTimeout(r, HOLD_DELAY_MS));
      await this.persistHold(Date.now());
    } finally {
      this.holdWaiting = false;
    }
  }

  private async persistHold(now: number): Promise<void> {
    if (now - this.lastHold < HOLD_EVERY_MS) return;
    const snapshot: HoldShape = { t: now, counts: this.counts, stats: this.stats, s2: this.s2 };
    try {
      await this.state.storage.put({ [HOLD_KEY]: snapshot, [BUDGET_KEY]: this.bud.after(0, now) });
    } catch {
      return; // tried again a minute later
    }
    this.lastHold = now;
    this.holdExists = true;
    this.bud.markSaved(now);
  }

  private loadInst(): Promise<void> {
    if (!this.instLoaded) {
      this.instLoaded = (async () => {
        const got = await this.state.storage.get([INST_KEY, INST_BUDGET_KEY]); // 2 rows, once per wake-up
        const raw = got.get(INST_KEY) as Partial<InstBlob> | undefined;
        const num = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) && x >= 0 ? x : 0);
        const list: Array<[string, InstRecord]> = [];
        const recs = raw && typeof raw === 'object' ? raw.recs : undefined;
        if (recs && typeof recs === 'object' && !Array.isArray(recs)) {
          for (const [id, v] of Object.entries(recs as Record<string, InstRecord>)) {
            if (!INSTALL_ID_RE.test(id) || !v || typeof v !== 'object') continue;
            list.push([id, { first: num(v.first), last: num(v.last), count: num(v.count), version: typeof v.version === 'string' ? v.version : '?', os: typeof v.os === 'string' ? v.os : '' }]);
          }
        }
        if (list.length > INST_MAX) list.sort((x, y) => y[1].last - x[1].last); // keep the most recently seen INST_MAX
        this.inst = new Map(list.slice(0, INST_MAX));
        const since = raw && typeof raw === 'object' ? raw.since : undefined;
        const skipped = raw && typeof raw === 'object' ? raw.skipped : undefined;
        this.instSince = typeof since === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(since) ? since : null;
        this.instSkipped = typeof skipped === 'number' && Number.isInteger(skipped) && skipped >= 0 ? skipped : 0;
        this.instBud.load(got.get(INST_BUDGET_KEY));
      })().catch((e) => {
        this.instLoaded = null; // tried again with the next request
        throw e;
      });
    }
    return this.instLoaded;
  }

  /** The install state as a fresh plain object built from memory (what INST_KEY holds). */
  private instBlob(): InstBlob {
    const recs: Record<string, InstRecord> = {};
    for (const [id, r] of this.inst) recs[id] = { first: r.first, last: r.last, count: r.count, version: r.version, os: r.os };
    return { since: this.instSince, skipped: this.instSkipped, recs };
  }

  /** The one write shape: the install value + the budget row, in a single put. Memory is changed by the caller first; rejects if the put fails. */
  private saveInst(now: number): Promise<void> {
    return this.state.storage.put({ [INST_KEY]: this.instBlob(), [INST_BUDGET_KEY]: this.instBud.after(INST_ROWS, now) });
  }

  /** Fixed-window counter per key; false = over the limit. A full table is cleared and counting starts over (writes are limited by their own budget). */
  private tick<V extends { n: number }>(m: Map<string, V>, key: string, fresh: () => V, expired: (v: V) => boolean, max: number): boolean {
    let v = m.get(key);
    if (v && expired(v)) v = undefined;
    if (!v) {
      if (m.size >= PING_MAP_MAX) {
        for (const [k, x] of m) if (expired(x)) m.delete(k);
        if (m.size >= PING_MAP_MAX) m.clear();
      }
      v = fresh();
      m.set(key, v);
    }
    if (v.n >= max) return false;
    v.n += 1;
    return true;
  }

  private async handlePing(request: Request): Promise<Response> {
    const ok = (dropped: boolean) =>
      new Response(JSON.stringify(dropped ? { ok: true, dropped: true } : { ok: true }), { headers: { 'Content-Type': 'application/json' } });
    let body: { id?: unknown; version?: unknown; os?: unknown };
    try {
      body = (await request.json()) as typeof body;
    } catch {
      return ok(true);
    }
    if (!body || typeof body !== 'object') return ok(true);
    if (typeof body.id !== 'string' || !INSTALL_ID_RE.test(body.id)) return ok(true);
    const id = body.id;
    const version = typeof body.version === 'string' && VERSION_RE.test(body.version) ? body.version : '?';
    const os = cleanOs(body.os);
    const ip = request.headers.get('X-Radar-Ip64') ?? 'unknown';
    const now = Date.now();
    const today = dayKey(now);

    if (!this.tick(this.pingMin, ip, () => ({ start: now, n: 0 }), (v) => now - v.start >= 60_000, PING_IP_PER_MIN)) return ok(true);
    try {
      await this.loadInst();
    } catch {
      return ok(true);
    }

    const cur = this.inst.get(id);
    if (cur) {
      // At most one stored update per installation per Korea date (a version or OS change shows from the next day on).
      if (dayKey(cur.last) === today) return ok(false);
      const next: InstRecord = { ...cur, last: now, version, os, count: cur.count + 1 };
      if (this.instBud.check(INST_ROWS, now) !== null) return ok(true);
      this.inst.set(id, next); // reserved before the put so a second request for the same id sees it
      try {
        await this.saveInst(now);
      } catch {
        if (this.inst.get(id) === next) this.inst.set(id, cur); // only undo my own change
        return ok(true);
      }
      this.instBud.commit(INST_ROWS, now);
      return ok(false);
    }

    // A new installation.
    const dayExpired = (v: { day: string }) => v.day !== today;
    const used = this.pingDay.get(ip);
    // Refusals by the per-address daily limit are counted with the budget refusals (installs_throttled).
    const refuseNew = () => {
      this.instBud.noteRefusal(now);
      return ok(true);
    };
    if (used && !dayExpired(used) && used.n >= PING_IP_NEW_PER_DAY) return refuseNew();
    const rec: InstRecord = { first: now, last: now, count: 1, version, os };
    if (this.inst.size >= INST_MAX) {
      // Full: look for the stalest record; if it is old enough it is replaced, otherwise the signal is only counted in
      // instSkipped (signals left out because of the cap; a left-out PC that pings again is counted again).
      let oldId: string | null = null;
      let oldRec: InstRecord | null = null;
      for (const [k, v] of this.inst) if (!oldRec || v.last < oldRec.last) { oldId = k; oldRec = v; }
      if (oldId !== null && oldRec && now - oldRec.last > INST_STALE_DAYS * 86400_000) {
        if (this.instBud.check(INST_ROWS, now) !== null) return ok(true);
        if (!this.tick(this.pingDay, ip, () => ({ day: today, n: 0 }), dayExpired, PING_IP_NEW_PER_DAY)) return refuseNew();
        this.inst.delete(oldId);
        this.inst.set(id, rec); // memory first so a concurrent request sees the new state
        try {
          await this.saveInst(now); // one put holds both the removal and the new record
        } catch {
          if (this.inst.get(id) === rec) this.inst.delete(id); // only undo my own changes
          if (!this.inst.has(oldId)) this.inst.set(oldId, oldRec);
          return ok(true);
        }
        this.instBud.commit(INST_ROWS, now);
        return ok(false);
      }
      if (this.instBud.check(INST_ROWS, now) !== null) return ok(true);
      if (!this.tick(this.pingDay, ip, () => ({ day: today, n: 0 }), dayExpired, PING_IP_NEW_PER_DAY)) return refuseNew();
      this.instSkipped += 1;
      try {
        await this.saveInst(now);
      } catch {
        this.instSkipped -= 1; // only undo my own count
        return ok(true);
      }
      this.instBud.commit(INST_ROWS, now);
      return ok(true);
    }
    if (this.instBud.check(INST_ROWS, now) !== null) return ok(true);
    if (!this.tick(this.pingDay, ip, () => ({ day: today, n: 0 }), dayExpired, PING_IP_NEW_PER_DAY)) return refuseNew();
    const setSince = this.instSince === null;
    if (setSince) this.instSince = today;
    this.inst.set(id, rec); // reserved before the put so a second request for the same id sees it
    try {
      await this.saveInst(now);
    } catch {
      if (this.inst.get(id) === rec) this.inst.delete(id); // only undo my own changes
      if (setSince && this.instSince === today) this.instSince = null;
      return ok(true);
    }
    this.instBud.commit(INST_ROWS, now);
    return ok(false);
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;

    if (path === '/ping' && request.method === 'POST') return this.handlePing(request);

    if (path === '/join' && request.method === 'POST') {
      const body = (await request.json()) as {
        roomCode?: string;
        country?: string | null;
        appVersion?: string | null;
      };
      await this.load();
      const code = body.roomCode;
      if (code && (code in this.counts || Object.keys(this.counts).length < MAX_ROOM_COUNTS)) {
        this.counts[code] = (this.counts[code] ?? 0) + 1;
        this.dirty.counts = true;
      }
      // Anonymous stats
      const now = Date.now();
      const stats = this.stats;
      stats.totalJoins += 1;
      const country = body.country ?? 'UNKNOWN';
      stats.byCountry[country] = (stats.byCountry[country] ?? 0) + 1;
      const dk = dayKey(now);
      stats.byDay[dk] = stats.byDay[dk] ?? { joins: 0, minutes: 0 };
      stats.byDay[dk].joins += 1;
      const hk = String(kstHour(now));
      stats.byHour[hk] = (stats.byHour[hk] ?? 0) + 1;
      trimDays(stats.byDay, STATS_DAY_RETENTION);
      this.dirty.stats = true;

      // Per-day country / version counts, Korea-time days [M4, M2].
      const s2 = this.s2;
      if (!s2.since) s2.since = dk;
      const cc = typeof country === 'string' && COUNTRY_RE.test(country) ? country : 'UNKNOWN';
      const cday = (s2.byCountryDay[dk] = s2.byCountryDay[dk] ?? {});
      cday[cc] = (cday[cc] ?? 0) + 1;
      addVersionCount((s2.byVersionDay[dk] = s2.byVersionDay[dk] ?? {}), body.appVersion);
      trimDays(s2.byCountryDay, STATS_DAY_RETENTION);
      trimDays(s2.byVersionDay, STATS_DAY_RETENTION);
      this.dirty.s2 = true;
      await this.persist(now);
      return new Response(JSON.stringify({ ok: true }), {
        headers: { 'Content-Type': 'application/json' },
      });
    }

    if (path === '/leave' && request.method === 'POST') {
      const body = (await request.json()) as {
        roomCode?: string;
        country?: string | null;
        durationMs?: number;
        remaining?: number;
      };
      await this.load();
      const code = body.roomCode;
      if (code) {
        const counts = this.counts;
        if (counts[code]) {
          counts[code] -= 1;
          // The room itself saw nobody left in it: drop the entry even if the counter had drifted [M6].
          if (counts[code] <= 0 || body.remaining === 0) delete counts[code];
          this.dirty.counts = true;
        }
      }
      const minutes = Math.max(0, Math.round((body.durationMs ?? 0) / 60000));
      if (minutes > 0) {
        const stats = this.stats;
        stats.totalMinutes += minutes;
        const dk = dayKey(Date.now());
        stats.byDay[dk] = stats.byDay[dk] ?? { joins: 0, minutes: 0 };
        stats.byDay[dk].minutes += minutes;
        trimDays(stats.byDay, STATS_DAY_RETENTION);
        this.dirty.stats = true;
        if (!this.s2.since) {
          this.s2.since = dk;
          this.dirty.s2 = true;
        }
      }
      await this.persist(Date.now());
      return new Response(JSON.stringify({ ok: true }), {
        headers: { 'Content-Type': 'application/json' },
      });
    }

    // A room with no live participants: forget its counter (a missed "leave" would otherwise keep it listed forever).
    if (path === '/room-empty' && request.method === 'POST') {
      const body = (await request.json()) as { roomCode?: string };
      await this.load();
      const code = body.roomCode;
      if (code && code in this.counts) {
        delete this.counts[code];
        this.dirty.counts = true;
        await this.persist(Date.now());
      }
      return new Response(JSON.stringify({ ok: true }), {
        headers: { 'Content-Type': 'application/json' },
      });
    }

    if (path === '/active-rooms') {
      await this.load();
      await this.settleHeld(Date.now());
      const counts = this.counts;
      // Rooms with people, biggest first, then the most recently added (object keys keep insertion order: later = newer).
      const live = Object.keys(counts)
        .map((code, i) => ({ code, n: counts[code], i }))
        .filter((r) => r.n > 0)
        .sort((a, b) => b.n - a.n || b.i - a.i);
      const lim = Number(url.searchParams.get('limit'));
      const take = Number.isInteger(lim) && lim > 0 ? lim : live.length;
      const rest = live.slice(take);
      return new Response(
        JSON.stringify({
          rooms: live.slice(0, take).map((r) => r.code),
          roomsOmitted: rest.length,
          participantsOmitted: rest.reduce((s, r) => s + r.n, 0), // what the counters know (not asked of the Room objects)
        }),
        { headers: { 'Content-Type': 'application/json' } }
      );
    }

    if (path === '/stats') {
      await this.load();
      await this.settleHeld(Date.now());
      const stats = this.stats;
      const s2 = this.s2;
      // Install counts come from the memory copy of the INST_KEY value (read from storage once per wake-up, not on every poll).
      let instPart: Record<string, unknown> = {};
      try {
        await this.loadInst();
        const nowMs = Date.now();
        const todayKey = dayKey(nowMs);
        const weekStart = dayKey(nowMs - 6 * 86400_000);
        let day = 0;
        let week = 0;
        // last = first stored signal of a Korea date, so Korea-date comparison is exact (today + the 6 days before).
        for (const r of this.inst.values()) {
          const k = dayKey(r.last);
          if (k === todayKey) day += 1;
          if (k >= weekStart) week += 1;
        }
        instPart = { installs: this.inst.size, active_today: day, active_week: week, skipped_new: this.instSkipped, installs_since: this.instSince, installs_throttled: this.instBud.throttledOut() };
      } catch {
        // install counts unavailable: the meeting stats are still answered without them
      }
      return new Response(
        JSON.stringify({
          api: 2,
          ...stats,
          dayTz: 'KST',
          dayTzSince: s2.since,
          byCountryDay: s2.byCountryDay,
          byVersionDay: s2.byVersionDay,
          throttled: this.bud.throttledOut(), // the worker front adds the report object's own counts (see /api/stats)
          ...instPart,
        }),
        {
          headers: { 'Content-Type': 'application/json' },
        }
      );
    }

    return new Response('Not found', { status: 404 });
  }
}

// ============== Settings Durable Object (company form: logo / name / doc no.) ==============
// One record, shared by every PC. Holds the only thing the server persists for the
// minutes feature — the letterhead — never any meeting content.
// Failed admin attempts are counted per client here (not in the Worker) because a
// Worker isolate's memory is neither shared nor durable, so a limit kept there
// would not hold.
const COMPANY_NAME_MAX = 60;
const COMPANY_DOCNO_MAX = 40;
const COMPANY_LOGO_MAX = 400_000;
const COMPANY_LOGO_PREFIXES = ['data:image/png;base64,', 'data:image/jpeg;base64,'];
const COMPANY_FAIL_MAX = 10; // failed password attempts allowed per window
const COMPANY_FAIL_WINDOW_MS = 10 * 60 * 1000;
const FAIL_PRUNE_EVERY_MS = 60 * 1000;

type CompanyRecord = { name: string; docNo: string; logo: string | null; updatedAt: number };
type FailRecord = { count: number; windowStart: number };

async function sha256(text: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
}

/** Compares digests of both sides, so neither the value nor its length leaks via timing. */
async function safeEqual(a: string, b: string): Promise<boolean> {
  const [x, y] = await Promise.all([sha256(a), sha256(b)]);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

function jsonResponse(status: number, body: unknown, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...extra },
  });
}

export class SettingsDO {
  private state: DurableObjectState;
  private env: Env;
  private lastPrune = 0;
  private bud = new WriteBudget(FAIL_BUDGET_HOUR, FAIL_BUDGET_DAY, Date.now());
  private budLoaded = false;
  // Wrong guesses counted in memory only (see checkAdmin): client key -> count / window start.
  private memFail = new Map<string, { count: number; start: number }>();
  // Fixed slots for new clients while memFail is full: { window number, count } — a guesser cannot get unlimited tries by arriving after the table filled.
  private memSlots: Array<{ w: number; n: number } | null> = new Array(MEM_FAIL_SLOTS).fill(null);

  constructor(state: DurableObjectState, env: Env) {
    this.state = state;
    this.env = env;
  }

  private async ensureBudget(): Promise<void> {
    if (this.budLoaded) return;
    this.bud.load(await this.state.storage.get(BUDGET_KEY));
    this.budLoaded = true;
  }

  async fetch(request: Request): Promise<Response> {
    const path = new URL(request.url).pathname;
    if (path === '/throttled' && request.method === 'GET') {
      await this.ensureBudget();
      return jsonResponse(200, { throttled: this.bud.throttledOut() });
    }
    if (path === '/get' && request.method === 'GET') return this.get();
    if (path === '/set' && request.method === 'POST') return this.set(request);
    if (path === '/verify' && request.method === 'POST') return this.verify(request);
    return new Response('Not found', { status: 404 });
  }

  /**
   * Admin password check for every endpoint that takes ADMIN_PASSWORD (bugs, auth, presence, stats, company).
   * They all share one failed-attempt counter per client, so guessing is bounded no matter which door is used.
   */
  private async verify(request: Request): Promise<Response> {
    let body: any = null;
    try {
      body = JSON.parse(await request.text());
    } catch {
      // treated as an empty password below
    }
    const given = body && typeof body.password === 'string' ? body.password : '';
    const allowRead = !!body && body.scope === 'read';
    const denied = await this.checkAdmin(given, request.headers.get('X-Client-Ip') ?? 'unknown', allowRead);
    return denied ?? jsonResponse(200, { ok: true });
  }

  /**
   * null = password accepted (and the client's failure counter cleared);
   * otherwise the Response to send: 503 not configured, 429 locked out, 403 wrong.
   */
  private async checkAdmin(given: string, clientIp: string, allowRead = false): Promise<Response | null> {
    const admin = (this.env.ADMIN_PASSWORD ?? '').trim();
    if (!admin) return jsonResponse(503, { error: 'admin not configured' });
    // B: PikRadar's read-only key. Not set (or blank) = not compared at all, so a blank password never matches it.
    const readKey = (this.env.RADAR_READ_KEY ?? '').trim();

    // Everything that needs a non-storage await comes first. The storage steps
    // below then run back to back, so concurrent attempts cannot both read the
    // same failure count and undercount.
    const [match, matchRead, ipDigest] = await Promise.all([
      safeEqual(given, admin),
      readKey ? safeEqual(given, readKey) : Promise.resolve(false),
      sha256(clientIp),
    ]);
    // Only a digest of the address is kept, and only for the length of the window.
    const failKey =
      'fail:' +
      Array.from(ipDigest.slice(0, 16), (b) => b.toString(16).padStart(2, '0')).join('');

    const now = Date.now();
    const stored = await this.state.storage.get<FailRecord>(failKey);
    const rec = stored && now - stored.windowStart < COMPANY_FAIL_WINDOW_MS ? stored : null;

    // Locked out: refuse even a correct password until the window has passed.
    if (rec && rec.count >= COMPANY_FAIL_MAX) {
      const retryAfter = Math.max(
        1,
        Math.ceil((rec.windowStart + COMPANY_FAIL_WINDOW_MS - now) / 1000)
      );
      return jsonResponse(
        429,
        { error: 'too many attempts', retryAfter },
        { 'Retry-After': String(retryAfter) }
      );
    }

    // Memory lock (no storage write): while the fail budget is used up nothing is recorded, so wrong guesses are counted
    // here instead — otherwise someone could use up the budget from a few addresses and then guess from one address
    // without end. Same rule as the stored lockout: 10 per 10 minutes per client, and a locked client is refused even
    // with the right password or the PikRadar key. A restart of this object clears it (accepted).
    const memRaw = this.memFail.get(failKey);
    const mem = memRaw && now - memRaw.start < COMPANY_FAIL_WINDOW_MS ? memRaw : undefined;
    if (mem && mem.count >= COMPANY_FAIL_MAX) {
      const retryAfter = Math.max(1, Math.ceil((mem.start + COMPANY_FAIL_WINDOW_MS - now) / 1000));
      return jsonResponse(429, { error: 'too many attempts', retryAfter }, { 'Retry-After': String(retryAfter) });
    }
    // A client the full table could not take is counted in a fixed slot instead; a slot past 10 locks every client hashed
    // into it for the window — right password and PikRadar key included (same rule as the other locks).
    const slotIdx = ((ipDigest[0] << 24) | (ipDigest[1] << 16) | (ipDigest[2] << 8) | ipDigest[3]) >>> 0;
    const slotNo = slotIdx % MEM_FAIL_SLOTS;
    const slotWin = Math.floor(now / COMPANY_FAIL_WINDOW_MS);
    if (!mem && !this.memFail.has(failKey) && this.memFail.size >= MEM_FAIL_MAX_KEYS) {
      const sl = this.memSlots[slotNo];
      if (sl && sl.w === slotWin && sl.n >= COMPANY_FAIL_MAX) {
        const retryAfter = Math.max(1, Math.ceil(((slotWin + 1) * COMPANY_FAIL_WINDOW_MS - now) / 1000));
        return jsonResponse(429, { error: 'too many attempts', retryAfter }, { 'Retry-After': String(retryAfter) });
      }
    }

    // The read-only key, right but used on an admin-only door: refused (403 -> 401), and NOT counted as a failed
    // guess (a PikRadar bug must not lock PikRadar out). It does not clear the counter either.
    if (!match && matchRead) {
      return allowRead ? null : jsonResponse(403, { error: 'forbidden' });
    }
    if (!match) {
      // A wrong guess is written down only while the write budget has room (every door that takes the admin password
      // ends here, and anyone may guess). Over it: nothing is written and the answer is the same "wrong password".
      // Already-recorded lockouts (429 above), the right password and the PikRadar key never reach this branch, so they
      // do not touch the budget. The lockout itself (COMPANY_FAIL_* count / window / prune) is unchanged.
      await this.ensureBudget();
      if (this.bud.check(FAIL_RECORD_ROWS, now) !== null) {
        // Nothing is written, but the guess still counts — in memory (continues from the stored count if there is one).
        const base = mem ?? (rec ? { count: rec.count, start: rec.windowStart } : undefined);
        if (!mem && !this.memFail.has(failKey) && this.memFail.size >= MEM_FAIL_MAX_KEYS) {
          // The table is full: drop only keys of past windows. If it is still full, never push an existing key out (that would
          // restart its count from 0 — a guesser could fill the table to get fresh tries); refuse this NEW client's wrong guess
          // instead (fail closed). Right passwords and the PikRadar key of clients that are not locked still pass: filling the
          // table must not lock the admin or PikRadar out.
          let soonest = Infinity;
          for (const [k, v] of this.memFail) {
            if (now - v.start >= COMPANY_FAIL_WINDOW_MS) this.memFail.delete(k);
            else soonest = Math.min(soonest, v.start + COMPANY_FAIL_WINDOW_MS - now);
          }
          if (this.memFail.size >= MEM_FAIL_MAX_KEYS) {
            const sl = this.memSlots[slotNo];
            if (sl && sl.w === slotWin) sl.n++;
            else this.memSlots[slotNo] = { w: slotWin, n: 1 };
            const retryAfter = Math.max(1, Math.ceil(soonest / 1000));
            return jsonResponse(429, { error: 'too many attempts', retryAfter }, { 'Retry-After': String(retryAfter) });
          }
        }
        this.memFail.set(failKey, { count: (base?.count ?? 0) + 1, start: base?.start ?? now });
        await this.bud.flushIfDue(this.state.storage, now);
        return jsonResponse(403, { error: 'forbidden' });
      }
      await this.state.storage.put({
        [failKey]: { count: (rec?.count ?? 0) + 1, windowStart: rec?.windowStart ?? now } as FailRecord,
        [BUDGET_KEY]: this.bud.after(FAIL_RECORD_ROWS, now),
      });
      this.bud.commit(FAIL_RECORD_ROWS, now);
      await this.pruneFailures(now);
      return jsonResponse(403, { error: 'forbidden' });
    }
    if (stored) await this.state.storage.delete(failKey);
    this.memFail.delete(failKey);
    return null;
  }

  private async get(): Promise<Response> {
    const rec = await this.state.storage.get<CompanyRecord>('company');
    return jsonResponse(200, {
      name: rec?.name ?? '',
      docNo: rec?.docNo ?? '',
      logo: rec?.logo ?? null,
      updatedAt: rec?.updatedAt ?? 0,
    });
  }

  private async set(request: Request): Promise<Response> {
    let body: any;
    try {
      body = JSON.parse(await request.text());
    } catch {
      return jsonResponse(400, { error: 'invalid json' });
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return jsonResponse(400, { error: 'invalid body' });
    }

    const given = typeof body.password === 'string' ? body.password : '';
    const denied = await this.checkAdmin(given, request.headers.get('X-Client-Ip') ?? 'unknown');
    if (denied) return denied;

    // Authenticated. A request that is wrong in shape is the caller's bug, not an attack.
    const { name, docNo, logo } = body;
    if (typeof name !== 'string' || typeof docNo !== 'string') {
      return jsonResponse(400, { error: 'name and docNo must be strings' });
    }
    const cleanName = name.trim();
    const cleanDocNo = docNo.trim();
    if (cleanName.length > COMPANY_NAME_MAX) return jsonResponse(400, { error: 'name too long' });
    if (cleanDocNo.length > COMPANY_DOCNO_MAX) return jsonResponse(400, { error: 'docNo too long' });
    // These end up in the workbook's header/footer, where a line break would break the layout.
    if (/[\u0000-\u001f\u007f]/.test(cleanName) || /[\u0000-\u001f\u007f]/.test(cleanDocNo)) {
      return jsonResponse(400, { error: 'control characters not allowed' });
    }
    if (logo !== null) {
      if (typeof logo !== 'string') return jsonResponse(400, { error: 'logo must be null or string' });
      const prefix = COMPANY_LOGO_PREFIXES.find((p) => logo.startsWith(p));
      if (!prefix) return jsonResponse(400, { error: 'logo must be a PNG or JPEG data URL' });
      if (logo.length > COMPANY_LOGO_MAX) return jsonResponse(400, { error: 'logo too large' });
      if (!BASE64_BODY.test(logo.slice(prefix.length))) {
        return jsonResponse(400, { error: 'logo is not valid base64' });
      }
    }

    const updatedAt = Date.now();
    await this.state.storage.put<CompanyRecord>('company', {
      name: cleanName,
      docNo: cleanDocNo,
      logo,
      updatedAt,
    });
    return jsonResponse(200, { ok: true, updatedAt });
  }

  /** Drops expired failure counters, at most once a minute. */
  private async pruneFailures(now: number): Promise<void> {
    if (now - this.lastPrune < FAIL_PRUNE_EVERY_MS) return;
    this.lastPrune = now;
    const all = await this.state.storage.list<FailRecord>({ prefix: 'fail:' });
    const expired: string[] = [];
    for (const [key, value] of all) {
      if (now - value.windowStart >= COMPANY_FAIL_WINDOW_MS) expired.push(key);
    }
    if (expired.length > 0) await deleteChunked(this.state.storage, expired);
  }
}
