/**
 * 归档上限只管「能删的那一半」。
 *
 * 起因：面板上只有"归档 319 / 500"一个数，于是它看起来像马上就要物理删除；
 * 实际 319 里有 217 条是**摘要的原文**（`summarizedBy != null`），永远不删 ——
 * 真到线的是 `maxArchive` 数的那 102 条。一个数说不清的事，拆成两个数就说清了。
 *
 * 另一件事：物理删除是这套系统里唯一不可回退的动作（备份不算回退，得人工翻），
 * 所以它必须点名 —— 只留一个 count 的话，事后没人说得清"到底少了什么"。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { MemoryStore } from '../lib/store.js';

async function makeStore(overrides = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'loom-trim-'));
  const store = new MemoryStore({ file: join(dir, 'store.json'), ...overrides });
  await store.open();
  return { store, dir, cleanup: () => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 60 }) };
}

/** 造一条已归档的条目；`protectedBy` 有值就是摘要成员（永不删）。 */
async function archiveOne(store, text, protectedBy = null) {
  const result = await store.write({ kind: 'fact', text });
  const row = store.byId(result.id);
  row.status = 'archived';
  row.archivedAt = Date.now() + (row.createdAt % 1000);
  row.archivedReason = 'unused';
  if (protectedBy !== null) row.summarizedBy = protectedBy;
  return row;
}

test('counts 把归档拆成"可删 / 摘要原文"，并给出线在哪', async () => {
  const { store, cleanup } = await makeStore({ maxArchive: 500 });
  try {
    await archiveOne(store, '用户养了一只叫团子的猫');
    await archiveOne(store, '用户在做记忆插件', 'summary-1');
    await archiveOne(store, '用户喜欢短句', 'summary-1');
    const counts = store.counts();
    assert.equal(counts.archived, 3);
    assert.equal(counts.archivedProtected, 2);
    assert.equal(counts.archivedTrimmable, 1);
    assert.equal(counts.archiveCap, 500);
  } finally {
    await cleanup();
  }
});

test('归档里全是被摘要盖住的：删不动，而且要说"跳过"而不是装作删了', async () => {
  const { store, cleanup } = await makeStore({ maxArchive: 100 });
  try {
    for (let i = 0; i < 4; i += 1) await archiveOne(store, `用户的第 ${i} 个旧偏好：喜欢${'甲乙丙丁'[i]}`, 'summary-x');
    store.cfg.maxArchive = 1;
    const result = await store.write({ kind: 'fact', text: '用户今天换了新键盘' });

    assert.equal(result.notes.some((note) => note.includes('物理删除')), false, '不可删的一条都不能动');
    assert.equal(store.counts().archived, 4, '被摘要盖住的不许减员');
    const skipped = store.state.events.filter((item) => item.kind === 'archive.trim-skipped').at(-1);
    assert.ok(skipped !== undefined, '跳过也要留痕，否则"为什么没删"又只能靠猜');
  } finally {
    await cleanup();
  }
});

test('可删的那部分超线：真删 + 点名（note 与事件都带 id）', async () => {
  const { store, cleanup } = await makeStore({ maxArchive: 100 });
  try {
    const rows = [];
    for (let i = 0; i < 6; i += 1) rows.push(await archiveOne(store, `用户很久以前提过的事第 ${i} 条：子丑寅卯${i}`));
    store.cfg.maxArchive = 2;

    const result = await store.write({ kind: 'fact', text: '用户今天在整理归档' });
    const note = result.notes.find((text) => text.includes('物理删除'));
    assert.ok(note !== undefined, '删了就要在 notes 里说');
    assert.match(note, /已先备份/, '物理删除前必须备份，这句话要留在 note 里');

    const trimmed = store.state.events.filter((item) => item.kind === 'archive.trim').at(-1);
    assert.equal(trimmed.payload.count, 4, '6 条可删、线 2 → 删 4 条');
    assert.equal(trimmed.payload.ids.length, 4, '事件要带 id，不能只有个数');
    for (const id of trimmed.payload.ids) {
      assert.equal(store.byId(id), undefined, '点名的必须是真删掉的那几条');
    }
    assert.equal(store.counts().archivedTrimmable, 2);
  } finally {
    await cleanup();
  }
});
