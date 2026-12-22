#!/usr/bin/env node
// Repo guardrail: validates installed skills, skills-lock.json sync, and doc links.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const errors = [];

// 1. Skills: every installed skill has valid frontmatter matching its directory.
const skillsDir = join(root, '.agents/skills');
const installed = existsSync(skillsDir)
  ? readdirSync(skillsDir).filter((n) => statSync(join(skillsDir, n)).isDirectory())
  : [];
for (const name of installed) {
  const file = join(skillsDir, name, 'SKILL.md');
  if (!existsSync(file)) {
    errors.push(`skill ${name}: missing SKILL.md`);
    continue;
  }
  const text = readFileSync(file, 'utf8');
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n/);
  if (!m) {
    errors.push(`skill ${name}: missing frontmatter`);
    continue;
  }
  const fm = m[1];
  const nameMatch = fm.match(/^name:\s*(.+)$/m);
  const descMatch = fm.match(/^description:\s*(.+)$/m);
  if (!nameMatch) errors.push(`skill ${name}: frontmatter missing name`);
  else if (nameMatch[1].trim() !== name) errors.push(`skill ${name}: frontmatter name "${nameMatch[1].trim()}" != directory name`);
  if (!descMatch) errors.push(`skill ${name}: frontmatter missing description`);
}

// 2. skills-lock.json stays in sync with what is on disk.
const lockFile = join(root, 'skills-lock.json');
if (existsSync(lockFile)) {
  const locked = Object.keys(JSON.parse(readFileSync(lockFile, 'utf8')).skills ?? {});
  for (const n of installed) if (!locked.includes(n)) errors.push(`skills-lock.json: missing entry for installed skill ${n}`);
  for (const n of locked) if (!installed.includes(n)) errors.push(`skills-lock.json: entry ${n} has no installed skill`);
}

// 3. Markdown docs: relative links and repo doc paths resolve.
function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (['.git', 'node_modules', '.agents', '.scratch'].includes(name)) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (name.endsWith('.md')) out.push(p);
  }
  return out;
}
const docs = walk(root);
for (const file of docs) {
  const rel = file.slice(root.length + 1);
  const text = readFileSync(file, 'utf8').replace(/```[\s\S]*?```/g, '');
  for (const m of text.matchAll(/\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
    const target = m[1];
    if (/^(https?:|mailto:|#)/.test(target) || target.includes('<')) continue;
    const path = resolve(dirname(file), target.split('#')[0]);
    if (!existsSync(path)) errors.push(`${rel}: broken link -> ${target}`);
  }
  for (const m of text.matchAll(/`((?:docs|scripts)\/[\w./-]+\.(?:md|mjs)|AGENTS\.md)`/g)) {
    if (!existsSync(join(root, m[1]))) errors.push(`${rel}: missing referenced file -> ${m[1]}`);
  }
}

if (errors.length) {
  console.error(`check failed (${errors.length}):`);
  for (const e of errors) console.error(`  - ${e}`);
  process.exit(1);
}
console.log(`check ok: ${installed.length} skills, ${docs.length} markdown docs`);
