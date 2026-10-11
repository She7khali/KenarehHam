import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { LANGS, setLanguage, type Lang } from '../i18n';
import { applyTheme, getTheme, type Theme } from '../theme';

/** Compact language + theme switchers, used on auth pages and in the top bar. */
export function Prefs() {
  const { t, i18n } = useTranslation();
  const [theme, setTheme] = useState<Theme>(getTheme());
  const lang = (i18n.language === 'fa' ? 'fa' : 'en') as Lang;
  const other: Lang = lang === 'fa' ? 'en' : 'fa';
  return (
    <div className="row">
      <button className="small" onClick={() => void setLanguage(other)} aria-label={t('common.language')} lang={other}>
        {LANGS[other].label}
      </button>
      <button
        className="small"
        onClick={() => {
          const next: Theme = theme === 'dark' ? 'light' : 'dark';
          applyTheme(next);
          setTheme(next);
        }}
        aria-label={t('common.theme')}
      >
        {theme === 'dark' ? t('common.light') : t('common.dark')}
      </button>
    </div>
  );
}
