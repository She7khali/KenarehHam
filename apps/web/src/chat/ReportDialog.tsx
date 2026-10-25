import { useId, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { REPORT_CATEGORIES, type ReportCategory } from '@kenareham/shared';
import { api, type Msg } from '../api';
import { Alert, Field, Modal, useErrorText } from '../components/ui';
import { parseRich, plainText } from './rich';

/** What a member can report. */
export type ReportSubject =
  | { type: 'message'; message: Msg; authorName: string; inServer: boolean }
  | { type: 'user'; user: { id: string; displayName: string; username: string }; serverId: string | null }
  | { type: 'server'; server: { id: string; name: string } };

/**
 * One dialog for every kind of report: a reason from a short list (so the moderators can sort them), optional details,
 * and a plain sentence about who will see it.
 */
export function ReportDialog({ subject, onClose, onDone }: { subject: ReportSubject; onClose: () => void; onDone: () => void }) {
  const { t } = useTranslation();
  const errText = useErrorText();
  const legendId = useId();
  const [category, setCategory] = useState<ReportCategory | null>(null);
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const title =
    subject.type === 'message' ? t('report.title') : subject.type === 'user' ? t('report.titleUser', { name: subject.user.displayName }) : t('report.titleServer', { name: subject.server.name });
  const who =
    subject.type === 'message' ? (subject.inServer ? t('report.privacy') : t('report.privacyDm')) : subject.type === 'user' ? t('report.privacyUser') : t('report.privacyServer');

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!category) {
      setError(t('report.pickCategory'));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const body = { category, reason };
      // end-to-end encrypted: the server cannot read the message, so the text shown here goes with the report
      if (subject.type === 'message') await api.post(`/api/messages/${subject.message.id}/report`, subject.message.e2ee ? { ...body, content: subject.message.content } : body);
      else if (subject.type === 'user') await api.post(`/api/users/${subject.user.id}/report`, { ...body, ...(subject.serverId ? { serverId: subject.serverId } : {}) });
      else await api.post(`/api/servers/${subject.server.id}/report`, body);
      onDone();
      onClose();
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={title} onClose={onClose}>
      <form onSubmit={submit} className="stack">
        {error && <Alert>{error}</Alert>}
        {subject.type === 'message' && (
          <blockquote className="reply-quote" style={{ display: 'block', margin: 0 }}>
            <strong>{subject.authorName}</strong>: <span className="muted">{plainText(parseRich(subject.message.content)).slice(0, 200) || t('chat.attachment')}</span>
          </blockquote>
        )}
        {subject.type === 'user' && (
          <p style={{ margin: 0 }}>
            <strong>{subject.user.displayName}</strong> <span className="muted ltr">@{subject.user.username}</span>
          </p>
        )}
        {subject.type === 'server' && (
          <p style={{ margin: 0 }}>
            <strong>{subject.server.name}</strong>
          </p>
        )}
        <fieldset className="report-cats" aria-describedby={legendId}>
          <legend id={legendId}>{t('report.category')}</legend>
          {REPORT_CATEGORIES.map((c) => (
            <label key={c} className={`report-cat${category === c ? ' picked' : ''}`}>
              <input type="radio" name="category" value={c} checked={category === c} onChange={() => setCategory(c)} />
              <span>
                <span className="report-cat-name">{t(`reportCat.${c}`)}</span>
                <span className="muted small">{t(`reportCatHint.${c}`)}</span>
              </span>
            </label>
          ))}
        </fieldset>
        <Field label={t('report.reason')}>
          {(id) => <textarea id={id} rows={3} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} placeholder={t('report.reasonHint')} />}
        </Field>
        <p className="muted small" style={{ margin: 0 }}>
          {who}
        </p>
        {subject.type === 'message' && subject.message.e2ee && (
          <p className="muted small" style={{ margin: 0 }}>
            🔒 {t('report.e2eeNote')}
          </p>
        )}
        <div className="row">
          <button className="danger" disabled={busy}>
            {t('report.submit')}
          </button>
        </div>
      </form>
    </Modal>
  );
}
