/** PR payload normalization into the tracker shape. */
import { normalizePipelineHint, type PipelineHint } from './pipeline.js';
import { deepFirst, field, isObject, prop, rec, str, type Obj } from './util.js';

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
  // Already-normalized views use flat `branch` / `base` strings, while raw
  // GitCode payloads use `base` as an object. Only accept flat string aliases.
  const normalizedBranch = prop(obj, 'branch'),
    normalizedBase = prop(obj, 'base');
  const branch =
    (typeof normalizedBranch === 'string' && normalizedBranch.trim() ? normalizedBranch : undefined) ??
    field(obj, ['headRefName', 'head_ref_name', 'head_branch', 'sourceBranch', 'source_branch', 'source_branch_name']) ??
    deepFirst(obj, ['head.ref', 'head.name', 'head.label', 'sourceBranch.name']) ??
    '';
  const base =
    (typeof normalizedBase === 'string' && normalizedBase.trim() ? normalizedBase : undefined) ??
    field(obj, ['baseRefName', 'base_ref_name', 'base_branch', 'targetBranch', 'target_branch', 'target_branch_name']) ??
    deepFirst(obj, ['base.ref', 'base.name', 'base.label', 'targetBranch.name']) ??
    '';
  const authorRaw = field(obj, ['author', 'user', 'creator', 'authorName', 'author_name', 'username']),
    author = typeof authorRaw === 'string' ? authorRaw : (field(authorRaw, ['login', 'name', 'username', 'nickname']) ?? '');
  const headSha = deepFirst(obj, ['head.sha', 'headSha', 'head_sha', 'sha']) ?? '',
    headRepoField = prop(prop(obj, 'head'), 'repo'),
    platformMergeable = prop(obj, 'mergeable') ?? prop(obj, 'platformMergeable');
  const headRepoObj = isObject(headRepoField)
    ? headRepoField
    : isObject(prop(obj, 'sourceRepo'))
      ? (prop(obj, 'sourceRepo') as Obj)
      : isObject(prop(obj, 'source_repo'))
        ? (prop(obj, 'source_repo') as Obj)
        : null;
  const normalizedHeadRepo = prop(obj, 'headRepo');
  let headRepo = String(
    field(headRepoObj, ['full_name', 'fullName', 'path_with_namespace', 'name_with_namespace', 'repoPath', 'repo_path']) ??
      (typeof normalizedHeadRepo === 'string' && normalizedHeadRepo.trim() ? normalizedHeadRepo : undefined) ??
      (typeof headRepoField === 'string' ? headRepoField : '')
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
        'source_repo.owner.login',
        'headOwner',
        'head_owner'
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
        'headRepoUrl',
        'head_repo_url',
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
    pipelineHint: normalizePipelineHint(field(obj, ['pipelineHint', 'pipelineStatus', 'pipeline_status', 'ciStatus', 'ci_status', 'checksStatus', 'checks_status', 'pipeline', 'checks'])),
    platformMergeable: typeof platformMergeable === 'boolean' ? platformMergeable : null
  };
}
