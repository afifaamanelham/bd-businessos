import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import bn from './locales/bn.json';
import en from './locales/en.json';

const stored = localStorage.getItem('bdbos_locale');
const initial = stored === 'en' ? 'en' : 'bn';

void i18n.use(initReactI18next).init({
  resources: { bn: { translation: bn }, en: { translation: en } },
  lng: initial,
  fallbackLng: 'bn',
  interpolation: { escapeValue: false },
});

export default i18n;
