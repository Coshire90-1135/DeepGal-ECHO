#!/usr/bin/env node
/**
 * export-opensource.mjs —— 开源导出脚本（零依赖，Node >= 18）
 *
 * 用途：
 *   把「当前工作区」快照成一个全新的开源仓库目录。文件清单以
 *   `git ls-files --cached --others --exclude-standard` 为准
 *   （= 已跟踪文件 + 未被 ignore 的未跟踪文件，即将来会进仓库的全部内容），
 *   复制到目标目录后写入一份精简的 .gitignore，并在目标目录里
 *   执行 `git init` + `git add -A`，建一条全新历史（只在新目录里操作，
 *   完全不动原仓库的 git 状态）。
 *
 * 硬安全过滤（最后一道闸）：
 *   任何路径命中 /keystore|signing|\.jks$/i（不分大小写）一律拒收，
 *   并在输出中列为 SKIPPED。这样即使将来有人改了 .gitignore、把签名
 *   密钥/证书重新放回跟踪范围，导出时也会被这里拦下，绝不会进开源仓库。
 *
 * 用法：
 *   node scripts/export-opensource.mjs                  # 只打印计划：枚举数、将复制的文件数、SKIPPED 清单，不写盘
 *   node scripts/export-opensource.mjs --dry-run        # 同上（显式干跑：即使同时给了 --target 也不写盘）
 *   node scripts/export-opensource.mjs --target <dir>   # 真正导出到 <dir>（相对路径按当前 cwd 解析），
 *                                                       # 复制 + 写 .gitignore + git init + git add -A
 *
 * 说明：
 *   - 默认目标目录为 ../<本仓库名>-opensource，但只要不显式传 --target，
 *     脚本绝不落盘；想导到默认位置就显式传 `--target ../<名字>-opensource`。
 *   - 目标目录若已存在且非空，脚本会直接报错退出（防止误覆盖）。
 *   - 建议把目标目录放在源仓库外面，避免导出产物出现在原仓库的 git status 里。
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
// 源仓库根目录 = 本脚本所在目录的上一级（scripts/..）
const REPO_ROOT = path.resolve(SCRIPT_DIR, '..');

function fail(msg) {
  console.error(`[export-opensource] 错误：${msg}`);
  process.exit(1);
}

// ---------- 参数解析 ----------
const argv = process.argv.slice(2);
let targetArg = null;
let dryRun = false;

for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === '--dry-run') {
    dryRun = true;
  } else if (a === '--target') {
    targetArg = argv[++i];
    if (!targetArg) fail('--target 需要跟一个目录参数');
  } else if (a.startsWith('--target=')) {
    targetArg = a.slice('--target='.length);
    if (!targetArg) fail('--target= 不能为空');
  } else if (a === '-h' || a === '--help') {
    console.log(
      [
        '用法：node scripts/export-opensource.mjs [--dry-run] [--target <dir>]',
        '',
        '  （无参数）        打印导出计划（文件数 + SKIPPED 清单），不写盘',
        '  --dry-run        显式干跑：永远不写盘',
        '  --target <dir>   真正导出到 <dir>：复制文件 + 写精简 .gitignore + git init + git add -A',
      ].join('\n'),
    );
    process.exit(0);
  } else {
    fail(`未知参数：${a}（--help 查看用法）`);
  }
}

// 默认目标：../<本仓库名>-opensource（仅展示用；不显式传 --target 就不落盘）
const defaultTarget = path.resolve(REPO_ROOT, '..', `${path.basename(REPO_ROOT)}-opensource`);
const targetDir = targetArg ? path.resolve(process.cwd(), targetArg) : defaultTarget;
const willWrite = targetArg != null && !dryRun;

// ---------- 1. 枚举当前工作区将进入新仓库的全部文件 ----------
let stdoutBuf;
try {
  stdoutBuf = execFileSync(
    'git',
    ['-C', REPO_ROOT, '-c', 'core.quotepath=false', 'ls-files', '--cached', '--others', '--exclude-standard', '-z'],
    { maxBuffer: 256 * 1024 * 1024, encoding: 'buffer' },
  );
} catch (err) {
  fail(`无法枚举 git 文件清单（是否在 git 仓库内？）：${err.message}`);
}
const allPaths = [...new Set(stdoutBuf.toString('utf8').split('\0').filter(Boolean))];

// ---------- 2. 硬安全过滤 ----------
const SECRET_PATH_RE = /keystore|signing|\.jks$/i;

const accepted = [];
const secretSkipped = [];
for (const p of allPaths) {
  if (SECRET_PATH_RE.test(p)) secretSkipped.push(p);
  else accepted.push(p);
}

// 再做一轮落地检查：索引里有但磁盘上已删除的、以及符号链接，都不复制
const missing = [];
const symlinkSkipped = [];
const copyList = [];
for (const p of accepted) {
  let st;
  try {
    st = fs.lstatSync(path.join(REPO_ROOT, p));
  } catch {
    missing.push(p);
    continue;
  }
  if (st.isSymbolicLink()) {
    symlinkSkipped.push(p);
    continue;
  }
  copyList.push(p);
}

// ---------- 3. 汇报清单 ----------
function printSkippedLists() {
  if (secretSkipped.length === 0) {
    console.log('SKIPPED（硬安全过滤命中）：无');
  } else {
    console.log(`SKIPPED（硬安全过滤命中 /keystore|signing|\\.jks$/i，共 ${secretSkipped.length} 个，绝不复制）：`);
    for (const p of secretSkipped) console.log(`  - ${p}`);
  }
  if (symlinkSkipped.length > 0) {
    console.log(`SKIPPED（符号链接，共 ${symlinkSkipped.length} 个）：`);
    for (const p of symlinkSkipped) console.log(`  - ${p}`);
  }
  if (missing.length > 0) {
    console.log(`SKIPPED（索引中有但磁盘上已不存在，共 ${missing.length} 个）：`);
    for (const p of missing) console.log(`  - ${p}`);
  }
}

console.log('=== 开源导出计划 ===');
console.log(`源仓库：${REPO_ROOT}`);
console.log(
  `目标目录：${targetDir}${
    willWrite
      ? ''
      : targetArg
        ? '（--dry-run：本次不写盘）'
        : '（默认值；本次不写盘，真正导出请显式传 --target <dir>）'
  }`,
);
console.log(`git 枚举文件总数：${allPaths.length}`);
console.log(`将复制文件数：${copyList.length}`);
printSkippedLists();

if (!willWrite) {
  console.log('（未显式指定 --target，未写盘。要真正导出：node scripts/export-opensource.mjs --target <dir>）');
  process.exit(0);
}

// ---------- 4. 真正导出 ----------
if (fs.existsSync(targetDir)) {
  if (path.resolve(targetDir) === REPO_ROOT) fail('目标目录不能是源仓库本身');
  const entries = fs.readdirSync(targetDir);
  if (entries.length > 0) fail(`目标目录已存在且非空（${targetDir}），请换一个目录或先清空，避免误覆盖`);
}

const relToRepo = path.relative(REPO_ROOT, targetDir);
if (relToRepo && !relToRepo.startsWith('..') && !path.isAbsolute(relToRepo)) {
  console.warn(`[警告] 目标目录在源仓库内部（${relToRepo}）；导出产物会出现在原仓库的 git status 里，建议放到仓库外。`);
}

fs.mkdirSync(targetDir, { recursive: true });

let copied = 0;
for (const p of copyList) {
  const dest = path.join(targetDir, p);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(path.join(REPO_ROOT, p), dest);
  copied++;
  if (copied % 100 === 0) console.log(`  已复制 ${copied}/${copyList.length} ...`);
}
console.log(`复制完成：${copied}/${copyList.length}`);

// ---------- 5. 写精简 .gitignore ----------
const NEW_GITIGNORE = [
  'node_modules/',
  'dist/',
  'release/',
  'reference/',
  'apk/*.apk',
  'android/keystore.properties',
  'android/signing/',
].join('\n') + '\n';
fs.writeFileSync(path.join(targetDir, '.gitignore'), NEW_GITIGNORE, 'utf8');
console.log('已写入精简 .gitignore：');
console.log(
  NEW_GITIGNORE
    .split('\n')
    .filter(Boolean)
    .map((l) => `  ${l}`)
    .join('\n'),
);

// ---------- 6. 目标目录里建全新 git 历史 ----------
function runGit(args, cwd) {
  const out = execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const trimmed = String(out).trim();
  console.log(`$ git ${args.join(' ')}`);
  if (trimmed) console.log(trimmed.split('\n').map((l) => `  ${l}`).join('\n'));
}

runGit(['init'], targetDir);
runGit(['add', '-A'], targetDir);

// ---------- 7. 打印 status 前 20 行与文件总数 ----------
const statusOut = execFileSync('git', ['-C', targetDir, '-c', 'core.quotepath=false', 'status', '--short'], {
  encoding: 'utf8',
  maxBuffer: 64 * 1024 * 1024,
});
const statusLines = statusOut.split('\n').filter(Boolean);
console.log(`文件总数（新仓库已暂存）：${statusLines.length}`);
console.log(
  `  其中复制自源工作区 ${copied} 个；${
    copyList.includes('.gitignore') ? '源 .gitignore 已被上面的精简版覆盖' : '另新写入精简版 .gitignore'
  }，不包含 .git 等任何 git 元数据。`,
);
console.log('git status --short 前 20 行：');
for (const l of statusLines.slice(0, 20)) console.log(`  ${l}`);
if (statusLines.length > 20) console.log(`  ...（其余 ${statusLines.length - 20} 行省略）`);
console.log(`\n完成。开源仓库已就绪：${targetDir}`);
console.log('提醒：尚未 commit，检阅后在新仓库里自行提交第一条历史。');
