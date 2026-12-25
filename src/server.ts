export { normalizeRuntimeConfig, normalizeFeishuConfig, normalizeNotify } from './config.js';
export { gitRun, cleanupAnalysisWorktree, cleanupFixWorktree, cleanupClosedWorktrees, deleteLocalResources } from './adapters/git.js';
export type { LocalDeleteResult } from './adapters/git.js';
export { apply, inject } from './runtime.js';

/** Compatibility re-export for callers importing the core rules from server. */
export * from './core.js';
