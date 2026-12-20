import {
  createContext,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from 'react';

export type Lang = 'ko' | 'en';

const LANG_KEY = 'appLanguage';

/** Any of these means that the app has been used on this PC before. */
const USED_BEFORE_KEYS = [
  'lastSeenVersion',
  'lastDisplayName',
  'recentMeetings:v1',
  'savedMeetings:v1',
  'selectedMicId',
  'selectedSpeakerId',
];

/**
 * The language for a PC where nobody has chosen one. A new PC follows Windows: Korean there = Korean here, anything
 * else = English. Where the app has been in use already it stays Korean, as it has been so far.
 */
export function firstLang(usedBefore: boolean, windows: string): Lang {
  return usedBefore || /^ko(-|$)/i.test(windows) ? 'ko' : 'en';
}

/** Read the persisted language without React (for non-component code, e.g. lib/). */
export function getLang(): Lang {
  if (typeof localStorage === 'undefined') return 'ko';
  const v = localStorage.getItem(LANG_KEY);
  if (v === 'en' || v === 'ko') return v;
  const lang = firstLang(USED_BEFORE_KEYS.some((k) => localStorage.getItem(k) !== null), navigator.language);
  try {
    // Settle it now: from the next start on this PC counts as "used before".
    localStorage.setItem(LANG_KEY, lang);
  } catch {
    // ignore quota
  }
  return lang;
}

type Ctx = {
  lang: Lang;
  setLang: (l: Lang) => void;
};

const LanguageContext = createContext<Ctx>({
  lang: 'ko',
  setLang: () => undefined,
});

export function LanguageProvider({ children }: { children: ReactNode }) {
  const [lang, setLangState] = useState<Lang>(() => getLang());

  const setLang = (l: Lang) => {
    try {
      localStorage.setItem(LANG_KEY, l);
    } catch {
      // ignore quota
    }
    setLangState(l);
  };

  // Keep <html lang> in sync for accessibility.
  useEffect(() => {
    try {
      document.documentElement.lang = lang;
    } catch {
      // ignore
    }
  }, [lang]);

  return (
    <LanguageContext.Provider value={{ lang, setLang }}>
      {children}
    </LanguageContext.Provider>
  );
}

/** Access the current language and setter inside React components. */
export function useLang(): Ctx {
  return useContext(LanguageContext);
}

/**
 * Convenience: pick the current-language strings from a per-component table.
 *
 *   const STR = { ko: { hi: '안녕' }, en: { hi: 'Hi' } };
 *   const t = useT(STR);   // t.hi
 */
export function useT<T extends Record<Lang, unknown>>(table: T): T['ko'] {
  const { lang } = useLang();
  return (table[lang] ?? table.ko) as T['ko'];
}

/** Non-React equivalent of useT for lib/ code. */
export function pickT<T extends Record<Lang, unknown>>(table: T): T['ko'] {
  const lang = getLang();
  return (table[lang] ?? table.ko) as T['ko'];
}
