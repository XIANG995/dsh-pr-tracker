/**
 * Notification use cases: decide what to send, serialize decisions per PR/kind,
 * and commit delivery outcomes only while the originating attempt is still live.
 * Network I/O runs outside the tracker state transaction.
 */
import type { FeishuConfig } from '../config.js';
import {
  buildMergeableFeishuCard,
  buildPipelineFeishuCard,
  buildReviewFeishuCard,
  confirmMergeableReady,
  isAiReviewPending,
  isAnalysisCurrent,
  isPrMergeable,
  mergeableNotificationFingerprint,
  needsFixComments,
  pipelineNotificationFingerprint,
  reviewNotificationFingerprint,
  type MergeableConfirmation
} from '../core.js';
import { KeyedLock } from '../shared/keyed-lock.js';
import { messageOf } from '../shared/util.js';
import type { SerialQueue } from '../shared/serial-queue.js';
import type { Pr } from '../types.js';
import type { LarkSendOutcome } from '../adapters/lark.js';
import { NotificationAttempts, type NotificationKind } from './notification-attempts.js';

export interface NotificationDependencies {
  stateQueue: SerialQueue;
  findLivePr(key: string): Pr | undefined;
  ensureNotify(pr: Pr): NonNullable<Pr['notify']>;
  ensureAnalysis(pr: Pr): NonNullable<Pr['analysis']>;
  touch(): Promise<void>;
  isDisposed(): boolean;
  autoAnalysisEnabled(): boolean;
  feishu: FeishuConfig;
  lark: { sendCard(card: unknown, kindPrefix: string, fingerprint: string): Promise<LarkSendOutcome> };
  /** Injectable wall clock; production callers omit it and use Date.now. */
  now?: () => number;
  warn?: (message: string, detail?: unknown) => void;
}

type NotifyDecision =
  | { action: 'send'; kind: NotificationKind; card: unknown; fingerprint: string; attempt: number; record: Pr }
  | null;

export class NotificationService {
  private readonly attempts = new NotificationAttempts();
  private readonly locks = new KeyedLock();
  private readonly mergeableReady = new Map<string, MergeableConfirmation>();
  private readonly jobs = new Map<string, Promise<void>>();
  private readonly tasks = new Set<Promise<void>>();
  private readonly prefix: Record<NotificationKind, string> = { pipeline: 'p', review: 'r', mergeable: 'm' };

  constructor(private readonly deps: NotificationDependencies) {}

  private nowMs(): number {
    return this.deps.now ? this.deps.now() : Date.now();
  }

  private timestamp(): string {
    return new Date(this.nowMs()).toISOString();
  }

  /** Snapshot for the shutdown drain: queued evaluations and admitted sends. */
  pending(): Promise<unknown>[] {
    return [...this.tasks, ...this.jobs.values()];
  }

  invalidate(key: string, kind?: NotificationKind): void {
    this.attempts.invalidate(key, kind);
  }

  resetReady(pr?: { key?: string } | null): void {
    if (pr?.key) this.mergeableReady.delete(String(pr.key));
  }

  maybeNotifyPipeline(pr: Pr): Promise<void> {
    return this.schedule(pr.key, 'pipeline');
  }

  maybeNotifyReview(pr: Pr): Promise<void> {
    return this.schedule(pr.key, 'review');
  }

  maybeNotifyMergeable(pr: Pr): Promise<void> {
    return this.schedule(pr.key, 'mergeable');
  }

  // Track notification evaluation itself, not only the send job it may create:
  // a queued evaluation can otherwise outlive the shutdown drain and send after
  // the store has closed. Callers may fire-and-forget these even inside a state
  // transaction; evaluation always re-reads the committed live record.
  private schedule(key: string, kind: NotificationKind): Promise<void> {
    if (this.deps.isDisposed()) return Promise.resolve();
    const warn = this.deps.warn || ((message: string, detail?: unknown) => console.warn(message, detail));
    const task = this.evaluate(key, kind).catch(error => warn(`[dsh-pr-tracker] ${kind} notification failed:`, messageOf(error)));
    this.tasks.add(task);
    void task.finally(() => this.tasks.delete(task));
    return task;
  }

  // Must be called without holding stateQueue. Concurrent evaluations for the
  // same PR/kind are coalesced; the network call is made after the transaction.
  private evaluate(key: string, kind: NotificationKind): Promise<void> {
    const d = this.deps;
    if (d.isDisposed()) return Promise.resolve();
    return this.locks.run(`${key}:${kind}`, async () => {
      if (d.isDisposed()) return;
      const decision = await d.stateQueue.run(async (): Promise<NotifyDecision> => {
        if (d.isDisposed()) return null;
        const pr = d.findLivePr(key);
        if (!pr) return null;
        const { feishu } = d;
        if (kind === 'pipeline') {
          if (!feishu.enabled || !feishu.notifyPipeline || pr.state !== 'open') return null;
          const failed = (pr.pipeline?.status || pr.pipelineHint || 'none') === 'failed';
          const notify = d.ensureNotify(pr).pipeline;
          if (!failed) {
            if (notify.fingerprint !== '' || notify.error) {
              notify.fingerprint = '';
              notify.error = '';
              await d.touch();
            }
            return null;
          }
          const fingerprint = pipelineNotificationFingerprint(pr);
          if (notify.fingerprint === fingerprint) return null;
          if (notify.error && withinRetryWindow(notify.lastAttemptAt, this.nowMs())) return null;
          notify.lastAttemptAt = this.timestamp();
          await d.touch();
          const attempt = this.attempts.issue(key, kind);
          return { action: 'send', kind, fingerprint, card: buildPipelineFeishuCard(pr, { maxItems: feishu.maxItems }), attempt, record: pr };
        }
        if (kind === 'review') {
          if (!feishu.enabled || !feishu.notifyReview || pr.state !== 'open') return null;
          if (isAiReviewPending(pr.comments || [])) return null;
          const analysis = d.ensureAnalysis(pr);
          if (d.autoAnalysisEnabled() && !isAnalysisCurrent(analysis, pr.comments || [])) return null;
          const fingerprint = reviewNotificationFingerprint(pr),
            actionable = needsFixComments(pr).length > 0,
            notify = d.ensureNotify(pr).review;
          if (!actionable) {
            if (notify.fingerprint !== fingerprint || notify.error) {
              notify.fingerprint = fingerprint;
              notify.error = '';
              await d.touch();
            }
            return null;
          }
          if (notify.fingerprint === fingerprint) return null;
          if (notify.error && withinRetryWindow(notify.lastAttemptAt, this.nowMs())) return null;
          notify.lastAttemptAt = this.timestamp();
          await d.touch();
          const attempt = this.attempts.issue(key, kind);
          return { action: 'send', kind, fingerprint, card: buildReviewFeishuCard(pr, { maxItems: feishu.maxItems }), attempt, record: pr };
        }
        if (!feishu.enabled || !feishu.notifyMergeable || !isPrMergeable(pr)) {
          this.resetReady(pr);
          return null;
        }
        const notify = d.ensureNotify(pr).mergeable,
          fingerprint = mergeableNotificationFingerprint(pr);
        if (notify.fingerprint === fingerprint) {
          this.resetReady(pr);
          return null;
        }
        const next = confirmMergeableReady(this.mergeableReady.get(key), String(pr.headSha || ''), this.nowMs());
        this.mergeableReady.set(key, next.confirmation);
        if (!next.ready) return null;
        if (notify.error && withinRetryWindow(notify.lastAttemptAt, this.nowMs())) return null;
        notify.lastAttemptAt = this.timestamp();
        await d.touch();
        const attempt = this.attempts.issue(key, kind);
        return { action: 'send', kind, fingerprint, card: buildMergeableFeishuCard(pr), attempt, record: pr };
      });
      if (decision?.action === 'send' && !d.isDisposed()) await this.send(key, decision.kind, decision.card, decision.fingerprint, decision.attempt, decision.record);
    });
  }

  // Only the caller's key is retained. Every read and mutation of tracker state
  // below happens in stateQueue; the slow Feishu call runs outside it.
  private send(key: string, kind: NotificationKind, card: unknown, fingerprint: string, attempt: number, record: Pr): Promise<void> {
    const d = this.deps;
    const jobKey = `${key}:${kind}`,
      existing = this.jobs.get(jobKey);
    if (d.isDisposed() || !this.attempts.isCurrent(key, kind, attempt)) return Promise.resolve();
    if (existing) return existing;
    let job!: Promise<void>;
    job = (async () => {
      const outcome = await d.lark.sendCard(card, this.prefix[kind], fingerprint);
      if (!outcome.ok) (d.warn || ((message: string, detail?: unknown) => console.warn(message, detail)))(`[dsh-pr-tracker] feishu ${kind} notify failed:`, outcome.error);
      try {
        // The PR may have been removed or refreshed while the CLI was in flight.
        // Only the still-live record is updated, never an object captured at send time.
        await d.stateQueue.run(async () => {
          const current = d.findLivePr(key);
          // Claim the attempt while still inside the transaction. An invalidated
          // attempt must not write either success or failure into the new record.
          if (!this.attempts.settle(key, kind, attempt)) return;
          if (!current || current !== record) return;
          const target = d.ensureNotify(current)[kind];
          if (outcome.ok) {
            target.fingerprint = fingerprint;
            target.sentAt = this.timestamp();
            target.messageId = outcome.messageId;
            target.chatId = outcome.chatId;
            target.error = '';
          } else {
            target.error = outcome.error;
          }
          await d.touch();
        });
      } catch (error) {
        if (!d.isDisposed()) (d.warn || ((message: string, detail?: unknown) => console.warn(message, detail)))(`[dsh-pr-tracker] feishu ${kind} commit failed:`, messageOf(error));
      } finally {
        if (this.jobs.get(jobKey) === job) this.jobs.delete(jobKey);
      }
    })();
    this.jobs.set(jobKey, job);
    return job;
  }
}

export function withinRetryWindow(lastAttemptAt: string, now = Date.now()): boolean {
  const timestamp = Date.parse(String(lastAttemptAt || ''));
  return Number.isFinite(timestamp) && now - timestamp < 5 * 60 * 1000;
}
