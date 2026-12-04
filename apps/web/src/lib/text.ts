import type { TFunction } from 'i18next';
import { ApiError } from './api.js';

export function errorText(error: unknown, t: TFunction): string {
  if (error instanceof ApiError) {
    const key = `errors.${error.code}`;
    const translated = t(key);
    return translated === key ? error.message : translated;
  }
  return t('errors.ERROR');
}

export function localName(language: string, english: string, bangla: string | null | undefined): string {
  if (language.startsWith('bn') && bangla) return bangla;
  return english;
}
