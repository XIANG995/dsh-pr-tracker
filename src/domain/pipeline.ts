/** Pipeline run status normalization and summaries. */
import { normalizeTime } from './time.js';
import { arrOf, deepFirst, field, isObject, prop, rec, type Obj } from './util.js';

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
