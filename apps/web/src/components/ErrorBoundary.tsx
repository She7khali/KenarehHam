import { Component, useState, type ErrorInfo, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { buildDiagnostics, reportProblem } from '../diagnostics';

const shortId = () => Array.from(crypto.getRandomValues(new Uint8Array(4)), (b) => b.toString(16).padStart(2, '0')).join('');

/** Shown instead of a blank page when a screen crashes. Works without any provider (it may be a provider that crashed). */
function CrashScreen({ reference }: { reference: string }) {
  const { t, i18n } = useTranslation();
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    const text = `${t('crash.reference')}: ${reference}\n\n${await buildDiagnostics({ language: i18n.language })}`;
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
    } catch {
      window.prompt(t('crash.copy'), text);
    }
  };
  return (
    <main className="crash" role="alert">
      <h1>{t('crash.title')}</h1>
      <p>{t('crash.text')}</p>
      <p className="muted">
        {t('crash.reference')}: <code>{reference}</code>
      </p>
      <div className="row">
        <button className="primary" onClick={() => location.reload()}>
          {t('crash.reload')}
        </button>
        <button onClick={() => void copy()}>{copied ? t('common.copied') : t('crash.copy')}</button>
      </div>
    </main>
  );
}

export class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null; reference: string }> {
  state = { error: null as Error | null, reference: '' };

  static getDerivedStateFromError(error: Error) {
    return { error, reference: shortId() };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    // the reference is written into the server's client log, so the administrator can search for it
    void reportProblem('render', error, 'react', { ref: this.state.reference, component: (info.componentStack ?? '').trim().split('\n').slice(0, 3).join(' < ').slice(0, 150) });
  }

  render() {
    return this.state.error ? <CrashScreen reference={this.state.reference} /> : this.props.children;
  }
}
