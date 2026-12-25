/** Worktree/branch naming and worktree status filtering. */
import { str } from './util.js';

const slugPart = (value: unknown): string =>
  str(value)
    .replace(/[^A-Za-z0-9_.-]/g, '-')
    .replace(/^-+|-+$/g, '') || 'repo';
const numberPart = (value: unknown): string => str(value).replace(/[^A-Za-z0-9_.-]/g, '') || 'unknown';
export function worktreeDirName({ repoName, number, kind }: { repoName?: unknown; number?: unknown; kind?: unknown }): string {
  return `${slugPart(repoName)}-pr${numberPart(number)}-${String(kind ?? '').toLowerCase() === 'fix' ? 'fix' : 'analysis'}`;
}
export function fixBranchName({ repoName, number }: { repoName?: unknown; number?: unknown }): string {
  return `pr-fix-${slugPart(repoName)}-${numberPart(number)}`;
}
const IGNORED_WORKTREE_SEGMENTS = new Set(['node_modules', 'dist', '.vite', 'coverage', '.turbo', '.next', '.cache']);
const isIgnoredWorktreePath = (value: unknown): boolean => {
  const text = str(value).replace(/\\/g, '/').replace(/^"|"$/g, '').trim();
  return !text || text.split('/').some(segment => IGNORED_WORKTREE_SEGMENTS.has(segment.toLowerCase()));
};
export function filterWorktreeStatus(statusText: unknown): string[] {
  const kept: string[] = [];
  for (const line of String(statusText ?? '').split(/\r?\n/)) {
    if (!line.trim()) continue;
    const body = line.slice(3).trim().replace(/^"|"$/g, ''),
      paths = body.includes(' -> ') ? body.split(' -> ') : [body];
    if (!paths.every(isIgnoredWorktreePath)) kept.push(line);
  }
  return kept;
}
