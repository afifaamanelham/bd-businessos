import { formatNumber, formatPoisha } from '@bd/shared';

export function money(poisha: number, language: string): string {
  return formatPoisha(poisha, language.startsWith('en') ? 'en' : 'bn');
}

export function num(value: number, language: string): string {
  return formatNumber(value, language.startsWith('en') ? 'en' : 'bn');
}

export function when(value: string | Date, language: string): string {
  const date = typeof value === 'string' ? new Date(value) : value;
  return new Intl.DateTimeFormat(language.startsWith('en') ? 'en-GB' : 'bn-BD', {
    timeZone: 'Asia/Dhaka',
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(date);
}
