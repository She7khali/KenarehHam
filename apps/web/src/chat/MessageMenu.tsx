import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { EmojiPicker } from './EmojiPicker';
import { QUICK_REACTIONS } from './emoji';

export interface MenuItem {
  key: string;
  label: string;
  onSelect: () => void;
  danger?: boolean;
  /** draw a line above this item */
  separator?: boolean;
}

export interface MenuAnchor {
  /** the element the menu belongs to (focus returns to it when the menu closes) */
  el: HTMLElement;
}

/** Narrow screens get a sheet at the bottom of the screen; wider ones a menu next to the button. */
const isNarrow = () => typeof window !== 'undefined' && window.matchMedia('(max-width: 640px)').matches;

/**
 * Everything that can be done to one message, in a menu that works with a mouse, a finger or a keyboard
 * (arrow keys, Home, End, Escape). The hover toolbar only offers shortcuts; this menu has every action.
 */
export function MessageMenu({ anchor, items, onReact, onClose }: { anchor: MenuAnchor; items: MenuItem[]; onReact?: (emoji: string) => void; onClose: () => void }) {
  const { t } = useTranslation();
  const box = useRef<HTMLDivElement>(null);
  const [picker, setPicker] = useState(false);
  const [sheet] = useState(isNarrow);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);

  // place the menu below the button, or above it when there is no room; keep it on screen
  useLayoutEffect(() => {
    if (sheet || !box.current) return;
    const r = anchor.el.getBoundingClientRect();
    const w = box.current.offsetWidth;
    const h = box.current.offsetHeight;
    const rtl = document.documentElement.dir === 'rtl';
    let left = rtl ? r.left : r.right - w;
    left = Math.max(8, Math.min(left, window.innerWidth - w - 8));
    let top = r.bottom + 4;
    if (top + h > window.innerHeight - 8) top = Math.max(8, r.top - h - 4);
    setPos({ top, left });
  }, [anchor, sheet, picker]);

  const close = (refocus = true) => {
    onClose();
    if (refocus) anchor.el.focus();
  };

  useEffect(() => {
    const first = box.current?.querySelector<HTMLElement>('[role="menuitem"]');
    first?.focus();
    const outside = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node) && !anchor.el.contains(e.target as Node)) close(false);
    };
    // a menu fixed on the screen would drift away from its message: close it when the list scrolls
    const scrolled = (e: Event) => {
      if (!box.current?.contains(e.target as Node)) close(false);
    };
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('scroll', scrolled, true);
    return () => {
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('scroll', scrolled, true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      if (picker) setPicker(false);
      else close();
      return;
    }
    if (e.key === 'Tab') {
      close(false);
      return;
    }
    const list = [...(box.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
    const i = list.indexOf(document.activeElement as HTMLElement);
    const next: Record<string, number> = { ArrowDown: i + 1, ArrowUp: i - 1, Home: 0, End: list.length - 1 };
    if (e.key in next && list.length) {
      e.preventDefault();
      list[(next[e.key] + list.length) % list.length].focus();
    }
  };

  const run = (fn: () => void) => {
    close(false);
    fn();
  };

  const body: ReactNode = picker ? (
    <EmojiPicker
      style={{ position: 'static', boxShadow: 'none', border: 'none', width: '100%' }}
      onClose={() => setPicker(false)}
      onPick={(e) => run(() => onReact?.(e))}
    />
  ) : (
    <>
      {onReact && (
        <div className="menu-reactions" role="group" aria-label={t('chat.addReaction')}>
          {QUICK_REACTIONS.map((e) => (
            <button key={e} role="menuitem" aria-label={e} onClick={() => run(() => onReact(e))}>
              {e}
            </button>
          ))}
          <button role="menuitem" aria-label={t('chat.moreReactions')} title={t('chat.moreReactions')} onClick={() => setPicker(true)}>
            ☺&#xFE0E;+
          </button>
        </div>
      )}
      {items.map((it) => (
        <div key={it.key}>
          {it.separator && <hr />}
          <button role="menuitem" className={it.danger ? 'danger-text' : undefined} onClick={() => run(it.onSelect)}>
            {it.label}
          </button>
        </div>
      ))}
    </>
  );

  return (
    <>
      {sheet && <div className="menu-backdrop" onPointerDown={() => close(false)} aria-hidden />}
      <div
        ref={box}
        className={`menu msg-menu${sheet ? ' sheet' : ''}`}
        role="menu"
        aria-label={t('chat.messageActions')}
        onKeyDown={onKeyDown}
        style={sheet ? undefined : { position: 'fixed', top: pos?.top ?? -9999, left: pos?.left ?? -9999 }}
      >
        {body}
      </div>
    </>
  );
}

/** Opens the menu after a finger rests on a message for a moment (and not when it scrolls). */
export function useLongPress(onLong: () => void, ms = 550) {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const start = useRef<{ x: number; y: number } | null>(null);
  const fired = useRef(false);
  const cancel = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    start.current = null;
  };
  return {
    onPointerDown: (e: React.PointerEvent) => {
      if (e.pointerType !== 'touch') return;
      fired.current = false;
      start.current = { x: e.clientX, y: e.clientY };
      timer.current = setTimeout(() => {
        fired.current = true;
        onLong();
      }, ms);
    },
    onPointerMove: (e: React.PointerEvent) => {
      if (start.current && Math.hypot(e.clientX - start.current.x, e.clientY - start.current.y) > 10) cancel();
    },
    onPointerUp: cancel,
    onPointerCancel: cancel,
    // after a long press the phone would show its own text menu as well
    onContextMenu: (e: React.MouseEvent) => {
      if (fired.current) e.preventDefault();
    },
  };
}
