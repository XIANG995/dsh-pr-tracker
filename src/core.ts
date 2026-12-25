/** Pure parsing, classification and prompt helpers for dsh-pr-tracker. No Node, DSH or network dependencies. */
import { Time, parseTime } from '@internationalized/date';
import { z } from 'zod';

type Obj = Record<string, unknown>;
const isObject = (value: unknown): value is Obj => typeof value === 'object' && value !== null;
const rec = (value: unknown): Obj => (isObject(value) ? value : {});
const str = (value: unknown): string => (value == null ? '' : String(value));
const arrOf = <T = unknown>(value: unknown): T[] => (Array.isArray(value) ? (value as T[]) : []);
const prop = (value: unknown, key: string): unknown => (isObject(value) ? value[key] : undefined);
const hasValue = (value: unknown): boolean => value !== undefined && value !== null && value !== '';
const field = (value: unknown, keys: readonly string[]): unknown => (isObject(value) ? keys.map(key => value[key]).find(hasValue) : undefined);
const deepField = (value: unknown, path: string): unknown => {
  for (const key of path.split('.')) {
    if (!isObject(value)) return undefined;
    value = value[key];
  }
  return value;
};
const deepFirst = (value: unknown, paths: readonly string[]): unknown => paths.map(path => deepField(value, path)).find(hasValue);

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
export interface NormalizedPr {
  title: string;
  state: string;
  branch: string;
  base: string;
  author: string;
  url: string;
  headSha: string;
  headRepo: string;
  headOwner: string;
  headRepoUrl: string;
  pipelineHint: PipelineHint;
  /** GitCode 原始字段 mergeable：是否存在合并冲突（true 表示无冲突）。 */
  platformMergeable: boolean | null;
}
export type RunStatus = 'canceled' | 'failed' | 'running' | 'success' | 'skipped' | 'completed' | 'unknown';
export interface NormalizedRun {
  id: string;
  runNumber: string;
  name: string;
  status: RunStatus;
  rawStatus: string;
  url: string;
  createdAt: string;
  updatedAt: string;
  event: string;
  branch: string;
  headSha: string;
}
export type Verdict = 'needs-fix' | 'no-fix' | 'uncertain';
export interface AnalysisItem {
  commentId: string;
  verdict: Verdict;
  reason: string;
  suggestion: string;
}
export interface NormalizedAnalysis {
  summary: string;
  items: AnalysisItem[];
}
export interface NormalizedComment {
  id: string;
  author: string;
  body: string;
  path: string;
  line: number | string | null;
  createdAt: string;
  url: string;
  type: string;
  resolved: boolean;
  severity: string;
  suggestion: string;
  discussionOnly: boolean;
  isAi: boolean;
  isReview: boolean;
  decision: 'needs-fix' | 'ignored';
  isNew: boolean;
  fileUrl: string;
  manualDecision?: boolean;
}
interface ChangedFile {
  path: string;
  oldPath: string;
  diff: string;
  sha: string;
  blobUrl: string;
}
export interface LarkSendResult {
  ok: boolean;
  messageId: string;
  chatId: string;
  error: string;
}
interface PromptPr {
  repo?: unknown;
  number?: unknown;
  title?: unknown;
  url?: unknown;
  branch?: unknown;
  base?: unknown;
  headSha?: unknown;
  headRepo?: unknown;
}
interface PromptInput {
  pr: PromptPr;
  comments?: unknown;
  repoPath?: unknown;
  cwd?: unknown;
  workspaceDir?: unknown;
}
interface AnalysisPromptInput extends PromptInput {
  sourceCommit?: unknown;
  analysisWorktreeDir?: unknown;
}
interface FixPromptInput extends PromptInput {
  fixWorktreeDir?: unknown;
  localBranch?: unknown;
  sourceRepo?: unknown;
  sourceBranch?: unknown;
  headCommit?: unknown;
  installDependencies?: unknown;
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

export interface ToolResultInfo {
  callId: string;
  name: string;
  args: unknown;
  command: string;
  output: string;
  isError: boolean;
}
/** Read a durable Session tool result and recover its original invocation without parsing model text. */
export function readSessionToolResult(session: unknown, event: unknown, pendingCalls: Map<string, Obj> = new Map()): ToolResultInfo | null {
  if (prop(event, 'type') === 'tool/call') {
    const call = prop(event, 'data');
    if (isObject(call) && call.callId) pendingCalls.set(String(call.callId), call);
    return null;
  }
  if (prop(event, 'type') !== 'tool/result') return null;
  const message = rec(prop(prop(event, 'data'), 'message')),
    callId = String(prop(message, 'toolCallId') || '');
  if (!callId) return null;
  const linkedCall = arrOf(prop(event, 'sourceEventSeqs'))
    .map(seq => {
      try {
        const eventAt = prop(session, 'eventAt');
        return typeof eventAt === 'function' ? (eventAt as (seq: unknown) => unknown).call(session, seq) : undefined;
      } catch {
        return undefined;
      }
    })
    .find(candidate => prop(candidate, 'type') === 'tool/call' && String(prop(prop(candidate, 'data'), 'callId') || '') === callId);
  const call = pendingCalls.get(callId) || prop(linkedCall, 'data');
  if (!isObject(call)) return null;
  pendingCalls.delete(callId);
  const rawArgs = prop(call, 'arguments'),
    args = (typeof rawArgs === 'string' ? parseJsonLoose(rawArgs) : rawArgs) ?? rawArgs ?? {};
  return {
    callId,
    name: String(prop(call, 'name') || ''),
    args,
    command: typeof args === 'string' ? args : (['command', 'cmd', 'script'].map(key => prop(args, key)).find(item => typeof item === 'string') as string | undefined) || '',
    output: collectToolText(message),
    isError: prop(message, 'isError') === true || Boolean(prop(prop(event, 'data'), 'error'))
  };
}
function collectToolText(result: unknown): string {
  const parts: string[] = [];
  const visit = (value: unknown, depth = 0): void => {
    if (depth > 6 || value == null) return;
    if (typeof value !== 'object') {
      parts.push(String(value));
      return;
    }
    if (Array.isArray(value)) {
      for (const item of value) visit(item, depth + 1);
      return;
    }
    for (const key of ['text', 'content', 'value', 'message', 'stdout', 'stderr', 'output']) if (key in value) visit((value as Obj)[key], depth + 1);
  };
  visit(prop(result, 'content'));
  visit(prop(result, 'value'));
  return parts.join('\n');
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
function findPrNumberInJson(text: unknown): number {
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

export function normalizePrState(raw: unknown, obj: unknown = {}): string {
  const mergedFlag = prop(obj, 'merged') === true || deepFirst(obj, ['merged_at', 'mergedAt', 'mergedTime']) != null,
    text = String(raw ?? '')
      .toLowerCase()
      .trim();
  if (mergedFlag || text.includes('merged') || /^merge$/.test(text)) return 'merged';
  if (/(closed|close|rejected|declined|取消|关闭)/.test(text)) return 'closed';
  if (/(open|opened|active|opening|开启|打开)/.test(text)) return 'open';
  return text || 'unknown';
}
export function normalizePr(raw: unknown, repo: unknown, number: unknown): NormalizedPr {
  const obj = rec(raw),
    [owner = ''] = str(repo).split('/');
  const branch =
    field(obj, ['headRefName', 'head_ref_name', 'head_branch', 'sourceBranch', 'source_branch', 'source_branch_name']) ??
    deepFirst(obj, ['head.ref', 'head.name', 'head.label', 'sourceBranch.name']) ??
    '';
  const base =
    field(obj, ['baseRefName', 'base_ref_name', 'base_branch', 'targetBranch', 'target_branch', 'target_branch_name']) ??
    deepFirst(obj, ['base.ref', 'base.name', 'base.label', 'targetBranch.name']) ??
    '';
  const authorRaw = field(obj, ['author', 'user', 'creator', 'authorName', 'author_name', 'username']),
    author = typeof authorRaw === 'string' ? authorRaw : (field(authorRaw, ['login', 'name', 'username', 'nickname']) ?? '');
  const headSha = deepFirst(obj, ['head.sha', 'headSha', 'head_sha', 'sha']) ?? '',
    headRepoField = prop(prop(obj, 'head'), 'repo'),
    platformMergeable = prop(obj, 'mergeable');
  const headRepoObj = isObject(headRepoField)
    ? headRepoField
    : isObject(prop(obj, 'sourceRepo'))
      ? (prop(obj, 'sourceRepo') as Obj)
      : isObject(prop(obj, 'source_repo'))
        ? (prop(obj, 'source_repo') as Obj)
        : null;
  let headRepo = String(
    field(headRepoObj, ['full_name', 'fullName', 'path_with_namespace', 'name_with_namespace', 'repoPath', 'repo_path']) ?? (typeof headRepoField === 'string' ? headRepoField : '')
  ).trim();
  let headOwner = String(
    deepFirst(headRepoObj, ['owner.login', 'owner.username', 'owner.name', 'namespace.path']) ??
      deepFirst(obj, [
        'head.repo.owner.login',
        'head.repo.owner.username',
        'head.repo.owner.name',
        'head.repo.namespace.path',
        'head.owner.login',
        'head.owner.username',
        'sourceRepo.owner.login',
        'source_repo.owner.login'
      ]) ??
      ''
  ).trim();
  if (headRepo.includes('/')) {
    headOwner = headRepo.split('/')[0];
    headRepo = headRepo.replace(/^\/+|\/+$/g, '');
  } else if (headRepo && headOwner) headRepo = `${headOwner}/${headRepo}`;
  if (!headRepo) {
    headRepo = str(repo);
    headOwner = owner;
  }
  const headRepoUrl =
    String(
      deepFirst(obj, [
        'head.repo.html_url',
        'head.repo.htmlUrl',
        'head.repo.web_url',
        'head.repo.webUrl',
        'head.repo.clone_url',
        'head.repo.cloneUrl',
        'head.repo.ssh_url',
        'head.repo.sshUrl',
        'headRepo.html_url',
        'head_repo.html_url',
        'head_repo.clone_url',
        'sourceRepo.html_url',
        'source_repo.html_url',
        'sourceRepo.clone_url',
        'source_repo.clone_url'
      ]) ?? ''
    ).trim() || `https://gitcode.com/${headRepo}.git`;
  return {
    title: String(field(obj, ['title', 'name', 'summary']) ?? `PR #${number}`),
    state: normalizePrState(field(obj, ['state', 'status', 'prState', 'pr_state', 'stateName', 'state_name', 'merge_status', 'mergeStatus']), obj),
    branch: String(branch),
    base: String(base),
    author: String(author),
    url: String(deepFirst(obj, ['htmlUrl', 'html_url', 'webUrl', 'web_url', 'url', 'prUrl', 'pr_url', 'webURL']) ?? `https://gitcode.com/${repo}/pull/${number}`),
    headSha: String(headSha),
    headRepo,
    headOwner,
    headRepoUrl,
    pipelineHint: normalizePipelineHint(field(obj, ['pipelineStatus', 'pipeline_status', 'ciStatus', 'ci_status', 'checksStatus', 'checks_status', 'pipeline', 'checks'])),
    platformMergeable: typeof platformMergeable === 'boolean' ? platformMergeable : null
  };
}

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

export type PipelineHint = '' | 'failed' | 'canceled' | 'running' | 'success' | 'skipped';
export function normalizePipelineHint(value: unknown): PipelineHint {
  let text = typeof value === 'string' ? value : '';
  if (isObject(value)) {
    text = String(field(value, ['status', 'state', 'conclusion', 'result']) ?? '');
    if (typeof value.total === 'number' && typeof value.failed === 'number' && value.failed > 0) text = 'failed';
  }
  const lower = text.toLowerCase();
  if (/(fail|error|red|失败)/.test(lower)) return 'failed';
  if (/(cancel|取消)/.test(lower)) return 'canceled';
  if (/(run|pending|progress|wait|queue|running|进行中)/.test(lower)) return 'running';
  if (/(success|pass|green|成功|通过)/.test(lower)) return 'success';
  if (/(skip|ignore)/.test(lower)) return 'skipped';
  return '';
}
function classifyRunStatus(raw: unknown): RunStatus {
  const text = String(raw ?? '')
    .toLowerCase()
    .trim();
  if (!text) return 'unknown';
  if (/(cancel|abort)/.test(text)) return 'canceled';
  if (/(fail|error|timed?_?out|red|reject)/.test(text)) return 'failed';
  if (/(run|pending|progress|wait|queue|suspend|pause|created|starting)/.test(text)) return 'running';
  if (/(success|succeed|pass|green|ok)/.test(text)) return 'success';
  if (/(skip|ignore)/.test(text)) return 'skipped';
  return /^(completed?|done)$/.test(text) ? 'completed' : 'unknown';
}
function classifyConclusion(raw: unknown): RunStatus | '' {
  const text = String(raw ?? '').toLowerCase();
  if (!text) return '';
  if (/(fail|error|timeout|timed_out)/.test(text)) return 'failed';
  if (/cancel/.test(text)) return 'canceled';
  if (/(skip|ignore|neutral)/.test(text)) return 'skipped';
  if (/(success|pass)/.test(text)) return 'success';
  return '';
}
export function normalizeRun(raw: unknown, repo: unknown): NormalizedRun {
  const obj = rec(raw),
    idRaw = field(obj, ['id', 'runId', 'run_id', 'pipelineId', 'pipeline_id', 'workflowRunId', 'workflow_run_id', 'number']),
    id = idRaw === undefined ? '' : String(idRaw);
  const runNumberRaw = field(obj, ['run_number', 'runNumber', 'number']),
    runNumber = runNumberRaw === undefined ? '' : String(runNumberRaw);
  const name = String(field(obj, ['name', 'workflowName', 'workflow_name', 'title', 'displayName', 'display_name', 'workflow']) ?? (id ? `run ${id}` : '流水线'));
  const rawStatus = field(obj, ['status', 'state', 'runStatus', 'run_status', 'result', 'conclusion', 'conclusion_status']),
    conclusion = field(obj, ['conclusion', 'conclusion_status', 'result', 'status']);
  let status = classifyRunStatus(rawStatus);
  if (status === 'completed') status = classifyConclusion(conclusion) || 'success';
  // GitCode Actions web URL: https://gitcode.com/{owner}/{repo}/actions/runs/{workflow_run_id}
  const url =
    (deepFirst(obj, ['htmlUrl', 'html_url', 'webUrl', 'web_url', 'url', 'runUrl', 'run_url']) ?? '') ||
    (id && /^[^/\s]+\/[^/\s]+$/.test(String(repo ?? '')) ? `https://gitcode.com/${repo}/actions/runs/${id}` : '');
  const createdAt = normalizeTime(deepFirst(obj, ['createdAt', 'created_at', 'createdTime', 'created_time', 'startTime', 'start_time', 'triggerTime']) ?? ''),
    updatedAt = normalizeTime(deepFirst(obj, ['updatedAt', 'updated_at', 'endTime', 'end_time', 'finishedAt', 'finished_at']) ?? '');
  const event = field(obj, ['event', 'trigger', 'triggerEvent', 'eventName']) ?? '',
    branch = field(obj, ['branch', 'head_branch', 'head_ref', 'headRefName', 'ref', 'refName', 'ref_name']) ?? '';
  const headSha = field(obj, ['head_sha', 'headSha', 'commit_sha', 'commitSha', 'sha']) ?? deepFirst(obj, ['head.sha', 'commit.id']) ?? '';
  return {
    id,
    runNumber,
    name,
    status,
    rawStatus: String(rawStatus ?? ''),
    url: String(url),
    createdAt: String(createdAt),
    updatedAt: String(updatedAt),
    event: String(event),
    branch: String(branch),
    headSha: String(headSha)
  };
}
function normalizeTime(value: unknown): string {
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
export function summarizePipeline(runs: unknown, hint: string = ''): string {
  const list = arrOf<Obj>(runs);
  if (!list.length) return hint || 'none';
  const statuses = list.map(run => prop(run, 'status'));
  for (const status of ['failed', 'running', 'canceled', 'unknown']) if (statuses.some(item => item === status)) return status;
  if (statuses.every(status => status === 'skipped')) return 'skipped';
  return statuses.some(status => status === 'success') ? 'success' : 'none';
}
// PR 流水线只反映当前 head 提交；历史提交的失败任务仅保留在流水线记录里。
export function summarizePipelineForHead(runs: unknown, headSha: unknown = '', hint: string = ''): string {
  const list = arrOf<Obj>(runs),
    head = String(headSha || '').trim();
  if (!head) return summarizePipeline(list, hint);
  const shaOf = (run: Obj): string => String(prop(run, 'headSha') ?? prop(run, 'head_sha') ?? prop(run, 'sha') ?? '').trim();
  const withSha = list.filter(run => shaOf(run));
  if (withSha.length === 0) return summarizePipeline(list, hint);
  const current = withSha.filter(run => shaOf(run) === head);
  return current.length === 0 ? hint || 'none' : summarizePipeline(current, hint);
}
function hashString(input: string): string {
  let hash = 5381;
  for (let i = 0; i < input.length; i += 1) hash = ((hash << 5) + hash + input.charCodeAt(i)) >>> 0;
  return hash.toString(16);
}
export const ANALYSIS_SOURCE_VERSION = 'source-worktree-v2';
export function analysisFingerprint(comments: unknown): string {
  return `${aiCommentsFingerprint(comments || [])}|${ANALYSIS_SOURCE_VERSION}`;
}
/** A completed analysis is current only when it matches the comments fingerprint used to start it. */
export function isAnalysisCurrent(analysis: unknown, comments: unknown): boolean {
  return prop(analysis, 'status') === 'done' && prop(analysis, 'fingerprint') === analysisFingerprint(comments);
}

/** Whether this PR has used its single automatic analysis; legacy records are inferred from prior work. */
export function autoAnalysisUsed(analysis: unknown): boolean {
  const value = rec(analysis);
  if (typeof value.autoAnalyzed === 'boolean') return value.autoAnalyzed;
  return (
    arrOf(value.items).length > 0 ||
    Boolean(String(value.summary ?? '').trim() || String(value.sessionId ?? '').trim() || String(value.startedAt ?? '').trim()) ||
    value.status === 'error' ||
    value.status === 'running'
  );
}

export function aiCommentsFingerprint(comments: unknown): string {
  return hashString(
    JSON.stringify(
      arrOf<Obj>(comments)
        .filter(comment => comment && isReviewComment(comment) && !comment.resolved)
        .map(comment => ({
          id: String(comment.id ?? ''),
          body: String(comment.body ?? ''),
          path: String(comment.path ?? ''),
          line: comment.line ?? '',
          updatedAt: String(comment.updatedAt ?? comment.createdAt ?? '')
        }))
    )
  );
}
function assistantContent(event: unknown): unknown {
  if (prop(event, 'type') !== 'assistant/message') return undefined;
  const data = prop(event, 'data');
  return prop(prop(data, 'message'), 'content') ?? prop(data, 'content');
}
const textBlocks = (content: unknown): string[] =>
  Array.isArray(content) ? content.filter(block => isObject(block) && block.type === 'text' && typeof block.text === 'string').map(block => (block as Obj).text as string) : [];
export function assistantTextFromRecords(records: unknown): string {
  // SessionWaitValue.output.records is newest-first; return the newest visible assistant message.
  for (const record of arrOf(records)) {
    const content = assistantContent(prop(record, 'event') ?? record);
    if (Array.isArray(content)) {
      const text = textBlocks(content).join('\n').trim();
      if (text) return text;
    } else if (typeof content === 'string' && content.trim()) return content.trim();
  }
  return '';
}
const AnalysisEnvelope = z
  .looseObject({ summary: z.unknown().optional(), items: z.unknown().optional(), comments: z.unknown().optional() })
  .refine(value => Array.isArray(value.items) || Array.isArray(value.comments) || typeof value.summary === 'string');
export function parseAnalysisJson(text: unknown): Obj | null {
  const raw = String(text ?? '').trim();
  if (!raw) return null;
  const candidates = [...[...raw.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)].map(match => match[1].trim()).reverse(), raw];
  for (const candidate of candidates) {
    let parsed: unknown = null;
    try {
      parsed = JSON.parse(candidate);
    } catch {
      parsed = parseJsonLoose(candidate);
    }
    const checked = AnalysisEnvelope.safeParse(parsed);
    if (checked.success) return checked.data;
  }
  return null;
}
export function extractAnalysisFromRecords(records: unknown): Obj | null {
  for (const record of arrOf(records)) {
    const content = assistantContent(prop(record, 'event') ?? record);
    const texts = Array.isArray(content) ? textBlocks(content) : typeof content === 'string' ? [content] : [];
    for (const text of texts) {
      const parsed = parseAnalysisJson(text);
      if (parsed) return parsed;
    }
  }
  return null;
}
function normalizeVerdict(value: unknown): Verdict {
  const text = String(value ?? '')
    .trim()
    .toLowerCase();
  if (/^(?:needs[-_\s]?fix|needsfix|fix|must[-_\s]?fix|需修改|需修复|需要修复|待修复)$/.test(text)) return 'needs-fix';
  if (/^(?:no[-_\s]?fix|no[-_\s]?need|ignore|ignored|none|skip|无需修复|不用修复|不需要修复|无需修改|忽略|已解决)$/.test(text)) return 'no-fix';
  if (/^(?:uncertain|unknown|unsure|need[-_\s]?info|待确认|不确定|无法判断)$/.test(text)) return 'uncertain';
  if (/needs?[-_\s]?fix|需修复|需修改|需要修复/.test(text)) return 'needs-fix';
  if (/no[-_\s]?fix|无需|忽略/.test(text)) return 'no-fix';
  return 'uncertain';
}
export function normalizeAnalysis(raw: unknown, comments: unknown): NormalizedAnalysis {
  const source = rec(raw),
    rawItems = Array.isArray(source.items) ? source.items : arrOf(source.comments),
    byId = new Map<string, AnalysisItem>();
  for (const item of rawItems) {
    if (!isObject(item)) continue;
    const id = String(item.commentId ?? item.comment_id ?? item.id ?? '');
    if (!id || byId.has(id)) continue;
    byId.set(id, {
      commentId: id,
      verdict: normalizeVerdict(item.verdict ?? item.decision ?? item.result),
      reason: String(item.reason ?? item.explanation ?? ''),
      suggestion: String(item.suggestion ?? item.fix ?? '')
    });
  }
  const unresolved = arrOf<Obj>(comments).filter(comment => comment && isReviewComment(comment) && !comment.resolved);
  const items = unresolved.map(comment => byId.get(String(comment.id)) ?? { commentId: String(comment.id), verdict: 'uncertain' as const, reason: 'Agent 未返回该意见的判定', suggestion: '' });
  return { summary: String(source.summary ?? source.overview ?? ''), items };
}
export function syncAnalysisDecisions(comments: unknown, items: unknown): boolean {
  const byId = new Map(arrOf(items).map(item => [String(prop(item, 'commentId') ?? ''), item] as const));
  let changed = false;
  for (const comment of arrOf<Obj>(comments)) {
    if (!isObject(comment)) continue;
    if (comment.resolved) {
      if (comment.decision !== 'ignored') {
        comment.decision = 'ignored';
        changed = true;
      }
      continue;
    }
    if (!isReviewComment(comment) || comment.manualDecision === true) continue;
    const item = byId.get(String(comment.id));
    if (!item) continue;
    const next = prop(item, 'verdict') === 'needs-fix' ? 'needs-fix' : 'ignored';
    if (comment.decision !== next) {
      comment.decision = next;
      changed = true;
    }
  }
  return changed;
}

const DISCUSSION_MARKERS = ['是否应该', '为什么不', '能否考虑', '能不能', '建议改为', '考虑使用', '建议使用', '请考虑', '请说明', '请解释', 'could you', 'why not', 'consider using', 'should we'];
const FIX_MARKERS = [
  '**建议**',
  'suggested fix:',
  '建议：',
  '修复方案：',
  '改为',
  '替换为',
  '改为使用',
  '用 ... 替换',
  'try-with-resources',
  'ConcurrentHashMap',
  'DateTimeFormatter',
  'rollbackFor',
  'exposeProxy'
];
function parseSeverity(body: unknown): string {
  const text = String(body ?? '');
  const levels: Array<[string, RegExp]> = [
    ['High', /🔴|High Priority/],
    ['Medium', /🟡|Medium Priority/],
    ['Low', /🟢|Low Priority/]
  ];
  return levels.find(([, pattern]) => pattern.test(text))?.[0] ?? '';
}
const parseSuggestion = (body: unknown): string =>
  String(body ?? '')
    .match(/```suggestion\s*\r?\n([\s\S]*?)\r?\n```/)?.[1]
    .trim() ?? '';
function parseFileFromBody(body: unknown): string {
  const text = String(body ?? '');
  return text.match(/`([\w./-]+\.\w+)`/)?.[1] ?? text.match(/[\w./-]+\.\w+/)?.[0] ?? '';
}
function parsePathFromReply(value: unknown): string {
  const replies = Array.isArray(prop(value, 'reply')) ? (prop(value, 'reply') as unknown[]) : arrOf(prop(value, 'replies'));
  const texts = replies.map(reply => (typeof reply === 'string' ? reply : String(prop(reply, 'body') ?? prop(reply, 'content') ?? prop(reply, 'note') ?? '')));
  const body = prop(value, 'body');
  if (typeof body === 'string') texts.push(body);
  for (const text of texts) {
    const match = String(text || '').match(/[?&](?:filePath|file_path)=([^&#\s)"']+)/i);
    if (!match) continue;
    let decoded = match[1];
    try {
      decoded = decodeURIComponent(decoded);
    } catch {
      /* keep raw value */
    }
    decoded = decoded.replace(/\\/g, '/').trim();
    if (decoded) return decoded;
  }
  return '';
}
function parseLineFromBody(body: unknown): number | null {
  const text = String(body ?? '');
  return Number(text.match(/第\s*(\d+)\s*[\-~到,\s]/)?.[1] ?? text.match(/第\s*(\d+)\s*行/)?.[1]) || null;
}
function isDiscussionOnly(body: unknown, severity: unknown, suggestion: unknown): boolean {
  const text = String(body ?? '');
  if (DISCUSSION_MARKERS.some(marker => text.includes(marker)) || !severity) return true;
  return !suggestion && !FIX_MARKERS.some(marker => text.includes(marker));
}
export function isAiComment(raw: unknown, comment: unknown): boolean {
  const author = String(prop(comment, 'author') ?? ''),
    type = String(prop(comment, 'type') ?? '');
  // openLiBingCI 是流水线 CI bot，不是 AI 检视账号
  if (/^openlibingci$/i.test(author)) return false;
  if (
    isObject(raw) &&
    [
      raw.isAi,
      raw.is_ai,
      raw.ai,
      raw.aiGenerated,
      raw.ai_generated,
      raw.bot,
      raw.isBot,
      raw.is_bot,
      prop(raw.author, 'is_ai'),
      prop(raw.author, 'isBot'),
      prop(raw.author, 'bot'),
      prop(raw.user, 'is_ai'),
      prop(raw.user, 'isBot'),
      prop(raw.user, 'bot')
    ].some(value => value === true || value === 'true' || value === 1)
  )
    return true;
  if (/ai[-_]?(?:review|checker|assistant|code|bot)|review[-_]?(?:bot|ai)|copilot|claude|deepseek|codex|qwen|gpt|chatgpt|gemini|通义|灵码|盘古|助手/i.test(author)) return true;
  return /(?:^|[\s._-])(?:ai|bot|robot)(?:[\s._-]|$)/i.test(author) || (/(ai|bot|自动)/i.test(type) && !/(human|user)/i.test(type));
}
const normalizedBody = (body: unknown): string =>
  String(body ?? '')
    .replace(/\r\n?/g, '\n')
    .trim();
function isNoIssueBody(body: string): boolean {
  const text = normalizedBody(body);
  if (!text) return false;
  const hasClear =
    /✅\s*未发现(?:任何|明显|潜在|需要?修复的)?(?:问题|缺陷|风险)/.test(text) ||
    /(?:^|\n)\s*#{0,6}\s*未发现(?:任何|明显|潜在|需要?修复的)?(?:问题|缺陷|风险)\s*$/m.test(text) ||
    /(?:^|\n)\s*#{0,6}\s*(?:没有|无)(?:发现)?(?:任何|明显)?(?:问题|缺陷|风险)\s*$/m.test(text) ||
    /\bno\s+(?:issues?|problems?|findings?|bugs?)\s+(?:found|detected|identified)\b/i.test(text) ||
    /(?:^|\n)\s*LGTM\s*$/i.test(text) ||
    /\bLooks good to me\b/i.test(text);
  // 同一评论里还有明确缺陷或建议时，不按“未发现问题”处理。
  return hasClear && !/(🔴|🟡|🟢|🔵|🟠|High Priority|Medium Priority|Low Priority|\bP[0-3]\b|建议|修复|改为|缺陷)/.test(text);
}
function isMetaAiComment(body: string): boolean {
  const text = normalizedBody(body);
  if (!text) return true;
  if (/(?:^|\n)\s*(?:>\s*)*(?:#{1,6}\s*)?变更摘要(?:\s|$)/m.test(text)) return true;
  if (/(?:^|\n)\s*(?:>\s*)*(?:#{1,6}\s*)?代码审查(?:\s|$)/m.test(text) && /(?:审查结论|发现汇总|共报告|审查通过|Review Guide)/.test(text)) return true;
  if (/(?:^|\n)\s*(?:>\s*)*(?:#{1,6}\s*)?Review Guide\b/im.test(text)) return true;
  return /^\s*\/\s*(?:lgtm|approve|merge)\s*$/i.test(text);
}
// 真正的检视意见：AI 账号发出且不是摘要、审查汇总、Review Guide、/lgtm 或“未发现问题”。
export function isReviewComment(comment: unknown): boolean {
  if (!isObject(comment) || !comment.isAi) return false;
  const body = normalizedBody(comment.body);
  if (!body || isNoIssueBody(body) || isMetaAiComment(body)) return false;
  if (String(comment.type ?? '') === 'diff_comment') return true;
  return /(🔴|🟡|🟢|🔵|🟠|High Priority|Medium Priority|Low Priority|\bP[0-3]\b|问题|建议|修复|改为|缺陷|风险|bug|issue|fix|should|must)/i.test(body);
}
const AI_REVIEW_PENDING_RE = /^[\s🤖]*AI\s*代码检视\s*正在进行中\s*[，,]\s*请稍候(?:\s*[.…。])*\s*$/i;
export function isAiReviewPendingComment(comment: unknown): boolean {
  return isObject(comment) && comment.isAi === true && AI_REVIEW_PENDING_RE.test(normalizedBody(comment.body));
}
export function isAiReviewPending(comments: unknown): boolean {
  return arrOf(comments).some(isAiReviewPendingComment);
}
export function isActionable(comment: unknown): boolean {
  if (prop(comment, 'resolved') === true || String(prop(comment, 'type') ?? '') !== 'diff_comment') return false;
  const body = String(prop(comment, 'body') ?? '').trim(),
    line = prop(comment, 'line');
  if (!body || isNoIssueBody(body) || isMetaAiComment(body)) return false;
  if (!prop(comment, 'path') || !hasValue(line)) return false;
  return !isDiscussionOnly(body, prop(comment, 'severity') ?? parseSeverity(body), prop(comment, 'suggestion') ?? parseSuggestion(body));
}

export function normalizeComment(raw: unknown, repo: unknown, number: unknown, index: number = 0): NormalizedComment {
  const obj = rec(raw),
    rawId = deepFirst(obj, ['id', 'commentId', 'comment_id', 'noteId', 'note_id', 'uuid', 'discussionId', 'discussion_id']);
  const authorRaw = field(obj, ['author', 'user', 'creator', 'authorName', 'author_name', 'createdBy']),
    author = typeof authorRaw === 'string' ? authorRaw : (field(authorRaw, ['login', 'username', 'name', 'nickname']) ?? '');
  const bodyRaw = deepFirst(obj, ['body', 'content', 'note', 'text', 'message', 'comment']),
    body = typeof bodyRaw === 'string' ? bodyRaw : bodyRaw ? JSON.stringify(bodyRaw) : '';
  const pathRaw = deepFirst(obj, [
    'path',
    'filePath',
    'file_path',
    'newPath',
    'new_path',
    'file',
    'diff_file',
    'diff_path',
    'diff_file_path',
    'position.newPath',
    'position.new_path',
    'position.file',
    'position.path',
    'position.oldPath',
    'position.old_path',
    'diff_position.file',
    'diff_position.path',
    'diff_position.new_path',
    'diff_position.old_path'
  ]);
  const path = pathRaw ? String(pathRaw) : parsePathFromReply(obj) || parseFileFromBody(body);
  const lineRaw = deepFirst(obj, [
    'line',
    'newLine',
    'new_line',
    'lineNumber',
    'line_number',
    'position.newLine',
    'position.new_line',
    'position.line',
    'position.lineNumber',
    'position.line_number',
    'position.position',
    'diff_position.start_new_line',
    'diff_position.end_new_line',
    'diff_position.start_line',
    'diff_position.end_line',
    'diff_position.new_line',
    'diff_position.line'
  ]);
  const line = !hasValue(lineRaw) ? parseLineFromBody(body) : Number.isFinite(Number(lineRaw)) ? Number(lineRaw) : String(lineRaw);
  const createdAt = deepFirst(obj, ['createdAt', 'created_at', 'createdTime', 'created_time', 'created', 'date', 'time']) ?? '',
    url = deepFirst(obj, ['htmlUrl', 'html_url', 'webUrl', 'web_url', 'url', 'link']) ?? '';
  const type = field(obj, ['type', 'commentType', 'comment_type', 'kind', 'noteable_type', 'reviewType', 'review_type']) ?? '',
    severity = parseSeverity(body),
    suggestion = parseSuggestion(body);
  const id = hasValue(rawId) ? String(rawId) : hashString(`${author}|${createdAt}|${path ?? ''}|${body.slice(0, 200)}|${index}`);
  const comment: NormalizedComment = {
    id,
    author: String(author),
    body,
    path,
    line,
    createdAt: String(createdAt),
    url: String(url),
    type: String(type),
    resolved: prop(obj, 'resolved') === true,
    severity,
    suggestion,
    discussionOnly: isDiscussionOnly(body, severity, suggestion),
    isAi: false,
    isReview: false,
    decision: 'ignored',
    isNew: false,
    fileUrl: String(deepFirst(obj, ['fileUrl', 'file_url']) ?? '')
  };
  comment.isAi = isAiComment(obj, comment);
  comment.isReview = isReviewComment(comment);
  comment.decision = comment.isAi && comment.isReview && isActionable(comment) ? 'needs-fix' : 'ignored';
  return comment;
}

function normalizeChangedFile(item: unknown): ChangedFile | null {
  if (!isObject(item) || Array.isArray(item)) return null;
  const pathRaw = field(item, ['filename', 'new_path', 'path', 'file', 'old_path']),
    oldPath = field(item, ['old_path', 'oldPath']),
    patch = item.patch;
  const diff = (typeof patch === 'string' ? patch : isObject(patch) ? (field(patch, ['diff', 'patch', 'content']) ?? '') : '') || field(item, ['diff', 'patch', 'content']) || '';
  const path = pathRaw ? String(pathRaw).replace(/\\/g, '/') : '';
  if (!path) return null;
  return {
    path,
    oldPath: oldPath ? String(oldPath).replace(/\\/g, '/') : '',
    diff: String(diff),
    sha: String(field(item, ['sha', 'head_sha', 'commit_sha']) ?? ''),
    blobUrl: String(field(item, ['blob_url', 'blobUrl', 'html_url', 'web_url']) ?? '')
  };
}
function diffLineRanges(diff: string): { start: number; end: number }[] {
  const ranges: { start: number; end: number }[] = [];
  for (const line of String(diff || '').split(/\r?\n/)) {
    const match = /^@@\s*-\d+(?:,\d+)?\s+\+(\d+)(?:,(\d+))?\s*@@/.exec(line);
    if (!match) continue;
    const start = Number(match[1]),
      count = match[2] === undefined ? 1 : Number(match[2]);
    ranges.push({ start, end: start + Math.max(count, 1) - 1 });
  }
  return ranges;
}
const fileContainsLine = (file: ChangedFile, line: number): boolean => diffLineRanges(file.diff).some(range => line >= range.start && line <= range.end);
function pickFileForComment(comment: unknown, files: ChangedFile[]): ChangedFile | null {
  const line = Number(prop(comment, 'line')),
    hasLine = Number.isFinite(line),
    lowerPath = String(prop(comment, 'path') || '')
      .replace(/\\/g, '/')
      .toLowerCase();
  const matchesLine = (file: ChangedFile): boolean => !hasLine || fileContainsLine(file, line);
  const choose = (matches: ChangedFile[]): ChangedFile | null => matches.find(matchesLine) || matches[0] || null;
  if (lowerPath) {
    const exact = files.filter(file => file.path.toLowerCase() === lowerPath || file.oldPath.toLowerCase() === lowerPath);
    if (exact.length > 0) return choose(exact);
    const suffix = files.filter(file => file.path.toLowerCase().endsWith(`/${lowerPath}`) || file.oldPath.toLowerCase().endsWith(`/${lowerPath}`));
    if (suffix.length > 0) return choose(suffix);
  }
  const body = String(prop(comment, 'body') || '').toLowerCase();
  const byBase = files.filter(file => {
    const base = file.path.split('/').pop()?.toLowerCase() ?? '';
    return Boolean(base) && body.includes(base);
  });
  if (byBase.length > 0) return choose(byBase);
  const snippets = [...String(prop(comment, 'body') || '').matchAll(/`([^`]{6,300})`/g)].map(match => match[1]);
  if (snippets.length > 0) {
    const bySnippet = files.filter(file => snippets.some(snippet => file.diff.includes(snippet)));
    if (bySnippet.length > 0) return choose(bySnippet);
  }
  return hasLine ? (files.find(file => fileContainsLine(file, line)) ?? null) : null;
}
export interface AttachFileLinkOptions {
  repo?: unknown;
  headSha?: unknown;
  number?: unknown;
  prNumber?: unknown;
}
export function attachFileLinks(comments: unknown, files: unknown, options: AttachFileLinkOptions = {}): NormalizedComment[] {
  const list = arrOf<NormalizedComment>(comments),
    changedFiles = arrOf(files)
      .map(normalizeChangedFile)
      .filter((file): file is ChangedFile => file !== null);
  const repo = String(options.repo || '').replace(/^\/+|\/+$/g, ''),
    fallbackSha = String(options.headSha || ''),
    prNumber = String(options.number ?? options.prNumber ?? '').replace(/[^\d]/g, '');
  for (const comment of list) {
    if (!comment || !comment.isAi || !comment.isReview) continue;
    const file = pickFileForComment(comment, changedFiles);
    if (file && (!comment.path || !comment.path.includes('/'))) comment.path = file.path;
    const line = Number(comment.line),
      hasLine = Number.isFinite(line),
      sha = fallbackSha || (file && file.sha) || '',
      pathText = String(comment.path || (file && file.path) || '').replace(/\\/g, '/');
    if (repo && prNumber && pathText && (file || pathText.includes('/'))) {
      const encoded = encodeURIComponent(encodeURIComponent(pathText));
      comment.fileUrl = `https://gitcode.com/${repo}/pull/${prNumber}/diffs?file=${encoded}&version=1&expired=false`;
      continue;
    }
    let baseUrl = file && file.blobUrl ? file.blobUrl : '';
    if (!baseUrl && sha && repo && pathText && (file || pathText.includes('/')))
      baseUrl = `https://gitcode.com/${repo}/blob/${sha}/${pathText
        .split('/')
        .map(part => encodeURIComponent(part))
        .join('/')}`;
    if (baseUrl) comment.fileUrl = hasLine ? `${baseUrl}#L${line}` : baseUrl;
  }
  return list;
}
export function needsFixComments(pr: unknown): NormalizedComment[] {
  return arrOf<NormalizedComment>(prop(pr, 'comments')).filter(comment => comment && comment.isAi && comment.isReview && !comment.resolved && comment.decision === 'needs-fix');
}
export function isPrMergeable(pr: unknown): boolean {
  if (!pr || prop(pr, 'state') !== 'open') return false;
  if (prop(pr, 'platformMergeable') !== true) return false;
  const pipeline = prop(pr, 'pipeline');
  if ((prop(pipeline, 'status') || prop(pr, 'pipelineHint') || 'none') !== 'success' || prop(pipeline, 'error')) return false;
  if (!prop(pr, 'commentsPulledAt') || prop(pr, 'commentsError')) return false;
  if (isAiReviewPending(prop(pr, 'comments'))) return false;
  return arrOf(prop(pr, 'comments'))
    .filter(comment => comment && prop(comment, 'isReview'))
    .every(comment => prop(comment, 'resolved') === true);
}
const prKey = (pr: unknown): string => String(prop(pr, 'key') ?? `${prop(pr, 'repo') ?? ''}#${prop(pr, 'number') ?? ''}`);
export function pipelineNotificationFingerprint(pr: unknown): string {
  const pipeline = prop(pr, 'pipeline');
  const failed = arrOf(prop(pipeline, 'runs'))
    .filter(run => run && prop(run, 'status') === 'failed')
    .map(run => [String(prop(run, 'id') ?? ''), String(prop(run, 'runNumber') ?? ''), String(prop(run, 'name') ?? ''), String(prop(run, 'url') ?? '')].join('|'))
    .sort();
  return hashString(JSON.stringify({ key: prKey(pr), status: String(prop(pipeline, 'status') ?? ''), failed }));
}
export function reviewNotificationFingerprint(pr: unknown): string {
  const comments = needsFixComments(pr)
    .map(comment => [String(comment.id ?? ''), String(comment.body ?? ''), String(comment.path ?? ''), String(comment.line ?? ''), String(comment.fileUrl ?? '')].join('|'))
    .sort();
  return hashString(JSON.stringify({ key: prKey(pr), analysis: String(rec(prop(pr, 'analysis')).fingerprint ?? ''), comments }));
}
export function mergeableNotificationFingerprint(pr: unknown): string {
  return hashString(JSON.stringify({ key: prKey(pr), headSha: String(prop(pr, 'headSha') ?? '') }));
}
export interface MergeableConfirmation {
  headSha: string;
  since: number;
}
export const MERGEABLE_CONFIRMATION_MS = 30_000;
export function confirmMergeableReady(
  previous: MergeableConfirmation | undefined,
  headSha: string,
  now: number,
  delayMs: number = MERGEABLE_CONFIRMATION_MS
): { ready: boolean; confirmation: MergeableConfirmation } {
  if (!previous || previous.headSha !== headSha) return { ready: false, confirmation: { headSha, since: now } };
  return { ready: now - previous.since >= delayMs, confirmation: previous };
}

const clampCardLimit = (value: unknown, fallback: number = 5): number => {
  const number = Number(value);
  return Number.isFinite(number) ? Math.min(20, Math.max(1, Math.round(number))) : fallback;
};
function cardText(value: unknown, maxLength: number = 240): string {
  const text = String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  return text.length > maxLength ? `${text.slice(0, maxLength)}…` : text;
}
function cardUrl(value: unknown): string {
  const text = String(value ?? '').trim();
  return /^https?:\/\//i.test(text) ? text.replace(/\s+/g, '') : '';
}
function cardLink(label: unknown, url: unknown): string {
  const text = cardText(label, 120) || '链接',
    safeUrl = cardUrl(url);
  return safeUrl ? `[${text.replace(/[\[\]]/g, '')}](${safeUrl})` : text;
}
function cardFooter(pr: unknown, elements: Obj[]): Obj[] {
  const url = cardUrl(prop(pr, 'url'));
  if (url) elements.push({ tag: 'action', actions: [{ tag: 'button', text: { tag: 'plain_text', content: '打开 PR' }, type: 'primary', url }] });
  return elements;
}
function cardBaseLines(pr: unknown): string[] {
  const number = prop(pr, 'number') ?? '',
    url = cardUrl(prop(pr, 'url')),
    lines = [
      `**仓库：** ${cardText(prop(pr, 'repo'), 120) || '—'}`,
      `**PR：** ${cardLink(`#${number} ${prop(pr, 'title') || ''}`, prop(pr, 'url'))}`,
      `**分支：** ${cardText(prop(pr, 'branch'), 120) || '—'} → ${cardText(prop(pr, 'base'), 120) || '—'}`
    ];
  if (url) lines.push(`**链接：** [${url}](${url})`);
  if (prop(pr, 'author')) lines.push(`**作者：** ${cardText(prop(pr, 'author'), 80)}`);
  return lines;
}
export function buildPipelineFeishuCard(pr: unknown, options: { maxItems?: unknown } = {}): Obj {
  const maxItems = clampCardLimit(options.maxItems),
    runs = arrOf(prop(prop(pr, 'pipeline'), 'runs')),
    failed = runs.filter(run => run && prop(run, 'status') === 'failed');
  const number = prop(pr, 'number') ?? '',
    lines = cardBaseLines(pr);
  lines.push('', `**流水线状态：** 失败（共 ${runs.length} 个任务，失败 ${failed.length} 个）`);
  if (failed.length > 0) {
    lines.push('', '**失败的任务：**');
    failed
      .slice(0, maxItems)
      .forEach((run, index) => lines.push(`${index + 1}. ${cardLink(`#${prop(run, 'runNumber') || prop(run, 'id') || index + 1} ${prop(run, 'name') || '流水线'}`, prop(run, 'url'))}`));
    if (failed.length > maxItems) lines.push(`还有 ${failed.length - maxItems} 个失败任务，请打开 PR 查看。`);
  } else lines.push('', '未返回具体任务信息，请打开 PR 查看。');
  return {
    config: { wide_screen_mode: true },
    header: { title: { tag: 'plain_text', content: `PR #${number} 流水线失败` }, template: 'red' },
    elements: cardFooter(pr, [{ tag: 'div', text: { tag: 'lark_md', content: lines.join('\n') } }])
  };
}
export function buildReviewFeishuCard(pr: unknown, options: { maxItems?: unknown } = {}): Obj {
  const maxItems = clampCardLimit(options.maxItems),
    comments = needsFixComments(pr),
    analysis = rec(prop(pr, 'analysis'));
  const byId = new Map(arrOf(analysis.items).map(item => [String(prop(item, 'commentId') ?? ''), item] as const)),
    number = prop(pr, 'number') ?? '',
    lines = cardBaseLines(pr);
  if (analysis.summary) lines.push('', `**总体结论：** ${cardText(analysis.summary, 400)}`);
  lines.push('', `**需修改的检视意见（${comments.length} 条）：**`);
  comments.slice(0, maxItems).forEach((comment, index) => {
    const item = byId.get(String(comment.id)),
      pathText = cardText(comment.path, 160),
      lineText = hasValue(comment.line) ? `:${comment.line}` : '';
    lines.push(`${index + 1}. ${pathText ? cardLink(`${pathText}${lineText}`, comment.fileUrl) : '未定位文件'}${cardUrl(comment.url) ? ` ${cardLink('查看评论', comment.url)}` : ''}`);
    const suggestion = cardText(prop(item, 'suggestion') || comment.suggestion || prop(item, 'reason') || comment.body, 220);
    if (suggestion) lines.push(`   建议：${suggestion}`);
  });
  if (comments.length > maxItems) lines.push('', `还有 ${comments.length - maxItems} 条需修改意见，请打开 PR 查看。`);
  return {
    config: { wide_screen_mode: true },
    header: { title: { tag: 'plain_text', content: `PR #${number} 检视意见：${comments.length} 条需修改` }, template: 'orange' },
    elements: cardFooter(pr, [{ tag: 'div', text: { tag: 'lark_md', content: lines.join('\n') } }])
  };
}
export function buildMergeableFeishuCard(pr: unknown): Obj {
  const number = prop(pr, 'number') ?? '',
    headSha = cardText(prop(pr, 'headSha'), 40),
    lines = cardBaseLines(pr);
  lines.push('', '**GitCode 平台：** 无合并冲突', '**流水线：** 成功', '**检视意见：** 全部已解决');
  if (headSha) lines.push(`**提交：** ${headSha}`);
  return {
    config: { wide_screen_mode: true },
    header: { title: { tag: 'plain_text', content: `PR #${number} 满足可合入条件` }, template: 'green' },
    elements: cardFooter(pr, [{ tag: 'div', text: { tag: 'lark_md', content: lines.join('\n') } }])
  };
}

export function extractFeishuUserId(value: unknown): string {
  const raw = typeof value === 'string' ? parseJsonLoose(value) : value;
  if (!isObject(raw)) return '';
  const users = [prop(prop(raw, 'identities'), 'user'), prop(prop(prop(raw, 'data'), 'identities'), 'user'), prop(prop(raw, 'data'), 'user'), prop(raw, 'user')];
  for (const user of users) {
    const id = prop(user, 'openId') ?? prop(user, 'open_id') ?? prop(user, 'openid');
    if (typeof id === 'string' && id.trim()) return id.trim();
  }
  const direct = prop(raw, 'openId') ?? prop(raw, 'open_id') ?? prop(prop(raw, 'data'), 'openId') ?? prop(prop(raw, 'data'), 'open_id');
  return typeof direct === 'string' ? direct.trim() : '';
}
export function buildLarkSendArgs({ userId, identity = 'bot', card, idempotencyKey = '' }: { userId?: unknown; identity?: unknown; card?: unknown; idempotencyKey?: unknown }): string[] {
  const args = [
    'im',
    '+messages-send',
    '--as',
    identity === 'user' ? 'user' : 'bot',
    '--user-id',
    String(userId ?? ''),
    '--msg-type',
    'interactive',
    '--content',
    JSON.stringify(card ?? {}),
    '--format',
    'json'
  ];
  if (idempotencyKey) args.push('--idempotency-key', String(idempotencyKey).slice(0, 50));
  return args;
}
const LarkResponse = z.looseObject({});
export function parseLarkSendResult(output: unknown): LarkSendResult {
  const checked = LarkResponse.safeParse(typeof output === 'string' ? parseJsonLoose(output) : output);
  if (!checked.success) return { ok: false, messageId: '', chatId: '', error: '无法解析 lark-cli 返回的 JSON' };
  const parsed = checked.data,
    data = isObject(parsed.data) ? parsed.data : parsed;
  const ok = parsed.ok === false || data.ok === false ? false : parsed.ok === true || parsed.success === true || parsed.code === 0 || data.ok === true || data.code === 0;
  return {
    ok,
    messageId: String(data.message_id ?? data.messageId ?? parsed.message_id ?? parsed.messageId ?? ''),
    chatId: String(data.chat_id ?? data.chatId ?? parsed.chat_id ?? parsed.chatId ?? ''),
    error: ok ? '' : String(parsed.msg ?? parsed.message ?? parsed.error ?? data.msg ?? data.message ?? data.error ?? 'lark-cli 发送失败')
  };
}

export function buildAnalysisPrompt({ pr, comments, repoPath, cwd, sourceCommit, workspaceDir, analysisWorktreeDir }: AnalysisPromptInput): string {
  const list = arrOf<Obj>(comments)
    .filter(comment => comment && isReviewComment(comment) && !comment.resolved)
    .map(comment => ({
      commentId: String(comment.id ?? ''),
      author: comment.author || '',
      type: comment.type || '',
      path: comment.path || '',
      line: comment.line ?? null,
      severity: comment.severity || '',
      body: comment.body || '',
      suggestion: comment.suggestion || '',
      url: comment.url || ''
    }));
  const commit = String(sourceCommit || pr?.headSha || '').trim(),
    worktree = String(analysisWorktreeDir || repoPath || cwd || '').trim(),
    sessionDir = String(workspaceDir || cwd || '').trim();
  return [
    '你是 PR 代码检视分析助手。下面已经检出 PR 源分支的当前实现，请仅依据该工作区中的代码，判断下面每条未解决的 AI 检视意见是否仍需要修复。',
    '只读分析：严禁修改、创建、删除文件；严禁安装依赖、运行构建或测试；严禁执行 git commit/push/checkout/reset 或任何 GitCode 远端写操作；严禁回复或解决评论。',
    '只使用 read/glob/grep 等只读工具查看本地文件；不要执行 shell/pwsh/git 命令，不要请求沙箱提权、工具审批或用户输入。',
    '所有文件读取都必须以“分析工作区”的绝对路径为根路径；会话工作目录只用于工作区分组，不要把会话工作目录当作代码目录。',
    '其他代码仓库只读，不要修改或安装依赖。',
    '如果当前分析工作区找不到相关文件或代码，请把对应意见判为 uncertain 并在 reason 中说明，不要请求审批或提问。',
    '不要向用户提问，直接完成分析并给出最终 JSON。',
    '',
    '输出要求：只返回一个 JSON 对象，不要输出 Markdown 代码块或其它解释文字。格式：',
    '{"summary":"总体结论（中文，1-3句）","items":[{"commentId":"原评论 id","verdict":"needs-fix|no-fix|uncertain","reason":"判断依据，尽量引用当前代码的文件和行号","suggestion":"需要修改时给出具体建议，否则为空字符串"}]}',
    '判定标准：needs-fix=当前代码仍存在该问题且建议合理需要修改；no-fix=当前代码已修复、意见不适用或为误报；uncertain=信息不足或无法确认。',
    '每个输入 commentId 必须且只能返回一条 items 记录，不要遗漏，也不要编造新的 commentId。',
    '',
    `PR：${pr.repo}#${pr.number} ${pr.title || ''}`,
    `PR 链接：${pr.url || ''}`,
    `会话工作目录（已注册 workspace，仅用于会话上下文）：${sessionDir || '(未知)'}`,
    `分析工作区（已临时检出 PR 源分支，只读）：${worktree || '(未知)'}`,
    `PR 源分支：${pr.branch || ''} -> ${pr.base || ''}`,
    ...(commit ? [`分析提交：${commit}`] : []),
    '',
    '待判断的 AI 检视意见（JSON）：',
    JSON.stringify(list, null, 2)
  ].join('\n');
}

export function buildFixPrompt({ pr, comments, cwd, repoPath, workspaceDir, fixWorktreeDir, localBranch, sourceRepo, sourceBranch, headCommit, installDependencies }: FixPromptInput): string {
  const list = arrOf<Obj>(comments),
    sessionDir = String(workspaceDir || cwd || '').trim(),
    worktree = String(fixWorktreeDir || repoPath || cwd || '').trim(),
    localRepo = String(repoPath || '').trim();
  const dependencyMode = ['on-demand', 'before-fix', 'never'].includes(String(installDependencies)) ? String(installDependencies) : 'on-demand';
  const dependencyLines =
    dependencyMode === 'before-fix'
      ? ['- 依赖已由插件在修复工作区根目录安装，可直接运行构建/测试；不要复制或链接本地 node_modules。']
      : dependencyMode === 'never'
        ? ['- 不要安装依赖，不要运行需要依赖的命令，只做静态修复。']
        : [
            '- 如确需运行构建、测试或类型检查，可在修复工作区根目录根据现有 lockfile 安装依赖（优先 pnpm store/npm cache/yarn cache），不要复制或链接本地 node_modules；',
            '  安装失败时继续静态修复，并说明哪些验证未执行。'
          ];
  const lines = [
    `请使用 gitcode-fix-ai-review-comments skill 处理 GitCode PR ${pr.repo}#${pr.number} 的 AI 检视意见。`,
    `PR 标题：${pr.title || '(未知)'}`,
    `PR 链接：${pr.url || ''}`,
    `会话工作目录（已注册 workspace）：${sessionDir || '(未知)'}`,
    `修复工作区（只允许在这里修改）：${worktree || '(未知)'}`,
    `本地仓库（只读，禁止修改）：${localRepo || '(未知)'}`,
    `PR 源分支：${sourceRepo || pr.headRepo || pr.repo || ''}:${sourceBranch || pr.branch || ''} -> ${pr.base || ''}`,
    ...(localBranch ? [`本地修复分支：${localBranch}`] : []),
    ...(headCommit ? [`修复基于提交：${headCommit}`] : []),
    '',
    '本次用户明确要求【只做本地修改，不提交】：',
    '- 只修改修复工作区内的文件，完成代码修复和必要的本地验证；',
    '- 严禁执行 git commit、git push、创建/更新 PR 或任何 GitCode 远端写操作；',
    '- 严禁回复、解决或关闭 GitCode 上的检视评论；',
    '- 严禁修改本地仓库、分析工作区或其他代码仓库；不要在那些目录执行 checkout/reset/stash/安装依赖；',
    '- 若 skill 步骤要求提交、推送、回复或关闭评论，一律跳过这些步骤，仅保留本地修改；',
    '- 只处理下方“需修改”列表中的意见；如需更多上下文，请查看 PR 或本地代码。',
    '',
    '依赖安装与本地验证：',
    ...dependencyLines,
    '',
    '需要修改的检视意见：'
  ];
  list.forEach((comment, index) => {
    const location = comment.path ? ` @ ${comment.path}${comment.line != null ? `:${comment.line}` : ''}` : '';
    lines.push(`### ${index + 1}. [${comment.id}] ${comment.author || 'AI'}${location}`);
    if (comment.url) lines.push(`链接：${comment.url}`);
    lines.push(String(comment.body || '(空)'), '');
  });
  return lines.join('\n');
}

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
  return from.compare(to) < 0
    ? current.compare(from) >= 0 && current.compare(to) <= 0
    : current.compare(from) >= 0 || current.compare(to) <= 0;
}
