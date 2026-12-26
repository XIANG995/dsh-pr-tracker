/**
 * Backward-compatible barrel for the pure parsing, classification and prompt helpers of dsh-pr-tracker.
 * Implementations live in ./domain/*.ts and have no Node, DSH, database, file or network dependencies.
 */
export { extractPrObject, findArrayWith, parseJsonLoose } from './domain/json.js';
export { DEFAULT_POLL_WINDOW_END, DEFAULT_POLL_WINDOW_START, isPollWindowTime, isWithinPollWindow, normalizePollWindowTime } from './domain/poll-window.js';
export { normalizePipelineHint, normalizeRun, summarizePipeline, summarizePipelineForHead } from './domain/pipeline.js';
export type { NormalizedRun, PipelineHint, RunStatus } from './domain/pipeline.js';
export { normalizePr, normalizePrState } from './domain/pr-normalize.js';
export type { NormalizedPr } from './domain/pr-normalize.js';
export { expandPathTemplate, extractOwnedOpenPrs, extractPrCreates, mergeDiscoveryRepos, normalizePathTemplates, parseGitCodeLogin, parsePrRef, validatePathTemplate } from './domain/pr-ref.js';
export type { OwnedOpenPr, PrCreate, PrRef } from './domain/pr-ref.js';
export { filterWorktreeStatus, fixBranchName, worktreeDirName } from './domain/worktree.js';
export { assistantTextFromRecords, readSessionToolResult } from './domain/session.js';
export type { ToolResultInfo } from './domain/session.js';
export { attachFileLinks, isActionable, isAiComment, isAiReviewPending, isAiReviewPendingComment, isPrMergeable, isReviewComment, needsFixComments, normalizeComment } from './domain/comments.js';
export type { AttachFileLinkOptions, NormalizedComment } from './domain/comments.js';
export {
  ANALYSIS_SOURCE_VERSION,
  aiCommentsFingerprint,
  analysisFingerprint,
  autoAnalysisUsed,
  extractAnalysisFromRecords,
  isAnalysisCurrent,
  mergeAnalysisSuggestions,
  normalizeAgentSuggestion,
  normalizeAnalysis,
  parseAnalysisJson,
  syncAnalysisDecisions,
  syncSuggestionResolution
} from './domain/analysis.js';
export type { AgentSuggestion, AnalysisItem, NormalizedAnalysis, Verdict } from './domain/analysis.js';
export {
  MERGEABLE_CONFIRMATION_MS,
  buildLarkSendArgs,
  buildMergeableFeishuCard,
  buildPipelineFeishuCard,
  buildReviewFeishuCard,
  confirmMergeableReady,
  extractFeishuUserId,
  mergeableNotificationFingerprint,
  parseLarkSendResult,
  pipelineNotificationFingerprint,
  reviewNotificationFingerprint
} from './domain/notifications.js';
export type { LarkSendResult, MergeableConfirmation } from './domain/notifications.js';
export { buildAnalysisPrompt, buildFixPrompt } from './domain/prompts.js';
export type { AnalysisPromptInput, FixPromptInput, PromptInput, PromptPr } from './domain/prompts.js';
