import { describe, expect, it } from 'vitest';
import { signalOf, smallCapture } from './callTuning';

describe('call tuning', () => {
  it('only weak or lost connections are marked', () => {
    expect(signalOf('excellent')).toBe('ok');
    expect(signalOf('good')).toBe('ok');
    expect(signalOf('unknown')).toBe('ok');
    expect(signalOf(undefined)).toBe('ok');
    expect(signalOf('poor')).toBe('weak');
    expect(signalOf('lost')).toBe('lost');
  });

  it('phones and narrow windows capture a smaller video, desktops keep 720p', () => {
    expect(smallCapture({ coarsePointer: true, width: 1024 })).toBe(true);
    expect(smallCapture({ coarsePointer: false, width: 390 })).toBe(true);
    expect(smallCapture({ coarsePointer: false, width: 1280 })).toBe(false);
  });
});
