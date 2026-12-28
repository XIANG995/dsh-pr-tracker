/** Review comment classification, normalization, file links and mergeability rules. */
import { arrOf, deepFirst, field, hasValue, hashString, isObject, prop, rec } from './util.js';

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
const AI_IDENTITY_FLAGS = ['is_ai', 'isBot', 'bot'];
const camelAndSnake = (prefix: string, name: string): string[] => [
  `${prefix}${name}`,
  `${prefix}${name.replace(/[A-Z]/g, char => `_${char.toLowerCase()}`)}`
];
const slashPath = (value: unknown): string => String(value || '').replace(/\\/g, '/');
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
  return Number(text.match(/第\s*(\d+)\s*[-~到,\s]/)?.[1] ?? text.match(/第\s*(\d+)\s*行/)?.[1]) || null;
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
      ...[raw.author, raw.user].flatMap(identity => AI_IDENTITY_FLAGS.map(key => prop(identity, key)))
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
  if (!body) return false;
  const hasClear =
    /✅\s*未发现(?:任何|明显|潜在|需要?修复的)?(?:问题|缺陷|风险)/.test(body) ||
    /(?:^|\n)\s*#{0,6}\s*未发现(?:任何|明显|潜在|需要?修复的)?(?:问题|缺陷|风险)\s*$/m.test(body) ||
    /(?:^|\n)\s*#{0,6}\s*(?:没有|无)(?:发现)?(?:任何|明显)?(?:问题|缺陷|风险)\s*$/m.test(body) ||
    /\bno\s+(?:issues?|problems?|findings?|bugs?)\s+(?:found|detected|identified)\b/i.test(body) ||
    /(?:^|\n)\s*LGTM\s*$/i.test(body) ||
    /\bLooks good to me\b/i.test(body);
  // 同一评论里还有明确缺陷或建议时，不按“未发现问题”处理。
  return hasClear && !/(🔴|🟡|🟢|🔵|🟠|High Priority|Medium Priority|Low Priority|\bP[0-3]\b|建议|修复|改为|缺陷)/.test(body);
}
function isMetaAiComment(body: string): boolean {
  if (!body) return true;
  if (/(?:^|\n)\s*(?:>\s*)*(?:#{1,6}\s*)?变更摘要(?:\s|$)/m.test(body)) return true;
  if (/(?:^|\n)\s*(?:>\s*)*(?:#{1,6}\s*)?代码审查(?:\s|$)/m.test(body) && /(?:审查结论|发现汇总|共报告|审查通过|Review Guide)/.test(body)) return true;
  if (/(?:^|\n)\s*(?:>\s*)*(?:#{1,6}\s*)?Review Guide\b/im.test(body)) return true;
  return /^\s*\/\s*(?:lgtm|approve|merge)\s*$/i.test(body);
}
// 真正的检视意见：AI 账号发出且不是摘要、审查汇总、Review Guide、/lgtm 或“未发现问题”。
export function isReviewComment(comment: unknown): boolean {
  if (!isObject(comment) || !comment.isAi) return false;
  const body = normalizedBody(comment.body);
  if (!body || isNoIssueBody(body) || isMetaAiComment(body)) return false;
  if (String(comment.type ?? '') === 'diff_comment') return true;
  return /(🔴|🟡|🟢|🔵|🟠|High Priority|Medium Priority|Low Priority|\bP[0-3]\b|问题|建议|修复|改为|缺陷|风险|bug|issue|fix|should|must)/i.test(body);
}
const AI_REVIEW_PENDING_RE = /^(?:\s|🤖)*AI\s*代码检视\s*正在进行中\s*[，,]\s*请稍候(?:\s*[.…。])*\s*$/i;
export function isAiReviewPendingComment(comment: unknown): boolean {
  return isObject(comment) && comment.isAi === true && AI_REVIEW_PENDING_RE.test(normalizedBody(comment.body));
}
export function isAiReviewPending(comments: unknown): boolean {
  return arrOf(comments).some(isAiReviewPendingComment);
}
export function isActionable(comment: unknown): boolean {
  if (prop(comment, 'resolved') === true || String(prop(comment, 'type') ?? '') !== 'diff_comment') return false;
  const body = String(prop(comment, 'body') ?? '').trim(),
    normalized = normalizedBody(body),
    line = prop(comment, 'line');
  if (!normalized || isNoIssueBody(normalized) || isMetaAiComment(normalized)) return false;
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
    ...camelAndSnake('', 'filePath'),
    ...camelAndSnake('', 'newPath'),
    'file',
    'diff_file',
    'diff_path',
    'diff_file_path',
    ...camelAndSnake('position.', 'newPath'),
    'position.file',
    'position.path',
    ...camelAndSnake('position.', 'oldPath'),
    'diff_position.file',
    'diff_position.path',
    'diff_position.new_path',
    'diff_position.old_path'
  ]);
  const path = pathRaw ? String(pathRaw) : parsePathFromReply(obj) || parseFileFromBody(body);
  const lineRaw = deepFirst(obj, [
    'line',
    ...camelAndSnake('', 'newLine'),
    ...camelAndSnake('', 'lineNumber'),
    ...camelAndSnake('position.', 'newLine'),
    'position.line',
    ...camelAndSnake('position.', 'lineNumber'),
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
  const path = slashPath(pathRaw);
  if (!path) return null;
  return {
    path,
    oldPath: slashPath(oldPath),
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
    lowerPath = slashPath(prop(comment, 'path')).toLowerCase();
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
      pathText = slashPath(comment.path || (file && file.path));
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
