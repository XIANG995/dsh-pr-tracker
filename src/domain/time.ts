/** Epoch / ISO timestamp normalization for pipeline records. */
import { hasValue } from './util.js';

export function normalizeTime(value: unknown): string {
  if (!hasValue(value)) return '';
  if (typeof value === 'number' && Number.isFinite(value)) {
    const date = new Date(value >= 1e12 ? value : value >= 1e9 ? value * 1000 : value);
    return Number.isNaN(date.getTime()) ? String(value) : date.toISOString();
  }
  const text = String(value).trim();
  if (/^\d{10,13}$/.test(text)) {
    const date = new Date(text.length >= 13 ? Number(text) : Number(text) * 1000);
    return Number.isNaN(date.getTime()) ? text : date.toISOString();
  }
  return text;
}
