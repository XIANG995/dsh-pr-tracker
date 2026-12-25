/** PR references, discovery, path templates, PR-create command extraction and ownership filters. */
import { extractPrObject, findPrNumberInJson, parseJsonLoose } from './json.js';
import { normalizePr } from './pr-normalize.js';
import { arrOf, field, isObject, prop, rec, str } from './util.js';

export interface PrRef {
  key: string;
  repo: string;
  owner: string;
  repoName: string;
  number: number;
  url: string;
}
export interface PrCreate extends PrRef {
  title: string;
  branch: string;
  base: string;
}
export interface OwnedOpenPr extends PrRef {
  title: string;
  state: string;
  author: string;
  branch: string;
  base: string;
  headSha: string;
  createdAt: string;
}

const PR_URL_RE = /https?:\/\/gitcode\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/(?:pull|merge_requests)\/(\d+)/gi;
const PR_CREATE_SEGMENT_RE = /^(?:&\s*)?(?:[A-Za-z_$][\w$]*\s*=\s*)?["']?(?:gitcode|gc)(?:\.exe)?["']?\s+pr\s+create\b/i;
const GITCODE_REMOTE_RE = /^(?:https?:\/\/gitcode\.com\/|git@gitcode\.com:)([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/i;
const PATH_TEMPLATE_PLACEHOLDER_RE = /\{(baseDir|owner|repoName|repo)\}/g;

export function mergeDiscoveryRepos(knownRepos: unknown, remoteSets: unknown): string[] {
  const repos = new Map<string, string>();
  for (const repo of arrOf(knownRepos)) {
    const value = str(repo).trim();
    if (/^[^/\s]+\/[^/\s]+$/.test(value)) repos.set(value.toLowerCase(), value);
  }
  for (const remoteSet of arrOf(remoteSets)) {
    const candidates = arrOf(remoteSet).flatMap(remote => {
      const match = str(prop(remote, 'url')).trim().match(GITCODE_REMOTE_RE);
      return match ? [{ name: str(prop(remote, 'name')).toLowerCase(), repo: `${match[1]}/${match[2]}` }] : [];
    });
    // PRs from the fork workflow target upstream, not the fork in origin.
    const chosen = candidates.find(item => item.name === 'upstream') || candidates[0];
    if (chosen) repos.set(chosen.repo.toLowerCase(), chosen.repo);
  }
  return [...repos.values()];
}

export function parsePrRef(input: unknown): PrRef | null {
  const text = str(input).trim();
  if (!text) return null;
  const match =
    text.match(/(?:https?:\/\/)?(?:www\.)?gitcode\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/(?:pull|merge_requests)\/(\d+)/i) || text.match(/^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\s*[#!]?\s*(\d+)$/);
  if (!match) return null;
  const [, owner, repoName, num] = match;
  const number = Number(num);
  if (!Number.isSafeInteger(number) || number <= 0) return null;
  const repo = `${owner}/${repoName}`;
  return { key: `${repo}#${number}`, repo, owner, repoName, number, url: `https://gitcode.com/${repo}/pull/${number}` };
}

export function normalizePathTemplates(raw: unknown): string[] {
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(/\r?\n/) : [];
  const cleaned = list.map(item => str(item).trim()).filter(Boolean);
  return cleaned.length > 0 ? cleaned : ['{baseDir}/{repoName}'];
}
export function expandPathTemplate(template: unknown, vars: unknown = {}): string {
  const source = rec(vars),
    owner = str(source.owner),
    repoName = str(source.repoName);
  return str(template).replace(PATH_TEMPLATE_PLACEHOLDER_RE, (match, key: string) => {
    if (key === 'baseDir') return str(source.baseDir);
    if (key === 'owner') return owner;
    if (key === 'repoName') return repoName;
    if (key === 'repo') return owner ? `${owner}/${repoName}` : repoName;
    return match;
  });
}
export function validatePathTemplate(template: unknown): { valid: boolean; error: string } {
  const text = str(template).trim();
  const checks: [boolean, string][] = [
    [!text, '目录模板不能为空'],
    [text.includes('..'), '目录模板不能包含 ..'],
    [/[A-Za-z]:/.test(text), '目录模板不能包含盘符'],
    [!text.includes('{baseDir}'), '目录模板必须包含 {baseDir}'],
    [!/\{(?:repoName|repo)\}/.test(text), '目录模板必须包含 {repoName} 或 {repo}'],
    [/[{}]/.test(text.replace(PATH_TEMPLATE_PLACEHOLDER_RE, 'x')), '目录模板包含不支持的占位符']
  ];
  const error = checks.find(([invalid]) => invalid)?.[1] ?? '';
  return error ? { valid: false, error } : { valid: true, error: '' };
}

// Only a shell segment that starts with `gitcode pr create` (or `gc pr create`) counts.
const hasPrCreateCommand = (command: unknown): boolean =>
  String(command ?? '')
    .split(/(?:\r?\n|;|&&|\|\|)/)
    .some(segment => PR_CREATE_SEGMENT_RE.test(segment.trim()));
function readFlag(command: string, flag: string): string | undefined {
  const escaped = flag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = command.match(new RegExp(`${escaped}(?:=|\\s+)(?:"([^"]*)"|'([^']*)'|([^\\s]+))`, 'i'));
  return match ? (match[1] ?? match[2] ?? match[3] ?? '') : undefined;
}
const stripHeadOwner = (head: string): string => (head.includes(':') ? head.slice(head.indexOf(':') + 1) : head);
function outputTitle(output: string): string {
  const payload = parseJsonLoose(output);
  return isObject(payload) ? str(field(extractPrObject(payload), ['title'])) : '';
}
function prCreate(command: string, owner: string, repoName: string, number: number, authoritativeTitle = ''): PrCreate {
  const title = readFlag(command, '--title') ?? '';
  return {
    key: `${owner}/${repoName}#${number}`,
    repo: `${owner}/${repoName}`,
    owner,
    repoName,
    number,
    url: `https://gitcode.com/${owner}/${repoName}/pull/${number}`,
    title: authoritativeTitle || (/^\$[A-Za-z_]\w*$/.test(title) ? '' : title),
    branch: stripHeadOwner(readFlag(command, '--head') ?? ''),
    base: readFlag(command, '--base') ?? ''
  };
}

export function extractPrCreates(commandText: unknown, outputText: unknown): PrCreate[] {
  const command = String(commandText ?? '');
  if (!hasPrCreateCommand(command)) return [];
  const out = String(outputText ?? ''),
    found = new Map<string, PrCreate>(),
    prTitle = outputTitle(out);
  for (const match of out.matchAll(PR_URL_RE)) {
    const [, owner, repoName, num] = match,
      number = Number(num);
    if (!Number.isSafeInteger(number) || number <= 0) continue;
    const item = prCreate(command, owner, repoName, number, prTitle);
    if (!found.has(item.key)) found.set(item.key, item);
  }
  if (found.size === 0) {
    // CLI output may omit the URL; fall back to -R plus a PR number in the output.
    const repoMatch = command.match(/(?:^|\s)(?:-R|--repo)(?:=|\s+)(?:"([^"]+)"|'([^']+)'|([^\s]+))/i);
    const repo = (repoMatch?.[1] ?? repoMatch?.[2] ?? repoMatch?.[3] ?? '').replace(/^https?:\/\/gitcode\.com\//i, '').replace(/\/+$/, '');
    const numberMatch = out.match(/(?:pull|merge_requests)\/(\d+)|\b(?:PR|MR)\s*#?(\d+)\b|pull\s+request\s*#?(\d+)/i);
    const number = findPrNumberInJson(out) || Number(numberMatch?.[1] ?? numberMatch?.[2] ?? numberMatch?.[3] ?? 0);
    if (/^[^/\s]+\/[^/\s]+$/.test(repo) && Number.isSafeInteger(number) && number > 0) {
      const [owner, repoName] = repo.split('/');
      found.set(`${repo}#${number}`, prCreate(command, owner, repoName, number, prTitle));
    }
  }
  return [...found.values()];
}

export function parseGitCodeLogin(statusText: unknown): string {
  return String(statusText ?? '').match(/\bLogged\s+in\s+as\s+([A-Za-z0-9_.-]+)\b/i)?.[1] || '';
}

export function extractOwnedOpenPrs(outputText: unknown, repo: unknown, login: unknown, knownKeys: Iterable<string> = []): OwnedOpenPr[] {
  const expectedLogin = str(login).trim().toLowerCase(),
    [owner = '', repoName = ''] = str(repo).split('/');
  if (!expectedLogin || !owner || !repoName) return [];
  const parsed = parseJsonLoose(outputText),
    items = Array.isArray(parsed) ? parsed : arrOf(prop(parsed, 'data'));
  const known = knownKeys instanceof Set ? knownKeys : new Set<string>(arrOf(knownKeys)),
    found: OwnedOpenPr[] = [];
  for (const raw of items) {
    if (!isObject(raw) || Array.isArray(raw)) continue;
    const number = Number(field(raw, ['number', 'iid', 'prNumber', 'pr_number'])),
      key = `${owner}/${repoName}#${number}`;
    if (!Number.isSafeInteger(number) || number <= 0 || known.has(key)) continue;
    const normalized = normalizePr(raw, `${owner}/${repoName}`, number),
      createdAt = String(field(raw, ['created_at', 'createdAt', 'createdTime', 'created_time']) ?? '');
    if (normalized.state !== 'open' || normalized.author.toLowerCase() !== expectedLogin) continue;
    found.push({
      key,
      repo: `${owner}/${repoName}`,
      owner,
      repoName,
      number,
      title: normalized.title,
      state: normalized.state,
      author: normalized.author,
      url: normalized.url,
      branch: normalized.branch,
      base: normalized.base,
      headSha: normalized.headSha,
      createdAt
    });
  }
  return found;
}
