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
