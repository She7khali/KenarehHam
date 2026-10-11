import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { EMOJI_GROUPS, QUICK_REACTIONS, recentEmoji, rememberEmoji } from './emoji';

/** Small popover with a quick row, recents and the curated emoji groups. Closes on outside click or Escape. */
export function EmojiPicker({ onPick, onClose, style }: { onPick: (emoji: string) => void; onClose: () => void; style?: React.CSSProperties }) {
  const { t } = useTranslation();
  const ref = useRef<HTMLDivElement>(null);
  const [group, setGroup] = useState(EMOJI_GROUPS[0].id);
  const recents = useMemo(() => recentEmoji(), []);

  useEffect(() => {
    const away = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && onClose();
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('mousedown', away);
      document.removeEventListener('keydown', esc);
    };
  }, [onClose]);

  const pick = (e: string) => {
    rememberEmoji(e);
    onPick(e);
  };
  const list = EMOJI_GROUPS.find((g) => g.id === group)?.emojis ?? [];

  return (
    <div className="emoji-picker" ref={ref} style={style} role="dialog" aria-label={t('chat.emoji')}>
      <div className="emoji-row" aria-label={t('chat.quickReactions')}>
        {QUICK_REACTIONS.map((e) => (
          <button key={e} className="emoji-btn big" onClick={() => pick(e)}>
            {e}
          </button>
        ))}
      </div>
      {recents.length > 0 && (
        <div className="emoji-row" aria-label={t('chat.recentEmoji')}>
          {recents.map((e) => (
            <button key={e} className="emoji-btn" onClick={() => pick(e)}>
              {e}
            </button>
          ))}
        </div>
      )}
      <div className="emoji-tabs" role="tablist">
        {EMOJI_GROUPS.map((g) => (
          <button key={g.id} role="tab" aria-selected={g.id === group} className={g.id === group ? 'active' : ''} onClick={() => setGroup(g.id)}>
            {g.label}
          </button>
        ))}
      </div>
      <div className="emoji-grid">
        {list.map((e) => (
          <button key={e} className="emoji-btn" onClick={() => pick(e)}>
            {e}
          </button>
        ))}
      </div>
    </div>
  );
}
