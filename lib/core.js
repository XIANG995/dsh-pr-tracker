/**
 * Pure parsing, classification and prompt helpers for dsh-pr-tracker.
 * No DSH, Node or network dependencies here so this module can be unit tested.
 */

const PR_URL_RE = /https?:\/\/gitcode\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/(?:pull|merge_requests)\/(\d+)/gi;
const PR_CREATE_SEGMENT_RE = /^(?:&\s*)?(?:[A-Za-z_$][\w$]*\s*=\s*)?["']?(?:gitcode|gc)(?:\.exe)?["']?\s+pr\s+create\b/i;

export function parsePrRef(input) {
  const text = String(input ?? '').trim();
  if (!text) return null;
  const urlMatch = text.match(/(?:https?:\/\/)?(?:www\.)?gitcode\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/(?:pull|merge_requests)\/(\d+)/i);
  const shortMatch = text.match(/^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\s*[#!]\s*(\d+)$/);
  const spaceMatch = text.match(/^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\s+(\d+)$/);
  const match = urlMatch || shortMatch || spaceMatch;
  if (!match) return null;
  const [, owner, repoName, num] = match;
  const number = Number(num);
  if (!Number.isSafeInteger(number) || number <= 0) return null;
  const repo = `${owner}/${repoName}`;
  return {
    key: `${repo}#${number}`,
    repo,
    owner,
    repoName,
    number,
    url: `https://gitcode.com/${repo}/pull/${number}`,
  };
}

const PATH_TEMPLATE_PLACEHOLDER_RE = /\{(baseDir|owner|repoName|repo)\}/g;

export function normalizePathTemplates(raw) {
  const list = Array.isArray(raw)
    ? raw
    : (typeof raw === 'string' ? raw.split(/\r?\n/) : []);
  const cleaned = list.map((item) => String(item ?? '').trim()).filter(Boolean);
  return cleaned.length > 0 ? cleaned : ['{baseDir}/{repoName}'];
}

export function expandPathTemplate(template, vars = {}) {
  const source = vars && typeof vars === 'object' ? vars : {};
  const owner = String(source.owner ?? '');
  const repoName = String(source.repoName ?? '');
  return String(template ?? '').replace(PATH_TEMPLATE_PLACEHOLDER_RE, (match, key) => {
    if (key === 'baseDir') return String(source.baseDir ?? '');
    if (key === 'owner') return owner;
    if (key === 'repoName') return repoName;
    if (key === 'repo') return owner ? `${owner}/${repoName}` : repoName;
    return match;
  });
}

export function validatePathTemplate(template) {
  const text = String(template ?? '').trim();
  if (!text) return { valid: false, error: '目录模板不能为空' };
  if (text.includes('..')) return { valid: false, error: '目录模板不能包含 ..' };
  if (/[A-Za-z]:/.test(text)) return { valid: false, error: '目录模板不能包含盘符' };
  if (!text.includes('{baseDir}')) return { valid: false, error: '目录模板必须包含 {baseDir}' };
  if (!/\{(?:repoName|repo)\}/.test(text)) return { valid: false, error: '目录模板必须包含 {repoName} 或 {repo}' };
  const replaced = text.replace(PATH_TEMPLATE_PLACEHOLDER_RE, 'x');
  if (/[{}]/.test(replaced)) return { valid: false, error: '目录模板包含不支持的占位符' };
  return { valid: true, error: '' };
}

function hasPrCreateCommand(command) {
  // Only treat a command as a PR creation when a shell segment actually starts with
  // `gitcode pr create` (or `gc pr create`); scripts that merely contain that text are ignored.
  const segments = String(command ?? '').split(/(?:\r?\n|;|&&|\|\|)/);
  return segments.some((segment) => PR_CREATE_SEGMENT_RE.test(segment.trim()));
}

export function extractPrCreates(commandText, outputText) {
  const command = String(commandText ?? '');
  if (!hasPrCreateCommand(command)) return [];
  const out = String(outputText ?? '');
  const found = new Map();
  for (const match of out.matchAll(PR_URL_RE)) {
    const [, owner, repoName, num] = match;
    const number = Number(num);
    if (!Number.isSafeInteger(number) || number <= 0) continue;
    const repo = `${owner}/${repoName}`;
    const key = `${repo}#${number}`;
    if (found.has(key)) continue;
    found.set(key, {
      key,
      repo,
      owner,
      repoName,
      number,
      url: `https://gitcode.com/${repo}/pull/${number}`,
      title: readFlag(command, '--title') ?? '',
      branch: stripHeadOwner(readFlag(command, '--head') ?? ''),
      base: readFlag(command, '--base') ?? '',
    });
  }
  if (found.size === 0) {
    // Older/newer CLI output may omit the URL; fall back to -R plus a PR number in the output.
    const repoMatch = command.match(/(?:^|\s)(?:-R|--repo)(?:=|\s+)(?:"([^"]+)"|'([^']+)'|([^\s]+))/i);
    const repo = (repoMatch?.[1] ?? repoMatch?.[2] ?? repoMatch?.[3] ?? '').replace(/^https?:\/\/gitcode\.com\//i, '').replace(/\/+$/, '');
    const numberMatch = out.match(/(?:pull|merge_requests)\/(\d+)|\b(?:PR|MR)\s*#?(\d+)\b|pull\s+request\s*#?(\d+)/i);
    const number = findPrNumberInJson(out) || Number(numberMatch?.[1] ?? numberMatch?.[2] ?? numberMatch?.[3] ?? 0);
    if (/^[^/\s]+\/[^/\s]+$/.test(repo) && Number.isSafeInteger(number) && number > 0) {
      const [owner, repoName] = repo.split('/');
      found.set(`${repo}#${number}`, {
        key: `${repo}#${number}`,
        repo,
        owner,
        repoName,
        number,
        url: `https://gitcode.com/${repo}/pull/${number}`,
        title: readFlag(command, '--title') ?? '',
        branch: stripHeadOwner(readFlag(command, '--head') ?? ''),
        base: readFlag(command, '--base') ?? '',
      });
    }
  }
  return [...found.values()];
}

export function parseGitCodeLogin(statusText) {
  const match = String(statusText ?? '').match(/\bLogged\s+in\s+as\s+([A-Za-z0-9_.-]+)\b/i);
  return match?.[1] || '';
}

export function extractOwnedOpenPrs(outputText, repo, login, knownKeys = []) {
  const expectedLogin = String(login ?? '').trim().toLowerCase();
  const [owner = '', repoName = ''] = String(repo ?? '').split('/');
  if (!expectedLogin || !owner || !repoName) return [];
  const parsed = parseJsonLoose(outputText);
  const items = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.data) ? parsed.data : []);
  const known = knownKeys instanceof Set ? knownKeys : new Set(knownKeys || []);
  const found = [];
  for (const raw of items) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const number = Number(firstField(raw, ['number', 'iid', 'prNumber', 'pr_number']));
    if (!Number.isSafeInteger(number) || number <= 0) continue;
    const key = `${owner}/${repoName}#${number}`;
    if (known.has(key)) continue;
    const normalized = normalizePr(raw, `${owner}/${repoName}`, number);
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
      createdAt: String(firstField(raw, ['created_at', 'createdAt', 'createdTime', 'created_time']) ?? ''),
    });
  }
  return found;
}

function findPrNumberInJson(text) {
  const parsed = parseJsonLoose(text);
  if (!parsed || typeof parsed !== 'object') return 0;
  const visit = (value, depth = 0) => {
    if (!value || typeof value !== 'object' || depth > 6) return 0;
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
      if (key in value) {
        const found = visit(value[key], depth + 1);
        if (found) return found;
      }
    }
    return 0;
  };
  return visit(parsed);
}

function readFlag(command, flag) {
  const escaped = flag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`${escaped}(?:=|\\s+)(?:"([^"]*)"|'([^']*)'|([^\\s]+))`, 'i');
  const match = command.match(re);
  return match ? (match[1] ?? match[2] ?? match[3] ?? '') : undefined;
}

function stripHeadOwner(head) {
  if (!head) return '';
  const index = head.indexOf(':');
  return index >= 0 ? head.slice(index + 1) : head;
}

export function parseJsonLoose(text) {
  const raw = String(text ?? '').trim();
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    // GitCode CLI sometimes prints a human line before the JSON payload.
    const firstObj = raw.indexOf('{');
    const firstArr = raw.indexOf('[');
    const starts = [firstObj, firstArr].filter((n) => n >= 0);
    if (starts.length === 0) return null;
    const start = Math.min(...starts);
    const endChar = raw[start] === '{' ? '}' : ']';
    const end = raw.lastIndexOf(endChar);
    if (end <= start) return null;
    try {
      return JSON.parse(raw.slice(start, end + 1));
    } catch {
      return null;
    }
  }
}

export function findArrayWith(value, predicate) {
  if (Array.isArray(value)) {
    if (value.length === 0 || value.some((item) => item && typeof item === 'object' && predicate(item))) return value;
    for (const item of value) {
      const nested = findArrayWith(item, predicate);
      if (nested) return nested;
    }
    return null;
  }
  if (!value || typeof value !== 'object') return null;
  for (const key of ['data', 'items', 'list', 'runs', 'comments', 'records', 'result', 'value', 'content']) {
    if (key in value) {
      const found = findArrayWith(value[key], predicate);
      if (found) return found;
    }
  }
  for (const nested of Object.values(value)) {
    const found = findArrayWith(nested, predicate);
    if (found) return found;
  }
  return null;
}

export function extractPrObject(value) {
  if (!value || typeof value !== 'object') return {};
  if (Array.isArray(value)) {
    return value.find((item) => item && typeof item === 'object' && looksLikePr(item)) ?? value[0] ?? {};
  }
  if (looksLikePr(value)) return value;
  for (const key of ['pr', 'pullRequest', 'pull_request', 'mergeRequest', 'merge_request', 'data', 'result', 'value']) {
    if (key in value) {
      const found = extractPrObject(value[key]);
      if (found && Object.keys(found).length > 0) return found;
    }
  }
  return value;
}

function looksLikePr(obj) {
  return ['title', 'state', 'headRefName', 'head_ref', 'sourceBranch', 'source_branch', 'number', 'iid', 'prNumber', 'pr_number']
    .some((key) => key in obj);
}

function firstField(obj, keys) {
  if (!obj || typeof obj !== 'object') return undefined;
  for (const key of keys) {
    const value = obj[key];
    if (value !== undefined && value !== null && value !== '') return value;
  }
  return undefined;
}

function nestedValue(obj, path) {
  let current = obj;
  for (const key of path.split('.')) {
    if (!current || typeof current !== 'object') return undefined;
    current = current[key];
  }
  return current;
}

function deepFirst(obj, paths) {
  for (const path of paths) {
    const value = nestedValue(obj, path);
    if (value !== undefined && value !== null && value !== '') return value;
  }
  return undefined;
}

export function normalizePrState(raw, obj = {}) {
  const mergedFlag = obj?.merged === true || deepFirst(obj, ['merged_at', 'mergedAt', 'mergedTime']) != null;
  const text = String(raw ?? '').toLowerCase().trim();
  if (mergedFlag || text.includes('merged') || /^merge$/.test(text)) return 'merged';
  if (/(closed|close|rejected|declined|取消|关闭)/.test(text)) return 'closed';
  if (/(open|opened|active|opening|开启|打开)/.test(text)) return 'open';
  return text || 'unknown';
}

export function normalizePr(raw, repo, number) {
  const obj = raw && typeof raw === 'object' ? raw : {};
  const [owner = '', repoName = ''] = String(repo ?? '').split('/');
  const stateRaw = firstField(obj, ['state', 'status', 'prState', 'pr_state', 'stateName', 'state_name', 'merge_status', 'mergeStatus']);
  const title = firstField(obj, ['title', 'name', 'summary']) ?? `PR #${number}`;
  const branch = firstField(obj, ['headRefName', 'head_ref_name', 'head_branch', 'sourceBranch', 'source_branch', 'source_branch_name'])
    ?? deepFirst(obj, ['head.ref', 'head.name', 'head.label', 'sourceBranch.name']) ?? '';
  const base = firstField(obj, ['baseRefName', 'base_ref_name', 'base_branch', 'targetBranch', 'target_branch', 'target_branch_name'])
    ?? deepFirst(obj, ['base.ref', 'base.name', 'base.label', 'targetBranch.name']) ?? '';
  const url = deepFirst(obj, ['htmlUrl', 'html_url', 'webUrl', 'web_url', 'url', 'prUrl', 'pr_url', 'webURL'])
    ?? `https://gitcode.com/${repo}/pull/${number}`;
  const authorRaw = firstField(obj, ['author', 'user', 'creator', 'authorName', 'author_name', 'username']);
  const author = typeof authorRaw === 'string'
    ? authorRaw
    : (firstField(authorRaw, ['login', 'name', 'username', 'nickname']) ?? '');
  const pipelineSource = firstField(obj, ['pipelineStatus', 'pipeline_status', 'ciStatus', 'ci_status', 'checksStatus', 'checks_status', 'pipeline', 'checks']);
  const headSha = deepFirst(obj, ['head.sha', 'headSha', 'head_sha', 'sha']) ?? '';
  const headRepoObj = obj?.head?.repo && typeof obj.head.repo === 'object'
    ? obj.head.repo
    : (obj?.sourceRepo && typeof obj.sourceRepo === 'object'
      ? obj.sourceRepo
      : (obj?.source_repo && typeof obj.source_repo === 'object' ? obj.source_repo : null));
  const headRepoDirect = typeof obj?.head?.repo === 'string' ? obj.head.repo : '';
  let headRepo = String(
    firstField(headRepoObj, ['full_name', 'fullName', 'path_with_namespace', 'name_with_namespace', 'repoPath', 'repo_path'])
      ?? (headRepoDirect || '')
      ?? deepFirst(obj, [
        'head.repo.full_name', 'head.repo.path_with_namespace', 'head.repo.fullName',
        'headRepo.full_name', 'head_repo.full_name', 'sourceRepo.full_name', 'source_repo.full_name',
        'sourceRepo.path_with_namespace', 'source_repo.path_with_namespace',
      ])
      ?? '',
  ).trim();
  const headOwnerRaw = deepFirst(headRepoObj, ['owner.login', 'owner.username', 'owner.name', 'namespace.path'])
    ?? deepFirst(obj, [
      'head.repo.owner.login', 'head.repo.owner.username', 'head.repo.owner.name',
      'head.repo.namespace.path', 'head.owner.login', 'head.owner.username',
      'sourceRepo.owner.login', 'source_repo.owner.login',
    ])
    ?? '';
  let headOwner = String(headOwnerRaw).trim();
  if (headRepo.includes('/')) {
    const [headRepoOwner] = headRepo.split('/');
    headRepo = headRepo.replace(/^\/+|\/+$/g, '');
    headOwner = headRepoOwner;
  } else if (headRepo && headOwner) {
    headRepo = `${headOwner}/${headRepo}`;
  }
  if (!headRepo) {
    headRepo = repo;
    headOwner = owner;
  }
  const headRepoUrlRaw = deepFirst(obj, [
    'head.repo.html_url', 'head.repo.htmlUrl', 'head.repo.web_url', 'head.repo.webUrl',
    'head.repo.clone_url', 'head.repo.cloneUrl', 'head.repo.ssh_url', 'head.repo.sshUrl',
    'headRepo.html_url', 'head_repo.html_url', 'head_repo.clone_url',
    'sourceRepo.html_url', 'source_repo.html_url', 'sourceRepo.clone_url', 'source_repo.clone_url',
  ]) ?? '';
  const headRepoUrl = String(headRepoUrlRaw).trim()
    || (headRepo ? `https://gitcode.com/${headRepo}.git` : '');
  return {
    title: String(title),
    state: normalizePrState(stateRaw, obj),
    branch: String(branch),
    base: String(base),
    author: String(author),
    url: String(url),
    headSha: String(headSha),
    headRepo,
    headOwner,
    headRepoUrl,
    pipelineHint: normalizePipelineHint(pipelineSource),
  };
}

export function worktreeDirName({ repoName, number, kind }) {
  const safeRepo = String(repoName ?? '').replace(/[^A-Za-z0-9_.-]/g, '-').replace(/^-+|-+$/g, '') || 'repo';
  const safeNumber = String(number ?? '').replace(/[^A-Za-z0-9_.-]/g, '') || 'unknown';
  const safeKind = String(kind ?? '').toLowerCase() === 'fix' ? 'fix' : 'analysis';
  return `${safeRepo}-pr${safeNumber}-${safeKind}`;
}

export function fixBranchName({ repoName, number }) {
  const safeRepo = String(repoName ?? '').replace(/[^A-Za-z0-9_.-]/g, '-').replace(/^-+|-+$/g, '') || 'repo';
  const safeNumber = String(number ?? '').replace(/[^A-Za-z0-9_.-]/g, '') || 'unknown';
  return `pr-fix-${safeRepo}-${safeNumber}`;
}

const IGNORED_WORKTREE_SEGMENTS = new Set(['node_modules', 'dist', '.vite', 'coverage', '.turbo', '.next', '.cache']);

function isIgnoredWorktreePath(value) {
  const text = String(value ?? '').replace(/\\/g, '/').replace(/^"|"$/g, '').trim();
  if (!text) return true;
  return text.split('/').some((segment) => IGNORED_WORKTREE_SEGMENTS.has(segment.toLowerCase()));
}

export function filterWorktreeStatus(statusText) {
  const kept = [];
  for (const line of String(statusText ?? '').split(/\r?\n/)) {
    if (!line.trim()) continue;
    const body = line.slice(3).trim().replace(/^"|"$/g, '');
    const paths = body.includes(' -> ') ? body.split(' -> ') : [body];
    if (paths.every((item) => isIgnoredWorktreePath(item))) continue;
    kept.push(line);
  }
  return kept;
}

export function normalizePipelineHint(value) {
  if (!value) return '';
  let text = '';
  if (typeof value === 'string') text = value;
  else if (typeof value === 'object') {
    text = String(firstField(value, ['status', 'state', 'conclusion', 'result']) ?? '');
    if (typeof value.total === 'number' && typeof value.failed === 'number' && value.failed > 0) text = 'failed';
  }
  const lower = text.toLowerCase();
  if (!lower) return '';
  if (/(fail|error|red|失败)/.test(lower)) return 'failed';
  if (/(cancel|取消)/.test(lower)) return 'canceled';
  if (/(run|pending|progress|wait|queue|running|进行中)/.test(lower)) return 'running';
  if (/(success|pass|green|成功|通过)/.test(lower)) return 'success';
  if (/(skip|ignore)/.test(lower)) return 'skipped';
  return '';
}

function classifyRunStatus(raw) {
  const text = String(raw ?? '').toLowerCase().trim();
  if (!text) return 'unknown';
  if (/(cancel|abort)/.test(text)) return 'canceled';
  if (/(fail|error|timed?_?out|red|reject)/.test(text)) return 'failed';
  if (/(run|pending|progress|wait|queue|suspend|pause|created|starting)/.test(text)) return 'running';
  if (/(success|succeed|pass|green|ok)/.test(text)) return 'success';
  if (/(skip|ignore)/.test(text)) return 'skipped';
  if (text === 'completed' || text === 'complete' || text === 'done') return 'completed';
  return 'unknown';
}

function classifyConclusion(raw) {
  const text = String(raw ?? '').toLowerCase();
  if (!text) return '';
  if (/(fail|error|timeout|timed_out)/.test(text)) return 'failed';
  if (/(cancel)/.test(text)) return 'canceled';
  if (/(skip|ignore|neutral)/.test(text)) return 'skipped';
  if (/(success|pass)/.test(text)) return 'success';
  return '';
}

export function normalizeRun(raw, repo) {
  const obj = raw && typeof raw === 'object' ? raw : {};
  const idRaw = firstField(obj, ['id', 'runId', 'run_id', 'pipelineId', 'pipeline_id', 'workflowRunId', 'workflow_run_id', 'number']);
  const id = idRaw === undefined ? '' : String(idRaw);
  const runNumberRaw = firstField(obj, ['run_number', 'runNumber', 'number']);
  const runNumber = runNumberRaw === undefined ? '' : String(runNumberRaw);
  const name = String(firstField(obj, ['name', 'workflowName', 'workflow_name', 'title', 'displayName', 'display_name', 'workflow'])
    ?? (id ? `run ${id}` : '流水线'));
  const rawStatus = firstField(obj, ['status', 'state', 'runStatus', 'run_status', 'result', 'conclusion', 'conclusion_status']);
  const conclusion = firstField(obj, ['conclusion', 'conclusion_status', 'result', 'status']);
  let status = classifyRunStatus(rawStatus);
  if (status === 'completed') status = classifyConclusion(conclusion) || 'success';
  const providedUrl = deepFirst(obj, ['htmlUrl', 'html_url', 'webUrl', 'web_url', 'url', 'runUrl', 'run_url']) ?? '';
  // GitCode Actions web URL: https://gitcode.com/{owner}/{repo}/actions/runs/{workflow_run_id}
  const url = providedUrl || (id && /^[^/\s]+\/[^/\s]+$/.test(String(repo ?? ''))
    ? `https://gitcode.com/${repo}/actions/runs/${id}`
    : '');
  const createdAt = normalizeTime(deepFirst(obj, ['createdAt', 'created_at', 'createdTime', 'created_time', 'startTime', 'start_time', 'triggerTime']) ?? '');
  const updatedAt = normalizeTime(deepFirst(obj, ['updatedAt', 'updated_at', 'endTime', 'end_time', 'finishedAt', 'finished_at']) ?? '');
  const event = firstField(obj, ['event', 'trigger', 'triggerEvent', 'eventName']) ?? '';
  const branch = firstField(obj, ['branch', 'head_branch', 'head_ref', 'headRefName', 'ref', 'refName', 'ref_name']) ?? '';
  const headSha = firstField(obj, ['head_sha', 'headSha', 'commit_sha', 'commitSha', 'sha']) ?? deepFirst(obj, ['head.sha', 'commit.id']) ?? '';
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
    headSha: String(headSha),
  };
}

function normalizeTime(value) {
  if (value === undefined || value === null || value === '') return '';
  if (typeof value === 'number' && Number.isFinite(value)) {
    const ms = value >= 1e12 ? value : value >= 1e9 ? value * 1000 : value;
    const date = new Date(ms);
    return Number.isNaN(date.getTime()) ? String(value) : date.toISOString();
  }
  const text = String(value).trim();
  if (/^\d{10,13}$/.test(text)) {
    const num = Number(text);
    const ms = text.length >= 13 ? num : num * 1000;
    const date = new Date(ms);
    return Number.isNaN(date.getTime()) ? text : date.toISOString();
  }
  return text;
}

export function summarizePipeline(runs, hint = '') {
  const list = Array.isArray(runs) ? runs : [];
  if (!list.length) return hint || 'none';
  const statuses = list.map((run) => run.status);
  if (statuses.some((s) => s === 'failed')) return 'failed';
  if (statuses.some((s) => s === 'running')) return 'running';
  if (statuses.some((s) => s === 'canceled')) return 'canceled';
  if (statuses.some((s) => s === 'unknown')) return 'unknown';
  if (statuses.every((s) => s === 'skipped')) return 'skipped';
  if (statuses.some((s) => s === 'success')) return 'success';
  return 'none';
}

// PR 的流水线状态只反映当前 head 提交；历史提交的失败任务仅保留在流水线记录里。
export function summarizePipelineForHead(runs, headSha = '', hint = '') {
  const list = Array.isArray(runs) ? runs : [];
  const head = String(headSha || '').trim();
  if (!head) return summarizePipeline(list, hint);
  const withSha = list.filter((run) => String(run?.headSha ?? run?.head_sha ?? run?.sha ?? '').trim());
  if (withSha.length === 0) return summarizePipeline(list, hint);
  const current = withSha.filter((run) => String(run?.headSha ?? run?.head_sha ?? run?.sha ?? '').trim() === head);
  if (current.length === 0) return hint || 'none';
  return summarizePipeline(current, hint);
}

function hashString(input) {
  let hash = 5381;
  for (let i = 0; i < input.length; i += 1) hash = ((hash << 5) + hash + input.charCodeAt(i)) >>> 0;
  return hash.toString(16);
}

export function aiCommentsFingerprint(comments) {
  const list = (Array.isArray(comments) ? comments : [])
    .filter((comment) => comment && isReviewComment(comment) && !comment.resolved)
    .map((comment) => ({
      id: String(comment.id ?? ''),
      body: String(comment.body ?? ''),
      path: String(comment.path ?? ''),
      line: comment.line ?? '',
      updatedAt: String(comment.updatedAt ?? comment.createdAt ?? ''),
    }));
  return hashString(JSON.stringify(list));
}

export function assistantTextFromRecords(records) {
  // SessionWaitValue.output.records is newest-first; return the newest assistant
  // message that carries visible text, preferring the final response.
  for (const record of Array.isArray(records) ? records : []) {
    const event = record?.event ?? record;
    if (!event || event.type !== 'assistant/message') continue;
    const content = event.data?.message?.content ?? event.data?.content;
    if (Array.isArray(content)) {
      const text = content
        .filter((block) => block && block.type === 'text' && typeof block.text === 'string')
        .map((block) => block.text)
        .join('\n')
        .trim();
      if (text) return text;
    } else if (typeof content === 'string' && content.trim()) {
      return content.trim();
    }
  }
  return '';
}

export function parseAnalysisJson(text) {
  const raw = String(text ?? '').trim();
  if (!raw) return null;
  const candidates = [raw];
  for (const match of raw.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)) {
    candidates.unshift(match[1].trim());
  }
  for (const candidate of candidates) {
    let parsed = null;
    try {
      parsed = JSON.parse(candidate);
    } catch {
      parsed = parseJsonLoose(candidate);
    }
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      && (Array.isArray(parsed.items) || Array.isArray(parsed.comments) || typeof parsed.summary === 'string')) {
      return parsed;
    }
  }
  return null;
}

export function extractAnalysisFromRecords(records) {
  for (const record of Array.isArray(records) ? records : []) {
    const event = record?.event ?? record;
    if (!event || event.type !== 'assistant/message') continue;
    const content = event.data?.message?.content ?? event.data?.content;
    const texts = Array.isArray(content)
      ? content.filter((block) => block && block.type === 'text' && typeof block.text === 'string').map((block) => block.text)
      : (typeof content === 'string' ? [content] : []);
    for (const text of texts) {
      const parsed = parseAnalysisJson(text);
      if (parsed) return parsed;
    }
  }
  return null;
}

function normalizeVerdict(value) {
  const text = String(value ?? '').trim().toLowerCase();
  if (/^(?:needs[-_\s]?fix|needsfix|fix|must[-_\s]?fix|需修改|需修复|需要修复|待修复)$/.test(text)) return 'needs-fix';
  if (/^(?:no[-_\s]?fix|no[-_\s]?need|ignore|ignored|none|skip|无需修复|不用修复|不需要修复|无需修改|忽略|已解决)$/.test(text)) return 'no-fix';
  if (/^(?:uncertain|unknown|unsure|need[-_\s]?info|待确认|不确定|无法判断)$/.test(text)) return 'uncertain';
  if (/needs?[-_\s]?fix|需修复|需修改|需要修复/.test(text)) return 'needs-fix';
  if (/no[-_\s]?fix|无需|忽略/.test(text)) return 'no-fix';
  return 'uncertain';
}

export function normalizeAnalysis(raw, comments) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const rawItems = Array.isArray(source.items)
    ? source.items
    : (Array.isArray(source.comments) ? source.comments : []);
  const byId = new Map();
  for (const item of rawItems) {
    if (!item || typeof item !== 'object') continue;
    const id = String(item.commentId ?? item.comment_id ?? item.id ?? '');
    if (!id || byId.has(id)) continue;
    byId.set(id, {
      commentId: id,
      verdict: normalizeVerdict(item.verdict ?? item.decision ?? item.result),
      reason: String(item.reason ?? item.explanation ?? ''),
      suggestion: String(item.suggestion ?? item.fix ?? ''),
    });
  }
  const unresolved = (Array.isArray(comments) ? comments : [])
    .filter((comment) => comment && isReviewComment(comment) && !comment.resolved);
  const items = unresolved.map((comment) => {
    const found = byId.get(String(comment.id));
    return found ?? {
      commentId: String(comment.id),
      verdict: 'uncertain',
      reason: 'Agent 未返回该意见的判定',
      suggestion: '',
    };
  });
  return {
    summary: String(source.summary ?? source.overview ?? ''),
    items,
  };
}

export function syncAnalysisDecisions(comments, items) {
  const byId = new Map((Array.isArray(items) ? items : []).map((item) => [String(item?.commentId ?? ''), item]));
  let changed = false;
  for (const comment of Array.isArray(comments) ? comments : []) {
    if (!comment) continue;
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
    const next = item.verdict === 'needs-fix' ? 'needs-fix' : 'ignored';
    if (comment.decision !== next) {
      comment.decision = next;
      changed = true;
    }
  }
  return changed;
}

export function buildAnalysisPrompt({ pr, comments, repoPath, cwd, sourceCommit, workspaceDir, analysisWorktreeDir }) {
  const list = (Array.isArray(comments) ? comments : [])
    .filter((comment) => comment && isReviewComment(comment) && !comment.resolved)
    .map((comment) => ({
      commentId: String(comment.id ?? ''),
      author: comment.author || '',
      type: comment.type || '',
      path: comment.path || '',
      line: comment.line ?? null,
      severity: comment.severity || '',
      body: comment.body || '',
      suggestion: comment.suggestion || '',
      url: comment.url || '',
    }));
  const commit = String(sourceCommit || pr?.headSha || '').trim();
  const worktree = String(analysisWorktreeDir || repoPath || cwd || '').trim();
  const sessionDir = String(workspaceDir || cwd || '').trim();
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
    JSON.stringify(list, null, 2),
  ].join('\n');
}

// 分类规则与 .agents/skills/gitcode-fix-ai-review-comments/scripts/fetch_review_comments.py 保持一致
const DISCUSSION_MARKERS = [
  '是否应该', '为什么不', '能否考虑', '能不能', '建议改为', '考虑使用',
  '建议使用', '请考虑', '请说明', '请解释', 'could you', 'why not',
  'consider using', 'should we',
];

const FIX_MARKERS = [
  '**建议**', 'suggested fix:', '建议：', '修复方案：', '改为', '替换为',
  '改为使用', '用 ... 替换', 'try-with-resources', 'ConcurrentHashMap',
  'DateTimeFormatter', 'rollbackFor', 'exposeProxy',
];

function parseSeverity(body) {
  const text = String(body ?? '');
  if (text.includes('🔴') || text.includes('High Priority')) return 'High';
  if (text.includes('🟡') || text.includes('Medium Priority')) return 'Medium';
  if (text.includes('🟢') || text.includes('Low Priority')) return 'Low';
  return '';
}

function parseSuggestion(body) {
  const match = String(body ?? '').match(/```suggestion\s*\r?\n([\s\S]*?)\r?\n```/);
  return match ? match[1].trim() : '';
}

function parseFileFromBody(body) {
  const text = String(body ?? '');
  const backtick = text.match(/`([\w./-]+\.\w+)`/);
  if (backtick) return backtick[1];
  const plain = text.match(/[\w./-]+\.\w+/);
  return plain ? plain[0] : '';
}

function parsePathFromReply(obj) {
  const replies = Array.isArray(obj?.reply)
    ? obj.reply
    : (Array.isArray(obj?.replies) ? obj.replies : []);
  const texts = replies.map((reply) => {
    if (typeof reply === 'string') return reply;
    return String(reply?.body ?? reply?.content ?? reply?.note ?? '');
  });
  if (obj && typeof obj === 'object' && typeof obj.body === 'string') texts.push(obj.body);
  for (const text of texts) {
    const match = String(text || '').match(/[?&](?:filePath|file_path)=([^&#\s)"']+)/i);
    if (!match) continue;
    let value = match[1];
    try {
      value = decodeURIComponent(value);
    } catch {
      // keep raw value
    }
    value = value.replace(/\\/g, '/').trim();
    if (value) return value;
  }
  return '';
}

function parseLineFromBody(body) {
  const text = String(body ?? '');
  const range = text.match(/第\s*(\d+)\s*[\-~到,\s]/);
  if (range) return Number(range[1]);
  const single = text.match(/第\s*(\d+)\s*行/);
  return single ? Number(single[1]) : null;
}

function isDiscussionOnly(body, severity, suggestion) {
  const text = String(body ?? '');
  if (DISCUSSION_MARKERS.some((marker) => text.includes(marker))) return true;
  if (!severity) return true;
  if (!suggestion) {
    if (FIX_MARKERS.some((marker) => text.includes(marker))) return false;
    return true;
  }
  return false;
}

export function isAiComment(raw, comment) {
  const author = String(comment?.author ?? '');
  // openLiBingCI 是流水线 CI bot，不是 AI 检视账号
  if (/^openlibingci$/i.test(author)) return false;
  if (raw && typeof raw === 'object') {
    const flags = [
      raw.isAi, raw.is_ai, raw.ai, raw.aiGenerated, raw.ai_generated,
      raw.bot, raw.isBot, raw.is_bot,
      raw.author?.is_ai, raw.author?.isBot, raw.author?.bot,
      raw.user?.is_ai, raw.user?.isBot, raw.user?.bot,
    ];
    if (flags.some((value) => value === true || value === 'true' || value === 1)) return true;
  }
  const type = String(comment?.type ?? '');
  if (/ai[-_]?(?:review|checker|assistant|code|bot)|review[-_]?(?:bot|ai)|copilot|claude|deepseek|codex|qwen|gpt|chatgpt|gemini|通义|灵码|盘古|助手/i.test(author)) return true;
  if (/(?:^|[\s._-])(?:ai|bot|robot)(?:[\s._-]|$)/i.test(author)) return true;
  if (/(ai|bot|自动)/i.test(type) && !/(human|user)/i.test(type)) return true;
  return false;
}

function normalizedBody(body) {
  return String(body ?? '').replace(/\r\n?/g, '\n').trim();
}

function isNoIssueBody(body) {
  const text = normalizedBody(body);
  if (!text) return false;
  const hasClear = /✅\s*未发现(?:任何|明显|潜在|需要?修复的)?(?:问题|缺陷|风险)/.test(text)
    || /(?:^|\n)\s*#{0,6}\s*未发现(?:任何|明显|潜在|需要?修复的)?(?:问题|缺陷|风险)\s*$/m.test(text)
    || /(?:^|\n)\s*#{0,6}\s*(?:没有|无)(?:发现)?(?:任何|明显)?(?:问题|缺陷|风险)\s*$/m.test(text)
    || /\bno\s+(?:issues?|problems?|findings?|bugs?)\s+(?:found|detected|identified)\b/i.test(text)
    || /(?:^|\n)\s*LGTM\s*$/i.test(text)
    || /\bLooks good to me\b/i.test(text);
  if (!hasClear) return false;
  // 如果同一评论里还有明确的缺陷/建议，不按“未发现问题”处理
  return !/(🔴|🟡|🟢|🔵|🟠|High Priority|Medium Priority|Low Priority|\bP[0-3]\b|建议|修复|改为|缺陷)/.test(text);
}

function isMetaAiComment(body) {
  const text = normalizedBody(body);
  if (!text) return true;
  if (/(?:^|\n)\s*(?:>\s*)*(?:#{1,6}\s*)?变更摘要(?:\s|$)/m.test(text)) return true;
  if (/(?:^|\n)\s*(?:>\s*)*(?:#{1,6}\s*)?代码审查(?:\s|$)/m.test(text)
    && /(?:审查结论|发现汇总|共报告|审查通过|发现汇总|Review Guide)/.test(text)) return true;
  if (/(?:^|\n)\s*(?:>\s*)*(?:#{1,6}\s*)?Review Guide\b/im.test(text)) return true;
  if (/^\s*\/\s*(?:lgtm|approve|merge)\s*$/i.test(text)) return true;
  return false;
}

// 真正的检视意见：AI 账号发出且不是变更摘要、审查汇总、Review Guide、/lgtm 或“未发现问题”这类状态评论。
export function isReviewComment(comment) {
  if (!comment || !comment.isAi) return false;
  const body = normalizedBody(comment.body);
  if (!body) return false;
  if (isNoIssueBody(body) || isMetaAiComment(body)) return false;
  if (String(comment.type ?? '') === 'diff_comment') return true;
  // PR 级评论只保留看起来是具体检视意见的内容
  return /(🔴|🟡|🟢|🔵|🟠|High Priority|Medium Priority|Low Priority|\bP[0-3]\b|问题|建议|修复|改为|缺陷|风险|bug|issue|fix|should|must)/i.test(body);
}

export function isActionable(comment) {
  if (comment?.resolved === true) return false;
  // 技能脚本只把 diff_comment 视为可修复的检视意见，普通 pr_comment 汇总/讨论不自动修复
  if (String(comment?.type ?? '') !== 'diff_comment') return false;
  const body = String(comment?.body ?? '').trim();
  const line = comment?.line;
  if (!body) return false;
  if (isNoIssueBody(body) || isMetaAiComment(body)) return false;
  const hasPath = Boolean(comment?.path);
  const hasLine = line !== null && line !== undefined && line !== '';
  if (!hasPath || !hasLine) return false;
  const severity = comment?.severity ?? parseSeverity(body);
  const suggestion = comment?.suggestion ?? parseSuggestion(body);
  if (isDiscussionOnly(body, severity, suggestion)) return false;
  return true;
}

export function normalizeComment(raw, repo, number, index = 0) {
  const obj = raw && typeof raw === 'object' ? raw : {};
  const rawId = deepFirst(obj, ['id', 'commentId', 'comment_id', 'noteId', 'note_id', 'uuid', 'discussionId', 'discussion_id']);
  const authorRaw = firstField(obj, ['author', 'user', 'creator', 'authorName', 'author_name', 'createdBy']);
  const author = typeof authorRaw === 'string'
    ? authorRaw
    : (firstField(authorRaw, ['login', 'username', 'name', 'nickname']) ?? '');
  const bodyRaw = deepFirst(obj, ['body', 'content', 'note', 'text', 'message', 'comment']);
  const body = typeof bodyRaw === 'string' ? bodyRaw : (bodyRaw ? JSON.stringify(bodyRaw) : '');
  const pathRaw = deepFirst(obj, ['path', 'filePath', 'file_path', 'newPath', 'new_path', 'file', 'diff_file', 'diff_path', 'diff_file_path', 'position.newPath', 'position.new_path', 'position.file', 'position.path', 'position.oldPath', 'position.old_path', 'diff_position.file', 'diff_position.path', 'diff_position.new_path', 'diff_position.old_path']);
  const path = pathRaw ? String(pathRaw) : (parsePathFromReply(obj) || parseFileFromBody(body));
  const lineRaw = deepFirst(obj, ['line', 'newLine', 'new_line', 'lineNumber', 'line_number', 'position.newLine', 'position.new_line', 'position.line', 'position.lineNumber', 'position.line_number', 'position.position', 'diff_position.start_new_line', 'diff_position.end_new_line', 'diff_position.start_line', 'diff_position.end_line', 'diff_position.new_line', 'diff_position.line']);
  const line = lineRaw === undefined || lineRaw === null || lineRaw === ''
    ? parseLineFromBody(body)
    : (Number.isFinite(Number(lineRaw)) ? Number(lineRaw) : String(lineRaw));
  const createdAt = deepFirst(obj, ['createdAt', 'created_at', 'createdTime', 'created_time', 'created', 'date', 'time']) ?? '';
  const url = deepFirst(obj, ['htmlUrl', 'html_url', 'webUrl', 'web_url', 'url', 'link']) ?? '';
  const type = firstField(obj, ['type', 'commentType', 'comment_type', 'kind', 'noteable_type', 'reviewType', 'review_type']) ?? '';
  const resolved = obj.resolved === true;
  const severity = parseSeverity(body);
  const suggestion = parseSuggestion(body);
  const discussionOnly = isDiscussionOnly(body, severity, suggestion);
  const id = rawId !== undefined && rawId !== null && rawId !== ''
    ? String(rawId)
    : hashString(`${author}|${createdAt}|${path ?? ''}|${body.slice(0, 200)}|${index}`);
  const comment = {
    id,
    author: String(author),
    body,
    path,
    line,
    createdAt: String(createdAt),
    url: String(url),
    type: String(type),
    resolved,
    severity,
    suggestion,
    discussionOnly,
    isAi: false,
    isReview: false,
    decision: 'ignored',
    isNew: false,
    fileUrl: String(deepFirst(obj, ['fileUrl', 'file_url']) ?? ''),
  };
  comment.isAi = isAiComment(obj, comment);
  comment.isReview = isReviewComment(comment);
  comment.decision = comment.isAi && comment.isReview && isActionable(comment) ? 'needs-fix' : 'ignored';
  return comment;
}

function normalizeChangedFile(item) {
  if (!item || typeof item !== 'object') return null;
  const pathRaw = firstField(item, ['filename', 'new_path', 'path', 'file', 'old_path']);
  const oldPath = firstField(item, ['old_path', 'oldPath']);
  let diff = '';
  const patch = item.patch;
  if (typeof patch === 'string') diff = patch;
  else if (patch && typeof patch === 'object') diff = firstField(patch, ['diff', 'patch', 'content']) ?? '';
  if (!diff) diff = firstField(item, ['diff', 'patch', 'content']) ?? '';
  const path = pathRaw ? String(pathRaw).replace(/\\/g, '/') : '';
  if (!path) return null;
  return {
    path,
    oldPath: oldPath ? String(oldPath).replace(/\\/g, '/') : '',
    diff: String(diff),
    sha: String(firstField(item, ['sha', 'head_sha', 'commit_sha']) ?? ''),
    blobUrl: String(firstField(item, ['blob_url', 'blobUrl', 'html_url', 'web_url']) ?? ''),
  };
}

function diffLineRanges(diff) {
  const ranges = [];
  for (const line of String(diff || '').split(/\r?\n/)) {
    const match = /^@@\s*-\d+(?:,\d+)?\s+\+(\d+)(?:,(\d+))?\s*@@/.exec(line);
    if (!match) continue;
    const start = Number(match[1]);
    const count = match[2] === undefined ? 1 : Number(match[2]);
    ranges.push({ start, end: start + Math.max(count, 1) - 1 });
  }
  return ranges;
}

function fileContainsLine(file, line) {
  return diffLineRanges(file.diff).some((range) => line >= range.start && line <= range.end);
}

function pickFileForComment(comment, files) {
  const line = Number(comment?.line);
  const hasLine = Number.isFinite(line);
  const lowerPath = String(comment?.path || '').replace(/\\/g, '/').toLowerCase();
  if (lowerPath) {
    const exact = files.filter((file) => file.path.toLowerCase() === lowerPath || file.oldPath.toLowerCase() === lowerPath);
    if (exact.length > 0) return exact.find((file) => !hasLine || fileContainsLine(file, line)) || exact[0];
    const suffix = files.filter((file) => file.path.toLowerCase().endsWith(`/${lowerPath}`) || file.oldPath.toLowerCase().endsWith(`/${lowerPath}`));
    if (suffix.length > 0) return suffix.find((file) => !hasLine || fileContainsLine(file, line)) || suffix[0];
  }
  const body = String(comment?.body || '').toLowerCase();
  const byBase = files.filter((file) => {
    const base = file.path.split('/').pop().toLowerCase();
    return base && body.includes(base);
  });
  if (byBase.length > 0) return byBase.find((file) => !hasLine || fileContainsLine(file, line)) || byBase[0];
  const snippets = [...String(comment?.body || '').matchAll(/`([^`]{6,300})`/g)].map((match) => match[1]);
  if (snippets.length > 0) {
    const bySnippet = files.filter((file) => snippets.some((snippet) => file.diff.includes(snippet)));
    if (bySnippet.length > 0) return bySnippet.find((file) => !hasLine || fileContainsLine(file, line)) || bySnippet[0];
  }
  if (hasLine) {
    const byLine = files.filter((file) => fileContainsLine(file, line));
    if (byLine.length > 0) return byLine[0];
  }
  return null;
}

export function attachFileLinks(comments, files, options = {}) {
  const list = Array.isArray(comments) ? comments : [];
  const changedFiles = (Array.isArray(files) ? files : []).map(normalizeChangedFile).filter(Boolean);
  const repo = String(options.repo || '').replace(/^\/+|\/+$/g, '');
  const fallbackSha = String(options.headSha || '');
  const prNumber = String(options.number ?? options.prNumber ?? '').replace(/[^\d]/g, '');
  for (const comment of list) {
    if (!comment || !comment.isAi || !comment.isReview) continue;
    const file = pickFileForComment(comment, changedFiles);
    if (file) {
      if (!comment.path || !comment.path.includes('/')) comment.path = file.path;
    }
    const line = Number(comment.line);
    const hasLine = Number.isFinite(line);
    const sha = fallbackSha || (file && file.sha) || '';
    const pathText = String(comment.path || (file && file.path) || '').replace(/\\/g, '/');
    let baseUrl = '';
    if (repo && prNumber && pathText && (file || pathText.includes('/'))) {
      const encoded = encodeURIComponent(encodeURIComponent(pathText));
      baseUrl = `https://gitcode.com/${repo}/pull/${prNumber}/diffs?file=${encoded}&version=1&expired=false`;
      comment.fileUrl = baseUrl;
      continue;
    }
    baseUrl = file && file.blobUrl ? file.blobUrl : '';
    if (!baseUrl && sha && repo && pathText && (file || pathText.includes('/'))) {
      const encoded = pathText.split('/').map((part) => encodeURIComponent(part)).join('/');
      baseUrl = `https://gitcode.com/${repo}/blob/${sha}/${encoded}`;
    }
    if (baseUrl) comment.fileUrl = hasLine ? `${baseUrl}#L${line}` : baseUrl;
  }
  return list;
}

export function needsFixComments(pr) {
  return (Array.isArray(pr?.comments) ? pr.comments : [])
    .filter((comment) => comment && comment.isAi && comment.isReview && !comment.resolved && comment.decision === 'needs-fix');
}

export function isPrMergeable(pr) {
  if (!pr || pr.state !== 'open') return false;
  const pipelineStatus = pr.pipeline?.status || pr.pipelineHint || 'none';
  if (pipelineStatus !== 'success') return false;
  if (pr.pipeline?.error) return false;
  if (!pr.commentsPulledAt || pr.commentsError) return false;
  const reviews = (Array.isArray(pr.comments) ? pr.comments : [])
    .filter((comment) => comment && comment.isReview);
  return reviews.every((comment) => comment.resolved === true);
}

export function pipelineNotificationFingerprint(pr) {
  const runs = Array.isArray(pr?.pipeline?.runs) ? pr.pipeline.runs : [];
  const failed = runs
    .filter((run) => run && run.status === 'failed')
    .map((run) => [String(run.id ?? ''), String(run.runNumber ?? ''), String(run.name ?? ''), String(run.url ?? '')].join('|'))
    .sort();
  return hashString(JSON.stringify({
    key: String(pr?.key ?? `${pr?.repo ?? ''}#${pr?.number ?? ''}`),
    status: String(pr?.pipeline?.status ?? ''),
    failed,
  }));
}

export function reviewNotificationFingerprint(pr) {
  const comments = needsFixComments(pr)
    .map((comment) => [
      String(comment.id ?? ''),
      String(comment.body ?? ''),
      String(comment.path ?? ''),
      String(comment.line ?? ''),
      String(comment.fileUrl ?? ''),
    ].join('|'))
    .sort();
  const analysis = pr?.analysis && typeof pr.analysis === 'object' ? pr.analysis : {};
  return hashString(JSON.stringify({
    key: String(pr?.key ?? `${pr?.repo ?? ''}#${pr?.number ?? ''}`),
    analysis: String(analysis.fingerprint ?? ''),
    comments,
  }));
}

function clampCardLimit(value, fallback = 5) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(20, Math.max(1, Math.round(number)));
}

function cardText(value, maxLength = 240) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  if (!text) return '';
  return text.length > maxLength ? `${text.slice(0, maxLength)}…` : text;
}

function cardUrl(value) {
  const text = String(value ?? '').trim();
  return /^https?:\/\//i.test(text) ? text.replace(/\s+/g, '') : '';
}

function cardLink(label, url) {
  const text = cardText(label, 120) || '链接';
  const safeUrl = cardUrl(url);
  return safeUrl ? `[${text.replace(/[\[\]]/g, '')}](${safeUrl})` : text;
}

function cardFooter(pr, elements) {
  const url = cardUrl(pr?.url);
  if (url) {
    elements.push({
      tag: 'action',
      actions: [{ tag: 'button', text: { tag: 'plain_text', content: '打开 PR' }, type: 'primary', url }],
    });
  }
  return elements;
}

export function buildPipelineFeishuCard(pr, options = {}) {
  const maxItems = clampCardLimit(options.maxItems);
  const runs = Array.isArray(pr?.pipeline?.runs) ? pr.pipeline.runs : [];
  const failed = runs.filter((run) => run && run.status === 'failed');
  const title = `PR #${pr?.number ?? ''} 流水线失败`;
  const lines = [
    `**仓库：** ${cardText(pr?.repo, 120) || '—'}`,
    `**PR：** ${cardLink(`#${pr?.number ?? ''} ${pr?.title || ''}`, pr?.url)}`,
    `**分支：** ${cardText(pr?.branch, 120) || '—'} → ${cardText(pr?.base, 120) || '—'}`,
  ];
  if (pr?.author) lines.push(`**作者：** ${cardText(pr.author, 80)}`);
  lines.push('', `**流水线状态：** 失败（共 ${runs.length} 个任务，失败 ${failed.length} 个）`);
  if (failed.length > 0) {
    lines.push('', '**失败的任务：**');
    failed.slice(0, maxItems).forEach((run, index) => {
      const label = `#${run.runNumber || run.id || index + 1} ${run.name || '流水线'}`;
      lines.push(`${index + 1}. ${cardLink(label, run.url)}`);
    });
    if (failed.length > maxItems) lines.push(`还有 ${failed.length - maxItems} 个失败任务，请打开 PR 查看。`);
  } else {
    lines.push('', '未返回具体任务信息，请打开 PR 查看。');
  }
  const elements = cardFooter(pr, [{ tag: 'div', text: { tag: 'lark_md', content: lines.join('\n') } }]);
  return {
    config: { wide_screen_mode: true },
    header: { title: { tag: 'plain_text', content: title }, template: 'red' },
    elements,
  };
}

export function buildReviewFeishuCard(pr, options = {}) {
  const maxItems = clampCardLimit(options.maxItems);
  const comments = needsFixComments(pr);
  const analysis = pr?.analysis && typeof pr.analysis === 'object' ? pr.analysis : {};
  const byId = new Map((Array.isArray(analysis.items) ? analysis.items : [])
    .map((item) => [String(item?.commentId ?? ''), item]));
  const title = `PR #${pr?.number ?? ''} 检视意见：${comments.length} 条需修改`;
  const lines = [
    `**仓库：** ${cardText(pr?.repo, 120) || '—'}`,
    `**PR：** ${cardLink(`#${pr?.number ?? ''} ${pr?.title || ''}`, pr?.url)}`,
    `**分支：** ${cardText(pr?.branch, 120) || '—'} → ${cardText(pr?.base, 120) || '—'}`,
  ];
  if (pr?.author) lines.push(`**作者：** ${cardText(pr.author, 80)}`);
  if (analysis.summary) lines.push('', `**总体结论：** ${cardText(analysis.summary, 400)}`);
  lines.push('', `**需修改的检视意见（${comments.length} 条）：**`);
  comments.slice(0, maxItems).forEach((comment, index) => {
    const item = byId.get(String(comment.id));
    const pathText = cardText(comment.path, 160);
    const lineText = comment.line !== null && comment.line !== undefined && comment.line !== '' ? `:${comment.line}` : '';
    const locationText = pathText ? cardLink(`${pathText}${lineText}`, comment.fileUrl) : '未定位文件';
    const commentUrl = cardUrl(comment.url);
    const commentLink = commentUrl ? ` ${cardLink('查看评论', commentUrl)}` : '';
    lines.push(`${index + 1}. ${locationText}${commentLink}`);
    const suggestion = cardText(item?.suggestion || comment.suggestion || item?.reason || comment.body, 220);
    if (suggestion) lines.push(`   建议：${suggestion}`);
  });
  if (comments.length > maxItems) lines.push('', `还有 ${comments.length - maxItems} 条需修改意见，请打开 PR 查看。`);
  const elements = cardFooter(pr, [{ tag: 'div', text: { tag: 'lark_md', content: lines.join('\n') } }]);
  return {
    config: { wide_screen_mode: true },
    header: { title: { tag: 'plain_text', content: title }, template: 'orange' },
    elements,
  };
}

export function extractFeishuUserId(value) {
  const raw = typeof value === 'string' ? parseJsonLoose(value) : value;
  if (!raw || typeof raw !== 'object') return '';
  const users = [raw?.identities?.user, raw?.data?.identities?.user, raw?.data?.user, raw?.user];
  for (const user of users) {
    const id = user?.openId ?? user?.open_id ?? user?.openid;
    if (typeof id === 'string' && id.trim()) return id.trim();
  }
  const direct = raw?.openId ?? raw?.open_id ?? raw?.data?.openId ?? raw?.data?.open_id;
  return typeof direct === 'string' ? direct.trim() : '';
}

export function buildLarkSendArgs({ userId, identity = 'bot', card, idempotencyKey = '' }) {
  const args = [
    'im', '+messages-send',
    '--as', identity === 'user' ? 'user' : 'bot',
    '--user-id', String(userId ?? ''),
    '--msg-type', 'interactive',
    '--content', JSON.stringify(card ?? {}),
    '--format', 'json',
  ];
  if (idempotencyKey) args.push('--idempotency-key', String(idempotencyKey).slice(0, 50));
  return args;
}

export function parseLarkSendResult(output) {
  const parsed = typeof output === 'string' ? parseJsonLoose(output) : output;
  if (!parsed || typeof parsed !== 'object') {
    return { ok: false, messageId: '', chatId: '', error: '无法解析 lark-cli 返回的 JSON' };
  }
  const data = parsed.data && typeof parsed.data === 'object' ? parsed.data : parsed;
  const ok = parsed.ok === false || data?.ok === false
    ? false
    : (parsed.ok === true || parsed.success === true || parsed.code === 0 || data?.ok === true || data?.code === 0);
  const messageId = String(data?.message_id ?? data?.messageId ?? parsed.message_id ?? parsed.messageId ?? '');
  const chatId = String(data?.chat_id ?? data?.chatId ?? parsed.chat_id ?? parsed.chatId ?? '');
  const error = ok ? '' : String(parsed.msg ?? parsed.message ?? parsed.error ?? data?.msg ?? data?.message ?? data?.error ?? 'lark-cli 发送失败');
  return { ok, messageId, chatId, error };
}

export function buildFixPrompt({
  pr,
  comments,
  cwd,
  repoPath,
  workspaceDir,
  fixWorktreeDir,
  localBranch,
  sourceRepo,
  sourceBranch,
  headCommit,
  installDependencies,
}) {
  const list = Array.isArray(comments) ? comments : [];
  const sessionDir = String(workspaceDir || cwd || '').trim();
  const worktree = String(fixWorktreeDir || repoPath || cwd || '').trim();
  const localRepo = String(repoPath || '').trim();
  const dependencyMode = ['on-demand', 'before-fix', 'never'].includes(installDependencies)
    ? installDependencies
    : 'on-demand';
  const dependencyLines = dependencyMode === 'before-fix'
    ? ['- 依赖已由插件在修复工作区根目录安装，可直接运行构建/测试；不要复制或链接本地 node_modules。']
    : (dependencyMode === 'never'
      ? ['- 不要安装依赖，不要运行需要依赖的命令，只做静态修复。']
      : ['- 如确需运行构建、测试或类型检查，可在修复工作区根目录根据现有 lockfile 安装依赖（优先 pnpm store/npm cache/yarn cache），不要复制或链接本地 node_modules；',
        '  安装失败时继续静态修复，并说明哪些验证未执行。']);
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
    '需要修改的检视意见：',
  ];
  list.forEach((comment, index) => {
    const location = comment.path ? ` @ ${comment.path}${comment.line != null ? `:${comment.line}` : ''}` : '';
    lines.push(`### ${index + 1}. [${comment.id}] ${comment.author || 'AI'}${location}`);
    if (comment.url) lines.push(`链接：${comment.url}`);
    lines.push(comment.body || '(空)');
    lines.push('');
  });
  return lines.join('\n');
}
