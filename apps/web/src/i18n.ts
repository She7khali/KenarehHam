import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import en from './locales/en.json';
import fa from './locales/fa.json';

export const LANGS = { en: { label: 'English', dir: 'ltr' }, fa: { label: 'فارسی', dir: 'rtl' } } as const;
export type Lang = keyof typeof LANGS;

const KEY = 'kn-lang';

function saved(): Lang | null {
  try {
    const v = localStorage.getItem(KEY);
    return v === 'en' || v === 'fa' ? v : null;
  } catch {
    return null;
  }
}

/** Owner decision: English unless the user explicitly chose another language. */
function detect(): Lang {
  return saved() ?? 'en';
}

export function applyLang(lang: Lang) {
  document.documentElement.lang = lang;
  document.documentElement.dir = LANGS[lang].dir;
  try {
    localStorage.setItem(KEY, lang);
  } catch {
    /* ignore */
  }
}

export async function initI18n() {
  const lng = detect();
  await i18n.use(initReactI18next).init({
    resources: { en: { translation: en }, fa: { translation: fa } },
    lng,
    fallbackLng: 'en',
    interpolation: { escapeValue: false }, // React escapes
  });
  applyLang(lng);
  i18n.on('languageChanged', (l) => applyLang((l === 'fa' ? 'fa' : 'en') as Lang));
}

export { i18n };
