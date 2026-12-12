import { pickT } from '../i18n';

const SIGNALING_HTTP =
  (import.meta as unknown as { env?: { VITE_SIGNALING_URL?: string } }).env
    ?.VITE_SIGNALING_URL?.replace(/^wss:/i, 'https:')
    ?.replace(/^ws:/i, 'http:') // 로컬 시험 서버(ws://127.0.0.1:8787)로 관리자 로그인·회사 양식을 시험할 수 있게 (운영 wss:// 는 그대로)
    ?.replace(/\/?$/, '') ?? 'https://meet-sig.jcseo.workers.dev';

const STR = {
  ko: {
    countryKR: '🇰🇷 한국',
    countryVN: '🇻🇳 베트남',
    countryUS: '🇺🇸 미국',
    countryJP: '🇯🇵 일본',
    countryCN: '🇨🇳 중국',
    countryUnknown: '❔ 알 수 없음',
    diagNarrowUplink:
      '📶 보고한 PC가 화면을 공유하던 중, 그 PC의 인터넷(올리기)이 좁거나 막혀 끊긴 것으로 보입니다. 인터넷이 더 빠른 참가자가 대신 공유하면 나아질 수 있습니다.',
    diagPcBusy:
      '🖥️ 보고한 PC가 너무 바쁘거나(CPU 과부하) 절전 상태였던 것으로 보입니다. 무거운 프로그램을 끄고 회의하면 나아질 수 있습니다.',
    diagOwnNetwork:
      '📶 보고한 PC의 모든 연결이 함께 끊겼습니다. 그 PC 쪽 인터넷이 잠시 끊긴 것으로 보입니다.',
    diagOtherSide: '📶 일부 참가자와의 연결만 끊겼습니다. 그 참가자 쪽 인터넷이나 PC 문제로 보입니다.',
    diagUnknownCause: '💡 연결이 한동안 응답하지 않아 끊겼습니다. 기록만으로는 원인을 가릴 수 없습니다.',
    diagOldFailed:
      '💡 연결이 한동안 응답하지 않아 끊겼습니다. 이 버전은 원인을 가릴 값을 남기지 않습니다(1.13.3부터 남깁니다).',
    diagRecovered: (all: string, sec: string) => ` · 끊긴 ${all}명 모두 ${sec}초 만에 다시 연결됨`,
    diagNotRecovered: (done: string, all: string, sec: string) =>
      ` · 끊긴 ${all}명 중 ${done}명만 ${sec}초 안에 다시 연결됨`,
    diagRestRecovered: (gone: string, sec: string) => ` · 회의에서 나간 ${gone}명을 빼고 모두 ${sec}초 만에 다시 연결됨`,
    diagGone: (n: string) => ` (${n}명은 회의에서 나감)`,
    diagSelfLeft: ' (그 뒤 보고한 PC가 회의에서 나감)',
    diagPermissionDenied:
      '💡 Windows 마이크/카메라 권한 차단 가능성. 사용자에게 권한 설정 안내 필요.',
    diagNotReadable:
      '💡 다른 프로그램(Zoom/Teams 등)이 마이크를 점유 중. 그 앱 종료 안내.',
    diagNotAllowed: '💡 사용자가 마이크 권한을 거부. 브라우저/OS 권한 재설정 필요.',
    diagScreenShareFailed: '💡 Windows 화면 캡처 권한 차단 가능성.',
    diagUpdateFailed:
      '💡 GitHub Releases 접근 불가 (방화벽?) 또는 디스크 용량 부족.',
  },
  en: {
    countryKR: '🇰🇷 Korea',
    countryVN: '🇻🇳 Vietnam',
    countryUS: '🇺🇸 USA',
    countryJP: '🇯🇵 Japan',
    countryCN: '🇨🇳 China',
    countryUnknown: '❔ Unknown',
    diagNarrowUplink:
      "📶 The reporting PC was sharing its screen and its internet upload looks too narrow or congested. Letting a participant with faster internet share instead may help.",
    diagPcBusy:
      '🖥️ The reporting PC looks overloaded (CPU) or was asleep. Closing heavy programs may help.',
    diagOwnNetwork:
      "📶 All connections of the reporting PC dropped together: its own internet looks to have been down for a moment.",
    diagOtherSide: "📶 Only some connections dropped: those participants' internet or PC is the likely cause.",
    diagUnknownCause: '💡 The connection stopped answering and was dropped. The readings do not show why.',
    diagOldFailed:
      '💡 The connection stopped answering and was dropped. This version keeps no readings that show why (1.13.3 and later do).',
    diagRecovered: (all: string, sec: string) => ` · all ${all} lost connections were back within ${sec}s`,
    diagNotRecovered: (done: string, all: string, sec: string) => ` · only ${done} of ${all} lost connections were back after ${sec}s`,
    diagRestRecovered: (gone: string, sec: string) => ` · all were back within ${sec}s except ${gone} who left the meeting`,
    diagGone: (n: string) => ` (${n} left the meeting)`,
    diagSelfLeft: ' (the reporting PC then left the meeting)',
    diagPermissionDenied:
      '💡 Possible Windows mic/camera permission block. User needs guidance on permission settings.',
    diagNotReadable:
      '💡 Another program (Zoom/Teams, etc.) is holding the microphone. Advise the user to close that app.',
    diagNotAllowed:
      '💡 User denied microphone permission. Browser/OS permission needs to be reset.',
    diagScreenShareFailed: '💡 Possible Windows screen capture permission block.',
    diagUpdateFailed:
      '💡 Cannot reach GitHub Releases (firewall?) or insufficient disk space.',
  },
};

const PASSWORD_KEY = 'adminPassword';

export function getStoredPassword(): string | null {
  return localStorage.getItem(PASSWORD_KEY);
}

export function setStoredPassword(password: string): void {
  localStorage.setItem(PASSWORD_KEY, password);
}

export function clearStoredPassword(): void {
  localStorage.removeItem(PASSWORD_KEY);
}

export async function verifyPassword(password: string): Promise<boolean> {
  try {
    const resp = await fetch(`${SIGNALING_HTTP}/api/auth`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password }),
    });
    return resp.ok;
  } catch {
    return false;
  }
}

export type BugReportRecord = {
  id: string;
  ts: number;
  type: string;
  severity: 'critical' | 'warning' | 'info';
  message: string;
  appVersion: string;
  os: string;
  arch?: string;
  locale?: string;
  userAgent?: string;
  tz?: string;
  roomCodeMasked?: string;
  participantCount?: number;
  details?: Record<string, unknown>;
  userDescription?: string;
  logs?: Array<{ level: string; ts: number; msg: string }>;
  read?: boolean;
  feedbackCategory?: string;
  submitterName?: string;
};

export async function fetchBugs(
  password: string,
  limit = 50,
  offset = 0
): Promise<{ reports: BugReportRecord[]; unread: number; total: number } | null> {
  try {
    const resp = await fetch(`${SIGNALING_HTTP}/api/bugs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password, limit, offset }),
    });
    if (!resp.ok) return null;
    return (await resp.json()) as {
      reports: BugReportRecord[];
      unread: number;
      total: number;
    };
  } catch {
    return null;
  }
}

export async function markBugAction(
  password: string,
  id: string,
  action: 'read' | 'delete'
): Promise<boolean> {
  try {
    const resp = await fetch(`${SIGNALING_HTTP}/api/bugs/${id}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password, action }),
    });
    return resp.ok;
  } catch {
    return false;
  }
}

export type PresenceParticipant = {
  displayName: string;
  country: string | null;
  city: string | null;
  region: string | null;
  ipMasked: string;
  connectedAt: number | null;
  roomCode: string;
};

export async function fetchPresence(
  password: string
): Promise<{ now: number; participants: PresenceParticipant[] } | null> {
  try {
    const resp = await fetch(`${SIGNALING_HTTP}/api/presence`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password }),
    });
    if (!resp.ok) return null;
    return (await resp.json()) as {
      now: number;
      participants: PresenceParticipant[];
    };
  } catch {
    return null;
  }
}

export type UsageStats = {
  totalJoins: number;
  totalMinutes: number;
  byCountry: Record<string, number>;
  byDay: Record<string, { joins: number; minutes: number }>;
  byHour: Record<string, number>;
};

export async function fetchStats(password: string): Promise<UsageStats | null> {
  try {
    const resp = await fetch(`${SIGNALING_HTTP}/api/stats`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password }),
    });
    if (!resp.ok) return null;
    return (await resp.json()) as UsageStats;
  } catch {
    return null;
  }
}

export function countryName(code: string | null): string {
  const t = pickT(STR);
  const countryNames: Record<string, string> = {
    KR: t.countryKR,
    VN: t.countryVN,
    US: t.countryUS,
    JP: t.countryJP,
    CN: t.countryCN,
    UNKNOWN: t.countryUnknown,
  };
  if (!code) return t.countryUnknown;
  return countryNames[code] ?? `🌐 ${code}`;
}

/**
 * Auto-diagnose a bug report based on patterns. Returns a hint string
 * or undefined if no specific pattern matched.
 */
export function autoDiagnose(r: BugReportRecord): string | undefined {
  const t = pickT(STR);
  if (r.type === 'webrtc-failed') {
    const d = r.details as { mode?: string; stage?: string } | undefined;
    if (!d?.mode) return t.diagOldFailed;
    const causes = new Map([
      ['narrow-uplink', t.diagNarrowUplink],
      ['pc-busy', t.diagPcBusy],
      ['own-network', t.diagOwnNetwork],
      ['other-side', t.diagOtherSide],
    ]);
    const m = /^(\d+)\/(\d+) recovered(?:, (\d+) gone)? (in|after|left at) (\d+)s$/.exec(d.stage ?? '');
    let outcome = '';
    if (m) {
      const [, done, all, gone, when, sec] = m;
      if (gone && done !== '0' && Number(done) + Number(gone) === Number(all)) {
        outcome = t.diagRestRecovered(gone, sec);
      } else {
        outcome = done === all ? t.diagRecovered(all, sec) : t.diagNotRecovered(done, all, sec);
        if (gone) outcome += t.diagGone(gone);
      }
      if (when === 'left at') outcome += t.diagSelfLeft;
    }
    return (causes.get(d.mode) ?? t.diagUnknownCause) + outcome;
  }
  if (r.type === 'permission-denied' || /permission/i.test(r.message)) {
    return t.diagPermissionDenied;
  }
  if (/NotReadableError/i.test(r.message)) {
    return t.diagNotReadable;
  }
  if (/NotAllowedError/i.test(r.message)) {
    return t.diagNotAllowed;
  }
  if (r.type === 'screen-share-failed') {
    return t.diagScreenShareFailed;
  }
  if (r.type === 'update-failed') {
    return t.diagUpdateFailed;
  }
  return undefined;
}
