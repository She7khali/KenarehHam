import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../../api';
import { Alert, fmtDate, useErrorText } from '../../components/ui';
import { TransferServerDialog } from '../../chat/TransferServer';

interface AdminServer {
  id: string;
  name: string;
  ownerName: string;
  members: number;
  suspended: boolean;
  scanRequired: boolean;
  retentionDays: number | null;
  createdAt: string;
}

export function ServersPage() {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const errText = useErrorText();
  const [error, setError] = useState<string | null>(null);
  const [transfer, setTransfer] = useState<AdminServer | null>(null);
  const q = useQuery({ queryKey: ['admin', 'servers'], queryFn: () => api.get<{ servers: AdminServer[] }>('/api/admin/servers') });
  const toggle = async (s: AdminServer) => {
    if (!s.suspended && !window.confirm(t('common.confirm'))) return;
    try {
      await api.post(`/api/admin/servers/${s.id}/${s.suspended ? 'unsuspend' : 'suspend'}`);
      await qc.invalidateQueries({ queryKey: ['admin', 'servers'] });
    } catch (e) {
      setError(errText(e));
    }
  };
  const list = q.data?.servers ?? [];
  return (
    <>
      <h1>{t('admin.nav.servers')}</h1>
      <p className="muted small">{t('admin.servers.privacy')}</p>
      {error && <Alert>{error}</Alert>}
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>{t('admin.servers.name')}</th>
              <th>{t('admin.servers.owner')}</th>
              <th>{t('admin.servers.members')}</th>
              <th>{t('admin.servers.retention')}</th>
              <th>{t('admin.servers.scan')}</th>
              <th>{t('admin.referrals.status')}</th>
              <th>
                <span className="sr-only">{t('common.actions')}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {list.map((s) => (
              <tr key={s.id}>
                <td>
                  <div>{s.name}</div>
                  <div className="muted small">{fmtDate(s.createdAt, i18n.language, false)}</div>
                </td>
                <td className="ltr">@{s.ownerName}</td>
                <td>{s.members}</td>
                <td className="small">{s.retentionDays ? t('admin.servers.days', { n: s.retentionDays }) : t('admin.servers.forever')}</td>
                <td>
                  <label className="switch small">
                    <input
                      type="checkbox"
                      aria-label={`${t('admin.servers.scan')}: ${s.name}`}
                      checked={s.scanRequired}
                      onChange={async (e) => {
                        try {
                          await api.post(`/api/admin/servers/${s.id}/scan`, { value: e.target.checked });
                          await qc.invalidateQueries({ queryKey: ['admin', 'servers'] });
                        } catch (err) {
                          setError(errText(err));
                        }
                      }}
                    />
                  </label>
                </td>
                <td>
                  <span className={`badge ${s.suspended ? 'bad' : 'ok'}`}>{s.suspended ? t('admin.servers.suspended') : t('admin.users.active')}</span>
                </td>
                <td>
                  <div className="row end">
                    <button className="small" onClick={() => setTransfer(s)}>
                      {t('admin.servers.transfer')}
                    </button>
                    <button className={`small${s.suspended ? '' : ' danger'}`} onClick={() => void toggle(s)}>
                      {s.suspended ? t('admin.servers.unsuspend') : t('admin.servers.suspend')}
                    </button>
                  </div>
                </td>
              </tr>
            ))}
            {list.length === 0 && !q.isLoading && (
              <tr>
                <td colSpan={7} className="muted">
                  {t('admin.servers.empty')}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {transfer && (
        <TransferServerDialog
          serverId={transfer.id}
          serverName={transfer.name}
          onClose={() => setTransfer(null)}
          onDone={async () => {
            setTransfer(null);
            await qc.invalidateQueries({ queryKey: ['admin', 'servers'] });
          }}
        />
      )}
    </>
  );
}
