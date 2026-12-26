import test from 'node:test';
import assert from 'node:assert/strict';
import * as core from '../dist/core.js';
import {
  aiCommentsFingerprint,
  analysisFingerprint,
  assistantTextFromRecords,
  attachFileLinks,
  autoAnalysisUsed,
  buildAnalysisPrompt,
  buildFixPrompt,
  filterWorktreeStatus,
  fixBranchName,
  buildLarkSendArgs,
  buildMergeableFeishuCard,
  buildPipelineFeishuCard,
  buildReviewFeishuCard,
  confirmMergeableReady,
  expandPathTemplate,
  extractAnalysisFromRecords,
  extractFeishuUserId,
  extractPrCreates,
  extractPrObject,
  findArrayWith,
  isAiReviewPending,
  isAiReviewPendingComment,
  isAnalysisCurrent,
  isPollWindowTime,
  isPrMergeable,
  isReviewComment,
  isWithinPollWindow,
  MERGEABLE_CONFIRMATION_MS,
  mergeableNotificationFingerprint,
  mergeAnalysisSuggestions,
  needsFixComments,
  normalizeAnalysis,
  normalizeAgentSuggestion,
  normalizeComment,
  normalizePathTemplates,
  normalizePollWindowTime,
  normalizePr,
  normalizeRun,
  parseJsonLoose,
  parseLarkSendResult,
  parsePrRef,
  pipelineNotificationFingerprint,
  reviewNotificationFingerprint,
  summarizePipeline,
  summarizePipelineForHead,
  syncAnalysisDecisions,
  syncSuggestionResolution,
  validatePathTemplate,
  worktreeDirName
} from '../dist/core.js';

test('poll window helpers use inclusive local minutes and handle overnight ranges', () => {
  assert.equal(isPollWindowTime('08:00'), true);
  assert.equal(isPollWindowTime('23:59'), true);
  assert.equal(isPollWindowTime('24:00'), false);
  assert.equal(isPollWindowTime('8:00'), false);
  assert.equal(isPollWindowTime(null), false);
  assert.equal(normalizePollWindowTime(undefined, '08:00'), '08:00');
  assert.equal(normalizePollWindowTime('bad', '23:59'), '23:59');
  assert.equal(normalizePollWindowTime('09:30', '08:00'), '09:30');

  const at = (hours, minutes, seconds = 0) => new Date(2026, 11, 25, hours, minutes, seconds);
  assert.equal(isWithinPollWindow(at(7, 59, 59), '08:00', '23:59'), false);
  assert.equal(isWithinPollWindow(at(8, 0), '08:00', '23:59'), true);
  assert.equal(isWithinPollWindow(at(23, 59, 59), '08:00', '23:59'), true);
  assert.equal(isWithinPollWindow(at(0, 0), '08:00', '23:59'), false);

  assert.equal(isWithinPollWindow(at(22, 59), '23:00', '02:00'), false);
  assert.equal(isWithinPollWindow(at(23, 0), '23:00', '02:00'), true);
  assert.equal(isWithinPollWindow(at(0, 0), '23:00', '02:00'), true);
  assert.equal(isWithinPollWindow(at(2, 0), '23:00', '02:00'), true);
  assert.equal(isWithinPollWindow(at(2, 1), '23:00', '02:00'), false);
  assert.equal(isWithinPollWindow(at(12, 0), '23:00', '02:00'), false);

  assert.equal(isWithinPollWindow(at(12, 0), '00:00', '23:59'), true);
  assert.equal(isWithinPollWindow(at(12, 0), '08:00', '08:00'), true);
  assert.equal(isWithinPollWindow(at(12, 0), 'bad', '23:59'), true);
});

test('extractOwnedOpenPrs discovers only new open PRs owned by the authenticated user', () => {
  assert.equal(typeof core.extractOwnedOpenPrs, 'function');
  const output = JSON.stringify([
    {
      number: 262,
      title: 'feat: discovered PR',
      state: 'open',
      html_url: 'https://gitcode.com/example/repo/merge_requests/262',
      user: { login: 'test-user' },
      head: { ref: 'feat-discovered', sha: 'abc123' },
      base: { ref: 'main' },
      created_at: '2026-12-18T09:24:16+08:00'
    },
    { number: 261, title: 'known', state: 'open', user: { login: 'test-user' } },
    { number: 263, title: 'someone else', state: 'open', user: { login: 'other-user' } },
    { number: 264, title: 'merged', state: 'merged', user: { login: 'test-user' } }
  ]);
  const result = core.extractOwnedOpenPrs(output, 'example/repo', 'test-user', new Set(['example/repo#261']));
  assert.deepEqual(result, [
    {
      key: 'example/repo#262',
      repo: 'example/repo',
      owner: 'example',
      repoName: 'repo',
      number: 262,
      title: 'feat: discovered PR',
      state: 'open',
      author: 'test-user',
      url: 'https://gitcode.com/example/repo/merge_requests/262',
      branch: 'feat-discovered',
      base: 'main',
      headSha: 'abc123',
      createdAt: '2026-12-18T09:24:16+08:00'
    }
  ]);
  assert.deepEqual(core.extractOwnedOpenPrs('not json', 'o/r', 'me'), []);
  assert.deepEqual(core.extractOwnedOpenPrs('[]', 'o/r', ''), []);
});

test('mergeDiscoveryRepos includes a new repository from its upstream remote', () => {
  assert.equal(typeof core.mergeDiscoveryRepos, 'function');
  const repos = core.mergeDiscoveryRepos(
    ['openlibing/openlibing-ops-web'],
    [
      [
        { name: 'origin', url: 'https://gitcode.com/XIANG995/openlibing-docs.git' },
        { name: 'upstream', url: 'https://gitcode.com/openlibing/openlibing-docs.git' }
      ]
    ]
  );
  assert.deepEqual(repos, ['openlibing/openlibing-ops-web', 'openlibing/openlibing-docs']);
});

test('mergeDiscoveryRepos ignores non-GitCode remotes and deduplicates repositories', () => {
  const repos = core.mergeDiscoveryRepos(
    ['openlibing/openlibing-ops-web', 'openlibing/openlibing-ops-web'],
    [
      [{ name: 'origin', url: 'https://github.com/example/not-gitcode.git' }],
      [{ name: 'origin', url: 'git@gitcode.com:openlibing/openlibing-ops-web.git' }],
      [{ name: 'origin', url: 'git@gitcode.com:openlibing/openlibing-docs.git' }]
    ]
  );
  assert.deepEqual(repos, ['openlibing/openlibing-ops-web', 'openlibing/openlibing-docs']);
});

test('parseGitCodeLogin reads the authenticated login from auth status', () => {
  assert.equal(typeof core.parseGitCodeLogin, 'function');
  assert.equal(core.parseGitCodeLogin('gitcode.com\n  ✓ Logged in as test-user (config)\n'), 'test-user');
  assert.equal(core.parseGitCodeLogin('not logged in'), '');
});

test('extractPrCreates detects a successful gitcode pr create command and URL', () => {
  const command = 'gitcode pr create -R example/repo --head test-user:feat-pr-tracker --base main --title "feat: PR tracker"';
  const output = 'Created pull request: https://gitcode.com/example/repo/pull/123';
  const result = extractPrCreates(command, output);
  assert.equal(result.length, 1);
  assert.deepEqual(result[0], {
    key: 'example/repo#123',
    repo: 'example/repo',
    owner: 'example',
    repoName: 'repo',
    number: 123,
    url: 'https://gitcode.com/example/repo/pull/123',
    title: 'feat: PR tracker',
    branch: 'feat-pr-tracker',
    base: 'main'
  });
});

test('extractPrCreates ignores non-create commands and failed outputs', () => {
  assert.deepEqual(extractPrCreates('gitcode pr view 1 -R a/b', 'https://gitcode.com/a/b/pull/1'), []);
  assert.deepEqual(extractPrCreates('echo hello', 'https://gitcode.com/a/b/pull/1'), []);
  assert.deepEqual(extractPrCreates('gitcode pr create -R a/b', 'Error: not authenticated'), []);
});

test('extractPrCreates ignores scripts that merely mention gitcode pr create', () => {
  const command = ["$script = @'", "{ name: 'pwsh', arguments: { command: 'gitcode pr create -R owner/repo --head fork:feat-x --base main --title T' } }", "'@ | Set-Content test.mjs"].join('\n');
  assert.deepEqual(extractPrCreates(command, 'https://gitcode.com/owner/repo/pull/42'), []);
});

test('extractPrCreates handles duplicate URLs and merge_requests URL form', () => {
  const command = 'gc pr create -R a/b --title=test --head=owner:fix-1 --base=release';
  const output = ['https://gitcode.com/a/b/pull/7', 'https://gitcode.com/a/b/pull/7', 'https://gitcode.com/a/b/merge_requests/8'].join('\n');
  const result = extractPrCreates(command, output);
  assert.equal(result.length, 2);
  assert.equal(result[0].title, 'test');
  assert.equal(result[0].branch, 'fix-1');
  assert.equal(result[0].base, 'release');
  assert.equal(result[1].url, 'https://gitcode.com/a/b/pull/8');
});

test('extractPrCreates falls back to -R repo and output PR number when URL is absent', () => {
  const command = 'gitcode pr create -R owner/repo --head fork:feat-x --base main --title "Fix"';
  const result = extractPrCreates(command, 'Created pull request #42 for owner/repo');
  assert.equal(result.length, 1);
  assert.equal(result[0].key, 'owner/repo#42');
  assert.equal(result[0].url, 'https://gitcode.com/owner/repo/pull/42');
  assert.equal(result[0].branch, 'feat-x');
});

test('extractPrCreates reads the PR number from gitcode pr create --json output', () => {
  const command = "gitcode pr create -R example/repo --head 'test-user:feat-x' --base main --title 'feat: x' --json --no-interactive";
  const output = JSON.stringify(
    {
      id: 9915215,
      number: 261,
      title: 'feat: x',
      state: 'opened',
      html_url: ''
    },
    null,
    2
  );
  const result = extractPrCreates(command, output);
  assert.equal(result.length, 1);
  assert.equal(result[0].key, 'example/repo#261');
  assert.equal(result[0].url, 'https://gitcode.com/example/repo/pull/261');
  assert.equal(result[0].branch, 'feat-x');
  assert.equal(result[0].base, 'main');
  assert.equal(result[0].title, 'feat: x');
});

test('extractPrCreates uses the successful JSON title when --title references a PowerShell variable', () => {
  const command = `$title = 'docs(release_docs): add main gate reports for ops and ops-web'; gitcode pr create -R openlibing/openlibing-docs --head 'XIANG995:release-report-main-20261218' --base master --title $title --json; $code = $LASTEXITCODE; "create_exit=$code"`;
  const output = [
    '{',
    '  "id": 9930049,',
    '  "number": 1614,',
    '  "title": "docs(release_docs): add main gate reports for ops and ops-web",',
    '  "state": "opened",',
    '  "html_url": ""',
    '}',
    'create_exit=0',
    ''
  ].join('\r\n');
  const result = extractPrCreates(command, output);
  assert.equal(result.length, 1);
  assert.equal(result[0].key, 'openlibing/openlibing-docs#1614');
  assert.equal(result[0].title, 'docs(release_docs): add main gate reports for ops and ops-web');
  assert.equal(result[0].branch, 'release-report-main-20261218');
  assert.equal(result[0].base, 'master');
});

test('readSessionToolResult replays a successful URL-free PR create from committed session events', () => {
  const command = `$title = 'docs(release_docs): add main gate reports for ops and ops-web'; gitcode pr create -R openlibing/openlibing-docs --head 'XIANG995:release-report-main-20261218' --base master --title $title --json; $code = $LASTEXITCODE; "create_exit=$code"`;
  const callEvent = {
    type: 'tool/call',
    seq: 2353,
    data: { callId: 'call-pr-1614', name: 'pwsh', arguments: JSON.stringify({ command, workdir: 'D:\\c30063907\\openlibing' }) }
  };
  const resultEvent = {
    type: 'tool/result',
    seq: 2356,
    sourceEventSeqs: [2353],
    data: {
      message: {
        toolCallId: 'call-pr-1614',
        isError: false,
        content: [
          {
            type: 'text',
            text: '{\r\n  "id": 9930049,\r\n  "number": 1614,\r\n  "title": "docs(release_docs): add main gate reports for ops and ops-web",\r\n  "state": "opened",\r\n  "html_url": ""\r\n}\r\ncreate_exit=0\r\n'
          }
        ]
      }
    }
  };
  const events = new Map([
    [2353, callEvent],
    [2356, resultEvent]
  ]);
  const observed = core.readSessionToolResult({ eventAt: seq => events.get(seq) }, resultEvent, new Map());
  assert.equal(observed.isError, false);
  const result = extractPrCreates(observed.command, observed.output);
  assert.equal(result.length, 1);
  assert.equal(result[0].key, 'openlibing/openlibing-docs#1614');
  assert.equal(result[0].title, 'docs(release_docs): add main gate reports for ops and ops-web');
});

test('readSessionToolResult pairs a committed result with its original pwsh invocation', () => {
  assert.equal(typeof core.readSessionToolResult, 'function');
  const command = 'gitcode pr create -R example/repo --head fork:feat-x --base main --title "Fix" --json';
  const args = { command, workdir: 'D:\\work\\repo', description: 'Create PR' };
  const callEvent = {
    type: 'tool/call',
    seq: 100,
    data: { callId: 'call-pr-1', name: 'pwsh', arguments: JSON.stringify(args) }
  };
  const resultEvent = {
    type: 'tool/result',
    seq: 101,
    sourceEventSeqs: [100],
    data: {
      message: {
        toolCallId: 'call-pr-1',
        content: [{ type: 'text', text: JSON.stringify({ number: 262, html_url: '' }) }]
      }
    }
  };
  const session = { eventAt: seq => (seq === 100 ? callEvent : undefined) };
  const pendingCalls = new Map();
  assert.equal(core.readSessionToolResult(session, callEvent, pendingCalls), null);
  const observed = core.readSessionToolResult(session, resultEvent, pendingCalls);
  assert.equal(observed.callId, 'call-pr-1');
  assert.equal(observed.name, 'pwsh');
  assert.equal(observed.command, command);
  assert.deepEqual(observed.args, args);
  assert.equal(extractPrCreates(observed.command, observed.output)[0].key, 'example/repo#262');
});

test('readSessionToolResult recovers the call from sourceEventSeqs after a listener restart', () => {
  const callEvent = {
    type: 'tool/call',
    seq: 200,
    data: { callId: 'call-pr-2', name: 'pwsh', arguments: { command: 'gitcode pr create -R example/repo --json' } }
  };
  const resultEvent = {
    type: 'tool/result',
    sourceEventSeqs: [200],
    data: { message: { toolCallId: 'call-pr-2', content: [{ type: 'text', text: '{"number":263}' }] } }
  };
  const observed = core.readSessionToolResult({ eventAt: () => callEvent }, resultEvent, new Map());
  assert.equal(observed.command, 'gitcode pr create -R example/repo --json');
  assert.equal(observed.output, '{"number":263}');
});

test('parseJsonLoose accepts plain JSON and JSON embedded after log lines', () => {
  assert.deepEqual(parseJsonLoose('{"a":1}'), { a: 1 });
  assert.deepEqual(parseJsonLoose('[1,2]'), [1, 2]);
  assert.deepEqual(parseJsonLoose('warning: something\n{"pr":{"title":"x"}}\n'), { pr: { title: 'x' } });
  assert.equal(parseJsonLoose('not json at all'), null);
  assert.equal(parseJsonLoose(''), null);
});

test('findArrayWith finds nested arrays and extractPrObject unwraps data', () => {
  const payload = { data: { comments: [{ body: 'fix this' }, { body: 'fix that' }] } };
  const found = findArrayWith(payload, item => 'body' in item);
  assert.equal(found.length, 2);
  assert.equal(extractPrObject({ data: { title: 'My PR', state: 'opened' } }).title, 'My PR');
});

test('normalizePr handles common field variants and hints', () => {
  const pr = normalizePr(
    {
      title: 'Fix bug',
      state: 'opened',
      head: { ref: 'feat-x' },
      base: { ref: 'master' },
      author: { login: 'ai-bot' },
      pipeline: { status: 'success' }
    },
    'o/r',
    10
  );
  assert.equal(pr.state, 'open');
  assert.equal(pr.branch, 'feat-x');
  assert.equal(pr.base, 'master');
  assert.equal(pr.author, 'ai-bot');
  assert.equal(pr.url, 'https://gitcode.com/o/r/pull/10');
  assert.equal(pr.pipelineHint, 'success');
  assert.equal(pr.platformMergeable, null);
  const platform = normalizePr({ mergeable: true, mergeable_state: { state: false } }, 'o/r', 10);
  assert.equal(platform.platformMergeable, true);
  const unconfirmed = normalizePr({ mergeable: 'true', mergeable_state: { state: 1 } }, 'o/r', 10);
  assert.equal(unconfirmed.platformMergeable, null);
  assert.equal(normalizePr({ state: 'merged' }, 'o/r', 1).state, 'merged');
  assert.equal(normalizePr({ state: 'closed' }, 'o/r', 1).state, 'closed');
});

test('normalizePr is idempotent for the normalized view committed after fetch', () => {
  const first = normalizePr(
    {
      title: 'Keep branch metadata',
      state: 'opened',
      head: { ref: 'feat-x', sha: 'abc123', repo: { full_name: 'fork/r', html_url: 'https://gitcode.com/fork/r.git' } },
      base: { ref: 'main' },
      author: { login: 'ai-bot' },
      mergeable: true,
      pipeline: { status: 'success' }
    },
    'o/r',
    10
  );
  assert.equal(first.branch, 'feat-x');
  assert.equal(first.base, 'main');
  assert.equal(first.headRepo, 'fork/r');
  assert.equal(first.headOwner, 'fork');
  const second = normalizePr(first, 'o/r', 10);
  assert.deepEqual(second, first);
  assert.equal(second.branch, 'feat-x');
  assert.equal(second.base, 'main');
});

test('normalizeRun classifies statuses and summarizePipeline aggregates worst first', () => {
  assert.equal(normalizeRun({ id: 1, status: 'COMPLETED', conclusion: 'SUCCESS' }, 'o/r').status, 'success');
  assert.equal(normalizeRun({ id: 2, status: 'failed' }, 'o/r').status, 'failed');
  assert.equal(normalizeRun({ id: 3, status: 'RUNNING' }, 'o/r').status, 'running');
  assert.equal(normalizeRun({ id: 4, status: 'CANCELED' }, 'o/r').status, 'canceled');
  assert.equal(normalizeRun({ id: 5, status: 'COMPLETED', conclusion: 'FAILURE' }, 'o/r').status, 'failed');
  assert.equal(summarizePipeline([{ status: 'success' }, { status: 'failed' }]), 'failed');
  assert.equal(summarizePipeline([{ status: 'success' }, { status: 'running' }]), 'running');
  assert.equal(summarizePipeline([{ status: 'success' }]), 'success');
  assert.equal(summarizePipeline([], 'success'), 'success');
  assert.equal(summarizePipeline([], ''), 'none');
});

test('summarizePipelineForHead ignores failures from older commits', () => {
  const runs = [
    { id: 'new-1', headSha: 'newsha', status: 'success' },
    { id: 'new-2', headSha: 'newsha', status: 'success' },
    { id: 'old-1', headSha: 'oldsha', status: 'failed' }
  ];
  assert.equal(summarizePipelineForHead(runs, 'newsha'), 'success');
  assert.equal(summarizePipelineForHead(runs, 'oldsha'), 'failed');
  assert.equal(summarizePipelineForHead(runs, 'unknownsha'), 'none');
  assert.equal(summarizePipelineForHead(runs, ''), 'failed');
});

test('normalizeComment marks AI inline comments and actionable summaries correctly', () => {
  const aiInline = normalizeComment(
    {
      id: 101,
      author: { login: 'ai-review-bot' },
      body: '🟡 **Medium Priority**\n\n**建议**：Please rename this variable.',
      comment_type: 'diff_comment',
      path: 'src/a.ts',
      line: 12
    },
    'o/r',
    1,
    0
  );
  assert.equal(aiInline.isAi, true);
  assert.equal(aiInline.decision, 'needs-fix');
  assert.equal(aiInline.path, 'src/a.ts');
  assert.equal(aiInline.line, 12);
  assert.equal(aiInline.id, '101');

  const aiSummary = normalizeComment(
    {
      id: 102,
      author: { login: 'review-bot' },
      body: 'AI 检视总结：整体看起来不错。'
    },
    'o/r',
    1,
    1
  );
  assert.equal(aiSummary.isAi, true);
  assert.equal(aiSummary.decision, 'ignored');

  const human = normalizeComment(
    {
      id: 103,
      author: { login: 'alice' },
      body: 'Please fix this too.',
      path: 'src/b.ts',
      line: 3
    },
    'o/r',
    1,
    2
  );
  assert.equal(human.isAi, false);
  assert.equal(human.decision, 'ignored');

  const aiFlag = normalizeComment(
    {
      id: 104,
      is_ai: true,
      body: '🟢 **Low Priority**\n\n**建议**：Fix this',
      comment_type: 'diff_comment',
      path: 'src/c.ts',
      line: 5
    },
    'o/r',
    1,
    3
  );
  assert.equal(aiFlag.isAi, true);
  assert.equal(aiFlag.decision, 'needs-fix');
});

test('normalizeComment handles diff_position line and avoids fixed false positive', () => {
  const summary = normalizeComment(
    {
      id: 1,
      body: "#### 变更摘要\n\n配置 `fixed: 'left'` 后新增平台列",
      user: { login: 'atomgit-bot' },
      comment_type: 'pr_comment'
    },
    'example/repo',
    260,
    0
  );
  assert.equal(summary.isAi, true);
  assert.equal(summary.decision, 'ignored');
  const inline = normalizeComment(
    {
      id: 2,
      body: '建议恢复默认日期',
      user: { login: 'atomgit-bot' },
      comment_type: 'diff_comment',
      resolved: true,
      diff_file: 'src/views/dashboard/engineering-security/engineering-security-view.vue',
      diff_position: { end_new_line: 28, position_type: 'text', start_new_line: 28 }
    },
    'example/repo',
    260,
    1
  );
  assert.equal(inline.path, 'src/views/dashboard/engineering-security/engineering-security-view.vue');
  assert.equal(inline.line, 28);
  assert.equal(inline.resolved, true);
  assert.equal(inline.decision, 'ignored');
  const unresolved = normalizeComment(
    {
      id: 3,
      body: '🟡 **Medium Priority**\n\n**建议**：建议修复这个问题',
      user: { login: 'atomgit-bot' },
      comment_type: 'diff_comment',
      resolved: false,
      path: 'src/views/dashboard/engineering-security/engineering-security-view.vue',
      diff_position: { start_new_line: 9 }
    },
    'example/repo',
    260,
    2
  );
  assert.equal(unresolved.decision, 'needs-fix');
});

test('comment classification aligns with fetch_review_comments skill rules', () => {
  // 普通 pr_comment 代码审查汇总不自动标记需修改
  const prSummary = normalizeComment(
    {
      id: 201,
      user: { login: 'atomgit-bot' },
      comment_type: 'pr_comment',
      body: '#### 代码审查\n\n🟡 **Medium Priority**\n\n**建议**：修复 src/a.ts 中的问题'
    },
    'o/r',
    1,
    0
  );
  assert.equal(prSummary.isAi, true);
  assert.equal(prSummary.decision, 'ignored');

  // 讨论性/疑问性意见不自动修复
  const discussion = normalizeComment(
    {
      id: 202,
      user: { login: 'atomgit-bot' },
      comment_type: 'diff_comment',
      path: 'src/a.ts',
      line: 3,
      body: '🟡 **Medium Priority**\n\n是否应该改为 try-with-resources？'
    },
    'o/r',
    1,
    1
  );
  assert.equal(discussion.decision, 'ignored');
  assert.equal(discussion.discussionOnly, true);

  // 没有 severity 的意见不自动修复
  const noSeverity = normalizeComment(
    {
      id: 203,
      user: { login: 'atomgit-bot' },
      comment_type: 'diff_comment',
      path: 'src/a.ts',
      line: 4,
      body: '**建议**：改为 xxx'
    },
    'o/r',
    1,
    2
  );
  assert.equal(noSeverity.decision, 'ignored');

  // 缺少文件或行号不自动修复
  const noLocation = normalizeComment(
    {
      id: 204,
      user: { login: 'atomgit-bot' },
      comment_type: 'diff_comment',
      body: '🟢 **Low Priority**\n\n**建议**：改为 xxx'
    },
    'o/r',
    1,
    3
  );
  assert.equal(noLocation.path, '');
  assert.equal(noLocation.line, null);
  assert.equal(noLocation.decision, 'ignored');

  // 从 body 解析文件路径与行号（diff_file/diff_position 为空时）
  const bodyLocation = normalizeComment(
    {
      id: 205,
      user: { login: 'atomgit-bot' },
      comment_type: 'diff_comment',
      diff_file: '',
      body: '🟢 **Low Priority**\n\n`src/views/a.vue` 第 12 行：**建议**：改为 xxx'
    },
    'o/r',
    1,
    4
  );
  assert.equal(bodyLocation.path, 'src/views/a.vue');
  assert.equal(bodyLocation.line, 12);
  assert.equal(bodyLocation.severity, 'Low');
  assert.equal(bodyLocation.decision, 'needs-fix');

  // CI bot 不是 AI 检视账号
  const ci = normalizeComment(
    {
      id: 206,
      user: { login: 'openLiBingCI' },
      comment_type: 'pr_comment',
      body: 'AI 检视 Review Guide'
    },
    'o/r',
    1,
    5
  );
  assert.equal(ci.isAi, false);
  assert.equal(ci.decision, 'ignored');
});

test('normalizeRun handles new gitcode 0.19 actions fields and builds run URL', () => {
  const run = normalizeRun(
    {
      workflow_run_id: 'run-abc123',
      workflow_name: 'oss-pr-scan',
      status: 'COMPLETED',
      event: 'MR',
      run_number: 163,
      head_branch: 'feat-run-attempt-and-record-link',
      head_sha: 'abcdef1234567890abcdef1234567890abcdef12',
      start_time: 1797324039000,
      end_time: 1797324107000
    },
    'example/repo'
  );
  assert.equal(run.id, 'run-abc123');
  assert.equal(run.runNumber, '163');
  assert.equal(run.name, 'oss-pr-scan');
  assert.equal(run.status, 'success');
  assert.equal(run.branch, 'feat-run-attempt-and-record-link');
  assert.equal(run.headSha, 'abcdef1234567890abcdef1234567890abcdef12');
  assert.equal(run.url, 'https://gitcode.com/example/repo/actions/runs/run-abc123');
  assert.equal(run.createdAt, '2026-12-15T08:40:39.000Z');
  assert.equal(run.updatedAt, '2026-12-15T08:41:47.000Z');
});

test('buildFixPrompt includes PR, selected comments and local-only constraints', () => {
  const prompt = buildFixPrompt({
    pr: { repo: 'o/r', number: 9, title: 'Fix', url: 'https://gitcode.com/o/r/pull/9' },
    comments: [{ id: 'c1', author: 'ai-bot', body: 'Rename x to y', path: 'a.ts', line: 2, url: 'https://gitcode.com/o/r/pull/9#comment' }],
    cwd: 'D:\\work',
    repoPath: 'D:\\work\\r'
  });
  assert.match(prompt, /o\/r#9/);
  assert.match(prompt, /gitcode-fix-ai-review-comments/);
  assert.match(prompt, /严禁执行 git commit、git push/);
  assert.match(prompt, /\[c1\] ai-bot @ a\.ts:2/);
  assert.match(prompt, /Rename x to y/);
});

test('parseAnalysisJson / extractAnalysisFromRecords parse fenced and plain agent JSON', () => {
  const records = [
    {
      type: 'event',
      event: {
        type: 'assistant/message',
        data: {
          message: {
            role: 'assistant',
            content: [
              {
                type: 'text',
                text: '```json\n{"summary":"ok","items":[{"commentId":"c1","verdict":"needs-fix","reason":"still broken","suggestion":"fix it"}]}\n```'
              }
            ]
          }
        }
      }
    }
  ];
  const parsed = extractAnalysisFromRecords(records);
  assert.equal(parsed.summary, 'ok');
  assert.equal(parsed.items[0].verdict, 'needs-fix');
  assert.match(assistantTextFromRecords(records), /still broken/);
  assert.equal(extractAnalysisFromRecords([]), null);
});

test('normalizeAnalysis covers every unresolved AI comment and drops resolved ones', () => {
  const open = normalizeComment({ id: 1, user: { login: 'atomgit-bot' }, comment_type: 'diff_comment', body: 'fix a' }, 'o/r', 2, 0);
  const resolved = { ...open, id: '2', resolved: true };
  const analysis = normalizeAnalysis(
    {
      summary: 'one still needs work',
      items: [
        { commentId: '1', verdict: 'needs-fix', reason: 'current code still has it', suggestion: 'change x' },
        { commentId: '2', verdict: 'needs-fix', reason: 'should be ignored' },
        { commentId: 'extra', verdict: 'no-fix' }
      ]
    },
    [open, resolved]
  );
  assert.equal(analysis.items.length, 1);
  assert.deepEqual(analysis.items[0], { commentId: '1', verdict: 'needs-fix', reason: 'current code still has it', suggestion: 'change x' });
});

test('normalizeAnalysis fills uncertain for omitted comments and syncAnalysisDecisions respects manual decisions', () => {
  const comments = [
    { id: '1', isAi: true, resolved: false, decision: 'ignored', type: 'diff_comment', body: 'fix a' },
    { id: '2', isAi: true, resolved: false, decision: 'ignored', manualDecision: true, type: 'diff_comment', body: 'fix b' },
    { id: '3', isAi: true, resolved: true, decision: 'needs-fix', type: 'diff_comment', body: 'fix c' }
  ];
  const analysis = normalizeAnalysis({ items: [{ commentId: '1', verdict: 'needs-fix' }] }, comments);
  assert.equal(analysis.items.length, 2);
  assert.equal(analysis.items.find(item => item.commentId === '2').verdict, 'uncertain');
  syncAnalysisDecisions(comments, [
    { commentId: '1', verdict: 'needs-fix' },
    { commentId: '2', verdict: 'needs-fix' },
    { commentId: '3', verdict: 'needs-fix' }
  ]);
  assert.equal(comments[0].decision, 'needs-fix');
  assert.equal(comments[1].decision, 'ignored');
  assert.equal(comments[2].decision, 'ignored');
});

test('aiCommentsFingerprint changes when unresolved AI comment content changes', () => {
  const base = [{ id: '1', isAi: true, resolved: false, body: 'fix a', path: 'f', line: 1, type: 'diff_comment' }];
  const first = aiCommentsFingerprint(base);
  assert.equal(aiCommentsFingerprint([...base]), first);
  assert.notEqual(aiCommentsFingerprint([{ ...base[0], body: 'fix b' }]), first);
  assert.equal(aiCommentsFingerprint([{ ...base[0], resolved: true }]), aiCommentsFingerprint([]));
});

test('buildAnalysisPrompt includes current code constraints and only unresolved AI comments', () => {
  const prompt = buildAnalysisPrompt({
    pr: { repo: 'o/r', number: 5, title: 'PR', url: 'https://gitcode.com/o/r/pull/5', branch: 'feat', base: 'main' },
    comments: [
      { id: '1', isAi: true, resolved: false, body: 'fix the bug', path: 'a.ts', line: 3, severity: 'High', type: 'diff_comment' },
      { id: '2', isAi: true, resolved: true, body: 'fix the bug', path: 'b.ts', line: 4, type: 'diff_comment' },
      { id: '3', isAi: false, body: 'human' }
    ],
    repoPath: 'D:\\work\\r',
    cwd: 'D:\\work\\r',
    sourceCommit: 'abc1234'
  });
  assert.match(prompt, /只读分析/);
  assert.match(prompt, /严禁修改/);
  assert.match(prompt, /needs-fix\|no-fix\|uncertain/);
  assert.match(prompt, /"commentId": "1"/);
  assert.match(prompt, /分析工作区（已临时检出 PR 源分支/);
  assert.match(prompt, /分析提交：abc1234/);
  assert.doesNotMatch(prompt, /"commentId": "2"/);
  assert.doesNotMatch(prompt, /"commentId": "3"/);
});

test('isReviewComment filters summaries, review guides and ✅未发现问题 comments', () => {
  const at = (id, body, extra = {}) => ({
    id,
    isAi: true,
    body,
    type: 'pr_comment',
    ...extra
  });
  assert.equal(isReviewComment(at('1', '✅ 未发现问题')), false);
  assert.equal(isReviewComment(at('2', '#### 变更摘要\n\n改了 a.ts 和 b.ts')), false);
  assert.equal(isReviewComment(at('3', '#### 代码审查\n\n## 审查结论\n\n共报告 **0 个问题**')), false);
  assert.equal(isReviewComment(at('4', '### Review Guide\n\nThis pull-request passes review.')), false);
  assert.equal(isReviewComment(at('5', '🟡 **Medium Priority**\n\n**建议**：修复 `src/a.ts:12` 的问题')), true);
  assert.equal(isReviewComment(at('6', '✅ 未发现问题', { type: 'diff_comment', path: 'a.ts', line: 1 })), false);
  const inline = normalizeComment(
    at('7', '🔵 **Low Priority**\n\n**建议**：改为正确实现', {
      type: 'diff_comment',
      path: 'a.ts',
      line: 2
    }),
    'o/r',
    1,
    0
  );
  assert.equal(inline.isAi, true);
  assert.equal(inline.isReview, true);
  const noIssue = normalizeComment(at('8', '✅ 未发现问题'), 'o/r', 1, 1);
  assert.equal(noIssue.isAi, true);
  assert.equal(noIssue.isReview, false);
  assert.equal(noIssue.decision, 'ignored');
  const summary = normalizeComment(at('9', '#### 代码审查\n\n## 审查结论\n\n无问题'), 'o/r', 1, 2);
  assert.equal(summary.isReview, false);
});

test('analysis input and fingerprint ignore non-review AI comments', () => {
  const summary = { id: 's1', isAi: true, isReview: false, resolved: false, body: '#### 变更摘要\n\n改了什么', type: 'pr_comment' };
  const noIssue = { id: 's2', isAi: true, isReview: false, resolved: false, body: '✅ 未发现问题', type: 'pr_comment' };
  const real = {
    id: 'c1',
    isAi: true,
    isReview: true,
    resolved: false,
    body: '🟡 **Medium Priority**\n\n**建议**：修复 `a.ts:3` 的问题',
    type: 'diff_comment',
    path: 'a.ts',
    line: 3,
    severity: 'Medium'
  };
  assert.equal(aiCommentsFingerprint([summary, noIssue]), aiCommentsFingerprint([]));
  assert.notEqual(aiCommentsFingerprint([real]), aiCommentsFingerprint([]));
  const analysis = normalizeAnalysis(
    {
      summary: 'ok',
      items: [
        { commentId: 's1', verdict: 'no-fix' },
        { commentId: 'c1', verdict: 'needs-fix', reason: 'still broken' }
      ]
    },
    [summary, noIssue, real]
  );
  assert.deepEqual(
    analysis.items.map(item => item.commentId),
    ['c1']
  );
  const prompt = buildAnalysisPrompt({
    pr: { repo: 'o/r', number: 1, title: 'PR', url: 'https://gitcode.com/o/r/pull/1' },
    comments: [summary, noIssue, real],
    repoPath: 'D:\\work\\r',
    cwd: 'D:\\work\\r'
  });
  assert.match(prompt, /"commentId": "c1"/);
  assert.doesNotMatch(prompt, /"commentId": "s1"/);
  assert.doesNotMatch(prompt, /"commentId": "s2"/);
});

test('attachFileLinks resolves basename and missing-path comments to GitCode PR diff links', () => {
  const headSha = 'abc123';
  const files = [
    {
      filename: 'src/components/a.vue',
      sha: headSha,
      blob_url: `https://gitcode.com/o/r/blob/${headSha}/src/components/a.vue`,
      patch: { diff: "@@ -40,20 +40,24 @@\n-old line\n+const date = '2024-01-01';" }
    },
    {
      filename: 'src/b.ts',
      blob_url: `https://gitcode.com/o/r/blob/${headSha}/src/b.ts`,
      patch: { diff: '@@ -145,15 +145,20 @@\n+some new line' }
    },
    {
      filename: 'src/c.ts',
      blob_url: `https://gitcode.com/o/r/blob/${headSha}/src/c.ts`,
      patch: { diff: '@@ -10,8 +10,10 @@\n+column change' }
    }
  ];
  const basename = normalizeComment(
    {
      id: '1',
      user: { login: 'atomgit-bot' },
      comment_type: 'diff_comment',
      diff_file: 'a.vue',
      diff_position: { start_new_line: 54 },
      body: '🔵 **Low Priority**\n\n**建议**：修复这里的日期处理'
    },
    'o/r',
    260,
    0
  );
  const noPath = normalizeComment(
    {
      id: '2',
      user: { login: 'atomgit-bot' },
      comment_type: 'diff_comment',
      diff_file: '',
      diff_position: { start_new_line: 28 },
      body: "🔵 **Low Priority**\n\n**建议**：`const date = '2024-01-01';` 这里有问题"
    },
    'o/r',
    260,
    1
  );
  const other = normalizeComment(
    {
      id: '3',
      user: { login: 'atomgit-bot' },
      comment_type: 'diff_comment',
      diff_file: 'b.ts',
      diff_position: { start_new_line: 154 },
      body: '🟡 **Medium Priority**\n\n**建议**：调整逻辑'
    },
    'o/r',
    260,
    2
  );
  attachFileLinks([basename, noPath, other], files, { repo: 'o/r', headSha, number: 260 });
  assert.equal(basename.path, 'src/components/a.vue');
  assert.equal(basename.fileUrl, 'https://gitcode.com/o/r/pull/260/diffs?file=src%252Fcomponents%252Fa.vue&version=1&expired=false');
  assert.equal(noPath.path, 'src/components/a.vue');
  assert.equal(noPath.fileUrl, 'https://gitcode.com/o/r/pull/260/diffs?file=src%252Fcomponents%252Fa.vue&version=1&expired=false');
  assert.equal(other.path, 'src/b.ts');
  assert.equal(other.fileUrl, 'https://gitcode.com/o/r/pull/260/diffs?file=src%252Fb.ts&version=1&expired=false');
});

test('normalizePr keeps headSha for building file links', () => {
  const pr = normalizePr({ number: 260, state: 'merged', head: { sha: 'abc123' } }, 'o/r', 260);
  assert.equal(pr.headSha, 'abc123');
});

test('notification fingerprints change with failed runs, needs-fix decisions and comment bodies', () => {
  const pr = {
    key: 'o/r#9',
    repo: 'o/r',
    number: 9,
    state: 'open',
    pipeline: {
      status: 'failed',
      runs: [
        { id: 'r1', runNumber: '1', name: 'ut', status: 'failed', url: 'https://gitcode.com/o/r/actions/runs/r1' },
        { id: 'r2', runNumber: '2', name: 'build', status: 'success', url: 'https://gitcode.com/o/r/actions/runs/r2' }
      ]
    },
    comments: [
      { id: 'c1', isAi: true, isReview: true, resolved: false, decision: 'needs-fix', body: 'fix a', path: 'a.ts', line: 1 },
      { id: 'c2', isAi: true, isReview: true, resolved: false, decision: 'ignored', body: 'ignore b', path: 'b.ts', line: 2 }
    ]
  };
  assert.equal(
    needsFixComments(pr)
      .map(comment => comment.id)
      .join(','),
    'c1'
  );
  const pipelineFp = pipelineNotificationFingerprint(pr);
  assert.equal(pipelineNotificationFingerprint({ ...pr, pipeline: { ...pr.pipeline, runs: [...pr.pipeline.runs] } }), pipelineFp);
  assert.notEqual(
    pipelineNotificationFingerprint({
      ...pr,
      pipeline: {
        ...pr.pipeline,
        runs: [
          { id: 'r1', runNumber: '1', name: 'ut', status: 'failed' },
          { id: 'r3', runNumber: '3', name: 'lint', status: 'failed' }
        ]
      }
    }),
    pipelineFp
  );

  const reviewFp = reviewNotificationFingerprint(pr);
  assert.notEqual(
    reviewNotificationFingerprint({
      ...pr,
      comments: [{ ...pr.comments[0], decision: 'ignored' }, pr.comments[1]]
    }),
    reviewFp
  );
  assert.notEqual(
    reviewNotificationFingerprint({
      ...pr,
      comments: [{ ...pr.comments[0], body: 'fix a updated' }, pr.comments[1]]
    }),
    reviewFp
  );
  assert.equal(
    reviewNotificationFingerprint({
      ...pr,
      comments: [{ ...pr.comments[0], resolved: true }, pr.comments[1]]
    }),
    reviewNotificationFingerprint({ ...pr, comments: [pr.comments[1]] })
  );
  const mergeableFp = mergeableNotificationFingerprint({ ...pr, headSha: 'abc123' });
  assert.equal(mergeableNotificationFingerprint({ ...pr, headSha: 'abc123', platformMergeable: false, pipeline: { status: 'failed' } }), mergeableFp);
  assert.notEqual(mergeableNotificationFingerprint({ ...pr, headSha: 'def456' }), mergeableFp);
});

test('a completed analysis is current for review notifications only with the versioned fingerprint', () => {
  const comments = [{ id: 'c1', isAi: true, isReview: true, resolved: false, body: 'fix a', path: 'a.ts', line: 1 }],
    fingerprint = analysisFingerprint(comments);
  assert.equal(isAnalysisCurrent({ status: 'done', fingerprint }, comments), true);
  assert.equal(isAnalysisCurrent({ status: 'done', fingerprint: aiCommentsFingerprint(comments) }, comments), false);
  assert.equal(isAnalysisCurrent({ status: 'running', fingerprint }, comments), false);
  assert.equal(isAnalysisCurrent({ status: 'done', fingerprint }, [...comments, { ...comments[0], id: 'c2' }]), false);
});

test('automatic analysis is marked once and respects explicit new-format records', () => {
  assert.equal(autoAnalysisUsed({ status: 'idle', autoAnalyzed: false }), false);
  assert.equal(autoAnalysisUsed({ status: 'done', autoAnalyzed: true }), true);
  // A manual analysis is explicit and must not consume the automatic attempt.
  assert.equal(autoAnalysisUsed({ status: 'done', autoAnalyzed: false, sessionId: 'manual', summary: 'done' }), false);
  // Without a marker, infer whether a real analysis already happened from existing work.
  assert.equal(autoAnalysisUsed({ status: 'done', summary: '', items: [], sessionId: '', startedAt: '', finishedAt: 't' }), false);
  assert.equal(autoAnalysisUsed({ status: 'done', summary: 'found issue' }), true);
  assert.equal(autoAnalysisUsed({ status: 'done', items: [{ commentId: 'c1' }] }), true);
  assert.equal(autoAnalysisUsed({ status: 'done', sessionId: 's1' }), true);
  assert.equal(autoAnalysisUsed({ status: 'running', startedAt: '' }), true);
  assert.equal(autoAnalysisUsed({ status: 'error' }), true);
});

test('normalizeComment extracts missing file path from reply diff link', () => {
  const comment = normalizeComment(
    {
      id: 211147866,
      user: { login: 'atomgit-bot' },
      comment_type: 'diff_comment',
      diff_file: '',
      diff_position: { start_new_line: 144, end_new_line: 144 },
      body: '🔵 **Low Priority**\n\n**建议**：rename handler',
      reply: [
        {
          body: 'view [diff detail](https://gitcode.com/example/repo/merge_requests/261/diffs?diffId=1&filePath=src/example.vue#abc123_99_144)'
        }
      ]
    },
    'example/repo',
    261,
    0
  );
  assert.equal(comment.path, 'src/example.vue');
  assert.equal(comment.line, 144);
  assert.equal(comment.decision, 'needs-fix');
});

test('Feishu cards include failed runs and only needs-fix comments with links', () => {
  const pr = {
    key: 'o/r#9',
    repo: 'o/r',
    number: 9,
    title: 'Fix bug',
    url: 'https://gitcode.com/o/r/pull/9',
    branch: 'feat-x',
    base: 'main',
    author: 'ai-bot',
    pipeline: {
      status: 'failed',
      runs: [
        { id: 'r1', runNumber: '1', name: 'ut', status: 'failed', url: 'https://gitcode.com/o/r/actions/runs/r1' },
        { id: 'r2', runNumber: '2', name: 'lint', status: 'failed', url: 'https://gitcode.com/o/r/actions/runs/r2' },
        { id: 'r3', runNumber: '3', name: 'build', status: 'success', url: 'https://gitcode.com/o/r/actions/runs/r3' }
      ]
    },
    analysis: {
      summary: '还有两处需要修改',
      items: [
        { commentId: 'c1', verdict: 'needs-fix', reason: 'still broken', suggestion: 'rename x to y' },
        { commentId: 'c2', verdict: 'needs-fix', reason: 'missing null check', suggestion: '' }
      ]
    },
    comments: [
      {
        id: 'c1',
        isAi: true,
        isReview: true,
        resolved: false,
        decision: 'needs-fix',
        body: 'fix a',
        path: 'src/a.ts',
        line: 12,
        fileUrl: 'https://gitcode.com/o/r/pull/9/diffs?file=a.ts',
        url: 'https://gitcode.com/o/r/pull/9#c1'
      },
      { id: 'c2', isAi: true, isReview: true, resolved: false, decision: 'needs-fix', body: 'fix b', path: 'src/b.ts', line: 20 },
      { id: 'c3', isAi: true, isReview: true, resolved: false, decision: 'ignored', body: 'ignored c', path: 'src/c.ts', line: 30 }
    ]
  };

  const pipeline = buildPipelineFeishuCard(pr, { maxItems: 1 });
  assert.equal(pipeline.header.title.content, 'PR #9 流水线失败');
  assert.equal(pipeline.header.template, 'red');
  const pipelineText = pipeline.elements[0].text.content;
  assert.match(pipelineText, /失败（共 3 个任务，失败 2 个）/);
  assert.match(pipelineText, /\*\*链接：\*\* \[https:\/\/gitcode\.com\/o\/r\/pull\/9\]\(https:\/\/gitcode\.com\/o\/r\/pull\/9\)/);
  assert.match(pipelineText, /ut/);
  assert.doesNotMatch(pipelineText, /build/);
  assert.match(pipelineText, /还有 1 个失败任务/);
  assert.equal(pipeline.elements[1].actions[0].url, 'https://gitcode.com/o/r/pull/9');

  const review = buildReviewFeishuCard(pr, { maxItems: 1 });
  assert.equal(review.header.title.content, 'PR #9 检视意见：2 条需修改');
  assert.equal(review.header.template, 'orange');
  const reviewText = review.elements[0].text.content;
  assert.match(reviewText, /src\/a\.ts:12/);
  assert.match(reviewText, /rename x to y/);
  assert.match(reviewText, /还有 1 条需修改意见/);
  assert.doesNotMatch(reviewText, /ignored c/);
  assert.doesNotMatch(reviewText, /src\/c\.ts/);

  const mergeable = buildMergeableFeishuCard({ ...pr, headSha: '31f6ec13afef103ea0b0d3359a4d7eba817803f6' });
  assert.equal(mergeable.header.title.content, 'PR #9 满足可合入条件');
  assert.equal(mergeable.header.template, 'green');
  const mergeableText = mergeable.elements[0].text.content;
  assert.match(mergeableText, /\*\*链接：\*\* \[https:\/\/gitcode\.com\/o\/r\/pull\/9\]\(https:\/\/gitcode\.com\/o\/r\/pull\/9\)/);
  assert.match(mergeableText, /GitCode 平台：\*\* 无合并冲突/);
  assert.match(mergeableText, /流水线：\*\* 成功/);
  assert.match(mergeableText, /检视意见：\*\* 全部已解决/);
  assert.match(mergeableText, /31f6ec13afef103ea0b0d3359a4d7eba817803f6/);
  assert.equal(mergeable.elements[1].actions[0].url, 'https://gitcode.com/o/r/pull/9');
});

test('lark-cli helpers resolve the current user and parse send results', () => {
  assert.equal(extractFeishuUserId({ identities: { user: { openId: 'ou_123' } } }), 'ou_123');
  assert.equal(extractFeishuUserId('{"identities":{"user":{"open_id":"ou_456"}}}'), 'ou_456');
  assert.equal(extractFeishuUserId({ identities: { bot: { available: true } } }), '');

  const ok = parseLarkSendResult('{"ok":true,"message_id":"om_1","chat_id":"oc_1"}');
  assert.equal(ok.ok, true);
  assert.equal(ok.messageId, 'om_1');
  assert.equal(ok.chatId, 'oc_1');
  const nested = parseLarkSendResult({ code: 0, data: { message_id: 'om_2' } });
  assert.equal(nested.ok, true);
  assert.equal(nested.messageId, 'om_2');
  const failed = parseLarkSendResult('{"ok":false,"msg":"permission denied"}');
  assert.equal(failed.ok, false);
  assert.match(failed.error, /permission denied/);

  const card = { header: { title: { tag: 'plain_text', content: 'test' } }, elements: [] };
  const args = buildLarkSendArgs({ userId: 'ou_123', card, idempotencyKey: 'dshpr-p-abc' });
  assert.deepEqual(args.slice(0, 10), ['im', '+messages-send', '--as', 'bot', '--user-id', 'ou_123', '--msg-type', 'interactive', '--content', JSON.stringify(card)]);
  assert.ok(args.includes('--format'));
  assert.ok(args.includes('--idempotency-key'));
  assert.equal(args[args.indexOf('--idempotency-key') + 1], 'dshpr-p-abc');
});

test('isPrMergeable requires open PR, GitCode mergeable, all pipelines succeeded and all reviews resolved', () => {
  const base = {
    state: 'open',
    platformMergeable: true,
    pipeline: { status: 'success', runs: [{ id: 'r1', status: 'success' }] },
    commentsPulledAt: '2026-12-17T12:00:00.000Z',
    commentsError: '',
    comments: [
      { id: 'c1', isReview: true, resolved: true },
      { id: 'meta', isReview: false, resolved: false }
    ]
  };
  assert.equal(isPrMergeable(base), true);
  assert.equal(isPrMergeable({ ...base, state: 'merged' }), false);
  assert.equal(isPrMergeable({ ...base, platformMergeable: false }), false);
  assert.equal(isPrMergeable({ ...base, platformMergeable: 'true' }), false);
  assert.equal(isPrMergeable({ ...base, platformMergeable: undefined }), false);
  assert.equal(isPrMergeable({ ...base, pipeline: { status: 'failed', runs: [] } }), false);
  assert.equal(isPrMergeable({ ...base, pipeline: { status: 'success', error: 'boom' } }), false);
  assert.equal(isPrMergeable({ ...base, commentsPulledAt: '' }), false);
  assert.equal(isPrMergeable({ ...base, commentsError: 'failed' }), false);
  assert.equal(isPrMergeable({ ...base, comments: [{ id: 'c1', isReview: true, resolved: false }] }), false);
  assert.equal(isPrMergeable({ ...base, comments: [] }), true);
});

test('AI review placeholder blocks mergeable and is detected only from the exact AI body', () => {
  const at = (body, extra = {}) => ({ isAi: true, body, ...extra });
  assert.equal(isAiReviewPending([at('🤖 AI 代码检视正在进行中，请稍候…')]), true);
  assert.equal(isAiReviewPending([at('  🤖  AI 代码检视正在进行中, 请稍候...  \r\n')]), true);
  assert.equal(isAiReviewPending([at('AI 代码检视正在进行中，请稍候')]), true);
  assert.equal(isAiReviewPending([at('> 🤖 AI 代码检视正在进行中，请稍候…')]), false);
  assert.equal(isAiReviewPending([at('🤖 AI 代码检视正在进行中，请稍候… 已修复')]), false);
  assert.equal(isAiReviewPending([at('AI 代码检视正在进行中，请稍候…', { isAi: false })]), false);
  assert.equal(isAiReviewPending([at('AI 代码检视正在进行中，请稍候…', { isAi: 'true' })]), false);
  assert.equal(isAiReviewPendingComment({ isAi: true, body: '其他评论' }), false);
  assert.equal(isAiReviewPending('not-an-array'), false);
  const fromRaw = normalizeComment({ id: 212547511, body: '🤖 AI 代码检视正在进行中，请稍候…', user: { login: 'atomgit-bot' }, comment_type: 'pr_comment', resolved: false }, 'example/repo', 264, 0);
  assert.equal(fromRaw.isAi, true);
  assert.equal(fromRaw.isReview, false);
  assert.equal(isAiReviewPending([fromRaw]), true);

  const base = {
    state: 'open',
    platformMergeable: true,
    pipeline: { status: 'success' },
    commentsPulledAt: '2026-12-17T12:00:00.000Z',
    comments: []
  };
  const placeholder = { id: 'pending', isAi: true, isReview: false, resolved: false, body: '🤖 AI 代码检视正在进行中，请稍候…' };
  assert.equal(isPrMergeable({ ...base, comments: [placeholder] }), false);
  assert.equal(isPrMergeable({ ...base, comments: [{ ...placeholder, body: '🟡 **Medium Priority**\n\n**建议**：修复问题' }] }), true);
  assert.equal(isPrMergeable({ ...base, comments: [{ ...placeholder, body: '> 🤖 AI 代码检视正在进行中，请稍候…' }] }), true);
  assert.equal(isPrMergeable({ ...base, comments: [{ ...placeholder, isAi: false }] }), true);
});

test('mergeable readiness requires the same head to stay ready for 30 seconds', () => {
  assert.equal(MERGEABLE_CONFIRMATION_MS, 30_000);
  const first = confirmMergeableReady(undefined, 'head1', 1000);
  assert.equal(first.ready, false);
  assert.deepEqual(first.confirmation, { headSha: 'head1', since: 1000 });
  assert.equal(confirmMergeableReady(first.confirmation, 'head1', 1000 + MERGEABLE_CONFIRMATION_MS - 1).ready, false);
  const stable = confirmMergeableReady(first.confirmation, 'head1', 1000 + MERGEABLE_CONFIRMATION_MS);
  assert.equal(stable.ready, true);
  assert.deepEqual(stable.confirmation, first.confirmation);
  const changed = confirmMergeableReady(first.confirmation, 'head2', 50_000);
  assert.equal(changed.ready, false);
  assert.deepEqual(changed.confirmation, { headSha: 'head2', since: 50_000 });
  assert.equal(confirmMergeableReady(undefined, 'head1', 2000).confirmation.since, 2000);
});

test('parsePrRef accepts GitCode PR URLs and owner/repo#number references', () => {
  assert.deepEqual(parsePrRef('https://gitcode.com/example/repo/merge_requests/260'), {
    key: 'example/repo#260',
    repo: 'example/repo',
    owner: 'example',
    repoName: 'repo',
    number: 260,
    url: 'https://gitcode.com/example/repo/pull/260'
  });
  assert.equal(parsePrRef('example/repo#260').key, 'example/repo#260');
  assert.equal(parsePrRef('example/repo 260').number, 260);
  assert.equal(parsePrRef('  https://gitcode.com/o/r/pull/7/files  ').key, 'o/r#7');
  assert.equal(parsePrRef('not a pr'), null);
  assert.equal(parsePrRef('o/r#0'), null);
  assert.equal(parsePrRef(''), null);
});

test('path templates normalize, expand and validate for local repo lookup', () => {
  assert.deepEqual(normalizePathTemplates(''), ['{baseDir}/{repoName}']);
  assert.deepEqual(normalizePathTemplates([' {baseDir}/{repoName} ', '', '  ']), ['{baseDir}/{repoName}']);
  assert.deepEqual(normalizePathTemplates('{baseDir}/{owner}/{repoName}\n{baseDir}/{repo}-local'), ['{baseDir}/{owner}/{repoName}', '{baseDir}/{repo}-local']);
  assert.equal(expandPathTemplate('{baseDir}/{owner}/{repoName}', { baseDir: 'D:\\work', owner: 'example', repoName: 'repo' }), 'D:\\work/example/repo');
  assert.equal(expandPathTemplate('{baseDir}/{repo}', { baseDir: 'D:\\work', owner: 'example', repoName: 'repo' }), 'D:\\work/example/repo');
  assert.equal(validatePathTemplate('{baseDir}/{repoName}').valid, true);
  assert.equal(validatePathTemplate('{baseDir}/{owner}/{repoName}').valid, true);
  assert.equal(validatePathTemplate('{baseDir}/{repo}').valid, true);
  assert.equal(validatePathTemplate('{baseDir}/../repo').valid, false);
  assert.equal(validatePathTemplate('{baseDir}/{unknown}').valid, false);
  assert.equal(validatePathTemplate('{repoName}').valid, false);
});

test('worktree names and fix branches are stable and sanitized', () => {
  assert.equal(worktreeDirName({ repoName: 'repo', number: 260, kind: 'analysis' }), 'repo-pr260-analysis');
  assert.equal(worktreeDirName({ repoName: 'repo', number: 260, kind: 'fix' }), 'repo-pr260-fix');
  assert.equal(worktreeDirName({ repoName: 'a/b', number: 7, kind: 'other' }), 'a-b-pr7-analysis');
  assert.equal(fixBranchName({ repoName: 'repo', number: 260 }), 'pr-fix-repo-260');
});

test('filterWorktreeStatus ignores dependency and build artifacts', () => {
  const status = [' M src/App.vue', '?? node_modules/foo/index.js', '?? pnpm-lock.yaml', ' M dist/app.js', '?? .vite/deps/chunk.js', '?? coverage/lcov.info'].join('\n');
  assert.deepEqual(filterWorktreeStatus(status), [' M src/App.vue', '?? pnpm-lock.yaml']);
});

test('analysis and fix prompts distinguish workspace, analysis and fix directories', () => {
  const pr = {
    repo: 'example/repo',
    number: 9,
    title: 'feat: test',
    url: 'https://gitcode.com/example/repo/pull/9',
    branch: 'feat-x',
    base: 'master',
    headRepo: 'fork/repo',
    headSha: 'abc123'
  };
  const analysis = buildAnalysisPrompt({
    pr,
    comments: [{ id: 'c1', body: '建议修改', isReview: true, resolved: false }],
    repoPath: 'D:\\ws\\.worktrees\\repo-pr9-analysis',
    cwd: 'D:\\ws',
    workspaceDir: 'D:\\ws',
    analysisWorktreeDir: 'D:\\ws\\.worktrees\\repo-pr9-analysis',
    sourceCommit: 'abc123'
  });
  assert.match(analysis, /会话工作目录（已注册 workspace/);
  assert.match(analysis, /分析工作区（已临时检出 PR 源分支，只读）/);
  assert.match(analysis, /D:\\ws\\\.worktrees\\repo-pr9-analysis/);
  assert.match(analysis, /分析提交：abc123/);

  const fix = buildFixPrompt({
    pr,
    comments: [{ id: 'c1', body: '建议修改', path: 'src/a.js', line: 2 }],
    cwd: 'D:\\ws',
    repoPath: 'D:\\repos\\repo',
    workspaceDir: 'D:\\ws',
    fixWorktreeDir: 'D:\\ws\\.worktrees\\repo-pr9-fix',
    localBranch: 'pr-fix-repo-9',
    sourceRepo: 'fork/repo',
    sourceBranch: 'feat-x',
    headCommit: 'abc123',
    installDependencies: 'never'
  });
  assert.match(fix, /修复工作区（只允许在这里修改）：D:\\ws\\\.worktrees\\repo-pr9-fix/);
  assert.match(fix, /本地仓库（只读，禁止修改）：D:\\repos\\repo/);
  assert.match(fix, /不要安装依赖/);
  assert.match(fix, /严禁执行 git commit、git push/);

  const onDemand = buildFixPrompt({
    pr,
    comments: [],
    cwd: 'D:\\ws',
    repoPath: 'D:\\repos\\repo',
    workspaceDir: 'D:\\ws',
    fixWorktreeDir: 'D:\\ws\\.worktrees\\repo-pr9-fix',
    installDependencies: 'on-demand'
  });
  assert.match(onDemand, /如确需运行构建、测试或类型检查/);
  assert.match(onDemand, /不要复制或链接本地 node_modules/);
});

test('agent suggestion normalization accepts alternate keys and keeps full text', () => {
  const reason = `完整依据\n${'不截断'.repeat(500)}`;
  assert.deepEqual(
    normalizeAgentSuggestion({
      comment_id: 'c1',
      decision: '需修复',
      explanation: reason,
      fix: '修改 `src/a.ts` 并补充回归测试',
      resolved: true,
      updated_at: '2026-12-26T10:00:00.000Z'
    }),
    {
      commentId: 'c1',
      verdict: 'needs-fix',
      reason,
      suggestion: '修改 `src/a.ts` 并补充回归测试',
      resolved: true,
      updatedAt: '2026-12-26T10:00:00.000Z'
    }
  );
  assert.equal(normalizeAgentSuggestion({ commentId: 'c2', resolved: 1 }).resolved, false);
  assert.equal(normalizeAgentSuggestion({ commentId: '' }), null);
  assert.equal(normalizeAgentSuggestion(null), null);
});

test('agent suggestions merge only returned review comments and preserve omitted results', () => {
  const comments = [
    { id: 'c1', body: '请修复这个缺陷', isAi: true, resolved: false },
    { id: 'c2', body: '请修复这个缺陷', isAi: true, resolved: false },
    { id: 'c3', body: '请修复这个缺陷', isAi: true, resolved: true },
    { id: 'c4', body: 'AI 代码检视正在进行中，请稍候', isAi: true, resolved: false }
  ];
  const existing = [
    { commentId: 'c1', verdict: 'needs-fix', reason: '旧依据', suggestion: '旧建议', resolved: false, updatedAt: 't0' },
    { commentId: 'gone', verdict: 'no-fix', reason: '保留已删评论', suggestion: '保留建议', resolved: false, updatedAt: 't-old' }
  ];
  const raw = {
    items: [
      { commentId: 'c1', verdict: 'needs-fix', reason: '旧依据', suggestion: '旧建议' },
      { commentId: 'c2', verdict: 'no-fix', reason: '说明', suggestion: '可不改' },
      { commentId: 'c3', verdict: 'needs-fix', reason: '已解决结论', suggestion: '保留依据' },
      { commentId: 'c4', verdict: 'no-fix', reason: '占位不是建议', suggestion: '' },
      { commentId: 'ghost', verdict: 'needs-fix', reason: '已删评论', suggestion: '' }
    ]
  };

  const first = mergeAnalysisSuggestions(existing, raw, comments, 't1');
  assert.deepEqual(first.map(item => item.commentId), ['c1', 'gone', 'c2', 'c3']);
  assert.equal(first.find(item => item.commentId === 'c1').updatedAt, 't0');
  assert.equal(first.find(item => item.commentId === 'gone').reason, '保留已删评论');
  assert.equal(first.find(item => item.commentId === 'c2').updatedAt, 't1');
  assert.equal(first.find(item => item.commentId === 'c2').resolved, false);
  assert.equal(first.find(item => item.commentId === 'c3').resolved, true);
  assert.equal(first.find(item => item.commentId === 'c4'), undefined);
  assert.equal(first.find(item => item.commentId === 'ghost'), undefined);

  const rawNext = {
    items: [{ commentId: 'c1', verdict: 'needs-fix', reason: '新依据', suggestion: '新建议' }]
  };
  const normalized = normalizeAnalysis(rawNext, comments);
  assert.equal(normalized.items.find(item => item.commentId === 'c2').verdict, 'uncertain');
  const second = mergeAnalysisSuggestions(first, rawNext, comments, 't2');
  assert.deepEqual(second.find(item => item.commentId === 'c1'), {
    commentId: 'c1',
    verdict: 'needs-fix',
    reason: '新依据',
    suggestion: '新建议',
    resolved: false,
    updatedAt: 't2'
  });
  assert.deepEqual(second.find(item => item.commentId === 'c2'), first.find(item => item.commentId === 'c2'));
  assert.equal(second.length, 4);
});

test('suggestion resolution follows comment state without touching agent judgment or manual choice', () => {
  const suggestions = [
    { commentId: 'c1', verdict: 'needs-fix', reason: '完整依据', suggestion: '完整建议', resolved: false, updatedAt: 't0' },
    { commentId: 'gone', verdict: 'no-fix', reason: '保留', suggestion: '保留', resolved: false, updatedAt: 't-old' }
  ];
  const comments = [
    { id: 'c1', body: '请修复这个缺陷', isAi: true, resolved: true, manualDecision: true, decision: 'needs-fix' }
  ];

  assert.equal(syncSuggestionResolution(suggestions, comments, 't1'), true);
  assert.deepEqual(suggestions[0], {
    commentId: 'c1',
    verdict: 'needs-fix',
    reason: '完整依据',
    suggestion: '完整建议',
    resolved: true,
    updatedAt: 't1'
  });
  assert.equal(suggestions[1].resolved, false);
  assert.equal(syncSuggestionResolution(suggestions, comments, 't2'), false);
  assert.equal(suggestions[0].updatedAt, 't1');

  comments[0].resolved = false;
  assert.equal(syncSuggestionResolution(suggestions, comments, 't3'), true);
  assert.equal(suggestions[0].resolved, false);
  assert.equal(suggestions[0].updatedAt, 't3');
  assert.equal(suggestions[0].verdict, 'needs-fix');
  assert.equal(comments[0].decision, 'needs-fix');
  assert.equal(syncSuggestionResolution(null, comments, 't4'), false);
});
