import { Fragment, ReactNode, RefObject, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ServerUnreachable, SignalingClient, type AnnotationBody } from '../lib/signaling';
import { ChatMessage, MeshConnection, RemotePeer, type HeldBack, type MeetingLink } from '../lib/webrtc';
import { ShareFocus, type Room } from '../lib/shareFocus';
import type { PersonState } from '../lib/lineHealth';
import { AnnotationHub } from '../lib/annotations';
import { describeError, sendBugReport } from '../lib/bugReporter';
import {
  getMicrophone,
  getScreenShareBrowser,
  getScreenShareElectron,
  getSilentMicrophone,
} from '../lib/media';
import { getStoredMicId, getStoredSpeakerId } from './AudioDevices';
import SourcePicker from './SourcePicker';
import ChatPanel from './ChatPanel';
import ChatTab from './ChatTab';
import MinutesPanel from './MinutesPanel';
import MinutesToast from './MinutesToast';
import MinutesLeaveDialog from './MinutesLeaveDialog';
import Logo from './Logo';
import AudioSettingsPopover from './AudioSettingsPopover';
import AnnotationCanvas from './AnnotationCanvas';
import SignalBars from './SignalBars';
import { useSpeakingDetection } from '../lib/speakingDetection';
import { getIceServers } from '../lib/turnCredentials';
import { useLang, useT } from '../i18n';
import { MinutesSession } from '../lib/minutes/session';
import { useMinutesState } from '../lib/minutes/useMinutes';
import { refreshCompany } from '../lib/minutes/company';
import type { MinutesLeftInfo } from '../lib/minutes/types';
import {
  AnnotationCompositor,
  AudioMixer,
  MeetingRecorder,
  buildRecordingFileName,
  createBrowserWriter,
  createElectronWriter,
  getEffectiveRecordingDir,
  isRecordingSupported,
  pickMimeType,
  setStoredRecordingDir,
  type RecordingResult,
  type RecordingWriter,
} from '../lib/recorder';

const STR = {
  ko: {
    errNoMic:
      '마이크를 찾을 수 없습니다. PC에 마이크가 연결되어 있는지, Windows 설정에서 앱의 마이크 접근이 허용되어 있는지 확인해 주세요.',
    errStaleMic: '이전에 선택한 마이크 장치를 찾을 수 없습니다. 마이크 설정을 다시 선택해 주세요.',
    errMicDenied:
      '마이크 접근이 거부되었습니다. Windows 설정에서 "데스크톱 앱이 마이크에 액세스하도록 허용"을 켠 후 다시 시도해 주세요.',
    errMicInUse:
      '마이크가 다른 프로그램에서 사용 중입니다. 다른 화상회의/녹음 프로그램을 종료한 후 다시 시도해 주세요.',
    errUnknownConnect: '연결에 실패했습니다',
    errServer: '회의 서버에 연결하지 못했습니다. 인터넷이 되는지 확인한 뒤 "다시 시도"를 눌러 주세요.',
    linkMe: '인터넷이 끊겼습니다. 다시 연결하는 중입니다… (와이파이나 랜선을 확인해 주세요)',
    linkServer: '회의 서버와 연결이 끊겼습니다. 다시 연결하는 중입니다…',
    linkCut: (who: string) => `${who}과의 연결이 끊겼습니다. 다시 연결하는 중입니다…`,
    linkDropped: (who: string) =>
      `${who}의 연결이 끊겨 회의에서 빠졌습니다. 인터넷이 돌아오면 저절로 다시 들어옵니다.`,
    linkConnecting: (who: string) => `${who}과 연결하는 중입니다…`,
    aloneCreated: (code: string) => `아직 아무도 없습니다. 다른 분에게 회의 코드(${code})를 알려 주세요.`,
    aloneJoined: (code: string) =>
      `아직 아무도 없습니다. 다른 분이 먼저 들어와 있다면 회의 코드(${code})가 맞는지 확인해 주세요.`,
    shareFailPrefix: '화면 공유 실패: ',
    noRecipients: '받을 사람이 없습니다. 다른 참가자가 입장한 후 다시 시도해 주세요.',
    unknownError: '알 수 없는 오류',
    errTitlePermission: '마이크 권한이 필요합니다',
    errTitleNoDevice: '마이크를 찾을 수 없습니다',
    errTitleInUse: '마이크가 사용 중입니다',
    errTitleNetwork: '서버 연결 실패',
    errTitleUnknown: '연결 실패',
    errHint: '설정에서 권한을 변경한 후 "다시 시도"를 눌러주세요.',
    errHintListen: '지금 듣기/채팅만 사용하실 수도 있습니다.',
    openMicSettings: 'Windows 마이크 설정 열기',
    retry: '다시 시도',
    joinListenOnly: '🎧 마이크 없이 입장 (듣기/채팅만)',
    backToLobby: '로비로 돌아가기',
    connecting: '회의에 연결 중...',
    allowMicHint: '마이크 권한을 허용해 주세요',
    roomCodeLabel: '회의 코드',
    clickToCopy: '클릭해서 복사',
    copied: '복사됨',
    copy: '복사',
    participantCount: (n: number) => `참가자 ${n}명`,
    listenOnlyBanner:
      '🎧 듣기 전용 모드 · 마이크 없이 입장하여 음성 발신은 불가하지만 다른 사람의 음성과 채팅은 정상적으로 이용 가능합니다.',
    dblClickExpand: '더블클릭으로 확대',
    dblClickShrink: '더블클릭으로 작게',
    enlarge: '크게 보기',
    shrink: '작게 보기',
    zoomOutTip: '축소 (마우스 휠 아래로도 가능)',
    zoomOutAria: '축소',
    zoomResetTip: '원래 크기로 (100%)',
    zoomInTip: '확대 (마우스 휠 위로도 가능)',
    zoomInAria: '확대',
    audioDeviceSettings: '오디오 장치 설정',
    micNoSendTitle: '마이크가 없어 음성 발신이 불가합니다',
    unmute: '음소거 해제',
    mute: '음소거',
    noMic: '마이크 없음',
    shareStop: '화면 공유 중지',
    share: '화면 공유',
    shareStopLabel: '공유 중지',
    chatClose: '채팅 닫기',
    chatOpen: '채팅 열기',
    chat: '채팅',
    minutes: '회의록',
    minutesOpen: '회의록 열기',
    minutesClose: '회의록 닫기',
    leave: '나가기',
    currentTimeTip: '현재 시간 · 회의 진행 시간',
    selfSuffix: '(나)',
    listenOnlyBadge: '듣기 전용',
    mutedBadge: '음소거',
    mySharingScreen: '내 화면 (공유 중)',
    heldNames: (names: string[], more: number) =>
      names.map(withNim).join(', ') + (more > 0 ? ` 외 ${more}명` : ''),
    heldWhy: {
      myPc: (who: string) => `내 PC가 바빠서 ${who}에게`,
      myLine: (who: string) => `내 인터넷이 느려서 ${who}에게`,
      theirPc: (who: string) => `${who} 쪽 PC가 바빠서`,
      theirLine: (who: string) => `${who} 쪽 인터넷이 느려서`,
      between: (who: string) => `${who}과의 연결이 느려서`,
    },
    shareSmall: (why: string) => `${why} 화면을 흐리게 보내고 있습니다 (목소리 먼저)`,
    sharePaused: (why: string) => `${why} 화면을 잠시 멈췄습니다 (목소리 먼저)`,
    shareTaken: (name: string) => `${withNim(name)}이 화면을 공유해서 내 화면 공유가 꺼졌습니다`,
    annotate: '주석',
    annotateOpenTip: '주석 도구 열기',
    annotateCloseTip: '주석 도구 닫기',
    noScreenShared: '공유 중인 화면이 없습니다',
    multiScreenHint: '공유된 화면이 여러 개입니다. 주석을 그릴 화면을 더블클릭해 확대해 주세요.',
    record: '녹화',
    recordStop: '녹화 중지',
    recordBadge: '녹화 중',
    recordSourceAudioOnly: '음성만',
    recordSourceMyScreen: '내 화면',
    recordSourcePeerScreen: (name: string) => `${name}님 화면`,
    recordBannerOne: (name: string) => `🔴 ${name}님이 녹화 중입니다`,
    recordConfirmTitle: '회의를 녹화합니다',
    recordConfirmBody: '참가자 전원에게 녹화 중임이 표시됩니다. 시작할까요?',
    recordSaveLocation: '저장 위치',
    recordChangeFolder: '폴더 변경',
    recordLoadingFolder: '저장 폴더 확인 중...',
    recordStart: '녹화 시작',
    recordCancel: '취소',
    recordPermissionError: '이 폴더에 쓸 수 없습니다.',
    recordUseDefaultFolder: '기본 폴더로 재시도',
    recordUnsupportedError: '이 기기에서는 녹화 기능을 지원하지 않습니다.',
    recordGenericError: '녹화를 시작할 수 없습니다. 잠시 후 다시 시도해 주세요.',
    recordErrorPrefix: '녹화 중 오류가 발생하여 중지했습니다: ',
    recordDoneTitle: '녹화가 저장되었습니다',
    recordFormatLabel: (label: string) => `형식: ${label}`,
    recordOpenFolder: '폴더 열기',
    recordClose: '닫기',
  },
  en: {
    errNoMic:
      'Microphone not found. Please check that a microphone is connected to your PC and that the app has microphone access in Windows Settings.',
    errStaleMic: 'The previously selected microphone could not be found. Please choose a microphone again.',
    errMicDenied:
      'Microphone access was denied. Please enable "Allow desktop apps to access your microphone" in Windows Settings, then try again.',
    errMicInUse:
      'The microphone is in use by another program. Please close other video call or recording apps and try again.',
    errUnknownConnect: 'Connection failed',
    errServer: 'Could not reach the meeting server. Please check your internet connection, then press "Retry".',
    linkMe: 'Your internet is disconnected. Reconnecting… (please check the Wi-Fi or the network cable)',
    linkServer: 'Disconnected from the meeting server. Reconnecting…',
    linkCut: (who: string) => `Disconnected from ${who}. Reconnecting…`,
    linkDropped: (who: string) =>
      `${who} lost the connection and dropped out. They will come back by themselves when their internet returns.`,
    linkConnecting: (who: string) => `Connecting to ${who}…`,
    aloneCreated: (code: string) => `No one else is here yet. Please tell the others the meeting code: ${code}`,
    aloneJoined: (code: string) =>
      `No one else is here yet. If the others are already in the meeting, please check the code: ${code}`,
    shareFailPrefix: 'Screen share failed: ',
    noRecipients: 'No one to send to. Please try again after another participant joins.',
    unknownError: 'Unknown error',
    errTitlePermission: 'Microphone permission required',
    errTitleNoDevice: 'Microphone not found',
    errTitleInUse: 'Microphone is in use',
    errTitleNetwork: 'Server connection failed',
    errTitleUnknown: 'Connection failed',
    errHint: 'Please change the permission in Settings, then click "Retry".',
    errHintListen: 'You can also join now with listening/chat only.',
    openMicSettings: 'Open Windows microphone settings',
    retry: 'Retry',
    joinListenOnly: '🎧 Join without mic (listen/chat only)',
    backToLobby: 'Back to lobby',
    connecting: 'Connecting to meeting...',
    allowMicHint: 'Please allow microphone access',
    roomCodeLabel: 'Meeting code',
    clickToCopy: 'Click to copy',
    copied: 'Copied',
    copy: 'Copy',
    participantCount: (n: number) => `${n} participant${n === 1 ? '' : 's'}`,
    listenOnlyBanner:
      '🎧 Listen-only mode · You joined without a microphone so you cannot send audio, but you can still hear others and use chat normally.',
    dblClickExpand: 'Double-click to expand',
    dblClickShrink: 'Double-click to make it small',
    enlarge: 'Enlarge',
    shrink: 'Make small',
    zoomOutTip: 'Zoom out (mouse wheel down also works)',
    zoomOutAria: 'Zoom out',
    zoomResetTip: 'Reset to original size (100%)',
    zoomInTip: 'Zoom in (mouse wheel up also works)',
    zoomInAria: 'Zoom in',
    audioDeviceSettings: 'Audio device settings',
    micNoSendTitle: 'No microphone, so you cannot send audio',
    unmute: 'Unmute',
    mute: 'Mute',
    noMic: 'No mic',
    shareStop: 'Stop screen share',
    share: 'Share screen',
    shareStopLabel: 'Stop sharing',
    chatClose: 'Close chat',
    chatOpen: 'Open chat',
    chat: 'Chat',
    minutes: 'Minutes',
    minutesOpen: 'Open meeting minutes',
    minutesClose: 'Close meeting minutes',
    leave: 'Leave',
    currentTimeTip: 'Current time · Meeting duration',
    selfSuffix: '(You)',
    listenOnlyBadge: 'Listen only',
    mutedBadge: 'Muted',
    mySharingScreen: 'My screen (sharing)',
    heldNames: (names: string[], more: number) => names.join(', ') + (more > 0 ? ` and ${more} more` : ''),
    heldWhy: {
      myPc: (who: string) => `Your PC is busy (${who})`,
      myLine: (who: string) => `Your internet is slow (${who})`,
      theirPc: (who: string) => `Busy PC: ${who}`,
      theirLine: (who: string) => `Slow internet: ${who}`,
      between: (who: string) => `Slow connection with ${who}`,
    },
    shareSmall: (why: string) => `${why} — the screen is sent blurrier (voice first)`,
    sharePaused: (why: string) => `${why} — the screen is paused for a moment (voice first)`,
    shareTaken: (name: string) => `${name} started sharing, so your screen share was turned off`,
    annotate: 'Annotate',
    annotateOpenTip: 'Open annotation tools',
    annotateCloseTip: 'Close annotation tools',
    noScreenShared: 'No screen is being shared',
    multiScreenHint: 'Multiple screens are shared. Double-click the one you want to annotate to expand it.',
    record: 'Record',
    recordStop: 'Stop recording',
    recordBadge: 'Recording',
    recordSourceAudioOnly: 'audio only',
    recordSourceMyScreen: 'my screen',
    recordSourcePeerScreen: (name: string) => `${name}'s screen`,
    recordBannerOne: (name: string) => `🔴 ${name} is recording`,
    recordConfirmTitle: 'Record this meeting',
    recordConfirmBody: 'All participants will see that the meeting is being recorded. Start now?',
    recordSaveLocation: 'Save location',
    recordChangeFolder: 'Change folder',
    recordLoadingFolder: 'Checking save folder...',
    recordStart: 'Start recording',
    recordCancel: 'Cancel',
    recordPermissionError: "Can't write to this folder.",
    recordUseDefaultFolder: 'Retry with default folder',
    recordUnsupportedError: 'Recording is not supported on this device.',
    recordGenericError: "Couldn't start recording. Please try again.",
    recordErrorPrefix: 'Recording stopped due to an error: ',
    recordDoneTitle: 'Recording saved',
    recordFormatLabel: (label: string) => `Format: ${label}`,
    recordOpenFolder: 'Open folder',
    recordClose: 'Close',
  },
};

type Props = {
  roomCode: string;
  displayName: string;
  meetingTitle?: string;
  /** I started this meeting myself (only the wording for "nobody is here yet" depends on it). */
  created?: boolean;
  /** 나갈 때 부른다. 회의록을 엑셀로 저장했으면 그 안내를 넘겨 로비에서 보여 주게 한다(방이 사라지면 방 안의 알림도 사라지므로). */
  onLeave: (minutesSaved?: MinutesLeftInfo | null) => void;
};

type Status = 'connecting' | 'connected' | 'error';
type ErrorKind = 'permission' | 'no-device' | 'in-use' | 'network' | 'unknown';

/** Some people already write "…님" into their display name. */
function withNim(name: string): string {
  return name.endsWith('님') ? name : `${name}님`;
}

const SELF_ID = '__self__';
const SCREEN_SELF_ID = '__screen_self__';

const isElectron = typeof window !== 'undefined' && !!window.electronAPI;

function classifyError(
  e: unknown,
  t: (typeof STR)['ko']
): { kind: ErrorKind; msg: string } {
  if (e instanceof DOMException) {
    switch (e.name) {
      case 'NotFoundError':
        return {
          kind: 'no-device',
          msg: t.errNoMic,
        };
      case 'OverconstrainedError':
        return {
          kind: 'no-device',
          msg: t.errStaleMic,
        };
      case 'NotAllowedError':
      case 'SecurityError':
        return {
          kind: 'permission',
          msg: t.errMicDenied,
        };
      case 'NotReadableError':
      case 'TrackStartError':
        return {
          kind: 'in-use',
          msg: t.errMicInUse,
        };
    }
  }
  if (e instanceof ServerUnreachable) return { kind: 'network', msg: t.errServer };
  if (e instanceof Error) {
    return { kind: 'unknown', msg: e.message };
  }
  return { kind: 'unknown', msg: t.errUnknownConnect };
}

export default function MeetingRoom({
  roomCode,
  displayName,
  meetingTitle,
  created,
  onLeave,
}: Props) {
  const [peers, setPeers] = useState<RemotePeer[]>([]);
  const [muted, setMuted] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [screenStream, setScreenStream] = useState<MediaStream | null>(null);
  const [shareError, setShareError] = useState<string | null>(null);
  // Participants who currently get a smaller / paused picture of my screen because the line is slow.
  const [shareHeld, setShareHeld] = useState<HeldBack>({ small: [], paused: [] });
  // How everyone's internet and PC are doing (antenna bars beside the names).
  const [people, setPeople] = useState<Map<string, PersonState>>(new Map());
  // Who is cut off, still being connected, or whether nobody is here yet.
  const [link, setLink] = useState<MeetingLink | null>(null);
  // Who took over the screen share from me (shown for a few seconds).
  const [shareTakenBy, setShareTakenBy] = useState<string | null>(null);
  const sharedStreamRef = useRef<MediaStream | null>(null);
  const [showPicker, setShowPicker] = useState(false);
  const [status, setStatus] = useState<Status>('connecting');
  const [errorMsg, setErrorMsg] = useState('');
  const [errorKind, setErrorKind] = useState<ErrorKind>('unknown');
  const [retryNonce, setRetryNonce] = useState(0);
  const [listenOnly, setListenOnly] = useState(false);
  const [copied, setCopied] = useState(false);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  // A screen somebody shares is enlarged by itself, unless the viewer made it small (see shareFocus.ts).
  const [shareFocus] = useState(() => new ShareFocus());
  const resizedAtRef = useRef(-Infinity);

  // Right (chat) panel state
  const [chatOpen, setChatOpen] = useState(false);
  // Meeting minutes panel (never open together with chat) + leave confirmation
  const [minutesOpen, setMinutesOpen] = useState(false);
  const [showLeaveConfirm, setShowLeaveConfirm] = useState(false);
  const [leaveSaving, setLeaveSaving] = useState(false);
  const [showAudioPopover, setShowAudioPopover] = useState(false);

  // Chat
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [lastReadChatIndex, setLastReadChatIndex] = useState(0);

  const [myId, setMyId] = useState<string>('');
  const [meetingStartTs] = useState(Date.now());

  // Meeting minutes: one session per room. Its document survives mic retries / listen-only switches
  // (the signaling client is re-created then; attach()/detach() below follow it).
  const [minutes] = useState(
    () => new MinutesSession({ roomCode, myName: displayName, startedAt: meetingStartTs })
  );
  const minutesState = useMinutesState(minutes);
  useEffect(() => {
    minutes.activate();
    void refreshCompany(); // company logo / name / doc no. → cached on this PC for saving
    return () => minutes.deactivate();
  }, [minutes]);

  // Screen annotation: one shared store for the whole meeting (see src/lib/annotations.ts).
  // Stable for the component's lifetime — never recreated on re-render.
  const [hub] = useState(() => new AnnotationHub());
  const [annotateHint, setAnnotateHint] = useState(false);
  const annotateHintTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (annotateHintTimerRef.current) clearTimeout(annotateHintTimerRef.current);
  }, []);
  // Whether the annotation toolbar/pointer-input is turned on (독립 토글 —
  // 화면 확대 여부와 별개). Gates only the toolbar + drawing input in
  // AnnotationCanvas; the draw loop there always renders incoming
  // strokes/shapes regardless of this flag, so others' annotations stay
  // visible even while this is off (see AnnotationCanvas.tsx).
  const [annotateOn, setAnnotateOn] = useState(false);
  // Must not linger once there is nothing left to annotate — reset it the
  // moment the last shared screen (mine or a peer's) disappears, so a stale
  // "on" state doesn't carry into a future share with no toolbar visible to
  // turn it back off.
  useEffect(() => {
    const anyScreenShared =
      !!screenStream || peers.some((p) => p.stream.getVideoTracks().length > 0);
    if (!anyScreenShared) setAnnotateOn(false);
  }, [screenStream, peers]);
  // Tracks each peer's previous "is currently screen-sharing" state so we can detect
  // transitions at the meeting level (not inside PeerTile — that component remounts
  // whenever a tile is focused/unfocused, which would otherwise wipe annotations on
  // every double-click). See auto-delete rules next to this effect below.
  //
  // IMPORTANT: this map is mutated in place, never rebuilt from scratch. `peers`
  // can transiently drop a still-connected participant (e.g. a brief signaling
  // WebSocket reconnect — see bindSignaling()'s onReconnect in webrtc.ts — makes
  // the server re-broadcast 'sync' without that peer for a moment, and
  // onSync's filter() removes them from the array) even though their
  // RTCPeerConnection/video track never actually changed. If we rebuilt the map
  // from only the currently-present peers, that momentary absence would erase
  // our memory of "this peer was already sharing", and their reappearance a
  // moment later would be misread as a fresh share start — wiping their
  // in-flight annotations for no real reason. Only reset when we have a firm
  // BEFORE/AFTER pair that actually disagrees; an unseen peerId (prevHas
  // undefined) is not a transition.
  const peerHasVideoRef = useRef<Map<string, boolean>>(new Map());
  useEffect(() => {
    const stateMap = peerHasVideoRef.current;
    for (const p of peers) {
      const has = p.stream.getVideoTracks().length > 0;
      const prevHas = stateMap.get(p.peerId);
      if (prevHas !== undefined && prevHas !== has) {
        hub.resetOwner(p.peerId);
      }
      stateMap.set(p.peerId, has);
    }
  }, [peers, hub]);
  const sendAnnotation = (screenOwnerId: string, body: AnnotationBody) => {
    meshRef.current?.sendAnnotation(screenOwnerId, body);
  };

  const t = useT(STR);

  const meshRef = useRef<MeshConnection | null>(null);
  const signalingRef = useRef<SignalingClient | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null);

  // ----- Recording -----
  const [recording, setRecording] = useState(false);
  const [recordingPeerIds, setRecordingPeerIds] = useState<Set<string>>(new Set());
  const [recordVideoSourceId, setRecordVideoSourceId] = useState<string | null>(null);
  const [recordingStartTs, setRecordingStartTs] = useState<number | null>(null);
  const [showRecordConfirm, setShowRecordConfirm] = useState(false);
  const [recordDir, setRecordDir] = useState<string | null>(null);
  const [recordConfirmBusy, setRecordConfirmBusy] = useState(false);
  const [recordConfirmError, setRecordConfirmError] = useState<
    'permission' | 'unsupported' | 'unknown' | null
  >(null);
  const [recordDone, setRecordDone] = useState<RecordingResult | null>(null);
  const [recordError, setRecordError] = useState<string | null>(null);
  const recorderRef = useRef<MeetingRecorder | null>(null);
  const audioMixerRef = useRef<AudioMixer | null>(null);
  const compositorRef = useRef<AnnotationCompositor | null>(null);
  // Mirrors recordVideoSourceId synchronously (refs update immediately, state
  // doesn't) so the follow/succeed effect below always reads the latest
  // value without needing recordVideoSourceId itself as a dependency — that
  // would make the effect re-run from the very state it sets, which is
  // harder to reason about for no benefit.
  const recordVideoSourceIdRef = useRef<string | null>(null);
  const leavingRef = useRef(false);

  const unreadChat = chatOpen ? 0 : messages.length - lastReadChatIndex;

  const stopMyShare = useCallback(
    (ownId: string) => {
      const stream = sharedStreamRef.current;
      sharedStreamRef.current = null;
      void meshRef.current?.stopScreenShare();
      stream?.getTracks().forEach((track) => track.stop());
      setScreenStream(null);
      setSharing(false);
      hub.resetOwner(ownId);
    },
    [hub]
  );

  useEffect(() => {
    let cancelled = false;

    (async () => {
      try {
        const localStream = listenOnly
          ? getSilentMicrophone()
          : await getMicrophone(getStoredMicId());
        if (cancelled) {
          localStream.getTracks().forEach((t) => t.stop());
          return;
        }
        localStreamRef.current = localStream;

        // Fetch ICE servers (STUN + TURN if available) BEFORE connecting to signaling.
        // CRITICAL: this must happen before signaling.connect() so there is no async
        // gap between 'hello' (which makes the server send the existing-peers list)
        // and the MeshConnection being ready to handle that 'peers' message.
        // Otherwise the peers list can arrive while no handler is registered and get
        // dropped — causing some existing participants to never connect (race bug).
        const iceServers = await getIceServers();
        if (cancelled) {
          localStream.getTracks().forEach((t) => t.stop());
          return;
        }

        const signaling = new SignalingClient();
        signalingRef.current = signaling;
        const generatedId = crypto.randomUUID();
        setMyId(generatedId);
        // Minutes sync listens on the same signaling client; attach BEFORE connect so nothing is missed.
        minutes.attach(signaling, generatedId);

        const mesh = new MeshConnection(
          localStream,
          signaling,
          generatedId,
          displayName,
          {
            onPeerUpdate: (peer) =>
              setPeers((prev) => {
                if (prev.find((p) => p.peerId === peer.peerId)) {
                  return prev.map((p) =>
                    p.peerId === peer.peerId ? peer : p
                  );
                }
                return [...prev, peer];
              }),
            onPeerLeft: (peerId) => {
              setPeers((prev) => prev.filter((p) => p.peerId !== peerId));
              hub.resetOwner(peerId);
              // Peer is really gone (not a transient sync blip) — drop our
              // "was sharing" memory for them too, so the tracking map in the
              // effect above doesn't grow unboundedly over a long meeting.
              peerHasVideoRef.current.delete(peerId);
              setRecordingPeerIds((prev) => {
                if (!prev.has(peerId)) return prev;
                const next = new Set(prev);
                next.delete(peerId);
                return next;
              });
            },
            onSync: (validPeerIds) => {
              const valid = new Set(validPeerIds);
              setPeers((prev) => prev.filter((p) => valid.has(p.peerId)));
            },
            onChat: (msg) => {
              setMessages((prev) => [...prev, msg]);
            },
            onAnnotation: ({ from, screenOwnerId, body }) => {
              hub.apply(screenOwnerId, from, body);
            },
            onFileStart: ({ id, from, fromName, name, size, mime }) => {
              setMessages((prev) => [
                ...prev,
                {
                  from,
                  fromName,
                  ts: Date.now(),
                  file: {
                    id,
                    name,
                    size,
                    mime,
                    progress: 0,
                    status: 'receiving',
                  },
                },
              ]);
            },
            onFileProgress: ({ id, received, size }) => {
              const pct = Math.min(100, Math.round((received / size) * 100));
              setMessages((prev) =>
                prev.map((m) =>
                  m.file && m.file.id === id
                    ? { ...m, file: { ...m.file, progress: pct } }
                    : m
                )
              );
            },
            onFileComplete: ({ id, blobUrl }) => {
              setMessages((prev) =>
                prev.map((m) =>
                  m.file && m.file.id === id
                    ? {
                        ...m,
                        file: { ...m.file, status: 'done', progress: 100, blobUrl },
                      }
                    : m
                )
              );
            },
            onFileFailed: ({ id }) => {
              setMessages((prev) =>
                prev.map((m) =>
                  m.file && m.file.id === id
                    ? { ...m, file: { ...m.file, status: 'failed' } }
                    : m
                )
              );
            },
            onRecording: ({ from, active }) => {
              setRecordingPeerIds((prev) => {
                const next = new Set(prev);
                if (active) next.add(from);
                else next.delete(from);
                return next;
              });
            },
            onScreenHeldBack: setShareHeld,
            onPeopleState: setPeople,
            onMeetingLink: setLink,
            onScreenStop: (peerId) => shareFocus.ended(peerId),
            onShareTaken: (byName) => {
              stopMyShare(generatedId);
              setShareTakenBy(byName);
            },
          },
          iceServers
        );
        meshRef.current = mesh;

        // Connect AFTER the mesh has registered its signaling handlers, so the
        // server's 'peers' (existing participants) response is never missed.
        await signaling.connect(roomCode, generatedId, displayName);
        if (cancelled) {
          mesh.close();
          signaling.close();
          localStream.getTracks().forEach((t) => t.stop());
          return;
        }

        setStatus('connected');
      } catch (e) {
        console.error('[meeting] connection failed', e);
        const { kind, msg } = classifyError(e, t);
        if (kind === 'no-device' && e instanceof DOMException && e.name === 'OverconstrainedError') {
          // Stale saved deviceId - clear it so retry uses default
          localStorage.removeItem('selectedMicId');
        }
        if (kind === 'network') {
          // Otherwise it keeps trying in the background and joins the meeting — microphone on — behind the error screen.
          meshRef.current?.close();
          signalingRef.current?.close();
          localStreamRef.current?.getTracks().forEach((t) => t.stop());
        }
        setErrorKind(kind);
        setErrorMsg(msg);
        setStatus('error');
      }
    })();

    return () => {
      cancelled = true;
      minutes.detach();
      meshRef.current?.close();
      signalingRef.current?.close();
      localStreamRef.current?.getTracks().forEach((t) => t.stop());
      // The new connection (or the lobby) knows nothing of a share that was still on.
      sharedStreamRef.current?.getTracks().forEach((t) => t.stop());
      sharedStreamRef.current = null;
      setScreenStream(null);
      setSharing(false);
      setLink(null);
    };
  }, [roomCode, displayName, retryNonce, listenOnly, hub, minutes, stopMyShare, shareFocus]);

  useEffect(() => {
    if (!shareTakenBy) return;
    const id = setTimeout(() => setShareTakenBy(null), 8000);
    return () => clearTimeout(id);
  }, [shareTakenBy]);

  // Speaking detection runs against whatever streams are currently available.
  // MUST be called before any conditional early returns to keep React hook order stable.
  const speakingStreams = (() => {
    const list: Array<{ id: string; stream: MediaStream }> = [];
    if (status === 'connected' && localStreamRef.current && !listenOnly) {
      list.push({ id: SELF_ID, stream: localStreamRef.current });
    }
    if (status === 'connected') {
      for (const p of peers) {
        list.push({ id: p.peerId, stream: p.stream });
      }
    }
    return list;
  })();
  const speakers = useSpeakingDetection(speakingStreams);

  // Zoom state for focused (expanded) tile — controlled by mouse wheel / buttons / drag.
  // MUST be declared before any conditional early returns to keep React hook order stable.
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [dragStart, setDragStart] = useState<
    { x: number; y: number; bx: number; by: number } | null
  >(null);
  useEffect(() => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
    setDragStart(null);
  }, [expandedId]);

  // ----- Recording: stop/error cleanup (stable refs only, safe as effect deps) -----
  const handleStopRecording = useCallback(async () => {
    const rec = recorderRef.current;
    if (!rec) return;
    recorderRef.current = null;
    setRecording(false);
    recordVideoSourceIdRef.current = null;
    setRecordVideoSourceId(null);
    setRecordingStartTs(null);
    meshRef.current?.sendRecording(false);
    // Keep the compositor/mixer feeding the recorder until MediaRecorder has
    // actually finished flushing, so the last moment before stop isn't a
    // frozen frame / dropped audio.
    const result = await rec.stop();
    compositorRef.current?.stop();
    compositorRef.current = null;
    audioMixerRef.current?.close();
    audioMixerRef.current = null;
    if (result) setRecordDone(result);
  }, []);

  const handleRecordingError = useCallback(
    (message: string) => {
      console.error('[recording] error', message);
      setRecordError(t.recordErrorPrefix + message);
      setTimeout(() => setRecordError(null), 8000);
      if (!recorderRef.current) return; // a manual stop already claimed cleanup
      recorderRef.current = null;
      setRecording(false);
      recordVideoSourceIdRef.current = null;
      setRecordVideoSourceId(null);
      setRecordingStartTs(null);
      meshRef.current?.sendRecording(false);
      compositorRef.current?.stop();
      compositorRef.current = null;
      audioMixerRef.current?.close();
      audioMixerRef.current = null;
      window.electronAPI?.stopRecording().catch(() => {
        // best-effort — handle may already be closed
      });
    },
    [t]
  );

  // Requirement: the recording never stops just because a screen stopped
  // sharing — only the "녹화 중지" button (handleStopRecording) ends it. This
  // effect is the single place that decides "what should the recording be
  // showing right now" and re-evaluates it whenever focus or the set of
  // shared screens changes:
  //   1) whatever screen the user has explicitly focused, if it's still
  //      shared — "follow" (recording switches even if the previously
  //      recorded screen is still live elsewhere);
  //   2) otherwise, keep recording the current screen if it's still shared
  //      (don't bounce the target just because focus moved to a non-screen
  //      tile or back to the grid);
  //   3) otherwise hand off to another still-shared screen ("자동 승계"), or
  //      to the idle "no screen shared" placeholder if none remain — and
  //      symmetrically, coming FROM idle, adopt the first screen that starts
  //      sharing ("자동 복귀").
  // The compositor keeps the same canvas/output track throughout (see
  // AnnotationCompositor.setSource in lib/recorder.ts), so the recorded file
  // never restarts.
  useEffect(() => {
    if (!recording) return;
    const compositor = compositorRef.current;
    if (!compositor) return;

    const candidates: Array<{ sourceId: string; track: MediaStreamTrack }> = [];
    if (screenStream) {
      const track = screenStream.getVideoTracks()[0];
      if (track) candidates.push({ sourceId: SCREEN_SELF_ID, track });
    }
    for (const peer of peers) {
      const track = peer.stream.getVideoTracks()[0];
      if (track) candidates.push({ sourceId: peer.peerId, track });
    }

    let desired: { sourceId: string; track: MediaStreamTrack } | null = null;
    if (expandedId) {
      desired = candidates.find((c) => c.sourceId === expandedId) ?? null;
    }
    if (!desired) {
      const currentId = recordVideoSourceIdRef.current;
      const current = currentId ? candidates.find((c) => c.sourceId === currentId) : undefined;
      desired = current ?? candidates[0] ?? null;
    }

    const desiredId = desired?.sourceId ?? null;
    if (desiredId === recordVideoSourceIdRef.current) return; // already correct

    if (desired) {
      const hubOwnerId = desired.sourceId === SCREEN_SELF_ID ? myId : desired.sourceId;
      compositor.setSource({ track: desired.track, ownerId: hubOwnerId });
    } else {
      compositor.setSource(null);
    }
    recordVideoSourceIdRef.current = desiredId;
    setRecordVideoSourceId(desiredId);
  }, [recording, expandedId, screenStream, peers, myId]);

  // Requirement: participants joining/leaving mid-recording must be reflected
  // in the audio mix live. No-op while not recording (mixer ref is null).
  useEffect(() => {
    audioMixerRef.current?.updatePeers(peers.map((p) => ({ peerId: p.peerId, stream: p.stream })));
  }, [peers]);

  // The "recording started" notice is a one-off broadcast the server does not
  // remember, so someone who joins (or rejoins) mid-recording would never see
  // the indicator. Re-announce whenever the participant set changes; receivers
  // treat a repeated `active: true` as a no-op.
  const peerIdsKey = peers.map((p) => p.peerId).sort().join(',');
  useEffect(() => {
    if (!recording) return;
    meshRef.current?.sendRecording(true);
  }, [recording, peerIdsKey]);

  // Best-effort safety net for an abrupt unmount (e.g. window close) while
  // recording: close the Electron file handle so it isn't left dangling.
  // The graceful path (leave button) is handled by handleLeaveClick instead,
  // which awaits a full stop()+finish() before navigating away.
  useEffect(() => {
    return () => {
      if (recorderRef.current) {
        recorderRef.current.abort();
        recorderRef.current = null;
        compositorRef.current?.stop();
        compositorRef.current = null;
        audioMixerRef.current?.close();
        audioMixerRef.current = null;
        window.electronAPI?.stopRecording().catch(() => {
          // best-effort
        });
      }
    };
  }, []);

  const handleRetry = () => {
    setListenOnly(false);
    setStatus('connecting');
    setErrorMsg('');
    setRetryNonce((n) => n + 1);
  };

  const handleJoinListenOnly = () => {
    setListenOnly(true);
    setStatus('connecting');
    setErrorMsg('');
    setRetryNonce((n) => n + 1);
  };

  const handleOpenMicSettings = async () => {
    try {
      await window.electronAPI?.openMicSettings();
    } catch (err) {
      console.error('[mic-settings] open failed', err);
    }
  };

  useEffect(() => {
    if (!screenStream) return;
    const videoTrack = screenStream.getVideoTracks()[0];
    if (!videoTrack) return;
    const onEnded = () => stopMyShare(myId);
    videoTrack.addEventListener('ended', onEnded);
    return () => videoTrack.removeEventListener('ended', onEnded);
  }, [screenStream, stopMyShare, myId]);

  const room = useMemo<Room>(
    () => ({
      screens: peers.filter((p) => p.stream.getVideoTracks().length > 0).map((p) => p.peerId),
      own: screenStream ? SCREEN_SELF_ID : null,
      people: peers.map((p) => p.peerId),
    }),
    [peers, screenStream]
  );
  useEffect(() => {
    const next = shareFocus.next(expandedId, room, Date.now());
    const here = next === SELF_ID || next === room.own || (next !== null && room.people.includes(next));
    setExpandedId(here ? next : null);
  }, [expandedId, room, shareFocus]);

  // Mark chat as read when chat panel is open
  useEffect(() => {
    if (chatOpen) {
      setLastReadChatIndex(messages.length);
    }
  }, [chatOpen, messages.length]);

  const resizeByHand = (next: string | null) => {
    resizedAtRef.current = performance.now();
    shareFocus.byHand(next, room);
    setExpandedId(next);
  };
  // The second half of a double click on "make small" must not count for the tile or button that appears under the mouse.
  const justResized = () => performance.now() - resizedAtRef.current < 500;
  const toggleExpand = (id: string) => {
    if (!justResized()) resizeByHand(expandedId === id ? null : id);
  };

  const toggleMute = () => {
    const track = localStreamRef.current?.getAudioTracks()[0];
    if (!track) return;
    const newMuted = !muted;
    track.enabled = !newMuted;
    setMuted(newMuted);
    meshRef.current?.setMuted(newMuted);
  };

  const handleMicSwitch = async (deviceId: string) => {
    try {
      const newStream = await getMicrophone(deviceId || null);
      const newTrack = newStream.getAudioTracks()[0];
      if (!newTrack) return;
      await meshRef.current?.replaceAudioTrack(newTrack);
      const oldStream = localStreamRef.current;
      oldStream?.getAudioTracks().forEach((t) => t.stop());
      const newLocalStream = new MediaStream([
        newTrack,
        ...(oldStream?.getVideoTracks() ?? []),
      ]);
      localStreamRef.current = newLocalStream;
      newTrack.enabled = !muted;
      // Keep an in-progress recording's audio mix pointed at the live mic track.
      audioMixerRef.current?.setLocalStream(newLocalStream);
    } catch (e) {
      console.error('[mic-switch] failed', e);
    }
  };

  const handleSpeakerSwitch = (deviceId: string) => {
    const audios = document.querySelectorAll<HTMLAudioElement>(
      '.peer-audio-sink audio, .tile audio, .right-panel audio'
    );
    audios.forEach((a) => {
      if ('setSinkId' in a) {
        (a as any).setSinkId(deviceId || '').catch(() => {});
      }
    });
  };

  const startSharing = async (stream: MediaStream) => {
    // Clear any leftover marks from a previous share under this same peerId.
    hub.resetOwner(myId);
    sharedStreamRef.current = stream;
    setShareTakenBy(null);
    await meshRef.current?.startScreenShare(stream);
    if (sharedStreamRef.current !== stream) return; // someone else took over in the meantime
    setScreenStream(stream);
    setSharing(true);
    setShareError(null);
  };

  /**
   * @param pickedSource true when the user had already chosen a source (Electron
   *   picker) — an error then is a real failure even if it reads like a denial.
   *   In the browser path, getDisplayMedia() also rejects when the user merely
   *   cancels, which must not be reported as a failure.
   */
  const reportShareError = (e: unknown, pickedSource = false) => {
    const msg = e instanceof Error ? e.message : String(e);
    const looksLikeCancel = /permission denied|aborted|not allowed|cancel|abort/i.test(msg);
    if (!looksLikeCancel) {
      setShareError(t.shareFailPrefix + msg);
      setTimeout(() => setShareError(null), 6000);
    }
    if (pickedSource || !looksLikeCancel) {
      const { name, message } = describeError(e);
      void sendBugReport({
        type: 'screen-share-failed',
        severity: 'warning',
        message: 'Screen share failed',
        details: {
          errorName: name,
          error: message,
          mode: isElectron ? 'electron' : 'browser',
        },
        participantCount: peers.length + 1,
      });
    }
  };

  const toggleScreenShare = async () => {
    if (sharing) {
      stopMyShare(myId);
      return;
    }

    if (isElectron) {
      setShowPicker(true);
      return;
    }

    try {
      const stream = await getScreenShareBrowser();
      await startSharing(stream);
    } catch (e) {
      reportShareError(e);
    }
  };

  const handlePickSource = async (sourceId: string) => {
    setShowPicker(false);
    try {
      const stream = await getScreenShareElectron(sourceId);
      await startSharing(stream);
    } catch (e) {
      reportShareError(e, true);
    }
  };

  const sendChat = (text: string) => {
    if (!meshRef.current || !myId) return;
    const localMsg: ChatMessage = {
      from: myId,
      fromName: displayName,
      text,
      ts: Date.now(),
    };
    setMessages((prev) => [...prev, localMsg]);
    meshRef.current.sendChat(text, displayName);
  };

  const handleSendFile = async (file: File) => {
    if (!meshRef.current || !myId) return;

    // Pre-check: if there are no other participants, fail fast with a clear reason.
    if (peers.length === 0) {
      const reason = t.noRecipients;
      const fileId = crypto.randomUUID();
      setMessages((prev) => [
        ...prev,
        {
          from: myId,
          fromName: displayName,
          ts: Date.now(),
          file: {
            id: fileId,
            name: file.name,
            size: file.size,
            mime: file.type || 'application/octet-stream',
            progress: 0,
            status: 'failed',
            failedReason: reason,
          },
        },
      ]);
      return;
    }

    const fileId = crypto.randomUUID();
    const mime = file.type || 'application/octet-stream';
    const blobUrl = URL.createObjectURL(file);

    // Optimistically show in local chat as "sending"
    const localMsg: ChatMessage = {
      from: myId,
      fromName: displayName,
      ts: Date.now(),
      file: {
        id: fileId,
        name: file.name,
        size: file.size,
        mime,
        progress: 0,
        status: 'sending',
        blobUrl,
      },
    };
    setMessages((prev) => [...prev, localMsg]);

    try {
      await meshRef.current.sendFile(file, fileId, (sent, total) => {
        const pct = Math.min(100, Math.round((sent / total) * 100));
        setMessages((prev) =>
          prev.map((m) =>
            m.file && m.file.id === fileId
              ? { ...m, file: { ...m.file, progress: pct } }
              : m
          )
        );
      });
      // Mark sender's message as done; keep blobUrl so they can re-download
      setMessages((prev) =>
        prev.map((m) =>
          m.file && m.file.id === fileId
            ? { ...m, file: { ...m.file, status: 'done', progress: 100 } }
            : m
        )
      );
    } catch (err) {
      console.error('[file] send failed', err);
      const reason = err instanceof Error ? err.message : t.unknownError;
      setMessages((prev) =>
        prev.map((m) =>
          m.file && m.file.id === fileId
            ? { ...m, file: { ...m.file, status: 'failed', failedReason: reason } }
            : m
        )
      );
    }
  };

  const copyCode = async () => {
    let success = false;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(roomCode);
        success = true;
      }
    } catch (err) {
      console.warn('[copy] navigator.clipboard failed, trying fallback', err);
    }
    if (!success) {
      try {
        const textArea = document.createElement('textarea');
        textArea.value = roomCode;
        textArea.style.position = 'fixed';
        textArea.style.left = '-9999px';
        textArea.setAttribute('readonly', '');
        document.body.appendChild(textArea);
        textArea.select();
        textArea.setSelectionRange(0, roomCode.length);
        success = document.execCommand('copy');
        document.body.removeChild(textArea);
      } catch (err) {
        console.error('[copy] fallback failed', err);
      }
    }
    if (success) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    }
  };

  if (status === 'error') {
    const showSettings =
      isElectron && (errorKind === 'permission' || errorKind === 'no-device');
    const allowListenOnly =
      errorKind === 'permission' || errorKind === 'no-device' || errorKind === 'in-use';
    const errorTitle =
      errorKind === 'permission'
        ? t.errTitlePermission
        : errorKind === 'no-device'
        ? t.errTitleNoDevice
        : errorKind === 'in-use'
        ? t.errTitleInUse
        : errorKind === 'network'
        ? t.errTitleNetwork
        : t.errTitleUnknown;
    return (
      <div className="centered">
        <div className="card error-card">
          <h2>{errorTitle}</h2>
          <p className="error-text">{errorMsg}</p>
          {showSettings && (
            <p className="error-hint">
              {t.errHint}
              <br />
              {t.errHintListen}
            </p>
          )}
          <div className="error-actions">
            {showSettings && (
              <button className="btn btn-primary" onClick={handleOpenMicSettings}>
                {t.openMicSettings}
              </button>
            )}
            <button className="btn btn-primary" onClick={handleRetry}>
              {t.retry}
            </button>
            {allowListenOnly && (
              <button className="btn btn-listen-only" onClick={handleJoinListenOnly}>
                {t.joinListenOnly}
              </button>
            )}
            <button className="btn" onClick={() => onLeave()}>
              {t.backToLobby}
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (status === 'connecting') {
    return (
      <div className="centered">
        <div className="card">
          <h2>{t.connecting}</h2>
          <p className="subtitle">{t.allowMicHint}</p>
        </div>
      </div>
    );
  }

  // Why some participants get a blurrier (or no) picture of my screen right now, with their names.
  const heldNotice = (() => {
    const ids = shareHeld.paused.length > 0 ? shareHeld.paused : shareHeld.small;
    if (!sharing || ids.length === 0) return null;
    const all = (cause: PersonState['cause']) => ids.every((id) => people.get(id)?.cause === cause);
    const mine = people.get(myId)?.cause;
    const why =
      mine === 'pc' ? 'myPc' : mine === 'line' ? 'myLine' : all('pc') ? 'theirPc' : all('line') ? 'theirLine' : 'between';
    const names = ids.map((id) => peers.find((p) => p.peerId === id)?.displayName ?? '').filter(Boolean);
    if (names.length === 0) return null;
    const reason = t.heldWhy[why](t.heldNames(names.slice(0, 3), names.length - 3));
    return shareHeld.paused.length > 0 ? t.sharePaused(reason) : t.shareSmall(reason);
  })();

  // What is going on with the connections, the most serious thing only.
  const linkNotice = ((): { text: string; bad: boolean } | null => {
    if (!link) return null;
    const who = (names: string[]) => t.heldNames(names.slice(0, 3), names.length - 3);
    if (link.me) return { text: link.me === 'internet' ? t.linkMe : t.linkServer, bad: true };
    if (link.cut.length > 0) return { text: t.linkCut(who(link.cut)), bad: true };
    if (link.dropped.length > 0) return { text: t.linkDropped(who(link.dropped)), bad: true };
    if (link.connecting.length > 0) return { text: t.linkConnecting(who(link.connecting)), bad: false };
    if (link.alone) return { text: created ? t.aloneCreated(roomCode) : t.aloneJoined(roomCode), bad: false };
    return null;
  })();

  // Self is considered "speaking" only when not muted and not listen-only.
  const selfSpeaking = !muted && !listenOnly && speakers.has(SELF_ID);

  const tiles: Array<{ id: string; node: ReactNode }> = [];
  tiles.push({
    id: SELF_ID,
    node: (
      <SelfTile
        name={displayName}
        muted={muted}
        listenOnly={listenOnly}
        speaking={selfSpeaking}
        signal={peers.length > 0 ? people.get(myId) : undefined}
        focused={expandedId === SELF_ID}
        onDoubleClick={() => toggleExpand(SELF_ID)}
      />
    ),
  });
  if (screenStream) {
    tiles.push({
      id: SCREEN_SELF_ID,
      node: (
        <SelfScreenTile
          stream={screenStream}
          focused={expandedId === SCREEN_SELF_ID}
          onDoubleClick={() => toggleExpand(SCREEN_SELF_ID)}
          myId={myId}
          hub={hub}
          sendAnnotation={sendAnnotation}
          annotateOn={annotateOn}
        />
      ),
    });
  }
  for (const peer of peers) {
    const isSpeaking = !peer.muted && speakers.has(peer.peerId);
    tiles.push({
      id: peer.peerId,
      node: (
        <PeerTile
          peer={peer}
          speaking={isSpeaking}
          signal={people.get(peer.peerId)}
          focused={expandedId === peer.peerId}
          onDoubleClick={() => toggleExpand(peer.peerId)}
          onEnlarge={() => {
            if (!justResized()) resizeByHand(peer.peerId);
          }}
          myId={myId}
          hub={hub}
          sendAnnotation={sendAnnotation}
          annotateOn={annotateOn}
        />
      ),
    });
  }

  // Screens currently shared by anyone in the room (self and/or peers), used to
  // gate/drive the "주석" (Annotate) control-bar button.
  const activeScreenIds: string[] = [];
  if (screenStream) activeScreenIds.push(SCREEN_SELF_ID);
  for (const peer of peers) {
    if (peer.stream.getVideoTracks().length > 0) activeScreenIds.push(peer.peerId);
  }

  const focusedTile = expandedId
    ? tiles.find((t) => t.id === expandedId)
    : null;
  const otherTiles = expandedId
    ? tiles.filter((t) => t.id !== expandedId)
    : tiles;

  // ----- Zoom / pan for focused screen-share content -----
  const focusHasVideo = (() => {
    if (!expandedId) return false;
    if (expandedId === SCREEN_SELF_ID) return true;
    const p = peers.find((pp) => pp.peerId === expandedId);
    return !!(p && p.stream.getVideoTracks().length > 0);
  })();

  const handleZoomWheel = (e: React.WheelEvent) => {
    if (!focusHasVideo) return;
    e.preventDefault();
    const delta = -e.deltaY * 0.0015;
    setZoom((z) => {
      const next = Math.max(1, Math.min(5, z + delta));
      if (next <= 1.01) setPan({ x: 0, y: 0 });
      return next;
    });
  };

  const handlePanStart = (e: React.MouseEvent) => {
    if (!focusHasVideo || zoom <= 1) return;
    setDragStart({ x: e.clientX, y: e.clientY, bx: pan.x, by: pan.y });
  };
  const handlePanMove = (e: React.MouseEvent) => {
    if (!dragStart) return;
    setPan({
      x: dragStart.bx + (e.clientX - dragStart.x),
      y: dragStart.by + (e.clientY - dragStart.y),
    });
  };
  const handlePanEnd = () => setDragStart(null);

  const zoomIn = () => setZoom((z) => Math.min(5, z + 0.25));
  const zoomOut = () =>
    setZoom((z) => {
      const next = Math.max(1, z - 0.25);
      if (next <= 1.01) setPan({ x: 0, y: 0 });
      return next;
    });
  const zoomReset = () => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  };

  // "주석" control-bar button: a real on/off toggle for the annotation
  // toolbar, independent of screen-expand state.
  // - Off -> On: if no screen is shared, ignore. If none is focused yet,
  //   auto-focus the one shared screen, or hint the user to pick one
  //   themselves (via double-click-to-expand) when there's more than one —
  //   same as before. Either way, turn annotation mode on.
  // - On -> Off: just turn annotation mode off. Never force-collapse an
  //   expanded screen — the user is looking at it; shrinking it back would
  //   be a jarring surprise unrelated to the annotate toggle.
  const handleAnnotateClick = () => {
    if (activeScreenIds.length === 0) return;
    if (annotateOn) {
      setAnnotateOn(false);
      return;
    }
    if (!focusHasVideo) {
      if (activeScreenIds.length === 1) {
        resizeByHand(activeScreenIds[0]);
      } else {
        setAnnotateHint(true);
        if (annotateHintTimerRef.current) clearTimeout(annotateHintTimerRef.current);
        annotateHintTimerRef.current = setTimeout(() => setAnnotateHint(false), 4000);
      }
    }
    setAnnotateOn(true);
  };

  // ----- Recording: which screen to start capturing -----
  // Priority 1: whichever screen is currently focused/expanded (explicitly
  // "the screen you're looking at"). Priority 2: if exactly one screen is
  // shared in the room, that's the obvious default even when nothing is
  // focused. Otherwise (no screen shared, or several shared with none
  // focused) starts from the "no screen shared" placeholder — deliberately
  // conservative so recording never guesses which of several screens the
  // user meant. This only decides the STARTING screen; once recording, the
  // follow/succeed effect above takes over (it can hand off between several
  // shared screens without this ambiguity concern, since by then there is
  // already a screen being recorded to hand off FROM).
  const pickRecordingVideoSelection = (): { sourceId: string; track: MediaStreamTrack } | null => {
    if (expandedId && focusHasVideo) {
      if (expandedId === SCREEN_SELF_ID && screenStream) {
        const track = screenStream.getVideoTracks()[0];
        if (track) return { sourceId: SCREEN_SELF_ID, track };
      } else {
        const peer = peers.find((p) => p.peerId === expandedId);
        const track = peer?.stream.getVideoTracks()[0];
        if (track) return { sourceId: expandedId, track };
      }
    }
    if (activeScreenIds.length === 1) {
      const id = activeScreenIds[0];
      if (id === SCREEN_SELF_ID && screenStream) {
        const track = screenStream.getVideoTracks()[0];
        if (track) return { sourceId: SCREEN_SELF_ID, track };
      } else {
        const peer = peers.find((p) => p.peerId === id);
        const track = peer?.stream.getVideoTracks()[0];
        if (track) return { sourceId: id, track };
      }
    }
    return null;
  };

  const handleRecordClick = async () => {
    if (recording) {
      await handleStopRecording();
      return;
    }
    setRecordConfirmError(null);
    setRecordDir(null);
    setShowRecordConfirm(true);
    if (isElectron) {
      const dir = await getEffectiveRecordingDir();
      setRecordDir(dir);
    }
  };

  const handleChangeFolder = async () => {
    setRecordConfirmBusy(true);
    try {
      const chosen = await window.electronAPI?.chooseRecordingFolder(recordDir ?? undefined);
      if (chosen) {
        setStoredRecordingDir(chosen);
        setRecordDir(chosen);
        setRecordConfirmError(null);
      }
    } catch (err) {
      console.error('[recording] choose folder failed', err);
    } finally {
      setRecordConfirmBusy(false);
    }
  };

  const startRecordingFlow = async (dir: string | null): Promise<void> => {
    if (!isRecordingSupported()) {
      setRecordConfirmError('unsupported');
      return;
    }

    const selection = pickRecordingVideoSelection();
    // Always record with a video track/compositor, even when nothing is
    // shared right now (or several screens are shared with none focused):
    // the compositor just starts in its "no screen shared" placeholder
    // state. That way a screen share starting — or the user focusing one —
    // later in the meeting can be picked up by the follow/succeed effect
    // switching the SAME canvas/output track, never by restarting
    // MediaRecorder (which would split the recording into separate files).
    const mimeType = pickMimeType(true);
    const fileName = buildRecordingFileName(roomCode, mimeType);

    // Composite the shared screen (or the idle placeholder) + live
    // annotations onto an offscreen canvas BEFORE touching disk, so a
    // compositor failure (e.g. captureStream unsupported) never leaves a
    // stray empty file behind.
    const initialSource = selection
      ? {
          track: selection.track,
          ownerId: selection.sourceId === SCREEN_SELF_ID ? myId : selection.sourceId,
        }
      : null;
    const compositor = new AnnotationCompositor({
      initialSource,
      hub,
      fps: 20,
      maxWidth: 2560,
    });
    let compositedVideoTrack: MediaStreamTrack;
    try {
      compositedVideoTrack = await compositor.start();
    } catch (err) {
      console.error('[recording] compositor start failed', err);
      compositor.stop();
      setRecordConfirmError('unknown');
      return;
    }

    let writer: RecordingWriter;
    if (isElectron) {
      if (!dir) {
        compositor.stop();
        setRecordConfirmError('unknown');
        return;
      }
      const res = await createElectronWriter(dir, fileName);
      if (!res.ok) {
        compositor.stop();
        setRecordConfirmError(res.error);
        return;
      }
      writer = res.writer;
    } else {
      writer = createBrowserWriter(fileName, mimeType);
    }

    const mixer = new AudioMixer();
    mixer.setLocalStream(localStreamRef.current);
    mixer.updatePeers(peers.map((p) => ({ peerId: p.peerId, stream: p.stream })));

    const rec = new MeetingRecorder();
    const startRes = rec.start({
      audioMixer: mixer,
      videoTrack: compositedVideoTrack,
      writer,
      mimeType,
      timesliceMs: 1000,
      onError: handleRecordingError,
    });
    if (!startRes.ok) {
      console.error('[recording] start failed', startRes.message);
      mixer.close();
      compositor.stop();
      writer.abort();
      setRecordConfirmError('unknown');
      return;
    }

    recorderRef.current = rec;
    audioMixerRef.current = mixer;
    compositorRef.current = compositor;
    recordVideoSourceIdRef.current = selection?.sourceId ?? null;
    setRecordVideoSourceId(selection?.sourceId ?? null);
    setRecordingStartTs(Date.now());
    setRecording(true);
    setShowRecordConfirm(false);
    meshRef.current?.sendRecording(true);
  };

  const handleConfirmStart = async () => {
    setRecordConfirmBusy(true);
    try {
      await startRecordingFlow(recordDir);
    } finally {
      setRecordConfirmBusy(false);
    }
  };

  const handleUseDefaultFolder = async () => {
    setRecordConfirmBusy(true);
    setRecordConfirmError(null);
    try {
      const def = await window.electronAPI?.getDefaultRecordingFolder();
      if (!def) {
        setRecordConfirmError('unknown');
        return;
      }
      setStoredRecordingDir(def);
      setRecordDir(def);
      await startRecordingFlow(def);
    } finally {
      setRecordConfirmBusy(false);
    }
  };

  const handleCancelRecordConfirm = () => {
    setShowRecordConfirm(false);
    setRecordConfirmError(null);
  };

  const finishLeave = async () => {
    if (leavingRef.current) return;
    leavingRef.current = true;
    if (recorderRef.current) {
      await handleStopRecording();
    }
    onLeave(minutes.getLeaveInfo());
  };

  const handleLeaveClick = async () => {
    if (leavingRef.current) return;
    // Minutes edited since the last Excel save and not empty → ask first.
    if (minutes.needsLeaveConfirm()) {
      setShowLeaveConfirm(true);
      return;
    }
    await finishLeave();
  };

  const handleLeaveSaveFirst = async () => {
    setLeaveSaving(true);
    const ok = await minutes.save();
    setLeaveSaving(false);
    setShowLeaveConfirm(false);
    // On failure stay in the meeting: the toast explains why and offers another folder.
    if (ok) await finishLeave();
  };

  const handleLeaveWithoutSave = async () => {
    setShowLeaveConfirm(false);
    await finishLeave();
  };

  // Chat and minutes share the right-hand side: opening one closes the other.
  const toggleChat = () => {
    if (!chatOpen) setMinutesOpen(false);
    setChatOpen(!chatOpen);
  };
  const toggleMinutes = () => {
    if (!minutesOpen) setChatOpen(false);
    setMinutesOpen(!minutesOpen);
  };

  const recordingPeerNames = peers
    .filter((p) => recordingPeerIds.has(p.peerId))
    .map((p) => p.displayName);

  // What the recording badge shows is currently being recorded — follows the
  // same follow/succeed source as the compositor (see the effect above).
  const recordingSourceLabel = (() => {
    if (!recordVideoSourceId) return t.recordSourceAudioOnly;
    if (recordVideoSourceId === SCREEN_SELF_ID) return t.recordSourceMyScreen;
    const peer = peers.find((p) => p.peerId === recordVideoSourceId);
    return peer ? t.recordSourcePeerScreen(peer.displayName) : t.recordSourceAudioOnly;
  })();

  return (
    <div className={`meeting ${chatOpen ? 'chat-open' : ''} ${minutesOpen ? 'minutes-open' : ''}`}>
      {/* Everyone's voice plays from here, not from inside the video tiles: enlarging or shrinking
          a tile rebuilds it, and an audio element inside it would restart with a short gap. */}
      <div className="peer-audio-sink" hidden>
        {peers.map((p) => (
          <PeerAudio key={p.peerId} stream={p.stream} />
        ))}
      </div>
      {recording && recordingStartTs !== null && (
        <RecordingBadge startTs={recordingStartTs} sourceLabel={recordingSourceLabel} />
      )}
      <header className="meeting-header">
        <div className="meeting-header-brand">
          <Logo size="sm" showWordmark={false} />
          <MeetingTime startTs={meetingStartTs} />
        </div>
        {meetingTitle && (
          <div className="meeting-title-display" title={meetingTitle}>
            {meetingTitle}
          </div>
        )}
        <div className="meeting-header-right">
          <div className="room-info">
            <span className="label">{t.roomCodeLabel}</span>
            <button
              className="code-pill"
              onClick={copyCode}
              title={t.clickToCopy}
            >
              <span className="code-text">{roomCode}</span>
              <span className="copy-icon" aria-hidden="true">
                {copied ? (
                  <svg viewBox="0 0 24 24" width="16" height="16">
                    <path
                      fill="currentColor"
                      d="M9 16.17 4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z"
                    />
                  </svg>
                ) : (
                  <svg viewBox="0 0 24 24" width="16" height="16">
                    <path
                      fill="currentColor"
                      d="M16 1H4a2 2 0 0 0-2 2v14h2V3h12V1zm3 4H8a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2zm0 16H8V7h11v14z"
                    />
                  </svg>
                )}
              </span>
              <span className="copy-label">{copied ? t.copied : t.copy}</span>
            </button>
          </div>
          <div className="participant-count">{t.participantCount(peers.length + 1)}</div>
        </div>
      </header>

      {linkNotice && (
        <div className={`banner ${linkNotice.bad ? 'banner-cut' : 'banner-info'}`} role="status">
          {linkNotice.text}
        </div>
      )}
      {listenOnly && (
        <div className="banner banner-info">
          {t.listenOnlyBanner}
        </div>
      )}
      {shareError && <div className="banner banner-error">{shareError}</div>}
      {heldNotice && (
        <div className="banner banner-info" role="status">
          {heldNotice}
        </div>
      )}
      {shareTakenBy && (
        <div className="banner banner-info" role="status">
          {t.shareTaken(shareTakenBy)}
        </div>
      )}
      {recordError && <div className="banner banner-error">{recordError}</div>}
      {annotateHint && <div className="banner banner-info">{t.multiScreenHint}</div>}
      {recordingPeerNames.length > 0 && (
        <div className="banner banner-recording">
          {recordingPeerNames.map((name) => t.recordBannerOne(name)).join(' · ')}
        </div>
      )}

      <main className={`meeting-area ${expandedId ? 'has-focus' : ''}`}>
        <div className="meeting-stage">
        {focusedTile && (
          <section
            className={`focus-area ${focusHasVideo ? 'focus-area-zoomable' : ''}`}
            key={focusedTile.id}
            onWheel={handleZoomWheel}
            onMouseDown={handlePanStart}
            onMouseMove={handlePanMove}
            onMouseUp={handlePanEnd}
            onMouseLeave={handlePanEnd}
            style={
              focusHasVideo
                ? ({
                    ['--zoom' as string]: zoom,
                    ['--pan-x' as string]: `${pan.x}px`,
                    ['--pan-y' as string]: `${pan.y}px`,
                    cursor: zoom > 1 ? (dragStart ? 'grabbing' : 'grab') : 'default',
                  } as React.CSSProperties)
                : undefined
            }
          >
            {focusedTile.node}
            {focusHasVideo && (
              <div className="zoom-controls">
                <button type="button" className="zoom-shrink" onClick={() => resizeByHand(null)}>
                  {t.shrink}
                </button>
                <button
                  type="button"
                  onClick={zoomOut}
                  disabled={zoom <= 1}
                  title={t.zoomOutTip}
                  aria-label={t.zoomOutAria}
                >
                  −
                </button>
                <button
                  type="button"
                  onClick={zoomReset}
                  title={t.zoomResetTip}
                >
                  {Math.round(zoom * 100)}%
                </button>
                <button
                  type="button"
                  onClick={zoomIn}
                  disabled={zoom >= 5}
                  title={t.zoomInTip}
                  aria-label={t.zoomInAria}
                >
                  +
                </button>
              </div>
            )}
          </section>
        )}
        <section className={expandedId ? 'thumbnails' : 'meeting-grid'}>
          {otherTiles.map((t) => (
            <Fragment key={t.id}>{t.node}</Fragment>
          ))}
        </section>
        </div>
      </main>

      <footer className="control-bar">
        <div className="control-item control-item-mic">
          <button
            className={`audio-chevron ${showAudioPopover ? 'open' : ''}`}
            onClick={() => setShowAudioPopover((v) => !v)}
            title={t.audioDeviceSettings}
            aria-label={t.audioDeviceSettings}
          >
            <svg width="12" height="8" viewBox="0 0 12 8" aria-hidden="true">
              <path
                d="M1.5 6.5 L6 2 L10.5 6.5"
                stroke="currentColor"
                strokeWidth="2"
                fill="none"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </button>
          <button
            className={`btn-circle ${listenOnly ? 'btn-disabled' : muted ? 'btn-danger' : ''}`}
            onClick={listenOnly ? undefined : toggleMute}
            disabled={listenOnly}
            title={
              listenOnly
                ? t.micNoSendTitle
                : muted
                ? t.unmute
                : t.mute
            }
          >
            {listenOnly ? '🎧' : muted ? '🔇' : '🎤'}
          </button>
          <span className="control-label">
            {listenOnly ? t.noMic : muted ? t.unmute : t.mute}
          </span>
          {showAudioPopover && (
            <AudioSettingsPopover
              onClose={() => setShowAudioPopover(false)}
              onMicChange={handleMicSwitch}
              onSpeakerChange={handleSpeakerSwitch}
            />
          )}
        </div>
        <div className="control-item">
          <button
            className={`btn-circle ${sharing ? 'btn-active' : ''}`}
            onClick={toggleScreenShare}
            title={sharing ? t.shareStop : t.share}
          >
            🖥️
          </button>
          <span className="control-label">{sharing ? t.shareStopLabel : t.share}</span>
        </div>
        <div className="control-item">
          <button
            className={`btn-circle ${annotateOn ? 'btn-active' : ''} ${
              activeScreenIds.length === 0 ? 'btn-disabled' : ''
            }`}
            onClick={handleAnnotateClick}
            disabled={activeScreenIds.length === 0}
            title={
              activeScreenIds.length === 0
                ? t.noScreenShared
                : annotateOn
                ? t.annotateCloseTip
                : t.annotateOpenTip
            }
          >
            🖊️
          </button>
          <span className="control-label">{t.annotate}</span>
        </div>
        <div className="control-item">
          <button
            className={`btn-circle ${recording ? 'btn-danger' : ''}`}
            onClick={handleRecordClick}
            title={recording ? t.recordStop : t.record}
          >
            {recording ? '⏹️' : '⏺️'}
          </button>
          <span className="control-label">{recording ? t.recordStop : t.record}</span>
        </div>
        <div className="control-item">
          <button
            className={`btn-circle ${chatOpen ? 'btn-active' : ''}`}
            onClick={toggleChat}
            title={chatOpen ? t.chatClose : t.chatOpen}
          >
            💬
            {unreadChat > 0 && (
              <span className="badge-count">
                {unreadChat > 99 ? '99+' : unreadChat}
              </span>
            )}
          </button>
          <span className="control-label">{t.chat}</span>
        </div>
        <div className="control-item">
          <button
            className={`btn-circle ${minutesOpen ? 'btn-active' : ''}`}
            onClick={toggleMinutes}
            title={minutesOpen ? t.minutesClose : t.minutesOpen}
            aria-label={minutesOpen ? t.minutesClose : t.minutesOpen}
          >
            📝
            {!minutesOpen && (minutesState.unseenRemote || minutesState.restoreOffer || minutesState.link.oversize) && (
              <span className="mm-dot-new" aria-hidden="true" />
            )}
          </button>
          <span className="control-label">{t.minutes}</span>
        </div>
        <div className="control-item">
          <button className="btn-circle btn-leave" onClick={handleLeaveClick} title={t.leave}>
            📞
          </button>
          <span className="control-label">{t.leave}</span>
        </div>
      </footer>

      {chatOpen && (
        <ChatPanel onClose={() => setChatOpen(false)}>
          <ChatTab
            messages={messages}
            myId={myId}
            onSend={sendChat}
            onSendFile={handleSendFile}
          />
        </ChatPanel>
      )}

      {minutesOpen && <MinutesPanel session={minutes} onClose={() => setMinutesOpen(false)} />}
      <MinutesToast session={minutes} panelOpen={minutesOpen} />
      {showLeaveConfirm && (
        <MinutesLeaveDialog
          busy={leaveSaving}
          onSaveAndLeave={() => void handleLeaveSaveFirst()}
          onLeaveWithoutSave={() => void handleLeaveWithoutSave()}
          onCancel={() => setShowLeaveConfirm(false)}
        />
      )}

      {showPicker && (
        <SourcePicker
          onPick={handlePickSource}
          onCancel={() => setShowPicker(false)}
        />
      )}

      {showRecordConfirm && (
        <RecordConfirmDialog
          dir={recordDir}
          busy={recordConfirmBusy}
          error={recordConfirmError}
          onChangeFolder={handleChangeFolder}
          onUseDefaultFolder={handleUseDefaultFolder}
          onConfirm={handleConfirmStart}
          onCancel={handleCancelRecordConfirm}
        />
      )}

      {recordDone && (
        <RecordDoneDialog result={recordDone} onClose={() => setRecordDone(null)} />
      )}
    </div>
  );
}

function RecordingBadge({ startTs, sourceLabel }: { startTs: number; sourceLabel: string }) {
  const [now, setNow] = useState(Date.now());
  const t = useT(STR);

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  const sec = Math.max(0, Math.floor((now - startTs) / 1000));
  const mm = String(Math.floor(sec / 60)).padStart(2, '0');
  const ss = String(sec % 60).padStart(2, '0');

  return (
    <div className="recording-badge" role="status">
      <span className="recording-dot" aria-hidden="true" />
      {t.recordBadge} {mm}:{ss} · {sourceLabel}
    </div>
  );
}

function RecordConfirmDialog({
  dir,
  busy,
  error,
  onChangeFolder,
  onUseDefaultFolder,
  onConfirm,
  onCancel,
}: {
  dir: string | null;
  busy: boolean;
  error: 'permission' | 'unsupported' | 'unknown' | null;
  onChangeFolder: () => void;
  onUseDefaultFolder: () => void;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const t = useT(STR);
  const showFolderRow = isElectron;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCancel();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onCancel]);

  return (
    <div className="bug-modal-backdrop" onClick={onCancel} role="dialog" aria-modal="true">
      <div className="bug-modal" style={{ maxWidth: 440 }} onClick={(e) => e.stopPropagation()}>
        <header className="bug-modal-header">
          <div>
            <h2>{t.recordConfirmTitle}</h2>
          </div>
          <button className="bug-modal-close" onClick={onCancel} aria-label={t.recordCancel}>
            ✕
          </button>
        </header>
        <div className="record-confirm-body">
          <p className="record-confirm-text">{t.recordConfirmBody}</p>
          {showFolderRow && (
            <div className="record-folder-row">
              <div className="record-folder-info">
                <span className="record-folder-label">{t.recordSaveLocation}</span>
                <span className="record-folder-path" title={dir ?? ''}>
                  {dir ?? t.recordLoadingFolder}
                </span>
              </div>
              <button
                type="button"
                className="btn-small"
                onClick={onChangeFolder}
                disabled={busy}
              >
                {t.recordChangeFolder}
              </button>
            </div>
          )}
          {error === 'permission' && (
            <div className="banner banner-error record-confirm-error">
              {t.recordPermissionError}
              <button
                type="button"
                className="btn-small"
                onClick={onUseDefaultFolder}
                disabled={busy}
              >
                {t.recordUseDefaultFolder}
              </button>
            </div>
          )}
          {error === 'unsupported' && (
            <div className="banner banner-error record-confirm-error">
              {t.recordUnsupportedError}
            </div>
          )}
          {error === 'unknown' && (
            <div className="banner banner-error record-confirm-error">
              {t.recordGenericError}
            </div>
          )}
        </div>
        <div className="record-confirm-actions">
          <button type="button" className="btn" onClick={onCancel} disabled={busy}>
            {t.recordCancel}
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={onConfirm}
            disabled={busy || (showFolderRow && !dir)}
          >
            {t.recordStart}
          </button>
        </div>
      </div>
    </div>
  );
}

function RecordDoneDialog({
  result,
  onClose,
}: {
  result: RecordingResult;
  onClose: () => void;
}) {
  const t = useT(STR);
  const format = (result.fileName.split('.').pop() || '').toUpperCase();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="bug-modal-backdrop" onClick={onClose} role="dialog" aria-modal="true">
      <div className="bug-modal" style={{ maxWidth: 440 }} onClick={(e) => e.stopPropagation()}>
        <header className="bug-modal-header">
          <div>
            <h2>{t.recordDoneTitle}</h2>
            <div className="bug-modal-subtitle" title={result.filePath ?? result.fileName}>
              {result.fileName}
            </div>
          </div>
          <button className="bug-modal-close" onClick={onClose} aria-label={t.recordClose}>
            ✕
          </button>
        </header>
        <div className="record-confirm-body">
          {format && <p className="record-confirm-text">{t.recordFormatLabel(format)}</p>}
        </div>
        <div className="record-confirm-actions">
          {result.openFolder && (
            <button type="button" className="btn btn-primary" onClick={result.openFolder}>
              {t.recordOpenFolder}
            </button>
          )}
          <button type="button" className="btn" onClick={onClose}>
            {t.recordClose}
          </button>
        </div>
      </div>
    </div>
  );
}

function MeetingTime({ startTs }: { startTs: number }) {
  const [now, setNow] = useState(Date.now());
  const t = useT(STR);
  const { lang } = useLang();

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  const timeStr = new Date(now).toLocaleTimeString(lang === 'ko' ? 'ko-KR' : 'en-US', {
    hour: 'numeric',
    minute: '2-digit',
  });

  const elapsedSec = Math.max(0, Math.floor((now - startTs) / 1000));
  const hh = Math.floor(elapsedSec / 3600);
  const mm = Math.floor((elapsedSec % 3600) / 60);
  const ss = elapsedSec % 60;
  const elapsedStr =
    hh > 0
      ? `${hh}:${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}`
      : `${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}`;

  return (
    <div className="meeting-time" title={t.currentTimeTip}>
      <span className="time-now">{timeStr}</span>
      <span className="time-divider">·</span>
      <span className="time-elapsed">⏱ {elapsedStr}</span>
    </div>
  );
}

function SelfTile({
  name,
  muted,
  listenOnly,
  speaking,
  signal,
  focused,
  onDoubleClick,
}: {
  name: string;
  muted: boolean;
  listenOnly: boolean;
  speaking: boolean;
  signal?: PersonState;
  focused?: boolean;
  onDoubleClick?: () => void;
}) {
  const t = useT(STR);
  return (
    <div
      className={`tile tile-self ${focused ? 'tile-focused' : ''} ${speaking ? 'tile-speaking' : ''}`}
      onDoubleClick={onDoubleClick}
      title={focused ? t.dblClickShrink : t.dblClickExpand}
    >
      <div className="tile-avatar">{name.slice(0, 1).toUpperCase()}</div>
      <div className="tile-name">
        <span className="tile-name-text">
          {name} {t.selfSuffix}
        </span>
        {listenOnly ? (
          <span className="muted-badge listen-only-badge">{t.listenOnlyBadge}</span>
        ) : (
          muted && <span className="muted-badge">{t.mutedBadge}</span>
        )}
        <SignalBars state={signal} self />
      </div>
    </div>
  );
}

function SelfScreenTile({
  stream,
  focused,
  onDoubleClick,
  myId,
  hub,
  sendAnnotation,
  annotateOn,
}: {
  stream: MediaStream;
  focused?: boolean;
  onDoubleClick?: () => void;
  myId: string;
  hub: AnnotationHub;
  sendAnnotation: (screenOwnerId: string, body: AnnotationBody) => void;
  annotateOn: boolean;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const tileRef = useRef<HTMLDivElement>(null);
  const t = useT(STR);

  useEffect(() => {
    if (videoRef.current) videoRef.current.srcObject = stream;
  }, [stream]);

  return (
    <div
      ref={tileRef}
      className={`tile tile-screen-preview ${focused ? 'tile-focused' : ''}`}
      onDoubleClick={onDoubleClick}
      title={focused ? t.dblClickShrink : t.dblClickExpand}
    >
      <video ref={videoRef} autoPlay playsInline muted />
      <AnnotationCanvas
        screenOwnerId={myId}
        myId={myId}
        videoRef={videoRef}
        tileRef={tileRef as RefObject<HTMLElement>}
        hub={hub}
        focused={!!focused}
        annotateOn={annotateOn}
        sendAnnotation={sendAnnotation}
      />
      <div className="tile-name">{t.mySharingScreen}</div>
    </div>
  );
}

/**
 * Plays one participant's voice. It gets a stream holding only their audio track, so a screen
 * share being added to or removed from that participant's stream never touches the element that
 * is playing their voice.
 */
function PeerAudio({ stream }: { stream: MediaStream }) {
  const ref = useRef<HTMLAudioElement>(null);
  // The parent re-renders whenever a track arrives or ends, so this key follows the audio tracks.
  const audioKey = stream
    .getAudioTracks()
    .map((track) => track.id)
    .join(',');
  const audioOnly = useMemo(
    () => new MediaStream(stream.getAudioTracks()),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [stream, audioKey]
  );

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (el.srcObject !== audioOnly) el.srcObject = audioOnly;
    const sinkId = getStoredSpeakerId();
    if (sinkId && 'setSinkId' in el) {
      (el as any).setSinkId(sinkId).catch(() => {});
    }
    return () => {
      if (el.srcObject === audioOnly) el.srcObject = null;
    };
  }, [audioOnly]);

  return <audio ref={ref} autoPlay />;
}

function PeerTile({
  peer,
  speaking,
  signal,
  focused,
  onDoubleClick,
  onEnlarge,
  myId,
  hub,
  sendAnnotation,
  annotateOn,
}: {
  peer: RemotePeer;
  speaking: boolean;
  signal?: PersonState;
  focused?: boolean;
  onDoubleClick?: () => void;
  onEnlarge: () => void;
  myId: string;
  hub: AnnotationHub;
  sendAnnotation: (screenOwnerId: string, body: AnnotationBody) => void;
  annotateOn: boolean;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const tileRef = useRef<HTMLDivElement>(null);
  const [hasVideo, setHasVideo] = useState(false);
  const t = useT(STR);

  useEffect(() => {
    const videoTracks = peer.stream.getVideoTracks();
    setHasVideo(videoTracks.length > 0);
  }, [peer]);

  useEffect(() => {
    if (videoRef.current && hasVideo) {
      videoRef.current.srcObject = peer.stream;
    }
  }, [hasVideo, peer.stream]);

  return (
    <div
      ref={tileRef}
      className={`tile ${focused ? 'tile-focused' : ''} ${speaking ? 'tile-speaking' : ''}`}
      onDoubleClick={onDoubleClick}
      title={focused ? t.dblClickShrink : t.dblClickExpand}
    >
      {hasVideo ? (
        <>
          <video ref={videoRef} autoPlay playsInline muted />
          <AnnotationCanvas
            screenOwnerId={peer.peerId}
            myId={myId}
            videoRef={videoRef}
            tileRef={tileRef as RefObject<HTMLElement>}
            hub={hub}
            focused={!!focused}
            annotateOn={annotateOn}
            sendAnnotation={sendAnnotation}
          />
          {!focused && (
            <button type="button" className="tile-enlarge" onClick={onEnlarge}>
              {t.enlarge}
            </button>
          )}
        </>
      ) : (
        <div className="tile-avatar">{peer.displayName.slice(0, 1).toUpperCase()}</div>
      )}
      <div className="tile-name">
        <span className="tile-name-text">{peer.displayName}</span>
        {peer.muted && <span className="muted-badge">{t.mutedBadge}</span>}
        <SignalBars state={signal} />
      </div>
    </div>
  );
}
