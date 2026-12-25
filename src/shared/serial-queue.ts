/**
 * A small FIFO queue for the tracker's state transactions and resource operations.
 * Tasks never overlap, and a failed task does not poison later work.
 */
export class SerialQueue {
  private tail: Promise<void> = Promise.resolve();
  private pendingCount = 0;
  private closed = false;

  get pending(): number {
    return this.pendingCount;
  }

  get isClosed(): boolean {
    return this.closed;
  }

  run<T>(task: () => T | Promise<T>): Promise<T> {
    if (this.closed) return Promise.reject(new Error('pr-tracker runtime is disposed'));
    this.pendingCount += 1;
    const result = this.tail.then(task);
    this.tail = result.then(
      () => undefined,
      () => undefined
    );
    return result.finally(() => {
      this.pendingCount -= 1;
    });
  }

  drain(): Promise<void> {
    return this.tail;
  }

  /** Reject new work, then wait for the work already accepted. */
  close(): Promise<void> {
    this.closed = true;
    return this.drain();
  }
}
