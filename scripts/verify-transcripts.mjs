/**
 * 校验通道的只读跑批：把记忆里的具体证据串拿回它出生的会话里找出处。
 *
 * 只读 —— 不写库、不写提案、不改任何条目。产出是一张报告，用来回答一个问题：
 * **这套零模型判据在真数据上到底有没有用**。
 *
 * 它不判对错。`no-footprint` 的意思是"这条记忆里的具体串，在出生会话的人和工具说过的话里
 * 一个都没找到"，可能是换了说法，也可能是原文只被摘要过——看证据，别当判决用。
 *
 * 用法：
 *   node scripts/verify-transcripts.mjs
 *   node scripts/verify-transcripts.mjs --root <dir> --store <file> --json --samples 8
 */
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { defaultSessionRoot } from '../lib/replay.js';
import { VERIFY_VERSION, verifyAll } from '../lib/verify.js';

function argOf(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  if (index === -1) return fallback;
  const value = process.argv[index + 1];
  return value === undefined || value.startsWith('--') ? fallback : value;
}

const root = argOf('root', defaultSessionRoot());
const storePath = argOf('store', join(homedir(), '.dsh', 'memory-loom', 'store.json'));
const samples = Number.parseInt(argOf('samples', '3'), 10);
const asJson = process.argv.includes('--json');

const state = JSON.parse(readFileSync(storePath, 'utf8'));
const memories = (state.memories ?? []).filter((row) => row.status === 'active');
const report = verifyAll({ memories, root });

if (asJson) {
  console.log(JSON.stringify({ version: VERIFY_VERSION, root, storePath, ...report }, null, 2));
  process.exit(0);
}

const reachable = report.sessions.filter((item) => item.found && item.toolResults + item.snippets > 0);
const covered = reachable.reduce((sum, item) => sum + item.checked, 0);

console.log(`校验通道 ${VERIFY_VERSION}（取证，不判真伪）`);
console.log(`库：${storePath}`);
console.log(`日志根：${root}`);
console.log('');
console.log(`活跃记忆 ${memories.length} 条，分在 ${report.sessions.length} 个会话里`);
console.log(`能读到原文的会话 ${reachable.length} 个，覆盖 ${covered} / ${report.total} 条记忆（${((covered / Math.max(1, report.total)) * 100).toFixed(1)}%）`);
console.log('');
console.log('四种结局：');
for (const [verdict, count] of Object.entries(report.counts)) {
  const share = report.total === 0 ? 0 : (count / report.total) * 100;
  console.log(`  ${verdict.padEnd(13)} ${String(count).padStart(4)}  ${share.toFixed(1).padStart(5)}%`);
}

const failures = report.sessions.filter((item) => item.error !== null);
if (failures.length > 0) {
  console.log('');
  console.log(`读日志失败 ${failures.length} 个会话：`);
  for (const item of failures.slice(0, 5)) console.log(`  ${item.sessionId}：${item.error}`);
}

for (const verdict of ['no-footprint', 'partial']) {
  const rows = report.proposals.filter((item) => item.verdict === verdict).slice(0, samples);
  if (rows.length === 0) continue;
  console.log('');
  console.log(`—— ${verdict} 抽样 ${rows.length} 条（看证据，别当判决） ——`);
  for (const row of rows) {
    console.log(`  [${row.kind}] ${row.text.slice(0, 70)}`);
    console.log(`    ${row.reasons[0]}${row.reasons[1] === undefined ? '' : `｜${row.reasons[1]}`}`);
    if (row.quotes.length > 0) console.log(`    原文：${row.quotes[0].slice(0, 70)}`);
  }
}
