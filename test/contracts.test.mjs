import test from 'node:test';
import assert from 'node:assert/strict';
import { apiResponseSchema, commentSchema, configInputSchema, snapshotSchema } from '../dist/shared/contracts.js';
import { detailPr, normalizeStoredPr, summarizePr } from '../dist/presenters.js';

const raw = {
  key: 'owner/repo#7',
  repo: 'owner/repo',
  number: 7,
  title: 'Contract round trip',
  url: 'https://gitcode.com/owner/repo/pull/7',
  state: 'open',
  branch: 'fix/contract',
  author: 'tester',
  comments: [
    { id: 'c1', author: 'reviewer', body: 'please fix', path: 'a.ts', line: 3, isReview: true, isAi: true, decision: 'needs-fix', isNew: true }
  ],
  analysis: {
    status: 'done',
    summary: 'summary',
    items: [{ commentId: 'c1', verdict: 'needs-fix', reason: '固定依据', suggestion: '固定建议' }],
    suggestions: [
      {
        commentId: 'c1',
        verdict: 'needs-fix',
        reason: '完整持久化依据\n第二行',
        suggestion: '持久化建议',
        resolved: false,
        updatedAt: '2026-01-02T03:04:05.000Z'
      }
    ]
  },
  pipeline: { status: 'success', updatedAt: '2026-01-02T03:04:05.000Z', runs: [{ id: 1, status: 'success', headSha: 'abc' }] }
};

test('shared contract accepts presenter summary and detail payloads', () => {
  const summary = summarizePr(raw);
  const snapshot = { prs: [summary], authError: '', updatedAt: '2026-01-02T03:04:05.000Z', configured: true };
  assert.equal(snapshotSchema.parse(snapshot).prs[0].key, 'owner/repo#7');
  const detail = detailPr(raw);
  const parsed = apiResponseSchema.parse({ ok: true, pr: detail, state: snapshot });
  assert.equal(parsed.pr.comments[0].id, 'c1');
  assert.equal(parsed.pr.pipeline.runs[0].headSha, 'abc');
  assert.equal(parsed.pr.analysis.items[0].reason, '固定依据');
  assert.equal(parsed.pr.analysis.suggestions[0].reason, '完整持久化依据\n第二行');
  assert.equal(parsed.pr.analysis.suggestions[0].suggestion, '持久化建议');
});

test('stored aggregate normalization syncs suggestion resolution with live comments', () => {
  const withResolved = normalizeStoredPr({
    ...raw,
    comments: [{ ...raw.comments[0], resolved: true }],
    analysis: { ...raw.analysis, items: [], status: 'error' }
  });
  assert.deepEqual(withResolved.analysis.items, []);
  assert.equal(withResolved.analysis.suggestions[0].resolved, true);
  assert.equal(withResolved.analysis.suggestions[0].reason, '完整持久化依据\n第二行');
  assert.equal(detailPr(withResolved).analysis.suggestions[0].resolved, true);
});

test('stored aggregates without durable suggestions fall back to analysis items', () => {
  const normalized = normalizeStoredPr({ ...raw, analysis: { ...raw.analysis, suggestions: undefined } });
  assert.deepEqual(normalized.analysis.suggestions, [
    {
      commentId: 'c1',
      verdict: 'needs-fix',
      reason: '固定依据',
      suggestion: '固定建议',
      resolved: false,
      updatedAt: ''
    }
  ]);
});

test('shared contract rejects malformed known fields while preserving additive fields', () => {
  assert.equal(apiResponseSchema.safeParse({ ok: true, pr: {} }).success, false);
  assert.equal(apiResponseSchema.safeParse({ ok: true, state: { prs: 'not-an-array', authError: '', updatedAt: '', configured: false } }).success, false);
  const additive = apiResponseSchema.parse({ ok: true, pr: { key: 'a/b#1', futureField: { enabled: true } } });
  assert.equal(additive.pr.futureField.enabled, true);
});

test('config write input is validated by the shared schema', () => {
  const parsed = configInputSchema.parse({ pollIntervalSeconds: '60', pollWindowStart: '09:00', pollWindowEnd: '18:00', installDependencies: 'on-demand' });
  assert.equal(parsed.pollIntervalSeconds, 60);
  assert.equal(configInputSchema.safeParse({ pollWindowStart: '09:00', pollWindowEnd: '09:00' }).success, false);
  assert.equal(configInputSchema.safeParse({ pollIntervalSeconds: 5 }).success, false);
});

test('comment contract accepts every line shape persisted by the store', () => {
  for (const line of [3, '3', 'L42', null, undefined]) {
    const parsed = commentSchema.parse({ id: 'c1', line });
    assert.equal(parsed.line, line);
  }
});
