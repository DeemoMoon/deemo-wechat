import { pushText } from '../bridge/push.ts';
import { createFileLogger } from '../log.ts';
import { defaultStateDir } from '../state/token-store.ts';

const fileLog = createFileLogger();
const log = (message: string) => {
  console.error(message);
  fileLog(message);
};

const stateDir = defaultStateDir();
const text = process.argv.slice(2).join(' ');

try {
  if (text.length === 0) {
    throw new Error('用法：pnpm ilink:push "文本"');
  }
  const result = await pushText({
    stateDir,
    text,
    log,
  });
  const success = `Push 发送成功：${result.ownerUserId}（${result.chunks} 段）`;
  console.log(success);
  fileLog(success);
} catch (error) {
  log(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
