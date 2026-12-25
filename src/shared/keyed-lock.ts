import { SerialQueue } from './serial-queue.js';

/**
 * Serializes expensive operations (Git, network, worktree mutations) per PR.
 * It is deliberately separate from the global state queue: work for one PR
 * cannot hold up snapshots or operations for another PR.
 */
export class KeyedLock {
  private readonly queues = new Map<string, SerialQueue>();

  run<T>(key: string, task: () => T | Promise<T>): Promise<T> {
    let queue = this.queues.get(key);
    if (!queue) {
      queue = new SerialQueue();
      this.queues.set(key, queue);
    }
    return queue.run(task).finally(() => {
      if (queue!.pending === 0 && this.queues.get(key) === queue) this.queues.delete(key);
    });
  }

  /** Wait until all accepted per-key work has settled, then reject new work. */
  async close(): Promise<void> {
    const queues = [...this.queues.values()];
    this.queues.clear();
    await Promise.all(queues.map(queue => queue.close()));
  }
}
