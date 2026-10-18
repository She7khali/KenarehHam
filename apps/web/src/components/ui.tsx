import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { useDialog } from './useDialog';
import { useTranslation } from 'react-i18next';
import { ApiError } from '../api';
import { useAuth } from '../auth';

/** Translate an API error to the current language, falling back to the server message. */
export function useErrorText() {
  const { t } = useTranslation();
  return (e: unknown): string => {
    if (e instanceof ApiError) {
      const text = t(`errors.${e.code}`, { defaultValue: e.message || t('errors.generic') });
      // an unexpected failure: the reference lets the administrator find the exact entry in the server's error log
      return e.status >= 500 && e.requestId ? `${text} (${t('errors.reference')}: ${e.requestId})` : text;
    }
    if (e instanceof TypeError) return t('errors.network');
    return t('errors.generic');
  };
}

export function fieldIssues(e: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (e instanceof ApiError) for (const i of e.issues) out[i.path] = i.message;
  return out;
}

export function Alert({ kind = 'error', children }: { kind?: 'error' | 'ok'; children: ReactNode }) {
  return (
    <div className={`alert ${kind}`} role={kind === 'error' ? 'alert' : 'status'}>
      {children}
    </div>
  );
}

export function Field({
  label,
  hint,
  error,
  children,
}: {
  label: string;
  hint?: string;
  error?: string;
  children: (id: string) => ReactNode;
}) {
  const id = useId();
  return (
    <div className={`field${error ? ' invalid' : ''}`}>
      <label htmlFor={id}>{label}</label>
      {children(id)}
      {error ? <span className="err">{error}</span> : hint ? <span className="hint">{hint}</span> : null}
    </div>
  );
}

export function TextField(props: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  type?: string;
  hint?: string;
  error?: string;
  autoComplete?: string;
  required?: boolean;
  ltr?: boolean;
  inputMode?: 'numeric' | 'text';
  autoFocus?: boolean;
  maxLength?: number;
}) {
  return (
    <Field label={props.label} hint={props.hint} error={props.error}>
      {(id) => (
        <input
          id={id}
          type={props.type ?? 'text'}
          value={props.value}
          onChange={(e) => props.onChange(e.target.value)}
          autoComplete={props.autoComplete}
          required={props.required}
          inputMode={props.inputMode}
          autoFocus={props.autoFocus}
          maxLength={props.maxLength}
          className={props.ltr ? 'ltr' : undefined}
          aria-invalid={props.error ? true : undefined}
          spellCheck={false}
        />
      )}
    </Field>
  );
}

export function CopyButton({ text, label, small = true }: { text: string; label?: string; small?: boolean }) {
  const { t } = useTranslation();
  const [done, setDone] = useState(false);
  useEffect(() => {
    if (!done) return;
    const id = setTimeout(() => setDone(false), 1500);
    return () => clearTimeout(id);
  }, [done]);
  return (
    <button
      type="button"
      className={small ? 'small' : undefined}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setDone(true);
        } catch {
          window.prompt(label ?? t('common.copy'), text);
        }
      }}
    >
      {done ? t('common.copied') : (label ?? t('common.copy'))}
    </button>
  );
}

export function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const { t } = useTranslation();
  const box = useRef<HTMLDivElement>(null);
  useDialog(box, onClose);
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={box} className="card modal" role="dialog" aria-modal="true" aria-label={title} tabIndex={-1}>
        <h2>{title}</h2>
        {children}
        <div className="row end" style={{ marginBlockStart: '1rem' }}>
          <button onClick={onClose}>{t('common.close')}</button>
        </div>
      </div>
    </div>
  );
}

export function Brand() {
  const { t } = useTranslation();
  const { config } = useAuth();
  const brand = config?.brand;
  return (
    <div className="brand">
      {brand?.logoVersion ? (
        <img className="logo-img" src={`/api/brand/logo?v=${brand.logoVersion}`} alt="" width={44} height={44} />
      ) : (
        <span className="logo" aria-hidden>
          K
        </span>
      )}
      <span className="name">{brand?.name || t('common.appName')}</span>
    </div>
  );
}

export function fmtDate(iso: string | number | null | undefined, lang: string, withTime = true): string {
  if (iso === null || iso === undefined) return '—';
  const d = new Date(iso);
  return new Intl.DateTimeFormat(lang === 'fa' ? 'fa-IR' : 'en-GB', {
    dateStyle: 'medium',
    ...(withTime ? { timeStyle: 'short' } : {}),
  }).format(d);
}
