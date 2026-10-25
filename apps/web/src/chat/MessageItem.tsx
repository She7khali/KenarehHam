import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { formatBytes, type Attachment, type Msg } from '../api';
import { EmojiPicker } from './EmojiPicker';
import { MessageMenu, useLongPress, type MenuAnchor, type MenuItem } from './MessageMenu';
import { QUICK_REACTIONS } from './emoji';
import { RichText } from './RichText';
import { PollView } from './ChatExtras';
import { parseRich, plainText } from './rich';

export interface MessageFlags {
  canSend: boolean;
  canReact: boolean;
  canThread: boolean;
  canModerate: boolean;
  /** rendering inside a thread panel: no thread button */
  inThread?: boolean;
  /** may pin and unpin (moderators in a server, everybody in a conversation) */
  canPin?: boolean;
}

export interface MessageActions {
  onReply: (m: Msg) => void;
  onReact: (m: Msg, emoji: string) => void;
  onOpenThread: (m: Msg) => void;
  onStartEdit: (m: Msg) => void;
  onCancelEdit: () => void;
  onSaveEdit: (m: Msg, text: string) => void;
  onDelete: (m: Msg) => void;
  onReport: (m: Msg) => void;
  /** report the person who wrote it (not only this message) */
  onReportAuthor: (m: Msg) => void;
  onCopy: (m: Msg) => void;
  onJump: (messageId: string) => void;
  onImage: (a: Attachment) => void;
  onRetry: (m: Msg) => void;
  onDiscard: (m: Msg) => void;
  onPin: (m: Msg) => void;
  onVote: (m: Msg, options: number[]) => void;
  onClosePoll: (m: Msg) => void;
}

interface Props {
  m: Msg;
  compact: boolean;
  meId: string;
  meUsername: string;
  authorName: string;
  knownUsers: Set<string>;
  flags: MessageFlags;
  actions: MessageActions;
  editing: boolean;
  flash?: boolean;
  highlight?: string[];
  time: string;
}

const initialOf = (name: string) => (name.trim()[0] ?? '?').toUpperCase();
const isImage = (a: Attachment) => a.hasThumb && a.mime.startsWith('image/');

function AttachmentView({ a, onImage }: { a: Attachment; onImage: (a: Attachment) => void }) {
  const { t } = useTranslation();
  if (isImage(a)) {
    const w = a.width && a.height ? Math.min(320, a.width) : 320;
    return (
      <button className="att-image" onClick={() => onImage(a)} aria-label={t('chat.openImage', { name: a.name })} style={{ maxWidth: w }}>
        <img src={`/api/attachments/${a.id}/thumb`} alt={a.name} loading="lazy" width={a.width ?? undefined} height={a.height ?? undefined} />
      </button>
    );
  }
  return (
    <a className="att-file" href={`/api/attachments/${a.id}`} download={a.name}>
      <span className="att-icon" aria-hidden>
        📄
      </span>
      <span className="att-meta">
        <span className="att-name">{a.name}</span>
        <span className="muted small">{formatBytes(a.size)}</span>
      </span>
    </a>
  );
}

function EditBox({ initialValue, onSave, onCancel }: { initialValue: string; onSave: (v: string) => void; onCancel: () => void }) {
  const { t } = useTranslation();
  const [v, setV] = useState(initialValue);
  return (
    <div>
      <textarea
        autoFocus
        rows={2}
        value={v}
        maxLength={4000}
        onChange={(e) => setV(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') onCancel();
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            if (v.trim()) onSave(v.trim());
          }
        }}
      />
      <div className="small muted">
        {t('chat.editHint')}{' '}
        <button className="link" onClick={() => v.trim() && onSave(v.trim())}>
          {t('common.save')}
        </button>
      </div>
    </div>
  );
}

export function MessageItem({ m, compact, meId, meUsername, authorName, knownUsers, flags, actions, editing, flash, highlight, time }: Props) {
  const { t } = useTranslation();
  const [picker, setPicker] = useState(false);
  const [menu, setMenu] = useState<MenuAnchor | null>(null);
  const moreRef = useRef<HTMLButtonElement>(null);
  const mine = m.author.id === meId;
  const mentionsMe = m.mentions.userIds.includes(meId) || (m.mentions.everyone && !mine);
  const settled = !m.pending && !m.failed;
  /** an encrypted message whose text this browser does not show: nothing to copy, edit or report */
  const opened = !m.sealed;
  const canMenu = settled && !editing;
  const openMenu = (el: HTMLElement | null) => {
    if (el) setMenu({ el });
  };
  const longPress = useLongPress(() => {
    if (canMenu) openMenu(moreRef.current);
  });

  // every action, also on phones (no hover) and from the keyboard
  const items: MenuItem[] = [];
  if (flags.canSend) items.push({ key: 'reply', label: t('chat.reply'), onSelect: () => actions.onReply(m) });
  if (flags.canThread && !flags.inThread && !m.thread) items.push({ key: 'thread', label: t('chat.startThread'), onSelect: () => actions.onOpenThread(m) });
  if (m.thread && !flags.inThread) items.push({ key: 'open-thread', label: t('chat.openThread'), onSelect: () => actions.onOpenThread(m) });
  if (flags.canPin && !flags.inThread && !m.threadId) items.push({ key: 'pin', label: m.pinnedAt ? t('pins.unpin') : t('pins.pin'), onSelect: () => actions.onPin(m) });
  if (mine && flags.canSend && opened && !m.poll) items.push({ key: 'edit', label: t('chat.edit'), onSelect: () => actions.onStartEdit(m) });
  if (m.content) items.push({ key: 'copy', label: t('chat.copyText'), onSelect: () => actions.onCopy(m) });
  if (mine || flags.canModerate) items.push({ key: 'delete', label: t('chat.delete'), onSelect: () => actions.onDelete(m), danger: true });
  if (!mine) {
    if (opened) items.push({ key: 'report', label: t('chat.reportMessage'), onSelect: () => actions.onReport(m), separator: true, danger: true });
    items.push({ key: 'report-author', label: t('chat.reportPerson', { name: authorName }), onSelect: () => actions.onReportAuthor(m), danger: true });
  }

  return (
    <div
      className={`msg${compact ? ' compact' : ''}${m.pending ? ' pending' : ''}${m.failed ? ' failed' : ''}${mentionsMe ? ' mentioned' : ''}${flash ? ' flash' : ''}`}
      data-testid="message"
      data-mid={m.id}
      {...longPress}
    >
      {compact ? (
        <div className="gutter time-hover">{time}</div>
      ) : (
        <div className="avatar" aria-hidden>
          {initialOf(authorName)}
        </div>
      )}
      <div className="body">
        {m.replyTo && (
          <button className="reply-quote" onClick={() => !m.replyTo!.deleted && actions.onJump(m.replyTo!.id)} disabled={m.replyTo.deleted}>
            <span className="reply-arrow" aria-hidden>
              ↱
            </span>
            {m.replyTo.deleted ? (
              <em className="muted">{t('chat.replyDeleted')}</em>
            ) : (
              <>
                <strong>{m.replyTo.author}</strong> <span className="muted" dir="auto">{plainText(parseRich(m.replyTo.snippet)) || t('chat.attachment')}</span>
              </>
            )}
          </button>
        )}
        {!compact && (
          <div className="meta">
            <span className="author">{authorName}</span>
            <span className="when">{time}</span>
            {m.pinnedAt && (
              <span className="pinned-mark" title={t('pins.pinnedMark')} aria-label={t('pins.pinnedMark')}>
                📌
              </span>
            )}
          </div>
        )}
        {editing ? (
          <EditBox initialValue={m.content} onCancel={actions.onCancelEdit} onSave={(v) => actions.onSaveEdit(m, v)} />
        ) : m.sealed ? (
          <div className="text sealed">🔒 {t(`e2ee.sealed.${m.sealed}`)}</div>
        ) : (
          m.content && (
            <div className="text" dir="auto">
              <RichText content={m.content} knownUsers={knownUsers} me={meUsername.toLowerCase()} highlight={highlight} />
              {m.editedAt && <span className="edited">({t('chat.edited')})</span>}
            </div>
          )
        )}
        {m.poll && !editing && (
          <PollView m={m} canVote={settled} canClose={settled && (mine || flags.canModerate)} onVote={(o) => actions.onVote(m, o)} onClose={() => actions.onClosePoll(m)} />
        )}
        {m.attachments.length > 0 && (
          <div className="attachments">
            {m.attachments.map((a) => (
              <AttachmentView key={a.id} a={a} onImage={actions.onImage} />
            ))}
          </div>
        )}
        {m.reactions.length > 0 && (
          <div className="reactions">
            {m.reactions.map((r) => (
              <button
                key={r.emoji}
                className={`reaction${r.me ? ' mine' : ''}`}
                disabled={!flags.canReact}
                aria-pressed={r.me}
                title={t('chat.reactionTitle', { emoji: r.emoji, count: r.count })}
                onClick={() => actions.onReact(m, r.emoji)}
              >
                <span>{r.emoji}</span> <span className="count">{r.count}</span>
              </button>
            ))}
          </div>
        )}
        {m.thread && !flags.inThread && (
          <button className="thread-chip" onClick={() => actions.onOpenThread(m)}>
            🧵 <strong>{m.thread.name}</strong> · {t('chat.replies', { count: m.thread.replyCount })}
          </button>
        )}
        {m.failed && (
          <div className="small">
            <button className="link" onClick={() => actions.onRetry(m)}>
              {t('chat.retry')}
            </button>
            {' · '}
            <button className="link" onClick={() => actions.onDiscard(m)}>
              {t('chat.discard')}
            </button>
          </div>
        )}
      </div>

      {settled && !editing && (
        <div className="tools" role="toolbar" aria-label={t('chat.messageActions')}>
          {flags.canReact && (
            <span style={{ position: 'relative' }}>
              {QUICK_REACTIONS.slice(0, 2).map((e) => (
                <button key={e} onClick={() => actions.onReact(m, e)} aria-label={e}>
                  {e}
                </button>
              ))}
              <button onClick={() => setPicker((v) => !v)} aria-label={t('chat.addReaction')} title={t('chat.addReaction')}>
                ☺
              </button>
              {picker && (
                <EmojiPicker
                  style={{ position: 'absolute', insetInlineEnd: 0, top: '100%', zIndex: 70 }}
                  onClose={() => setPicker(false)}
                  onPick={(e) => {
                    setPicker(false);
                    actions.onReact(m, e);
                  }}
                />
              )}
            </span>
          )}
          {flags.canSend && <button onClick={() => actions.onReply(m)}>{t('chat.reply')}</button>}
          {flags.canThread && !flags.inThread && !m.thread && <button onClick={() => actions.onOpenThread(m)}>{t('chat.startThread')}</button>}
          {mine && flags.canSend && opened && !m.poll && <button onClick={() => actions.onStartEdit(m)}>{t('chat.edit')}</button>}
          {(mine || flags.canModerate) && <button onClick={() => actions.onDelete(m)}>{t('chat.delete')}</button>}
          {!mine && opened && <button onClick={() => actions.onReport(m)}>{t('chat.report')}</button>}
          <button onClick={(e) => openMenu(e.currentTarget)} aria-label={t('chat.more')} title={t('chat.more')} aria-haspopup="menu">
            ⋯
          </button>
        </div>
      )}
      {canMenu && (
        <button ref={moreRef} className="msg-more" onClick={(e) => openMenu(e.currentTarget)} aria-label={t('chat.moreFor', { name: authorName })} aria-haspopup="menu" aria-expanded={!!menu}>
          ⋯
        </button>
      )}
      {menu && <MessageMenu anchor={menu} items={items} onReact={flags.canReact ? (e) => actions.onReact(m, e) : undefined} onClose={() => setMenu(null)} />}
    </div>
  );
}
