import { defaultLogFile, readLogTail } from '../log.ts';

const lines = Number(process.argv[2] ?? 100);
const file = defaultLogFile();
const tail = readLogTail(file, Number.isFinite(lines) && lines > 0 ? lines : 100);
if (!tail) {
  console.error(`暂无日志：${file}`);
  process.exitCode = 1;
} else {
  console.log(tail);
}
