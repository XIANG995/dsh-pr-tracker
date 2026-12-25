/** Tolerant JSON parsing and locating PR-shaped payloads inside CLI output. */
import { isObject, type Obj } from './util.js';

export function findPrNumberInJson(text: unknown): number {
  const visit = (value: unknown, depth = 0): number => {
    if (!isObject(value) || depth > 6) return 0;
    if (Array.isArray(value)) {
      for (const item of value) {
        const found = visit(item, depth + 1);
        if (found) return found;
      }
      return 0;
    }
    for (const key of ['number', 'iid', 'prNumber', 'pr_number', 'pull_number', 'pullNumber']) {
      const number = Number(value[key]);
      if (Number.isSafeInteger(number) && number > 0) return number;
    }
    for (const key of ['data', 'pr', 'pullRequest', 'pull_request', 'result']) {
      const found = visit(value[key], depth + 1);
      if (found) return found;
    }
    return 0;
  };
  return visit(parseJsonLoose(text));
}
export function parseJsonLoose(text: unknown): unknown {
  const raw = String(text ?? '').trim();
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    // GitCode CLI sometimes prints a human line before the JSON payload.
    const starts = [raw.indexOf('{'), raw.indexOf('[')].filter(n => n >= 0);
    if (starts.length === 0) return null;
    const start = Math.min(...starts),
      end = raw.lastIndexOf(raw[start] === '{' ? '}' : ']');
    if (end <= start) return null;
    try {
      return JSON.parse(raw.slice(start, end + 1));
    } catch {
      return null;
    }
  }
}
export function findArrayWith<T = Obj>(value: unknown, predicate: (item: T) => boolean): T[] | null {
  if (Array.isArray(value)) {
    if (value.length === 0 || value.some(item => isObject(item) && predicate(item as T))) return value as T[];
    for (const item of value) {
      const nested = findArrayWith(item, predicate);
      if (nested) return nested;
    }
    return null;
  }
  if (!isObject(value)) return null;
  for (const key of ['data', 'items', 'list', 'runs', 'comments', 'records', 'result', 'value', 'content'])
    if (key in value) {
      const found = findArrayWith(value[key], predicate);
      if (found) return found;
    }
  for (const nested of Object.values(value)) {
    const found = findArrayWith(nested, predicate);
    if (found) return found;
  }
  return null;
}
const looksLikePr = (value: Obj): boolean => ['title', 'state', 'headRefName', 'head_ref', 'sourceBranch', 'source_branch', 'number', 'iid', 'prNumber', 'pr_number'].some(key => key in value);
export function extractPrObject(value: unknown): Obj {
  if (!isObject(value)) return {};
  if (Array.isArray(value)) return (value.find(item => isObject(item) && looksLikePr(item)) ?? value[0] ?? {}) as Obj;
  if (looksLikePr(value)) return value;
  for (const key of ['pr', 'pullRequest', 'pull_request', 'mergeRequest', 'merge_request', 'data', 'result', 'value'])
    if (key in value) {
      const found = extractPrObject(value[key]);
      if (found && Object.keys(found).length > 0) return found;
    }
  return value;
}
