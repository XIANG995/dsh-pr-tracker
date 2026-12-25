/** Prompt builders for analysis and local fix sessions. */
import { isReviewComment } from './comments.js';
import { arrOf, type Obj } from './util.js';

export interface PromptPr {
  repo?: unknown;
  number?: unknown;
  title?: unknown;
  url?: unknown;
  branch?: unknown;
  base?: unknown;
  headSha?: unknown;
  headRepo?: unknown;
}
export interface PromptInput {
  pr: PromptPr;
  comments?: unknown;
  repoPath?: unknown;
  cwd?: unknown;
  workspaceDir?: unknown;
}
export interface AnalysisPromptInput extends PromptInput {
  sourceCommit?: unknown;
  analysisWorktreeDir?: unknown;
}
export interface FixPromptInput extends PromptInput {
  fixWorktreeDir?: unknown;
  localBranch?: unknown;
  sourceRepo?: unknown;
  sourceBranch?: unknown;
  headCommit?: unknown;
  installDependencies?: unknown;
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
