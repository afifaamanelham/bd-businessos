/** Bangladesh does not use daylight saving. UTC+6 all year. */
export const DHAKA_TIME_ZONE = 'Asia/Dhaka';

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
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) {
    throw new Error('Date must look like YYYY-MM-DD.');
  }
  const start = new Date(`${dateKey}T00:00:00+06:00`);
  const end = new Date(start.getTime() + 24 * 60 * 60 * 1000);
  return { start, end };
}
