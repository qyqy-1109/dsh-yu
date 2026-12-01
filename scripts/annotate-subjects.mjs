/**
 * 给已有条目补主体（人工清单驱动，默认只预览）。
 *
 * 为什么不是自动回填：事后从自由文本推主体，实测 325 条里只有 20% 能推出项目名。
 * 猜出来的假主体比没有主体更坏 —— 它会让两条不同项目的话被当成同一个槽，凑出假冲突。
 * 所以这里只做一件事：**照着一份人写好的清单改字段**，一条一条来。
 *
 * 清单格式（JSON 数组）：
 *   [{ "id": "uuid", "subject": "dsh-memory-loom", "why": "0.67.0（32b7037）已 push" }]
 *
 * 用法：
 *   node scripts/annotate-subjects.mjs docs/reports/subject-backfill-2026-12-01.json --dry-run
 *   node scripts/annotate-subjects.mjs docs/reports/subject-backfill-2026-12-01.json --apply
 */
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { MemoryStore } from '../lib/store.js';

function argOf(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  if (index === -1) return fallback;
  const value = process.argv[index + 1];
  return value === undefined || value.startsWith('--') ? fallback : value;
}

const planPath = process.argv[2];
if (planPath === undefined || planPath.startsWith('--')) {
  console.error('要给清单文件：node scripts/annotate-subjects.mjs <plan.json> [--apply]');
  process.exit(1);
}
const apply = process.argv.includes('--apply');
const storePath = argOf('store', join(homedir(), '.dsh', 'memory-loom', 'store.json'));

const plan = JSON.parse(readFileSync(planPath, 'utf8'));
if (!Array.isArray(plan)) {
  console.error('清单必须是数组');
  process.exit(1);
}

const store = new MemoryStore({ file: storePath });
await store.open();
if (store.loadError !== null) {
  console.error(`库读不出来：${store.loadError}`);
  process.exit(1);
}

let changed = 0;
let skipped = 0;
for (const item of plan) {
  const id = String(item?.id ?? '');
  const subject = item?.subject === null ? null : String(item?.subject ?? '').trim();
  const row = store.byId(id);
  if (row === undefined) {
    console.log(`跳过 ${id}：库里没有这条`);
    skipped += 1;
    continue;
  }
  const before = row.subject ?? null;
  if (before === subject) {
    console.log(`跳过 ${id}：主体已经是「${subject}」`);
    skipped += 1;
    continue;
  }
  const peek = String(row.text).slice(0, 42);
  console.log(`${apply ? '改' : '将改'} ${id}  「${before ?? '（空）'}」→「${subject}」  ${peek}`);
  if (!apply) continue;
  const result = await store.annotate(id, { subject });
  if (result.ok === true) changed += 1;
  else {
    console.log(`  没改成：${result.reason}`);
    skipped += 1;
  }
}

console.log('');
console.log(apply ? `已改 ${changed} 条，跳过 ${skipped} 条。` : `预览：共 ${plan.length} 条，跳过 ${skipped} 条。加 --apply 才真写。`);
if (!apply) console.log('（跑完记得重启宿主，或等下一次写入自动并盘）');
