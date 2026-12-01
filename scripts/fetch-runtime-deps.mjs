/**
 * 把 verify 需要的依赖从 app.asar 里解出来（闭包式，一次一个 `ERR_MODULE_NOT_FOUND`）。
 *
 * 为什么需要它：DSH 桌面版的运行时**整个打在 `app.asar` 里**，
 * 文件系统上根本没有 `<安装目录>/resources/dsh/node_modules` 这个目录，
 * 于是 `scripts/verify.mjs` 在 `findDshNodeModules()` 那一步就退出了 —— 校验跑不起来，
 * 而"跑不起来"和"全绿"在报告里长得一模一样，这是最坏的一种沉默。
 *
 * 用法：
 *   node scripts/fetch-runtime-deps.mjs [app.asar 路径] [输出目录]
 *   不给就取 DSH_ASAR / ~/.dsh/runtime-nm，装完把 DSH_NODE_MODULES 指到
 *   `<输出目录>/dsh/node_modules` 再跑 verify。
 *
 * 只写输出目录，不碰仓库、不碰 profile。asar 里的文件按 Buffer 原样写出，不经过任何编码转换。
 */
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';

const ASAR = process.argv[2] ?? process.env.DSH_ASAR ?? '';
const OUT = process.argv[3] ?? process.env.DSH_RUNTIME_NM ?? join(process.env.USERPROFILE ?? '', '.dsh', 'runtime-nm');

if (ASAR === '') {
  console.error('要给 app.asar 路径：node scripts/fetch-runtime-deps.mjs <app.asar> [输出目录]');
  process.exit(1);
}

const NODE_MODULES = join(OUT, 'dsh', 'node_modules');

/** asar = 4 字节魔数 + pickle 头 + header JSON + 拼接的文件体；这里只读不改。 */
const buffer = readFileSync(ASAR);
const headerSize = buffer.readUInt32LE(4);
const headerStringSize = buffer.readUInt32LE(12);
const header = JSON.parse(buffer.subarray(16, 16 + headerStringSize).toString('utf8'));
const baseOffset = 8 + headerSize;

const entries = [];
(function walk(node, prefix) {
  for (const [name, child] of Object.entries(node.files ?? {})) {
    const rel = prefix === '' ? name : `${prefix}/${name}`;
    if (child.files !== undefined) walk(child, rel);
    else if (child.unpacked !== true) entries.push({ rel, offset: Number(child.offset), size: child.size });
  }
})(header, '');

/** 解一个包目录；返回解出的文件数，asar 里没有就 false。 */
function extract(prefix) {
  const hits = entries.filter((entry) => entry.rel === prefix || entry.rel.startsWith(`${prefix}/`));
  if (hits.length === 0) return false;
  for (const entry of hits) {
    const from = baseOffset + entry.offset;
    const to = join(OUT, entry.rel);
    mkdirSync(dirname(to), { recursive: true });
    writeFileSync(to, buffer.subarray(from, from + entry.size)); // 原样写，不转码
  }
  return hits.length;
}

for (let round = 1; round <= 60; round += 1) {
  const run = spawnSync(process.execPath, ['scripts/verify.mjs'], {
    cwd: process.cwd(),
    env: { ...process.env, DSH_NODE_MODULES: NODE_MODULES },
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  });
  const output = `${run.stdout ?? ''}${run.stderr ?? ''}`;
  if (run.status === 0) {
    console.log(output.trimEnd());
    console.log(`\n依赖补齐完成（${round - 1} 轮）。以后直接跑：`);
    console.log(`  DSH_NODE_MODULES=${NODE_MODULES} node scripts/verify.mjs`);
    process.exit(0);
  }
  const missing = /Cannot find package '([^']+)'/.exec(output);
  if (missing === null) {
    console.log(output.trimEnd());
    console.log('\n不是缺包问题，停在这里（剩下的失败是真的失败）。');
    process.exit(run.status ?? 1);
  }
  const count = extract(`dsh/node_modules/${missing[1]}`);
  if (count === false) {
    console.error(`asar 里也找不到 ${missing[1]}`);
    process.exit(2);
  }
  console.log(`第 ${round} 轮：补 ${missing[1]}（${count} 个文件）`);
}
console.error('补了 60 轮还没齐，停。');
process.exit(3);
