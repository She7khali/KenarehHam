import { useTranslation } from 'react-i18next';
import type { MessageSnapshot, ReportDetail, ReportItem, ReportStatus, ServerSnapshot, UserSnapshot } from '../api';
import { fmtDate } from './ui';

/** The colour of a report's state. */
export function StatusBadge({ status }: { status: ReportStatus }) {
  const { t } = useTranslation();
  const tone = status === 'open' ? 'warn' : status === 'actioned' ? 'bad' : '';
  return <span className={`badge ${tone}`}>{t(`reportStatus.${status}`)}</span>;
}

/** "Message" / "Person" / "Server", with a small sign so the kind can be told apart at a glance. */
export function TargetLabel({ target }: { target: ReportItem['target'] }) {
  const { t } = useTranslation();
  const sign = target === 'message' ? '💬' : target === 'user' ? '👤' : '🏛';
  return (
    <span className="nowrap">
      <span aria-hidden>{sign}&#xFE0E; </span>
      {t(`reportTarget.${target}`)}
    </span>
  );
}

/** Where a reported item is: "Gold Hall · #general", "Direct message", "Gold Hall". */
export function placeOf(r: Pick<ReportItem, 'target' | 'kind' | 'serverName' | 'channelName'>, t: (k: string) => string): string {
  if (r.target === 'message') {
    if (r.kind === 'dm') return t('admin.reports.dm');
    if (r.kind === 'group_dm') return t('admin.reports.groupDm');
    return `${r.serverName ?? ''} · #${r.channelName ?? ''}`;
  }
  return r.serverName ?? '—';
}

/** What was reported, as it was at the moment of the report (sealed on the server, shown only here and audited). */
export function ReportedContent({ r }: { r: ReportDetail }) {
  const { t, i18n } = useTranslation();
  if (r.target === 'message') {
    const s = r.snapshot as MessageSnapshot;
    return (
      <>
        <p className="small muted">
          {r.kind === 'channel' ? `${s.serverName} · #${s.channelName}` : t(r.kind === 'dm' ? 'admin.reports.dm' : 'admin.reports.groupDm')} · {fmtDate(s.messageCreatedAt, i18n.language)}
        </p>
        <div className="card" style={{ borderColor: 'var(--border-strong)' }}>
          <div className="small">
            <strong>{s.authorName}</strong> <span className="muted ltr">@{r.author.username}</span>
          </div>
          <div style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', marginTop: '.4rem' }}>{s.content || '—'}</div>
          {s.supplied && <p className="small muted" style={{ margin: '.5rem 0 0' }}>🔒 {t('admin.reports.supplied')}</p>}
          {s.attachments.length > 0 && (
            <div className="small muted" style={{ marginTop: '.5rem' }}>
              📎 {s.attachments.join(', ')}
            </div>
          )}
        </div>
        <p className="small muted">{r.messageExists ? t('admin.reports.stillThere') : t('admin.reports.alreadyGone')}</p>
      </>
    );
  }
  if (r.target === 'user') {
    const s = r.snapshot as UserSnapshot;
    return (
      <div className="card" style={{ borderColor: 'var(--border-strong)' }}>
        <div>
          <strong>{s.displayName}</strong> <span className="muted ltr">@{s.username}</span>
          {r.author.status !== 'active' && <span className="badge bad" style={{ marginInlineStart: '.5rem' }}>{t(`userStatus.${r.author.status}`, { defaultValue: r.author.status })}</span>}
        </div>
        <div className="small muted">{t('admin.reports.accountSince', { date: fmtDate(s.accountCreatedAt, i18n.language) })}</div>
        {s.serverName && <div className="small muted">{t('admin.reports.reportedIn', { server: s.serverName })}</div>}
        <p className="small muted" style={{ marginBlockEnd: 0 }}>
          {t('admin.reports.personNote')}
        </p>
      </div>
    );
  }
  const s = r.snapshot as ServerSnapshot;
  return (
    <div className="card" style={{ borderColor: 'var(--border-strong)' }}>
      <div>
        <strong>{s.serverName}</strong>
        {r.serverSuspended && <span className="badge bad" style={{ marginInlineStart: '.5rem' }}>{t('admin.servers.suspended')}</span>}
      </div>
      <div className="small muted">
        {t('admin.reports.serverFacts', { owner: s.ownerName, members: s.members, date: fmtDate(s.serverCreatedAt, i18n.language) })}
      </div>
    </div>
  );
}
