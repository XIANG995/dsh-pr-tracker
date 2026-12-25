import fsp from 'node:fs/promises';
import path from 'node:path';

export const sameFsPath = (left: unknown, right: unknown): boolean => {
  const a = path.resolve(String(left || '')),
    b = path.resolve(String(right || ''));
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
};
export const fsPathKey = (value: unknown): string => {
  const resolved = path.resolve(String(value || ''));
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
};
export function repoUrlMatches(origin: unknown, owner: unknown, repoName: unknown): boolean {
  if (!origin || !owner || !repoName) return false;
  const escape = (value: unknown): string => String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|[/:])${escape(owner)}/${escape(repoName)}(?:\\.git)?(?:$|[/?#])`, 'i').test(String(origin));
}
export function isPathWithin(parent: string, child: string): boolean {
  const rel = path.relative(parent, child);
  return !rel || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}
export const pathExists = async (target: string): Promise<boolean> => {
  try {
    await fsp.access(target);
    return true;
  } catch {
    return false;
  }
};
