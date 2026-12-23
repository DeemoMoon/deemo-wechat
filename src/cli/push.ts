import { pushText } from '../bridge/push.ts';
import { defaultStateDir } from '../state/token-store.ts';

const stateDir = defaultStateDir();
const text = process.argv.slice(2).join(' ');

try {
  if (text.length === 0) {
    throw new Error('用法：pnpm push "文本"');
  }
  const result = await pushText({
    stateDir,
    text,
    log: (message) => console.error(message),
  });
  console.log(`Push 发送成功：${result.ownerUserId}（${result.chunks} 段）`);
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
