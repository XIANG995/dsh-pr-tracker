import { execa } from 'execa';
import { clipError, messageOf } from '../shared/util.js';

const COMMAND = process.platform === 'win32' ? 'gitcode.exe' : 'gitcode';
export const AUTH_MESSAGE = 'gitcode CLI 未登录，请执行 gitcode auth login（或配置 GC_TOKEN）';

export async function runProcess(command: string, args: string[], options: any = {}): Promise<{ status: number; stdout: string; stderr: string; spawnError: string }> {
  const timeoutMs = Math.max(1000, Number(options.timeoutMs) || 30000);
  try {
    const result = await execa(command, args, {
      cwd: options.cwd || undefined,
      stdin: 'ignore',
      timeout: timeoutMs,
      reject: false,
      windowsHide: true,
      shell: Boolean(options.shell),
      env: process.env
    });
    const spawnError = result.timedOut ? options.timeoutMessage || `命令执行超时（${timeoutMs}ms）` : result.failed && result.exitCode === undefined ? result.shortMessage || 'spawn error' : '';
    return {
      status: result.exitCode ?? -1,
      stdout: String(result.stdout || '').slice(0, options.stdoutLimit ?? 2_000_000),
      stderr: String(result.stderr || '').slice(0, options.stderrLimit ?? 1_000_000),
      spawnError
    };
  } catch (error) {
    return { status: -1, stdout: '', stderr: '', spawnError: messageOf(error) };
  }
}
export async function runGitcode(args: string[], cwd?: string): Promise<{ status: number; stdout: string; stderr: string; spawnError: string; auth: boolean }> {
  const result = await runProcess(COMMAND, args, { cwd, timeoutMs: 30000, stdoutLimit: 4_000_000, timeoutMessage: 'gitcode 命令执行超时' });
  const all = `${result.stdout}\n${result.stderr}`;
  return { ...result, auth: /not authenticated|not logged[ -]?in|未登录|gc auth login|gitcode auth login/i.test(all) };
}
export function cleanError(result: Partial<{ auth: boolean; spawnError: string; stderr: string; stdout: string }> | null | undefined): string {
  if (!result) return '';
  if (result.auth) return AUTH_MESSAGE;
  return clipError(String(result.spawnError || result.stderr || result.stdout || '').trim());
}
export const larkCliError = (result: any): string => clipError(String(result?.spawnError || result?.stderr || result?.stdout || '').trim());
export function collectText(result: any): string {
  const parts: string[] = [];
  const visit = (value: any, depth = 0): void => {
    if (depth > 6 || value == null) return;
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
      parts.push(String(value));
      return;
    }
    if (Array.isArray(value)) {
      for (const item of value) visit(item, depth + 1);
      return;
    }
    if (typeof value === 'object') {
      for (const key of ['text', 'content', 'value', 'message', 'stdout', 'stderr', 'output']) {
        if (key in value) visit(value[key], depth + 1);
      }
    }
  };
  visit(result?.content);
  visit(result?.value);
  return parts.join('\n');
}
