import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../auth';
import { Alert, CopyButton } from '../../components/ui';
import { buildDiagnostics, checkDevice } from '../../diagnostics';
import { useSocket } from '../../socket';

type Check = { kind: 'microphone' | 'camera'; ok: boolean; name?: string } | null;

/** Account, Help: the diagnostics text to paste to the administrator, and a quick check of the microphone and camera. */
export function SupportTab() {
  const { t, i18n } = useTranslation();
  const { user } = useAuth();
  const { connected } = useSocket();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(true);
  const [check, setCheck] = useState<Check>(null);
  const [checking, setChecking] = useState(false);

  const collect = useCallback(async () => {
    setBusy(true);
    setText(await buildDiagnostics({ user: user ? { id: user.id, role: user.role } : null, realtimeConnected: connected, language: i18n.language }));
    setBusy(false);
  }, [user, connected, i18n.language]);

  useEffect(() => {
    void collect();
  }, [collect]);

  const run = async (kind: 'microphone' | 'camera') => {
    setChecking(true);
    setCheck(null);
    const r = await checkDevice(kind);
    setCheck(r.ok ? { kind, ok: true } : { kind, ok: false, name: r.name });
    setChecking(false);
    void collect(); // the result is now part of the recent events
  };

  const why = (name?: string, kind?: 'microphone' | 'camera') => {
    const mic = kind === 'microphone';
    if (name === 'NotAllowedError' || name === 'SecurityError') return t(mic ? 'voice.micDenied' : 'voice.cameraDenied');
    if (name === 'NotFoundError' || name === 'OverconstrainedError') return t(mic ? 'voice.micMissing' : 'voice.cameraMissing');
    if (name === 'NotReadableError') return t('voice.deviceBusy');
    return t(mic ? 'voice.micError' : 'voice.cameraError');
  };

  return (
    <div className="stack">
      <section className="card stack" aria-labelledby="support-devices">
        <h2 id="support-devices">{t('support.devices')}</h2>
        <div className="row">
          <button disabled={checking} onClick={() => void run('microphone')}>
            {t('support.checkMic')}
          </button>
          <button disabled={checking} onClick={() => void run('camera')}>
            {t('support.checkCam')}
          </button>
        </div>
        {check && <Alert kind={check.ok ? 'ok' : 'error'}>{check.ok ? t(check.kind === 'microphone' ? 'support.micOk' : 'support.camOk') : why(check.name, check.kind)}</Alert>}
      </section>

      <section className="card stack" aria-labelledby="support-diag">
        <h2 id="support-diag">{t('support.title')}</h2>
        <p className="muted">{t('support.intro')}</p>
        <div className="row">
          <CopyButton text={text} label={t('support.copy')} small={false} />
          <button disabled={busy} onClick={() => void collect()}>
            {busy ? t('support.collecting') : t('support.refresh')}
          </button>
        </div>
        <textarea className="diag" readOnly rows={16} value={text} aria-label={t('support.title')} dir="ltr" spellCheck={false} />
      </section>
    </div>
  );
}
