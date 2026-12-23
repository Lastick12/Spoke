import { mediaRoom } from './network/media';
import React, { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  LocalAudioTrack,
  LocalVideoTrack,
  RemoteParticipant,
  RemoteTrackPublication,
  Room,
  RoomEvent,
  Track,
  ConnectionState,
  DisconnectReason,
  VideoQuality,
  VideoPreset,
} from 'livekit-client';
import {
  Volume2,
  VolumeX,
  Mic,
  MicOff,
  Headphones,
  HeadphoneOff,
  MonitorUp,
  MonitorOff,
  PhoneOff,
  Settings,
  LogOut,
  Plus,
  Trash2,
  Wifi,
  Tv,
  LockKeyhole,
  Crown,
  Check,
  Download,
  Loader2,
  PanelLeftClose,
  PanelLeftOpen,
  RefreshCw,
  ShieldCheck,
  X,
} from 'lucide-react';
import './components/management.css';
import { ConnectScreen } from './components/ConnectScreen';
import {Members,badgeColor,roleColorStyle,RoomAccess} from './components/Roles';
import {Dialog} from './components/Dialog';
import {DevicePicker} from './components/DevicePicker';
import {FloatingMenu} from './components/FloatingMenu';
import { Avatar } from './components/Avatar';
import {Folder, MessageSquare, Pencil, SlidersHorizontal, AudioLines,Users,UserRoundPlus,ChevronDown} from 'lucide-react';
import { QuickSearch } from './components/QuickSearch';
import { SignalScene } from './components/SignalScene';
import { matchesEntry, ServerRail, useServerLibrary } from './components/ServerRail';
import { Actions, canModerate } from './components/moderationActions';
import { MicPipeline, type ActiveDenoiserStatus } from './audio/micPipeline';
import { NativeLoopbackAudio } from './audio/loopbackPlayer';
import { RemoteAudioManager } from './audio/remoteAudioManager';
import { playCue, setCustomSounds, setDoNotDisturb, setSoundsEnabled } from './audio/sounds';

const ScreenShareModal = lazy(() => import('./components/ScreenShareModal').then(m => ({ default: m.ScreenShareModal })));
const Management = lazy(() => import('./components/Management').then(m => ({ default: m.Management })));
const SettingsModal = lazy(() => import('./components/SettingsModal').then(m => ({ default: m.SettingsModal })));
const StreamViewer = lazy(() => import('./components/StreamViewer').then(m => ({ default: m.StreamViewer })));
const ProfileCard = lazy(() => import('./components/ProfileCard').then(m => ({ default: m.ProfileCard })));
const RoomChat = lazy(() => import('./components/RoomChat').then(m => ({ default: m.RoomChat })));
import { collectPeerStats, hasActiveMedia, setTransportMode } from './network/transportPatch';
import { asWebSocket, fallbackServers, getRelay, login, post, savedLogin, ServerError, type Login } from './network/endpoints';
import { rtcOptions } from './network/checkVoice';
import { retryDelay, routeLabel, routesFor, shouldRetryVoice } from './network/policy';
import { createLobby, useLobby, useProfileSync, type Lobby } from './network/useLobby';
import { fieldsFor, profileKey } from './profiles';
import { belongsTo, railKeys, sameServer, savedKey, type ServerEntry } from './servers';
import { appearanceForBrightness } from './appearance';
import {
  buildInviteString,
  DEFAULT_SETTINGS,
  loadUserSettings,
  parseInviteString,
  pickAvatarColorForIdentity,
  saveUserSettings,
} from './settings';
import type {
  NetDiagnostics,
  ParticipantPresence,
  RoomInfo,
  HostStatus,
  StreamQualityMode,
  UpdateManifest,
  UpdateSource,
  UserSettings,
} from './types';

interface AvailableStream {
  identity: string;
  name: string;
  isLocal: boolean;
  videoPub?: RemoteTrackPublication;
  audioPub?: RemoteTrackPublication;
  localVideoTrack?: LocalVideoTrack;
}

export const App: React.FC = () => {
  const [settingsLoaded, setSettingsLoaded] = useState(false);
  const [settings, setSettings] = useState<UserSettings>(DEFAULT_SETTINGS);
  const settingsRef = useRef<UserSettings>(DEFAULT_SETTINGS);

  const [view, setView] = useState<Lobby | null>(null);
  const [call, setCall] = useState<Lobby | null>(null);
  const callRef = useRef<Lobby | null>(null);
  const session = view?.login.session ?? null;
  const audioSession = call?.login.session ?? session;
  const here = !!call && call === view;
  const lobby = useLobby(view);
  const background = useLobby(call && !here ? call : null);
  const audioLobby = call && !here ? background : lobby;
  const { rooms, onlineCount, connected: lobbyConnected, problem: lobbyProblem, offlineAt, users,
    badges, ownerStyle, serverName: liveName, serverIcon } = lobby;
  const { limits, move, restart, connected: audioConnected, problem: audioProblem } = audioLobby;
  const visibleProfile = fieldsFor(settings, session ? profileKey(session) : undefined);
  const audioProfile = fieldsFor(settings, audioSession ? profileKey(audioSession) : undefined);
  const limitsRef = useRef(limits);
  limitsRef.current = limits;
  const assignCall = useCallback((target: Lobby | null) => {
    callRef.current = target;
    limitsRef.current = target?.snapshot().limits ?? { mic: false, screen: false };
    setCall(target);
  }, []);
  useProfileSync(view, call, settings);
  useEffect(() => {
    const urls = new Set([session?.baseUrl, audioSession?.baseUrl]);
    void window.vcAPI?.retainEndpoints([...urls].filter((url): url is string => !!url));
  }, [session, audioSession]);
  useEffect(() => { setDoNotDisturb(audioProfile.profileStatus === 'dnd'); }, [audioProfile.profileStatus]);
  const [hubOpen, setHubOpen] = useState(false);
  const [hubAddOpen, setHubAddOpen] = useState(false);
  const [networkTab, setNetworkTab] = useState(false);
  const [notice, setNotice] = useState('');
  const [joinStep, setJoinStep] = useState('');
  const [failedAttempts, setFailedAttempts] = useState(0);
  const [failedAt, setFailedAt] = useState<number | null>(null);
  const attemptRef = useRef<AbortController | null>(null);
  const preferTcpRef = useRef(false);
  const backupStarted = useRef(false);
  const lastSwitchRef = useRef(0);

  const [activeRoomId, setActiveRoomId] = useState<string | null>(null);
  const [joiningRoomId, setJoiningRoomId] = useState<string | null>(null);
  const [voiceConnState, setVoiceConnState] = useState<NetDiagnostics['connectionState']>('disconnected');
  const [voiceError, setVoiceError] = useState<string | null>(null);

  const [muted, setMuted] = useState(false);
  const [deafened, setDeafened] = useState(false);
  const [pttPressed, setPttPressed] = useState(false);
  const [isStreaming, setIsStreaming] = useState(false);

  const [micLevel, setMicLevel] = useState(0);
  const [localSpeaking, setLocalSpeaking] = useState(false);
  const [remoteSpeakingMap, setRemoteSpeakingMap] = useState<Record<string, boolean>>({});
  const [activeDenoiser, setActiveDenoiser] = useState<ActiveDenoiserStatus>('gtcrn');
  const [micTestEnabled, setMicTestEnabled] = useState(false);
  const [micTestError, setMicTestError] = useState<string | null>(null);
  const [allowAutoConnectNow, setAllowAutoConnectNow] = useState(true);
  const [udpLossWarning, setUdpLossWarning] = useState<number | null>(null);

  const [availableStreams, setAvailableStreams] = useState<AvailableStream[]>([]);
  const [watchedIdentities, setWatchedIdentities] = useState<string[]>([]);
  const [watchedTracksMap, setWatchedTracksMap] = useState<Record<string, Track | null>>({});
  const [profile,openProfile]=useState<string>();
  const [selfPopoverOpen, setSelfPopoverOpen] = useState(false);
  const [collapsed,fold]=useState<string[]>(()=>JSON.parse(localStorage.getItem('foldedChannels')||'[]'));
  const [editing,editRoom]=useState<{room:RoomInfo;rename:boolean;category?:boolean}|null>(null);
  const [deleting,askDelete]=useState<RoomInfo|null>(null);
  const [removing,setRemoving]=useState(false);
  const [query,search]=useState('');
  const [menu,showMenu]=useState(false);
  useEffect(()=>{
    const close=()=>showMenu(false);
    const key=(e:KeyboardEvent)=>{if(e.key==='Escape')close()};
    window.addEventListener('click',close);window.addEventListener('keydown',key);
    return ()=>{window.removeEventListener('click',close);window.removeEventListener('keydown',key)};
  },[]);
  const [roomMenu,setRoomMenu]=useState<{r?:RoomInfo;x:number;y:number}|null>(null);
  const [membersOpen,showMembers]=useState(()=>localStorage.getItem('members')!=='hide');
  const [chatOpen, setChatOpen] = useState(false);
  const [streamQualities, setStreamQualities] = useState<Record<string, StreamQualityMode>>({});
  const streamQualitiesRef = useRef<Record<string, StreamQualityMode>>({});
  const shareAdaptiveRef = useRef<{ baseBps: number; throttled: boolean; highLoss: number; lowLoss: number }>({
    baseBps: 0, throttled: false, highLoss: 0, lowLoss: 0,
  });
  const [dragging,setDragging]=useState<{kind:'room';id:string}|{kind:'category';name:string}|ParticipantPresence|null>(null);
  const [management, setManagement] = useState<{tab?:number;room?:string;remove?:RoomInfo; ban?: ParticipantPresence } | null>(null);
  const [inviteCopied, setInviteCopied] = useState(false);
  const [toasts, setToasts] = useState<{ id: number; text: string; tone: 'info' | 'success' | 'error' }[]>([]);
  const toastSeqRef = useRef(0);
  const pushToast = useCallback((text: string, tone: 'info' | 'success' | 'error' = 'info') => {
    const id = ++toastSeqRef.current;
    setToasts(prev => [...prev.slice(-2), { id, text, tone }]);
    window.setTimeout(() => {
      setToasts(prev => prev.filter(item => item.id !== id));
    }, 3400);
  }, []);

  const [showShareModal, setShowShareModal] = useState(false);
  const [showSettingsModal, setShowSettingsModal] = useState(false);
  const showSettingsModalRef = useRef(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [roomsCollapsed, setRoomsCollapsed] = useState(false);
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    participant: ParticipantPresence;
  } | null>(null);
  const [addingRoom, setAddingRoom] = useState(false);
  const [newRoomName, setNewRoomName] = useState('');
  const [availableUpdate, setAvailableUpdate] = useState<{ manifest: UpdateManifest; source: UpdateSource } | null>(null);
  const [updatingApp, setUpdatingApp] = useState(false);
  const [updateError, setUpdateError] = useState<string | null>(null);
  const [checkingUpdates, setCheckingUpdates] = useState(false);
  const [updateCheckStatus, setUpdateCheckStatus] = useState<string | null>(null);

  useEffect(() => {
    showSettingsModalRef.current = showSettingsModal;
  }, [showSettingsModal]);

  const [netStats, setNetStats] = useState<NetDiagnostics>({
    rttMs: null,
    packetLossPct: null,
    protocol: '—',
    videoBitrateKbps: null,
    connectionState: 'disconnected',
  });

  const lkRoomRef = useRef<Room | null>(null);
  const micPipelineRef = useRef<MicPipeline>(new MicPipeline());
  const nativeLoopbackRef = useRef<NativeLoopbackAudio>(new NativeLoopbackAudio());
  const publishedMicRef = useRef<LocalAudioTrack | null>(null);
  const activeRoomBitrateRef = useRef<number>(96);
  const publishedBitrateRef = useRef<number>(0);
  const publishedShareVideoRef = useRef<LocalVideoTrack | null>(null);
  const publishedShareAudioRef = useRef<LocalAudioTrack | null>(null);
  const remoteAudioRef = useRef<RemoteAudioManager>(new RemoteAudioManager());

  const activeRoomIdRef = useRef<string | null>(null);
  const desiredRoomIdRef = useRef<string | null>(null);
  const manualLeaveRef = useRef(false);
  const mutedRef = useRef(false);
  const deafenedRef = useRef(false);
  const streamingRef = useRef(false);
  const streamTitleRef = useRef<string | null>(null);
  const activeShareCodecRef = useRef<UserSettings['sharePreset']['codec'] | null>(null);
  const speakingRef = useRef(false);
  const watchedIdsRef = useRef<Set<string>>(new Set());
  const streamEndGraceTimersRef = useRef<Map<string, number>>(new Map());
  const udpHighLossStreakRef = useRef(0);
  const prevTransportRef = useRef<UserSettings['transportMode']>('auto');

  useEffect(() => {
    settingsRef.current = settings;
  }, [settings]);

  useEffect(() => {
    const root = document.documentElement;
    const appearance = appearanceForBrightness(settings.themeBrightness);
    root.dataset.theme = appearance.theme;
    root.dataset.colorScheme = appearance.mode;
    root.style.colorScheme = appearance.mode;
    for (const [name, value] of Object.entries(appearance.colors)) root.style.setProperty(name, value);
    root.style.setProperty('--background-opacity', `${100 - settings.backgroundVisibility}%`);
    root.style.setProperty('--background-panel-opacity', `${Math.min(100, 105 - settings.backgroundVisibility)}%`);
    root.dataset.density = settings.density;
    root.style.setProperty('--accent', settings.accentColor);
    root.style.setProperty('--accent-hover', `color-mix(in srgb, ${settings.accentColor} 84%, black)`);
  }, [settings.themeBrightness, settings.backgroundVisibility, settings.density, settings.accentColor]);

  useEffect(() => {
    activeRoomIdRef.current = activeRoomId;
  }, [activeRoomId]);

  useEffect(() => {
    watchedIdsRef.current = new Set(watchedIdentities);
  }, [watchedIdentities]);

  useEffect(() => {
    void loadUserSettings().then((loaded) => {
      setSettings(loaded);
      settingsRef.current = loaded;
      prevTransportRef.current = loaded.transportMode;
      setTransportMode(loaded.transportMode);
      setSoundsEnabled(loaded.soundEffects);
      setDoNotDisturb(loaded.profileStatus === 'dnd');
      setCustomSounds(loaded.notificationSounds);
      void remoteAudioRef.current.setOutputDevice(loaded.outputDeviceId);
      setSettingsLoaded(true);
    });
  }, []);

  const updateSettings = useCallback((patch: Partial<UserSettings>) => {
    setSettings((prev) => {
      const next: UserSettings = { ...prev, ...patch };
      settingsRef.current = next;
      void saveUserSettings(next);
      if (patch.transportMode !== undefined) {
        setTransportMode(patch.transportMode);
      }
      if (patch.soundEffects !== undefined) {
        setSoundsEnabled(patch.soundEffects);
      }
      if (patch.notificationSounds !== undefined) setCustomSounds(patch.notificationSounds);
      if (patch.outputDeviceId !== undefined) {
        void remoteAudioRef.current.setOutputDevice(patch.outputDeviceId);
        micPipelineRef.current.updateControls({ outputDeviceId: patch.outputDeviceId });
      }
      if (
        patch.inputMode !== undefined ||
        patch.vadThreshold !== undefined ||
        patch.inputGainPct !== undefined ||
        patch.highPassEnabled !== undefined ||
        patch.compressorEnabled !== undefined ||
        patch.clarityEqEnabled !== undefined
      ) {
        micPipelineRef.current.updateControls({
          inputMode: next.inputMode,
          vadThreshold: next.vadThreshold,
          inputGainPct: next.inputGainPct,
          highPassEnabled: next.highPassEnabled,
          compressorEnabled: next.compressorEnabled,
          clarityEqEnabled: next.clarityEqEnabled,
        });
      }
      return next;
    });
  }, []);

  // Send presence state to coordinator WS
  const sendPresence = useCallback(
    (
      overrides?: Partial<{
        roomId: string | null;
        muted: boolean;
        deafened: boolean;
        streaming: boolean;
        streamTitle: string | null;
        speaking: boolean;
      }>,
    ) => {
      const owner = callRef.current;
      const ws = owner?.socket;
      if (!owner || !ws || ws.readyState !== WebSocket.OPEN) return;
      const profile = fieldsFor(settingsRef.current, profileKey(owner.login.session));
      ws.send(
        JSON.stringify({
          type: 'presence',
          name: profile.displayName,
          avatarColor: profile.avatarColor,
          roomId: overrides?.roomId !== undefined ? overrides.roomId : activeRoomIdRef.current,
          muted: overrides?.muted !== undefined ? overrides.muted : mutedRef.current,
          deafened: overrides?.deafened !== undefined ? overrides.deafened : deafenedRef.current,
          streaming: overrides?.streaming !== undefined ? overrides.streaming : streamingRef.current,
          streamTitle: overrides?.streamTitle !== undefined ? overrides.streamTitle : streamTitleRef.current,
          speaking: overrides?.speaking !== undefined ? overrides.speaking : speakingRef.current,
        }),
      );
    },
    [],
  );

  // Check server for client patch updates upon connecting & every 10 minutes
  useEffect(() => {
    setAvailableUpdate(null);
    setUpdateError(null);
    if (!session || !session.baseUrl.startsWith('https://') || !window.vcAPI?.getLocalBuildInfo) return;
    let cancelled = false;

    const offerUpdate = (manifest: UpdateManifest, source: UpdateSource) => {
      setAvailableUpdate(prev => (!prev || manifest.buildId > prev.manifest.buildId ? { manifest, source } : prev));
    };

    const checkUpdate = async () => {
      try {
        const localInfo = await window.vcAPI!.getLocalBuildInfo();
        const res = await fetch(`${session.baseUrl}/api/update/manifest`, {
          headers: { 'X-VC-Password': session.password },
          redirect: 'error',
          signal: AbortSignal.timeout(5000),
        });
        if (!res.ok) return;
        const data = (await res.json()) as { ok?: boolean; available?: boolean; manifest?: UpdateManifest };
        if (
          !cancelled &&
          data.ok &&
          data.available &&
          data.manifest?.buildId &&
          localInfo.isPackaged &&
          data.manifest.signature &&
          await window.vcAPI!.verifyUpdate(data.manifest) &&
          !cancelled &&
          data.manifest.buildId > localInfo.buildId
        ) {
          offerUpdate(data.manifest, 'server');
        }
      } catch {
        // ignore update check failure
      }
    };

    void checkUpdate();
    const timer = window.setInterval(() => void checkUpdate(), 10 * 60 * 1000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [session]);

  const checkGithubUpdates = useCallback(async (manual = false) => {
    if (!window.vcAPI?.checkGithubUpdate) return;
    if (manual) {
      setCheckingUpdates(true);
      setUpdateCheckStatus(null);
      setUpdateError(null);
    }
    try {
      const res = await window.vcAPI.checkGithubUpdate();
      if (res.ok && res.available && res.manifest) {
        setAvailableUpdate(prev => (!prev || res.manifest!.buildId > prev.manifest.buildId ? { manifest: res.manifest!, source: 'github' } : prev));
        if (manual) setUpdateCheckStatus(`Доступно обновление Spoke ${res.manifest.version}`);
      } else if (manual) {
        setUpdateCheckStatus(res.ok ? `Установлена актуальная версия${res.latestVersion ? ` (${res.latestVersion})` : ''}` : (res.error || 'Не удалось проверить обновления'));
      }
    } catch {
      if (manual) setUpdateCheckStatus('Не удалось проверить обновления');
    } finally {
      if (manual) setCheckingUpdates(false);
    }
  }, []);

  useEffect(() => {
    if (!settingsLoaded || !settings.checkGithubUpdates || !window.vcAPI?.checkGithubUpdate) return;
    const startup = window.setTimeout(() => void checkGithubUpdates(false), 3000);
    const periodic = window.setInterval(() => void checkGithubUpdates(false), 6 * 60 * 60 * 1000);
    return () => {
      clearTimeout(startup);
      clearInterval(periodic);
    };
  }, [settingsLoaded, settings.checkGithubUpdates, checkGithubUpdates]);

  const handleApplyUpdate = useCallback(async () => {
    if (!availableUpdate || !window.vcAPI?.applyUpdate) return;
    if (availableUpdate.source === 'server' && !session) return;
    setUpdatingApp(true);
    setUpdateError(null);
    const res = await window.vcAPI.applyUpdate(
      availableUpdate.source === 'github'
        ? { source: 'github', manifest: availableUpdate.manifest }
        : {
            source: 'server',
            packageUrl: `${session!.baseUrl}/api/update/package`,
            password: session!.password,
            manifest: availableUpdate.manifest,
          },
    );
    if (!res.ok) {
      setUpdatingApp(false);
      setUpdateError(res.error || 'Не удалось установить обновление');
    }
  }, [session, availableUpdate]);

  const announce = useCallback((ws: WebSocket, login: Login) => {
    if (callRef.current?.login === login) return sendPresence();
    const profile = fieldsFor(settingsRef.current, profileKey(login.session));
    ws.send(JSON.stringify({ type: 'presence', name: profile.displayName, avatarColor: profile.avatarColor }));
  }, [sendPresence]);

  // Close participant context menu on outside click or Escape
  useEffect(() => {
    if (!contextMenu&&!roomMenu) return;
    const onClose = () => {setContextMenu(null);setRoomMenu(null)};
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('click', onClose);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('click', onClose);
      window.removeEventListener('keydown', onKey);
    };
  }, [contextMenu,roomMenu]);

  useEffect(() => {
    if (!settingsLoaded || !window.vcAPI) return;
    void window.vcAPI.setAutostart(settings.launchAtStartup);
  }, [settingsLoaded, settings.launchAtStartup]);

  useEffect(() => {
    if (!settingsLoaded || !window.vcAPI) return;
    void window.vcAPI.updateHotkeys({
      mute: settings.muteHotkey,
      deafen: settings.deafenHotkey,
      ptt: settings.pttKey,
      inputMode: settings.inputMode,
    });
  }, [settingsLoaded, settings.muteHotkey, settings.deafenHotkey, settings.pttKey, settings.inputMode]);

  const toggleMute = useCallback(() => {
    if (limitsRef.current.mic) return;
    setMuted((prev) => {
      const next = !prev;
      mutedRef.current = next;
      // If unmuting while deafened, also undeafen
      if (!next && deafenedRef.current) {
        deafenedRef.current = false;
        setDeafened(false);
        remoteAudioRef.current.setDeafened(false);
      }
      micPipelineRef.current.updateControls({ muted: next });
      playCue(next ? 'mute' : 'unmute');
      sendPresence({ muted: next, deafened: deafenedRef.current });
      return next;
    });
  }, [sendPresence]);

  const toggleDeafen = useCallback(() => {
    setDeafened((prev) => {
      const next = !prev;
      deafenedRef.current = next;
      remoteAudioRef.current.setDeafened(next);
      if (next && !mutedRef.current) {
        mutedRef.current = true;
        setMuted(true);
        micPipelineRef.current.updateControls({ muted: true });
      } else if (!next && mutedRef.current && !limitsRef.current.mic) {
        mutedRef.current = false;
        setMuted(false);
        micPipelineRef.current.updateControls({ muted: false });
      }
      playCue(next ? 'deafen' : 'undeafen');
      sendPresence({ muted: mutedRef.current, deafened: next });
      return next;
    });
  }, [sendPresence]);

  // Listen to Electron global hotkeys (Mute / Deafen / PTT)
  useEffect(() => {
    if (!window.vcAPI) return;
    const unsubMute = window.vcAPI.onToggleMute(() => toggleMute());
    const unsubDeafen = window.vcAPI.onToggleDeafen(() => toggleDeafen());
    const unsubPtt = window.vcAPI.onPttState((pressed) => {
      setPttPressed(pressed);
      micPipelineRef.current.updateControls({ pttPressed: pressed });
    });
    return () => {
      unsubMute();
      unsubDeafen();
      unsubPtt();
    };
  }, [toggleMute, toggleDeafen]);

  // Rebuild available streams list from current LiveKit room
  const refreshAvailableStreams = useCallback((room: Room | null) => {
    if (!room) {
      setAvailableStreams([]);
      return;
    }
    const list: AvailableStream[] = [];

    if (publishedShareVideoRef.current) {
      list.push({
        identity: settingsRef.current.identity,
        name: fieldsFor(settingsRef.current, callRef.current ? profileKey(callRef.current.login.session) : undefined).displayName,
        isLocal: true,
        localVideoTrack: publishedShareVideoRef.current,
      });
    }

    for (const participant of room.remoteParticipants.values()) {
      let videoPub: RemoteTrackPublication | undefined;
      let audioPub: RemoteTrackPublication | undefined;
      for (const pub of participant.trackPublications.values()) {
        if (pub.source === Track.Source.ScreenShare) videoPub = pub;
        if (pub.source === Track.Source.ScreenShareAudio) audioPub = pub;
      }
      if (videoPub) {
        list.push({
          identity: participant.identity,
          name: participant.name || participant.identity,
          isLocal: false,
          videoPub,
          audioPub,
        });
      }
    }

    setAvailableStreams(list);

    // Prune watched streams that have ended
    const validSet = new Set(list.map((s) => s.identity));
    setWatchedIdentities((prev) => {
      const filtered = prev.filter((id) => validSet.has(id));
      if (filtered.length === prev.length) return prev;
      watchedIdsRef.current = new Set(filtered);
      return filtered;
    });
    setWatchedTracksMap((prev) => {
      let changed = false;
      const next: Record<string, Track | null> = {};
      for (const [k, v] of Object.entries(prev)) {
        if (validSet.has(k)) next[k] = v;
        else changed = true;
      }
      return changed ? next : prev;
    });
  }, []);

  const stopScreenShare = useCallback(async () => {
    await nativeLoopbackRef.current.stop();
    const room = lkRoomRef.current;
    const vTrack = publishedShareVideoRef.current;
    const aTrack = publishedShareAudioRef.current;
    publishedShareVideoRef.current = null;
    publishedShareAudioRef.current = null;

    if (room && vTrack) {
      try {
        await room.localParticipant.unpublishTrack(vTrack, true);
      } catch {
        vTrack.stop();
      }
    } else {
      vTrack?.stop();
    }

    if (room && aTrack) {
      try {
        await room.localParticipant.unpublishTrack(aTrack, true);
      } catch {
        aTrack.stop();
      }
    } else {
      aTrack?.stop();
    }

    streamingRef.current = false;
    streamTitleRef.current = null;
    activeShareCodecRef.current = null;
    setIsStreaming(false);
    const myId = settingsRef.current.identity;
    if (watchedIdsRef.current.has(myId)) {
      setWatchedIdentities((prev) => prev.filter((id) => id !== myId));
      setWatchedTracksMap((prev) => {
        const copy = { ...prev };
        delete copy[myId];
        return copy;
      });
    }
    refreshAvailableStreams(room);
    sendPresence({ streaming: false, streamTitle: null });
  }, [refreshAvailableStreams, sendPresence]);

  const leaveVoiceRoom = useCallback(
    async (silent = false, keepDesiredRoom = false) => {
      if (!keepDesiredRoom) {
        manualLeaveRef.current = true;
        desiredRoomIdRef.current = null;
        attemptRef.current?.abort();
        setFailedAttempts(0);
        setFailedAt(null);
        setVoiceError(null);
        setJoinStep('');
        preferTcpRef.current = false;
      }
      setShowShareModal(false);
      await stopScreenShare();

      const room = lkRoomRef.current;
      lkRoomRef.current = null;

      if (publishedMicRef.current) {
        try {
          publishedMicRef.current.stop();
        } catch {
          // ignore
        }
        publishedMicRef.current = null;
      }
      micPipelineRef.current.stop();
      remoteAudioRef.current.disposeAll();

      if (room) {
        try {
          await room.disconnect();
        } catch {
          // ignore
        }
      }

      for (const t of streamEndGraceTimersRef.current.values()) {
        clearTimeout(t);
      }
      streamEndGraceTimersRef.current.clear();
      activeRoomIdRef.current = null;
      speakingRef.current = false;
      setActiveRoomId(null);
      setLocalSpeaking(false);
      setMicLevel(0);
      setRemoteSpeakingMap({});
      setAvailableStreams([]);
      watchedIdsRef.current = new Set();
      setWatchedIdentities([]);
      setWatchedTracksMap({});
      setVoiceConnState('disconnected');
      setNetStats({
        rttMs: null,
        packetLossPct: null,
        protocol: '—',
        videoBitrateKbps: null,
        connectionState: 'disconnected',
      });
      sendPresence({ roomId: null, streaming: false, speaking: false });
      if (!keepDesiredRoom) assignCall(null);
      if (!silent) playCue('leave');
    },
    [stopScreenShare, sendPresence, assignCall],
  );

  useEffect(() => {
    if (lobbyProblem) { setManagement(null); openProfile(undefined); setSelfPopoverOpen(false); }
  }, [lobbyProblem]);
  useEffect(() => {
    if (!call || !audioProblem) return;
    if (!here) setNotice(call.login.session.serverName + ' · ' + audioProblem);
    void leaveVoiceRoom(true);
  }, [call, audioProblem, leaveVoiceRoom]);

  // Start / restart processed mic pipeline and publish into active LiveKit room
  const publishProcessedMic = useCallback(
    async (room: Room) => {
      const cfg = settingsRef.current;
      if (limitsRef.current.mic) return;
      const prevTrack = publishedMicRef.current;
      if (prevTrack) {
        try {
          await room.localParticipant.unpublishTrack(prevTrack, true);
        } catch {
          // ignore
        }
        publishedMicRef.current = null;
      }

      const { track: rawProcessedTrack, activeDenoiser: activeEngine } = await micPipelineRef.current.start({
        deviceId: cfg.inputDeviceId,
        outputDeviceId: cfg.outputDeviceId,
        denoiser: cfg.denoiser,
        inputGainPct: cfg.inputGainPct,
        highPassEnabled: cfg.highPassEnabled,
        compressorEnabled: cfg.compressorEnabled,
        clarityEqEnabled: cfg.clarityEqEnabled,
        echoCancellation: cfg.echoCancellation,
        autoGainControl: cfg.autoGainControl,
        inputMode: cfg.inputMode,
        vadThreshold: cfg.vadThreshold,
        onLevel: (lvl, spk) => {
          // Only trigger React state updates for mic meter when Settings modal is open (avoids 33 full-app re-renders/sec during 60fps streams)
          if (showSettingsModalRef.current) {
            setMicLevel(lvl);
          }
          if (speakingRef.current !== spk) {
            speakingRef.current = spk;
            setLocalSpeaking(spk);
            sendPresence({ speaking: spk });
          }
        },
      });

      if (lkRoomRef.current !== room || manualLeaveRef.current || limitsRef.current.mic) {
        rawProcessedTrack.stop();
        micPipelineRef.current.stop();
        return;
      }
      setActiveDenoiser(activeEngine);
      micPipelineRef.current.updateControls({
        muted: mutedRef.current,
        pttPressed,
        monitorEnabled: micTestEnabled,
      });

      const localAudio = new LocalAudioTrack(rawProcessedTrack, undefined, false);
      publishedMicRef.current = localAudio;
      const targetBitrate = cfg.voiceOnly ? 24_000 : (activeRoomBitrateRef.current || 96) * 1000;
      publishedBitrateRef.current = targetBitrate;

      await room.localParticipant.publishTrack(localAudio, {
        source: Track.Source.Microphone,
        dtx: cfg.voiceOnly,
        red: cfg.voiceOnly,
        audioPreset: { maxBitrate: targetBitrate },
      });
    },
    [micTestEnabled, pttPressed, sendPresence],
  );

  const startStandaloneMicPreview = useCallback(async () => {
    const cfg = settingsRef.current;
    setMicTestError(null);
    try {
      const { activeDenoiser: activeEngine } = await micPipelineRef.current.start({
        deviceId: cfg.inputDeviceId,
        outputDeviceId: cfg.outputDeviceId,
        denoiser: cfg.denoiser,
        inputGainPct: cfg.inputGainPct,
        highPassEnabled: cfg.highPassEnabled,
        compressorEnabled: cfg.compressorEnabled,
        clarityEqEnabled: cfg.clarityEqEnabled,
        echoCancellation: cfg.echoCancellation,
        autoGainControl: cfg.autoGainControl,
        inputMode: cfg.inputMode,
        vadThreshold: cfg.vadThreshold,
        onLevel: (lvl) => {
          setMicLevel(lvl);
        },
      });
      setActiveDenoiser(activeEngine);
      micPipelineRef.current.updateControls({ monitorEnabled: true, muted: false });
    } catch (err) {
      setMicTestEnabled(false);
      setMicTestError(
        settingsRef.current.devMode && err instanceof Error ? `Не удалось открыть микрофон: ${err.message}` : 'Микрофон недоступен',
      );
    }
  }, []);

  // Re-initialize mic pipeline live if device/denoiser/AEC/AGC changes while in voice OR during standalone mic test
  useEffect(() => {
    const room = lkRoomRef.current;
    if (room && room.state === ConnectionState.Connected) {
      void publishProcessedMic(room).catch((err) => {
        console.error('[Mic] Failed to restart pipeline:', err);
      });
      return;
    }
    if (micTestEnabled) {
      void startStandaloneMicPreview();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings.inputDeviceId, settings.denoiser, settings.echoCancellation, settings.autoGainControl, settings.voiceOnly]);

  const handleToggleMicTest = useCallback(
    (enabled: boolean) => {
      setMicTestEnabled(enabled);
      setMicTestError(null);
      const inVoice = Boolean(lkRoomRef.current && lkRoomRef.current.state === ConnectionState.Connected);

      if (inVoice) {
        micPipelineRef.current.updateControls({ monitorEnabled: enabled });
        return;
      }

      if (enabled) {
        void startStandaloneMicPreview();
      } else {
        micPipelineRef.current.stop();
        setMicLevel(0);
      }
    },
    [startStandaloneMicPreview],
  );

  // Auto-recover microphone and output devices when USB/Bluetooth headsets are plugged/unplugged
  useEffect(() => {
    if (!navigator.mediaDevices?.addEventListener) return;
    let debounceTimer: number | null = null;
    const onDeviceChange = () => {
      if (debounceTimer !== null) clearTimeout(debounceTimer);
      debounceTimer = window.setTimeout(() => {
        void remoteAudioRef.current.setOutputDevice(settingsRef.current.outputDeviceId);
        micPipelineRef.current.updateControls({ outputDeviceId: settingsRef.current.outputDeviceId });
        remoteAudioRef.current.ensureAllPlaying();

        const room = lkRoomRef.current;
        if (room && room.state === ConnectionState.Connected) {
          const micEnded = publishedMicRef.current?.mediaStreamTrack?.readyState === 'ended';
          if (micEnded || settingsRef.current.inputDeviceId === 'default') {
            void publishProcessedMic(room).catch((err) => {
              console.warn('[DeviceChange] Mic re-acquire failed:', err);
            });
          }
        }
      }, 700);
    };
    navigator.mediaDevices.addEventListener('devicechange', onDeviceChange);
    return () => {
      if (debounceTimer !== null) clearTimeout(debounceTimer);
      navigator.mediaDevices.removeEventListener('devicechange', onDeviceChange);
    };
  }, [publishProcessedMic]);

  const trackRoom = useCallback((room: Room) => {
    const applyTrackSubscription = (pub: RemoteTrackPublication, participant: RemoteParticipant) => {
      if (pub.source === Track.Source.Microphone) {
        pub.setSubscribed(true);
        return;
      }
      if (
        !settingsRef.current.voiceOnly &&
        (pub.source === Track.Source.ScreenShare || pub.source === Track.Source.ScreenShareAudio) &&
        watchedIdsRef.current.has(participant.identity)
      ) {
        pub.setSubscribed(true);
        return;
      }
      // Keep ScreenShare & ScreenShareAudio unsubscribed until user clicks "Смотреть"
      pub.setSubscribed(false);
    };

    room.on(RoomEvent.ConnectionStateChanged, (state) => {
      if (lkRoomRef.current !== room) return;
      if (state === ConnectionState.Connected) setVoiceConnState('connected');
      else if (state === ConnectionState.Reconnecting || state === ConnectionState.SignalReconnecting) {
        setVoiceConnState('reconnecting');
      } else if (state === ConnectionState.Connecting) setVoiceConnState('connecting');
      else setVoiceConnState('disconnected');
    });

    room.on(RoomEvent.Reconnected, () => {
      if (lkRoomRef.current !== room) return;
      for (const p of room.remoteParticipants.values()) {
        for (const pub of p.trackPublications.values()) applyTrackSubscription(pub, p);
      }
      remoteAudioRef.current.ensureAllPlaying();
      refreshAvailableStreams(room);
      sendPresence();
      setFailedAt(null);
      setFailedAttempts(0);
    });

    room.on(RoomEvent.Disconnected, reason => {
      if (lkRoomRef.current !== room || manualLeaveRef.current || attemptRef.current) return;
      if (reason === DisconnectReason.DUPLICATE_IDENTITY || reason === DisconnectReason.PARTICIPANT_REMOVED ||
          reason === DisconnectReason.ROOM_DELETED) {
        void leaveVoiceRoom(true);
        setVoiceError('Сеанс завершён сервером. Выберите комнату для нового входа.');
        return;
      }
      setFailedAt(prev => prev ?? Date.now());
      setVoiceConnState('reconnecting');
      sendPresence({ roomId: null, streaming: false, speaking: false });
    });

    room.on(RoomEvent.ParticipantConnected, () => {
      if (lkRoomRef.current !== room) return;
      playCue('join');
      refreshAvailableStreams(room);
    });

    room.on(RoomEvent.ParticipantDisconnected, (participant: RemoteParticipant) => {
      if (lkRoomRef.current !== room) return;
      playCue('leave');
      remoteAudioRef.current.detachByIdentity(participant.identity);
      refreshAvailableStreams(room);
    });

    room.on(RoomEvent.TrackPublished, (pub: RemoteTrackPublication, participant: RemoteParticipant) => {
      if (lkRoomRef.current !== room) return;
      if (pub.source === Track.Source.ScreenShare) {
        const pendingGrace = streamEndGraceTimersRef.current.get(participant.identity);
        if (pendingGrace !== undefined) {
          clearTimeout(pendingGrace);
          streamEndGraceTimersRef.current.delete(participant.identity);
        } else {
          playCue('stream');
        }
      }
      applyTrackSubscription(pub, participant);
      refreshAvailableStreams(room);
    });

    room.on(RoomEvent.TrackUnpublished, (pub: RemoteTrackPublication, participant: RemoteParticipant) => {
      if (lkRoomRef.current !== room) return;
      if (pub.kind === Track.Kind.Audio) {
        remoteAudioRef.current.detachTrack(pub.trackSid);
      }
      if (pub.source === Track.Source.ScreenShare && watchedIdsRef.current.has(participant.identity)) {
        // 2.5s grace window so switching window/codec by the streamer never kicks viewers out of the player
        const prevTimer = streamEndGraceTimersRef.current.get(participant.identity);
        if (prevTimer !== undefined) clearTimeout(prevTimer);
        const timer = window.setTimeout(() => {
          streamEndGraceTimersRef.current.delete(participant.identity);
          const stillHasShare = Array.from(participant.trackPublications.values()).some(
            (p) => p.source === Track.Source.ScreenShare,
          );
          if (!stillHasShare) {
            watchedIdsRef.current.delete(participant.identity);
            setWatchedIdentities((prev) => prev.filter((id) => id !== participant.identity));
            setWatchedTracksMap((prev) => {
              const copy = { ...prev };
              delete copy[participant.identity];
              return copy;
            });
          }
        }, 2500);
        streamEndGraceTimersRef.current.set(participant.identity, timer);
      }
      refreshAvailableStreams(room);
      remoteAudioRef.current.ensureAllPlaying();
    });

    room.on(RoomEvent.TrackSubscribed, (track, pub, participant) => {
      if (lkRoomRef.current !== room) return;
      if (settingsRef.current.voiceOnly && pub.source !== Track.Source.Microphone) {
        pub.setSubscribed(false);
        return;
      }
      if (track.kind === Track.Kind.Audio && track.mediaStreamTrack) {
        const isStreamAudio = pub.source === Track.Source.ScreenShareAudio;
        const vol = isStreamAudio
          ? (settingsRef.current.streamVolumes[participant.identity] ?? 100)
          : (settingsRef.current.userVolumes[participant.identity] ?? 100);
        remoteAudioRef.current.attachTrack(
          pub.trackSid,
          participant.identity,
          isStreamAudio ? 'stream' : 'voice',
          track.mediaStreamTrack,
          vol,
        );
      }
      if (
        track.kind === Track.Kind.Video &&
        pub.source === Track.Source.ScreenShare &&
        watchedIdsRef.current.has(participant.identity)
      ) {
        setWatchedTracksMap((prev) => ({ ...prev, [participant.identity]: track }));
      }
    });

    room.on(RoomEvent.TrackUnsubscribed, (track, pub, participant) => {
      if (lkRoomRef.current !== room) return;
      if (track.kind === Track.Kind.Audio) {
        remoteAudioRef.current.detachTrack(pub.trackSid);
        // Guard against race where user quickly re-opened the stream before previous unsubscribe settled
        if (!settingsRef.current.voiceOnly && pub.source === Track.Source.ScreenShareAudio && watchedIdsRef.current.has(participant.identity)) {
          pub.setSubscribed(true);
        }
      }
      if (
        track.kind === Track.Kind.Video &&
        pub.source === Track.Source.ScreenShare &&
        watchedIdsRef.current.has(participant.identity)
      ) {
        setWatchedTracksMap((prev) => ({ ...prev, [participant.identity]: null }));
      }
      // Ensure all remaining Microphone voice tracks keep playing smoothly after SDP renegotiation
      remoteAudioRef.current.ensureAllPlaying();
    });

    room.on(RoomEvent.ActiveSpeakersChanged, (speakers) => {
      if (lkRoomRef.current !== room) return;
      const map: Record<string, boolean> = {};
      for (const s of speakers) {
        map[s.identity] = true;
      }
      setRemoteSpeakingMap(map);
    });

    return applyTrackSubscription;
  }, [leaveVoiceRoom, refreshAvailableStreams, sendPresence]);

  const joinVoiceRoom = useCallback(
    async (roomId: string, forceRejoin = false) => {
      const target = forceRejoin ? callRef.current || view : view;
      if (!target || attemptRef.current || !target.snapshot().connected) return;
      const session = target.login.session;
      const crossServer = !!callRef.current && callRef.current !== target;
      if (!forceRejoin && !crossServer && activeRoomIdRef.current === roomId &&
          lkRoomRef.current?.state === ConnectionState.Connected) return;
      const attempt = new AbortController();
      const { signal } = attempt;
      // Same room IDs are common on different servers. Keep the current lobby,
      // microphone and retry target until the destination grants access.
      const switchingFrom = !forceRejoin && (crossServer ||
        (activeRoomIdRef.current !== roomId && lkRoomRef.current?.state === ConnectionState.Connected));
      let committed = !switchingFrom;
      if (committed) assignCall(target);
      attemptRef.current = attempt;
      if (!forceRejoin && !switchingFrom) {
        preferTcpRef.current = false;
        setFailedAttempts(0);
        setFailedAt(null);
      }
      manualLeaveRef.current = false;
      if (!switchingFrom) desiredRoomIdRef.current = roomId;
      setJoiningRoomId(roomId);
      setVoiceError(null);
      setUdpLossWarning(null);
      udpHighLossStreakRef.current = 0;
      try {
        if (!switchingFrom && lkRoomRef.current) await leaveVoiceRoom(true, true);
        signal.throwIfAborted();
        if (!switchingFrom) setVoiceConnState('connecting');
        setJoinStep('Запрашиваю доступ в комнату');
        const data = await post(session.baseUrl, '/api/token', {
          ticket:session.ticket,password: session.password, encryptedMedia: !!session.mediaKey, roomId,
          identity: settingsRef.current.identity, displayName: fieldsFor(settingsRef.current, profileKey(session)).displayName,
        }, signal);
        signal.throwIfAborted();
        const modern = session.protocolVersion >= 2;
        const turn = modern ? getRelay(data.turn) : null;
        const wsUrl = modern ? asWebSocket(session.baseUrl) : data.livekitUrl;
        if (!modern && (new URL(wsUrl).protocol !== 'ws:' ||
            new URL(wsUrl).hostname !== new URL(session.baseUrl).hostname)) {
          throw new ServerError(400, 'Голосовой сервер не совпадает с адресом подключения.');
        }
        if (switchingFrom) {
          if (!target.snapshot().connected || target.socket?.readyState !== WebSocket.OPEN) {
            throw new ServerError(403, 'Сервер отключился.');
          }
          desiredRoomIdRef.current = roomId;
          await leaveVoiceRoom(true, true);
          signal.throwIfAborted();
          committed = true;
          assignCall(target);
          preferTcpRef.current = false;
          setFailedAt(null);
          setFailedAttempts(0);
          setVoiceConnState('connecting');
        }
        const { transportMode } = settingsRef.current;
        const routes = routesFor(transportMode, turn, preferTcpRef.current);
        for (const route of routes) {
          signal.throwIfAborted();
          setJoinStep(settingsRef.current.devMode ? 'Подключаю голос · ' + routeLabel(route) : 'Подключаю голос…');
          const room = await mediaRoom(session.mediaKey, {
            adaptiveStream: true, dynacast: true,
            publishDefaults: { simulcast: true, backupCodec: false },
          });
          if (signal.aborted) { await room.disconnect(); return; }
          lkRoomRef.current = room;
          const subscribe = trackRoom(room);
          try {
            await room.connect(wsUrl, data.token, rtcOptions(route, turn));
            if (session.mediaKey && !room.localParticipant.isE2EEEnabled) throw new Error('Не удалось включить шифрование.');
          } catch (reason) {
            if (lkRoomRef.current === room) lkRoomRef.current = null;
            await room.disconnect().catch(() => undefined);
            signal.throwIfAborted();
            if (route === routes.at(-1)) throw reason;
            continue;
          }
          signal.throwIfAborted();
          for (const p of room.remoteParticipants.values()) {
            for (const pub of p.trackPublications.values()) subscribe(pub, p);
          }
          refreshAvailableStreams(room);
          setJoinStep('Подключаю микрофон');
          activeRoomBitrateRef.current = target.snapshot().rooms.find(r => r.id === roomId)?.bitrate || 96;
          try {
            await publishProcessedMic(room);
          } catch {
            if (!signal.aborted) setVoiceError('Режим прослушивания. Проверьте микрофон и доступ к нему в Windows.');
          }
          signal.throwIfAborted();
          if (room.state === ConnectionState.Disconnected) throw new Error('Голосовой сервер отключился.');
          activeRoomIdRef.current = roomId;
          setActiveRoomId(roomId);
          if (crossServer && !forceRejoin) {
            updateSettings({ serverAddress: session.savedAddress, lan: session.lan, mediaKey: session.mediaKey,
              password: session.password, fingerprint: session.fingerprint });
          }
          setVoiceConnState(room.state === ConnectionState.Connected ? 'connected' : 'reconnecting');
          setFailedAt(null);
          setFailedAttempts(0);
          setJoinStep('');
          playCue('join');
          sendPresence({ roomId, muted: mutedRef.current, deafened: deafenedRef.current, streaming: false });
          return;
        }
      } catch (err) {
        if (signal.aborted) return;
        if (!committed) {
          setJoinStep('');
          setVoiceError(err instanceof ServerError ? err.message : 'Не удалось перейти в другую комнату.');
          return;
        }
        if (lkRoomRef.current) await leaveVoiceRoom(true, true);
        if (signal.aborted) return;
        setJoinStep('');
        if (err instanceof ServerError && err.terminal) {
          desiredRoomIdRef.current = null;
          assignCall(null);
          setVoiceError(err.message);
          setVoiceConnState('disconnected');
          setFailedAt(null);
          setFailedAttempts(0);
        } else {
          setVoiceConnState('reconnecting');
          setFailedAt(prev => prev ?? Date.now());
          setFailedAttempts(n => n + 1);
          setVoiceError(err instanceof ServerError ? err.message :
            'Голос пока недоступен. Повторю подключение автоматически.');
        }
      } finally {
        if (attemptRef.current === attempt) {
          attemptRef.current = null;
          setJoiningRoomId(null);
        }
      }
    },
    [view, assignCall, updateSettings, leaveVoiceRoom, publishProcessedMic, refreshAvailableStreams, sendPresence, trackRoom],
  );

  // LiveKit owns Reconnecting and SignalReconnecting. Retry only after it has given up.
  useEffect(() => {
    if (!audioSession || !audioConnected || audioProblem || !desiredRoomIdRef.current || joiningRoomId) return;
    if (!shouldRetryVoice(lkRoomRef.current?.state, !!attemptRef.current, manualLeaveRef.current)) return;
    const timer = window.setTimeout(() => {
      const room = desiredRoomIdRef.current;
      if (room && shouldRetryVoice(lkRoomRef.current?.state, !!attemptRef.current, manualLeaveRef.current)) {
        void joinVoiceRoom(room, true);
      }
    }, retryDelay(failedAttempts));
    return () => clearTimeout(timer);
  }, [audioSession, audioConnected, audioProblem, voiceConnState, joiningRoomId, joinVoiceRoom, failedAttempts]);

  const moved = useRef<typeof move>(null);
  useEffect(() => {
    if (!call || !audioConnected || !move || move === moved.current) return;
    moved.current = move;
    if (move.room) void joinVoiceRoom(move.room, true);
    else void leaveVoiceRoom();
  }, [call, move, audioConnected, joinVoiceRoom, leaveVoiceRoom]);
  useEffect(() => {
    if (!session?.room || !lobbyConnected) return;
    const id = session.room;
    session.room = undefined;
    if (!call) void joinVoiceRoom(id);
  }, [session, lobbyConnected, call, joinVoiceRoom]);
  const lastRestart = useRef({ call, restart });
  useEffect(() => {
    const previous = lastRestart.current;
    lastRestart.current = { call, restart };
    if (!call || call !== previous.call || previous.restart === restart) return;
    const id = desiredRoomIdRef.current;
    if (id && !manualLeaveRef.current && !audioProblem) void joinVoiceRoom(id, true);
  }, [call, restart, joinVoiceRoom, audioProblem]);

  const previouslyBlocked = useRef(false);
  useEffect(() => {
    const room = lkRoomRef.current;
    if (limits.mic) {
      mutedRef.current = true;
      setMuted(true);
      micPipelineRef.current.updateControls({ muted: true });
      publishedMicRef.current?.stop();
      publishedMicRef.current = null;
      micPipelineRef.current.stop();
    } else if (previouslyBlocked.current && room?.state === ConnectionState.Connected) {
      void publishProcessedMic(room).catch(() => setVoiceError('Не удалось включить микрофон.'));
    }
    previouslyBlocked.current = limits.mic;
  }, [limits.mic, publishProcessedMic]);
  useEffect(() => {
    if (limits.screen) {
      setShowShareModal(false);
      if (streamingRef.current) void stopScreenShare();
    }
  }, [limits.screen, stopScreenShare]);

  // Start or hot-swap screen share from selected window/monitor (keeps viewers connected)
  const startScreenShare = useCallback(
    async (sourceId: string, sourceName: string, preset: UserSettings['sharePreset']) => {
      setShowShareModal(false);
      if (settingsRef.current.voiceOnly || limitsRef.current.screen) return;
      updateSettings({ sharePreset: preset });

      const room = lkRoomRef.current;
      if (!room || room.state !== ConnectionState.Connected) return;

      const canHotSwap =
        streamingRef.current &&
        Boolean(publishedShareVideoRef.current) &&
        activeShareCodecRef.current === preset.codec;

      if (!canHotSwap) {
        await stopScreenShare();
      } else {
        await nativeLoopbackRef.current.stop();
      }

      try {
        // Prefer native Windows WASAPI loopback (per-window PID isolation when window selected, or system excluding Spoke)
        let nativeAudioTrack: MediaStreamTrack | null = null;
        if (preset.withAudio) {
          const res = await nativeLoopbackRef.current.start({
            targetSourceId: sourceId,
            isolateWindow: sourceId.startsWith('window:') && preset.isolateWindowAudio !== false,
          });
          if (!res || (sourceId.startsWith('window:') && preset.isolateWindowAudio !== false && res.mode !== 'window-pid')) {
            await stopScreenShare();
            setVoiceError('Не удалось получить выбранный звук. Показ не начат. Попробуйте ещё раз или выключите передачу звука.');
            return;
          }
          nativeAudioTrack = res.track;
        }

        if (window.vcAPI) {
          await window.vcAPI.prepareScreenShare({ sourceId, withAudio: false });
        }

        const videoConstraints: MediaTrackConstraints = {
          frameRate: { ideal: preset.fps, max: preset.fps },
        };
        if (preset.resolution === '720p') {
          videoConstraints.width = { ideal: 1280, max: 1280 };
          videoConstraints.height = { ideal: 720, max: 720 };
        } else if (preset.resolution === '1080p') {
          videoConstraints.width = { ideal: 1920, max: 1920 };
          videoConstraints.height = { ideal: 1080, max: 1080 };
        } else if (preset.resolution === '1440p') {
          videoConstraints.width = { ideal: 2560, max: 2560 };
          videoConstraints.height = { ideal: 1440, max: 1440 };
        }
        // For 'native', leave width/height uncapped to capture full native resolution

        const stream = await navigator.mediaDevices.getDisplayMedia({
          video: videoConstraints,
          audio: false,
        });

        if (settingsRef.current.voiceOnly || lkRoomRef.current !== room) {
          stream.getTracks().forEach(track => track.stop());
          await nativeLoopbackRef.current.stop();
          return;
        }
        const rawVideo = stream.getVideoTracks()[0];
        if (!rawVideo) throw new Error('Не удалось захватить видеопоток');

        const isCinema = preset.scenario === 'cinema';
        try {
          rawVideo.contentHint = isCinema ? 'detail' : 'motion';
        } catch {
          // ignore
        }

        const maxBitrateBps = preset.bitrateMbps * 1_000_000;
        const degradationPref: RTCDegradationPreference = isCinema ? 'maintain-resolution' : 'maintain-framerate';

        rawVideo.addEventListener('ended', () => {
          // Only stop stream if this track is still the active published video track
          if (publishedShareVideoRef.current?.mediaStreamTrack === rawVideo) {
            void stopScreenShare();
          }
        });

        if (canHotSwap && publishedShareVideoRef.current) {
          await publishedShareVideoRef.current.replaceTrack(rawVideo, true);
          const sender = publishedShareVideoRef.current.sender;
          if (sender) {
            try {
              const params = sender.getParameters();
              params.degradationPreference = degradationPref;
              if (params.encodings && params.encodings.length > 0) {
                params.encodings[0].maxBitrate = maxBitrateBps;
                params.encodings[0].maxFramerate = preset.fps;
              }
              await sender.setParameters(params);
            } catch {
              // ignore non-critical param update failure
            }
          }
        } else {
          const localVideo = new LocalVideoTrack(rawVideo, undefined, false);
          publishedShareVideoRef.current = localVideo;
          const useSimulcast = preset.codec !== 'av1';
          const simulcastLayers: VideoPreset[] = useSimulcast
            ? (preset.resolution === '720p'
                ? [new VideoPreset(854, 480, Math.min(900_000, Math.round(maxBitrateBps * 0.45)), Math.min(24, preset.fps))]
                : [
                    new VideoPreset(1280, 720, Math.min(2_200_000, Math.round(maxBitrateBps * 0.45)), Math.min(30, preset.fps)),
                    new VideoPreset(854, 480, 800_000, 15),
                  ])
            : [];
          shareAdaptiveRef.current = { baseBps: maxBitrateBps, throttled: false, highLoss: 0, lowLoss: 0 };

          await room.localParticipant.publishTrack(localVideo, {
            source: Track.Source.ScreenShare,
            simulcast: useSimulcast,
            backupCodec: false,
            ...(useSimulcast ? { screenShareSimulcastLayers: simulcastLayers } : { scalabilityMode: 'L2T2_KEY' }),
            videoCodec: preset.codec,
            degradationPreference: degradationPref,
            screenShareEncoding: {
              maxBitrate: maxBitrateBps,
              maxFramerate: preset.fps,
              priority: 'high',
            },
            videoEncoding: {
              maxBitrate: maxBitrateBps,
              maxFramerate: preset.fps,
              priority: 'high',
            },
          });
        }

        // Update or publish ScreenShareAudio
        const rawAudio = nativeAudioTrack;
        const shareAudioBitrate = isCinema ? 192_000 : 128_000;

        if (rawAudio) {
          if (canHotSwap && publishedShareAudioRef.current) {
            await publishedShareAudioRef.current.replaceTrack(rawAudio, true);
          } else {
            const localShareAudio = new LocalAudioTrack(rawAudio, undefined, false);
            publishedShareAudioRef.current = localShareAudio;
            await room.localParticipant.publishTrack(localShareAudio, {
              source: Track.Source.ScreenShareAudio,
              dtx: false,
              red: true,
              forceStereo: true,
              audioPreset: { maxBitrate: shareAudioBitrate },
            });
          }
        } else if (publishedShareAudioRef.current) {
          try {
            await room.localParticipant.unpublishTrack(publishedShareAudioRef.current, true);
          } catch {
            publishedShareAudioRef.current.stop();
          }
          publishedShareAudioRef.current = null;
        }

        streamingRef.current = true;
        streamTitleRef.current = sourceName;
        activeShareCodecRef.current = preset.codec;
        setIsStreaming(true);
        if (!canHotSwap) playCue('stream');
        refreshAvailableStreams(room);
        sendPresence({ streaming: true, streamTitle: sourceName });
      } catch (err) {
        if (!canHotSwap) await stopScreenShare();
        console.error('[Share] Failed:', err);
        setVoiceError(settingsRef.current.devMode && err instanceof Error ? err.message : 'Не удалось показать экран. Проверьте, открыто ли окно, и попробуйте ещё раз.');
      }
    },
    [refreshAvailableStreams, sendPresence, stopScreenShare, updateSettings],
  );

  // Re-verify all subscribed remote Microphone tracks stay attached & playing after stream open/close SDP renegotiation
  const ensureVoiceTracksAlive = useCallback(() => {
    const room = lkRoomRef.current;
    if (!room) return;
    for (const p of room.remoteParticipants.values()) {
      for (const pub of p.trackPublications.values()) {
        if (pub.source === Track.Source.Microphone) {
          if (!pub.isSubscribed) {
            pub.setSubscribed(true);
          } else if (pub.track?.mediaStreamTrack && !remoteAudioRef.current.hasTrack(pub.trackSid)) {
            const vol = settingsRef.current.userVolumes[p.identity] ?? 100;
            remoteAudioRef.current.attachTrack(pub.trackSid, p.identity, 'voice', pub.track.mediaStreamTrack, vol);
          }
        }
      }
    }
    remoteAudioRef.current.ensureAllPlaying();
  }, []);

  const applyStreamQuality = useCallback((identity: string, mode: StreamQualityMode) => {
    streamQualitiesRef.current = { ...streamQualitiesRef.current, [identity]: mode };
    setStreamQualities(prev => ({ ...prev, [identity]: mode }));
    const participant = lkRoomRef.current?.remoteParticipants.get(identity);
    if (!participant) return;
    for (const pub of participant.trackPublications.values()) {
      if (pub.source === Track.Source.ScreenShare) {
        const quality = mode === 'low' ? VideoQuality.LOW : mode === 'medium' ? VideoQuality.MEDIUM : VideoQuality.HIGH;
        pub.setVideoQuality(quality);
      }
    }
  }, []);

  // Subscribe/unsubscribe to individual streams (supports 2+ streams side-by-side)
  const openStreamViewer = useCallback(
    (stream: AvailableStream) => {
      if (settingsRef.current.voiceOnly) return;
      watchedIdsRef.current.add(stream.identity);
      setWatchedIdentities((prev) => (prev.includes(stream.identity) ? prev : [...prev, stream.identity]));

      if (stream.isLocal) {
        setWatchedTracksMap((prev) => ({ ...prev, [stream.identity]: stream.localVideoTrack || null }));
        return;
      }

      // Always fetch live publications from Room (never stale React snapshot)
      const participant = lkRoomRef.current?.remoteParticipants.get(stream.identity);
      let videoPub = stream.videoPub;
      let audioPub = stream.audioPub;
      if (participant) {
        for (const pub of participant.trackPublications.values()) {
          if (pub.source === Track.Source.ScreenShare) videoPub = pub;
          if (pub.source === Track.Source.ScreenShareAudio) audioPub = pub;
        }
      }

      videoPub?.setSubscribed(true);
      audioPub?.setSubscribed(true);
      const qMode = streamQualitiesRef.current[stream.identity] || 'auto';
      videoPub?.setVideoQuality(qMode === 'low' ? VideoQuality.LOW : qMode === 'medium' ? VideoQuality.MEDIUM : VideoQuality.HIGH);
      setWatchedTracksMap((prev) => ({ ...prev, [stream.identity]: videoPub?.track || null }));

      if (audioPub?.track?.mediaStreamTrack) {
        const vol = settingsRef.current.streamVolumes[stream.identity] ?? 100;
        remoteAudioRef.current.attachTrack(
          audioPub.trackSid,
          stream.identity,
          'stream',
          audioPub.track.mediaStreamTrack,
          vol,
        );
      }

      setTimeout(ensureVoiceTracksAlive, 350);
    },
    [ensureVoiceTracksAlive],
  );

  const closeStreamViewer = useCallback(
    (identity: string) => {
      const participant = lkRoomRef.current?.remoteParticipants.get(identity);
      if (participant) {
        for (const pub of participant.trackPublications.values()) {
          if (pub.source === Track.Source.ScreenShare || pub.source === Track.Source.ScreenShareAudio) {
            pub.setSubscribed(false);
          }
        }
      } else {
        const target = availableStreams.find((s) => s.identity === identity);
        if (target && !target.isLocal) {
          target.videoPub?.setSubscribed(false);
          target.audioPub?.setSubscribed(false);
        }
      }
      remoteAudioRef.current.detachByIdentity(identity, 'stream');
      watchedIdsRef.current.delete(identity);
      setWatchedIdentities((prev) => prev.filter((id) => id !== identity));
      setWatchedTracksMap((prev) => {
        const copy = { ...prev };
        delete copy[identity];
        return copy;
      });
      ensureVoiceTracksAlive();
      setTimeout(ensureVoiceTracksAlive, 400);
    },
    [availableStreams, ensureVoiceTracksAlive],
  );

  useEffect(() => {
    if (!settings.voiceOnly) return;
    setShowShareModal(false);
    for (const id of [...watchedIdsRef.current]) closeStreamViewer(id);
    if (streamingRef.current) void stopScreenShare();
  }, [settings.voiceOnly, closeStreamViewer, stopScreenShare]);

  // Live network diagnostics polling every 2s while in a voice room + sustained UDP loss hint
  useEffect(() => {
    if (!activeRoomId) {
      setUdpLossWarning(null);
      udpHighLossStreakRef.current = 0;
      return;
    }
    let cancelled = false;
    const timer = window.setInterval(async () => {
      const s = await collectPeerStats();
      if (cancelled || lkRoomRef.current?.state !== ConnectionState.Connected) return;
      setNetStats({
        ...s,
        connectionState: voiceConnState,
      });

      if (
        settingsRef.current.transportMode === 'auto' &&
        s.protocol === 'UDP' &&
        s.packetLossPct !== null &&
        s.packetLossPct >= 5
      ) {
        udpHighLossStreakRef.current += 1;
        if (udpHighLossStreakRef.current >= 2) {
          setUdpLossWarning(s.packetLossPct);
        }
        // Never interrupt a screen share or a spectator. Limit automatic changes to once per call.
        if (s.audioLossPct !== null && s.audioLossPct >= 8 && udpHighLossStreakRef.current >= 4 &&
            !streamingRef.current && watchedIdsRef.current.size === 0 && !preferTcpRef.current &&
            !attemptRef.current && audioConnected && Date.now() - lastSwitchRef.current > 60_000) {
          lastSwitchRef.current = Date.now();
          preferTcpRef.current = true;
          setNotice(settingsRef.current.devMode ? 'Потери голоса. Пробую TCP.' : 'Звук прерывается. Пробую другой способ связи.');
          void joinVoiceRoom(activeRoomId, true);
        }
      } else {
        udpHighLossStreakRef.current = 0;
        if (s.protocol === 'TCP' || (s.packetLossPct !== null && s.packetLossPct < 2)) {
          setUdpLossWarning(null);
        }
      }

      // Adaptive stream quality: downshift auto-mode viewers and sender bitrate under sustained packet loss
      if (s.packetLossPct !== null) {
        if (lkRoomRef.current && watchedIdsRef.current.size > 0) {
          for (const id of watchedIdsRef.current) {
            if ((streamQualitiesRef.current[id] || 'auto') !== 'auto') continue;
            const part = lkRoomRef.current.remoteParticipants.get(id);
            if (!part) continue;
            for (const pub of part.trackPublications.values()) {
              if (pub.source !== Track.Source.ScreenShare) continue;
              if (s.packetLossPct >= 9) pub.setVideoQuality(VideoQuality.LOW);
              else if (s.packetLossPct >= 5) pub.setVideoQuality(VideoQuality.MEDIUM);
              else if (s.packetLossPct < 2) pub.setVideoQuality(VideoQuality.HIGH);
            }
          }
        }
        const adaptive = shareAdaptiveRef.current;
        const sender = publishedShareVideoRef.current?.sender;
        if (streamingRef.current && sender && adaptive.baseBps > 0) {
          if (s.packetLossPct >= 6) {
            adaptive.highLoss += 1;
            adaptive.lowLoss = 0;
            if (!adaptive.throttled && adaptive.highLoss >= 2) {
              adaptive.throttled = true;
              try {
                const params = sender.getParameters();
                if (params.encodings?.length) {
                  params.encodings[0].maxBitrate = Math.max(800_000, Math.round(adaptive.baseBps * 0.65));
                  await sender.setParameters(params);
                }
              } catch { /* ignore */ }
            }
          } else if (s.packetLossPct < 2) {
            adaptive.highLoss = 0;
            adaptive.lowLoss += 1;
            if (adaptive.throttled && adaptive.lowLoss >= 6) {
              adaptive.throttled = false;
              try {
                const params = sender.getParameters();
                if (params.encodings?.length) {
                  params.encodings[0].maxBitrate = adaptive.baseBps;
                  await sender.setParameters(params);
                }
              } catch { /* ignore */ }
            }
          }
        }
      }
    }, 2000);
    return () => { cancelled = true; clearInterval(timer); };
  }, [activeRoomId, voiceConnState, audioConnected, joinVoiceRoom]);

  // Auto-reconnect current voice room seamlessly when user toggles UDP <-> TCP
  useEffect(() => {
    if (!settingsLoaded) return;
    if (prevTransportRef.current === settings.transportMode) return;
    prevTransportRef.current = settings.transportMode;
    preferTcpRef.current = false;
    const curRoom = activeRoomIdRef.current;
    if (curRoom && audioSession) {
      void joinVoiceRoom(curRoom, true);
    }
  }, [settingsLoaded, settings.transportMode, audioSession, joinVoiceRoom]);

  // Keep Electron System Tray icon, tooltip, and checkboxes in sync
  useEffect(() => {
    if (!settingsLoaded || !window.vcAPI) return;
    const roomObj = audioLobby.rooms.find((r) => r.id === activeRoomId);
    void window.vcAPI.updateTrayState({
      inVoice: Boolean(activeRoomId),
      roomName: roomObj?.name || null,
      muted,
      deafened,
      minimizeToTray: settings.minimizeToTray,
    });
  }, [settingsLoaded, activeRoomId, audioLobby.rooms, muted, deafened, settings.minimizeToTray]);

  const changeVolume = (kind: 'voice' | 'stream', identity: string, value: number | 'toggle') => {
    const field = kind === 'voice' ? 'userVolumes' : 'streamVolumes';
    const volumes = settingsRef.current[field];
    const current = volumes[identity] ?? 100;
    const key = kind + ':' + identity;
    const volumeBeforeMute = { ...settingsRef.current.volumeBeforeMute };
    const pct = value === 'toggle' ? (current > 0 ? 0 : volumeBeforeMute[key] ?? 100) : value;
    if (pct === 0 && current > 0) volumeBeforeMute[key] = current;
    if (pct > 0) delete volumeBeforeMute[key];
    remoteAudioRef.current.setVolume(identity, kind, pct);
    updateSettings({ [field]: { ...volumes, [identity]: pct }, volumeBeforeMute });
  };
  const handleUserVolume = (identity: string, value: number | 'toggle') => changeVolume('voice', identity, value);
  const handleStreamVolume = (identity: string, value: number | 'toggle') => changeVolume('stream', identity, value);

  const handleCreateRoom = async (e: React.FormEvent) => {
    e.preventDefault();
    const roomTitle = newRoomName.trim();
    if (!session || !roomTitle) return;
    if(await command({action:'create',name:roomTitle})){
      setNewRoomName('');
      setAddingRoom(false);
      pushToast(`Комната «${roomTitle}» создана`, 'success');
    }
  };

  const switchRef = useRef<AbortController | null>(null);
  const navigation = useRef<AbortController>();
  const [launching, setLaunching] = useState('');
  const [pendingServer, setPendingServer] = useState('');
  const [navigationError, setNavigationError] = useState('');
  const cancelNavigation = useCallback(() => {
    navigation.current?.abort();
    navigation.current = undefined;
    setLaunching('');
    setPendingServer('');
    setNavigationError('');
  }, []);
  const focusLobby = useCallback((target: Lobby | null) => {
    cancelNavigation();
    setHubOpen(!target);
    setHubAddOpen(false);
    setShowSettingsModal(false);
    setContextMenu(null);
    setRoomsCollapsed(false);
    setManagement(null);
    setSelfPopoverOpen(false);
    setAddingRoom(false);
    setNewRoomName('');
    openProfile(undefined);
    editRoom(null); askDelete(null); search(''); setRoomMenu(null); showMenu(false);
    setNotice('');
    setView(target);
  }, [cancelNavigation]);

  const enterServer = useCallback((data: Login, preferences: Partial<UserSettings>, backup: boolean) => {
    const { session: next, rooms: list } = data;
    const current = settingsRef.current;
    const existing = current.savedServers.find(s => sameServer(s, next));
    data.hostId ??= existing?.hostId;
    next.hostId = data.hostId;
    const target = backup ? desiredRoomIdRef.current : null;
    const previous = callRef.current;
    const keepCall = previous && !backup && sameServer(previous.login.session, next);
    const opened = keepCall ? previous : createLobby(data, settingsRef, announce, setNotice);
    if (!previous || backup) {
      backupStarted.current = false;
      setFailedAttempts(0);
      setFailedAt(null);
      setVoiceError(null);
    }
    focusLobby(opened);
    if (backup) {
      mutedRef.current = true;
      setMuted(true);
      micPipelineRef.current.updateControls({ muted: true });
      const room = target && list.some(r => r.id === target) ? target : null;
      desiredRoomIdRef.current = room;
      assignCall(room ? opened : null);
      manualLeaveRef.current = !room;
      setNotice(`Резервный сервер «${next.serverName}». Микрофон выключен.${room ? '' : ' Выберите комнату.'}`);
      updateSettings(preferences);
    } else {
      const savedServers = savedLogin(data, current.savedServers);
      // Browsing another server should not rewrite a large encrypted profile
      // or reconfigure transport and screen sharing for the ongoing call.
      if (previous && savedServers === current.savedServers) return;
      const saved = savedServers.find(s => sameServer(s, next))!;
      const railOrder = railKeys(current);
      const key = savedKey(saved);
      const order = existing ? railOrder.map(k => k === savedKey(existing) ? key : k) : [...railOrder, key];
      updateSettings({
        ...(!previous ? {
          ...preferences, serverAddress: next.savedAddress, lan: next.lan, mediaKey: next.mediaKey,
          password: next.password, fingerprint: next.fingerprint,
        } : {}),
        savedServers, railOrder: [...new Set(order)],
      });
    }
  }, [updateSettings, focusLobby, announce, assignCall]);

  const handleDisconnectServer = async () => {
    setAllowAutoConnectNow(false);
    const keep = callRef.current && callRef.current !== view ? callRef.current : null;
    if (!keep) {
      switchRef.current?.abort();
      await leaveVoiceRoom(true);
    }
    focusLobby(keep);
    setHubOpen(true);
  };

  const hostStopped = (host: HostStatus) => {
    if (session && belongsTo(session, host)) void handleDisconnectServer();
    else if (call && belongsTo(call.login.session, host)) void leaveVoiceRoom(true);
  };

  const openEntry = (entry: ServerEntry) => {
    cancelNavigation();
    if (call && matchesEntry(entry, call.login.session)) return focusLobby(call);
    if (view && !lobbyProblem && matchesEntry(entry, session)) return focusLobby(view);
    const { host, saved } = entry;
    if (host && host.phase !== 'running') {
      if (host.phase === 'idle' || host.phase === 'error') {
        setPendingServer(entry.key);
        setLaunching(entry.key);
        void library.start(host).then(started => { if (!started) cancelNavigation(); });
      }
      return;
    }
    const invite = host && parseInviteString(host.ownerInvite || host.invite || '');
    const access = host && invite ? { ...invite, hostId: host.id } : saved;
    if (!access) return;
    const request = new AbortController();
    navigation.current = request;
    setPendingServer(entry.key);
    void login(access, request.signal).then(result => {
      if (!request.signal.aborted) enterServer(result, {}, false);
    }).catch(error => {
      if (request.signal.aborted) return;
      setPendingServer('');
      const message = error instanceof ServerError ? error.message : 'Не удалось подключиться к серверу «' + entry.name + '».';
      setNavigationError(message);
      setNotice(message);
    });
  };
  const library = useServerLibrary(settings, updateSettings, hostStopped, openEntry);
  useEffect(() => {
    if (!launching) return;
    const entry = library.entries.get(launching);
    if (entry?.host?.phase === 'running') openEntry(entry);
    if (!entry || entry.host?.phase === 'stopping') cancelNavigation();
    if (entry?.host?.phase === 'error') {
      cancelNavigation();
      const error = entry.host.message || 'Не удалось запустить сервер.';
      setNavigationError(error);
      setNotice(error);
    }
  }, [launching, library.entries]);
  const backups = useMemo(() => fallbackServers(settings.savedServers, audioSession?.savedAddress || ''),
    [settings.savedServers, audioSession]);
  const outage = audioLobby.offlineAt ?? failedAt;
  // Stay on the current host as long as media still works. Never try an unmarked server.
  useEffect(() => {
    if (!audioSession || audioProblem || !outage || !backups.length) return;
    const abort = new AbortController();
    switchRef.current = abort;
    const { signal } = abort;
    let timer: number;
    const tryBackup = async () => {
      if (signal.aborted) return;
      const usable = () => {
        const state = lkRoomRef.current?.state;
        return state === ConnectionState.Connected || (state === ConnectionState.SignalReconnecting && hasActiveMedia());
      };
      if (!usable() && !backupStarted.current) {
        backupStarted.current = true;
        try {
          for (const backup of backups) {
            if (signal.aborted || usable()) break;
            let data: Login;
            try { data = await login(backup, signal); } catch (reason) {
              if (!signal.aborted) console.warn('[Backup] Нет ответа', reason instanceof ServerError ? reason.status : 'network');
              continue;
            }
            if (signal.aborted || usable()) break;
            attemptRef.current?.abort();
            await leaveVoiceRoom(true, true);
            if (!signal.aborted) enterServer(data, {}, true);
            return;
          }
        } finally { backupStarted.current = false; }
      }
      if (!signal.aborted) timer = window.setTimeout(tryBackup, 20_000);
    };
    timer = window.setTimeout(tryBackup, Math.max(1000, outage + 20_000 - Date.now()));
    return () => { clearTimeout(timer); abort.abort(); };
  }, [audioSession, audioProblem, outage, backups, enterServer, leaveVoiceRoom]);

  const handleCopyInvite = useCallback((room?:string) => {
    if (!session) return;
    if (session.protocolVersion >= 3 && !session.guestPassword) return;
    const invite = buildInviteString(session.inviteAddress, session.guestPassword || session.password,
      session.inviteAddress === session.baseUrl || /^https:\/\/[0-9.]+(:\d+)?$/.test(session.inviteAddress)
        ? session.fingerprint : undefined, session.lan, session.mediaKey);
    const link=room?invite.replace('?','?room='+encodeURIComponent(room)+'&'):invite;
    void (window.vcAPI ? window.vcAPI.copyInvite(link) : navigator.clipboard.writeText(link)).then(() => {
      setInviteCopied(true);
      setTimeout(() => setInviteCopied(false), 1800);
      pushToast(room ? 'Ссылка на комнату скопирована' : 'Приглашение скопировано', 'success');
    }).catch(() => {
      setVoiceError('Не удалось скопировать приглашение.');
      pushToast('Не удалось скопировать приглашение', 'error');
    });
  }, [session, pushToast]);

  const visibleRoomId = here ? activeRoomId : null;
  const currentRoom = rooms.find(r => r.id === visibleRoomId);
  const voiceRoom = audioLobby.rooms.find(r => r.id === activeRoomId);
  const voiceServerName = audioLobby.serverName || audioSession?.serverName;
  const watchedStreamsList = useMemo(
    () =>
      watchedIdentities
        .map((id) => availableStreams.find((s) => s.identity === id))
        .filter((s): s is AvailableStream => Boolean(s)),
    [watchedIdentities, availableStreams],
  );

  const presenceById = useMemo(() => {
    const map = new Map<string, ParticipantPresence>();
    for (const r of rooms) {
      for (const p of r.participants) map.set(p.identity, p);
    }
    return map;
  }, [rooms]);

  const activeRoomBitrate = voiceRoom?.bitrate || 96;
  useEffect(() => {
    activeRoomBitrateRef.current = activeRoomBitrate;
    const room = lkRoomRef.current;
    const targetBitrate = settingsRef.current.voiceOnly ? 24_000 : activeRoomBitrate * 1000;
    if (
      room &&
      voiceConnState === 'connected' &&
      activeRoomId &&
      publishedBitrateRef.current > 0 &&
      publishedBitrateRef.current !== targetBitrate
    ) {
      void publishProcessedMic(room).catch(() => {});
    }
  }, [activeRoomBitrate, activeRoomId, voiceConnState, publishProcessedMic]);

  useEffect(() => {
    view?.setOpenChatRoom(!hubOpen && chatOpen && visibleRoomId ? visibleRoomId : null);
  }, [view, hubOpen, chatOpen, visibleRoomId]);

  if (!settingsLoaded) {
    return <div className="connect-shell">Загрузка...</div>;
  }

  const settingsModal = showSettingsModal && (
    <Suspense fallback={null}>
    <SettingsModal
      settings={settings}
      networkFirst={networkTab}
      session={session}
      lobbyConnected={audioConnected}
      voiceSession={audioSession || session}
      backupCount={backups.length}
      micLevel={micLevel}
      activeDenoiser={activeDenoiser}
      micTestEnabled={micTestEnabled}
      micTestError={micTestError}
      netStats={netStats}
      onToggleMicTest={handleToggleMicTest}
      onChange={updateSettings}
      onClose={() => setShowSettingsModal(false)}
      availableUpdate={availableUpdate?.manifest || null}
      updatingApp={updatingApp}
      checkingUpdates={checkingUpdates}
      updateCheckStatus={updateCheckStatus}
      onCheckUpdates={() => void checkGithubUpdates(true)}
      onApplyUpdate={() => void handleApplyUpdate()}
    />
    </Suspense>
  );

  const toastStack = toasts.length > 0 && (
    <div className="toast-stack" role="region" aria-label="Уведомления" aria-live="polite">
      {toasts.map(item => (
        <div key={item.id} className={`toast toast-${item.tone}`} role="status">
          <span>{item.text}</span>
          <button
            type="button"
            className="icon-btn"
            aria-label="Закрыть уведомление"
            onClick={() => setToasts(prev => prev.filter(t => t.id !== item.id))}
          >
            <X size={14} />
          </button>
        </div>
      ))}
    </div>
  );

  const inHub = !session || hubOpen;
  const openHub = (adding: boolean) => {
    cancelNavigation();
    if (call) setView(call);
    setHubAddOpen(adding);
    setHubOpen(true);
    setSelfPopoverOpen(false);
    setContextMenu(null);
    setRoomMenu(null);
    openProfile(undefined);
  };
  const backdrop = settings.backgroundImage && <div className="app-custom-background"
    style={{ backgroundImage: 'url("' + settings.backgroundImage + '")', filter: 'blur(' + settings.backgroundBlur + 'px)' }}/>;
  const rail = <ServerRail key="rail" library={library} active={session} hub={inHub} voice={activeRoomId ? audioSession : null}
    icon={serverIcon} openHub={openHub} select={openEntry} pending={pendingServer}/>;
  if (!session || hubOpen) {
    return <div className={`connect-shell hub-shell ${settings.backgroundImage ? 'has-background' : ''}`}>
      {backdrop}
      {rail}
      {settings.backgroundImage && <div className="hub-background-overlay"/>}
      <ConnectScreen
        settings={settings} library={library} navigationError={navigationError}
        allowAutoConnectNow={!session && allowAutoConnectNow}
        onSavedChange={savedServers => updateSettings({ savedServers })}
        onPreferences={updateSettings}
        onConnected={enterServer}
        activeSession={audioSession}
        activeCall={audioSession ? {
          roomName: voiceRoom?.name || activeRoomId,
          connectionLabel: activeRoomId ? voiceConnState === 'connected' ? 'Голос подключён' : 'Восстановление…' : 'На связи',
          muted, deafened,
          onStopStream: isStreaming ? () => void stopScreenShare() : undefined,
          onToggleMute: toggleMute,
          onToggleDeafen: toggleDeafen,
          onLeaveVoice: () => void leaveVoiceRoom(),
        } : undefined}
        initialAddOpen={hubAddOpen}
        onAddOpened={() => setHubAddOpen(false)}
        onReturnToServer={() => focusLobby(call || view)}
        availableUpdate={availableUpdate?.manifest || null}
        updatingApp={updatingApp}
        updateError={updateError}
        onApplyUpdate={() => void handleApplyUpdate()}
        onOpenSettings={() => { setNetworkTab(false); setShowSettingsModal(true); }}
      />
      {library.dialogs}
      {settingsModal}
      {toastStack}
    </div>;
  }

  const self=users.find(p=>p.identity===settings.identity);
  const selfView:ParticipantPresence=self||{identity:settings.identity,name:visibleProfile.displayName,roomId:visibleRoomId,
    muted,deafened,streaming:here && isStreaming,speaking:here && localSpeaking,
    avatarColor:visibleProfile.avatarColor,status:visibleProfile.profileStatus};
  const rank=self?.rank??999;
  const can=(k:string)=>rank===-1||badges.some(b=>self?.badges?.includes(b.id)&&(b.rights.includes(k)||b.rights.includes('admin')));
  const mayManage=can('rooms');
  const firstTab=['server','rooms','invites','none','journal','roles','ban'].findIndex(k=>can(k));
  const managementTab=firstTab>=0?firstTab:['mic','screen','move','disconnect','kick'].some(can)?3:-1;
  const command=async(cmd:Record<string,unknown>)=>{
    try{await post(session.baseUrl,'/api/manage',{ticket:session.ticket,...cmd});return true}
    catch(e){setNotice(e instanceof ServerError?e.message:'Действие недоступно');return false}
  };
  const person=users.find(p=>p.identity===profile);
  const grouped=[...new Set(rooms.map(r=>r.category||''))];
  const endDrag=()=>{
    document.querySelectorAll('.drop-no,.drop-ok').forEach(el=>el.classList.remove('drop-no','drop-ok'));
    setDragging(null)
  };
  const drag=(p:ParticipantPresence)=>({
    tabIndex: 0,
    onKeyDown: (e: React.KeyboardEvent) => {
      if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
        e.preventDefault();
        openProfile(p.identity);
      }
    },
    onClick:(e:React.MouseEvent)=>{if(!(e.target as HTMLElement).closest('input,button,label,.card-vol-row'))openProfile(p.identity)},
    draggable:!!(can('move')&&canModerate(session,p,rank)),
    onDragStart:(e:React.DragEvent)=>{e.stopPropagation();e.dataTransfer.effectAllowed='move';e.dataTransfer.setData('person',p.identity);setDragging(p)},
    onDragEnd:endDrag
  });
  const allowed=(r:RoomInfo,p:ParticipantPresence)=>{
    const roles=badges.filter(b=>p.badges?.includes(b.id));
    return (!r.limit||r.participants.length<r.limit||p.roomId===r.id)&&(p.role==='owner'||roles.some(b=>b.rights.includes('admin'))||
      roles.some(b=>b.rights.includes('join'))&&(!r.allowed?.length||roles.some(b=>r.allowed?.includes(b.id))));
  };
  const roomContext=(e:React.MouseEvent,r?:RoomInfo)=>{
    e.preventDefault();e.stopPropagation();setContextMenu(null);
    setRoomMenu({r,x:e.clientX,y:e.clientY});
  };
  const roomActions=(r:RoomInfo)=>({
    draggable:mayManage,
    onDragStart:(e:React.DragEvent)=>{e.dataTransfer.effectAllowed='move';e.dataTransfer.setData('room',r.id);setDragging({kind:'room',id:r.id})},
    onDragEnd:endDrag,
    onDragOver:(e:React.DragEvent)=>{
      if(!dragging)return;
      const isRoom='kind' in dragging && dragging.kind==='room';
      const isCategory='kind' in dragging && dragging.kind==='category';
      const ok='kind' in dragging
        ? (dragging.kind==='room' ? mayManage&&dragging.id!==r.id : mayManage&&dragging.name!==(r.category||''))
        : (dragging.roomId!==r.id&&allowed(r,dragging));
      e.currentTarget.setAttribute('data-hint',ok?isRoom?'Переместить сюда':isCategory?'Переместить категорию':'Перенести участника':'Недоступно');
      e.preventDefault();e.dataTransfer.dropEffect=ok?'move':'none';
      e.currentTarget.classList.toggle('drop-ok',ok);
      e.currentTarget.classList.toggle('drop-no',!ok);
    },
    onDragLeave:(e:React.DragEvent)=>e.currentTarget.classList.remove('drop-ok','drop-no'),
    onDrop:(e:React.DragEvent)=>{
      e.preventDefault();e.currentTarget.classList.remove('drop-ok','drop-no');
      const droppedRoom = dragging && 'kind' in dragging && dragging.kind==='room' ? dragging.id : e.dataTransfer.getData('room');
      const droppedCategory = dragging && 'kind' in dragging && dragging.kind==='category' ? dragging.name : e.dataTransfer.getData('category');
      if(droppedRoom){
        if(droppedRoom!==r.id)void command({action:'sort',room:droppedRoom,before:r.id});
      }else if(droppedCategory){
        const targetCategory=r.category||'';
        if(droppedCategory!==targetCategory)void command({action:'sortCategory',category:droppedCategory,before:targetCategory});
      }else if(dragging && !('kind' in dragging) && allowed(r,dragging) && dragging.roomId!==r.id){
        void command({action:'move',identity:dragging.identity,room:r.id});
      }
      setDragging(null)
    },
    onContextMenu:(e:React.MouseEvent)=>roomContext(e,r)
  });

  const activeParticipants: ParticipantPresence[] = currentRoom?.participants || [];

  const avatarColorFor = (p: { identity: string; avatarColor?: string | null }) =>
    p.identity === settings.identity
      ? visibleProfile.avatarColor
      : p.avatarColor || pickAvatarColorForIdentity(p.identity);

  const openParticipantMenu = (e: React.MouseEvent, p: ParticipantPresence) => {
    if (p.identity === settings.identity) return;
    e.preventDefault();
    e.stopPropagation();
    setRoomMenu(null);
    setContextMenu({ x: e.clientX, y: e.clientY, participant: p });
  };

  const openShare = () => {
    if (!here && call) focusLobby(call);
    setShowShareModal(true);
  };
  const dock=(
        <footer className="call-dock" aria-label="Управление голосом">
          {activeRoomId && (
            <div className="voice-status-bar">
              <div className="voice-status-top">
                <div>
                  <div className={`voice-status-state ${voiceConnState !== 'connected' ? 'warn' : ''}`}>
                    <Wifi size={13} />
                    <span>{voiceConnState === 'connected' ? 'Голос подключён' :
                      voiceConnState === 'reconnecting' ? 'Восстановление…' : 'Подключение…'}</span>
                  </div>
                  <button type="button" className="voice-status-room" title={`Перейти к звонку · ${voiceRoom?.name || activeRoomId} / ${voiceServerName}`} onClick={() => focusLobby(call)}>
                    {voiceRoom?.name || activeRoomId} / {voiceServerName}
                  </button>
                </div>
                <button type="button" title="Открыть диагностику связи"
              className={`connection-summary ${audioProblem ? 'bad' : !audioConnected || joiningRoomId || failedAttempts ||
                (activeRoomId && voiceConnState !== 'connected') || udpLossWarning !== null ||
                (netStats.packetLossPct ?? 0) >= 5 || (netStats.rttMs ?? 0) >= 250 ? 'unstable' : ''}`}
              onClick={() => { setNetworkTab(true); setShowSettingsModal(true); }}>
              {activeRoomId ? <AudioLines size={17} /> : session.protocolVersion >= 2 ? <ShieldCheck size={15} /> : <Wifi size={15} />}
              {audioProblem ? 'Нет связи' : joiningRoomId ? 'Подключение' : !audioConnected || failedAttempts > 0 ||
                (activeRoomId && voiceConnState !== 'connected') ? 'Восстановление' :
                !settings.devMode ? session.protocolVersion < 2 ? 'Без защиты' :
                  udpLossWarning !== null || (netStats.packetLossPct ?? 0) >= 5 || (netStats.rttMs ?? 0) >= 250
                    ? 'Есть перебои' : 'На связи' :
                activeRoomId ? (netStats.protocol === '—' ? 'Голос' : netStats.protocol) : session.protocolVersion >= 2 ? 'HTTPS' : 'HTTP'}
              {settings.devMode && activeRoomId && voiceConnState === 'connected' && netStats.rttMs !== null && <span>{netStats.rttMs} мс</span>}
            </button>
                <button
                  type="button"
                  className="icon-btn danger"
                  onClick={() => void leaveVoiceRoom()}
                  aria-label="Отключиться от голоса"
                  data-tip="Отключиться"
                  data-tip-align="end"
                >
                  <PhoneOff size={19} />
                </button>
              </div>

              <div className="voice-actions">
                {isStreaming ? (
                  <>
                    <button
                      type="button"
                      className="btn-ghost btn-xs"
                      disabled={limits.screen} onClick={openShare}
                      title="Сменить окно или качество без закрытия у зрителей"
                    >
                      <RefreshCw size={13} /> Сменить
                    </button>
                    <button type="button" className="btn-danger btn-xs" onClick={() => void stopScreenShare()}>
                      <MonitorOff size={13} /> Стоп
                    </button>
                  </>
                ) : settings.voiceOnly ? (
                  <button type="button" className="btn-ghost btn-xs" onClick={() => updateSettings({ voiceOnly: false })}>
                    <MonitorUp size={14} /> Разрешить показ
                  </button>
                ) : (
                  <button type="button" className="btn-ghost btn-xs" disabled={limits.screen} onClick={openShare}>
                    <MonitorUp size={14} /> Показать экран
                  </button>
                )}
                <button type="button" className={`voice-toggle ${settings.voiceOnly ? 'enabled' : ''}`}
              aria-pressed={settings.voiceOnly}
              title="Экономить трафик и отключить показ и просмотр экрана"
              onClick={() => updateSettings({ voiceOnly: !settings.voiceOnly })}>
              <Headphones size={14} /> Только голос
            </button>
              </div>
            </div>
          )}

          <div className="user-dock">
            <button
              type="button"
              className={`user-info user-info-btn ${selfPopoverOpen ? 'open' : ''}`}
              onClick={() => { setSelfPopoverOpen(v => !v); openProfile(undefined); }}
              title="Открыть свой профиль и статус"
            >
              <Avatar person={selfView} session={session} speaking={here && localSpeaking} color={visibleProfile.avatarColor} showStatus/>
              <div className="user-name-wrap">
                <strong>{visibleProfile.displayName}</strong>
                <span>
                  {!settings.devMode ? deafened ? 'Звук выключен' : muted ? 'Микрофон выключен'
                    : settings.inputMode === 'ptt' ? pttPressed ? 'Говорите' : 'Голос по кнопке' : selfView.customStatus || ({online:'В сети',away:'Отошёл',dnd:'Не беспокоить',invisible:'Невидимый'}[selfView.status||'online'])
                    : settings.inputMode === 'ptt' ? `Рация (${settings.pttKey})` : activeDenoiser === 'gtcrn' ? 'GTCRN' : activeDenoiser === 'rnnoise' ? 'RNNoise' : 'Голос по порогу'}
                </span>
              </div>
            </button>

            <div className="dock-btns">
              <button
                type="button"
                className={`icon-btn ${muted ? 'danger' : ''}`}
                aria-pressed={muted} disabled={limits.mic} onClick={toggleMute}
                aria-label={`Микрофон (${settings.muteHotkey || 'без клавиши'})`}
                data-tip={`Микрофон (${settings.muteHotkey || 'без клавиши'})`}
              >
                {muted ? <MicOff size={19} /> : <Mic size={19} />}
              </button>
              <DevicePicker kind="audioinput" current={settings.inputDeviceId} choose={inputDeviceId=>updateSettings({inputDeviceId})}/>
              <button
                type="button"
                className={`icon-btn ${deafened ? 'danger' : ''}`}
                aria-pressed={deafened} onClick={toggleDeafen}
                aria-label={`Звук (${settings.deafenHotkey || 'без клавиши'})`}
                data-tip={`Звук (${settings.deafenHotkey || 'без клавиши'})`}
              >
                {deafened ? <HeadphoneOff size={19} /> : <Headphones size={19} />}
              </button>
              <DevicePicker kind="audiooutput" current={settings.outputDeviceId} choose={outputDeviceId=>updateSettings({outputDeviceId})}/>
              <button
                type="button"
                className="icon-btn"
                onClick={() => { setNetworkTab(false); setShowSettingsModal(true); }}
                aria-label="Настройки"
                data-tip="Настройки"
                data-tip-align="end"
              >
                <Settings size={19} />
              </button>
            </div>
          </div>
        </footer>
  );
  const matches=(v:string)=>v.toLowerCase().includes(query.trim().toLowerCase());
  const matchingRooms = rooms.filter(r => matches(r.name) || matches(r.category || '') || r.participants.some(p => matches(p.name)));
  const matchingUsers = users.filter(p => matches(p.name) || rooms.some(r => r.id === p.roomId && matches(r.name)));
  const folded = roomsCollapsed && !query && !addingRoom && !dragging;
  const suggestedRoom = rooms.find(r => r.participants.length > 0 && allowed(r, selfView))
    || rooms.find(r => r.id === 'main' && allowed(r, selfView))
    || rooms.find(r => allowed(r, selfView)) || (!session.secureRoles ? rooms[0] : undefined);
  return (
    <div className={`app-shell ${settings.backgroundImage ? 'has-background' : ''}`}>
      {backdrop}
      {rail}
      {library.dialogs}
      {!sidebarCollapsed && (
      <aside className="sidebar">
        <div className="server-bar">
          <button type="button" className="server-title" aria-expanded={menu} title="Меню сервера" onClick={e=>{e.stopPropagation();showMenu(!menu)}}>
            <strong>{liveName || session.serverName}</strong><ChevronDown size={16}/>
            <span className="server-sub">{lobbyProblem?'Сеанс завершён':lobbyConnected?'В сети · '+onlineCount:'Восстанавливаю связь…'}</span>
          </button>
          <button className={`icon-btn invite-action ${inviteCopied ? 'copied' : ''}`} onClick={()=>handleCopyInvite()}
            aria-label={inviteCopied?'Приглашение скопировано!':'Скопировать приглашение с паролем'}
            data-tip={inviteCopied?'Скопировано!':'Скопировать приглашение'}
            data-tip-pos="bottom"
            data-tip-align="end">
            {inviteCopied?<Check size={18}/>:<UserRoundPlus size={18}/>}
          </button>
          {menu&&<div className="server-options">
            {managementTab>=0&&session.secureRoles&&!lobbyProblem&&<button className="manage-open" onClick={()=>setManagement({tab:managementTab})}><Settings size={15}/>Управление сервером</button>}
            {mayManage&&<button onClick={()=>setAddingRoom(true)}><Plus size={15}/>Создать комнату</button>}
            {(mayManage || (managementTab>=0&&session.secureRoles&&!lobbyProblem)) && <div className="menu-sep" role="separator"/>}
            <button className="mod-danger" onClick={()=>void handleDisconnectServer()} title="Выйти с сервера"><LogOut size={15}/>Выйти с сервера</button>
          </div>}
        </div>

        <div className="rooms-section">
          <div className="rooms-header"
            onDragOver={e=>{
              if(mayManage && dragging && 'kind' in dragging && dragging.kind==='room'){
                e.preventDefault();
                e.dataTransfer.dropEffect='move';
                e.currentTarget.classList.add('drop-ok');
              }
            }}
            onDragLeave={e=>e.currentTarget.classList.remove('drop-ok')}
            onDrop={e=>{
              e.preventDefault();
              const droppedRoom = dragging && 'kind' in dragging && dragging.kind==='room' ? dragging.id : e.dataTransfer.getData('room');
              if(mayManage && droppedRoom){
                void command({action:'category',room:droppedRoom,name:''});
              }
              endDrag();
            }}>
            <button type="button" className="rooms-fold" aria-expanded={!folded} disabled={!!query}
              onClick={() => setRoomsCollapsed(!roomsCollapsed)}><ChevronDown size={15}/>Голосовые комнаты</button>
            {mayManage && <button
              className="icon-btn"
              style={{ width: 24, height: 24 }}
              onClick={() => setAddingRoom((v) => !v)}
              aria-label="Создать комнату"
              data-tip="Создать комнату"
              data-tip-pos="bottom"
              data-tip-align="end"
            >
              <Plus size={15} />
            </button>}
          </div>

          {mayManage && addingRoom && (
            <form className="add-room-row" onSubmit={handleCreateRoom}>
              <input
                type="text"
                value={newRoomName}
                onChange={(e) => setNewRoomName(e.target.value)}
                placeholder="Название комнаты"
                maxLength={32}
                autoFocus
              />
              <button type="submit" className="btn-primary btn-xs">
                Ок
              </button>
            </form>
          )}

          {!matchingRooms.length && query && <p className="no-results">Комнаты не найдены</p>}
          {grouped.map(category=>{
            const list=matchingRooms.filter(r=>(r.category||'')===category && (!folded || r.id === visibleRoomId));
            if(!list.length)return null;
            const key=JSON.stringify([session.savedAddress,category]);
            const hidden=!!category&&!query&&!dragging&&collapsed.includes(key);
            return <React.Fragment key={key}>
            {category&&<button type="button" className="category-heading" aria-expanded={!hidden}
              draggable={mayManage}
              onDragStart={e=>{
                if(!mayManage)return;
                e.dataTransfer.effectAllowed='move';
                e.dataTransfer.setData('category',category);
                setDragging({kind:'category',name:category});
              }}
              onDragEnd={endDrag}
              onDragOver={e=>{
                if(!mayManage||!dragging||!('kind' in dragging))return;
                if(dragging.kind==='room' || (dragging.kind==='category' && dragging.name!==category)){
                  e.preventDefault();
                  e.dataTransfer.dropEffect='move';
                  e.currentTarget.setAttribute('data-hint',dragging.kind==='room'?'В категорию':'Переместить категорию');
                  e.currentTarget.classList.add('drop-ok');
                }
              }}
              onDragLeave={e=>e.currentTarget.classList.remove('drop-ok')}
              onDrop={e=>{
                e.preventDefault();
                const droppedRoom = dragging && 'kind' in dragging && dragging.kind==='room' ? dragging.id : e.dataTransfer.getData('room');
                const droppedCategory = dragging && 'kind' in dragging && dragging.kind==='category' ? dragging.name : e.dataTransfer.getData('category');
                if(droppedRoom){
                  void command({action:'category',room:droppedRoom,name:category});
                }else if(droppedCategory && droppedCategory!==category){
                  void command({action:'sortCategory',category:droppedCategory,before:category});
                }
                endDrag();
              }}
              onClick={()=>{
                const next=collapsed.includes(key)?collapsed.filter(k=>k!==key):[...collapsed,key];
                fold(next);localStorage.setItem('foldedChannels',JSON.stringify(next));
              }}><ChevronDown size={14}/>{category}<small>{list.length}</small></button>}
            {list.filter(r=>!hidden||r.id===visibleRoomId).map((room) => {
            const isActive = room.id === visibleRoomId;
            return (
              <div key={room.id} className="room-block">
                <button
                  type="button"
                  {...roomActions(room)}
                  className={`room-item ${isActive ? 'active' : ''}`}
                  onClick={() => void joinVoiceRoom(room.id)}
                  disabled={!!joiningRoomId || !lobbyConnected || !!lobbyProblem}
                >
                  <div className="room-item-left">
                    {room.allowed?.length ? <LockKeyhole size={17} aria-label="Закрытая комната"/> : <Volume2 size={19} />}
                    <span>{room.name}</span>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                    {!!(room.limit||room.participants.length)&&<span className="room-count">{room.participants.length}{room.limit ? <span> / {room.limit}</span> : null}</span>}
                  </div>
                </button>

                {room.participants.length > 0 && (
                  <div className="room-members">
                    {room.participants.map((p) => {
                      const isMe = p.identity === settings.identity;
                      const speaking = here ? (isMe ? localSpeaking : Boolean(remoteSpeakingMap[p.identity] || p.speaking)) : p.speaking;
                      return (
                        <div
                          key={p.identity}
                          className="member-row"
                          {...drag(p)} onContextMenu={(e) => openParticipantMenu(e, p)}
                          title={
                            p.streaming && p.streamTitle
                              ? `${p.name} • Показывает экран · ${p.streamTitle}${isMe ? '' : ' (правой кнопкой: громкость)'}`
                              : isMe
                                ? p.name
                                : `${p.name} (правой кнопкой: громкость)`
                          }
                        >
                          <div className="member-left">
                            <Avatar person={p} session={session} speaking={speaking} color={avatarColorFor(p)} showStatus/>
                            <span className="member-name" style={roleColorStyle(badgeColor(p,badges,ownerStyle))}>
                              {p.name}
                              {isMe ? ' (вы)' : ''}
                            </span>
                            {p.role === 'owner' && <Crown className="owner-crown" aria-label="Владелец" size={14}/>}
                          </div>
                          <div className="member-badges">
                            {p.streaming && <span className="live-pill">В эфире</span>}
                            {p.deafened ? (
                              <HeadphoneOff size={13} color="#ef4444" />
                            ) : p.muted ? (
                              <MicOff size={13} color="#ef4444" />
                            ) : null}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}</React.Fragment>})}
        </div>

        {dock}
      </aside>
      )}

      <main className="main-stage">
        <header className="stage-header">
          <div className="stage-header-left">
            <button
              type="button"
              className="icon-btn"
              onClick={() => setSidebarCollapsed((v) => !v)}
              aria-label={sidebarCollapsed ? 'Показать панель комнат' : 'Свернуть панель комнат'}
              data-tip={sidebarCollapsed ? 'Показать комнаты' : 'Свернуть комнаты'}
              data-tip-pos="bottom"
              data-tip-align="start"
            >
              {sidebarCollapsed ? <PanelLeftOpen size={18} /> : <PanelLeftClose size={18} />}
            </button>
            <Volume2 size={20} color="var(--text-1)" />
            <h2>{currentRoom ? currentRoom.name : 'Голосовые комнаты'}</h2>
            {currentRoom && <span className="stage-count"><Users size={15}/>{activeParticipants.length}</span>}
          </div>

          <div className="network-bar">
            {session.mediaKey&&<span className="secure-call" data-tip="Голос и видео зашифрованы" data-tip-pos="bottom"><ShieldCheck size={18} aria-label="Шифрование медиа включено"/></span>}
            {visibleRoomId && session.ticket && (
              <button
                type="button"
                aria-label="Чат комнаты"
                data-tip={chatOpen ? 'Скрыть чат комнаты' : 'Чат комнаты'}
                data-tip-pos="bottom"
                aria-pressed={chatOpen}
                className="icon-btn chat-toggle-btn"
                onClick={() => setChatOpen(v => !v)}
              >
                <MessageSquare size={18} />
                {!chatOpen && (lobby.unreadByRoom[visibleRoomId] || 0) > 0 && (
                  <span className="chat-unread-dot">
                    {lobby.unreadByRoom[visibleRoomId] > 9 ? '9+' : lobby.unreadByRoom[visibleRoomId]}
                  </span>
                )}
              </button>
            )}
            {session.secureRoles&&<button aria-label="Участники" data-tip={membersOpen && !chatOpen ? 'Скрыть участников' : 'Показать участников'} data-tip-pos="bottom" aria-pressed={membersOpen && !chatOpen} className="icon-btn" onClick={()=>{if(chatOpen){setChatOpen(false);showMembers(true);localStorage.setItem('members','show');}else{localStorage.setItem('members',membersOpen?'hide':'show');showMembers(!membersOpen);}}}><Users size={18}/></button>}
            <QuickSearch rooms={rooms} users={users} session={session} query={query} onQuery={search}
              onRoom={id => { if (!lobbyProblem) void joinVoiceRoom(id); }} onPerson={openProfile}/>
          </div>
        </header>

        <div className="stage-body">
          {notice && <div className="network-notice" role="status">
            <span>{notice}</span>
            <button className="icon-btn" title="Закрыть" onClick={() => setNotice('')}><X size={15} /></button>
          </div>}
          {!lobbyProblem && (lobby.limits.mic || lobby.limits.screen) && <div className="network-notice">
            Ограничения сервера · {[lobby.limits.mic && 'Микрофон', lobby.limits.screen && 'Показ экрана'].filter(Boolean).join(', ')}
          </div>}
          {lobbyProblem && <div className="error-box">{lobbyProblem}
            <button className="btn-ghost btn-xs" onClick={() => void handleDisconnectServer()}>К входу</button>
          </div>}
          {!lobbyProblem && (joiningRoomId || failedAttempts > 0 || offlineAt || voiceConnState === 'reconnecting') && (
            <div className="network-notice pending" role="status"><Loader2 size={16} className="spin" />
              <span>{joinStep || (offlineAt && voiceConnState === 'connected' ? 'Восстанавливаю список комнат. Голос работает.'
                : offlineAt ? 'Сервер недоступен. Восстанавливаю связь…'
                : `Возвращаюсь в голос${failedAttempts ? ' · попытка ' + (failedAttempts + 1) : '…'}`)}
                {outage && backups.length > 0 && voiceConnState !== 'connected' ? ' Резерв включён.' : ''}</span>
              <button type="button" className="btn-ghost btn-xs" onClick={() =>
                offlineAt ? void handleDisconnectServer() : void leaveVoiceRoom()}>
                {offlineAt ? 'Сменить сервер' : 'Отменить'}
              </button>
            </div>
          )}
          {activeRoomId && udpLossWarning !== null && (
            <div className="network-notice pending"><Wifi size={16} />
              <span>{settings.devMode ? `Потери UDP · ${udpLossWarning}%` : 'Звук может прерываться.'}
                {isStreaming || watchedIdentities.length ? ' При смене режима показ экрана остановится.' : ''}</span>
              <button className="btn-ghost btn-xs" onClick={() => updateSettings({ transportMode: 'tcp' })}>
                {settings.devMode ? 'Перейти на TCP' : 'Сменить способ связи'}
              </button>
            </div>
          )}
          {availableUpdate && (
            <div className="update-banner">
              <div className="update-banner-left">
                <Download size={17} color="#a5b4fc" />
                <div>
                  <strong>
                    Доступно обновление Spoke ({availableUpdate.manifest.version},{' '}
                    {(availableUpdate.manifest.sizeBytes / 1024 / 1024).toFixed(1)} МБ)
                  </strong>
                  <span>
                    {availableUpdate.manifest.notes} При перезапуске встроенный сервер остановится, участники отключатся.
                  </span>
                </div>
              </div>
              <button
                type="button"
                className="btn-primary btn-xs"
                disabled={updatingApp}
                onClick={() => void handleApplyUpdate()}
              >
                {updatingApp ? <Loader2 size={14} className="spin" /> : <Download size={14} />}
                <span>{updatingApp ? 'Обновление...' : 'Обновить и перезапустить'}</span>
              </button>
            </div>
          )}
          {updateError && <div className="error-box">Ошибка обновления: {settings.devMode || updateError.includes('остановите свой сервер') ? updateError : 'Попробуйте ещё раз позже.'}</div>}
          {voiceError && <div className="error-box" role="alert">
            <span>{voiceError}</span>
            <button type="button" className="icon-btn" title="Закрыть" onClick={() => setVoiceError(null)}><X size={15}/></button>
          </div>}

          {!visibleRoomId ? (
            <div className="empty-stage">
              <SignalScene/>
              <h3>{joiningRoomId || failedAttempts ? 'Подключение к голосу' : liveName || session.serverName}</h3>
              <p>{joiningRoomId || failedAttempts ? 'Можно отменить попытку и выбрать другую комнату.'
                : call && !here ? 'При входе в комнату звонок на сервере «' + voiceServerName + '» завершится.'
                : 'Выберите комнату, чтобы начать разговор.'}</p>
              {!joiningRoomId && failedAttempts === 0 && !lobbyProblem && suggestedRoom &&
                <button type="button" className="btn-primary" onClick={() => void joinVoiceRoom(suggestedRoom.id)}>
                  <Headphones size={17} /><span>Войти · {suggestedRoom.name}</span>
                </button>}
            </div>
          ) : (
            <>
              {!settings.voiceOnly && availableStreams.length > 0 && (
                <div className="streams-banner-list">
                  {availableStreams.map((stream) => {
                    const isWatching = watchedIdentities.includes(stream.identity);
                    const sTitle = stream.isLocal
                      ? streamTitleRef.current
                      : presenceById.get(stream.identity)?.streamTitle;
                    return (
                      <div key={stream.identity} className="stream-banner">
                        <Tv size={18} color="#a5b4fc" />
                        <div>
                          <strong>
                            {stream.isLocal ? 'Вы показываете экран' : `${stream.name} показывает экран`}
                            {sTitle ? `: ${sTitle}` : ' экран'}
                          </strong>
                        </div>
                        {isWatching ? (
                          <button
                            type="button"
                            className="btn-ghost btn-xs"
                            onClick={() => closeStreamViewer(stream.identity)}
                          >
                            Скрыть
                          </button>
                        ) : (
                          <button type="button" className="btn-primary btn-xs" onClick={() => openStreamViewer(stream)}>
                            {stream.isLocal ? 'Предпросмотр' : 'Смотреть'}
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              {watchedStreamsList.length > 0 && (
                <div className={`streams-grid ${watchedStreamsList.length > 1 ? 'multi' : ''}`}>
                  {watchedStreamsList.map((stream) => {
                    const sTitle = stream.isLocal
                      ? streamTitleRef.current
                      : presenceById.get(stream.identity)?.streamTitle;
                    return (
                      <Suspense fallback={null} key={stream.identity}>
                        <StreamViewer devMode={settings.devMode}
                          streamerName={stream.name}
                          streamTitle={sTitle}
                          videoTrack={watchedTracksMap[stream.identity] || null}
                          isLocal={stream.isLocal}
                          compact={watchedStreamsList.length > 1}
                          bitrateKbps={watchedStreamsList.length === 1 ? netStats.videoBitrateKbps : null}
                          volumePct={settings.streamVolumes[stream.identity] ?? 100}
                          qualityMode={streamQualities[stream.identity] || 'auto'}
                          onQualityChange={(mode) => applyStreamQuality(stream.identity, mode)}
                          onVolumeChange={(pct) => handleStreamVolume(stream.identity, pct)}
                          onClose={() => closeStreamViewer(stream.identity)}
                        />
                      </Suspense>
                    );
                  })}
                </div>
              )}

              <div className={`participants-grid ${watchedStreamsList.length ? 'watching' : 'conversation'}`}
                data-count={activeParticipants.length}>
                {activeParticipants.map((p) => {
                  const isMe = p.identity === settings.identity;
                  const speaking = isMe ? localSpeaking : Boolean(remoteSpeakingMap[p.identity] || p.speaking);

                  return (
                    <div
                      key={p.identity}
                      tabIndex={0}
                      className={`participant-card ${speaking ? 'speaking' : ''}`}
                      style={{ '--participant-color': avatarColorFor(p) } as React.CSSProperties}
                      onKeyDown={(e) => {
                        if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
                          e.preventDefault();
                          openProfile(p.identity);
                        }
                      }}
                      onClick={(e) => {
                        if (!(e.target as HTMLElement).closest('input,button,label')) openProfile(p.identity);
                      }}
                      onContextMenu={(e) => openParticipantMenu(e, p)}
                    >
                      <div className="card-top">
                        <Avatar person={p} session={session} className="big-avatar" speaking={speaking} color={avatarColorFor(p)}/>
                        <div className="card-meta">
                          <strong title={p.name} style={roleColorStyle(badgeColor(p, badges, ownerStyle))}>
                            {p.deafened ? <HeadphoneOff size={15}/> : p.muted ? <MicOff size={15}/> : speaking ? <AudioLines size={15}/> : null}
                            {p.name}
                            {isMe ? ' (вы)' : ''}
                          </strong>
                          <div className="card-status-row">
                            {p.streaming && (
                              <span className="live-pill" title={p.streamTitle ? `В эфире · ${p.streamTitle}` : 'Показ экрана'}>
                                {watchedStreamsList.length ? 'В эфире' : `В эфире${p.streamTitle ? ` · ${p.streamTitle.slice(0, 18)}` : ''}`}
                              </span>
                            )}
                            {p.deafened ? (
                              <span>Звук выключен</span>
                            ) : p.muted ? (
                              <span>Микрофон выкл.</span>
                            ) : speaking ? (
                              !p.streaming && <span style={{ color: '#22c55e' }}>Говорит</span>
                            ) : (
                              <span className="participant-status" title={p.customStatus} data-idle={!p.customStatus && p.status !== 'away' && p.status !== 'dnd'}>
                                {p.customStatus || (p.status==='away'?'Отошёл':p.status==='dnd'?'Не беспокоить':'В комнате')}
                              </span>
                            )}
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>

            </>
          )}
        </div>
        {chatOpen && visibleRoomId && currentRoom && session.ticket ? (
          <Suspense fallback={null}>
            <RoomChat
              roomId={visibleRoomId}
              roomName={currentRoom.name}
              session={session}
              messages={lobby.chatByRoom[visibleRoomId] || []}
              users={users}
              badges={badges}
              ownerStyle={ownerStyle}
              onClose={() => setChatOpen(false)}
            />
          </Suspense>
        ) : membersOpen && session.secureRoles ? (
          <Members session={session} owner={ownerStyle} users={matchingUsers}
            badges={badges} rooms={rooms} drag={drag} menu={openParticipantMenu}/>
        ) : null}
        {!sidebarCollapsed && visibleRoomId && !watchedStreamsList.length && (
          <div className="call-actions" role="group" aria-label="Действия в звонке">
            <button type="button" aria-pressed={muted} disabled={limits.mic} onClick={toggleMute}
              aria-label={limits.mic ? 'Микрофон запрещён на сервере' : muted ? 'Включить микрофон' : 'Выключить микрофон'}>
              {muted ? <MicOff/> : <Mic/>}
            </button>
            <button type="button" aria-pressed={deafened} onClick={toggleDeafen}
              aria-label={deafened ? 'Включить звук' : 'Выключить звук'}>
              {deafened ? <HeadphoneOff/> : <Headphones/>}
            </button>
            {!settings.voiceOnly && <button type="button" className="share-action" aria-pressed={isStreaming}
              disabled={!isStreaming && (limits.screen || voiceConnState !== 'connected')}
              aria-label={isStreaming ? 'Остановить показ' : limits.screen ? 'Показ запрещён на сервере' : 'Показать экран'}
              onClick={() => isStreaming ? void stopScreenShare() : setShowShareModal(true)}>
              {isStreaming ? <MonitorOff/> : <MonitorUp/>}
            </button>}
            <button type="button" className="hang-up" aria-label="Отключиться от голоса" onClick={() => void leaveVoiceRoom()}>
              <PhoneOff/>
            </button>
          </div>
        )}
        {sidebarCollapsed && dock}
      </main>
      {selfPopoverOpen && (
        <Suspense fallback={null}>
        <ProfileCard
          mode="popover"
          person={selfView}
          isSelf
          speaking={here && localSpeaking}
          avatarColor={visibleProfile.avatarColor}
          session={session}
          settings={settings}
          ownerStyle={ownerStyle}
          badges={badges}
          rooms={rooms}
          rank={rank}
          can={can}
          onClose={() => setSelfPopoverOpen(false)}
          onUpdateSettings={updateSettings}
          onUserVolume={handleUserVolume}
          onStreamVolume={handleStreamVolume}
          onCommand={command}
          onModAction={(cmd, target) => {
            if (cmd.action === 'ban') setManagement({ ban: target });
            else void post(session.baseUrl, '/api/manage', { ticket: session.ticket, ...cmd })
              .catch(e => setVoiceError(e instanceof ServerError ? e.message : 'Не удалось применить действие.'));
          }}
        />
        </Suspense>
      )}
      {person && (() => {
        const matchedStream = here && availableStreams.find(s => s.identity === person.identity);
        const isWatching = watchedIdentities.includes(person.identity);
        return (
          <Suspense fallback={null}>
          <ProfileCard
            mode="modal"
            person={person}
            isSelf={person.identity === settings.identity}
            speaking={here ? (person.identity === settings.identity ? localSpeaking : Boolean(remoteSpeakingMap[person.identity] || person.speaking)) : person.speaking}
            avatarColor={avatarColorFor(person)}
            session={session}
            settings={settings}
            ownerStyle={ownerStyle}
            badges={badges}
            rooms={rooms}
            rank={rank}
            can={can}
            hasStream={Boolean(matchedStream)}
            isWatching={isWatching}
            onClose={() => openProfile(undefined)}
            onUpdateSettings={updateSettings}
            onUserVolume={handleUserVolume}
            onStreamVolume={handleStreamVolume}
            onToggleWatch={matchedStream ? () => {
              if (isWatching) closeStreamViewer(person.identity);
              else openStreamViewer(matchedStream);
            } : undefined}
            onCommand={command}
            onModAction={(cmd, target) => {
              if (cmd.action === 'ban') setManagement({ ban: target });
              else void post(session.baseUrl, '/api/manage', { ticket: session.ticket, ...cmd })
                .catch(e => setVoiceError(e instanceof ServerError ? e.message : 'Не удалось применить действие.'));
            }}
          />
          </Suspense>
        );
      })()}
      {editing&&<Dialog onClose={()=>editRoom(null)}>
        <div className="modal delete-room" onClick={e=>e.stopPropagation()}>
          <div className="modal-header"><h2 id="dialog-title">{editing.category?'Категория комнаты':editing.rename?'Переименовать комнату':'Настройки комнаты'}</h2>
            <button className="icon-btn" title="Закрыть" onClick={()=>editRoom(null)}><X size={18}/></button>
          </div>
          <div className="modal-body">
            {editing.rename?<form className="manage-line" onSubmit={async e=>{
              e.preventDefault();
              const name=String(new FormData(e.currentTarget).get('name')).trim();
              if(name||editing.category){
                const ok = await command({action:editing.category?'category':'room',room:editing.room.id,name});
                if (ok) pushToast(editing.category ? (name ? `Категория: ${name}` : 'Категория убрана') : 'Комната переименована', 'success');
                editRoom(null);
              }
            }}>
              <input autoFocus onFocus={e=>e.target.select()} type="text" name="name" required={!editing.category} maxLength={32} defaultValue={editing.category?editing.room.category||'':editing.room.name} placeholder="Пусто — без категории" list={editing.category?'category-list':undefined}/>
              {editing.category&&<datalist id="category-list">{grouped.filter(Boolean).map(c=><option key={c} value={c}/>)}</datalist>}
              <button className="btn-primary">Сохранить</button>
            </form>:<RoomAccess expanded room={editing.room} badges={badges} run={async cmd=>{await command(cmd);editRoom(null)}}/>}
          </div>
        </div>
      </Dialog>}
      {deleting&&<Dialog onClose={()=>{if(!removing)askDelete(null)}}>
        <div className="modal delete-room" onClick={e=>e.stopPropagation()}>
          <div className="modal-body"><h2 id="dialog-title">Удалить комнату?</h2>
            <p>Комната «{deleting.name}» будет удалена. Участники отключатся от голоса. Отменить удаление нельзя.</p>
          </div>
          <div className="modal-footer"><button className="btn-ghost" autoFocus disabled={removing} onClick={()=>askDelete(null)}>Отмена</button>
            <button className="btn-danger" disabled={removing} onClick={async()=>{
              setRemoving(true);
              const deletedName = deleting.name;
              const ok = await command({action:'delete',room:deleting.id});
              setRemoving(false);
              askDelete(null);
              if (ok) pushToast(`Комната «${deletedName}» удалена`, 'info');
            }}>Удалить комнату</button></div>
        </div>
      </Dialog>}
      {roomMenu&&<FloatingMenu x={roomMenu.x} y={roomMenu.y} className="context-menu mod-actions room-popup">
        {roomMenu.r&&<>
          <strong>{roomMenu.r.name}</strong>
          <button onClick={()=>roomMenu.r!.id===visibleRoomId?void leaveVoiceRoom():void joinVoiceRoom(roomMenu.r!.id)}><Volume2 size={15}/>{roomMenu.r.id===visibleRoomId?'Отключиться':'Подключиться'}</button>
          <button onClick={()=>handleCopyInvite(roomMenu.r!.id)}><UserRoundPlus size={15}/>Пригласить в комнату</button>
          {mayManage&&<>
            <div className="menu-sep" role="separator"/>
            <button onClick={()=>editRoom({room:roomMenu.r!,rename:true})}><Pencil size={15}/>Переименовать</button>
            <button onClick={()=>editRoom({room:roomMenu.r!,rename:true,category:true})}><Folder size={15}/>Категория…</button>
            <button onClick={()=>editRoom({room:roomMenu.r!,rename:false})}><SlidersHorizontal size={15}/>Настройки комнаты</button>
            {rooms.length>1&&<>
              <div className="menu-sep" role="separator"/>
              <button className="mod-danger" onClick={()=>askDelete(roomMenu.r!)}><Trash2 size={15}/>Удалить комнату…</button>
            </>}
          </>}
        </>}
      </FloatingMenu>}

      {contextMenu && (() => {
        const target = users.find(p => p.identity === contextMenu.participant.identity) ?? contextMenu.participant;
        const vol = settings.userVolumes[target.identity] ?? 100;
        const streamVol = settings.streamVolumes[target.identity] ?? 100;
        const matchedStream = here && availableStreams.find((s) => s.identity === target.identity);
        const isWatching = watchedIdentities.includes(target.identity);
        return (
          <FloatingMenu
            x={contextMenu.x}
            y={contextMenu.y}
            className="context-menu"
            onClick={(e) => e.stopPropagation()}
          >
            <button type="button" className="context-menu-header" title="Открыть профиль"
              onClick={() => { setContextMenu(null); openProfile(target.identity); }}>
              <Avatar person={target} session={session} color={avatarColorFor(target)} showStatus/>
              <div className="context-menu-title">
                <strong>{target.name}</strong>
                {target.streaming && target.streamTitle && <span>В эфире • {target.streamTitle}</span>}
              </div>
            </button>

            <details className="profile-roles"><summary>Роли</summary>{target.role==='owner'&&<p style={roleColorStyle(ownerStyle.color)}>{ownerStyle.name}</p>}
              {badges.map((b,i)=>can('roles')&&rank<i&&b.id!=='all'&&canModerate(session,target,rank)?
                <label key={b.id} style={roleColorStyle(b.color)}><input type="checkbox" checked={target.badges?.includes(b.id)||false}
                 onChange={e=>void command({action:'assign',identity:target.identity,badge:b.id,enabled:e.target.checked})}/> {b.name}</label>
                :target.badges?.includes(b.id)?<p key={b.id} style={roleColorStyle(b.color)}>{b.name}</p>:null)}
            </details>
            {canModerate(session,target,rank) && <Actions can={can} person={target} run={cmd => {
              setContextMenu(null);
              if (cmd.action === 'ban') setManagement({ ban: target });
              else void post(session.baseUrl, '/api/manage', { ticket:session.ticket, ...cmd })
                .catch(e => setVoiceError(e instanceof ServerError ? e.message : 'Не удалось применить действие.'));
            }}/>}
            <div className="context-menu-section">
              <div className="field-row">
                <span>Громкость голоса</span>
                <span className="vol-label">{vol}%</span>
              </div>
              <input
                type="range"
                min={0}
                max={200}
                value={vol}
                onChange={(e) => handleUserVolume(target.identity, Number(e.target.value))}
              />
              <button
                type="button"
                className="context-menu-btn"
                onClick={() => handleUserVolume(target.identity, 'toggle')}
              >
                {vol === 0 ? <Volume2 size={14} /> : <VolumeX size={14} />}
                <span>{vol === 0 ? 'Включить голос участника' : 'Выключить голос для себя'}</span>
              </button>
            </div>

            {!settings.voiceOnly && matchedStream && (
              <div className="context-menu-section">
                <button
                  type="button"
                  className="context-menu-btn"
                  onClick={() => {
                    if (isWatching) closeStreamViewer(target.identity);
                    else openStreamViewer(matchedStream);
                    setContextMenu(null);
                  }}
                >
                  <Tv size={14} />
                  <span>{isWatching ? 'Скрыть показ' : 'Смотреть экран'}</span>
                </button>
                <div className="field-row" style={{ marginTop: 4 }}>
                  <span>Громкость трансляции</span>
                  <span className="vol-label">{streamVol}%</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={200}
                  value={streamVol}
                  onChange={(e) => handleStreamVolume(target.identity, Number(e.target.value))}
                />
              </div>
            )}
          </FloatingMenu>
        );
      })()}

      {management && <Suspense fallback={null}><Management owner={ownerStyle} session={session} rooms={rooms} identity={settings.identity}
        serverName={liveName || session.serverName} serverIcon={serverIcon} initialBan={management.ban}
        onClose={() => setManagement(null)} badges={badges} rank={rank} can={can} initialTab={management.tab??3} focusRoom={management.room} remove={management.remove}
        rotated={async (password, mediaKey) => {
          if (here) await leaveVoiceRoom(true);
          const fresh = await login({ address: session.savedAddress, fingerprint: session.fingerprint,
            lan: session.lan, hostId: session.hostId, password, mediaKey });
          enterServer(fresh, {}, false);
          setManagement(null);
          setNotice('Приглашения заменены. Отправьте участникам новые ссылки.');
        }}/></Suspense>}
      {showShareModal && !settings.voiceOnly && (
        <Suspense fallback={null}>
        <ScreenShareModal devMode={settings.devMode}
          preset={settings.sharePreset}
          isSwitching={isStreaming}
          onClose={() => setShowShareModal(false)}
          onStart={(sourceId, sourceName, preset) => void startScreenShare(sourceId, sourceName, preset)}
        />
        </Suspense>
      )}

      {settingsModal}
      {toastStack}
    </div>
  );
};
