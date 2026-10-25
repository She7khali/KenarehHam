/**
 * Notification sounds, made with Web Audio (no sound files, nothing fetched). Preferences live in this browser only.
 * Browsers allow sound only after the person has interacted with the page once; before that the sounds are skipped.
 */

export type MessageSounds = 'off' | 'mentions' | 'all';
export interface SoundPrefs {
  /** mentions: direct messages and @mentions; all: also every new message in the open channel while the tab is hidden */
  messages: MessageSounds;
  /** ring for incoming calls */
  calls: boolean;
}

const KEY = 'kn-sounds';
export const DEFAULT_SOUNDS: SoundPrefs = { messages: 'mentions', calls: true };

export function normalizeSounds(v: unknown): SoundPrefs {
  const o = (v && typeof v === 'object' ? v : {}) as Partial<SoundPrefs>;
  return {
    messages: o.messages === 'off' || o.messages === 'all' || o.messages === 'mentions' ? o.messages : DEFAULT_SOUNDS.messages,
    calls: typeof o.calls === 'boolean' ? o.calls : DEFAULT_SOUNDS.calls,
  };
}

export function readSounds(): SoundPrefs {
  try {
    return normalizeSounds(JSON.parse(localStorage.getItem(KEY) ?? 'null'));
  } catch {
    return DEFAULT_SOUNDS;
  }
}

export function writeSounds(p: SoundPrefs): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(p));
  } catch {
    /* storage blocked: the default applies */
  }
}

/** Should a message event make a sound? (pure, tested) */
export function shouldChime(
  prefs: SoundPrefs,
  e: { kind: 'dm' | 'mention' | 'channel'; channelId: string; authorId?: string },
  ctx: { me: string; viewingChannelId: string | null; visible: boolean },
): boolean {
  if (prefs.messages === 'off') return false;
  if (e.authorId && e.authorId === ctx.me) return false;
  // looking right at it: the message is on screen already
  if (ctx.visible && ctx.viewingChannelId === e.channelId) return false;
  if (e.kind === 'channel') return prefs.messages === 'all' && !ctx.visible;
  return true;
}

/** The conversation or channel on screen, from the address (/dm/:id or /s/:server/:channel). */
export function viewingChannel(path: string): string | null {
  const dm = /^\/dm\/([^/]+)$/.exec(path);
  if (dm && dm[1] !== 'friends') return dm[1];
  const ch = /^\/s\/[^/]+\/([^/]+)/.exec(path);
  return ch ? ch[1] : null;
}

// ---- playing ------------------------------------------------------------------------------------------------------------

let audio: AudioContext | null = null;
let lastChime = 0;

function ctx(): AudioContext | null {
  try {
    audio ??= new AudioContext();
    if (audio.state === 'suspended') void audio.resume().catch(() => {});
    return audio.state === 'running' ? audio : null;
  } catch {
    return null;
  }
}

function tone(a: AudioContext, freq: number, start: number, length: number, volume: number) {
  const osc = a.createOscillator();
  const gain = a.createGain();
  osc.type = 'sine';
  osc.frequency.value = freq;
  gain.gain.setValueAtTime(0, a.currentTime + start);
  gain.gain.linearRampToValueAtTime(volume, a.currentTime + start + 0.02);
  gain.gain.exponentialRampToValueAtTime(0.0001, a.currentTime + start + length);
  osc.connect(gain).connect(a.destination);
  osc.start(a.currentTime + start);
  osc.stop(a.currentTime + start + length + 0.05);
}

/** A short two-note chime for a message (at most one every 1.5 seconds). */
export function chime(): void {
  const now = Date.now();
  if (now - lastChime < 1500) return;
  lastChime = now;
  const a = ctx();
  if (!a) return;
  tone(a, 880, 0, 0.18, 0.08);
  tone(a, 1318.5, 0.09, 0.25, 0.06);
}

/** Ring until the returned function is called (a soft repeating pattern, every 2.5 s). */
export function ring(): () => void {
  const play = () => {
    const a = ctx();
    if (!a) return;
    tone(a, 659.3, 0, 0.35, 0.09);
    tone(a, 784, 0.4, 0.35, 0.09);
    tone(a, 659.3, 0.8, 0.35, 0.07);
  };
  play();
  const id = setInterval(play, 2500);
  return () => clearInterval(id);
}
