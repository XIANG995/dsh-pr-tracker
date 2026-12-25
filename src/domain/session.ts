/** Durable session record helpers: tool results and assistant text extraction. */
import { parseJsonLoose } from './json.js';
import { arrOf, isObject, prop, rec, type Obj } from './util.js';

export interface ToolResultInfo {
  callId: string;
  name: string;
  args: unknown;
  command: string;
  output: string;
  isError: boolean;
}
/** Read a durable Session tool result and recover its original invocation without parsing model text. */
export function readSessionToolResult(session: unknown, event: unknown, pendingCalls: Map<string, Obj> = new Map()): ToolResultInfo | null {
  if (prop(event, 'type') === 'tool/call') {
    const call = prop(event, 'data');
    if (isObject(call) && call.callId) pendingCalls.set(String(call.callId), call);
    return null;
  }
  if (prop(event, 'type') !== 'tool/result') return null;
  const message = rec(prop(prop(event, 'data'), 'message')),
    callId = String(prop(message, 'toolCallId') || '');
  if (!callId) return null;
  const linkedCall = arrOf(prop(event, 'sourceEventSeqs'))
    .map(seq => {
      try {
        const eventAt = prop(session, 'eventAt');
        return typeof eventAt === 'function' ? (eventAt as (seq: unknown) => unknown).call(session, seq) : undefined;
      } catch {
        return undefined;
      }
    })
    .find(candidate => prop(candidate, 'type') === 'tool/call' && String(prop(prop(candidate, 'data'), 'callId') || '') === callId);
  const call = pendingCalls.get(callId) || prop(linkedCall, 'data');
  if (!isObject(call)) return null;
  pendingCalls.delete(callId);
  const rawArgs = prop(call, 'arguments'),
    args = (typeof rawArgs === 'string' ? parseJsonLoose(rawArgs) : rawArgs) ?? rawArgs ?? {};
  return {
    callId,
    name: String(prop(call, 'name') || ''),
    args,
    command: typeof args === 'string' ? args : (['command', 'cmd', 'script'].map(key => prop(args, key)).find(item => typeof item === 'string') as string | undefined) || '',
    output: collectToolText(message),
    isError: prop(message, 'isError') === true || Boolean(prop(prop(event, 'data'), 'error'))
  };
}
function collectToolText(result: unknown): string {
  const parts: string[] = [];
  const visit = (value: unknown, depth = 0): void => {
    if (depth > 6 || value == null) return;
    if (typeof value !== 'object') {
      parts.push(String(value));
      return;
    }
    if (Array.isArray(value)) {
      for (const item of value) visit(item, depth + 1);
      return;
    }
    for (const key of ['text', 'content', 'value', 'message', 'stdout', 'stderr', 'output']) if (key in value) visit((value as Obj)[key], depth + 1);
  };
  visit(prop(result, 'content'));
  visit(prop(result, 'value'));
  return parts.join('\n');
}

export function assistantContent(event: unknown): unknown {
  if (prop(event, 'type') !== 'assistant/message') return undefined;
  const data = prop(event, 'data');
  return prop(prop(data, 'message'), 'content') ?? prop(data, 'content');
}
export const textBlocks = (content: unknown): string[] =>
  Array.isArray(content) ? content.filter(block => isObject(block) && block.type === 'text' && typeof block.text === 'string').map(block => (block as Obj).text as string) : [];
export function assistantTextFromRecords(records: unknown): string {
  // SessionWaitValue.output.records is newest-first; return the newest visible assistant message.
  for (const record of arrOf(records)) {
    const content = assistantContent(prop(record, 'event') ?? record);
    if (Array.isArray(content)) {
      const text = textBlocks(content).join('\n').trim();
      if (text) return text;
    } else if (typeof content === 'string' && content.trim()) return content.trim();
  }
  return '';
}
