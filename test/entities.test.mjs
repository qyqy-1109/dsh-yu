/**
 * 实体解析 v0：主体从哪来、冲突怎么不变成噪声。
 *
 * 背景（都是量出来的）：
 * - "版本号不一样就算过期"这条判据，13 条命中 13 条噪声 —— 那些"别的版本号"是
 *   `10.0.19045`（系统 build）、`127.0.0.1`（IP）。根因不是判据，是**没有主体**。
 * - 事后从自由文本推主体也走不通：325 条活跃记忆里只有 20% 在开头点了项目名，
 *   9 条版本型 claim 里只有 1 条能在值前 60 字内找到项目。
 *
 * 所以主体放在**写入侧**（`memory_write` 的 `subject`），这里做两件事：
 * ① 行上有主体就用它；没有才退回文本推测（且明说这只是兜底）；
 * ② 没有主体的一律不比较 —— 宁可不判，也不凑一个假冲突出来。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { extractClaims, findConflicts, subjectVocabulary } from '../lib/entities.js';
import { MemoryStore } from '../lib/store.js';

const A_OLD = Date.parse('2026-12-01T10:00:00+08:00');
const A_NEW = Date.parse('2026-12-01T12:00:00+08:00');

async function makeStore() {
  const dir = await mkdtemp(join(tmpdir(), 'loom-entity-'));
  const store = new MemoryStore({ file: join(dir, 'store.json') });
  await store.open();
  return { store, dir, cleanup: () => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 60 }) };
}

test('抽 claim：版本号要带提示词，计数要带单位，单位进字段', () => {
  const subjects = ['dsh-memory-loom'];
  const claims = extractClaims('dsh-memory-loom 0.73.1 已 push；测试 388 条全绿；记忆 561 条', { subjects });
  const fields = claims.map((claim) => claim.field).sort();
  assert.deepEqual(fields, ['count:测试', 'count:记忆', 'version']);
  const version = claims.find((claim) => claim.field === 'version');
  assert.equal(version.value, '0.73.1');
  assert.equal(version.subject, 'dsh-memory-loom');

  // 没有"版本/已 push"这类提示的裸数字不算版本
  const bare = extractClaims('C:\\Users\\Windows 这台机器 19045 次后面还有 3 个数');
  assert.equal(bare.some((claim) => claim.field === 'version'), false);
});

test('没有主体就不比较：两个不同项目的同号版本不算冲突', () => {
  const conflicts = findConflicts([
    { id: 'a', text: '0.73.1 已 push', createdAt: A_OLD, subject: 'dsh-memory-loom' },
    { id: 'b', text: '0.73.1 已 push', createdAt: A_NEW, subject: 'qoder-memory' },
  ]);
  assert.equal(conflicts.length, 0, '主体不同，值一样更不该报');

  const byValue = findConflicts([
    { id: 'a', text: '0.73.1 已 push', createdAt: A_OLD, subject: 'qoder-memory' },
    { id: 'b', text: '0.5.21 已 push', createdAt: A_NEW, subject: 'dsh-memory-loom' },
  ]);
  assert.equal(byValue.length, 0, '主体不同，值不同也不许凑成冲突');
});

test('同一主体同一字段、值不同：更晚的那条算新说法，更早的标为可能过期', () => {
  const conflicts = findConflicts([
    { id: 'old', text: '0.70.1 已 push', createdAt: A_OLD, subject: 'dsh-memory-loom', kind: 'world' },
    { id: 'new', text: '0.74.0 已 push', createdAt: A_NEW, subject: 'dsh-memory-loom', kind: 'world' },
  ]);
  assert.equal(conflicts.length, 1);
  assert.equal(conflicts[0].subject, 'dsh-memory-loom');
  assert.equal(conflicts[0].field, 'version');
  assert.equal(conflicts[0].older.memoryId, 'old');
  assert.equal(conflicts[0].older.value, '0.70.1');
  assert.equal(conflicts[0].newer.memoryId, 'new');
});

test('同一时刻的两条并列：不判先后（同一个批量写入不是"更新"）', () => {
  const conflicts = findConflicts([
    { id: 'a', text: '381 条测试通过', createdAt: A_OLD, subject: 'dsh-memory-loom' },
    { id: 'b', text: '388 条测试通过', createdAt: A_OLD, subject: 'dsh-memory-loom' },
  ]);
  assert.equal(conflicts.length, 0);
});

test('没有主体的一律不参与，哪怕值真的不同', () => {
  const conflicts = findConflicts([
    { id: 'a', text: '0.70.1 已 push', createdAt: A_OLD },
    { id: 'b', text: '0.74.0 已 push', createdAt: A_NEW },
  ]);
  assert.equal(conflicts.length, 0, '不知道在说谁，就只能不判');
});

test('主体词表只收够稳的名字：路径尾、槽位 entity、明确点名的项目，且去子串', () => {
  const subjects = subjectVocabulary({
    slots: [{ entity: 'shuttle' }, { entity: 'shuttle' }],
    memories: [
      { text: 'dsh-memory-loom 的版本 0.73.1 已 push' },
      // 路径取「最后一段」当名字，所以这里路径本身就停在仓库名上
      { text: '路径 C:\\Users\\Administrator\\Desktop\\dsh-memory-loom' },
      { text: '一次性出现的词语 foo-bar-baz' },
      // 开关 / CSS 属性不许进表：假主体会凭空造出冲突
      { text: 'z-index 0.5 已 push' },
    ],
  });
  assert.ok(subjects.includes('shuttle'));
  assert.ok(subjects.includes('dsh-memory-loom'));
  assert.equal(subjects.includes('foo-bar-baz'), false, '只出现一次的不进词表');
  assert.equal(subjects.includes('z-index'), false, '开关名不是主体');
  assert.equal(subjects.includes('loom'), false, '子串不许抢');
});

test('写入侧：subject 落库、上限 40 字、不写就是 null', async () => {
  const { store, cleanup } = await makeStore();
  try {
    const withSubject = await store.write({ kind: 'world', text: '0.74.0 已 push', subject: 'dsh-memory-loom' });
    assert.equal(store.byId(withSubject.id).subject, 'dsh-memory-loom');

    const long = await store.write({ kind: 'world', text: '一句话', subject: 'x'.repeat(60) });
    assert.equal([...store.byId(long.id).subject].length, 40, '超长截到 40，不报错也不放任');

    const none = await store.write({ kind: 'world', text: '没有主体的世界条目' });
    assert.equal(store.byId(none.id).subject, null);
    assert.equal(store.counts().subjected, 2);
  } finally {
    await cleanup();
  }
});

test('补主体（annotate）：只改一个字段，不动 updatedAt，留一条事件', async () => {
  const { store, cleanup } = await makeStore();
  try {
    const written = await store.write({ kind: 'world', text: '0.67.0（32b7037）已 push' });
    const before = store.byId(written.id);
    const updatedAt = before.updatedAt;
    const revised = before.revisedCount;

    const result = await store.annotate(written.id, { subject: 'dsh-memory-loom' });
    assert.equal(result.ok, true);
    assert.equal(result.before, null);
    assert.equal(result.after, 'dsh-memory-loom');
    assert.equal(store.byId(written.id).subject, 'dsh-memory-loom');
    assert.equal(store.byId(written.id).updatedAt, updatedAt, '补注解不算"被改写过"');
    assert.equal(store.byId(written.id).revisedCount, revised);

    const event = store.state.events.filter((item) => item.kind === 'memory.annotate').at(-1);
    assert.equal(event.payload.after, 'dsh-memory-loom');

    // 幂等与边界
    assert.equal((await store.annotate(written.id, { subject: 'dsh-memory-loom' })).reason, 'unchanged');
    assert.equal((await store.annotate('nope', { subject: 'x' })).reason, 'not-found');
    assert.equal((await store.annotate(written.id, { subject: null })).after, null, '要能清掉');
  } finally {
    await cleanup();
  }
});
