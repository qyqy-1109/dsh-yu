/**
 * `archivedReason` 是统计口径，不是备注栏。
 *
 * 2026-11-07 有一次手工归档把整段说明写进了这个字段，于是按原因分组时它自成一类，
 * 真正的原因（过期）反而看不出来。这一组测试钉三件事：
 * ① 合法原因原样保留；
 * ② 不认识的原因归到 `other`，原文进事件 `detail` —— 分组能算，当时的理由也不丢；
 * ③ 老库里的脏值在 open() 时被收敛（幂等），不追着每次写都改一遍。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { ARCHIVE_REASONS, MemoryStore, normalizeArchiveReason } from '../lib/store.js';

async function makeStore(overrides = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'loom-reason-'));
  const store = new MemoryStore({ file: join(dir, 'store.json'), ...overrides });
  await store.open();
  return { store, dir, cleanup: () => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 60 }) };
}

test('合法原因原样保留，不认识的不冒充', () => {
  assert.deepEqual(normalizeArchiveReason('unused'), { reason: 'unused', detail: null });
  assert.deepEqual(normalizeArchiveReason(''), { reason: 'explicit', detail: null });
  const odd = normalizeArchiveReason('四项待优化已全部实现（restore、摘要可检索…），这条结论已过期');
  assert.equal(odd.reason, 'other');
  assert.match(odd.detail, /四项待优化/);
  for (const code of ['superseded', 'capacity', 'world-capacity', 'summarized', 'bulk-log', 'unused', 'explicit', 'panel', 'other']) {
    assert.equal(ARCHIVE_REASONS.has(code), true, `${code} 应当在枚举里`);
  }
});

test('forget 传进整段话：原因归到 other，原文留在事件里', async () => {
  const { store, cleanup } = await makeStore();
  try {
    const written = await store.write({ kind: 'fact', text: '用户住在杭州' });
    await store.forget(written.id, { reason: '这条说过时了，因为用户十一月搬去上海了' });
    const row = store.byId(written.id);
    assert.equal(row.archivedReason, 'other');
    const event = store.state.events.filter((item) => item.kind === 'memory.archive').at(-1);
    assert.equal(event.payload.reason, 'other');
    assert.match(event.payload.detail, /搬去上海/, '原文要能查到，否则等于把"为什么"扔了');
  } finally {
    await cleanup();
  }
});

test('forget 传合法原因：原样落库，事件里不带 detail', async () => {
  const { store, cleanup } = await makeStore();
  try {
    const written = await store.write({ kind: 'fact', text: '用户养了一只猫' });
    await store.forget(written.id, { reason: 'panel' });
    assert.equal(store.byId(written.id).archivedReason, 'panel');
    const event = store.state.events.filter((item) => item.kind === 'memory.archive').at(-1);
    assert.equal(event.payload.detail, undefined);
  } finally {
    await cleanup();
  }
});

test('老库里的脏原因：open() 时收敛成 other，并留痕', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'loom-reason-legacy-'));
  const file = join(dir, 'store.json');
  try {
    const now = Date.now();
    await writeFile(
      file,
      JSON.stringify({
        version: 1,
        createdAt: now,
        updatedAt: now,
        memories: [
          {
            id: 'legacy-1',
            kind: 'fact',
            text: '用户的旧结论',
            actor: 'user',
            status: 'archived',
            archivedAt: now,
            archivedReason: '四项待优化已全部实现（restore、摘要可检索），这条结论已过期',
            createdAt: now - 1000,
            updatedAt: now - 1000,
            hits: 0,
            supersedes: [],
            sources: [],
            contexts: [],
          },
        ],
        slots: [],
        summaries: [],
        events: [],
        meta: {},
      }),
      'utf8',
    );
    const store = new MemoryStore({ file });
    await store.open();
    assert.equal(store.byId('legacy-1').archivedReason, 'other');
    const normalized = store.state.events.filter((item) => item.kind === 'archive.reason-normalized');
    assert.equal(normalized.length, 1);
    assert.match(normalized[0].payload.before, /四项待优化/);

    // 幂等：再开一次不该再改一次（事件是持久化在库里的，所以还是 1 条，不是 2 条）
    const again = new MemoryStore({ file });
    await again.open();
    assert.equal(again.state.events.filter((item) => item.kind === 'archive.reason-normalized').length, 1);

    const onDisk = JSON.parse(await readFile(file, 'utf8'));
    assert.equal(onDisk.memories[0].archivedReason, 'other');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
