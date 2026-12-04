/** Bangladesh does not use daylight saving. UTC+6 all year. */
export const DHAKA_TIME_ZONE = 'Asia/Dhaka';

/** A date string that is not a real calendar day. The API answers 400. */
export class InvalidDateKeyError extends Error {
  constructor() {
    super('Use a real date like 2026-12-04.');
    this.name = 'InvalidDateKeyError';
  }
}

/** True only for a real YYYY-MM-DD day, including leap days. */
export function isRealDateKey(dateKey: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateKey);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1) return false;
  const utc = new Date(Date.UTC(year, month - 1, day));
  return utc.getUTCFullYear() === year && utc.getUTCMonth() === month - 1 && utc.getUTCDate() === day;
}

export interface DhakaParts {
  year: number;
  /** YYYY-MM-DD in Dhaka. */
  dateKey: string;
}

/**
 * Calendar parts for a moment, as people in Bangladesh would read the date.
 * `en-CA` formats as YYYY-MM-DD, which is easy to compare.
 */
export function dhakaParts(date: Date): DhakaParts {
  if (Number.isNaN(date.getTime())) throw new InvalidDateKeyError();
  const dateKey = new Intl.DateTimeFormat('en-CA', {
    timeZone: DHAKA_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
  return { year: Number(dateKey.slice(0, 4)), dateKey };
}

export function formatInvoiceNumber(year: number, sequence: number): string {
  return `INV-${year}-${String(sequence).padStart(6, '0')}`;
}

/** Midnight-to-midnight in Dhaka for a `YYYY-MM-DD` date key. */
export function dhakaDayRange(dateKey: string): { start: Date; end: Date } {
  if (!isRealDateKey(dateKey)) throw new InvalidDateKeyError();
  const start = new Date(`${dateKey}T00:00:00+06:00`);
  if (Number.isNaN(start.getTime())) throw new InvalidDateKeyError();
  const end = new Date(start.getTime() + 24 * 60 * 60 * 1000);
  return { start, end };
}
