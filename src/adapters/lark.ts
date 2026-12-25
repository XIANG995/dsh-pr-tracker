/** lark-cli process gateway: binary lookup, current user resolution and card delivery. */
import path from 'node:path';
import { buildLarkSendArgs, extractFeishuUserId, parseJsonLoose, parseLarkSendResult } from '../core.js';
import type { FeishuConfig } from '../config.js';
import { messageOf } from '../shared/util.js';
import { pathExists } from './paths.js';
import { larkCliError, runProcess } from './process.js';

export const LARK_AUTH_ERROR = '未找到 lark-cli，请先安装并加入 PATH，或配置 feishu.larkCliPath';

export type LarkSendOutcome = { ok: true; messageId: string; chatId: string } | { ok: false; error: string };

export function createLarkGateway(getFeishu: () => FeishuConfig) {
  let larkBinary: { command: string; argsPrefix: string[] } | null = null;
  let userIdCache = '';

  const resolveBinary = async (): Promise<{ command: string; argsPrefix: string[] } | null> => {
    if (larkBinary) return larkBinary;
    const feishu = getFeishu();
    const configured = feishu.larkCliPath || process.env.LARK_CLI_BIN || process.env.LARK_CLI_PATH || '';
    if (configured) return (larkBinary = { command: configured, argsPrefix: [] });
    if (process.platform !== 'win32') return (larkBinary = { command: 'lark-cli', argsPrefix: [] });
    for (const target of ['lark-cli.exe', 'lark-cli.cmd', 'lark-cli']) {
      const found = await runProcess('where.exe', [target], { timeoutMs: 5000 });
      if (found.status !== 0) continue;
      for (const raw of found.stdout.split(/\r?\n/)) {
        const line = raw.trim();
        if (!line) continue;
        if (/\.exe$/i.test(line)) return (larkBinary = { command: line, argsPrefix: [] });
        if (/\.(?:cmd|bat)$/i.test(line)) {
          const dir = path.join(path.dirname(line), 'node_modules', '@larksuite', 'cli');
          const exe = path.join(dir, 'bin', 'lark-cli.exe'),
            js = path.join(dir, 'scripts', 'run.js');
          if (await pathExists(exe)) return (larkBinary = { command: exe, argsPrefix: [] });
          if (await pathExists(js)) return (larkBinary = { command: process.execPath, argsPrefix: [js] });
        }
        if (await pathExists(line)) return (larkBinary = { command: line, argsPrefix: [] });
      }
    }
    return null;
  };

  const run = async (args: string[]): Promise<any> => {
    const binary = await resolveBinary();
    if (!binary) return { status: -1, stdout: '', stderr: '', spawnError: LARK_AUTH_ERROR };
    return runProcess(binary.command, [...binary.argsPrefix, ...args], { timeoutMs: getFeishu().timeoutMs });
  };

  const resolveUserId = async (): Promise<string> => {
    const feishu = getFeishu();
    if (feishu.userId) return feishu.userId;
    if (userIdCache) return userIdCache;
    const result = await run(['auth', 'status', '--json']);
    if (result.status !== 0) throw new Error(`获取当前飞书用户失败：${larkCliError(result)}`);
    const parsed: any = parseJsonLoose(result.stdout),
      user = parsed?.identities?.user;
    // Bot notifications only need open_id: user DPoP may be unavailable while bot identity still works.
    if (user && user.available === false && feishu.identity === 'user') throw new Error(user.message || '当前飞书用户身份不可用，请先执行 lark-cli auth login');
    const id = extractFeishuUserId(parsed);
    if (!id) throw new Error('未找到当前飞书用户 open_id，请先执行 lark-cli auth login');
    userIdCache = id;
    return id;
  };

  return {
    run,
    resolveUserId,
    async sendCard(card: unknown, kindPrefix: string, fingerprint: string): Promise<LarkSendOutcome> {
      try {
        const feishu = getFeishu();
        const userId = await resolveUserId();
        const result = await run(
          buildLarkSendArgs({ userId, identity: feishu.identity, card, idempotencyKey: `dshpr-${kindPrefix}-${fingerprint}` })
        );
        const parsed: any = parseLarkSendResult(result.stdout);
        if (result.status !== 0 || !parsed.ok) throw new Error(parsed.error || larkCliError(result) || `lark-cli 退出码 ${result.status}`);
        return { ok: true, messageId: parsed.messageId || '', chatId: parsed.chatId || '' };
      } catch (error) {
        return { ok: false, error: messageOf(error) };
      }
    }
  };
}
