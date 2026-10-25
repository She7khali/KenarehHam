import { describe, expect, it } from 'vitest';
import { DEFAULT_SHARE, normalizeShare, shareBitrate, shareOptions, signalOf, smallCapture } from './callTuning';

describe('call tuning', () => {
  it('only weak or lost connections are marked', () => {
    expect(signalOf('excellent')).toBe('ok');
    expect(signalOf('good')).toBe('ok');
    expect(signalOf('unknown')).toBe('ok');
    expect(signalOf(undefined)).toBe('ok');
    expect(signalOf('poor')).toBe('weak');
    expect(signalOf('lost')).toBe('lost');
  });

  it('screen sharing: a movie gets 1080p at 30 fps, smooth motion and high-quality stereo sound', () => {
    const o = shareOptions(DEFAULT_SHARE);
    expect(o.capture.resolution).toEqual({ width: 1920, height: 1080, frameRate: 30 });
    expect(o.capture.contentHint).toBe('motion');
    expect(o.capture.audio).toMatchObject({ echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 2 });
    expect(o.publish).toMatchObject({ degradationPreference: 'maintain-framerate', forceStereo: true, dtx: false, red: false, audioPreset: { maxBitrate: 128_000 } });
    expect(o.publish.screenShareEncoding).toEqual({ maxBitrate: shareBitrate('1080', 30), maxFramerate: 30 });
  });

  it('screen sharing: text stays sharp, no sound when not wanted, bitrate grows with size and frame rate within limits', () => {
    const o = shareOptions({ preset: 'custom', resolution: '720', fps: 5, optimize: 'detail', audio: false });
    expect(o.capture.contentHint).toBe('detail');
    expect(o.capture.audio).toBe(false);
    expect(o.capture.systemAudio).toBe('exclude');
    expect(o.publish.degradationPreference).toBe('maintain-resolution');
    expect(shareBitrate('720', 5)).toBe(800_000); // floor
    expect(shareBitrate('1080', 30)).toBeGreaterThan(shareBitrate('720', 30));
    expect(shareBitrate('1080', 60)).toBeGreaterThan(shareBitrate('1080', 30));
    expect(shareBitrate('max', 60)).toBe(12_000_000); // ceiling
  });

  it('stored share settings are checked: presets win over stale numbers, nonsense falls back', () => {
    expect(normalizeShare({ preset: 'smooth', fps: 5, audio: false })).toEqual({ preset: 'smooth', resolution: '1080', fps: 60, optimize: 'motion', audio: false });
    expect(normalizeShare({ preset: 'custom', resolution: '1440', fps: 24, optimize: 'detail', audio: true })).toEqual({ preset: 'custom', resolution: '1440', fps: 24, optimize: 'detail', audio: true });
    expect(normalizeShare({ preset: 'custom', resolution: '8k', fps: 1000 })).toMatchObject({ resolution: '1080', fps: 30, optimize: 'motion' });
    expect(normalizeShare('garbage')).toEqual(DEFAULT_SHARE);
    expect(normalizeShare(null)).toEqual(DEFAULT_SHARE);
  });

  it('phones and narrow windows capture a smaller video, desktops keep 720p', () => {
    expect(smallCapture({ coarsePointer: true, width: 1024 })).toBe(true);
    expect(smallCapture({ coarsePointer: false, width: 390 })).toBe(true);
    expect(smallCapture({ coarsePointer: false, width: 1280 })).toBe(false);
  });
});

describe('limits, push to talk and volumes', () => {
  it('a share is brought within the administrators\' ceiling', async () => {
    const { clampShare, NO_SHARE_LIMIT } = await import('./callTuning');
    expect(clampShare({ preset: 'smooth', resolution: '1080', fps: 60, optimize: 'motion', audio: true }, { resolution: '720', fps: 30 })).toEqual({
      preset: 'smooth',
      resolution: '720',
      fps: 30,
      optimize: 'motion',
      audio: true,
    });
    expect(clampShare({ preset: 'custom', resolution: 'max', fps: 24, optimize: 'motion', audio: true }, { resolution: '1440', fps: 15 })).toMatchObject({ resolution: '1440', fps: 15 });
    const s = { preset: 'movie' as const, resolution: '1080' as const, fps: 30, optimize: 'motion' as const, audio: false };
    expect(clampShare(s, NO_SHARE_LIMIT)).toEqual(s);
  });

  it('push-to-talk and volume settings are checked when read back', async () => {
    const { normalizePtt, normalizeVolumes, keyLabel } = await import('./callTuning');
    expect(normalizePtt({ enabled: true, key: 'Space' })).toEqual({ enabled: true, key: 'Space' });
    expect(normalizePtt({ enabled: 'yes', key: '<script>' })).toEqual({ enabled: false, key: 'KeyV' });
    expect(keyLabel('KeyV')).toBe('V');
    expect(keyLabel('Digit3')).toBe('3');
    expect(keyLabel('ControlLeft')).toBe('Control Left');
    expect(normalizeVolumes({ voices: 2, share: -1 })).toEqual({ voices: 1, share: 0 });
    expect(normalizeVolumes({ voices: 0.4 })).toEqual({ voices: 0.4, share: 1 });
  });
});
