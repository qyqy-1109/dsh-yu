/**
 * 实体冲突的只读报告：同一个主体、同一个字段、两个不同的值。
 *
 * 它回答的问题很窄：**库里有没有两句话在说同一件事的两个版本**（"0.70.1 已 push" vs "0.74.0 已 push"）。
 * 不判谁对 —— 只把"更早的那条可能过期"和"更晚的那条"并排摆出来，动不动由人定。
 *
 * 一个必须说清的前提：**主体是写入时给的**（`memory_write` 的 `subject`）。
 * 老条目没有主体，这里一律不比较 —— 所以头一段先把欠账打出来：
 * 带主体的条数 / 活跃总数。不猜、不回填（事后从自由文本推主体实测只有 11% 命中）。
 *
 * 用法：
 *   node scripts/entity-conflicts.mjs
 *   node scripts/entity-conflicts.mjs --store <file> --json
 */
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { findConflicts, subjectVocabulary } from '../lib/entities.js';

function argOf(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  if (index === -1) return fallback;
  const value = process.argv[index + 1];
  return value === undefined || value.startsWith('--') ? fallback : value;
}

const storePath = argOf('store', join(homedir(), '.dsh', 'memory-loom', 'store.json'));
const asJson = process.argv.includes('--json');

const state = JSON.parse(readFileSync(storePath, 'utf8'));
const active = (state.memories ?? []).filter((row) => row.status === 'active');
const subjects = subjectVocabulary(state);
const conflicts = findConflicts(active, { subjects });

const subjected = active.filter((row) => typeof row.subject === 'string' && row.subject.length > 0).length;

if (asJson) {
  console.log(JSON.stringify({ storePath, subjects, subjected, active: active.length, conflicts }, null, 2));
  process.exit(0);
}

console.log(`库：${storePath}`);
console.log(`活跃 ${active.length} 条，其中带主体的 ${subjected} 条（${((subjected / Math.max(1, active.length)) * 100).toFixed(0)}%）`);
console.log('不带主体的不参与比较 —— 那是欠账，不是"没问题"。');
console.log('');
console.log(`主体词表（${subjects.length} 个）：${subjects.slice(0, 24).join('、')}${subjects.length > 24 ? '…' : ''}`);
console.log('');
console.log(`冲突 ${conflicts.length} 组：`);
for (const item of conflicts) {
  console.log(`  ${item.subject} · ${item.field}（${item.values.length} 个不同值）`);
  console.log(`    现在 ${item.newer.value}（${new Date(item.newer.at).toLocaleString()}）${String(item.newer.text).slice(0, 46)}`);
  for (const row of item.stale) {
    console.log(`    被盖过 ${row.value}（${new Date(row.at).toLocaleDateString()}）${row.memoryId}`);
  }
  console.log('    → 是否 supersedes 由人定');
}
if (conflicts.length === 0) {
  console.log('  没有"状态断言"型冲突。注意：事件记录（"某版本已 push"）永远为真，不算冲突 ——');
  console.log('  库里大半是这类历史记录，真正会过期的是"当前/现在/最新"这类状态句。');
}
