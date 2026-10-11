import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import en from './locales/en.json';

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

/** English is part of the app; Persian is downloaded only by people who use it. */
async function ensureLang(lang: Lang) {
  if (lang === 'fa' && !i18n.hasResourceBundle('fa', 'translation')) {
    const fa = (await import('./locales/fa.json')).default;
    i18n.addResourceBundle('fa', 'translation', fa);
  }
}

/** Switch language (loading its texts first). Use this instead of i18n.changeLanguage. */
export async function setLanguage(lang: Lang) {
  await ensureLang(lang);
  await i18n.changeLanguage(lang);
}

export async function initI18n() {
  const lng = detect();
  await i18n.use(initReactI18next).init({
    resources: { en: { translation: en } },
    lng,
    fallbackLng: 'en',
    interpolation: { escapeValue: false }, // React escapes
  });
  await ensureLang(lng);
  await i18n.changeLanguage(lng);
  applyLang(lng);
  i18n.on('languageChanged', (l) => applyLang((l === 'fa' ? 'fa' : 'en') as Lang));
}

export { i18n };
