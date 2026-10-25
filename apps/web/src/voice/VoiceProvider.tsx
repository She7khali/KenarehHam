import { useQueryClient } from '@tanstack/react-query';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { LocalTrackPublication, Participant, RemoteTrackPublication, Room, Track } from 'livekit-client';
import { api, ApiError } from '../api';
import { useErrorText } from '../components/ui';
import { reportProblem } from '../diagnostics';
import { captureEnv, normalizeShare, shareOptions, signalOf, smallCapture, type ShareSettings, type Signal } from './callTuning';

type LiveKit = typeof import('livekit-client');

export interface VoiceTarget {
  channelId: string;
  title: string;
  /** null for a call in a direct-message conversation */
  serverId: string | null;
  kind: 'voice' | 'dm';
}

interface JoinInfo {
  token: string;
  url: string;
  room: string;
  channelId: string;
  canSpeak: boolean;
  canVideo: boolean;
  serverMuted: boolean;
  maxParticipants: number;
}

export interface Tile {
  id: string;
  name: string;
  isLocal: boolean;
  speaking: boolean;
  muted: boolean;
  camera: Track | null;
  screen: Track | null;
  /** weak or lost connection (from LiveKit's quality reports); 'ok' when good or not measured yet */
  signal: Signal;
}

export type Status = 'idle' | 'connecting' | 'connected' | 'error';
export type DeviceKind = 'audioinput' | 'videoinput' | 'audiooutput';
export interface DeviceInfo {
  deviceId: string;
  label: string;
}

interface VoiceApi {
  /** voice is configured on this server */
  enabled: boolean;
  status: Status;
  /** the media connection dropped and LiveKit is bringing it back (the call is still on) */
  reconnecting: boolean;
  error: string | null;
  notice: string | null;
  current: VoiceTarget | null;
  tiles: Tile[];
  muted: boolean;
  deafened: boolean;
  camera: boolean;
  screen: boolean;
  canSpeak: boolean;
  canVideo: boolean;
  serverMuted: boolean;
  /** the browser blocked audio playback until the user clicks */
  needsAudioStart: boolean;
  devices: Record<DeviceKind, DeviceInfo[]>;
  selected: Record<DeviceKind, string>;
  join: (target: VoiceTarget) => Promise<void>;
  leave: () => Promise<void>;
  toggleMute: () => void;
  toggleDeafen: () => void;
  toggleCamera: () => void;
  /** stop sharing, or start with these settings (resolution, frame rate, sound) */
  toggleScreen: (settings?: ShareSettings) => void;
  /** the screen-share settings used last time (remembered in this browser) */
  shareSettings: ShareSettings;
  startAudio: () => void;
  refreshDevices: () => Promise<void>;
  chooseDevice: (kind: DeviceKind, deviceId: string) => Promise<void>;
  clearNotice: () => void;
  /** the server says a moderator (un)muted me: apply it now instead of waiting for the next heartbeat */
  syncServerMute: (flag: boolean) => void;
}

const empty: Record<DeviceKind, DeviceInfo[]> = { audioinput: [], videoinput: [], audiooutput: [] };
const Ctx = createContext<VoiceApi | null>(null);
export const useVoice = (): VoiceApi => {
  const v = useContext(Ctx);
  if (!v) throw new Error('VoiceProvider is missing');
  return v;
};

/** Why a device could not be started, in words a person can act on. */
function deviceNotice(e: unknown, kind: 'mic' | 'camera', t: (key: string) => string): string {
  const name = (e as { name?: string } | null)?.name;
  if (name === 'NotAllowedError' || name === 'SecurityError') return t(kind === 'mic' ? 'voice.micDenied' : 'voice.cameraDenied');
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return t(kind === 'mic' ? 'voice.micMissing' : 'voice.cameraMissing');
  if (name === 'NotReadableError') return t('voice.deviceBusy');
  return t(kind === 'mic' ? 'voice.micError' : 'voice.cameraError');
}

const HEARTBEAT_MS = 20_000;
/** How long we wait for the media connection (UDP) before giving up; blocked ports show up as exactly this. */
const CONNECT_TIMEOUT_MS = 25_000;
const DEVICE_KEY = 'kn-voice-devices';
const SHARE_KEY = 'kn-screen-share';

function savedShare(): ShareSettings {
  try {
    return normalizeShare(JSON.parse(localStorage.getItem(SHARE_KEY) ?? 'null'));
  } catch {
    return normalizeShare(null);
  }
}

/** The call library (about 560 kB) is loaded on demand; this starts that early, e.g. when a Join button is pointed at. */
let lkLoading: Promise<LiveKit> | null = null;
export function preloadVoice(): Promise<LiveKit> {
  lkLoading ??= import('livekit-client').catch((e) => {
    lkLoading = null; // try again next time
    throw e;
  });
  return lkLoading;
}

function savedDevices(): Record<DeviceKind, string> {
  try {
    return { audioinput: '', videoinput: '', audiooutput: '', ...JSON.parse(localStorage.getItem(DEVICE_KEY) ?? '{}') };
  } catch {
    return { audioinput: '', videoinput: '', audiooutput: '' };
  }
}

/** One LiveKit room at a time, shared by the whole app so a call keeps running while you browse. */
export function VoiceProvider({ children, enabled }: { children: ReactNode; enabled: boolean }) {
  const { t } = useTranslation();
  const errText = useErrorText();
  const qc = useQueryClient();

  const lkRef = useRef<LiveKit | null>(null);
  const roomRef = useRef<Room | null>(null);
  const audioEls = useRef(new Set<HTMLMediaElement>());
  const audioHost = useRef<HTMLDivElement | null>(null);
  const hb = useRef<ReturnType<typeof setInterval> | null>(null);
  const micBeforeDeafen = useRef(true);

  const [status, setStatus] = useState<Status>('idle');
  const [reconnecting, setReconnecting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [current, setCurrent] = useState<VoiceTarget | null>(null);
  const [version, setVersion] = useState(0);
  const [muted, setMuted] = useState(false);
  const [deafened, setDeafened] = useState(false);
  const [camera, setCamera] = useState(false);
  const [screen, setScreen] = useState(false);
  const [canSpeak, setCanSpeak] = useState(true);
  const [canVideo, setCanVideo] = useState(true);
  const [serverMuted, setServerMuted] = useState(false);
  const [needsAudioStart, setNeedsAudioStart] = useState(false);
  const [devices, setDevices] = useState(empty);
  const [selected, setSelected] = useState<Record<DeviceKind, string>>(savedDevices);
  const [shareSettings, setShareSettings] = useState<ShareSettings>(savedShare);

  // the latest values, for timers and event handlers that must not capture stale state
  const live = useRef({ current, muted, deafened, camera, screen, selected, shareSettings });
  live.current = { current, muted, deafened, camera, screen, selected, shareSettings };

  const bump = useCallback(() => setVersion((v) => v + 1), []);

  const host = () => {
    if (!audioHost.current) {
      const el = document.createElement('div');
      el.style.display = 'none';
      el.setAttribute('data-voice-audio', '');
      document.body.appendChild(el);
      audioHost.current = el;
    }
    return audioHost.current;
  };

  const stopHeartbeat = () => {
    if (hb.current) clearInterval(hb.current);
    hb.current = null;
  };

  /** Close everything on our side (does not tell the server). */
  const teardown = useCallback(() => {
    stopHeartbeat();
    const room = roomRef.current;
    roomRef.current = null;
    audioEls.current.forEach((el) => el.remove());
    audioEls.current.clear();
    if (room) {
      room.removeAllListeners();
      void room.disconnect();
    }
    setCurrent(null);
    setStatus('idle');
    setReconnecting(false);
    setMuted(false);
    setDeafened(false);
    setCamera(false);
    setScreen(false);
    setServerMuted(false);
    setNeedsAudioStart(false);
  }, []);

  const sendHeartbeat = useCallback(async () => {
    const cur = live.current.current;
    if (!cur || !roomRef.current) return;
    try {
      const r = await api.post<{ serverMuted: boolean; canSpeak: boolean; canVideo: boolean }>('/api/voice/heartbeat', {
        channelId: cur.channelId,
        muted: live.current.muted,
        deafened: live.current.deafened,
        video: live.current.camera,
        screen: live.current.screen,
      });
      setCanSpeak(r.canSpeak);
      setCanVideo(r.canVideo);
      if (r.serverMuted !== undefined) {
        setServerMuted(r.serverMuted);
        if (r.serverMuted && !live.current.muted) {
          void roomRef.current?.localParticipant.setMicrophoneEnabled(false);
          setMuted(true);
        }
      }
    } catch (e) {
      if (e instanceof ApiError && (e.status === 410 || e.status === 404)) {
        teardown();
        setNotice(t('voice.removed'));
      }
      // other failures (network blips): the next beat tries again
    }
  }, [t, teardown]);

  // tell the others when our own state changes (a quick beat instead of waiting for the interval)
  useEffect(() => {
    if (status !== 'connected') return;
    const id = setTimeout(() => void sendHeartbeat(), 250);
    return () => clearTimeout(id);
  }, [muted, deafened, camera, screen, status, sendHeartbeat]);

  const leave = useCallback(async () => {
    const hadRoom = !!roomRef.current || live.current.current;
    teardown();
    if (hadRoom) {
      try {
        await api.post('/api/voice/leave');
      } catch {
        /* the heartbeat expiry cleans up anyway */
      }
    }
    void qc.invalidateQueries({ queryKey: ['voice'] });
  }, [qc, teardown]);

  const loadLk = async (): Promise<LiveKit> => {
    lkRef.current ??= await preloadVoice();
    return lkRef.current;
  };

  const join = useCallback(
    async (target: VoiceTarget) => {
      if (!enabled) {
        setError(t('voice.unavailable'));
        return;
      }
      if (roomRef.current) teardown();
      setError(null);
      setNotice(null);
      setCurrent(target);
      setStatus('connecting');
      try {
        // the token and the call library at the same time (the library is usually loaded already)
        const [info, lk] = await Promise.all([api.post<JoinInfo>('/api/voice/join', { channelId: target.channelId }), loadLk()]);
        const room = new lk.Room({
          adaptiveStream: true,
          dynacast: true,
          audioCaptureDefaults: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
          videoCaptureDefaults: { resolution: smallCapture(captureEnv()) ? lk.VideoPresets.h540 : lk.VideoPresets.h720 },
          // audio: LiveKit's defaults already send redundant audio (RED) and skip silence (DTX)
          publishDefaults: { simulcast: true },
        });
        const E = lk.RoomEvent;
        let droppedAt = 0;
        let toldWeak = false;
        room
          .on(E.ParticipantConnected, bump)
          .on(E.ParticipantDisconnected, bump)
          .on(E.TrackPublished, bump)
          .on(E.TrackUnpublished, bump)
          .on(E.TrackMuted, bump)
          .on(E.TrackUnmuted, bump)
          .on(E.LocalTrackPublished, bump)
          .on(E.LocalTrackUnpublished, bump)
          .on(E.ActiveSpeakersChanged, bump)
          .on(E.ParticipantNameChanged, bump)
          .on(E.TrackSubscribed, (track) => {
            if (track.kind === lk.Track.Kind.Audio) {
              const el = track.attach();
              el.muted = live.current.deafened;
              host().appendChild(el);
              audioEls.current.add(el);
            }
            bump();
          })
          .on(E.TrackUnsubscribed, (track) => {
            track.detach().forEach((el) => {
              audioEls.current.delete(el);
              el.remove();
            });
            bump();
          })
          .on(E.AudioPlaybackStatusChanged, () => setNeedsAudioStart(!room.canPlaybackAudio))
          // the media connection dropped (network change, Wi-Fi to mobile data): LiveKit reconnects by itself
          .on(E.Reconnecting, () => {
            droppedAt = Date.now();
            setReconnecting(true);
          })
          .on(E.Reconnected, () => {
            setReconnecting(false);
            void reportProblem('voice', new Error('call connection dropped and came back'), 'reconnected', { after_ms: droppedAt ? Date.now() - droppedAt : undefined, room: info.room });
            droppedAt = 0;
          })
          .on(E.ConnectionQualityChanged, (quality: unknown, p: Participant) => {
            bump();
            const s = signalOf(String(quality));
            // my own connection got weak: once per call into the voice log, to tell "my network" from "the server"
            if (p === room.localParticipant && s !== 'ok' && !toldWeak) {
              toldWeak = true;
              void reportProblem('voice', new Error('weak call connection'), 'quality', { quality: String(quality), room: info.room });
            }
          })
          .on(E.MediaDevicesError, (err: Error) => {
            void reportProblem('voice', err, 'media-devices');
            setNotice(t('voice.deviceError'));
          })
          .on(E.Disconnected, (reason?: unknown) => {
            if (roomRef.current === room) {
              // not initiated by us: removed by a moderator, token revoked, or the connection was lost for good
              void reportProblem('voice', new Error('disconnected by the server or the network'), 'disconnected', { reason: String(reason ?? ''), room: info.room });
              teardown();
              setNotice(t('voice.disconnected'));
              void api.post('/api/voice/leave').catch(() => {});
              void qc.invalidateQueries({ queryKey: ['voice'] });
            }
          });
        roomRef.current = room;
        await Promise.race([
          room.connect(info.url, info.token),
          new Promise<never>((_, reject) => setTimeout(() => reject(new Error('connect-timeout')), CONNECT_TIMEOUT_MS)),
        ]);
        await room.startAudio().catch(() => {});
        setNeedsAudioStart(!room.canPlaybackAudio);

        setCanSpeak(info.canSpeak);
        setCanVideo(info.canVideo);
        setServerMuted(info.serverMuted);
        const sel = live.current.selected;
        if (sel.audiooutput) await room.switchActiveDevice('audiooutput', sel.audiooutput).catch(() => {});
        if (info.canSpeak && !info.serverMuted) {
          try {
            await room.localParticipant.setMicrophoneEnabled(true, sel.audioinput ? { deviceId: sel.audioinput } : undefined);
            setMuted(false);
          } catch (e) {
            void reportProblem('voice', e, 'mic-on-join');
            setMuted(true);
            setNotice(deviceNotice(e, 'mic', t));
          }
        } else {
          setMuted(true);
        }
        setStatus('connected');
        hb.current = setInterval(() => void sendHeartbeat(), HEARTBEAT_MS);
        bump();
        void refreshDevices();
      } catch (e) {
        void reportProblem('voice', e, e instanceof Error && e.message === 'connect-timeout' ? 'connect-timeout' : 'connect', { status: e instanceof ApiError ? e.status : undefined, ref: e instanceof ApiError ? e.requestId : undefined });
        const message = e instanceof ApiError ? errText(e) : e instanceof Error && e.message === 'connect-timeout' ? t('voice.connectTimeout') : t('voice.connectFailed');
        teardown();
        setStatus('error');
        setError(message);
        if (!(e instanceof ApiError)) void api.post('/api/voice/leave').catch(() => {});
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [enabled, t, teardown, bump, sendHeartbeat, qc],
  );

  const toggleMute = useCallback(() => {
    const room = roomRef.current;
    if (!room) return;
    if (live.current.deafened) {
      // un-deafen first (restores the microphone as it was)
      toggleDeafenRef.current();
      return;
    }
    if (live.current.muted) {
      if (serverMutedRef.current) {
        setNotice(t('voice.serverMuted'));
        return;
      }
      room.localParticipant
        .setMicrophoneEnabled(true, live.current.selected.audioinput ? { deviceId: live.current.selected.audioinput } : undefined)
        .then(() => setMuted(false))
        .catch((e) => {
          void reportProblem('voice', e, 'mic-unmute');
          setNotice(deviceNotice(e, 'mic', t));
        });
    } else {
      room.localParticipant
        .setMicrophoneEnabled(false)
        .then(() => setMuted(true))
        .catch(() => setNotice(t('voice.deviceError')));
    }
  }, [t]);

  const toggleDeafen = useCallback(() => {
    const room = roomRef.current;
    if (!room) return;
    const next = !live.current.deafened;
    audioEls.current.forEach((el) => (el.muted = next));
    setDeafened(next);
    if (next) {
      micBeforeDeafen.current = !live.current.muted;
      if (!live.current.muted) void room.localParticipant.setMicrophoneEnabled(false).then(() => setMuted(true));
    } else if (micBeforeDeafen.current && !serverMutedRef.current) {
      void room.localParticipant
        .setMicrophoneEnabled(true, live.current.selected.audioinput ? { deviceId: live.current.selected.audioinput } : undefined)
        .then(() => setMuted(false))
        .catch((e) => {
          void reportProblem('voice', e, 'mic-undeafen');
          setNotice(deviceNotice(e, 'mic', t));
        });
    }
  }, [t]);

  const toggleCamera = useCallback(() => {
    const room = roomRef.current;
    if (!room || !canVideoRef.current) return;
    const next = !live.current.camera;
    room.localParticipant
      .setCameraEnabled(next, next && live.current.selected.videoinput ? { deviceId: live.current.selected.videoinput } : undefined)
      .then(() => {
        setCamera(next);
        bump();
      })
      .catch((e) => {
        void reportProblem('voice', e, 'camera-on');
        setNotice(deviceNotice(e, 'camera', t));
      });
  }, [bump, t]);

  const toggleScreen = useCallback((settings?: ShareSettings) => {
    const room = roomRef.current;
    if (!room || !canVideoRef.current) return;
    const next = !live.current.screen;
    let start: Promise<unknown>;
    if (next) {
      const s = normalizeShare(settings ?? live.current.shareSettings);
      setShareSettings(s);
      try {
        localStorage.setItem(SHARE_KEY, JSON.stringify(s));
      } catch {
        /* private mode: fine */
      }
      const o = shareOptions(s);
      start = room.localParticipant.setScreenShareEnabled(true, o.capture, o.publish);
    } else start = room.localParticipant.setScreenShareEnabled(false);
    start
      .then(() => {
        setScreen(next);
        bump();
      })
      .catch(() => {
        setScreen(false);
        // the person pressing "cancel" in the browser picker is not an error
      });
  }, [bump]);

  // handlers above read these through refs (they are defined before the state that depends on them)
  const toggleDeafenRef = useRef(toggleDeafen);
  toggleDeafenRef.current = toggleDeafen;
  const serverMutedRef = useRef(serverMuted);
  serverMutedRef.current = serverMuted;
  const canVideoRef = useRef(canVideo);
  canVideoRef.current = canVideo;

  // sharing ends when the person stops it in the browser's own bar
  useEffect(() => {
    const room = roomRef.current;
    const lk = lkRef.current;
    if (!room || !lk || status !== 'connected') return;
    const sync = () => {
      setScreen(room.localParticipant.isScreenShareEnabled);
      setCamera(room.localParticipant.isCameraEnabled);
      bump();
    };
    room.on(lk.RoomEvent.LocalTrackUnpublished, sync);
    return () => void room.off(lk.RoomEvent.LocalTrackUnpublished, sync);
  }, [status, bump]);

  const syncServerMute = useCallback((flag: boolean) => {
    setServerMuted(flag);
    if (flag && !live.current.muted) {
      void roomRef.current?.localParticipant.setMicrophoneEnabled(false);
      setMuted(true);
    }
  }, []);

  const startAudio = useCallback(() => {
    void roomRef.current?.startAudio().then(() => setNeedsAudioStart(!roomRef.current?.canPlaybackAudio));
  }, []);

  const refreshDevices = useCallback(async () => {
    const lk = lkRef.current;
    if (!lk) return;
    const get = async (kind: DeviceKind): Promise<DeviceInfo[]> => {
      try {
        const list = await lk.Room.getLocalDevices(kind, false);
        return list.filter((d) => d.deviceId).map((d) => ({ deviceId: d.deviceId, label: d.label || kind }));
      } catch {
        return [];
      }
    };
    setDevices({ audioinput: await get('audioinput'), videoinput: await get('videoinput'), audiooutput: await get('audiooutput') });
  }, []);

  const chooseDevice = useCallback(async (kind: DeviceKind, deviceId: string) => {
    const next = { ...live.current.selected, [kind]: deviceId };
    setSelected(next);
    try {
      localStorage.setItem(DEVICE_KEY, JSON.stringify(next));
    } catch {
      /* private mode: fine */
    }
    await roomRef.current?.switchActiveDevice(kind, deviceId).catch(() => setNotice(t('voice.deviceError')));
  }, [t]);

  // leave when the tab closes (best effort), and when the app goes away
  useEffect(() => {
    const onHide = () => {
      if (roomRef.current) navigator.sendBeacon?.('/api/voice/leave');
    };
    window.addEventListener('pagehide', onHide);
    return () => {
      window.removeEventListener('pagehide', onHide);
      teardown();
      audioHost.current?.remove();
      audioHost.current = null;
    };
  }, [teardown]);

  const tiles = useMemo<Tile[]>(() => {
    const room = roomRef.current;
    const lk = lkRef.current;
    if (!room || !lk || status !== 'connected') return [];
    const S = lk.Track.Source;
    const toTile = (p: Participant): Tile => {
      const cam = p.getTrackPublication(S.Camera) as LocalTrackPublication | RemoteTrackPublication | undefined;
      const scr = p.getTrackPublication(S.ScreenShare) as LocalTrackPublication | RemoteTrackPublication | undefined;
      return {
        id: p.identity,
        name: p.name || p.identity,
        isLocal: p === room.localParticipant,
        speaking: p.isSpeaking,
        muted: !p.isMicrophoneEnabled,
        camera: cam && !cam.isMuted ? (cam.track ?? null) : null,
        screen: scr && !scr.isMuted ? (scr.track ?? null) : null,
        signal: signalOf(p.connectionQuality),
      };
    };
    return [toTile(room.localParticipant), ...Array.from(room.remoteParticipants.values()).map(toTile)];
    // version changes whenever the room changed
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [version, status]);

  const value = useMemo<VoiceApi>(
    () => ({
      enabled,
      status,
      reconnecting,
      error,
      notice,
      current,
      tiles,
      muted,
      deafened,
      camera,
      screen,
      canSpeak,
      canVideo,
      serverMuted,
      needsAudioStart,
      devices,
      selected,
      join,
      leave,
      toggleMute,
      toggleDeafen,
      toggleCamera,
      toggleScreen,
      shareSettings,
      startAudio,
      refreshDevices,
      chooseDevice,
      clearNotice: () => {
        setNotice(null);
        setError(null);
      },
      syncServerMute,
    }),
    [enabled, status, reconnecting, error, notice, current, tiles, muted, deafened, camera, screen, canSpeak, canVideo, serverMuted, needsAudioStart, devices, selected, join, leave, toggleMute, toggleDeafen, toggleCamera, toggleScreen, shareSettings, startAudio, refreshDevices, chooseDevice, syncServerMute],
  );

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
