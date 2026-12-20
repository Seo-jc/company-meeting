import { useT } from '../i18n';
import type { PersonState } from '../lib/lineHealth';

const STR = {
  ko: {
    good: '인터넷 좋음',
    fair: '인터넷 보통 — 가끔 조금 늦을 수 있습니다',
    unstable: '인터넷 불안정 — 목소리나 화면이 가끔 끊길 수 있습니다',
    slow: '인터넷 느림 — 목소리를 먼저 보내느라 화면이 흐려지거나 멈출 수 있습니다',
    between: '두 사람 사이의 연결이 느립니다. 누구 쪽 인터넷 때문인지는 알 수 없습니다',
    pc: 'PC가 바쁩니다 — 인터넷이 아니라 컴퓨터가 느려진 상태입니다',
    pcSelf: '내 PC가 바쁩니다 — 인터넷이 아니라 컴퓨터가 느려진 상태입니다. 안 쓰는 프로그램을 닫아 보세요',
    wordUnstable: '불안정',
    wordSlow: '느림',
    wordBetween: '연결 느림',
    wordPc: 'PC 바쁨',
    cut: '연결이 끊겼습니다. 다시 연결하는 중입니다',
    unknown: '지금은 연결 상태를 알 수 없습니다',
    wordCut: '끊김',
  },
  en: {
    good: 'Internet: good',
    fair: 'Internet: fair — small delays are possible',
    unstable: 'Internet: unstable — voice or screen may break up now and then',
    slow: 'Internet: slow — voices go first, so the screen may turn blurry or pause',
    between: 'The connection between the two of you is slow. It is not possible to tell whose internet it is',
    pc: 'This PC is busy — the computer is slow, not the internet',
    pcSelf: 'Your PC is busy — the computer is slow, not the internet. Try closing programs you are not using',
    wordUnstable: 'Unstable',
    wordSlow: 'Slow',
    wordBetween: 'Slow link',
    wordPc: 'PC busy',
    cut: 'Disconnected. Reconnecting',
    unknown: 'The connection cannot be checked right now',
    wordCut: 'Disconnected',
  },
};

/** Antenna bars beside a participant's name: whose internet (or PC) is slow. */
export default function SignalBars({ state, self }: { state: PersonState | undefined; self?: boolean }) {
  const t = useT(STR);
  if (!state) return null;
  const { level, cause } = state;
  const tip =
    cause === 'cut' || cause === 'unknown'
      ? t[cause]
      : cause === 'pc'
        ? (self ? t.pcSelf : t.pc)
        : cause === 'between' ? t.between : [t.good, t.fair, t.unstable, t.slow][level];
  const word =
    cause === 'pc'
      ? t.wordPc
      : cause === 'cut'
        ? t.wordCut
        : cause === 'between'
          ? // Nothing shows that it is me: say it once, beside the other person.
            self ? null : t.wordBetween
          : level === 3 ? t.wordSlow : level === 2 ? t.wordUnstable : null;
  return (
    <span className={`signal signal-${cause === 'pc' || cause === 'unknown' ? cause : level}`} title={tip}>
      <span className="signal-bars" role="img" aria-label={tip}>
        <i />
        <i />
        <i />
        <i />
      </span>
      {word && (
        <span className="signal-word" aria-hidden="true">
          {word}
        </span>
      )}
    </span>
  );
}
