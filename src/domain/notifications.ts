/** Notification fingerprints, mergeable confirmation, Feishu cards and lark-cli payloads. */
import { z } from 'zod';
import { needsFixComments } from './comments.js';
import { parseJsonLoose } from './json.js';
import { arrOf, hashString, hasValue, isObject, prop, rec, type Obj } from './util.js';

export interface LarkSendResult {
  ok: boolean;
  messageId: string;
  chatId: string;
  error: string;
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
  return safeUrl ? `[${text.replaceAll('[', '').replaceAll(']', '')}](${safeUrl})` : text;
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
