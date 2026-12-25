/** Polling window clock rules (inclusive local minutes, overnight ranges). */
import { Time, parseTime } from '@internationalized/date';

const pollWindowTimePattern = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
export const DEFAULT_POLL_WINDOW_START = '08:00';
export const DEFAULT_POLL_WINDOW_END = '23:59';

export function isPollWindowTime(value: unknown): value is string {
  return typeof value === 'string' && pollWindowTimePattern.test(value);
}

export function normalizePollWindowTime(value: unknown, fallback: string): string {
  return isPollWindowTime(value) ? value : fallback;
}

export function isWithinPollWindow(now: Date, start: string, end: string): boolean {
  if (!isPollWindowTime(start) || !isPollWindowTime(end) || start === end) return true;
  const from = parseTime(start);
  const to = parseTime(end);
  const current = new Time(now.getHours(), now.getMinutes());
  return from.compare(to) < 0 ? current.compare(from) >= 0 && current.compare(to) <= 0 : current.compare(from) >= 0 || current.compare(to) <= 0;
}
