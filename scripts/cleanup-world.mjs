/**
 * 一次性迁移：world 收一遍（0.76.0）。
 *
 * 三类动作，全走治理链的现成入口，不直接改 store.json：
 *  ① 4 条含真因的发布记录 → write(fact, 原文照抄, supersedes:[旧id])：
 *     write 会把旧 world 软删归档（archivedReason='superseded'），一字不改地搬家。
 *  ② 9 条纯流水发布记录 → forget(id, {reason:'bulk-log'})：软删归档，可恢复。
 *  ③ 3 对同族第二版 → forget(旧id, {reason:'superseded'})：软删归档，留新的。
 *
 * 为什么 4 条迁 fact 而其余归档：那 4 条含独一无二的踩坑真因
 * （0.63.0 白屏边界 / 0.64.0 压缩空转 / 0.65.1 负缓存 / 0.67.0 摘要回考），
 * 自己提炼会有偏差 —— 原文照抄最安全。其余只是"某版本加了某功能"，流水而已。
 *
 * 默认 dry-run，--apply 才真写。每一项先检查库里在不在、状态对不对。
 */
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { MemoryStore } from '../lib/store.js';

/** ① 原文照抄的 4 条真因（fact, subject=dsh-memory-loom, supersedes=旧 world id） */
const PROMOTE = [
  {
    id: 'fc935dff-dc7b-45a3-8650-9f6cad77fc55',
    text: '0.63.0（64df48c + 5f4e68b）已 push：两页各包一层 PaneBoundary 错误边界（渲染异常不再白屏，就地显示原因，并把 message/stack/componentStack 写进 /api/diag → client-diag.log）；Detail 与两页本体进了 __internals，加了一条离线重放测试。270 测试 / verify 52 全绿。',
  },
  {
    id: '8e430cf3-db1e-43f1-a834-6813e721a9cf',
    text: '0.64.0（0e33c87）已 push：压缩空转修好。真因是离群闸两层错：拿 plan.text（关键词拼接）当基准（字面重合天然低），且用绝对地板 0.18（真库同簇两两只有 0.08–0.26）。改成 medoid 基准 + 相对中位数判据。真库副本实测压出 3 组/归档 28 条，之前是 0。271 测试 / verify 53。',
  },
  {
    id: 'a8d4fe23-d54d-4040-93a7-3aadc081f2f7',
    text: '0.65.1（1976dda）已 push：模型路由被负缓存永久毒死。诊断口看到 hasService=true、provider/model 全在，但 route=null、describe 说不可用。根因：ctx.inject([\'llm\']) 异步，启动早期一次 route() 就把“服务还没注入”写成 cachedRoute=null，而 null 永不重试。改法：暂时问不到不缓存；真的没路由才记 null 并 60 秒过期；invalidate 清时间戳。274 测试 / verify 54。',
  },
  {
    id: 'a887f1cb-f4e1-4ae6-9c09-80e6f4bff8bf',
    text: '0.67.0（32b7037）已 push：摘要回考。模型写完摘要后拿它回头考成员——只共享高频词（全库 df > √N）的成员踢回活跃，抹归档痕迹，上 7 天 cooling（compactBlocked）防重吸。只考 generator=llm 的摘要。每次记 summary.recheck {topic, kept, evicted, rareMaxDf}，M/N 就是这层过滤的读数。278 测试 / verify 57。',
  },
];

/** ② 9 条纯流水发布记录 → 归档（bulk-log） */
const ARCHIVE_RELEASE = [
  'e783ea53-8c4d-4180-b111-16029b8a2f1d', // 0.48.0
  '22653c3d-db10-4a15-8c3b-d5f4fbdaa329', // 0.49.0
  '1823264d-9867-4258-b604-57ff60cb3eae', // 0.57.0（同族里较旧那条）
  '3af1f8bd-2ee5-449a-9e06-8b009316eef8', // 0.65.0
  '7ea1ee55-ff0f-402f-b2a0-a5f7b461f31b', // 0.65.2
  '9740f72a-9d81-43bd-bc0f-84769f683125', // 0.66.0
  '6c05f905-a86b-4a71-9d41-82dfaa50ab44', // 0.69.0
  'b393d1b2-3a6a-4fcf-834c-e3e87a2b13df', // 0.70.0
  '4234e8a7-fae0-4096-8f89-f74f8fc735a6', // 0.71.0
];

/** ③ 3 对同族第二版：旧 id 归档（superseded），新 id 留着 */
const ARCHIVE_OLD_TWIN = [
  ['1823264d-9867-4258-b604-57ff60cb3eae', 'f5bc4f90-0a6a-43fe-ba0b-b797cb573a29'], // 已在 ② 里，去重靠脚本
  ['97c5a009-0b56-42aa-9235-315455a6dc65', '898df30d-e471-47ca-a614-88daa10ef391'],
  ['febafaef-452a-4875-b028-57a0688cbf4a', '233e631d-ad83-4cbd-8eb9-bd5abd16f65c'],
];

const apply = process.argv.includes('--apply');
const storePath = join(homedir(), '.dsh', 'memory-loom', 'store.json');
const store = new MemoryStore({ file: storePath });
await store.open();
if (store.loadError !== null) {
  console.error(`库读不出来：${store.loadError}`);
  process.exit(1);
}

/** 预检：所有 id 都得在库里且是活跃 world */
const involved = new Set([
  ...PROMOTE.map((item) => item.id),
  ...ARCHIVE_RELEASE,
  ...ARCHIVE_OLD_TWIN.flat(),
]);
const problems = [];
for (const id of involved) {
  const row = store.byId(id);
  if (row === undefined) problems.push(`${id}：库里没有`);
  else if (row.status !== 'active' || row.kind !== 'world') problems.push(`${id}：不是活跃 world（${row.status}/${row.kind}）`);
}
// 原文照抄的 4 条：库里的文本必须和清单里的一字不差，差一个字就停
for (const item of PROMOTE) {
  const row = store.byId(item.id);
  if (row !== undefined && String(row.text) !== item.text) problems.push(`${item.id}：原文和清单不一致，拒绝照抄`);
}
if (problems.length > 0) {
  console.error('预检失败，一条都不动：');
  for (const problem of problems) console.error('  ' + problem);
  process.exit(2);
}
console.log(`预检通过：${involved.size} 个 id 全是活跃 world，4 条原文逐字一致。`);

const seen = new Set();
let promoted = 0;
let archived = 0;

for (const item of PROMOTE) {
  const preview = String(store.byId(item.id).text).slice(0, 42);
  console.log(`${apply ? '迁' : '将迁'} fact  ${item.id}  supersedes 旧 world  ${preview}`);
  if (!apply) continue;
  const result = await store.write({ kind: 'fact', text: item.text, subject: 'dsh-memory-loom', supersedes: [item.id] });
  if (result.status === 'created') promoted += 1;
  else console.log(`  没迁成：${result.status} ${result.notes?.join(' / ') ?? ''}`);
  seen.add(item.id);
}

for (const id of [...ARCHIVE_RELEASE, ...ARCHIVE_OLD_TWIN.map((pair) => pair[0])]) {
  if (seen.has(id)) continue;
  seen.add(id);
  const row = store.byId(id);
  const preview = String(row?.text ?? '').slice(0, 42);
  console.log(`${apply ? '归档' : '将归档'} ${id}  ${preview}`);
  if (!apply) continue;
  const result = await store.forget(id, { reason: 'bulk-log' });
  if (result.found) archived += 1;
}

console.log('');
console.log(apply
  ? `完成：迁 fact ${promoted} 条，归档 ${archived} 条。`
  : `预览：${PROMOTE.length} 条迁 fact，${[...ARCHIVE_RELEASE, ...ARCHIVE_OLD_TWIN.map((pair) => pair[0])].filter((id) => !PROMOTE.some((item) => item.id === id)).length} 条归档。加 --apply 才真写。`);
