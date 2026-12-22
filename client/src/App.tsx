import { mediaRoom } from './network/media';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
  Radio,
  Link2,
  Check,
  Download,
  Loader2,
  PanelLeftClose,
  PanelLeftOpen,
  RefreshCw,
  ShieldCheck,
  X,
} from 'lucide-react';
import { HostPanel } from './components/HostPanel';
import { ConnectScreen } from './components/ConnectScreen';
import { ScreenShareModal } from './components/ScreenShareModal';
import { SettingsModal } from './components/SettingsModal';
import { StreamViewer } from './components/StreamViewer';
import { MicPipeline, type ActiveDenoiserStatus } from './audio/micPipeline';
import { NativeLoopbackAudio } from './audio/loopbackPlayer';
import { RemoteAudioManager } from './audio/remoteAudioManager';
import { playCue, setSoundsEnabled } from './audio/sounds';
import { collectPeerStats, hasActiveMedia, setTransportMode } from './network/transportPatch';
import { asWebSocket, fallbackServers, getRelay, login, post, savedLogin, ServerError, type Login } from './network/endpoints';
import { rtcOptions } from './network/checkVoice';
import { retryDelay, routeLabel, routesFor, shouldRetryVoice } from './network/policy';
import { useLobby } from './network/useLobby';
import {
  buildInviteString,
  DEFAULT_SETTINGS,
  loadUserSettings,
  normalizeServerUrl,
  pickAvatarColorForIdentity,
  saveUserSettings,
} from './settings';
import type {
  NetDiagnostics,
  ParticipantPresence,
  RoomInfo,
  ServerSession,
  UpdateManifest,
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

function initialsOf(name: string): string {
  const clean = name.trim();
  if (!clean) return '?';
  const parts = clean.split(/\s+/);
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
  return clean.slice(0, 2).toUpperCase();
}

export const App: React.FC = () => {
  const [settingsLoaded, setSettingsLoaded] = useState(false);
  const [settings, setSettings] = useState<UserSettings>(DEFAULT_SETTINGS);
  const settingsRef = useRef<UserSettings>(DEFAULT_SETTINGS);

  const [session, setSession] = useState<ServerSession | null>(null);
  const [networkTab, setNetworkTab] = useState(false);
  const [notice, setNotice] = useState('');
  const [joinStep, setJoinStep] = useState('');
  const [failedAttempts, setFailedAttempts] = useState(0);
  const [failedAt, setFailedAt] = useState<number | null>(null);
  const attemptRef = useRef<AbortController | null>(null);
  const preferTcpRef = useRef(false);
  const backupStarted = useRef(false);
  const lastSwitchRef = useRef(0);
  const [rooms, setRooms] = useState<RoomInfo[]>([]);
  const [onlineCount, setOnlineCount] = useState(0);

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
  const [inviteCopied, setInviteCopied] = useState(false);

  const [showShareModal, setShowShareModal] = useState(false);
  const [showSettingsModal, setShowSettingsModal] = useState(false);
  const showSettingsModalRef = useRef(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    participant: ParticipantPresence;
  } | null>(null);
  const [addingRoom, setAddingRoom] = useState(false);
  const [newRoomName, setNewRoomName] = useState('');
  const [availableUpdate, setAvailableUpdate] = useState<UpdateManifest | null>(null);
  const [updatingApp, setUpdatingApp] = useState(false);
  const [updateError, setUpdateError] = useState<string | null>(null);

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

  const wsRef = useRef<WebSocket | null>(null);
  const lkRoomRef = useRef<Room | null>(null);
  const micPipelineRef = useRef<MicPipeline>(new MicPipeline());
  const nativeLoopbackRef = useRef<NativeLoopbackAudio>(new NativeLoopbackAudio());
  const publishedMicRef = useRef<LocalAudioTrack | null>(null);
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
      const ws = wsRef.current;
      if (!ws || ws.readyState !== WebSocket.OPEN) return;
      ws.send(
        JSON.stringify({
          type: 'presence',
          name: settingsRef.current.displayName,
          avatarColor: settingsRef.current.avatarColor,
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
          setAvailableUpdate(data.manifest);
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

  const handleApplyUpdate = useCallback(async () => {
    if (!session || !availableUpdate || !window.vcAPI?.applyUpdate) return;
    setUpdatingApp(true);
    setUpdateError(null);
    const res = await window.vcAPI.applyUpdate({
      packageUrl: `${session.baseUrl}/api/update/package`,
      password: session.password,
      manifest: availableUpdate,
    });
    if (!res.ok) {
      setUpdatingApp(false);
      setUpdateError(res.error || 'Не удалось установить обновление');
    }
  }, [session, availableUpdate]);

  // Sync displayName and avatarColor changes live to coordinator WS
  useEffect(() => {
    if (!session) return;
    sendPresence();
  }, [settings.displayName, settings.avatarColor, session, sendPresence]);

  // Close participant context menu on outside click or Escape
  useEffect(() => {
    if (!contextMenu) return;
    const onClose = () => setContextMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setContextMenu(null);
    };
    window.addEventListener('click', onClose);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('click', onClose);
      window.removeEventListener('keydown', onKey);
    };
  }, [contextMenu]);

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
      } else if (!next && mutedRef.current) {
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

  const { connected: lobbyConnected, problem: lobbyProblem, offlineAt } =
    useLobby(session, wsRef, sendPresence, settings.identity, settingsRef, setRooms, setOnlineCount);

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
        name: settingsRef.current.displayName,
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
      if (!silent) playCue('leave');
    },
    [stopScreenShare, sendPresence],
  );

  // Start / restart processed mic pipeline and publish into active LiveKit room
  const publishProcessedMic = useCallback(
    async (room: Room) => {
      const cfg = settingsRef.current;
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

      if (lkRoomRef.current !== room || manualLeaveRef.current) {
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

      await room.localParticipant.publishTrack(localAudio, {
        source: Track.Source.Microphone,
        dtx: true,
        red: true,
        audioPreset: { maxBitrate: cfg.voiceOnly ? 20_000 : 64_000 },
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
      if (!session || attemptRef.current || (!forceRejoin && activeRoomIdRef.current === roomId &&
          lkRoomRef.current?.state === ConnectionState.Connected)) return;
      const attempt = new AbortController();
      const { signal } = attempt;
      attemptRef.current = attempt;
      if (!forceRejoin) {
        preferTcpRef.current = false;
        setFailedAttempts(0);
        setFailedAt(null);
      }
      manualLeaveRef.current = false;
      desiredRoomIdRef.current = roomId;
      setJoiningRoomId(roomId);
      setVoiceError(null);
      setUdpLossWarning(null);
      udpHighLossStreakRef.current = 0;
      try {
        if (lkRoomRef.current) await leaveVoiceRoom(true, true);
        signal.throwIfAborted();
        setVoiceConnState('connecting');
        setJoinStep('Запрашиваю доступ в комнату');
        const data = await post(session.baseUrl, '/api/token', {
          password: session.password, encryptedMedia: !!session.mediaKey, roomId,
          identity: settingsRef.current.identity, displayName: settingsRef.current.displayName,
        }, signal);
        signal.throwIfAborted();
        const modern = session.protocolVersion >= 2;
        const turn = modern ? getRelay(data.turn) : null;
        const wsUrl = modern ? asWebSocket(session.baseUrl) : data.livekitUrl;
        if (!modern && (new URL(wsUrl).protocol !== 'ws:' ||
            new URL(wsUrl).hostname !== new URL(session.baseUrl).hostname)) {
          throw new ServerError(400, 'Голосовой сервер не совпадает с адресом подключения.');
        }
        const { transportMode } = settingsRef.current;
        const routes = routesFor(transportMode, turn, preferTcpRef.current);
        for (const route of routes) {
          signal.throwIfAborted();
          setJoinStep(settingsRef.current.devMode ? 'Подключаю голос · ' + routeLabel(route) : 'Подключаю голос…');
          const room = await mediaRoom(session.mediaKey, {
            adaptiveStream: false, dynacast: true,
            publishDefaults: { simulcast: false, backupCodec: false },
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
          try {
            await publishProcessedMic(room);
          } catch {
            if (!signal.aborted) setVoiceError('Режим прослушивания. Проверьте микрофон и доступ к нему в Windows.');
          }
          signal.throwIfAborted();
          if (room.state === ConnectionState.Disconnected) throw new Error('Голосовой сервер отключился.');
          activeRoomIdRef.current = roomId;
          setActiveRoomId(roomId);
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
        if (lkRoomRef.current) await leaveVoiceRoom(true, true);
        if (signal.aborted) return;
        setJoinStep('');
        if (err instanceof ServerError && err.terminal) {
          desiredRoomIdRef.current = null;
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
    [session, leaveVoiceRoom, publishProcessedMic, refreshAvailableStreams, sendPresence, trackRoom],
  );

  // LiveKit owns Reconnecting and SignalReconnecting. Retry only after it has given up.
  useEffect(() => {
    if (!session || !lobbyConnected || lobbyProblem || !desiredRoomIdRef.current || joiningRoomId) return;
    if (!shouldRetryVoice(lkRoomRef.current?.state, !!attemptRef.current, manualLeaveRef.current)) return;
    const timer = window.setTimeout(() => {
      const room = desiredRoomIdRef.current;
      if (room && shouldRetryVoice(lkRoomRef.current?.state, !!attemptRef.current, manualLeaveRef.current)) {
        void joinVoiceRoom(room, true);
      }
    }, retryDelay(failedAttempts));
    return () => clearTimeout(timer);
  }, [session, lobbyConnected, lobbyProblem, voiceConnState, joiningRoomId, joinVoiceRoom, failedAttempts]);

  // Start or hot-swap screen share from selected window/monitor (keeps viewers connected)
  const startScreenShare = useCallback(
    async (sourceId: string, sourceName: string, preset: UserSettings['sharePreset']) => {
      setShowShareModal(false);
      if (settingsRef.current.voiceOnly) return;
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

          await room.localParticipant.publishTrack(localVideo, {
            source: Track.Source.ScreenShare,
            simulcast: false,
            backupCodec: false,
            scalabilityMode: 'L1T1',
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
            !attemptRef.current && lobbyConnected && Date.now() - lastSwitchRef.current > 60_000) {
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
    }, 2000);
    return () => { cancelled = true; clearInterval(timer); };
  }, [activeRoomId, voiceConnState, lobbyConnected, joinVoiceRoom]);

  // Auto-reconnect current voice room seamlessly when user toggles UDP <-> TCP
  useEffect(() => {
    if (!settingsLoaded) return;
    if (prevTransportRef.current === settings.transportMode) return;
    prevTransportRef.current = settings.transportMode;
    preferTcpRef.current = false;
    const curRoom = activeRoomIdRef.current;
    if (curRoom && session) {
      void joinVoiceRoom(curRoom, true);
    }
  }, [settingsLoaded, settings.transportMode, session, joinVoiceRoom]);

  // Keep Electron System Tray icon, tooltip, and checkboxes in sync
  useEffect(() => {
    if (!settingsLoaded || !window.vcAPI) return;
    const roomObj = rooms.find((r) => r.id === activeRoomId);
    void window.vcAPI.updateTrayState({
      inVoice: Boolean(activeRoomId),
      roomName: roomObj?.name || null,
      muted,
      deafened,
      minimizeToTray: settings.minimizeToTray,
    });
  }, [settingsLoaded, activeRoomId, rooms, muted, deafened, settings.minimizeToTray]);

  const handleUserVolume = useCallback(
    (identity: string, pct: number) => {
      remoteAudioRef.current.setVolume(identity, 'voice', pct);
      updateSettings({
        userVolumes: { ...settingsRef.current.userVolumes, [identity]: pct },
      });
    },
    [updateSettings],
  );

  const handleStreamVolume = useCallback(
    (identity: string, pct: number) => {
      remoteAudioRef.current.setVolume(identity, 'stream', pct);
      updateSettings({
        streamVolumes: { ...settingsRef.current.streamVolumes, [identity]: pct },
      });
    },
    [updateSettings],
  );

  const handleCreateRoom = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!session || !newRoomName.trim()) return;
    try {
      const res = await fetch(`${session.baseUrl}/api/rooms`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: session.password, name: newRoomName.trim() }),
        redirect: 'error', signal: AbortSignal.timeout(7000),
      });
      const data = await res.json();
      if (data.ok && Array.isArray(data.rooms)) {
        setRooms(data.rooms);
      }
      setNewRoomName('');
      setAddingRoom(false);
    } catch {
      // ignore
    }
  };

  const handleDeleteRoom = async (roomId: string) => {
    if (!session) return;
    if (activeRoomId === roomId) {
      await leaveVoiceRoom();
    }
    try {
      await fetch(`${session.baseUrl}/api/rooms/${encodeURIComponent(roomId)}`, {
        method: 'DELETE', redirect: 'error', signal: AbortSignal.timeout(7000),
        headers: { 'X-VC-Password': session.password },
      });
    } catch {
      // ignore
    }
  };

  const switchRef = useRef<AbortController | null>(null);
  const enterServer = useCallback((data: Login, preferences: Partial<UserSettings>, backup: boolean) => {
    const { session: next, rooms: list } = data;
    const target = backup ? desiredRoomIdRef.current : null;
    backupStarted.current = false;
    setFailedAttempts(0);
    setFailedAt(null);
    setVoiceError(null);
    setOnlineCount(0);
    setShowSettingsModal(false);
    setContextMenu(null);
    setRooms(list);
    setSession(next);
    if (backup) {
      mutedRef.current = true;
      setMuted(true);
      micPipelineRef.current.updateControls({ muted: true });
      const room = target && list.some(r => r.id === target) ? target : null;
      desiredRoomIdRef.current = room;
      manualLeaveRef.current = !room;
      setNotice(`Резервный сервер «${next.serverName}». Микрофон выключен.${room ? '' : ' Выберите комнату.'}`);
      updateSettings(preferences);
    } else {
      setNotice('');
      updateSettings({
        ...preferences,
        serverAddress: next.savedAddress, lan: next.lan, mediaKey: next.mediaKey, password: next.password, fingerprint: next.fingerprint,
        savedServers: savedLogin(data, settingsRef.current.savedServers),
      });
    }
  }, [updateSettings]);

  const handleDisconnectServer = async () => {
    switchRef.current?.abort();
    setAllowAutoConnectNow(false);
    setSession(null);
    setNotice('');
    setRooms([]);
    await leaveVoiceRoom(true);
  };

  const backups = useMemo(() => fallbackServers(settings.savedServers, session?.savedAddress || ''),
    [settings.savedServers, session]);
  const outage = offlineAt ?? failedAt;
  // Stay on the current host as long as media still works. Never try an unmarked server.
  useEffect(() => {
    if (!session || lobbyProblem || !outage || !backups.length) return;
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
  }, [session, lobbyProblem, outage, backups, enterServer, leaveVoiceRoom]);

  const handleCopyInvite = useCallback(() => {
    if (!session) return;
    if (session.protocolVersion >= 3 && !session.guestPassword) return;
    const invite = buildInviteString(session.inviteAddress, session.guestPassword || session.password,
      session.inviteAddress === session.baseUrl || /^https:\/\/[0-9.]+(:\d+)?$/.test(session.inviteAddress)
        ? session.fingerprint : undefined, session.lan, session.mediaKey);
    void (window.vcAPI ? window.vcAPI.copyInvite(invite) : navigator.clipboard.writeText(invite)).then(() => {
      setInviteCopied(true);
      setTimeout(() => setInviteCopied(false), 1800);
    }).catch(() => setVoiceError('Не удалось скопировать приглашение.'));
  }, [session]);

  const currentRoom = useMemo(() => rooms.find((r) => r.id === activeRoomId) || null, [rooms, activeRoomId]);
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

  if (!settingsLoaded) {
    return <div className="connect-shell">Загрузка...</div>;
  }

  if (!session) {
    return (
      <ConnectScreen
        settings={settings}
        allowAutoConnectNow={allowAutoConnectNow}
        onSavedChange={savedServers => {
          const retained = savedServers.some(s => normalizeServerUrl(s.address) === normalizeServerUrl(settings.serverAddress));
          updateSettings(retained ? { savedServers } : { savedServers, serverAddress: '', password: '', fingerprint: undefined, lan: undefined, mediaKey: undefined });
        }}
        onConnected={enterServer}
      />
    );
  }

  const mayManage = session.role === 'owner' || session.role === 'admin' || session.protocolVersion < 3;
  const activeParticipants: ParticipantPresence[] = currentRoom?.participants || [];

  const avatarColorFor = (p: { identity: string; avatarColor?: string | null }) =>
    p.identity === settings.identity
      ? settings.avatarColor
      : p.avatarColor || pickAvatarColorForIdentity(p.identity);

  const openParticipantMenu = (e: React.MouseEvent, p: ParticipantPresence) => {
    if (p.identity === settings.identity) return;
    e.preventDefault();
    e.stopPropagation();
    const menuW = 248;
    const menuH = 190;
    const x = Math.min(e.clientX, window.innerWidth - menuW - 12);
    const y = Math.min(e.clientY, window.innerHeight - menuH - 12);
    setContextMenu({ x: Math.max(8, x), y: Math.max(8, y), participant: p });
  };

  return (
    <div className="app-shell">
      {!sidebarCollapsed && (
      <aside className="sidebar">
        <div className="server-bar">
          <div className="server-title">
            <strong>{session.serverName}</strong>
            <div className="server-sub">
              <span className={`dot-online ${lobbyConnected ? '' : 'dot-warn'}`} />
              <span>{lobbyProblem ? 'Сеанс завершён' : lobbyConnected ? `В сети · ${onlineCount}` : 'Восстанавливаю связь…'}</span>
            </div>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 2 }}>
            <button
              className={`icon-btn ${inviteCopied ? 'active' : ''}`}
              onClick={handleCopyInvite}
              title={inviteCopied ? 'Приглашение скопировано!' : 'Скопировать приглашение с паролем'}
            >
              {inviteCopied ? <Check size={16} color="#22c55e" /> : <Link2 size={16} />}
            </button>
            <button className="icon-btn" onClick={handleDisconnectServer} title="Выйти с сервера">
              <LogOut size={16} />
            </button>
          </div>
        </div>

        <div className="rooms-section">
          <div className="rooms-header">
            <span>Голосовые комнаты</span>
            {mayManage && <button
              className="icon-btn"
              style={{ width: 24, height: 24 }}
              onClick={() => setAddingRoom((v) => !v)}
              title="Создать комнату"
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

          {rooms.map((room) => {
            const isActive = room.id === activeRoomId;
            return (
              <div key={room.id} className="room-block">
                <button
                  type="button"
                  className={`room-item ${isActive ? 'active' : ''}`}
                  onClick={() => void joinVoiceRoom(room.id)}
                  disabled={!!joiningRoomId || !!lobbyProblem}
                >
                  <div className="room-item-left">
                    <Volume2 size={16} />
                    <span>{room.name}</span>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                    {room.participants.length > 0 && <span className="room-count">{room.participants.length}</span>}
                    {mayManage && !room.isDefault && (
                      <span
                        className="icon-btn room-del"
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleDeleteRoom(room.id);
                        }}
                        title="Удалить комнату"
                      >
                        <Trash2 size={13} />
                      </span>
                    )}
                  </div>
                </button>

                {room.participants.length > 0 && (
                  <div className="room-members">
                    {room.participants.map((p) => {
                      const isMe = p.identity === settings.identity;
                      const speaking = isMe ? localSpeaking : Boolean(remoteSpeakingMap[p.identity] || p.speaking);
                      return (
                        <div
                          key={p.identity}
                          className="member-row"
                          onContextMenu={(e) => openParticipantMenu(e, p)}
                          title={
                            p.streaming && p.streamTitle
                              ? `${p.name} • Показывает экран · ${p.streamTitle}${isMe ? '' : ' (правой кнопкой: громкость)'}`
                              : isMe
                                ? p.name
                                : `${p.name} (правой кнопкой: громкость)`
                          }
                        >
                          <div className="member-left">
                            <div
                              className={`mini-avatar ${speaking ? 'speaking' : ''}`}
                              style={{ backgroundColor: avatarColorFor(p) }}
                            >
                              {initialsOf(p.name)}
                            </div>
                            <span className="member-name">
                              {p.name}
                              {isMe ? ' (вы)' : ''}
                            </span>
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
          })}
        </div>

      </aside>
      )}

      <main className="main-stage">
        <header className="stage-header">
          <div className="stage-header-left">
            <button
              type="button"
              className="icon-btn"
              onClick={() => setSidebarCollapsed((v) => !v)}
              title={sidebarCollapsed ? 'Показать панель комнат' : 'Свернуть панель комнат'}
            >
              {sidebarCollapsed ? <PanelLeftOpen size={18} /> : <PanelLeftClose size={18} />}
            </button>
            <Volume2 size={18} color="var(--text-1)" />
            <h2>{currentRoom ? currentRoom.name : 'Голосовые комнаты'}</h2>
          </div>

          <div className="network-bar">
            {session.mediaKey && <ShieldCheck size={17} color="#78ddb0" aria-label="Шифрование медиа включено"/>}
            <HostPanel onStop={async invite => {
              const pin = new URL(invite).searchParams.get('fp');
              if (pin && pin === session.fingerprint) await handleDisconnectServer();
            }}/>
            <button type="button" className={`voice-toggle ${settings.voiceOnly ? 'enabled' : ''}`}
              aria-pressed={settings.voiceOnly}
              title="Экономить трафик и отключить показ и просмотр экрана"
              onClick={() => updateSettings({ voiceOnly: !settings.voiceOnly })}>
              <Headphones size={14} /> Только голос
            </button>
            <button type="button" title="Открыть диагностику связи"
              className={`connection-summary ${lobbyProblem ? 'bad' : !lobbyConnected || joiningRoomId || failedAttempts ||
                (activeRoomId && voiceConnState !== 'connected') || udpLossWarning !== null ||
                (netStats.packetLossPct ?? 0) >= 5 || (netStats.rttMs ?? 0) >= 250 ? 'unstable' : ''}`}
              onClick={() => { setNetworkTab(true); setShowSettingsModal(true); }}>
              {activeRoomId ? <Wifi size={15} /> : session.protocolVersion >= 2 ? <ShieldCheck size={15} /> : <Wifi size={15} />}
              {lobbyProblem ? 'Нет связи' : joiningRoomId ? 'Подключение' : !lobbyConnected || failedAttempts > 0 ||
                (activeRoomId && voiceConnState !== 'connected') ? 'Восстановление' :
                !settings.devMode ? session.protocolVersion < 2 ? 'Без защиты' :
                  udpLossWarning !== null || (netStats.packetLossPct ?? 0) >= 5 || (netStats.rttMs ?? 0) >= 250
                    ? 'Есть перебои' : 'На связи' :
                activeRoomId ? (netStats.protocol === '—' ? 'Голос' : netStats.protocol) : session.protocolVersion >= 2 ? 'HTTPS' : 'HTTP'}
              {settings.devMode && activeRoomId && voiceConnState === 'connected' && netStats.rttMs !== null && <span>{netStats.rttMs} мс</span>}
            </button>
          </div>
        </header>

        <div className="stage-body">
          {notice && <div className="network-notice" role="status">
            <span>{notice}</span>
            <button className="icon-btn" title="Закрыть" onClick={() => setNotice('')}><X size={15} /></button>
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
                    Доступно обновление Spoke ({availableUpdate.version},{' '}
                    {(availableUpdate.sizeBytes / 1024 / 1024).toFixed(1)} МБ)
                  </strong>
                  <span>
                    {availableUpdate.notes || 'Обновление скачивается прямо с сервера и перезапустит клиент за пару секунд.'}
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
          {voiceError && <div className="error-box">{voiceError}</div>}

          {!activeRoomId ? (
            <div className="empty-stage">
              <div className="connect-logo">
                <Radio size={28} />
              </div>
              <h3>{joiningRoomId || failedAttempts ? 'Подключение к голосу' : session.serverName}</h3>
              <p>{joiningRoomId || failedAttempts ? 'Можно отменить попытку и выбрать другую комнату.'
                : 'Выберите комнату, чтобы начать разговор.'}</p>
              {!joiningRoomId && failedAttempts === 0 && !lobbyProblem && rooms.length > 0 &&
                (() => {
                  const first = rooms.find(r => r.participants.length > 0) || rooms.find(r => r.id === 'main') || rooms[0];
                  return <button type="button" className="btn-primary" onClick={() => void joinVoiceRoom(first.id)}>
                    <Headphones size={16} /> Войти · {first.name}
                  </button>;
                })()}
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
                      <StreamViewer devMode={settings.devMode}
                        key={stream.identity}
                        streamerName={stream.name}
                        streamTitle={sTitle}
                        videoTrack={watchedTracksMap[stream.identity] || null}
                        isLocal={stream.isLocal}
                        compact={watchedStreamsList.length > 1}
                        bitrateKbps={watchedStreamsList.length === 1 ? netStats.videoBitrateKbps : null}
                        volumePct={settings.streamVolumes[stream.identity] ?? 100}
                        onVolumeChange={(pct) => handleStreamVolume(stream.identity, pct)}
                        onClose={() => closeStreamViewer(stream.identity)}
                      />
                    );
                  })}
                </div>
              )}

              <div className={`participants-grid ${!watchedStreamsList.length && activeParticipants.length <= 6 ? 'conversation' : ''}`}>
                {activeParticipants.map((p) => {
                  const isMe = p.identity === settings.identity;
                  const speaking = isMe ? localSpeaking : Boolean(remoteSpeakingMap[p.identity] || p.speaking);
                  const vol = settings.userVolumes[p.identity] ?? 100;

                  return (
                    <div
                      key={p.identity}
                      className={`participant-card ${speaking ? 'speaking' : ''}`}
                      onContextMenu={(e) => openParticipantMenu(e, p)}
                    >
                      <div className="card-top">
                        <div className="big-avatar" style={{ '--avatar': avatarColorFor(p) } as React.CSSProperties}>
                          {initialsOf(p.name)}
                        </div>
                        <div className="card-meta">
                          <strong>
                            {p.name}
                            {isMe ? ' (вы)' : ''}
                          </strong>
                          <div className="card-status-row">
                            {p.streaming && (
                              <span className="live-pill" title={p.streamTitle || 'Показ экрана'}>
                                В эфире{p.streamTitle ? ` • ${p.streamTitle.slice(0, 18)}` : ''}
                              </span>
                            )}
                            {p.deafened ? (
                              <span>Звук выключен</span>
                            ) : p.muted ? (
                              <span>Микрофон выкл.</span>
                            ) : speaking ? (
                              <span style={{ color: '#22c55e' }}>Говорит</span>
                            ) : (
                              <span>В комнате</span>
                            )}
                          </div>
                        </div>
                      </div>

                      {!isMe && (
                        <div className="card-vol-row">
                          <button
                            type="button"
                            className="icon-btn"
                            style={{ width: 26, height: 26 }}
                            onClick={() => handleUserVolume(p.identity, vol > 0 ? 0 : 100)}
                            title="Выключить голос для себя"
                          >
                            {vol === 0 ? <VolumeX size={15} color="#ef4444" /> : <Volume2 size={15} />}
                          </button>
                          <input
                            type="range"
                            aria-label={`Громкость · ${p.name}`}
                            min={0}
                            max={200}
                            value={vol}
                            onChange={(e) => handleUserVolume(p.identity, Number(e.target.value))}
                          />
                          <span className="vol-label">{vol}%</span>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
              {activeParticipants.length === 1 && activeParticipants[0].identity === settings.identity &&
                !isStreaming && lobbyConnected && (
                <button className="invite-friend btn-ghost" onClick={handleCopyInvite} title="Скопировать приглашение с паролем">
                  {inviteCopied ? <Check size={16}/> : <Link2 size={16}/>}
                  {inviteCopied ? 'Приглашение скопировано' : 'Скопировать приглашение'}
                </button>
              )}
            </>
          )}
        </div>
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
                  <div className="voice-status-room">
                    {currentRoom?.name || activeRoomId}
                  </div>
                </div>
                <button
                  type="button"
                  className="icon-btn danger"
                  onClick={() => void leaveVoiceRoom()}
                  title="Отключиться от голоса"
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
                      onClick={() => setShowShareModal(true)}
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
                  <button type="button" className="btn-ghost btn-xs" onClick={() => setShowShareModal(true)}>
                    <MonitorUp size={14} /> Показать экран
                  </button>
                )}
              </div>
            </div>
          )}

          <div className="user-dock">
            <div className="user-info">
              <div
                className={`mini-avatar ${localSpeaking ? 'speaking' : ''}`}
                style={{ backgroundColor: settings.avatarColor }}
              >
                {initialsOf(settings.displayName)}
              </div>
              <div className="user-name-wrap">
                <strong>{settings.displayName}</strong>
                <span>
                  {!settings.devMode ? deafened ? 'Звук выключен' : muted ? 'Микрофон выключен'
                    : settings.inputMode === 'ptt' ? pttPressed ? 'Говорите' : 'Голос по кнопке' : 'Включение голосом'
                    : settings.inputMode === 'ptt' ? `Рация (${settings.pttKey})` : activeDenoiser === 'gtcrn' ? 'GTCRN' : activeDenoiser === 'rnnoise' ? 'RNNoise' : 'Голос по порогу'}
                </span>
              </div>
            </div>

            <div className="dock-btns">
              <button
                type="button"
                className={`icon-btn ${muted ? 'danger' : ''}`}
                aria-pressed={muted} onClick={toggleMute}
                title={`Микрофон (${settings.muteHotkey || 'без клавиши'})`}
              >
                {muted ? <MicOff size={19} /> : <Mic size={19} />}
              </button>
              <button
                type="button"
                className={`icon-btn ${deafened ? 'danger' : ''}`}
                aria-pressed={deafened} onClick={toggleDeafen}
                title={`Звук (${settings.deafenHotkey || 'без клавиши'})`}
              >
                {deafened ? <HeadphoneOff size={19} /> : <Headphones size={19} />}
              </button>
              <button
                type="button"
                className="icon-btn"
                onClick={() => { setNetworkTab(false); setShowSettingsModal(true); }}
                title="Настройки"
              >
                <Settings size={19} />
              </button>
            </div>
          </div>
        </footer>
      </main>

      {contextMenu && (() => {
        const target = contextMenu.participant;
        const vol = settings.userVolumes[target.identity] ?? 100;
        const streamVol = settings.streamVolumes[target.identity] ?? 100;
        const matchedStream = availableStreams.find((s) => s.identity === target.identity);
        const isWatching = watchedIdentities.includes(target.identity);
        return (
          <div
            className="context-menu"
            style={{ left: contextMenu.x, top: contextMenu.y }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="context-menu-header">
              <div className="mini-avatar" style={{ backgroundColor: avatarColorFor(target) }}>
                {initialsOf(target.name)}
              </div>
              <div className="context-menu-title">
                <strong>{target.name}</strong>
                {target.streaming && target.streamTitle && <span>В эфире • {target.streamTitle}</span>}
              </div>
            </div>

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
                onClick={() => handleUserVolume(target.identity, vol > 0 ? 0 : 100)}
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
          </div>
        );
      })()}

      {showShareModal && !settings.voiceOnly && (
        <ScreenShareModal devMode={settings.devMode}
          preset={settings.sharePreset}
          isSwitching={isStreaming}
          onClose={() => setShowShareModal(false)}
          onStart={(sourceId, sourceName, preset) => void startScreenShare(sourceId, sourceName, preset)}
        />
      )}

      {showSettingsModal && (
        <SettingsModal
          settings={settings}
          networkFirst={networkTab}
          session={session}
          lobbyConnected={lobbyConnected}
          backupCount={backups.length}
          micLevel={micLevel}
          activeDenoiser={activeDenoiser}
          micTestEnabled={micTestEnabled}
          micTestError={micTestError}
          netStats={netStats}
          onToggleMicTest={handleToggleMicTest}
          onChange={updateSettings}
          onClose={() => setShowSettingsModal(false)}
        />
      )}
    </div>
  );
};
