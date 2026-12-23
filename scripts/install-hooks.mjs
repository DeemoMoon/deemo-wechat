import { chmodSync, existsSync, lstatSync, mkdirSync, readlinkSync, symlinkSync, unlinkSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

function isSymlink(path) {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
}

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const gitDir = join(root, '.git');
if (!existsSync(gitDir)) {
  console.log('非 git 仓库，跳过 pre-commit 安装');
  process.exit(0);
}

const source = join(root, 'scripts', 'pre-commit');
const target = join(gitDir, 'hooks', 'pre-commit');
mkdirSync(join(gitDir, 'hooks'), { recursive: true });
chmodSync(source, 0o755);

if (existsSync(target) || isSymlink(target)) {
  if (isSymlink(target) && readlinkSync(target) === relative(dirname(target), source)) {
    console.log('pre-commit 已安装');
    process.exit(0);
  }
  unlinkSync(target);
}
symlinkSync(relative(dirname(target), source), target);
console.log('pre-commit 已安装');
