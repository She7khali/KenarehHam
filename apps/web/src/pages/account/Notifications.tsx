import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../../api';
import { Alert, useErrorText } from '../../components/ui';
import { useInstall } from '../../pwa/install';
import { browserPushState, disablePush, enablePush, fetchPushConfig } from '../../pwa/push';
import { chime, readSounds, ring, writeSounds, type SoundPrefs } from '../../sounds';

interface Prefs {
  dm: boolean;
  mention: boolean;
  call: boolean;
  friend: boolean;
  devices: number;
}
const KINDS = ['dm', 'mention', 'call', 'friend'] as const;

/** The "Notifications" tab of the account page: push notifications for this device, and installing the app. */
export function NotificationsTab() {
  return (
    <div className="stack">
      <SoundsCard />
      <PushCard />
      <InstallCard />
    </div>
  );
}

/** Sounds in this browser: message chime and the ring for calls (kept on this device only). */
function SoundsCard() {
  const { t } = useTranslation();
  const [p, setP] = useState<SoundPrefs>(readSounds);
  const save = (next: SoundPrefs) => {
    setP(next);
    writeSounds(next);
  };
  const tryRing = () => {
    const stop = ring();
    setTimeout(stop, 2000);
  };
  return (
    <div className="card stack">
      <h2>{t('sounds.title')}</h2>
      <p className="muted small">{t('sounds.help')}</p>
      <fieldset className="enc-choice">
        <legend>{t('sounds.messages')}</legend>
        {(['mentions', 'all', 'off'] as const).map((k) => (
          <label key={k} className="switch">
            <input type="radio" name="message-sounds" checked={p.messages === k} onChange={() => save({ ...p, messages: k })} />
            <span>{t(`sounds.messages_${k}`)}</span>
          </label>
        ))}
      </fieldset>
      <label className="switch">
        <input type="checkbox" checked={p.calls} onChange={(e) => save({ ...p, calls: e.target.checked })} />
        <span>{t('sounds.calls')}</span>
      </label>
      <div className="row">
        <button type="button" className="small" onClick={chime}>
          {t('sounds.tryMessage')}
        </button>
        <button type="button" className="small" onClick={tryRing}>
          {t('sounds.tryRing')}
        </button>
      </div>
    </div>
  );
}

function PushCard() {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const errText = useErrorText();
  const install = useInstall();
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const cfg = useQuery({ queryKey: ['push', 'config'], queryFn: fetchPushConfig, retry: false });
  const browser = useQuery({ queryKey: ['push', 'browser'], queryFn: browserPushState });
  const prefs = useQuery({ queryKey: ['push', 'prefs'], queryFn: () => api.get<Prefs>('/api/me/notifications') });
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['push'] });
  };

  const fail = (e: unknown) => {
    const code = e instanceof Error ? e.message : '';
    const known: Record<string, string> = { denied: 'notify.denied', unsupported: 'notify.unsupported', no_worker: 'notify.noWorker', server_off: 'notify.serverOff' };
    setNote({ ok: false, text: known[code] ? t(known[code]) : errText(e) });
  };
  const turnOn = useMutation({
    mutationFn: () => enablePush(i18n.language),
    onSuccess: () => {
      setNote(null);
      refresh();
    },
    onError: (e) => {
      fail(e);
      refresh();
    },
  });
  const turnOff = useMutation({ mutationFn: disablePush, onSuccess: refresh });
  const test = useMutation({
    mutationFn: () => api.post<{ sent: number }>('/api/push/test'),
    onSuccess: (r) => setNote({ ok: r.sent > 0, text: r.sent > 0 ? t('notify.testSent') : t('notify.testNone') }),
    onError: fail,
  });
  const setPref = useMutation({
    mutationFn: (patch: Partial<Prefs>) => api.put<Prefs>('/api/me/notifications', patch),
    onSuccess: (p) => qc.setQueryData(['push', 'prefs'], p),
  });

  const b = browser.data;
  const serverOff = cfg.data && !cfg.data.enabled;
  let status: string | null = null;
  if (b && !b.supported) status = install.ios && !install.installed ? t('notify.iosHint') : t('notify.unsupported');
  else if (serverOff) status = t('notify.serverOff');
  else if (b?.permission === 'denied') status = t('notify.denied');

  const subscribed = !!b?.subscribed && b.permission === 'granted';
  return (
    <div className="card stack">
      <h2>{t('notify.title')}</h2>
      <p className="muted small">{t('notify.help')}</p>
      {status && <Alert>{status}</Alert>}
      {note && <Alert kind={note.ok ? 'ok' : 'error'}>{note.text}</Alert>}
      {!status && b && (
        <div className="row">
          <span className={`badge${subscribed ? ' ok' : ''}`}>{subscribed ? t('notify.on') : t('notify.off')}</span>
          {subscribed ? (
            <>
              <button className="small" disabled={test.isPending} onClick={() => test.mutate()}>
                {t('notify.test')}
              </button>
              <button className="small" disabled={turnOff.isPending} onClick={() => turnOff.mutate()}>
                {t('notify.disable')}
              </button>
            </>
          ) : (
            <button className="primary" disabled={turnOn.isPending} onClick={() => turnOn.mutate()}>
              {t('notify.enable')}
            </button>
          )}
        </div>
      )}
      {prefs.data && (
        <fieldset className="stack" style={{ border: 0, padding: 0, margin: 0 }}>
          <legend className="muted small">{t('notify.kinds')}</legend>
          {KINDS.map((k) => (
            <label key={k} className="switch">
              <input type="checkbox" checked={prefs.data[k]} disabled={setPref.isPending} onChange={(e) => setPref.mutate({ [k]: e.target.checked })} />
              <span>{t(`notify.${k}`)}</span>
            </label>
          ))}
          <p className="muted small">{t('notify.devices', { count: prefs.data.devices })}</p>
        </fieldset>
      )}
      <p className="muted small">{t('notify.privacy')}</p>
    </div>
  );
}

function InstallCard() {
  const { t } = useTranslation();
  const install = useInstall();
  return (
    <div className="card stack">
      <h2>{t('install.title')}</h2>
      <p className="muted small">{t('install.help')}</p>
      {install.installed ? (
        <p>{t('install.installed')}</p>
      ) : install.canPrompt ? (
        <div className="row">
          <button className="primary" onClick={() => void install.install()}>
            {t('install.button')}
          </button>
        </div>
      ) : (
        <p className="small">{install.ios ? t('install.ios') : t('install.other')}</p>
      )}
    </div>
  );
}
