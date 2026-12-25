import test from 'node:test';
import assert from 'node:assert/strict';
import { NotificationAttempts } from '../dist/application/notification-attempts.js';

test('notification attempts are owned per PR object and invalidated by manual review decisions', () => {
  const attempts = new NotificationAttempts();
  const pipeline = attempts.issue('owner/repo#1', 'pipeline');
  const review = attempts.issue('owner/repo#1', 'review');

  // A manual decision invalidates only the review delivery attempt.
  attempts.invalidate('owner/repo#1', 'review');
  assert.equal(attempts.isCurrent('owner/repo#1', 'pipeline', pipeline), true);
  assert.equal(attempts.isCurrent('owner/repo#1', 'review', review), false);
  assert.equal(attempts.settle('owner/repo#1', 'review', review), false, 'stale review delivery must not settle new state');
});

test('late notification attempts cannot settle after delete and re-add of the same PR key', () => {
  const attempts = new NotificationAttempts();
  const oldAttempt = attempts.issue('owner/repo#2', 'pipeline');
  attempts.invalidate('owner/repo#2');
  const newAttempt = attempts.issue('owner/repo#2', 'pipeline');

  assert.equal(attempts.isCurrent('owner/repo#2', 'pipeline', oldAttempt), false);
  assert.equal(attempts.settle('owner/repo#2', 'pipeline', oldAttempt), false);
  assert.equal(attempts.isCurrent('owner/repo#2', 'pipeline', newAttempt), true, 're-added PR keeps its own newer attempt');
  assert.equal(attempts.settle('owner/repo#2', 'pipeline', newAttempt), true);
  assert.equal(attempts.settle('owner/repo#2', 'pipeline', newAttempt), false, 'one attempt settles at most once');
});
