/**
 * Delivery-attempt ownership for Feishu notifications.
 *
 * An attempt is issued while committing a notification decision and settles
 * after the slow Feishu call. Only the still-current attempt may write its
 * result. Deleting a PR, re-adding the key, or changing a manual decision
 * invalidates older attempts, even when they are still in flight.
 */
export type NotificationKind = 'pipeline' | 'review' | 'mergeable';

export class NotificationAttempts {
  private readonly active = new Map<string, number>();
  private sequence = 0;

  private id(key: string, kind: NotificationKind): string {
    return `${key}:${kind}`;
  }

  issue(key: string, kind: NotificationKind): number {
    const attempt = ++this.sequence;
    this.active.set(this.id(key, kind), attempt);
    return attempt;
  }

  isCurrent(key: string, kind: NotificationKind, attempt: number): boolean {
    return this.active.get(this.id(key, kind)) === attempt;
  }

  /** Claim a successful or failed delivery only for the current attempt. */
  settle(key: string, kind: NotificationKind, attempt: number): boolean {
    if (!this.isCurrent(key, kind, attempt)) return false;
    this.active.delete(this.id(key, kind));
    return true;
  }

  invalidate(key: string, kind?: NotificationKind): void {
    const kinds: NotificationKind[] = kind ? [kind] : ['pipeline', 'review', 'mergeable'];
    for (const item of kinds) this.active.delete(this.id(key, item));
  }
}
