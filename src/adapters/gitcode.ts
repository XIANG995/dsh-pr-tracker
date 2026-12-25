import { findArrayWith, parseJsonLoose } from '../core.js';
import type { Pr } from '../types.js';
import { runGitcode } from './process.js';

export async function fetchPrFiles(pr: Pr, cwd?: string): Promise<any[]> {
  const repoParts = String(pr?.repo || '').split('/');
  if (repoParts.length !== 2) return [];
  const files: any[] = [],
    seen = new Set<string>();
  for (let page = 1; page <= 20; page += 1) {
    const result = await runGitcode(['api', `repos/${repoParts[0]}/${repoParts[1]}/pulls/${pr.number}/files?per_page=100&page=${page}`], cwd);
    if (result.auth || result.status !== 0) break;
    const parsed: any = parseJsonLoose(result.stdout);
    const array: any[] = Array.isArray(parsed) ? parsed : (findArrayWith(parsed, (item: any) => ['filename', 'new_path', 'patch', 'path'].some(key => key in item)) ?? []);
    if (!Array.isArray(array) || array.length === 0) break;
    let added = 0;
    for (const item of array) {
      const key = String(item?.filename || item?.new_path || item?.path || '');
      if (key && seen.has(key)) continue;
      if (key) seen.add(key);
      files.push(item);
      added += 1;
    }
    if (added === 0 || array.length < 100) break;
  }
  return files;
}
