import { createPiAgent } from '../bridge/pi-agent.ts';
import { runDaemon } from '../bridge/daemon.ts';
import { createFileLogger } from '../log.ts';
import { defaultStateDir, loadCredentials } from '../state/token-store.ts';

const fileLog = createFileLogger();
const log = (message: string) => {
  console.error(message);
  fileLog(message);
};

const stateDir = defaultStateDir();
const credentials = loadCredentials(stateDir);
if (!credentials) {
  log('尚未登录：请先运行 pnpm ilink:login');
  process.exit(1);
}

const controller = new AbortController();
process.on('SIGINT', () => controller.abort());
process.on('SIGTERM', () => controller.abort());

try {
  await runDaemon({
    baseUrl: credentials.baseUrl,
    botToken: credentials.botToken,
    stateDir,
    signal: controller.signal,
    createAgent: (cwd, sessionDir, options) => createPiAgent({ cwd, sessionDir, ...(options ?? {}) }),
    log,
  });
} catch (error) {
  log(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
