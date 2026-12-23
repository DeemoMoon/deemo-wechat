import http from 'node:http';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { MAX_OUTBOUND_CHUNK_CHARS } from '../bridge/chunk.ts';
import { pushErrorCode, pushText } from '../bridge/push.ts';
import { createFileLogger, logFileForStateDir } from '../log.ts';
import { resolveStateDir } from '../state/state-dir.ts';

const API_VERSION = '1';
const DEFAULT_TIMEOUT_MS = 20_000;
const MAX_TEXT_LENGTH = 20_000;
const MAX_BODY_BYTES = 64 * 1024;
const ERROR_CODES = [
  'USAGE',
  'NO_CREDENTIALS',
  'NO_OWNER',
  'TOKEN_EXPIRED',
  'NOT_CONNECTED',
  'SEND_FAILED',
  'INVALID_RESPONSE',
  'TIMEOUT',
];
const EXIT_CODES = { ok: 0, other: 1, usage: 2, validation: 3, send: 4 };
const SCRIPT_PATH = fileURLToPath(import.meta.url);
const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url));

interface CliOptions {
  json: boolean;
  stdin: boolean;
  direct: boolean;
  timeoutMs: number;
  help: boolean;
  version: boolean;
  capabilities: boolean;
  positionals: string[];
}

class CliError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

function packageVersion(): string {
  try {
    const pkg = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8')) as { version?: string };
    return pkg.version ?? '0.0.0';
  } catch {
    return '0.0.0';
  }
}

function parseArgs(argv: string[]): CliOptions {
  const options: CliOptions = {
    json: false,
    stdin: false,
    direct: false,
    timeoutMs: DEFAULT_TIMEOUT_MS,
    help: false,
    version: false,
    capabilities: false,
    positionals: [],
  };
  let endOfOptions = false;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]!;
    if (endOfOptions) {
      options.positionals.push(arg);
      continue;
    }
    if (arg === '--') {
      endOfOptions = true;
    } else if (arg === '--json') {
      options.json = true;
    } else if (arg === '--stdin') {
      options.stdin = true;
    } else if (arg === '--direct') {
      options.direct = true;
    } else if (arg === '--help' || arg === '-h') {
      options.help = true;
    } else if (arg === '--version' || arg === '-v') {
      options.version = true;
    } else if (arg === '--capabilities') {
      options.capabilities = true;
    } else if (arg === '--timeout' || arg.startsWith('--timeout=')) {
      const raw = arg === '--timeout' ? argv[++index] : arg.slice('--timeout='.length);
      const value = Number(raw);
      if (!Number.isInteger(value) || value <= 0) throw new CliError('USAGE', '--timeout 需要正整数毫秒值');
      options.timeoutMs = value;
    } else if (arg.startsWith('-')) {
      throw new CliError('USAGE', `未知选项：${arg}（文本以 - 开头时请写在 -- 之后）`);
    } else {
      options.positionals.push(arg);
    }
  }
  return options;
}

function helpText(): string {
  return `wechat-push — 通过微信 iLink 扩展向 Owner 发送 Push 消息

用法：
  wechat-push [选项] <文本>
  echo "文本" | wechat-push --stdin [选项]
  node ${SCRIPT_PATH} [选项] <文本>

选项：
  --json          输出机器可读 JSON（stdout 仅一行 JSON，日志走 stderr）
  --stdin         从 stdin 读取全文作为文本（推荐 Python/脚本使用）
  --direct        跳过本地扩展接口，直接读取凭证调用 iLink 发送
  --timeout <ms>  本地接口超时（默认 ${DEFAULT_TIMEOUT_MS}）
  --capabilities  打印接口能力清单 JSON
  --version       打印版本
  --help, -h      打印本帮助

默认顺序：先调用扩展本地接口 control.sock（Pi 常驻时使用实时状态），
不可用（无 socket/超时/5xx）时自动回退为直连 iLink 发送；
本地接口返回业务拒绝（400/409）时直接报错，不重复回退。

接口契约：docs/external-api.md（apiVersion ${API_VERSION}）
状态目录：默认按当前项目路径分目录 ~/.pi/agent/wechat-ilink/projects/<项目>-<hash>；
环境变量：WECHAT_ILINK_STATE_DIR（显式覆盖状态目录）、WECHAT_ILINK_LOG_FILE（日志文件）
退出码：0 成功；2 参数错误；3 推送校验失败；4 发送失败；1 其他`;
}

function capabilities(stateDir: string) {
  return {
    name: 'wechat-push',
    version: packageVersion(),
    apiVersion: API_VERSION,
    transports: ['unix-socket', 'direct-cli'],
    socketPath: join(stateDir, 'control.sock'),
    stateDir,
    limits: {
      maxTextLength: MAX_TEXT_LENGTH,
      maxBodyBytes: MAX_BODY_BYTES,
      chunkChars: MAX_OUTBOUND_CHUNK_CHARS,
    },
    options: ['--json', '--stdin', '--direct', '--timeout', '--capabilities', '--version', '--help'],
    errorCodes: ERROR_CODES,
    exitCodes: EXIT_CODES,
  };
}

function exitCodeFor(code: string): number {
  if (code === 'USAGE') return EXIT_CODES.usage;
  if (code === 'NO_CREDENTIALS' || code === 'NO_OWNER' || code === 'TOKEN_EXPIRED') return EXIT_CODES.validation;
  if (code === 'NOT_CONNECTED' || code === 'SEND_FAILED' || code === 'INVALID_RESPONSE' || code === 'TIMEOUT') {
    return EXIT_CODES.send;
  }
  return EXIT_CODES.other;
}

interface Output {
  json: boolean;
  emitSuccess(payload: { via: string; ownerUserId?: string; chunks: number }): void;
  emitError(code: string, message: string, via?: string): void;
  log(message: string): void;
}

function createOutput(json: boolean): Output {
  return {
    json,
    emitSuccess(payload) {
      if (json) {
        console.log(JSON.stringify({ ok: true, apiVersion: API_VERSION, via: payload.via, ownerUserId: payload.ownerUserId, chunks: payload.chunks }));
      } else if (payload.via === 'socket') {
        console.log(`已通过微信通道发送（${payload.chunks} 段）`);
      } else {
        console.log(`Push 发送成功：${payload.ownerUserId ?? ''}（${payload.chunks} 段）`);
      }
    },
    emitError(code, message, via) {
      if (json) {
        console.log(JSON.stringify({ ok: false, apiVersion: API_VERSION, ...(via ? { via } : {}), code, error: message }));
      } else {
        console.error(message);
      }
      process.exitCode = exitCodeFor(code);
    },
    log(message) {
      console.error(message);
    },
  };
}

function sendViaSocket(socketPath: string, text: string, timeoutMs: number): Promise<{ status: number; body: string }> {
  const payload = JSON.stringify({ text });
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        socketPath,
        path: '/send',
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) },
        timeout: timeoutMs,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }));
      },
    );
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end(payload);
  });
}

function parseResponse(body: string): { ok?: boolean; ownerUserId?: string; chunks?: number; code?: string; error?: string } | undefined {
  try {
    const parsed = JSON.parse(body) as Record<string, unknown>;
    return parsed && typeof parsed === 'object' ? (parsed as any) : undefined;
  } catch {
    return undefined;
  }
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  const raw = Buffer.concat(chunks).toString('utf8');
  return raw.replace(/\r?\n$/, '');
}

async function main(): Promise<void> {
  const stateDir = resolveStateDir();
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log(helpText());
    return;
  }
  if (options.version) {
    console.log(`wechat-push ${packageVersion()} (apiVersion ${API_VERSION})`);
    return;
  }
  if (options.capabilities) {
    console.log(JSON.stringify(capabilities(stateDir), null, 2));
    return;
  }

  const output = createOutput(options.json);
  try {
    if (options.stdin && options.positionals.length > 0) {
      throw new CliError('USAGE', '--stdin 与位置参数文本不能同时使用');
    }
    const text = options.stdin ? await readStdin() : options.positionals.join(' ');
    if (!text) throw new CliError('USAGE', '用法：wechat-push "文本" 或 echo "文本" | wechat-push --stdin');
    if (text.length > MAX_TEXT_LENGTH) {
      throw new CliError('USAGE', `文本过长（上限 ${MAX_TEXT_LENGTH} 字符）`);
    }

    if (!options.direct) {
      try {
        const response = await sendViaSocket(join(stateDir, 'control.sock'), text, options.timeoutMs);
        if (response.status >= 200 && response.status < 300) {
          const parsed = parseResponse(response.body);
          if (!parsed || parsed.ok !== true) {
            output.emitError('INVALID_RESPONSE', '本地通道接口返回了无法识别的响应', 'socket');
            return;
          }
          output.emitSuccess({
            via: 'socket',
            ownerUserId: typeof parsed.ownerUserId === 'string' ? parsed.ownerUserId : undefined,
            chunks: typeof parsed.chunks === 'number' ? parsed.chunks : 1,
          });
          return;
        }
        if (response.status === 400 || response.status === 409) {
          const parsed = parseResponse(response.body);
          const code = typeof parsed?.code === 'string' ? parsed.code : response.status === 400 ? 'USAGE' : 'SEND_FAILED';
          const message = typeof parsed?.error === 'string' ? parsed.error : `发送失败（HTTP ${response.status}）`;
          output.emitError(code, message, 'socket');
          return;
        }
        output.log(`wechat-push: 本地通道接口返回 HTTP ${response.status}，回退到直接发送`);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        output.log(
          message === 'timeout'
            ? 'wechat-push: 本地通道接口超时，回退到直接发送'
            : `wechat-push: 本地通道接口不可用（${message}），回退到直接发送`,
        );
      }
    }

    const fileLog = createFileLogger(logFileForStateDir(stateDir));
    const log = (message: string) => {
      output.log(message);
      fileLog(message);
    };
    try {
      const result = await pushText({ stateDir, text, log });
      output.emitSuccess({ via: 'direct', ownerUserId: result.ownerUserId, chunks: result.chunks });
      fileLog(`Push 发送成功：${result.ownerUserId}（${result.chunks} 段）`);
    } finally {
      await fileLog.flush().catch(() => {});
    }
  } catch (error) {
    if (error instanceof CliError) {
      output.emitError(error.code, error.message);
      return;
    }
    const message = error instanceof Error ? error.message : String(error);
    output.emitError(pushErrorCode(error), message, options.direct ? 'direct' : undefined);
  }
}

await main();
