window.__ModuleLoader__.load({
  id: 'dsh-pr-tracker',
  factory: (require) => {
    const module = { exports: {} };
    const exports = module.exports;
    const React = require('react');
    const h = React.createElement;

    const NS = 'dsh-pr-tracker';
    const PANEL_ID = 'pr-tracker';
    const API_BASE = '/pr-tracker/api';
    const STYLE_TEXT = [
      '.dsh-pr-tracker button { transition: background-color .15s ease, border-color .15s ease, color .15s ease, box-shadow .15s ease, transform .08s ease, opacity .15s ease; }',
      '.dsh-pr-tracker button:not(:disabled):hover { background-image: linear-gradient(rgba(127,127,127,.12), rgba(127,127,127,.12)); box-shadow: 0 1px 3px rgba(0,0,0,.14); }',
      '.dsh-pr-tracker button:not(:disabled):active { transform: translateY(1px); background-image: linear-gradient(rgba(127,127,127,.2), rgba(127,127,127,.2)); box-shadow: none; }',
      '.dsh-pr-tracker button:not(:disabled):focus-visible { outline: 2px solid #0969da; outline-offset: 1px; }',
      '.dsh-pr-tracker button:disabled { opacity: .45; cursor: not-allowed; }',
      '.dsh-pr-tracker a { transition: opacity .15s ease; }',
      '.dsh-pr-tracker a:hover { opacity: .78; }',
      '.dsh-pr-tracker a:active { opacity: .6; }',
      '.dsh-pr-tracker-list button:not(:disabled):hover { background-image: none; box-shadow: none; color: #0969da !important; }',
      '.dsh-pr-tracker-list button:not(:disabled):active { background-image: none; box-shadow: none; color: #0757ba !important; }',
    ].join('\n');

    const zh = {
      panel: 'PR 追踪',
      title: 'PR 追踪',
      subtitle: '追踪本机 AI 创建或手动添加的 GitCode PR',
      refresh: '刷新',
      refreshing: '刷新中…',
      addPr: '手动添加',
      adding: '添加中…',
      addPlaceholder: '粘贴 GitCode PR 链接，或输入 owner/repo#编号',
      loading: '正在加载…',
      empty: '暂无 PR。通过 gitcode pr create 创建 PR 后会自动出现在这里，也可以手动粘贴 PR 链接添加。',
      emptyDetail: 'PR 详情不可用',
      back: '返回列表',
      lastUpdated: '上次刷新',
      never: '尚未刷新',
      prState: 'PR 状态',
      pipeline: '流水线',
      branch: '分支',
      base: '目标分支',
      author: '作者',
      cwd: '本地工作目录',
      repoPath: '仓库目录',
      workspaceDir: '工作区目录（会话所在）',
      analysisWorktree: '分析目录（源分支只读副本）',
      fixWorktree: '修复目录（可修改、不提交）',
      fixBranch: '修复分支',
      fixSession: '修复会话',
      sourceCommit: '分析源提交',
      analysisUsedLatest: '未取到 PR 精确提交，使用源分支最新可用提交',
      analysisWorktreeStale: 'PR 最新提交已变化，需要重新分析',
      fixWorktreeDirty: '修复目录有未提交修改',
      fixWorktreeStale: '修复目录尚未对齐 PR 最新提交',
      commentsPulledAt: '评论拉取时间',
      aiComments: 'AI 检视',
      pull: '拉取检视意见',
      pullBusy: '拉取中…',
      fix: 'AI 修复所选（不提交）',
      fixBusy: '启动中…',
      pipelineRuns: '流水线记录',
      selectSha: '选择提交',
      unknownSha: '未知提交',
      noRuns: '暂无流水线记录',
      reviews: 'AI 检视意见',
      allComments: '显示全部评论（含非 AI）',
      noComments: '暂无检视意见。点击“拉取检视意见”从 GitCode 获取。',
      noNeedsFix: '请先将 AI 意见标记为“需修改”',
      markNeedsFix: '需修改',
      markIgnored: '忽略',
      delete: '删除',
      deleting: '删除中…',
      deleteConfirm: '确定删除这条 PR 记录吗？本地已拉取的检视意见文件也会一并删除。',
      resolved: '已解决',
      mergeable: '可合入',
      copyLink: '复制链接',
      openRun: '打开流水线详情',
      openFile: '查看变更文件',
      newComments: '新增',
      needsFix: '需修改',
      stateError: '有错误',
      pipelineShort: '流水线',
      'msg.refreshed': '已刷新',
      'msg.added': '已添加 PR',
      'msg.exists': '该 PR 已在列表中',
      'msg.pulled': '已从 GitCode 拉取检视意见',
      'msg.deleted': '已删除 PR 记录',
      'msg.copied': '已复制 PR 链接',
      'msg.sessionCreated': '已创建本地修复会话，请在会话中确认修改（不会提交或推送）。',
      'msg.analyzed': '已开始 Agent 分析当前代码',
      'error.load': '加载 PR 列表失败',
      'error.loadDetail': '加载 PR 详情失败',
      'error.refresh': '刷新失败',
      'error.add': '添加 PR 失败',
      'error.addEmpty': '请输入 PR 链接或 owner/repo#编号',
      'error.pull': '拉取检视意见失败',
      'error.delete': '删除 PR 记录失败',
      'error.fix': '启动本地修复失败',
      'error.analyze': '启动 Agent 分析失败',
      'error.copy': '复制失败，请手动复制 PR 链接',
      'state.open': '开启',
      'state.merged': '已合入',
      'state.closed': '已关闭',
      'state.unknown': '未知',
      'pipeline.success': '通过',
      'pipeline.failed': '失败',
      'pipeline.running': '运行中',
      'pipeline.canceled': '已取消',
      'pipeline.skipped': '已跳过',
      'pipeline.none': '无',
      'pipeline.unknown': '未知',
      'decision.needs-fix': '需修改',
      'decision.ignored': '忽略',
      'comment.ai': 'AI',
      'comment.comment': '评论',
      dismiss: '关闭',
      openLink: '在 GitCode 打开',
      noCommentsPulled: '尚未拉取评论',
      analysis: 'Agent 修复建议',
      analysisNote: '根据本地当前代码自动判定哪些 AI 检视意见仍需修复；手动标记会保留。',
      analyze: '重新分析当前代码',
      analyzeBusy: '分析中…',
      analyzing: 'Agent 分析中…',
      analyzeFinished: '分析完成',
      analysisIdle: '尚未分析',
      analysisError: '分析失败',
      analysisPending: '待分析',
      analysisStale: '检视意见已变化，分析结果可能过期',
      analysisSummary: '总体结论',
      analysisTable: 'AI 检视意见修复判定',
      analysisEmpty: '暂无 AI 检视意见',
      'verdict.needs-fix': '需修复',
      'verdict.no-fix': '无需修复',
      'verdict.uncertain': '待确认',
      'verdict.resolved': '已解决',
      'verdict.pending': '待分析',
      'table.comment': '检视意见',
      'table.position': '文件位置',
      'table.verdict': '修复判定',
      'table.reason': '依据与建议',
      feishuNotify: '飞书通知',
      notifyPipeline: '流水线失败通知',
      notifyReview: '检视意见通知',
      notifySent: '最近发送',
      notifyError: '发送失败',
      notifyNotSent: '尚未发送',
      config: '配置',
      configTitle: 'PR 追踪配置',
      configLoading: '正在加载配置…',
      configLocalRoot: '本地仓库根目录',
      configLocalRootHint: '请填写本机代码仓库所在的根目录（绝对路径）；留空时插件不可用',
      configRequired: '请先配置本地仓库根目录，配置完成后才能使用插件。',
      configOpen: '去配置',
      configTemplates: '目录模板（每行一个）',
      configTemplatesHint: '支持 {baseDir}、{owner}、{repoName}、{repo}；默认 {baseDir}/{repoName}',
      configPoll: '轮询间隔（秒）',
      configPollHint: '范围 10–3600 秒，保存后立即生效',
      configAutoAnalysis: '自动分析检视意见',
      configAnalysisTimeout: '分析超时（秒）',
      configAnalysisModel: '分析模型',
      configAnalysisModelDefault: '使用会话默认模型',
      configAnalysisModelHint: '仅用于后台检视分析；未指定时沿用当前 DSH 会话默认模型，不会修改你的默认选择',
      configAnalysisModelCurrent: '当前值（模型目录中未找到）',
      configModelLoadError: '加载模型列表失败',
      configInstallDependencies: '依赖安装',
      configInstallDependenciesHint: '分析会话不会安装依赖；修复目录按需按锁文件安装依赖（复用包管理器缓存）。before-fix 在启动 AI 修复前安装，never 禁止安装',
      'install.on-demand': '按需安装（推荐）',
      'install.before-fix': '修复前安装',
      'install.never': '不安装',
      configSave: '保存',
      configSaving: '保存中…',
      configCancel: '取消',
      'msg.configSaved': '配置已保存',
      'error.config': '保存配置失败',
      'error.configLoad': '加载配置失败',
    };
    const en = {
      panel: 'PR Tracker',
      title: 'PR Tracker',
      subtitle: 'GitCode PRs created by this machine\'s AI or added manually',
      refresh: 'Refresh',
      refreshing: 'Refreshing…',
      addPr: 'Add manually',
      adding: 'Adding…',
      addPlaceholder: 'Paste a GitCode PR URL or owner/repo#number',
      loading: 'Loading…',
      empty: 'No PRs yet. They appear here after AI runs gitcode pr create, or add one manually with a PR URL.',
      emptyDetail: 'PR details unavailable',
      back: 'Back',
      lastUpdated: 'Last refreshed',
      never: 'Never',
      prState: 'PR status',
      pipeline: 'Pipeline',
      branch: 'Branch',
      base: 'Base',
      author: 'Author',
      cwd: 'Working directory',
      repoPath: 'Repository directory',
      workspaceDir: 'Workspace directory (session)',
      analysisWorktree: 'Analysis worktree (read-only source branch)',
      fixWorktree: 'Fix worktree (editable, no commit)',
      fixBranch: 'Fix branch',
      fixSession: 'Fix session',
      sourceCommit: 'Analyzed source commit',
      analysisUsedLatest: 'Exact PR commit unavailable; used latest source branch commit',
      analysisWorktreeStale: 'PR head changed; analysis needs a refresh',
      fixWorktreeDirty: 'Fix worktree has uncommitted changes',
      fixWorktreeStale: 'Fix worktree is not aligned with the latest PR commit',
      commentsPulledAt: 'Comments pulled',
      aiComments: 'AI reviews',
      pull: 'Pull review comments',
      pullBusy: 'Pulling…',
      fix: 'Fix selected comments (no commit)',
      fixBusy: 'Starting…',
      pipelineRuns: 'Pipeline runs',
      selectSha: 'Select commit',
      unknownSha: 'Unknown commit',
      noRuns: 'No pipeline runs',
      reviews: 'AI review comments',
      allComments: 'Show all comments (including non-AI)',
      noComments: 'No review comments. Click "Pull review comments" to fetch from GitCode.',
      noNeedsFix: 'Mark AI comments as "Needs fix" first',
      markNeedsFix: 'Needs fix',
      markIgnored: 'Ignore',
      delete: 'Delete',
      deleting: 'Deleting…',
      deleteConfirm: 'Delete this PR record? The locally pulled review comments file will also be removed.',
      resolved: 'Resolved',
      mergeable: 'Mergeable',
      copyLink: 'Copy link',
      openRun: 'Open pipeline run',
      openFile: 'View changed file',
      newComments: 'new',
      needsFix: 'Needs fix',
      stateError: 'Has error',
      pipelineShort: 'Pipeline',
      'msg.refreshed': 'Refreshed',
      'msg.added': 'PR added',
      'msg.exists': 'This PR is already in the list',
      'msg.pulled': 'Review comments pulled from GitCode',
      'msg.deleted': 'PR record deleted',
      'msg.copied': 'PR link copied',
      'msg.sessionCreated': 'Local fix session created. Confirm edits in the session (nothing will be committed or pushed).',
      'msg.analyzed': 'Agent analysis of the current code started',
      'error.load': 'Failed to load PR list',
      'error.loadDetail': 'Failed to load PR details',
      'error.refresh': 'Refresh failed',
      'error.add': 'Failed to add PR',
      'error.addEmpty': 'Enter a PR URL or owner/repo#number',
      'error.pull': 'Failed to pull review comments',
      'error.delete': 'Failed to delete PR record',
      'error.fix': 'Failed to start local fix session',
      'error.analyze': 'Failed to start Agent analysis',
      'error.copy': 'Copy failed, please copy the PR link manually',
      'state.open': 'Open',
      'state.merged': 'Merged',
      'state.closed': 'Closed',
      'state.unknown': 'Unknown',
      'pipeline.success': 'Success',
      'pipeline.failed': 'Failed',
      'pipeline.running': 'Running',
      'pipeline.canceled': 'Canceled',
      'pipeline.skipped': 'Skipped',
      'pipeline.none': 'None',
      'pipeline.unknown': 'Unknown',
      'decision.needs-fix': 'Needs fix',
      'decision.ignored': 'Ignored',
      'comment.ai': 'AI',
      'comment.comment': 'Comment',
      dismiss: 'Dismiss',
      openLink: 'Open on GitCode',
      noCommentsPulled: 'Not pulled yet',
      analysis: 'Agent fix suggestions',
      analysisNote: 'Automatically judges which AI review comments still need fixes against the current local code. Manual marks are preserved.',
      analyze: 'Analyze current code again',
      analyzeBusy: 'Analyzing…',
      analyzing: 'Agent analyzing…',
      analyzeFinished: 'Analysis finished',
      analysisIdle: 'Not analyzed yet',
      analysisError: 'Analysis failed',
      analysisPending: 'Pending analysis',
      analysisStale: 'Review comments changed; this analysis may be stale',
      analysisSummary: 'Overall summary',
      analysisTable: 'AI review fix verdicts',
      analysisEmpty: 'No AI review comments',
      'verdict.needs-fix': 'Needs fix',
      'verdict.no-fix': 'No fix needed',
      'verdict.uncertain': 'Uncertain',
      'verdict.resolved': 'Resolved',
      'verdict.pending': 'Pending',
      'table.comment': 'Review comment',
      'table.position': 'Location',
      'table.verdict': 'Verdict',
      'table.reason': 'Reason and suggestion',
      feishuNotify: 'Feishu notifications',
      notifyPipeline: 'Pipeline failure',
      notifyReview: 'Review comments',
      notifySent: 'Last sent',
      notifyError: 'Send failed',
      notifyNotSent: 'Not sent yet',
      config: 'Settings',
      configTitle: 'PR Tracker settings',
      configLoading: 'Loading settings…',
      configLocalRoot: 'Local repository root',
      configLocalRootHint: 'Absolute path to the directory containing local repositories; the plugin is disabled while empty',
      configRequired: 'Configure the local repository root before using the plugin.',
      configOpen: 'Open settings',
      configTemplates: 'Directory templates (one per line)',
      configTemplatesHint: 'Placeholders: {baseDir}, {owner}, {repoName}, {repo}; default {baseDir}/{repoName}',
      configPoll: 'Poll interval (seconds)',
      configPollHint: '10–3600 seconds; applies immediately after saving',
      configAutoAnalysis: 'Analyze review comments automatically',
      configAnalysisTimeout: 'Analysis timeout (seconds)',
      configAnalysisModel: 'Analysis model',
      configAnalysisModelDefault: 'Use session default model',
      configAnalysisModelHint: 'Used only for background review analysis. When unset, the current DSH session default model is used; your default selection is not changed.',
      configAnalysisModelCurrent: 'Current value (not found in model catalog)',
      configModelLoadError: 'Failed to load model catalog',
      configInstallDependencies: 'Dependency installation',
      configInstallDependenciesHint: 'Analysis sessions never install dependencies; fix worktrees install lockfile dependencies on demand using package-manager caches. before-fix installs before the AI fix session, never disables installation',
      'install.on-demand': 'On demand (recommended)',
      'install.before-fix': 'Install before fix',
      'install.never': 'Never',
      configSave: 'Save',
      configSaving: 'Saving…',
      configCancel: 'Cancel',
      'msg.configSaved': 'Settings saved',
      'error.config': 'Failed to save settings',
      'error.configLoad': 'Failed to load settings',
    };
    const fallbackDict = zh;

    const TONES = {
      open: { fg: '#0969da', bg: 'rgba(9,105,218,.10)', border: 'rgba(9,105,218,.28)' },
      merged: { fg: '#8250df', bg: 'rgba(130,80,223,.10)', border: 'rgba(130,80,223,.28)' },
      closed: { fg: '#cf222e', bg: 'rgba(207,34,46,.10)', border: 'rgba(207,34,46,.28)' },
      success: { fg: '#1a7f37', bg: 'rgba(26,127,55,.10)', border: 'rgba(26,127,55,.28)' },
      failed: { fg: '#cf222e', bg: 'rgba(207,34,46,.10)', border: 'rgba(207,34,46,.28)' },
      running: { fg: '#9a6700', bg: 'rgba(154,103,0,.10)', border: 'rgba(154,103,0,.28)' },
      canceled: { fg: '#6e7781', bg: 'rgba(110,119,129,.10)', border: 'rgba(110,119,129,.28)' },
      skipped: { fg: '#6e7781', bg: 'rgba(110,119,129,.10)', border: 'rgba(110,119,129,.28)' },
      none: { fg: '#6e7781', bg: 'rgba(110,119,129,.10)', border: 'rgba(110,119,129,.28)' },
      unknown: { fg: '#6e7781', bg: 'rgba(110,119,129,.10)', border: 'rgba(110,119,129,.28)' },
      ai: { fg: '#0969da', bg: 'rgba(9,105,218,.10)', border: 'rgba(9,105,218,.28)' },
      new: { fg: '#8250df', bg: 'rgba(130,80,223,.10)', border: 'rgba(130,80,223,.28)' },
      needs: { fg: '#bc4c00', bg: 'rgba(188,76,0,.10)', border: 'rgba(188,76,0,.28)' },
      resolved: { fg: '#1a7f37', bg: 'rgba(26,127,55,.10)', border: 'rgba(26,127,55,.28)' },
      neutral: { fg: '#6e7781', bg: 'rgba(110,119,129,.10)', border: 'rgba(110,119,129,.28)' },
    };

    const styles = {
      page: { height: '100%', overflow: 'auto', padding: '18px 20px 32px', color: 'var(--dsw-alias-label-primary, #1f2328)', background: 'var(--dsw-alias-bg-primary, transparent)', boxSizing: 'border-box', fontSize: 13 },
      header: { display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, flexWrap: 'wrap', marginBottom: 14 },
      headerActions: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
      addForm: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 10 },
      input: { flex: '1 1 280px', minWidth: 0, boxSizing: 'border-box', padding: '6px 10px', borderRadius: 7, border: '1px solid var(--dsw-alias-border-secondary, rgba(31,35,40,.2))', background: 'var(--dsw-alias-bg-primary, transparent)', color: 'inherit', font: 'inherit', fontSize: 12, lineHeight: '18px' },
      h1: { margin: 0, fontSize: 19, lineHeight: '26px', fontWeight: 600 },
      h2: { margin: 0, fontSize: 13, lineHeight: '20px', fontWeight: 600 },
      subtitle: { marginTop: 3, fontSize: 12, color: 'var(--dsw-alias-label-secondary, #6e7781)' },
      meta: { fontSize: 12, color: 'var(--dsw-alias-label-secondary, #6e7781)' },
      muted: { fontSize: 12, color: 'var(--dsw-alias-label-secondary, #6e7781)', padding: '6px 0' },
      pageActions: { display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 14 },
      list: { display: 'flex', flexDirection: 'column', gap: 8 },
      row: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, padding: '11px 12px', border: '1px solid var(--dsw-alias-border-secondary, rgba(31,35,40,.14))', borderRadius: 10, background: 'var(--dsw-alias-bg-secondary, transparent)', cursor: 'pointer', width: '100%', boxSizing: 'border-box', color: 'inherit', font: 'inherit', textAlign: 'left' },
      rowMain: { minWidth: 0, flex: 1 },
      rowOpen: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flex: 1, minWidth: 0, border: 'none', background: 'transparent', color: 'inherit', font: 'inherit', padding: 0, textAlign: 'left', cursor: 'pointer' },
      rowTop: { display: 'flex', alignItems: 'baseline', gap: 7, flexWrap: 'wrap' },
      repo: { fontSize: 12, color: 'var(--dsw-alias-label-secondary, #6e7781)' },
      prnum: { fontSize: 12, fontWeight: 600, color: 'var(--dsw-alias-label-secondary, #6e7781)' },
      title: { fontSize: 13, fontWeight: 600, overflowWrap: 'anywhere' },
      rowMeta: { display: 'flex', gap: 12, flexWrap: 'wrap', marginTop: 4, fontSize: 12, color: 'var(--dsw-alias-label-secondary, #6e7781)' },
      badges: { display: 'flex', gap: 5, flexWrap: 'wrap', justifyContent: 'flex-end', maxWidth: '48%' },
      badge: { display: 'inline-flex', alignItems: 'center', padding: '1px 7px', borderRadius: 999, fontSize: 11, lineHeight: '18px', fontWeight: 500, borderWidth: 1, borderStyle: 'solid', whiteSpace: 'nowrap' },
      btn: { padding: '6px 12px', borderRadius: 7, border: '1px solid var(--dsw-alias-border-secondary, rgba(31,35,40,.2))', background: 'var(--dsw-alias-bg-secondary, transparent)', color: 'inherit', cursor: 'pointer', font: 'inherit', fontSize: 12, lineHeight: '18px' },
      btnPrimary: { padding: '6px 12px', borderRadius: 7, border: '1px solid transparent', background: '#0969da', color: '#fff', cursor: 'pointer', font: 'inherit', fontSize: 12, lineHeight: '18px' },
      linkBtn: { border: 'none', background: 'transparent', color: 'inherit', cursor: 'pointer', font: 'inherit', textDecoration: 'underline', padding: 0 },
      banner: { padding: '8px 10px', borderRadius: 8, marginBottom: 10, fontSize: 12, lineHeight: '18px', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' },
      bannerWarn: { padding: '8px 10px', borderRadius: 8, marginBottom: 10, fontSize: 12, lineHeight: '18px', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', background: 'rgba(154,103,0,.10)', border: '1px solid rgba(154,103,0,.28)' },
      bannerError: { padding: '8px 10px', borderRadius: 8, marginBottom: 10, fontSize: 12, lineHeight: '18px', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', background: 'rgba(207,34,46,.08)', border: '1px solid rgba(207,34,46,.28)', display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'flex-start' },
      bannerOk: { padding: '8px 10px', borderRadius: 8, marginBottom: 10, fontSize: 12, lineHeight: '18px', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', background: 'rgba(26,127,55,.08)', border: '1px solid rgba(26,127,55,.25)' },
      empty: { padding: '36px 10px', textAlign: 'center', fontSize: 13, color: 'var(--dsw-alias-label-secondary, #6e7781)' },
      section: { marginTop: 18, paddingTop: 14, borderTop: '1px solid var(--dsw-alias-border-secondary, rgba(31,35,40,.12))' },
      sectionHead: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 8 },
      detailTitle: { fontSize: 17, lineHeight: '24px', fontWeight: 600, overflowWrap: 'anywhere' },
      infoGrid: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '8px 14px', margin: '12px 0', padding: '10px 12px', border: '1px solid var(--dsw-alias-border-secondary, rgba(31,35,40,.12))', borderRadius: 10 },
      infoItem: { minWidth: 0, fontSize: 12, display: 'flex', flexDirection: 'column', gap: 2 },
      infoLabel: { color: 'var(--dsw-alias-label-secondary, #6e7781)' },
      infoValue: { overflowWrap: 'anywhere', whiteSpace: 'pre-wrap' },
      run: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, padding: '7px 9px', border: '1px solid var(--dsw-alias-border-secondary, rgba(31,35,40,.12))', borderRadius: 8, marginBottom: 6 },
      runName: { fontSize: 12, fontWeight: 500, overflowWrap: 'anywhere' },
      card: { padding: '10px 11px', border: '1px solid var(--dsw-alias-border-secondary, rgba(31,35,40,.12))', borderRadius: 10, marginBottom: 8, background: 'var(--dsw-alias-bg-secondary, transparent)' },
      cardHead: { display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', marginBottom: 6 },
      cardBody: { fontSize: 12, lineHeight: '19px', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' },
      mdBody: { fontSize: 12, lineHeight: '19px', overflowWrap: 'anywhere' },
      mdPre: { margin: '8px 0', padding: '8px 10px', overflowX: 'auto', background: 'rgba(127,127,127,.10)', borderRadius: 6, fontSize: 11, lineHeight: '17px', fontFamily: 'ui-monospace,SFMono-Regular,Menlo,Consolas,monospace' },
      mdQuote: { margin: '8px 0', padding: '2px 10px', borderLeft: '3px solid rgba(127,127,127,.35)', color: 'var(--dsw-alias-label-secondary, #6e7781)' },
      mdTable: { borderCollapse: 'collapse', fontSize: 11, lineHeight: '17px', minWidth: '100%' },
      mdTh: { border: '1px solid rgba(127,127,127,.25)', padding: '4px 8px', background: 'rgba(127,127,127,.08)', textAlign: 'left', whiteSpace: 'nowrap' },
      mdTd: { border: '1px solid rgba(127,127,127,.2)', padding: '4px 8px', verticalAlign: 'top' },
      runLink: { color: '#0969da', textDecoration: 'underline' },
      cardActions: { display: 'flex', gap: 6, marginTop: 8, flexWrap: 'wrap' },
      smallBtn: { padding: '3px 8px', borderRadius: 6, border: '1px solid var(--dsw-alias-border-secondary, rgba(31,35,40,.18))', background: 'transparent', color: 'inherit', cursor: 'pointer', font: 'inherit', fontSize: 11, lineHeight: '16px' },
      smallBtnActive: { background: 'rgba(9,105,218,.10)', borderColor: 'rgba(9,105,218,.4)', color: '#0969da' },
      link: { color: '#0969da', fontSize: 12, overflowWrap: 'anywhere' },
      analysisSummary: { fontSize: 12, lineHeight: '19px', padding: '8px 10px', borderRadius: 8, background: 'var(--dsw-alias-bg-secondary, transparent)', border: '1px solid var(--dsw-alias-border-secondary, rgba(31,35,40,.12))', marginBottom: 8 },
      analysisWrap: { overflowX: 'auto' },
      analysisTable: { borderCollapse: 'collapse', fontSize: 12, lineHeight: '18px', width: '100%' },
      analysisTh: { border: '1px solid rgba(127,127,127,.25)', padding: '5px 8px', background: 'rgba(127,127,127,.08)', textAlign: 'left', whiteSpace: 'nowrap' },
      analysisTd: { border: '1px solid rgba(127,127,127,.2)', padding: '5px 8px', verticalAlign: 'top', overflowWrap: 'anywhere' },
      modalOverlay: { position: 'fixed', inset: 0, background: 'rgba(0,0,0,.35)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000, padding: 16 },
      modal: { width: 'min(560px, 100%)', maxHeight: '85vh', overflow: 'auto', background: 'var(--dsw-alias-bg-primary, #fff)', color: 'inherit', borderRadius: 12, padding: '16px 18px', boxSizing: 'border-box', border: '1px solid var(--dsw-alias-border-secondary, rgba(31,35,40,.2))', boxShadow: '0 12px 32px rgba(0,0,0,.2)' },
      modalHead: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, marginBottom: 10 },
      field: { display: 'flex', flexDirection: 'column', gap: 5, marginBottom: 12 },
      fieldLabel: { fontSize: 12, fontWeight: 600 },
      fieldHint: { fontSize: 11, lineHeight: '17px', color: 'var(--dsw-alias-label-secondary, #6e7781)' },
      textarea: { boxSizing: 'border-box', width: '100%', padding: '6px 10px', borderRadius: 7, border: '1px solid var(--dsw-alias-border-secondary, rgba(31,35,40,.2))', background: 'var(--dsw-alias-bg-primary, transparent)', color: 'inherit', font: 'inherit', fontSize: 12, lineHeight: '18px', minHeight: 82, resize: 'vertical' },
      checkboxRow: { display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 },
      modalError: { padding: '8px 10px', borderRadius: 8, marginBottom: 10, fontSize: 12, lineHeight: '18px', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', background: 'rgba(207,34,46,.08)', border: '1px solid rgba(207,34,46,.28)' },
      modalActions: { display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 4 },
    };

    function fallbackT(key) {
      return fallbackDict[key] ?? key;
    }

    function Badge(props) {
      const tone = TONES[props.tone] || TONES.neutral;
      return h('span', { style: { ...styles.badge, color: tone.fg, background: tone.bg, borderColor: tone.border } }, props.children);
    }

    function stateLabel(t, state) {
      return t(`state.${['open', 'merged', 'closed'].includes(state) ? state : 'unknown'}`);
    }

    function renderCommentLocation(comment, t, fallback) {
      const locationText = `${comment.path || ''}${comment.line != null ? `:${comment.line}` : ''}`;
      const label = locationText || (comment.line != null ? `L${comment.line}` : '');
      if (!label) return fallback ? h('span', { style: styles.meta }, fallback) : null;
      const url = safeLinkUrl(comment.fileUrl);
      if (!url) return h('span', { style: styles.meta }, label);
      return h(
        'a',
        { href: url, target: '_blank', rel: 'noreferrer', style: { ...styles.meta, ...styles.link }, title: t('openFile') },
        label,
      );
    }

    function pipelineLabel(t, status) {
      return t(`pipeline.${['success', 'failed', 'running', 'canceled', 'skipped', 'none'].includes(status) ? status : 'unknown'}`);
    }

    function formatTime(value) {
      if (!value) return '—';
      const raw = String(value);
      const date = (typeof value === 'number' || /^\d{10,13}$/.test(raw))
        ? new Date(raw.length >= 13 ? Number(raw) : Number(raw) * 1000)
        : new Date(value);
      if (Number.isNaN(date.getTime())) return String(value);
      return date.toLocaleString();
    }

    async function apiRequest(route, options) {
      const requestOptions = { credentials: 'same-origin', ...options };
      if (options?.body !== undefined && !requestOptions.headers) requestOptions.headers = { 'content-type': 'application/json' };
      const response = await fetch(`${API_BASE}${route}`, requestOptions);
      let data = null;
      try {
        data = await response.json();
      } catch {
        data = null;
      }
      if (!data || typeof data !== 'object') {
        throw new Error(`后端返回了无法解析的响应（HTTP ${response.status}）`);
      }
      if (!response.ok && data.ok !== false) return { ...data, ok: false, error: data.error || `HTTP ${response.status}` };
      return data;
    }

    function applyOptions(props) {
      return props && props.t ? props.t : fallbackT;
    }

    function TrackerIcon(props) {
      const size = props && props.size ? props.size : 16;
      return h(
        'svg',
        { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true' },
        h('circle', { cx: 6, cy: 5, r: 2.2 }),
        h('circle', { cx: 6, cy: 19, r: 2.2 }),
        h('circle', { cx: 18, cy: 8, r: 2.2 }),
        h('path', { d: 'M6 7.2v9.6' }),
        h('path', { d: 'M18 10.2c0 4.4-4.8 4.6-8.6 6' }),
      );
    }

    function safeLinkUrl(url) {
      const text = String(url || '').trim();
      return /^(?:https?:\/\/|mailto:)/i.test(text) ? text : '';
    }

    function renderInlineMarkdown(text) {
      const source = String(text ?? '');
      const nodes = [];
      let i = 0;
      let key = 0;
      while (i < source.length) {
        const rest = source.slice(i);
        let match;
        if ((match = /^`([^`\n]+)`/.exec(rest))) {
          nodes.push(h('code', { key: key++, style: { padding: '1px 4px', borderRadius: 4, background: 'rgba(127,127,127,.14)', fontFamily: 'ui-monospace,SFMono-Regular,Menlo,Consolas,monospace', fontSize: '0.95em' } }, match[1]));
          i += match[0].length;
          continue;
        }
        if ((match = /^!\[([^\]]*)\]\(([^)\s]+)(?:\s+["'][^"']*["'])?\)/.exec(rest))) {
          const url = safeLinkUrl(match[2]);
          if (url) nodes.push(h('a', { key: key++, href: url, target: '_blank', rel: 'noreferrer', style: styles.link }, match[1] || match[2]));
          else nodes.push(match[1] || match[2]);
          i += match[0].length;
          continue;
        }
        if ((match = /^\[([^\]]+)\]\(([^)\s]+)(?:\s+["'][^"']*["'])?\)/.exec(rest))) {
          const url = safeLinkUrl(match[2]);
          if (url) nodes.push(h('a', { key: key++, href: url, target: '_blank', rel: 'noreferrer', style: styles.link }, h('span', null, renderInlineMarkdown(match[1]))));
          else nodes.push(match[1]);
          i += match[0].length;
          continue;
        }
        if ((match = /^\*\*([^*\n]+)\*\*/.exec(rest)) || (match = /^__([^_\n]+)__/.exec(rest))) {
          nodes.push(h('strong', { key: key++ }, renderInlineMarkdown(match[1])));
          i += match[0].length;
          continue;
        }
        if ((match = /^~~([^~\n]+)~~/.exec(rest))) {
          nodes.push(h('del', { key: key++ }, renderInlineMarkdown(match[1])));
          i += match[0].length;
          continue;
        }
        if ((match = /^\*([^*\n]+)\*/.exec(rest)) || (match = /^_([^_\n]+)_/.exec(rest))) {
          nodes.push(h('em', { key: key++ }, renderInlineMarkdown(match[1])));
          i += match[0].length;
          continue;
        }
        if ((match = /^https?:\/\/[^\s<>()]+/.exec(rest))) {
          const url = match[0].replace(/[.,;:!?]+$/, '');
          nodes.push(h('a', { key: key++, href: url, target: '_blank', rel: 'noreferrer', style: styles.link }, url));
          i += url.length;
          continue;
        }
        if (rest[0] === '\n') {
          nodes.push(h('br', { key: key++ }));
          i += 1;
          continue;
        }
        const special = rest.slice(1).search(/[`*_~\[\]!\n]|https?:\/\//);
        const chunk = special < 0 ? rest : rest.slice(0, special + 1);
        nodes.push(chunk);
        i += chunk.length;
      }
      return nodes;
    }

    function renderMarkdownBlocks(text) {
      const lines = String(text ?? '').replace(/\r\n?/g, '\n').split('\n');
      const blocks = [];
      const tableSep = (line) => /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(line);
      const splitRow = (line) => line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((cell) => cell.trim());
      let i = 0;
      let key = 0;
      while (i < lines.length) {
        const line = lines[i];
        if (!line.trim()) { i += 1; continue; }
        if (/^\s*```/.test(line)) {
          const code = [];
          i += 1;
          while (i < lines.length && !/^\s*```/.test(lines[i])) { code.push(lines[i]); i += 1; }
          if (i < lines.length) i += 1;
          blocks.push(h('pre', { key: key++, style: styles.mdPre }, h('code', null, code.join('\n'))));
          continue;
        }
        const heading = /^\s{0,3}(#{1,6})\s+(.*)$/.exec(line);
        if (heading) {
          const level = Math.min(6, heading[1].length + 1);
          blocks.push(h(`h${level}`, { key: key++, style: { margin: '10px 0 6px', fontSize: level <= 3 ? 15 : level === 4 ? 14 : 13, lineHeight: '1.4em', fontWeight: 600 } }, ...renderInlineMarkdown(heading[2])));
          i += 1;
          continue;
        }
        if (/^\s*([-*_])(?:\s*\1){2,}\s*$/.test(line)) {
          blocks.push(h('hr', { key: key++, style: { border: 'none', borderTop: '1px solid var(--dsw-alias-border-secondary, rgba(31,35,40,.14))', margin: '10px 0' } }));
          i += 1;
          continue;
        }
        if (/^\s*>/.test(line)) {
          const quote = [];
          while (i < lines.length && /^\s*>/.test(lines[i])) { quote.push(lines[i].replace(/^\s*>\s?/, '')); i += 1; }
          blocks.push(h('blockquote', { key: key++, style: styles.mdQuote }, renderMarkdownBlocks(quote.join('\n'))));
          continue;
        }
        if (/^\s*[-*+]\s+/.test(line)) {
          const items = [];
          while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) { items.push(lines[i].replace(/^\s*[-*+]\s+/, '')); i += 1; }
          blocks.push(h('ul', { key: key++, style: { margin: '6px 0', paddingLeft: 20 } }, items.map((item, idx) => h('li', { key: idx, style: { margin: '2px 0' } }, ...renderInlineMarkdown(item)))));
          continue;
        }
        if (/^\s*\d+[.)]\s+/.test(line)) {
          const items = [];
          while (i < lines.length && /^\s*\d+[.)]\s+/.test(lines[i])) { items.push(lines[i].replace(/^\s*\d+[.)]\s+/, '')); i += 1; }
          blocks.push(h('ol', { key: key++, style: { margin: '6px 0', paddingLeft: 24 } }, items.map((item, idx) => h('li', { key: idx, style: { margin: '2px 0' } }, ...renderInlineMarkdown(item)))));
          continue;
        }
        if (line.includes('|') && i + 1 < lines.length && tableSep(lines[i + 1])) {
          const headers = splitRow(line);
          i += 2;
          const rows = [];
          while (i < lines.length && lines[i].trim() && lines[i].includes('|')) { rows.push(splitRow(lines[i])); i += 1; }
          blocks.push(h(
            'div',
            { key: key++, style: { overflowX: 'auto', margin: '8px 0' } },
            h(
              'table',
              { style: styles.mdTable },
              h('thead', null, h('tr', null, headers.map((cell, idx) => h('th', { key: idx, style: styles.mdTh }, ...renderInlineMarkdown(cell))))),
              h('tbody', null, rows.map((row, rIdx) => h('tr', { key: rIdx }, headers.map((_, cIdx) => h('td', { key: cIdx, style: styles.mdTd }, ...renderInlineMarkdown(row[cIdx] ?? '')))))),
            ),
          ));
          continue;
        }
        const para = [];
        while (i < lines.length && lines[i].trim() && !/^\s*(?:```|#{1,6}\s|>|[-*+]\s|\d+[.)]\s)/.test(lines[i]) && !(lines[i].includes('|') && i + 1 < lines.length && tableSep(lines[i + 1]))) {
          para.push(lines[i]);
          i += 1;
        }
        blocks.push(h('p', { key: key++, style: { margin: '6px 0', whiteSpace: 'pre-wrap' } }, ...renderInlineMarkdown(para.join('\n'))));
      }
      return blocks;
    }

    function PrTrackerPanel(props) {
      const t = applyOptions(props);
      const openSession = props && props.openSession;
      const loadModelCatalog = props && props.loadModelCatalog;
      const [snapshot, setSnapshot] = React.useState({ prs: [], authError: '', updatedAt: '', configured: null, loading: true });
      const [selectedKey, setSelectedKey] = React.useState(null);
      const [detail, setDetail] = React.useState(null);
      const [detailLoading, setDetailLoading] = React.useState(false);
      const [busy, setBusy] = React.useState('');
      const [error, setError] = React.useState('');
      const [notice, setNotice] = React.useState('');
      const [showAll, setShowAll] = React.useState(false);
      const [selectedSha, setSelectedSha] = React.useState('');
      const [addInput, setAddInput] = React.useState('');
      const [showConfig, setShowConfig] = React.useState(false);
      const [configLoading, setConfigLoading] = React.useState(false);
      const [configBusy, setConfigBusy] = React.useState(false);
      const [configError, setConfigError] = React.useState('');
      const [modelGroups, setModelGroups] = React.useState([]);
      const [modelsError, setModelsError] = React.useState('');
      const [configForm, setConfigForm] = React.useState({
        localRepoRoot: '',
        localPathTemplates: '',
        pollIntervalSeconds: '60',
        autoAnalysis: true,
        analysisTimeoutSeconds: '600',
        analysisModel: '',
        installDependencies: 'on-demand',
      });
      const mounted = React.useRef(true);

      React.useEffect(() => () => { mounted.current = false; }, []);

      const applySnapshot = (next) => {
        if (!mounted.current || !next) return;
        setSnapshot((old) => ({
          ...old,
          prs: Array.isArray(next.prs) ? next.prs : old.prs,
          authError: typeof next.authError === 'string' ? next.authError : old.authError,
          updatedAt: typeof next.updatedAt === 'string' ? next.updatedAt : old.updatedAt,
          configured: typeof next.configured === 'boolean' ? next.configured : old.configured,
          loading: false,
        }));
      };

      const loadSnapshot = React.useCallback(async () => {
        setSnapshot((old) => ({ ...old, loading: true }));
        try {
          const data = await apiRequest('/state', { method: 'GET' });
          if (!data.ok) {
            if (mounted.current) {
              setError(data.error || fallbackT('error.load'));
              setSnapshot((old) => ({ ...old, loading: false }));
            }
            return;
          }
          if (mounted.current) {
            setSnapshot({
              prs: data.state?.prs || [],
              authError: data.state?.authError || '',
              updatedAt: data.state?.updatedAt || '',
              configured: typeof data.state?.configured === 'boolean' ? data.state.configured : null,
              loading: false,
            });
          }
        } catch (err) {
          if (mounted.current) {
            setError(String(err?.message || err));
            setSnapshot((old) => ({ ...old, loading: false }));
          }
        }
      }, []);

      React.useEffect(() => {
        void loadSnapshot();
        const timer = setInterval(() => { void loadSnapshot(); }, 15000);
        return () => clearInterval(timer);
      }, [loadSnapshot]);

      React.useEffect(() => {
        if (!selectedKey) {
          setDetail(null);
          return undefined;
        }
        let cancelled = false;
        setDetailLoading(true);
        apiRequest(`/pr?key=${encodeURIComponent(selectedKey)}`, { method: 'GET' })
          .then((data) => {
            if (cancelled || !mounted.current) return;
            if (data.ok) {
              setDetail(data.pr);
              setSnapshot((old) => ({
                ...old,
                prs: old.prs.map((pr) => (pr.key === selectedKey ? { ...pr, newCount: 0 } : pr)),
              }));
            } else {
              setError(data.error || fallbackT('error.loadDetail'));
            }
          })
          .catch((err) => {
            if (!cancelled && mounted.current) setError(String(err?.message || err));
          })
          .finally(() => {
            if (!cancelled && mounted.current) setDetailLoading(false);
          });
        return () => { cancelled = true; };
      }, [selectedKey]);

      const analysisStatus = detail && detail.analysis ? detail.analysis.status : '';
      React.useEffect(() => {
        if (!selectedKey || analysisStatus !== 'running') return undefined;
        let cancelled = false;
        const timer = setInterval(() => {
          apiRequest(`/pr?key=${encodeURIComponent(selectedKey)}`, { method: 'GET' })
            .then((data) => {
              if (cancelled || !mounted.current) return;
              if (data.ok && data.pr) setDetail(data.pr);
            })
            .catch(() => {});
        }, 3000);
        return () => { cancelled = true; clearInterval(timer); };
      }, [selectedKey, analysisStatus]);

      const openDetail = (key) => {
        setSelectedKey(key);
        setDetail(null);
        setShowAll(false);
        setSelectedSha('');
        setNotice('');
        setError('');
      };

      const backToList = () => {
        setSelectedKey(null);
        setDetail(null);
        setBusy('');
        setNotice('');
        setError('');
        void loadSnapshot();
      };

      const refresh = async (key) => {
        setBusy(key ? 'refresh-one' : 'refresh');
        setError('');
        setNotice('');
        try {
          const data = await apiRequest('/refresh', { method: 'POST', body: JSON.stringify(key ? { key } : {}) });
          if (data.state) applySnapshot(data.state);
          if (data.ok) {
            if (key) {
              if (data.pr) setDetail(data.pr);
              if (data.warning) setError(data.warning);
            }
            setNotice(t('msg.refreshed'));
          } else {
            setError(data.error || t('error.refresh'));
          }
          if (!key) await loadSnapshot();
        } catch (err) {
          setError(String(err?.message || err));
        } finally {
          setBusy('');
        }
      };

      const addPr = async () => {
        if (busy === 'add') return;
        const input = addInput.trim();
        if (!input) {
          setError(t('error.addEmpty'));
          return;
        }
        setBusy('add');
        setError('');
        setNotice('');
        try {
          const data = await apiRequest('/add', { method: 'POST', body: JSON.stringify({ input }) });
          if (data.state) applySnapshot(data.state);
          if (data.ok) {
            setAddInput('');
            setNotice(data.existing ? t('msg.exists') : t('msg.added'));
            if (data.warning) setError(data.warning);
            await loadSnapshot();
          } else {
            setError(data.error || t('error.add'));
          }
        } catch (err) {
          setError(String(err?.message || err));
        } finally {
          setBusy('');
        }
      };

      const configToForm = (config) => ({
        localRepoRoot: String(config?.localRepoRoot || ''),
        localPathTemplates: Array.isArray(config?.localPathTemplates) ? config.localPathTemplates.join('\n') : '',
        pollIntervalSeconds: String(config?.pollIntervalSeconds ?? 60),
        autoAnalysis: config?.autoAnalysis !== false,
        analysisTimeoutSeconds: String(config?.analysisTimeoutSeconds ?? 600),
        analysisModel: config?.analysisModel && typeof config.analysisModel === 'object'
          ? (config.analysisModel.provider && config.analysisModel.model
            ? `${config.analysisModel.provider}/${config.analysisModel.model}`
            : '')
          : (typeof config?.analysisModel === 'string' ? config.analysisModel : ''),
        installDependencies: ['on-demand', 'before-fix', 'never'].includes(config?.installDependencies)
          ? config.installDependencies
          : 'on-demand',
      });

      const openConfig = async () => {
        setShowConfig(true);
        setConfigError('');
        setModelsError('');
        setConfigLoading(true);
        const [configResult, modelsResult] = await Promise.allSettled([
          apiRequest('/config', { method: 'GET' }),
          typeof loadModelCatalog === 'function' ? loadModelCatalog() : Promise.reject(new Error(t('configModelLoadError'))),
        ]);
        if (configResult.status === 'fulfilled') {
          const data = configResult.value;
          if (data.ok) setConfigForm(configToForm(data.config));
          else setConfigError(data.error || t('error.configLoad'));
        } else {
          setConfigError(String(configResult.reason?.message || configResult.reason));
        }
        if (modelsResult.status === 'fulfilled') {
          const catalog = modelsResult.value || {};
          const groups = Array.isArray(catalog.groups)
            ? catalog.groups.filter((group) => group && Array.isArray(group.models))
            : [];
          setModelGroups(groups);
        } else {
          setModelGroups([]);
          setModelsError(String(modelsResult.reason?.message || modelsResult.reason));
        }
        setConfigLoading(false);
      };

      const updateConfigField = (field, value) => {
        setConfigForm((old) => ({ ...old, [field]: value }));
      };

      const saveConfig = async () => {
        if (configBusy || configLoading) return;
        setConfigBusy(true);
        setConfigError('');
        setError('');
        setNotice('');
        try {
          const payload = {
            localRepoRoot: String(configForm.localRepoRoot || '').trim(),
            localPathTemplates: String(configForm.localPathTemplates || '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean),
            pollIntervalSeconds: Number(configForm.pollIntervalSeconds),
            autoAnalysis: Boolean(configForm.autoAnalysis),
            analysisTimeoutSeconds: Number(configForm.analysisTimeoutSeconds),
            analysisModel: String(configForm.analysisModel || '').trim() || null,
            installDependencies: String(configForm.installDependencies || 'on-demand'),
          };
          const data = await apiRequest('/config', { method: 'POST', body: JSON.stringify(payload) });
          if (data.state) applySnapshot(data.state);
          if (data.ok) {
            setShowConfig(false);
            setNotice(t('msg.configSaved'));
            await loadSnapshot();
          } else {
            setConfigError(data.error || t('error.config'));
          }
        } catch (err) {
          setConfigError(String(err?.message || err));
        } finally {
          setConfigBusy(false);
        }
      };

      const pullComments = async (key) => {
        setBusy('pull');
        setError('');
        setNotice('');
        try {
          const data = await apiRequest('/pull', { method: 'POST', body: JSON.stringify({ key }) });
          if (data.state) applySnapshot(data.state);
          if (data.pr) setDetail(data.pr);
          if (data.ok) setNotice(t('msg.pulled'));
          else setError(data.error || t('error.pull'));
        } catch (err) {
          setError(String(err?.message || err));
        } finally {
          setBusy('');
        }
      };

      const setDecision = async (key, commentId, decision) => {
        setBusy('decision');
        setError('');
        setNotice('');
        try {
          const data = await apiRequest('/decision', {
            method: 'POST',
            body: JSON.stringify({ key, commentId, decision }),
          });
          if (data.state) applySnapshot(data.state);
          if (data.ok && data.pr) setDetail(data.pr);
          if (!data.ok) setError(data.error || t('error.loadDetail'));
        } catch (err) {
          setError(String(err?.message || err));
        } finally {
          setBusy('');
        }
      };

      const analyze = async (key) => {
        setBusy('analyze');
        setError('');
        setNotice('');
        try {
          const data = await apiRequest('/analyze', { method: 'POST', body: JSON.stringify({ key }) });
          if (data.state) applySnapshot(data.state);
          if (data.pr) setDetail(data.pr);
          if (data.ok) setNotice(t('msg.analyzed'));
          else setError(data.error || t('error.analyze'));
        } catch (err) {
          setError(String(err?.message || err));
        } finally {
          setBusy('');
        }
      };

      const startFix = async (key) => {
        const ids = ((detail && detail.comments) || [])
          .filter((comment) => comment.isAi && comment.isReview && !comment.resolved && comment.decision === 'needs-fix')
          .map((comment) => comment.id);
        if (ids.length === 0) {
          setError(t('noNeedsFix'));
          return;
        }
        setBusy('fix');
        setError('');
        setNotice('');
        try {
          const data = await apiRequest('/fix', { method: 'POST', body: JSON.stringify({ key, commentIds: ids }) });
          if (data.ok) {
            setNotice(t('msg.sessionCreated'));
            if (data.sessionId && typeof openSession === 'function') openSession(data.sessionId);
          } else {
            setError(data.error || t('error.fix'));
            if (data.sessionId) setNotice(`${t('msg.sessionCreated')} ${data.sessionId}`);
          }
        } catch (err) {
          setError(String(err?.message || err));
        } finally {
          setBusy('');
        }
      };

      const deletePr = async (key) => {
        if (typeof window !== 'undefined' && typeof window.confirm === 'function' && !window.confirm(t('deleteConfirm'))) return;
        setBusy(`delete:${key}`);
        setError('');
        setNotice('');
        try {
          const data = await apiRequest('/delete', { method: 'POST', body: JSON.stringify({ key }) });
          if (data.state) applySnapshot(data.state);
          if (!data.ok) {
            setError(data.error || t('error.delete'));
            return;
          }
          setSnapshot((old) => ({ ...old, prs: old.prs.filter((pr) => pr.key !== key) }));
          if (selectedKey === key) {
            setSelectedKey(null);
            setDetail(null);
          }
          setNotice(t('msg.deleted'));
        } catch (err) {
          setError(String(err?.message || err));
        } finally {
          setBusy('');
        }
      };

      const copyPrLink = async (url) => {
        const text = String(url || '').trim();
        if (!text) {
          setError(t('error.copy'));
          return;
        }
        setError('');
        setNotice('');
        try {
          if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
            await navigator.clipboard.writeText(text);
          } else if (typeof document !== 'undefined') {
            const area = document.createElement('textarea');
            area.value = text;
            area.setAttribute('readonly', '');
            area.style.position = 'fixed';
            area.style.opacity = '0';
            document.body.appendChild(area);
            area.select();
            const ok = typeof document.execCommand === 'function' ? document.execCommand('copy') : false;
            document.body.removeChild(area);
            if (!ok) throw new Error('copy failed');
          } else {
            throw new Error('copy unavailable');
          }
          setNotice(t('msg.copied'));
        } catch {
          setError(t('error.copy'));
        }
      };

      const renderMessages = () => h(
        React.Fragment,
        null,
        snapshot.configured === false ? h(
          'div',
          { style: styles.bannerWarn, role: 'status' },
          h('span', null, t('configRequired')),
          h('button', {
            type: 'button',
            style: { ...styles.linkBtn, marginLeft: 8 },
            onClick: () => { void openConfig(); },
          }, t('configOpen')),
        ) : null,
        snapshot.authError ? h('div', { style: styles.bannerWarn, role: 'status' }, snapshot.authError) : null,
        error ? h(
          'div',
          { style: styles.bannerError, role: 'alert' },
          h('span', null, error),
          h('button', { type: 'button', style: styles.linkBtn, onClick: () => setError('') }, t('dismiss')),
        ) : null,
        notice ? h('div', { style: styles.bannerOk, role: 'status' }, notice) : null,
      );

      const renderRow = (pr) => h(
        'div',
        { key: pr.key, style: { ...styles.row, cursor: 'default' } },
        h(
          'button',
          {
            type: 'button',
            style: styles.rowOpen,
            onClick: () => openDetail(pr.key),
          },
          h(
            'div',
            { style: styles.rowMain },
            h(
              'div',
              { style: styles.rowTop },
              h('span', { style: styles.repo }, pr.repo),
              h('span', { style: styles.prnum }, `#${pr.number}`),
              h('span', { style: styles.title }, pr.title || ''),
            ),
            h(
              'div',
              { style: styles.rowMeta },
              h('span', null, `${t('branch')}: ${pr.branch || '—'} → ${pr.base || '—'}`),
              pr.author ? h('span', null, `${t('author')}: ${pr.author}`) : null,
              h('span', null, `${t('aiComments')}: ${pr.aiCount || 0}`),
              pr.commentsPulledAt ? h('span', null, `${t('commentsPulledAt')}: ${formatTime(pr.commentsPulledAt)}`) : null,
            ),
          ),
          h(
            'div',
            { style: styles.badges },
            h(Badge, { tone: pr.state }, stateLabel(t, pr.state)),
            h(Badge, { tone: pr.pipelineStatus }, `${t('pipelineShort')} ${pipelineLabel(t, pr.pipelineStatus)}`),
            pr.mergeable ? h(Badge, { tone: 'success' }, t('mergeable')) : null,
            pr.needsFixCount > 0 ? h(Badge, { tone: 'needs' }, `${t('needsFix')} ${pr.needsFixCount}`) : null,
            pr.newCount > 0 ? h(Badge, { tone: 'new' }, `+${pr.newCount} ${t('newComments')}`) : null,
            pr.analysisStatus === 'running' ? h(Badge, { tone: 'running' }, t('analyzing')) : null,
            pr.notify && ((pr.notify.pipeline && pr.notify.pipeline.error) || (pr.notify.review && pr.notify.review.error))
              ? h(Badge, { tone: 'failed' }, t('notifyError'))
              : null,
            pr.error ? h(Badge, { tone: 'failed' }, t('stateError')) : null,
          ),
        ),
        h(
          'button',
          {
            type: 'button',
            style: { ...styles.smallBtn, flexShrink: 0 },
            disabled: !pr.url,
            onClick: (event) => { event.stopPropagation(); void copyPrLink(pr.url); },
          },
          t('copyLink'),
        ),
        h(
          'button',
          {
            type: 'button',
            style: { ...styles.smallBtn, color: '#cf222e', flexShrink: 0 },
            disabled: busy === `delete:${pr.key}`,
            onClick: (event) => { event.stopPropagation(); void deletePr(pr.key); },
          },
          busy === `delete:${pr.key}` ? t('deleting') : t('delete'),
        ),
      );

      const renderConfigModal = () => {
        if (!showConfig) return null;
        const inputStyle = { ...styles.input, flex: 'none', width: '100%' };
        return h(
          'div',
          { style: styles.modalOverlay, role: 'dialog', 'aria-modal': 'true', 'aria-label': t('configTitle') },
          h(
            'div',
            { style: styles.modal },
            h(
              'div',
              { style: styles.modalHead },
              h('h2', { style: styles.h2 }, t('configTitle')),
              h('button', { type: 'button', style: styles.linkBtn, disabled: configBusy, onClick: () => { if (!configBusy) setShowConfig(false); } }, t('dismiss')),
            ),
            configLoading
              ? h('div', { style: styles.muted }, t('configLoading'))
              : h(
                  React.Fragment,
                  null,
                  h(
                    'div',
                    { style: styles.field },
                    h('label', { style: styles.fieldLabel }, t('configLocalRoot')),
                    h('input', {
                      type: 'text',
                      value: configForm.localRepoRoot,
                      onChange: (event) => updateConfigField('localRepoRoot', event.target.value),
                      style: inputStyle,
                      'aria-label': t('configLocalRoot'),
                    }),
                    h('span', { style: styles.fieldHint }, t('configLocalRootHint')),
                  ),
                  h(
                    'div',
                    { style: styles.field },
                    h('label', { style: styles.fieldLabel }, t('configTemplates')),
                    h('textarea', {
                      value: configForm.localPathTemplates,
                      onChange: (event) => updateConfigField('localPathTemplates', event.target.value),
                      rows: 3,
                      style: styles.textarea,
                      'aria-label': t('configTemplates'),
                    }),
                    h('span', { style: styles.fieldHint }, t('configTemplatesHint')),
                  ),
                  h(
                    'div',
                    { style: styles.field },
                    h('label', { style: styles.fieldLabel }, t('configPoll')),
                    h('input', {
                      type: 'number',
                      min: 10,
                      max: 3600,
                      value: configForm.pollIntervalSeconds,
                      onChange: (event) => updateConfigField('pollIntervalSeconds', event.target.value),
                      style: inputStyle,
                      'aria-label': t('configPoll'),
                    }),
                    h('span', { style: styles.fieldHint }, t('configPollHint')),
                  ),
                  h(
                    'div',
                    { style: styles.field },
                    h(
                      'label',
                      { style: styles.checkboxRow },
                      h('input', {
                        type: 'checkbox',
                        checked: Boolean(configForm.autoAnalysis),
                        onChange: (event) => updateConfigField('autoAnalysis', event.target.checked),
                      }),
                      t('configAutoAnalysis'),
                    ),
                  ),
                  h(
                    'div',
                    { style: styles.field },
                    h('label', { style: styles.fieldLabel }, t('configAnalysisTimeout')),
                    h('input', {
                      type: 'number',
                      min: 30,
                      max: 3600,
                      value: configForm.analysisTimeoutSeconds,
                      onChange: (event) => updateConfigField('analysisTimeoutSeconds', event.target.value),
                      style: inputStyle,
                      'aria-label': t('configAnalysisTimeout'),
                    }),
                  ),
                  h(
                    'div',
                    { style: styles.field },
                    h('label', { style: styles.fieldLabel }, t('configAnalysisModel')),
                    h(
                      'select',
                      {
                        value: configForm.analysisModel,
                        onChange: (event) => updateConfigField('analysisModel', event.target.value),
                        style: inputStyle,
                        'aria-label': t('configAnalysisModel'),
                      },
                      h('option', { value: '' }, t('configAnalysisModelDefault')),
                      ...(() => {
                        const selected = String(configForm.analysisModel || '');
                        const known = new Set();
                        const options = [];
                        for (const group of modelGroups) {
                          const groupId = String(group.id || '');
                          const modelOptions = [];
                          for (const model of group.models) {
                            const modelId = model && model.id !== undefined ? String(model.id) : '';
                            if (!groupId || !modelId) continue;
                            const value = `${groupId}/${modelId}`;
                            known.add(value);
                            modelOptions.push(h('option', { key: value, value }, `${model.name || modelId} (${group.name || groupId})`));
                          }
                          if (modelOptions.length > 0) {
                            options.push(h('optgroup', { key: groupId, label: String(group.name || groupId) }, modelOptions));
                          }
                        }
                        if (selected && !known.has(selected)) {
                          options.push(h('option', { key: `current:${selected}`, value: selected }, `${selected} (${t('configAnalysisModelCurrent')})`));
                        }
                        return options;
                      })(),
                    ),
                    h(
                      'span',
                      { style: styles.fieldHint },
                      modelsError ? `${t('configModelLoadError')}: ${modelsError}` : t('configAnalysisModelHint'),
                    ),
                  ),
                  h(
                    'div',
                    { style: styles.field },
                    h('label', { style: styles.fieldLabel }, t('configInstallDependencies')),
                    h(
                      'select',
                      {
                        value: configForm.installDependencies,
                        onChange: (event) => updateConfigField('installDependencies', event.target.value),
                        style: inputStyle,
                        'aria-label': t('configInstallDependencies'),
                      },
                      h('option', { value: 'on-demand' }, t('install.on-demand')),
                      h('option', { value: 'before-fix' }, t('install.before-fix')),
                      h('option', { value: 'never' }, t('install.never')),
                    ),
                    h('span', { style: styles.fieldHint }, t('configInstallDependenciesHint')),
                  ),
                ),
            configError ? h('div', { style: styles.modalError, role: 'alert' }, configError) : null,
            h(
              'div',
              { style: styles.modalActions },
              h('button', { type: 'button', style: styles.btn, disabled: configBusy, onClick: () => setShowConfig(false) }, t('configCancel')),
              h(
                'button',
                { type: 'button', style: styles.btnPrimary, disabled: configBusy || configLoading, onClick: () => { void saveConfig(); } },
                configBusy ? t('configSaving') : t('configSave'),
              ),
            ),
          ),
        );
      };

      if (!selectedKey) {
        const configured = snapshot.configured !== false;
        const prs = [...(snapshot.prs || [])].sort((a, b) => {
          const ta = Date.parse(a.createdAt || a.recordedAt || '') || 0;
          const tb = Date.parse(b.createdAt || b.recordedAt || '') || 0;
          if (tb !== ta) return tb - ta;
          return String(b.recordedAt || '').localeCompare(String(a.recordedAt || ''));
        });
        return h(
          'div',
          { style: styles.page, className: 'dsh-pr-tracker' },
          h(
            'div',
            { style: styles.header },
            h('div', null, h('h1', { style: styles.h1 }, t('title')), h('div', { style: styles.subtitle }, t('subtitle'))),
            h(
              'div',
              { style: styles.headerActions },
              h('span', { style: styles.meta }, `${t('lastUpdated')}: ${snapshot.updatedAt ? formatTime(snapshot.updatedAt) : t('never')}`),
              h('button', { type: 'button', style: styles.btn, onClick: () => { void openConfig(); } }, t('config')),
              h('button', { type: 'button', style: styles.btn, disabled: busy === 'refresh' || !configured, onClick: () => { void refresh(''); } }, busy === 'refresh' ? t('refreshing') : t('refresh')),
            ),
          ),
          h(
            'div',
            { style: styles.addForm },
            h('input', {
              type: 'text',
              value: addInput,
              onChange: (event) => setAddInput(event.target.value),
              onKeyDown: (event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  void addPr();
                }
              },
              placeholder: t('addPlaceholder'),
              'aria-label': t('addPr'),
              disabled: !configured,
              style: styles.input,
            }),
            h(
              'button',
              { type: 'button', style: styles.btn, disabled: busy === 'add' || !configured, onClick: () => { void addPr(); } },
              busy === 'add' ? t('adding') : t('addPr'),
            ),
          ),
          renderMessages(),
          snapshot.loading && prs.length === 0
              ? h('div', { style: styles.empty }, t('loading'))
              : (prs.length === 0
                ? h('div', { style: styles.empty }, t('empty'))
                : h('div', { style: styles.list, className: 'dsh-pr-tracker-list' }, prs.map(renderRow))),
          renderConfigModal(),
        );
      }

      const d = detail;
      const configured = snapshot.configured !== false;
      const comments = (d && d.comments) || [];
      const visibleComments = showAll ? comments : comments.filter((comment) => comment.isReview);
      const fixCount = comments.filter((comment) => comment.isAi && comment.isReview && !comment.resolved && comment.decision === 'needs-fix').length;

      const info = (label, value) => h(
        'div',
        { style: styles.infoItem },
        h('span', { style: styles.infoLabel }, label),
        h('span', { style: styles.infoValue }, value),
      );
      const notifyLine = (item) => {
        if (!item) return t('notifyNotSent');
        const parts = [];
        if (item.sentAt) parts.push(`${t('notifySent')}: ${formatTime(item.sentAt)}`);
        if (item.error) parts.push(`${t('notifyError')}: ${item.error}`);
        return parts.length > 0 ? parts.join(' · ') : t('notifyNotSent');
      };

      const renderDetailBody = () => {
        if (!d) return h('div', { style: styles.empty }, detailLoading ? t('loading') : t('emptyDetail'));
        const runs = d.runs || [];
        const runTime = (run) => Date.parse(run.createdAt || run.updatedAt || '') || 0;
        const runGroups = [];
        const groupBySha = new Map();
        for (const run of runs) {
          const sha = String(run.headSha || run.head_sha || run.sha || '');
          let group = groupBySha.get(sha);
          if (!group) {
            group = { sha, runs: [], latest: 0 };
            groupBySha.set(sha, group);
            runGroups.push(group);
          }
          group.runs.push(run);
          group.latest = Math.max(group.latest, runTime(run));
        }
        runGroups.sort((a, b) => b.latest - a.latest);
        const activeGroup = runGroups.find((group) => group.sha === selectedSha) || runGroups[0] || null;
        const shownRuns = activeGroup
          ? [...activeGroup.runs].sort((a, b) => runTime(b) - runTime(a))
          : [];
        const analysis = d.analysis || {};
        const analysisItems = new Map((analysis.items || []).map((item) => [String(item.commentId), item]));
        const analysisComments = comments.filter((comment) => comment.isReview);
        const verdictTone = (verdict) => (verdict === 'needs-fix' ? 'needs' : (verdict === 'resolved' ? 'resolved' : (verdict === 'no-fix' ? 'success' : (verdict === 'uncertain' ? 'running' : 'neutral'))));
        const verdictLabel = (verdict) => t(`verdict.${['needs-fix', 'no-fix', 'uncertain', 'resolved', 'pending'].includes(verdict) ? verdict : 'pending'}`);
        const renderAnalysisSection = () => h(
          'section',
          { style: styles.section },
          h(
            'div',
            { style: styles.sectionHead },
            h(
              'div',
              { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
              h('h2', { style: styles.h2 }, t('analysis')),
              analysis.status === 'running'
                ? h(Badge, { tone: 'running' }, t('analyzing'))
                : (analysis.status === 'error'
                  ? h(Badge, { tone: 'failed' }, t('analysisError'))
                  : (analysis.status === 'done' ? null : h(Badge, { tone: 'neutral' }, t('analysisIdle')))),
              analysis.status === 'done' && analysis.stale ? h(Badge, { tone: 'running' }, t('analysisStale')) : null,
              analysis.usedLatest ? h(Badge, { tone: 'resolved' }, t('analysisUsedLatest')) : null,
              analysis.worktreeDir && analysis.sourceCommit && d.headSha && analysis.sourceCommit !== d.headSha
                ? h(Badge, { tone: 'running' }, t('analysisWorktreeStale'))
                : null,
            ),
            h(
              'div',
              { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
              analysis.finishedAt ? h('span', { style: styles.meta }, `${t('analyzeFinished')}: ${formatTime(analysis.finishedAt)}`) : null,
              h(
                'button',
                {
                  type: 'button',
                  style: styles.btn,
                  disabled: Boolean(busy) || analysis.status === 'running' || !configured,
                  onClick: () => { void analyze(selectedKey); },
                },
                busy === 'analyze' ? t('analyzeBusy') : t('analyze'),
              ),
            ),
          ),
          h('div', { style: styles.muted }, t('analysisNote')),
          (analysis.worktreeDir || analysis.sourceCommit || d.workspaceDir)
            ? h(
              'div',
              { style: styles.muted },
              [
                d.workspaceDir ? `${t('workspaceDir')}: ${d.workspaceDir}` : '',
                analysis.worktreeDir ? `${t('analysisWorktree')}: ${analysis.worktreeDir}` : '',
                analysis.sourceCommit ? `${t('sourceCommit')}: ${analysis.sourceCommit}` : '',
              ].filter(Boolean).join(' · '),
            )
            : null,
          analysis.summary ? h('div', { style: styles.analysisSummary }, renderMarkdownBlocks(analysis.summary)) : null,
          analysis.error ? h('div', { style: styles.bannerError }, analysis.error) : null,
          analysis.status === 'done' && analysis.stale ? h('div', { style: styles.bannerWarn }, t('analysisStale')) : null,
          analysisComments.length === 0
            ? h('div', { style: styles.muted }, t('analysisEmpty'))
            : h(
              'div',
              { style: styles.analysisWrap },
              h(
                'table',
                { style: styles.analysisTable },
                h(
                  'thead',
                  null,
                  h(
                    'tr',
                    null,
                    h('th', { style: styles.analysisTh }, t('table.comment')),
                    h('th', { style: styles.analysisTh }, t('table.position')),
                    h('th', { style: styles.analysisTh }, t('table.verdict')),
                    h('th', { style: styles.analysisTh }, t('table.reason')),
                  ),
                ),
                h(
                  'tbody',
                  null,
                  analysisComments.map((comment) => {
                    const item = analysisItems.get(String(comment.id));
                    const verdict = comment.resolved ? 'resolved' : (item ? item.verdict : 'pending');
                    const body = String(comment.body || '').replace(/\s+/g, ' ').trim();
                    const excerpt = body.length > 160 ? `${body.slice(0, 160)}…` : body;
                    return h(
                      'tr',
                      { key: comment.id },
                      h(
                        'td',
                        { style: styles.analysisTd },
                        h('div', { style: styles.meta }, comment.author || '—'),
                        h('div', null, excerpt || '—'),
                        comment.url ? h('a', { style: styles.link, href: comment.url, target: '_blank', rel: 'noreferrer' }, t('openLink')) : null,
                      ),
                      h('td', { style: styles.analysisTd }, renderCommentLocation(comment, t, '—')),
                      h(
                        'td',
                        { style: styles.analysisTd },
                        h(Badge, { tone: verdictTone(verdict) }, verdictLabel(verdict)),
                        comment.manualDecision ? h('span', { style: { ...styles.meta, marginLeft: 4 } }, 'manual') : null,
                      ),
                      h(
                        'td',
                        { style: styles.analysisTd },
                        comment.resolved
                          ? h('span', { style: styles.meta }, t('resolved'))
                          : (item
                            ? h(
                              React.Fragment,
                              null,
                              item.reason ? h('div', { style: { whiteSpace: 'pre-wrap' } }, ...renderInlineMarkdown(item.reason)) : null,
                              item.suggestion ? h('div', { style: { ...styles.meta, marginTop: 4, whiteSpace: 'pre-wrap' } }, ...renderInlineMarkdown(item.suggestion)) : null,
                            )
                            : h('span', { style: styles.meta }, analysis.status === 'running' ? t('analyzing') : t('analysisPending'))),
                      ),
                    );
                  }),
                ),
              ),
            ),
        );
        return h(
          React.Fragment,
          null,
          h(
            'div',
            { style: styles.pageActions },
            h('button', { type: 'button', style: styles.btn, disabled: Boolean(busy) || !configured, onClick: () => { void refresh(selectedKey); } }, busy === 'refresh-one' ? t('refreshing') : t('refresh')),
            h('button', { type: 'button', style: styles.btn, disabled: Boolean(busy) || !configured, onClick: () => { void pullComments(selectedKey); } }, busy === 'pull' ? t('pullBusy') : t('pull')),
            h('button', { type: 'button', style: styles.btnPrimary, disabled: Boolean(busy) || fixCount === 0 || !configured, onClick: () => { void startFix(selectedKey); } }, busy === 'fix' ? t('fixBusy') : `${t('fix')} (${fixCount})`),
            d.url ? h('button', { type: 'button', style: styles.btn, onClick: () => { void copyPrLink(d.url); } }, t('copyLink')) : null,
          ),
          h(
            'div',
            { style: styles.infoGrid },
            info(t('prState'), h(Badge, { tone: d.state }, stateLabel(t, d.state))),
            info(t('pipeline'), h(Badge, { tone: d.pipelineStatus }, pipelineLabel(t, d.pipelineStatus))),
            info(t('branch'), d.branch || '—'),
            info(t('base'), d.base || '—'),
            info(t('author'), d.author || '—'),
            info(t('cwd'), d.cwd || '—'),
            info(t('repoPath'), d.repoPath || '—'),
            info(t('workspaceDir'), d.workspaceDir || '—'),
            info(t('analysisWorktree'), (d.analysis && d.analysis.worktreeDir) || '—'),
            info(t('fixWorktree'), d.fixWorktreeDir || '—'),
            info(t('fixBranch'), d.fixBranch || '—'),
            info(t('fixSession'), d.fixSessionId || '—'),
            info(t('lastUpdated'), formatTime(d.lastRefreshedAt)),
            info(t('commentsPulledAt'), formatTime(d.commentsPulledAt)),
            info(t('notifyPipeline'), notifyLine(d.notify && d.notify.pipeline)),
            info(t('notifyReview'), notifyLine(d.notify && d.notify.review)),
          ),
          d.error ? h('div', { style: styles.bannerError }, d.error) : null,
          d.pipeline && d.pipeline.error ? h('div', { style: styles.bannerWarn }, d.pipeline.error) : null,
          d.commentsError ? h('div', { style: styles.bannerWarn }, d.commentsError) : null,
          d.fixDirty ? h('div', { style: styles.bannerWarn }, t('fixWorktreeDirty')) : null,
          d.fixStale ? h('div', { style: styles.bannerWarn }, t('fixWorktreeStale')) : null,
          h(
            'section',
            { style: styles.section },
            h(
              'div',
              { style: styles.sectionHead },
              h(
                'h2',
                { style: styles.h2 },
                `${t('pipelineRuns')} (${shownRuns.length}${runGroups.length > 1 ? `/${runs.length}` : ''})`,
              ),
              runGroups.length > 0
                ? h(
                    'select',
                    {
                      value: activeGroup ? activeGroup.sha : '',
                      onChange: (event) => setSelectedSha(event.target.value),
                      'aria-label': t('selectSha'),
                      style: { padding: '4px 8px', borderRadius: 7, border: '1px solid var(--dsw-alias-border-secondary, rgba(31,35,40,.2))', background: 'var(--dsw-alias-bg-primary, transparent)', color: 'inherit', fontSize: 12 },
                    },
                    runGroups.map((group) => h(
                      'option',
                      { key: group.sha || 'unknown', value: group.sha },
                      group.sha ? group.sha.slice(0, 8) : t('unknownSha'),
                    )),
                  )
                : null,
            ),
            runs.length === 0
              ? h('div', { style: styles.muted }, t('noRuns'))
              : h(
                React.Fragment,
                null,
                shownRuns.map((run) => h(
                  'div',
                  { key: run.id || `${run.name}-${run.createdAt}`, style: styles.run },
                  h(
                    'div',
                    { style: { minWidth: 0 } },
                    run.url
                      ? h('a', { style: { ...styles.runName, ...styles.runLink, display: 'block' }, href: run.url, target: '_blank', rel: 'noreferrer', title: t('openRun') }, run.name || `#${run.id}`)
                      : h('div', { style: styles.runName }, run.name || `#${run.id}`),
                    h('div', { style: styles.meta }, [run.runNumber ? `#${run.runNumber}` : (run.id ? `#${run.id}` : ''), run.event, run.branch, formatTime(run.createdAt)].filter(Boolean).join(' · ')),
                  ),
                  h(
                    'div',
                    { style: { display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 } },
                    h(Badge, { tone: run.status }, pipelineLabel(t, run.status)),
                  ),
                )),
              ),
          ),
          renderAnalysisSection(),
          h(
            'section',
            { style: styles.section },
            h(
              'div',
              { style: styles.sectionHead },
              h('h2', { style: styles.h2 }, `${t('reviews')} (${visibleComments.length}/${comments.length})`),
              h(
                'label',
                { style: { display: 'flex', alignItems: 'center', gap: 5, fontSize: 12, color: 'var(--dsw-alias-label-secondary, #6e7781)', cursor: 'pointer' } },
                h('input', { type: 'checkbox', checked: showAll, onChange: (event) => setShowAll(event.target.checked) }),
                t('allComments'),
              ),
            ),
            visibleComments.length === 0
              ? h('div', { style: styles.muted }, t('noComments'))
              : h(
                React.Fragment,
                null,
                visibleComments.map((comment) => h(
                  'div',
                  { key: comment.id, style: styles.card },
                  h(
                    'div',
                    { style: styles.cardHead },
                    h(Badge, { tone: comment.isAi ? 'ai' : 'neutral' }, comment.isAi ? t('comment.ai') : t('comment.comment')),
                    comment.resolved
                      ? h(Badge, { tone: 'resolved' }, t('resolved'))
                      : (comment.isAi ? h(Badge, { tone: comment.decision === 'needs-fix' ? 'needs' : 'neutral' }, t(`decision.${comment.decision === 'needs-fix' ? 'needs-fix' : 'ignored'}`)) : null),
                    comment.isNew ? h(Badge, { tone: 'new' }, t('newComments')) : null,
                    h('span', { style: styles.meta }, comment.author || '—'),
                    comment.createdAt ? h('span', { style: styles.meta }, formatTime(comment.createdAt)) : null,
                    renderCommentLocation(comment, t),
                  ),
                  h('div', { style: styles.mdBody }, renderMarkdownBlocks(comment.body || '—')),
                  comment.url ? h('a', { style: styles.link, href: comment.url, target: '_blank', rel: 'noreferrer' }, t('openLink')) : null,
                  comment.isAi && comment.isReview && !comment.resolved ? h(
                    'div',
                    { style: styles.cardActions },
                    h(
                      'button',
                      {
                        type: 'button',
                        style: { ...styles.smallBtn, ...(comment.decision === 'needs-fix' ? styles.smallBtnActive : {}) },
                        disabled: Boolean(busy) || !configured,
                        onClick: () => { void setDecision(selectedKey, comment.id, 'needs-fix'); },
                      },
                      t('markNeedsFix'),
                    ),
                    h(
                      'button',
                      {
                        type: 'button',
                        style: { ...styles.smallBtn, ...(comment.decision === 'ignored' ? styles.smallBtnActive : {}) },
                        disabled: Boolean(busy) || !configured,
                        onClick: () => { void setDecision(selectedKey, comment.id, 'ignored'); },
                      },
                      t('markIgnored'),
                    ),
                  ) : null,
                )),
              ),
          ),
        );
      };

      return h(
        'div',
        { style: styles.page, className: 'dsh-pr-tracker' },
        h(
          'div',
          { style: styles.header },
          h(
            'div',
            { style: { minWidth: 0, flex: '1 1 100%' } },
            h('button', { type: 'button', style: { ...styles.btn, marginBottom: 8 }, onClick: backToList }, `← ${t('back')}`),
            h(
              'div',
              { style: styles.detailTitle },
              h(
                'div',
                null,
                h('span', { style: { marginRight: 8 } }, d ? `${d.repo} #${d.number}` : (selectedKey || '')),
                d && d.title ? h('span', null, d.title) : null,
              ),
              d && d.url
                ? h(
                    'div',
                    { style: { marginTop: 2 } },
                    h('a', { style: { ...styles.link, fontWeight: 400 }, href: d.url, target: '_blank', rel: 'noreferrer' }, d.url),
                  )
                : null,
            ),
          ),
          h(
            'div',
            { style: styles.headerActions },
            h('span', { style: styles.meta }, `${t('lastUpdated')}: ${formatTime(d && d.lastRefreshedAt)}`),
          ),
        ),
        renderMessages(),
        renderDetailBody(),
      );
    }

    function apply(ctx) {
      ctx.effect(() => {
        const style = document.createElement('style');
        style.setAttribute('data-dsh-pr-tracker', '');
        style.textContent = STYLE_TEXT;
        document.head.appendChild(style);
        return () => style.remove();
      }, 'dsh-pr-tracker: styles');
      ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'dsh-pr-tracker: locale');
      const t = ctx.locale.bind(NS);
      ctx.effect(() => ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
        name: 'sidebar.panellist',
        id: PANEL_ID,
        order: 30,
        locale: NS,
        label: () => t('panel'),
      }, TrackerIcon)), 'dsh-pr-tracker: sidebar entry');
      ctx.effect(() => ctx.slots.inject('main', () => ctx.slots.register({
        name: 'main',
        key: PANEL_ID,
        locale: NS,
        inject: () => ({
          openSession: (id) => ctx.uiWorkspace.openSession(id),
          loadModelCatalog: async () => {
            const response = await ctx.remote.models.catalog();
            if (!response || !response.ok) {
              throw new Error(`${response?.error?.code || 'model-catalog'}: ${response?.error?.message || 'model catalog unavailable'}`);
            }
            return response.value;
          },
        }),
      }, PrTrackerPanel)), 'dsh-pr-tracker: main panel');
    }

    exports.inject = ['slots', 'locale', 'uiWorkspace', 'remote', 'remote.models'];
    exports.apply = apply;
    return module.exports;
  },
});
