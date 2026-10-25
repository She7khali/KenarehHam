import { useEffect, useMemo, useReducer, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { fingerprint, generateRecoveryKey, safetyNumber, type Backup } from '@kenareham/shared/src/e2ee';
import { type Dm, type Msg } from '../api';
import { Alert, CopyButton, Modal, TextField, fmtDate, useErrorText } from '../components/ui';
import { useSocket } from '../socket';
import { E2eeError, type ConversationCrypto } from './conversation';
import { useE2ee } from './E2eeProvider';
import { readSeen, writeSeen } from './keystore';

const MIN_PASSPHRASE = 12;

// ---------------------------------------------------------------------------
// choosing the secret that locks the key backup
// ---------------------------------------------------------------------------

interface Secret {
  kind: Backup['kind'];
  secret: string;
  ready: boolean;
}

/** A generated recovery key (recommended) or the person's own long passphrase. */
function SecretPicker({ onChange }: { onChange: (s: Secret) => void }) {
  const { t } = useTranslation();
  const [kind, setKind] = useState<Backup['kind']>('recovery-key');
  const recoveryKey = useMemo(() => generateRecoveryKey(), []);
  const [saved, setSaved] = useState(false);
  const [pass, setPass] = useState('');
  const [again, setAgain] = useState('');
  const passError = pass && pass.length < MIN_PASSPHRASE ? t('e2ee.passTooShort', { n: MIN_PASSPHRASE }) : again && again !== pass ? t('e2ee.passMismatch') : undefined;

  useEffect(() => {
    if (kind === 'recovery-key') onChange({ kind, secret: recoveryKey, ready: saved });
    else onChange({ kind, secret: pass, ready: pass.length >= MIN_PASSPHRASE && pass === again });
  }, [kind, saved, pass, again, recoveryKey]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="stack">
      <fieldset className="enc-choice">
        <legend>{t('e2ee.lockWith')}</legend>
        <label className="switch">
          <input type="radio" name="e2ee-kind" checked={kind === 'recovery-key'} onChange={() => setKind('recovery-key')} />
          <span>{t('e2ee.kindRecovery')}</span>
        </label>
        <label className="switch">
          <input type="radio" name="e2ee-kind" checked={kind === 'passphrase'} onChange={() => setKind('passphrase')} />
          <span>{t('e2ee.kindPassphrase')}</span>
        </label>
      </fieldset>
      {kind === 'recovery-key' ? (
        <>
          <p className="muted small" style={{ margin: 0 }}>
            {t('e2ee.recoveryExplain')}
          </p>
          <code className="codebox ltr recovery-key" data-testid="recovery-key">
            {recoveryKey}
          </code>
          <div className="row">
            <CopyButton text={recoveryKey} small={false} />
          </div>
          <label className="switch">
            <input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} />
            <span>{t('e2ee.savedIt')}</span>
          </label>
        </>
      ) : (
        <>
          <p className="muted small" style={{ margin: 0 }}>
            {t('e2ee.passExplain', { n: MIN_PASSPHRASE })}
          </p>
          <TextField label={t('e2ee.passphrase')} type="password" value={pass} onChange={setPass} autoComplete="new-password" maxLength={200} />
          <TextField label={t('e2ee.passphraseAgain')} type="password" value={again} onChange={setAgain} autoComplete="new-password" maxLength={200} error={passError} />
        </>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// unlocking on this device
// ---------------------------------------------------------------------------

export function UnlockForm({ onDone }: { onDone?: () => void }) {
  const { t } = useTranslation();
  const e2ee = useE2ee();
  const [secret, setSecret] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const isPass = e2ee.identity?.backup.kind === 'passphrase';

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await e2ee.unlock(secret);
      setSecret('');
      onDone?.();
    } catch {
      setError(isPass ? t('e2ee.wrongPassphrase') : t('e2ee.wrongRecoveryKey'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} className="stack">
      {error && <Alert>{error}</Alert>}
      <TextField
        label={isPass ? t('e2ee.passphrase') : t('e2ee.recoveryKey')}
        type={isPass ? 'password' : 'text'}
        value={secret}
        onChange={setSecret}
        autoComplete="off"
        ltr={!isPass}
        maxLength={200}
        required
        autoFocus
      />
      <div className="row">
        <button className="primary" disabled={busy || !secret.trim()}>
          {busy ? t('e2ee.working') : t('e2ee.unlock')}
        </button>
      </div>
    </form>
  );
}

export function UnlockModal({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  return (
    <Modal title={t('e2ee.unlockTitle')} onClose={onClose}>
      <p className="muted">{t('e2ee.lockedHere')}</p>
      <UnlockForm onDone={onClose} />
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Account > Security
// ---------------------------------------------------------------------------

export function E2eeCard() {
  const { t, i18n } = useTranslation();
  const e2ee = useE2ee();
  const errText = useErrorText();
  const [step, setStep] = useState<'idle' | 'setup' | 'reset'>('idle');
  const [secret, setSecret] = useState<Secret>({ kind: 'recovery-key', secret: '', ready: false });
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [fp, setFp] = useState('');
  useEffect(() => {
    if (e2ee.identity) void fingerprint(e2ee.identity.publicKey).then(setFp);
  }, [e2ee.identity?.publicKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const run = (fn: () => Promise<void>, ok: string) => async (e: FormEvent) => {
    e.preventDefault();
    if (!secret.ready) return;
    setBusy(true);
    setError(null);
    try {
      await fn();
      setStep('idle');
      setPassword('');
      setDone(ok);
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(false);
    }
  };

  const badge = e2ee.status === 'ready' ? ['ok', t('e2ee.statusReady')] : e2ee.status === 'locked' ? ['warn', t('e2ee.statusLocked')] : ['', t('e2ee.statusOff')];

  return (
    <div className="card" data-testid="e2ee-card">
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <h2>{t('e2ee.title')}</h2>
        {e2ee.status !== 'loading' && <span className={`badge ${badge[0]}`}>{badge[1]}</span>}
      </div>
      {error && <Alert>{error}</Alert>}
      {done && step === 'idle' && <Alert kind="ok">{done}</Alert>}

      {step === 'idle' && e2ee.status === 'off' && (
        <>
          <p className="muted">{t('e2ee.intro')}</p>
          <ul className="muted small">
            <li>{t('e2ee.introWhat')}</li>
            <li>{t('e2ee.introLimits')}</li>
          </ul>
          <div className="row">
            <button className="primary" onClick={() => setStep('setup')}>
              {t('e2ee.turnOn')}
            </button>
          </div>
        </>
      )}

      {step === 'setup' && (
        <form onSubmit={run(() => e2ee.setup(secret.kind, secret.secret), t('e2ee.setupDone'))} className="stack">
          <SecretPicker onChange={setSecret} />
          <div className="row">
            <button className="primary" disabled={busy || !secret.ready}>
              {busy ? t('e2ee.working') : t('e2ee.turnOn')}
            </button>
            <button type="button" onClick={() => setStep('idle')}>
              {t('common.cancel')}
            </button>
          </div>
        </form>
      )}

      {step === 'idle' && e2ee.status === 'locked' && (
        <>
          <p className="muted">{t('e2ee.lockedHere')}</p>
          <UnlockForm onDone={() => setDone(t('e2ee.unlocked'))} />
          <p className="small">
            <button className="link" onClick={() => setStep('reset')}>
              {t('e2ee.lost')}
            </button>
          </p>
        </>
      )}

      {step === 'idle' && e2ee.status === 'ready' && e2ee.identity && (
        <>
          <p className="muted">{t('e2ee.readyBody')}</p>
          <p className="small">
            {t('e2ee.yourKey')}: <code className="ltr">{fp.match(/.{4}/g)?.join(' ')}</code> · {t('e2ee.since', { date: fmtDate(e2ee.identity.createdAt, i18n.language, false) })}
          </p>
          {!e2ee.remembered && <Alert>{t('e2ee.notRemembered')}</Alert>}
          <div className="row">
            <button onClick={() => void e2ee.lock().then(() => setDone(t('e2ee.lockDone')))}>{t('e2ee.lock')}</button>
            <button className="danger-text ghost" onClick={() => setStep('reset')}>
              {t('e2ee.reset')}
            </button>
          </div>
        </>
      )}

      {step === 'reset' && (
        <form onSubmit={run(() => e2ee.reset(password, secret.kind, secret.secret), t('e2ee.resetDone'))} className="stack">
          <Alert>{t('e2ee.resetWarn')}</Alert>
          <TextField label={t('login.password')} type="password" value={password} onChange={setPassword} autoComplete="current-password" required />
          <SecretPicker onChange={setSecret} />
          <div className="row">
            <button className="danger" disabled={busy || !secret.ready || !password}>
              {busy ? t('e2ee.working') : t('e2ee.resetConfirm')}
            </button>
            <button type="button" onClick={() => setStep('idle')}>
              {t('common.cancel')}
            </button>
          </div>
        </form>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// one conversation
// ---------------------------------------------------------------------------

/** Explain an encryption failure in words. */
export function useE2eeErrorText() {
  const { t } = useTranslation();
  const errText = useErrorText();
  return (e: unknown, names?: (ids: string[]) => string) =>
    e instanceof E2eeError ? t(`e2ee.err.${e.code}`, { names: names?.(e.userIds) ?? '' }) : errText(e);
}

/**
 * The crypto of an open encrypted conversation: loads it, makes a new key when the people or keys changed, follows
 * changes from the server, and lists people whose key changed since this browser last saw it.
 */
export function useConversationCrypto(dm: Dm | undefined, meId: string | undefined) {
  const e2ee = useE2ee();
  const { socket } = useSocket();
  const encrypted = dm?.encryptionMode === 'e2ee';
  const crypto = encrypted && dm ? e2ee.conversation(dm.id) : null;
  const [, bump] = useReducer((x: number) => x + 1, 0);
  const [problem, setProblem] = useState<unknown>(null);
  const memberKey = dm?.participants.map((p) => p.id).join(',') ?? '';

  useEffect(() => crypto?.subscribe(bump), [crypto]);

  // ready to send: load, and make the first / a new key when needed (another browser may win: that is fine)
  useEffect(() => {
    if (!crypto) return;
    let cancelled = false;
    setProblem(null);
    const prepare = () =>
      crypto
        .load()
        .then((info) => (info.rotationNeeded || info.epoch === 0 ? crypto.current() : null))
        .then(() => !cancelled && setProblem(null))
        .catch((e) => !cancelled && setProblem(e));
    void prepare();
    const onChanged = (p: { channelId: string }) => {
      if (p.channelId !== crypto.channelId) return;
      crypto.invalidate();
      void prepare();
    };
    socket?.on('e2ee.changed', onChanged);
    socket?.on('dm.changed', onChanged);
    return () => {
      cancelled = true;
      socket?.off('e2ee.changed', onChanged);
      socket?.off('dm.changed', onChanged);
    };
  }, [crypto, socket, memberKey]);

  // key-change warnings: compare with what this browser saw before (the first sighting is simply remembered)
  const members = crypto?.members() ?? [];
  const changed: string[] = [];
  if (meId && members.length) {
    const s = readSeen(meId);
    let wrote = false;
    for (const m of members) {
      if (m.userId === meId || !m.publicKey) continue;
      if (!s.seen[m.userId]) {
        s.seen[m.userId] = m.publicKey;
        wrote = true;
      } else if (s.seen[m.userId] !== m.publicKey) changed.push(m.userId);
    }
    if (wrote) writeSeen(meId, s);
  }
  const accept = (userId: string) => {
    if (!meId) return;
    const s = readSeen(meId);
    const m = members.find((x) => x.userId === userId);
    if (m?.publicKey) s.seen[userId] = m.publicKey;
    writeSeen(meId, s);
    bump();
  };

  return { encrypted, crypto, status: e2ee.status, problem, changed, accept };
}

/** Messages with their text opened (or marked as not openable here); reply quotes filled in from the opened ones. */
export function useDecrypted(items: Msg[], crypto: ConversationCrypto | null, encrypted: boolean): Msg[] {
  const [, bump] = useReducer((x: number) => x + 1, 0);
  useEffect(() => crypto?.subscribe(bump), [crypto]);
  useEffect(() => {
    if (!crypto) return;
    for (const m of items) if (m.e2ee && crypto.peek(m.e2ee.ciphertext) === undefined) void crypto.decrypt(m.e2ee, m.author.id);
  });
  if (!encrypted) return items;
  const texts = new Map<string, string>();
  const out = items.map((m): Msg => {
    if (!m.e2ee) return m;
    const text = crypto?.peek(m.e2ee.ciphertext);
    if (typeof text === 'string') {
      texts.set(m.id, text);
      return { ...m, content: text };
    }
    return { ...m, content: '', sealed: !crypto ? 'locked' : text === null ? 'failed' : 'pending' };
  });
  return out.map((m) => (m.replyTo?.e2ee && !m.replyTo.snippet && texts.has(m.replyTo.id) ? { ...m, replyTo: { ...m.replyTo, snippet: texts.get(m.replyTo.id)!.slice(0, 140) } } : m));
}

// ---------------------------------------------------------------------------
// safety numbers (details panel)
// ---------------------------------------------------------------------------

function SafetyRow({ me, other, name }: { me: { id: string; publicKey: string }; other: { id: string; publicKey: string }; name: string }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [num, setNum] = useState('');
  const [, bump] = useReducer((x: number) => x + 1, 0);
  useEffect(() => {
    if (open) void safetyNumber(me, other).then(setNum);
  }, [open, me.publicKey, other.publicKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const s = readSeen(me.id);
  const verifiedKey = s.verified[other.id];
  const state = !verifiedKey ? 'unverified' : verifiedKey === other.publicKey ? 'verified' : 'changed';
  const setVerified = (yes: boolean) => {
    const cur = readSeen(me.id);
    if (yes) cur.verified[other.id] = other.publicKey;
    else delete cur.verified[other.id];
    writeSeen(me.id, cur);
    bump();
  };
  return (
    <div className="safety">
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <span>
          {name}{' '}
          <span className={`badge ${state === 'verified' ? 'ok' : state === 'changed' ? 'warn' : ''}`}>{t(`e2ee.safety.${state}`)}</span>
        </span>
        <button className="small ghost" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          {open ? t('e2ee.safety.hide') : t('e2ee.safety.show')}
        </button>
      </div>
      {open && (
        <div className="stack">
          <p className="muted small" style={{ margin: 0 }}>
            {t('e2ee.safety.explain', { name })}
          </p>
          <div className="safety-number ltr" data-testid="safety-number" aria-label={t('e2ee.safety.label', { name })}>
            {num.split(' ').map((g, i) => (
              <span key={i}>{g}</span>
            ))}
          </div>
          {state === 'verified' ? (
            <button className="small" onClick={() => setVerified(false)}>
              {t('e2ee.safety.unmark')}
            </button>
          ) : (
            <button className="small primary" onClick={() => setVerified(true)}>
              {t('e2ee.safety.mark')}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

export function SafetyNumbers({ dm, meId, crypto }: { dm: Dm; meId: string; crypto: ConversationCrypto | null }) {
  const { t } = useTranslation();
  const [, bump] = useReducer((x: number) => x + 1, 0);
  useEffect(() => crypto?.subscribe(bump), [crypto]);
  const members = crypto?.members() ?? [];
  const mine = members.find((m) => m.userId === meId)?.publicKey;
  return (
    <section className="stack" aria-label={t('e2ee.safety.title')} style={{ marginBlockStart: '1rem' }}>
      <h2>🔒 {t('e2ee.safety.title')}</h2>
      <p className="muted small" style={{ margin: 0 }}>
        {t('e2ee.conversationNote')}
      </p>
      {!crypto && (
        <p className="small">
          <Link to="/account?tab=security" className="link">
            {t('e2ee.unlockToSee')}
          </Link>
        </p>
      )}
      {mine &&
        dm.participants
          .filter((p) => p.id !== meId)
          .map((p) => {
            const key = members.find((m) => m.userId === p.id)?.publicKey;
            return key ? <SafetyRow key={p.id} me={{ id: meId, publicKey: mine }} other={{ id: p.id, publicKey: key }} name={p.displayName} /> : null;
          })}
    </section>
  );
}
