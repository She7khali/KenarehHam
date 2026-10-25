/**
 * Small, pure decisions about a call (kept here so they can be tested without a LiveKit server).
 */

/** What a connection-quality report from LiveKit means for the person looking at a tile. */
export type Signal = 'ok' | 'weak' | 'lost';

export function signalOf(quality: string | undefined): Signal {
  if (quality === 'poor') return 'weak';
  if (quality === 'lost') return 'lost';
  return 'ok'; // excellent, good, or not measured yet
}

/**
 * Phones and small screens capture 540p instead of 720p: less upload on mobile data, less battery and heat, and the
 * other people see it in a tile anyway. Larger screens keep 720p.
 */
export function smallCapture(env: { coarsePointer: boolean; width: number }): boolean {
  return env.coarsePointer || env.width < 700;
}

// ---------------------------------------------------------------------------
// screen sharing: resolution, frame rate, what it is optimized for, sound
// ---------------------------------------------------------------------------

export const SHARE_RESOLUTIONS = ['720', '1080', '1440', 'max'] as const;
export const SHARE_FRAMERATES = [5, 15, 24, 30, 60] as const;
export type ShareResolution = (typeof SHARE_RESOLUTIONS)[number];
export type SharePreset = 'movie' | 'smooth' | 'text' | 'custom';

export interface ShareSettings {
  preset: SharePreset;
  resolution: ShareResolution;
  fps: number;
  /** motion: keep the frame rate when the network is tight (films, games); detail: keep it sharp (text, slides) */
  optimize: 'motion' | 'detail';
  audio: boolean;
}

export const SHARE_PRESETS: Record<Exclude<SharePreset, 'custom'>, Omit<ShareSettings, 'preset' | 'audio'>> = {
  movie: { resolution: '1080', fps: 30, optimize: 'motion' },
  smooth: { resolution: '1080', fps: 60, optimize: 'motion' },
  text: { resolution: '1080', fps: 15, optimize: 'detail' },
};

export const DEFAULT_SHARE: ShareSettings = { preset: 'movie', ...SHARE_PRESETS.movie, audio: true };

const SIZE: Record<ShareResolution, { width: number; height: number }> = {
  '720': { width: 1280, height: 720 },
  '1080': { width: 1920, height: 1080 },
  '1440': { width: 2560, height: 1440 },
  max: { width: 3840, height: 2160 }, // "as sharp as the screen", up to 4K (the browser never scales up)
};

const MIN_BPS = 800_000;
const MAX_BPS = 12_000_000;

/** Upload bitrate for a picture size and frame rate (about 0.08 bit per pixel per frame, 5 Mbit/s for 1080p at 30). */
export function shareBitrate(resolution: ShareResolution, fps: number): number {
  const { width, height } = SIZE[resolution];
  return Math.round(Math.min(MAX_BPS, Math.max(MIN_BPS, width * height * fps * 0.08)));
}

/** Settings read back from storage: anything unknown falls back to the default, so a bad value never breaks sharing. */
export function normalizeShare(v: unknown): ShareSettings {
  const o = (v && typeof v === 'object' ? v : {}) as Partial<ShareSettings>;
  const preset: SharePreset = o.preset === 'movie' || o.preset === 'smooth' || o.preset === 'text' || o.preset === 'custom' ? o.preset : DEFAULT_SHARE.preset;
  const audio = typeof o.audio === 'boolean' ? o.audio : DEFAULT_SHARE.audio;
  if (preset !== 'custom') return { preset, ...SHARE_PRESETS[preset], audio };
  return {
    preset,
    resolution: SHARE_RESOLUTIONS.includes(o.resolution as ShareResolution) ? (o.resolution as ShareResolution) : DEFAULT_SHARE.resolution,
    fps: SHARE_FRAMERATES.includes(o.fps as (typeof SHARE_FRAMERATES)[number]) ? (o.fps as number) : DEFAULT_SHARE.fps,
    optimize: o.optimize === 'detail' ? 'detail' : 'motion',
    audio,
  };
}

/** What LiveKit gets: capture options for getDisplayMedia and publish options for the video and its sound. */
export function shareOptions(s: ShareSettings) {
  const { width, height } = SIZE[s.resolution];
  const maxBitrate = shareBitrate(s.resolution, s.fps);
  return {
    capture: {
      resolution: { width, height, frameRate: s.fps },
      contentHint: s.optimize === 'motion' ? ('motion' as const) : ('detail' as const),
      // film sound as it is: no echo cancellation, noise suppression or level changes, in stereo
      audio: s.audio ? { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 2 } : false,
      systemAudio: s.audio ? ('include' as const) : ('exclude' as const),
    },
    publish: {
      screenShareEncoding: { maxBitrate, maxFramerate: s.fps },
      degradationPreference: s.optimize === 'motion' ? ('maintain-framerate' as const) : ('maintain-resolution' as const),
      // the sound of the share: high-quality stereo music, nothing skipped
      audioPreset: { maxBitrate: 128_000 },
      forceStereo: true,
      dtx: false,
      red: false,
    },
  };
}

export function captureEnv(): { coarsePointer: boolean; width: number } {
  if (typeof window === 'undefined') return { coarsePointer: false, width: 1280 };
  let coarse = false;
  try {
    coarse = window.matchMedia('(pointer: coarse)').matches;
  } catch {
    /* old browser: decide by width */
  }
  return { coarsePointer: coarse, width: window.innerWidth };
}

// ---------------------------------------------------------------------------
// the administrators' ceiling for screen sharing
// ---------------------------------------------------------------------------

export interface ShareLimit {
  resolution: ShareResolution;
  fps: number;
}
export const NO_SHARE_LIMIT: ShareLimit = { resolution: 'max', fps: 60 };

const rank = (r: ShareResolution) => SHARE_RESOLUTIONS.indexOf(r);
export const resolutionAllowed = (r: ShareResolution, limit: ShareLimit) => rank(r) <= rank(limit.resolution);
export const fpsAllowed = (f: number, limit: ShareLimit) => f <= limit.fps;

/** Settings brought within the ceiling (a preset above it keeps its purpose but uses the highest allowed values). */
export function clampShare(s: ShareSettings, limit: ShareLimit): ShareSettings {
  const resolution = resolutionAllowed(s.resolution, limit) ? s.resolution : limit.resolution;
  const fps = fpsAllowed(s.fps, limit) ? s.fps : Math.max(...SHARE_FRAMERATES.filter((f) => f <= limit.fps), SHARE_FRAMERATES[0]);
  return { ...s, resolution, fps };
}

// ---------------------------------------------------------------------------
// push to talk and volumes
// ---------------------------------------------------------------------------

export interface Ptt {
  enabled: boolean;
  /** KeyboardEvent.code of the key to hold */
  key: string;
}
export const DEFAULT_PTT: Ptt = { enabled: false, key: 'KeyV' };

export function normalizePtt(v: unknown): Ptt {
  const o = (v && typeof v === 'object' ? v : {}) as Partial<Ptt>;
  return { enabled: o.enabled === true, key: typeof o.key === 'string' && /^[A-Za-z0-9]{2,20}$/.test(o.key) ? o.key : DEFAULT_PTT.key };
}

/** "KeyV" -> "V", "Digit1" -> "1", "Space" -> "Space", "F4" -> "F4". */
export function keyLabel(code: string): string {
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^Digit\d$/.test(code)) return code.slice(5);
  return code.replace(/^(Numpad)/, 'Num ').replace(/(Left|Right)$/, ' $1');
}

/** 0 to 1 for each kind of sound (browsers cannot play louder than 1). */
export interface Volumes {
  voices: number;
  share: number;
}
export const DEFAULT_VOLUMES: Volumes = { voices: 1, share: 1 };

export function normalizeVolumes(v: unknown): Volumes {
  const o = (v && typeof v === 'object' ? v : {}) as Partial<Volumes>;
  const one = (x: unknown, d: number) => (typeof x === 'number' && Number.isFinite(x) ? Math.min(1, Math.max(0, x)) : d);
  return { voices: one(o.voices, 1), share: one(o.share, 1) };
}
