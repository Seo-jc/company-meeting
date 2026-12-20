import { useEffect, useRef, useState } from 'react';
import Logo from './Logo';
import AudioDevices from './AudioDevices';
import Manual from './Manual';
import AdminLogin from './AdminLogin';
import BugViewerModal from './BugViewerModal';
import FeedbackModal from './FeedbackModal';
import PromoteRenameDialog from './PromoteRenameDialog';
import PresenceModal from './PresenceModal';
import CompanyFormSettings from './CompanyFormSettings';
import {
  fetchBugs,
  getStoredPassword,
  clearStoredPassword,
} from '../lib/adminAuth';
import { useLang, useT } from '../i18n';

const STR = {
  ko: {
    presence: '👥 접속 현황',
    presenceTip: '접속 현황 보기 (관리자 전용)',
    bugs: '🐞 버그 확인',
    bugsTip: '버그 보고서 보기 (관리자 전용)',
    companyForm: '🏢 회사 양식',
    companyFormTip: '회의록 엑셀의 회사 로고·회사명·문서번호 설정 (관리자 전용)',
    adminLogout: '🔒 관리자 나가기',
    adminLogoutTip: '관리자 모드를 끝냅니다 (이 PC에 기억된 관리자 비밀번호도 지웁니다)',
    subtitle: '사내 음성 회의 + 화면 공유',
    nameLabel: '이름',
    namePlaceholder: '회의에서 표시될 이름',
    createSection: '새 회의 만들기',
    codePlaceholderCreate: '고정 코드 (비워두면 랜덤)',
    create: '만들기',
    or: '또는',
    joinSection: '코드로 참가',
    codePlaceholderJoin: '회의 코드',
    join: '참가',
    manual: '📖 사용자 메뉴얼',
    manualTip: '사용자 메뉴얼을 봅니다',
    feedback: '💡 의견 보내기',
    feedbackTip: '기능 제안이나 의견을 보냅니다',
    recentTitle: '최근 회의',
    recentEmpty1: '참여했던 회의가',
    recentEmpty2: '이곳에 표시됩니다',
    rejoinTip: '클릭해서 다시 참가',
    noName: '이름 없음',
    promoteTip: '저장된 회의로 추가',
    saveAria: '저장',
    deleteTip: '삭제',
    deleteAria: '삭제',
    savedTitle: '저장된 회의',
    addTip: '회의 추가',
    add: '+ 추가',
    savedNamePlaceholder: '회의 이름 (예: 주간 회의)',
    savedCodePlaceholder: '고정 코드 (예: WEEKLY)',
    save: '저장',
    cancel: '취소',
    savedEmpty1: '자주 쓰는 회의를 저장하면',
    savedEmpty2: '한 번에 참가할 수 있습니다',
    joinTip: '클릭해서 참가',
    unit: '명',
    empty: '비어 있음',
    errNameFirst: '이름을 먼저 입력해주세요',
    errCodeFirst: '받은 회의 코드를 입력해주세요',
    errCreateWithCode:
      '위에 회의 코드를 적으셨습니다. 그 회의에 들어가려면 «참가»를 눌러 주세요. 새 회의를 만들려면 위의 코드를 지워 주세요.',
    errMeetingCode: '회의 코드는 영문 대문자 + 숫자 4~10자입니다',
    errJoinCode: '참가 코드는 영문 대문자 + 숫자 4~10자입니다',
    errSavedName: '회의 이름을 입력해주세요',
    errSavedCode: '코드는 영문 대문자 + 숫자 4~10자입니다',
    errDupCode: '이미 저장된 코드입니다',
    langToggle: 'English',
  },
  en: {
    presence: '👥 Presence',
    presenceTip: 'View presence (admin only)',
    bugs: '🐞 Bugs',
    bugsTip: 'View bug reports (admin only)',
    companyForm: '🏢 Company form',
    companyFormTip: 'Set the company logo, name and document no. used in the minutes Excel (admin only)',
    adminLogout: '🔒 Sign out admin',
    adminLogoutTip: 'Leave admin mode (also forgets the admin password saved on this PC)',
    subtitle: 'In-house voice meeting + screen share',
    nameLabel: 'Name',
    namePlaceholder: 'Name shown in the meeting',
    createSection: 'Create a meeting',
    codePlaceholderCreate: 'Fixed code (blank = random)',
    create: 'Create',
    or: 'or',
    joinSection: 'Join with a code',
    codePlaceholderJoin: 'Meeting code',
    join: 'Join',
    manual: '📖 User Manual',
    manualTip: 'View the user manual',
    feedback: '💡 Send Feedback',
    feedbackTip: 'Suggest a feature or send feedback',
    recentTitle: 'Recent',
    recentEmpty1: 'Meetings you joined',
    recentEmpty2: 'will appear here',
    rejoinTip: 'Click to rejoin',
    noName: 'No name',
    promoteTip: 'Add to saved meetings',
    saveAria: 'Save',
    deleteTip: 'Delete',
    deleteAria: 'Delete',
    savedTitle: 'Saved',
    addTip: 'Add meeting',
    add: '+ Add',
    savedNamePlaceholder: 'Meeting name (e.g. Weekly Sync)',
    savedCodePlaceholder: 'Fixed code (e.g. WEEKLY)',
    save: 'Save',
    cancel: 'Cancel',
    savedEmpty1: 'Save frequently used meetings',
    savedEmpty2: 'to join them in one click',
    joinTip: 'Click to join',
    unit: '',
    empty: 'Empty',
    errNameFirst: 'Please enter your name first',
    errCodeFirst: 'Please enter the meeting code you received',
    errCreateWithCode:
      'You entered a meeting code above. To go to that meeting, press "Join". To start a new one, clear the code above.',
    errMeetingCode: 'Meeting code must be 4–10 uppercase letters/numbers',
    errJoinCode: 'Join code must be 4–10 uppercase letters/numbers',
    errSavedName: 'Please enter a meeting name',
    errSavedCode: 'Code must be 4–10 uppercase letters/numbers',
    errDupCode: 'That code is already saved',
    langToggle: '한국어',
  },
};

const SIGNALING_HTTP_BASE =
  (import.meta as any).env?.VITE_SIGNALING_URL?.replace(
    /^wss:/i,
    'https:'
  )?.replace(/\/?$/, '') ?? 'https://meet-sig.jcseo.workers.dev';

const STATUS_POLL_MS = 8000;

const ROOM_CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const MAX_CODE_LENGTH = 10;
const DEFAULT_CODE_LENGTH = 6;
const SAVED_KEY = 'savedMeetings:v1';
const RECENT_KEY = 'recentMeetings:v1';
const LAST_NAME_KEY = 'lastDisplayName';
const MAX_RECENT = 10;

type SavedMeeting = {
  id: string;
  name: string;
  code: string;
};

type RecentMeeting = {
  id: string;
  name: string;
  code: string;
  joinedAt: number;
};

function generateRoomCode(): string {
  let code = '';
  for (let i = 0; i < DEFAULT_CODE_LENGTH; i++) {
    code += ROOM_CODE_CHARS[Math.floor(Math.random() * ROOM_CODE_CHARS.length)];
  }
  return code;
}

function isValidCode(code: string): boolean {
  return /^[A-Z0-9]{4,10}$/.test(code);
}

function loadSaved(): SavedMeeting[] {
  try {
    const raw = localStorage.getItem(SAVED_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function persistSaved(list: SavedMeeting[]) {
  try {
    localStorage.setItem(SAVED_KEY, JSON.stringify(list));
  } catch {
    // ignore quota errors
  }
}

function loadRecent(): RecentMeeting[] {
  try {
    const raw = localStorage.getItem(RECENT_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function persistRecent(list: RecentMeeting[]) {
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(list));
  } catch {
    // ignore quota errors
  }
}

function withRecent(
  current: RecentMeeting[],
  item: { name: string; code: string }
): RecentMeeting[] {
  const idx = current.findIndex((r) => r.code === item.code);
  const now = Date.now();
  let next: RecentMeeting[];
  if (idx >= 0) {
    next = current.slice();
    next[idx] = {
      ...next[idx],
      name: item.name || next[idx].name,
      joinedAt: now,
    };
  } else {
    next = [
      { id: crypto.randomUUID(), name: item.name, code: item.code, joinedAt: now },
      ...current,
    ];
  }
  next.sort((a, b) => b.joinedAt - a.joinedAt);
  return next.slice(0, MAX_RECENT);
}

type Props = {
  onJoin: (
    roomCode: string,
    displayName: string,
    meetingTitle?: string,
    created?: boolean
  ) => void;
};

/** A message belongs right beside the box it is about. */
type LobbyError = { at: 'name' | 'join' | 'create' | 'saved'; text: string };

export default function Lobby({ onJoin }: Props) {
  const [displayName, setDisplayName] = useState('');
  const [customCode, setCustomCode] = useState('');
  const [joinCode, setJoinCode] = useState('');
  const [savedMeetings, setSavedMeetings] = useState<SavedMeeting[]>([]);
  const [recentMeetings, setRecentMeetings] = useState<RecentMeeting[]>([]);
  const [roomCounts, setRoomCounts] = useState<Record<string, number>>({});
  const [showAddForm, setShowAddForm] = useState(false);
  const [newMeetingName, setNewMeetingName] = useState('');
  const [newMeetingCode, setNewMeetingCode] = useState('');
  const [error, setError] = useState<LobbyError | null>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const joinRef = useRef<HTMLInputElement>(null);
  const [showManual, setShowManual] = useState(false);
  // Admin bug viewer
  const [adminPassword, setAdminPassword] = useState<string | null>(
    () => getStoredPassword()
  );
  const [showAdminLogin, setShowAdminLogin] = useState(false);
  const [showBugViewer, setShowBugViewer] = useState(false);
  const [showPresence, setShowPresence] = useState(false);
  const [showCompanyForm, setShowCompanyForm] = useState(false);
  const [showFeedback, setShowFeedback] = useState(false);
  const [renamingMeeting, setRenamingMeeting] = useState<RecentMeeting | null>(null);
  const [bugUnread, setBugUnread] = useState(0);
  const cancelledRef = useRef(false);
  const t = useT(STR);
  const { lang, setLang } = useLang();

  useEffect(() => {
    setSavedMeetings(loadSaved());
    setRecentMeetings(loadRecent());
    const lastName = localStorage.getItem(LAST_NAME_KEY);
    if (lastName) setDisplayName(lastName);
  }, []);

  // Hidden activation shortcut: Ctrl+Shift+A (same as the other Pik apps) or
  // the original Ctrl+Shift+B opens admin login (or viewer if already auth'd).
  // A Latin letter is matched as typed, so other keyboard layouts keep their own
  // keys; anything else (the Korean IME, or a keydown with no `key` at all)
  // falls back to the physical A/B key. Alt is excluded because AltGr reports
  // as Ctrl+Alt and is used to type letters on some layouts.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.ctrlKey || !e.shiftKey || e.altKey || e.metaKey) return;
      // Leave a Korean syllable that is still being composed alone.
      if (e.isComposing) return;
      const k = typeof e.key === 'string' ? e.key.toLowerCase() : '';
      const hit = /^[a-z]$/.test(k)
        ? k === 'a' || k === 'b'
        : e.code === 'KeyA' || e.code === 'KeyB';
      if (!hit) return;
      // Don't stack an admin window over any open dialog (the lobby's own and
      // App-level ones such as "what's new" all mark themselves aria-modal).
      if (document.querySelector('[role="dialog"][aria-modal="true"]')) return;
      e.preventDefault();
      if (adminPassword) {
        setShowBugViewer(true);
      } else {
        setShowAdminLogin(true);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [adminPassword]);

  // Periodically refresh unread count for admin users.
  useEffect(() => {
    if (!adminPassword) return;
    let stopped = false;
    const refresh = async () => {
      const data = await fetchBugs(adminPassword, 1, 0);
      if (stopped) return;
      if (data === null) {
        // Password no longer valid → reset auth
        clearStoredPassword();
        setAdminPassword(null);
        setBugUnread(0);
        return;
      }
      setBugUnread(data.unread);
    };
    void refresh();
    const t = window.setInterval(() => void refresh(), 60_000);
    return () => {
      stopped = true;
      window.clearInterval(t);
    };
  }, [adminPassword]);

  // Leaving admin mode forgets the saved password too, so the PC is not left
  // signed in for the next person.
  const handleAdminLogout = () => {
    clearStoredPassword();
    setAdminPassword(null);
    setBugUnread(0);
    setShowBugViewer(false);
    setShowPresence(false);
    setShowCompanyForm(false);
  };

  const recordRecent = (name: string, code: string) => {
    const next = withRecent(recentMeetings, { name, code });
    setRecentMeetings(next);
    persistRecent(next);
  };

  // Hide recent entries that are already in the saved list (avoid duplicate display).
  const savedCodes = new Set(savedMeetings.map((m) => m.code));
  const visibleRecent = recentMeetings.filter((r) => !savedCodes.has(r.code));

  // Poll participant counts for saved meetings.
  useEffect(() => {
    cancelledRef.current = false;
    if (savedMeetings.length === 0) {
      setRoomCounts({});
      return;
    }

    const fetchCounts = async () => {
      const next: Record<string, number> = {};
      await Promise.all(
        savedMeetings.map(async (m) => {
          try {
            const res = await fetch(
              `${SIGNALING_HTTP_BASE}/room/${m.code}/debug`,
              { cache: 'no-store' }
            );
            if (res.ok) {
              const data = await res.json();
              next[m.code] = typeof data.wsCount === 'number' ? data.wsCount : 0;
            } else {
              next[m.code] = 0;
            }
          } catch {
            next[m.code] = 0;
          }
        })
      );
      if (!cancelledRef.current) setRoomCounts(next);
    };

    fetchCounts();
    const interval = setInterval(fetchCounts, STATUS_POLL_MS);
    return () => {
      cancelledRef.current = true;
      clearInterval(interval);
    };
  }, [savedMeetings]);

  const trimmedName = displayName.trim();
  const trimmedCustomCode = customCode.trim().toUpperCase();
  const trimmedJoinCode = joinCode.trim().toUpperCase();

  const persistName = (name: string) => {
    try {
      localStorage.setItem(LAST_NAME_KEY, name);
    } catch {
      // ignore
    }
  };

  const requireName = (): boolean => {
    if (!trimmedName) {
      setError({ at: 'name', text: t.errNameFirst });
      nameRef.current?.focus();
      return false;
    }
    setError(null);
    return true;
  };

  const handleCreate = () => {
    if (!requireName()) return;
    // A received code in the box above and "Create" pressed: they would wait in different rooms.
    if (trimmedJoinCode && !trimmedCustomCode) {
      setError({ at: 'create', text: t.errCreateWithCode });
      return;
    }
    if (trimmedCustomCode && !isValidCode(trimmedCustomCode)) {
      setError({ at: 'create', text: t.errMeetingCode });
      return;
    }
    const code = trimmedCustomCode || generateRoomCode();
    persistName(trimmedName);
    recordRecent('', code);
    onJoin(code, trimmedName, undefined, true);
  };

  const handleJoin = () => {
    if (!requireName()) return;
    if (!isValidCode(trimmedJoinCode)) {
      setError({ at: 'join', text: trimmedJoinCode ? t.errJoinCode : t.errCodeFirst });
      joinRef.current?.focus();
      return;
    }
    persistName(trimmedName);
    recordRecent('', trimmedJoinCode);
    onJoin(trimmedJoinCode, trimmedName);
  };

  // Enter in the name box: go on with the code that is already there, otherwise to the box for it.
  const handleNameEnter = () => {
    if (trimmedJoinCode) handleJoin();
    else if (trimmedCustomCode) handleCreate();
    else if (requireName()) joinRef.current?.focus();
  };

  const handleQuickJoin = (m: SavedMeeting) => {
    if (!requireName()) return;
    persistName(trimmedName);
    onJoin(m.code, trimmedName, m.name);
  };

  const handleJoinRecent = (r: RecentMeeting) => {
    if (!requireName()) return;
    persistName(trimmedName);
    recordRecent(r.name, r.code);
    onJoin(r.code, trimmedName, r.name || undefined);
  };

  const handleDeleteRecent = (id: string) => {
    const next = recentMeetings.filter((r) => r.id !== id);
    setRecentMeetings(next);
    persistRecent(next);
  };

  const handlePromoteToSaved = (r: RecentMeeting) => {
    // If already in saved (by code), just remove from recent.
    if (savedMeetings.some((s) => s.code === r.code)) {
      handleDeleteRecent(r.id);
      return;
    }
    // Open rename dialog so the user can give it a meaningful name.
    setRenamingMeeting(r);
  };

  const handleConfirmPromote = (name: string) => {
    if (!renamingMeeting) return;
    const newSaved = [
      ...savedMeetings,
      { id: crypto.randomUUID(), name, code: renamingMeeting.code },
    ];
    persistSaved(newSaved);
    setSavedMeetings(newSaved);
    handleDeleteRecent(renamingMeeting.id);
    setRenamingMeeting(null);
  };

  const handleAddSaved = () => {
    const name = newMeetingName.trim();
    const code = newMeetingCode.trim().toUpperCase();
    if (!name) {
      setError({ at: 'saved', text: t.errSavedName });
      return;
    }
    if (!isValidCode(code)) {
      setError({ at: 'saved', text: t.errSavedCode });
      return;
    }
    if (savedMeetings.some((m) => m.code === code)) {
      setError({ at: 'saved', text: t.errDupCode });
      return;
    }
    const newList = [...savedMeetings, { id: crypto.randomUUID(), name, code }];
    persistSaved(newList);
    setSavedMeetings(newList);
    setNewMeetingName('');
    setNewMeetingCode('');
    setShowAddForm(false);
    setError(null);
  };

  const handleDelete = (id: string) => {
    const newList = savedMeetings.filter((m) => m.id !== id);
    persistSaved(newList);
    setSavedMeetings(newList);
  };

  const cancelAddForm = () => {
    setShowAddForm(false);
    setNewMeetingName('');
    setNewMeetingCode('');
    setError(null);
  };

  const errorAt = (at: LobbyError['at']) =>
    error?.at === at ? (
      <div className="lobby-error" role="alert">
        {error.text}
      </div>
    ) : null;

  return (
    <div className="lobby">
      <div className={`lobby-admin-bar ${adminPassword ? 'is-admin' : ''}`}>
        <button
          type="button"
          className="lobby-lang-btn"
          onClick={() => setLang(lang === 'ko' ? 'en' : 'ko')}
          title={lang === 'ko' ? 'Switch to English' : '한국어로 전환'}
        >
          🌐 {t.langToggle}
        </button>
        {adminPassword && (
          <>
            <button
              type="button"
              className="lobby-bug-btn"
              onClick={() => setShowPresence(true)}
              title={t.presenceTip}
            >
              {t.presence}
            </button>
            <button
              type="button"
              className="lobby-bug-btn"
              onClick={() => setShowCompanyForm(true)}
              title={t.companyFormTip}
            >
              {t.companyForm}
            </button>
            <button
              type="button"
              className="lobby-bug-btn"
              onClick={() => setShowBugViewer(true)}
              title={t.bugsTip}
            >
              {t.bugs}
              {bugUnread > 0 && (
                <span className="lobby-bug-badge">
                  {bugUnread > 99 ? '99+' : bugUnread}
                </span>
              )}
            </button>
            <button
              type="button"
              className="lobby-bug-btn"
              onClick={handleAdminLogout}
              title={t.adminLogoutTip}
            >
              {t.adminLogout}
            </button>
          </>
        )}
      </div>
      <div className="lobby-card">
        <div className="lobby-brand">
          <Logo size="md" showWordmark={false} />
          <div>
            <h1 className="lobby-product-name">PikMeeting</h1>
            <p className="subtitle">{t.subtitle}</p>
          </div>
        </div>

        <div className="field">
          <label htmlFor="name">{t.nameLabel}</label>
          <input
            id="name"
            ref={nameRef}
            type="text"
            value={displayName}
            onChange={(e) => {
              setDisplayName(e.target.value);
              setError(null);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) handleNameEnter();
            }}
            placeholder={t.namePlaceholder}
            autoFocus
            maxLength={20}
          />
          {errorAt('name')}
        </div>

        {/* Joining comes first, and the button that fits what has been typed is the blue one. */}
        <form
          className="lobby-section"
          onSubmit={(e) => {
            e.preventDefault();
            handleJoin();
          }}
        >
          <label className="lobby-section-title" htmlFor="join-code">
            {t.joinSection}
          </label>
          <input
            id="join-code"
            ref={joinRef}
            type="text"
            value={joinCode}
            onChange={(e) => {
              setJoinCode(e.target.value.toUpperCase().slice(0, MAX_CODE_LENGTH));
              setError(null);
            }}
            placeholder={t.codePlaceholderJoin}
            maxLength={MAX_CODE_LENGTH}
            className="code-input"
          />
          {errorAt('join')}
          <button type="submit" className={`btn ${trimmedJoinCode ? 'btn-primary' : ''}`}>
            {t.join}
          </button>
        </form>

        <div className="divider">
          <span>{t.or}</span>
        </div>

        <form
          className="lobby-section"
          onSubmit={(e) => {
            e.preventDefault();
            handleCreate();
          }}
        >
          <label className="lobby-section-title" htmlFor="create-code">
            {t.createSection}
          </label>
          <input
            id="create-code"
            type="text"
            value={customCode}
            onChange={(e) => {
              setCustomCode(e.target.value.toUpperCase().slice(0, MAX_CODE_LENGTH));
              setError(null);
            }}
            placeholder={t.codePlaceholderCreate}
            maxLength={MAX_CODE_LENGTH}
            className="code-input"
          />
          {errorAt('create')}
          <button type="submit" className={`btn ${trimmedJoinCode ? '' : 'btn-primary'}`}>
            {t.create}
          </button>
        </form>

        <div className="lobby-links">
          <button
            type="button"
            className="lobby-manual-btn"
            onClick={() => setShowManual(true)}
            title={t.manualTip}
          >
            {t.manual}
          </button>
          <button
            type="button"
            className="lobby-feedback-btn"
            onClick={() => setShowFeedback(true)}
            title={t.feedbackTip}
          >
            {t.feedback}
          </button>
        </div>
      </div>

      <div className="lobby-right">
      <aside className="lobby-recent-panel">
        <div className="saved-panel-header">
          <h3>{t.recentTitle}</h3>
        </div>
        <div className="saved-panel-body">
          {visibleRecent.length === 0 ? (
            <div className="saved-empty">
              <div className="saved-empty-icon">🕒</div>
              <div className="saved-empty-text">
                {t.recentEmpty1}
                <br />{t.recentEmpty2}
              </div>
            </div>
          ) : (
            <ul className="saved-list">
              {visibleRecent.map((r) => (
                <li key={r.id} className="saved-item">
                  <button
                    className="saved-join"
                    onClick={() => handleJoinRecent(r)}
                    title={t.rejoinTip}
                  >
                    <div className="saved-info">
                      <div className="saved-name">
                        {r.name || <span className="recent-no-name">{t.noName}</span>}
                      </div>
                      <div className="saved-code">{r.code}</div>
                    </div>
                  </button>
                  <button
                    className="recent-promote"
                    onClick={() => handlePromoteToSaved(r)}
                    title={t.promoteTip}
                    aria-label={t.saveAria}
                  >
                    📌
                  </button>
                  <button
                    className="saved-delete"
                    onClick={() => handleDeleteRecent(r.id)}
                    title={t.deleteTip}
                    aria-label={t.deleteAria}
                  >
                    ✕
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </aside>
      <aside className="lobby-saved-panel">
        <div className="saved-panel-header">
          <h3>{t.savedTitle}</h3>
          {!showAddForm && (
            <button
              className="saved-add-btn"
              onClick={() => {
                setShowAddForm(true);
                setError(null);
              }}
              title={t.addTip}
            >
              {t.add}
            </button>
          )}
        </div>

        <div className="saved-panel-body">
          {showAddForm && (
            <div className="saved-add-form">
              <input
                type="text"
                value={newMeetingName}
                onChange={(e) => setNewMeetingName(e.target.value)}
                placeholder={t.savedNamePlaceholder}
                maxLength={30}
                autoFocus
              />
              <input
                type="text"
                value={newMeetingCode}
                onChange={(e) =>
                  setNewMeetingCode(
                    e.target.value.toUpperCase().slice(0, MAX_CODE_LENGTH)
                  )
                }
                placeholder={t.savedCodePlaceholder}
                maxLength={MAX_CODE_LENGTH}
                className="code-input"
              />
              {errorAt('saved')}
              <div className="saved-add-actions">
                <button className="btn btn-primary" onClick={handleAddSaved}>
                  {t.save}
                </button>
                <button className="btn" onClick={cancelAddForm}>
                  {t.cancel}
                </button>
              </div>
            </div>
          )}

          {savedMeetings.length === 0 && !showAddForm && (
            <div className="saved-empty">
              <div className="saved-empty-icon">📌</div>
              <div className="saved-empty-text">
                {t.savedEmpty1}
                <br />{t.savedEmpty2}
              </div>
            </div>
          )}

          {savedMeetings.length > 0 && (
            <ul className="saved-list">
              {savedMeetings.map((m) => {
                const count = roomCounts[m.code] ?? 0;
                const active = count > 0;
                return (
                  <li
                    key={m.id}
                    className={`saved-item ${active ? 'saved-item-active' : ''}`}
                  >
                    <button
                      className="saved-join"
                      onClick={() => handleQuickJoin(m)}
                      title={t.joinTip}
                    >
                      <span
                        className={`status-dot ${active ? 'active' : ''}`}
                        aria-hidden="true"
                      />
                      <div className="saved-info">
                        <div className="saved-name">{m.name}</div>
                        <div className="saved-code">{m.code}</div>
                      </div>
                      <div className="saved-count">
                        {active ? (
                          <>
                            <span className="count-num">{count}</span>
                            <span className="count-unit">{t.unit}</span>
                          </>
                        ) : (
                          <span className="count-empty">{t.empty}</span>
                        )}
                      </div>
                    </button>
                    <button
                      className="saved-delete"
                      onClick={() => handleDelete(m.id)}
                      title={t.deleteTip}
                      aria-label={t.deleteAria}
                    >
                      ✕
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </aside>
      <AudioDevices />
      </div>
      {showManual && <Manual onClose={() => setShowManual(false)} />}
      {showFeedback && (
        <FeedbackModal
          defaultName={displayName}
          onClose={() => setShowFeedback(false)}
        />
      )}
      {renamingMeeting && (
        <PromoteRenameDialog
          defaultName={renamingMeeting.name || renamingMeeting.code}
          code={renamingMeeting.code}
          onCancel={() => setRenamingMeeting(null)}
          onSave={handleConfirmPromote}
        />
      )}
      {showAdminLogin && (
        <AdminLogin
          onSuccess={(pwd) => {
            setAdminPassword(pwd);
            setShowAdminLogin(false);
            setShowBugViewer(true);
          }}
          onCancel={() => setShowAdminLogin(false)}
        />
      )}
      {showPresence && adminPassword && (
        <PresenceModal
          password={adminPassword}
          onClose={() => setShowPresence(false)}
        />
      )}
      {showCompanyForm && adminPassword && (
        <CompanyFormSettings
          password={adminPassword}
          onClose={() => setShowCompanyForm(false)}
          onAuthFailed={() => clearStoredPassword()}
        />
      )}
      {showBugViewer && adminPassword && (
        <BugViewerModal
          password={adminPassword}
          onClose={() => setShowBugViewer(false)}
        />
      )}
    </div>
  );
}
