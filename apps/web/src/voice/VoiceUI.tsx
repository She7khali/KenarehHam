import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate } from 'react-router-dom';
import type { Track } from 'livekit-client';
import { api } from '../api';
import { Alert, Modal, useErrorText } from '../components/ui';
import { useSocket } from '../socket';
import {
  SHARE_FRAMERATES,
  SHARE_PRESETS,
  SHARE_RESOLUTIONS,
  clampShare,
  fpsAllowed,
  keyLabel,
  normalizeShare,
  resolutionAllowed,
  shareBitrate,
  type SharePreset,
  type ShareSettings,
} from './callTuning';
import { ring as startRing, readSounds } from '../sounds';
import { preloadVoice, useVoice, type DeviceKind, type Tile, type VoiceTarget } from './VoiceProvider';

/** Start loading the call library when a call looks likely (pointing at Join, opening a voice channel, ringing). */
const warmUp = () => void preloadVoice().catch(() => {});

const initial = (name: string) => (name.trim()[0] ?? '?').toUpperCase();

export interface RoomPerson {
  id: string;
  username: string;
  displayName: string;
  muted: boolean;
  deafened: boolean;
  video: boolean;
  screen: boolean;
  serverMuted: boolean;
  joinedAt: number;
}

/** Who is in a voice channel or conversation call (kept fresh by socket events and a slow poll). */
export function useRoom(channelId: string | undefined) {
  return useQuery({
    queryKey: ['voice', 'room', channelId],
    queryFn: () => api.get<{ participants: RoomPerson[]; maxParticipants: number }>(`/api/voice/rooms/${channelId}`),
    enabled: !!channelId,
    refetchInterval: 20_000,
    retry: false,
  });
}

/** Everyone in the voice channels of a server (sidebar). */
export function useServerVoice(serverId: string | undefined) {
  return useQuery({
    queryKey: ['voice', 'server', serverId],
    queryFn: () => api.get<{ channels: Record<string, RoomPerson[]> }>(`/api/servers/${serverId}/voice`),
    enabled: !!serverId,
    refetchInterval: 20_000,
    retry: false,
  });
}

/** Keep the lists above fresh: the server only says "something changed in channel X". */
export function VoiceEvents() {
  const { socket } = useSocket();
  const qc = useQueryClient();
  useEffect(() => {
    if (!socket) return;
    const refresh = () => void qc.invalidateQueries({ queryKey: ['voice'] });
    socket.on('voice.changed', refresh);
    socket.on('call.changed', refresh);
    return () => {
      socket.off('voice.changed', refresh);
      socket.off('call.changed', refresh);
    };
  }, [socket, qc]);
  return null;
}

// ---------------------------------------------------------------------------
// video and tiles
// ---------------------------------------------------------------------------

function TrackVideo({ track, mirror }: { track: Track; mirror?: boolean }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    track.attach(el);
    return () => void track.detach(el);
  }, [track]);
  return <video ref={ref} className={mirror ? 'mirror' : undefined} autoPlay playsInline muted />;
}

function TileView({ tile, extra, onMenu }: { tile: Tile; extra?: RoomPerson; onMenu?: () => void }) {
  const { t } = useTranslation();
  const v = useVoice();
  const ref = useRef<HTMLDivElement>(null);
  const video = tile.screen ?? tile.camera;
  // full screen also makes LiveKit send the sharpest layer (it picks the layer by the size the video is shown at)
  const fullscreen = () => {
    const el = ref.current;
    if (!el) return;
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    else void el.requestFullscreen?.().catch(() => {});
  };
  return (
    <div ref={ref} className={`voice-tile${tile.speaking ? ' speaking' : ''}${tile.screen ? ' screen' : ''}`} onDoubleClick={video ? fullscreen : undefined}>
      {video ? (
        <TrackVideo track={video} mirror={tile.isLocal && !tile.screen} />
      ) : (
        <div className="voice-avatar" aria-hidden>
          {initial(tile.name)}
        </div>
      )}
      <div className="voice-name">
        {(tile.muted || extra?.serverMuted) && <span title={extra?.serverMuted ? t('voice.serverMuted') : t('voice.muted')}>{extra?.serverMuted ? '🔒' : '🔇'} </span>}
        {extra?.deafened && <span title={t('voice.deafened')}>🎧̸ </span>}
        {tile.screen && <span title={t('voice.sharing')}>🖥 </span>}
        {tile.signal !== 'ok' && (
          <span className={`voice-signal ${tile.signal}`} title={t(tile.signal === 'lost' ? 'voice.signalLost' : 'voice.signalWeak')} aria-label={t(tile.signal === 'lost' ? 'voice.signalLost' : 'voice.signalWeak')}>
            📶&#xFE0E;{' '}
          </span>
        )}
        {tile.name}
        {tile.isLocal && <span className="muted"> ({t('voice.you')})</span>}
      </div>
      {tile.screen && !tile.isLocal && (
        <label className="voice-tile-volume" title={t('voice.shareVolume')} onDoubleClick={(e) => e.stopPropagation()}>
          <span aria-hidden>🔊</span>
          <input type="range" min={0} max={100} value={Math.round(v.volumes.share * 100)} aria-label={t('voice.shareVolume')} onChange={(e) => v.setVolumes({ ...v.volumes, share: Number(e.target.value) / 100 })} />
        </label>
      )}
      {video && (
        <button className="voice-tile-full small ghost" onClick={fullscreen} aria-label={t('voice.fullscreen', { name: tile.name })} title={t('voice.fullscreen', { name: tile.name })}>
          ⛶
        </button>
      )}
      {onMenu && (
        <button className="voice-tile-menu small ghost" onClick={onMenu} aria-label={t('voice.moderate', { name: tile.name })} title={t('voice.moderate', { name: tile.name })}>
          ⋯
        </button>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// controls
// ---------------------------------------------------------------------------

/** Before sharing: what it is for (a movie, a game, slides) or exact resolution and frame rate, and whether to send its sound. */
export function ShareModal({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const v = useVoice();
  const [s, setS] = useState<ShareSettings>(v.shareSettings);
  const limit = v.shareLimit;
  const limited = limit.resolution !== 'max' || limit.fps < 60;
  const pick = (preset: SharePreset) => setS((cur) => (preset === 'custom' ? { ...cur, preset } : { preset, ...SHARE_PRESETS[preset], audio: cur.audio }));
  const used = clampShare(s, limit); // what will really be sent
  const mbps = (shareBitrate(used.resolution, used.fps) / 1_000_000).toFixed(1);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    onClose();
    v.toggleScreen(normalizeShare(s));
  };
  return (
    <Modal title={t('voice.shareTitle')} onClose={onClose}>
      <form onSubmit={submit} className="stack">
        <fieldset className="enc-choice">
          <legend>{t('voice.shareFor')}</legend>
          {(['movie', 'smooth', 'text', 'custom'] as const).map((p) => (
            <label key={p} className="switch">
              <input type="radio" name="share-preset" checked={s.preset === p} onChange={() => pick(p)} />
              <span>
                {t(`voice.sharePreset.${p}`)}
                {p !== 'custom' && (
                  <span className="muted small">
                    {' '}
                    · {t('voice.shareSpec', { res: t(`voice.shareRes.${clampShare({ ...s, ...SHARE_PRESETS[p] }, limit).resolution}`), fps: clampShare({ ...s, ...SHARE_PRESETS[p] }, limit).fps })}
                  </span>
                )}
              </span>
            </label>
          ))}
        </fieldset>
        {s.preset === 'custom' && (
          <div className="row" style={{ flexWrap: 'wrap' }}>
            <label className="field">
              <span>{t('voice.shareResolution')}</span>
              <select value={s.resolution} onChange={(e) => setS({ ...s, resolution: e.target.value as ShareSettings['resolution'] })}>
                {SHARE_RESOLUTIONS.map((r) => (
                  <option key={r} value={r} disabled={!resolutionAllowed(r, limit)}>
                    {t(`voice.shareRes.${r}`)}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>{t('voice.shareFps')}</span>
              <select value={s.fps} onChange={(e) => setS({ ...s, fps: Number(e.target.value) })}>
                {SHARE_FRAMERATES.map((f) => (
                  <option key={f} value={f} disabled={!fpsAllowed(f, limit)}>
                    {t('voice.fps', { n: f })}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>{t('voice.shareOptimize')}</span>
              <select value={s.optimize} onChange={(e) => setS({ ...s, optimize: e.target.value === 'detail' ? 'detail' : 'motion' })}>
                <option value="motion">{t('voice.shareMotion')}</option>
                <option value="detail">{t('voice.shareDetail')}</option>
              </select>
            </label>
          </div>
        )}
        <label className="switch">
          <input type="checkbox" checked={s.audio} onChange={(e) => setS({ ...s, audio: e.target.checked })} />
          <span>{t('voice.shareAudio')}</span>
        </label>
        {s.audio && <p className="muted small" style={{ margin: 0 }}>{t('voice.shareAudioHint')}</p>}
        {limited && (
          <p className="muted small" style={{ margin: 0 }}>
            {t('voice.shareLimited', { res: t(`voice.shareRes.${limit.resolution}`), fps: limit.fps })}
          </p>
        )}
        <p className="muted small" style={{ margin: 0 }}>
          {t('voice.shareBandwidth', { mbps })}
        </p>
        <div className="row">
          <button className="primary">🖥 {t('voice.shareStart')}</button>
        </div>
      </form>
    </Modal>
  );
}

export function VoiceControls({ onDevices }: { onDevices: () => void }) {
  const { t } = useTranslation();
  const v = useVoice();
  const [sharing, setSharing] = useState(false);
  const micBlocked = !v.canSpeak || v.serverMuted;
  return (
    <div className="voice-controls" role="toolbar" aria-label={t('voice.controls')}>
      <button className={v.muted ? 'off' : ''} aria-pressed={v.muted} onClick={v.toggleMute} disabled={v.status !== 'connected' || (micBlocked && v.muted)} title={micBlocked ? (v.serverMuted ? t('voice.serverMuted') : t('voice.listenOnly')) : v.muted ? t('voice.unmute') : t('voice.mute')} aria-label={v.muted ? t('voice.unmute') : t('voice.mute')}>
        {v.muted ? '🔇' : '🎤'}
      </button>
      {v.ptt.enabled && !v.muted && (
        <button
          className={`ptt${v.talking ? ' on' : ''}`}
          aria-pressed={v.talking}
          disabled={v.status !== 'connected' || micBlocked}
          title={t('voice.pttHold', { key: keyLabel(v.ptt.key) })}
          aria-label={t('voice.pttHold', { key: keyLabel(v.ptt.key) })}
          onPointerDown={(e) => {
            e.currentTarget.setPointerCapture?.(e.pointerId);
            v.talk(true);
          }}
          onPointerUp={() => v.talk(false)}
          onPointerCancel={() => v.talk(false)}
          onContextMenu={(e) => e.preventDefault()}
        >
          🎙 {v.talking ? t('voice.pttTalking') : keyLabel(v.ptt.key)}
        </button>
      )}
      <button className={v.deafened ? 'off' : ''} aria-pressed={v.deafened} onClick={v.toggleDeafen} disabled={v.status !== 'connected'} title={v.deafened ? t('voice.undeafen') : t('voice.deafen')} aria-label={v.deafened ? t('voice.undeafen') : t('voice.deafen')}>
        🎧
      </button>
      <button className={v.camera ? 'on' : ''} aria-pressed={v.camera} onClick={v.toggleCamera} disabled={v.status !== 'connected' || !v.canVideo} title={v.canVideo ? t('voice.camera') : t('voice.noVideo')} aria-label={t('voice.camera')}>
        📷
      </button>
      <button className={v.screen ? 'on' : ''} aria-pressed={v.screen} onClick={() => (v.screen ? v.toggleScreen() : setSharing(true))} disabled={v.status !== 'connected' || !v.canVideo} title={v.canVideo ? (v.screen ? t('voice.shareStop') : t('voice.share')) : t('voice.noVideo')} aria-label={v.screen ? t('voice.shareStop') : t('voice.share')}>
        🖥
      </button>
      <button onClick={onDevices} title={t('voice.devices')} aria-label={t('voice.devices')}>
        ⚙
      </button>
      <button className="danger" onClick={() => void v.leave()} title={t('voice.leave')} aria-label={t('voice.leave')}>
        ✕
      </button>
      {sharing && <ShareModal onClose={() => setSharing(false)} />}
    </div>
  );
}

export function DeviceModal({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const v = useVoice();
  const [capturing, setCapturing] = useState(false);
  // choosing the push-to-talk key: the next key pressed (Escape cancels)
  useEffect(() => {
    if (!capturing) return;
    const pick = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      setCapturing(false);
      if (e.code !== 'Escape') v.setPtt({ ...v.ptt, key: e.code });
    };
    window.addEventListener('keydown', pick, true);
    return () => window.removeEventListener('keydown', pick, true);
  }, [capturing]); // eslint-disable-line react-hooks/exhaustive-deps
  const slider = (key: 'voices' | 'share', label: string) => (
    <label className="field" key={key}>
      <span>
        {label} · {Math.round(v.volumes[key] * 100)}%
      </span>
      <input type="range" min={0} max={100} value={Math.round(v.volumes[key] * 100)} onChange={(e) => v.setVolumes({ ...v.volumes, [key]: Number(e.target.value) / 100 })} />
    </label>
  );
  useEffect(() => void v.refreshDevices(), []); // eslint-disable-line react-hooks/exhaustive-deps
  const row = (kind: DeviceKind, label: string) => (
    <label className="field" key={kind}>
      <span>{label}</span>
      <select value={v.selected[kind]} onChange={(e) => void v.chooseDevice(kind, e.target.value)}>
        <option value="">{t('voice.defaultDevice')}</option>
        {v.devices[kind].map((d) => (
          <option key={d.deviceId} value={d.deviceId}>
            {d.label}
          </option>
        ))}
      </select>
    </label>
  );
  return (
    <Modal title={t('voice.devices')} onClose={onClose}>
      {v.devices.audioinput.length === 0 && v.devices.videoinput.length === 0 && <p className="muted small">{t('voice.noDevices')}</p>}
      {row('audioinput', t('voice.microphone'))}
      {row('audiooutput', t('voice.speakers'))}
      {row('videoinput', t('voice.cameraDevice'))}
      <h3>{t('voice.volumeTitle')}</h3>
      {slider('voices', t('voice.volumeVoices'))}
      {slider('share', t('voice.volumeShare'))}
      <p className="muted small">{t('voice.volumeHint')}</p>
      <h3>{t('voice.pttTitle')}</h3>
      <label className="switch">
        <input type="checkbox" checked={v.ptt.enabled} onChange={(e) => v.setPtt({ ...v.ptt, enabled: e.target.checked })} />
        <span>{t('voice.pttOn')}</span>
      </label>
      {v.ptt.enabled && (
        <div className="row">
          <span className="small">{t('voice.pttKey')}</span>
          <button type="button" className="small" onClick={() => setCapturing(true)} aria-live="polite">
            {capturing ? t('voice.pttPress') : keyLabel(v.ptt.key)}
          </button>
        </div>
      )}
      <p className="muted small">{t('voice.pttHint')}</p>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// the dock: stays on screen while you browse
// ---------------------------------------------------------------------------

export function VoiceDock() {
  const { t } = useTranslation();
  const v = useVoice();
  const nav = useNavigate();
  const loc = useLocation();
  const [devices, setDevices] = useState(false);
  if (!v.current && !v.notice && !v.error) return null;
  const cur = v.current;
  // while you are looking at the call itself, its own stage has the controls: the dock then only shows notices
  const viewing = !!cur && loc.pathname.endsWith(`/${cur.channelId}`);
  if (viewing && !v.notice && !v.error) return null;
  const open = () => cur && nav(cur.kind === 'dm' ? `/dm/${cur.channelId}` : `/s/${cur.serverId}/${cur.channelId}`);
  return (
    <div className="voice-dock" role="region" aria-label={t('voice.dock')}>
      {(v.notice || v.error) && (
        <div className="voice-notice">
          <Alert kind="error">{v.notice ?? v.error}</Alert>
          <button className="small link" onClick={v.clearNotice}>
            ✕
          </button>
        </div>
      )}
      {cur && !viewing && (
        <>
          <button className="voice-where link" onClick={open} title={t('voice.open')}>
            <span className={`status-dot ${v.reconnecting ? 'connecting' : v.status}`} aria-hidden />{' '}
            {v.reconnecting ? t('voice.reconnecting') : v.status === 'connected' ? t('voice.connected') : v.status === 'connecting' ? t('voice.connecting') : t('voice.error')}
            <span className="voice-title">{cur.title}</span>
          </button>
          {v.needsAudioStart && (
            <button className="small primary" onClick={v.startAudio}>
              🔊 {t('voice.enableAudio')}
            </button>
          )}
          <VoiceControls onDevices={() => setDevices(true)} />
        </>
      )}
      {devices && <DeviceModal onClose={() => setDevices(false)} />}
    </div>
  );
}

// ---------------------------------------------------------------------------
// the stage: participant tiles
// ---------------------------------------------------------------------------

export function VoiceStage({ channelId, canModerate, compact }: { channelId: string; canModerate?: boolean; compact?: boolean }) {
  const { t } = useTranslation();
  const v = useVoice();
  const qc = useQueryClient();
  const errText = useErrorText();
  const room = useRoom(channelId);
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [devices, setDevices] = useState(false);
  const [theater, setTheaterState] = useState(() => {
    try {
      return localStorage.getItem('kn-theater') !== 'off';
    } catch {
      return true;
    }
  });
  const setTheater = (on: boolean) => {
    setTheaterState(on);
    try {
      localStorage.setItem('kn-theater', on ? 'on' : 'off');
    } catch {
      /* private mode */
    }
  };
  const extra = new Map((room.data?.participants ?? []).map((p) => [p.id, p]));
  const screens = v.tiles.filter((x) => x.screen);
  const inTheater = theater && screens.length > 0 && !compact;
  const localId = v.tiles.find((x) => x.isLocal)?.id;
  const mineMuted = localId ? extra.get(localId)?.serverMuted : undefined;
  useEffect(() => {
    if (mineMuted !== undefined && mineMuted !== v.serverMuted) v.syncServerMute(mineMuted);
  }, [mineMuted]); // eslint-disable-line react-hooks/exhaustive-deps

  const act = async (userId: string, action: 'mute' | 'unmute' | 'disconnect') => {
    setError(null);
    setMenuFor(null);
    try {
      if (action === 'disconnect') await api.post(`/api/voice/${channelId}/participants/${userId}/disconnect`);
      else await api.post(`/api/voice/${channelId}/participants/${userId}/mute`, { muted: action === 'mute' });
      await qc.invalidateQueries({ queryKey: ['voice'] });
    } catch (e) {
      setError(errText(e));
    }
  };

  return (
    <div className={`voice-stage${compact ? ' compact' : ''}${screens.length ? ' has-screen' : ''}${inTheater ? ' theater' : ''}`}>
      {error && <Alert>{error}</Alert>}
      {screens.length > 0 && !compact && (
        <div className="row end">
          <button className="small ghost" aria-pressed={theater} onClick={() => setTheater(!theater)}>
            🎬 {theater ? t('voice.theaterOff') : t('voice.theaterOn')}
          </button>
        </div>
      )}
      {v.status === 'connecting' && <p className="muted center">{t('voice.connecting')}…</p>}
      {v.reconnecting && (
        <p className="muted center" role="status">
          {t('voice.reconnecting')}…
        </p>
      )}
      <div className="voice-grid">
        {v.tiles.map((tile) => (
          <div key={tile.id} className="voice-cell" style={{ position: 'relative' }}>
            <TileView tile={tile} extra={extra.get(tile.id)} onMenu={canModerate && !tile.isLocal ? () => setMenuFor(menuFor === tile.id ? null : tile.id) : undefined} />
            {menuFor === tile.id && (
              <div className="menu" role="menu" style={{ insetBlockStart: '2.2rem', insetInlineEnd: '.4rem' }}>
                {extra.get(tile.id)?.serverMuted ? (
                  <button role="menuitem" onClick={() => void act(tile.id, 'unmute')}>
                    {t('voice.unmuteThem')}
                  </button>
                ) : (
                  <button role="menuitem" onClick={() => void act(tile.id, 'mute')}>
                    {t('voice.muteThem')}
                  </button>
                )}
                <button role="menuitem" className="danger" onClick={() => void act(tile.id, 'disconnect')}>
                  {t('voice.disconnectThem')}
                </button>
              </div>
            )}
          </div>
        ))}
      </div>
      <VoiceControls onDevices={() => setDevices(true)} />
      {devices && <DeviceModal onClose={() => setDevices(false)} />}
    </div>
  );
}

// ---------------------------------------------------------------------------
// join button, list of people in a room
// ---------------------------------------------------------------------------

export function JoinButton({ target, disabled, label }: { target: VoiceTarget; disabled?: boolean; label?: string }) {
  const { t } = useTranslation();
  const v = useVoice();
  const here = v.current?.channelId === target.channelId;
  if (!v.enabled) return <span className="muted small">{t('voice.unavailable')}</span>;
  if (here) return null;
  return (
    <button className="primary" disabled={disabled || v.status === 'connecting'} onPointerEnter={warmUp} onPointerDown={warmUp} onFocus={warmUp} onClick={() => void v.join(target)}>
      {label ?? t('voice.join')}
    </button>
  );
}

export function PeopleInRoom({ people }: { people: RoomPerson[] }) {
  return (
    <ul className="voice-people">
      {people.map((p) => (
        <li key={p.id}>
          <span className="avatar sm" aria-hidden>
            {initial(p.displayName)}
          </span>
          <span className="nm">{p.displayName}</span>
          {(p.muted || p.serverMuted) && <span aria-hidden>{p.serverMuted ? '🔒' : '🔇'}</span>}
          {p.video && <span aria-hidden>📷</span>}
          {p.screen && <span aria-hidden>🖥</span>}
        </li>
      ))}
    </ul>
  );
}

// ---------------------------------------------------------------------------
// incoming call
// ---------------------------------------------------------------------------

interface Ring {
  channelId: string;
  from: { id: string; displayName: string; username: string };
}

export function IncomingCall() {
  const { t } = useTranslation();
  const { socket } = useSocket();
  const v = useVoice();
  const nav = useNavigate();
  const [ring, setRing] = useState<Ring | null>(null);
  const [missed, setMissed] = useState<Ring[]>([]);
  const answered = useRef(false);
  const qc = useQueryClient();

  useEffect(() => {
    if (!socket) return;
    const onRing = (r: Ring) => {
      warmUp(); // the call library is ready by the time "Accept" is pressed
      setRing(r);
    };
    socket.on('call.incoming', onRing);
    return () => void socket.off('call.incoming', onRing);
  }, [socket]);
  // ringing: a sound (if wanted), and a missed call when nobody answered before it stopped
  useEffect(() => {
    if (!ring) return;
    answered.current = false;
    const stopSound = readSounds().calls ? startRing() : () => {};
    const miss = () => {
      if (!answered.current) setMissed((m) => [ring, ...m.filter((x) => x.channelId !== ring.channelId)].slice(0, 5));
      setRing(null);
    };
    const id = setTimeout(miss, 30_000);
    // the caller hung up before anybody answered
    const onChanged = async (p: { channelId: string }) => {
      if (p.channelId !== ring.channelId) return;
      try {
        const r = await qc.fetchQuery({ queryKey: ['voice', 'room', ring.channelId], queryFn: () => api.get<{ participants: RoomPerson[] }>(`/api/voice/rooms/${ring.channelId}`), staleTime: 0 });
        if (r.participants.length === 0) miss();
      } catch {
        /* keep ringing until the timeout */
      }
    };
    socket?.on('call.changed', onChanged);
    return () => {
      stopSound();
      clearTimeout(id);
      socket?.off('call.changed', onChanged);
    };
  }, [ring]); // eslint-disable-line react-hooks/exhaustive-deps
  // someone else (or I, on another device) picked up: stop ringing
  useEffect(() => {
    if (ring && v.current?.channelId === ring.channelId) setRing(null);
  }, [ring, v.current?.channelId]);

  const callBack = (m: Ring) => {
    setMissed((list) => list.filter((x) => x.channelId !== m.channelId));
    nav(`/dm/${m.channelId}`);
  };
  if (!ring)
    return missed.length > 0 ? (
      <div className="incoming-call missed" role="status">
        {missed.map((m) => (
          <div key={m.channelId} className="row">
            <span className="grow">📵 {t('voice.missed', { name: m.from.displayName })}</span>
            <button className="small primary" onClick={() => callBack(m)}>
              {t('voice.open')}
            </button>
            <button className="small ghost" aria-label={t('common.close')} onClick={() => setMissed((list) => list.filter((x) => x.channelId !== m.channelId))}>
              ✕
            </button>
          </div>
        ))}
      </div>
    ) : null;
  const accept = async () => {
    const r = ring;
    answered.current = true;
    setRing(null);
    nav(`/dm/${r.channelId}`);
    await v.join({ channelId: r.channelId, title: r.from.displayName, serverId: null, kind: 'dm' });
  };
  return (
    <div className="incoming-call" role="alertdialog" aria-label={t('voice.incoming', { name: ring.from.displayName })}>
      <strong>📞 {t('voice.incoming', { name: ring.from.displayName })}</strong>
      <div className="row">
        <button className="primary small" onClick={() => void accept()}>
          {t('voice.accept')}
        </button>
        <button
          className="small danger"
          onClick={() => {
            answered.current = true; // declined on purpose: not a missed call
            setRing(null);
          }}
        >
          {t('voice.decline')}
        </button>
      </div>
    </div>
  );
}
