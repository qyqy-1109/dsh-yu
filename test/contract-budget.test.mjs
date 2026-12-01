/**
 * 契约块闸门（约束 / 槽位）的尺寸判据。
 *
 * 这一层的意义不是"省字"，是**每轮固定付出的钱必须封顶**：
 * 注入是常量开销，约束和槽位加起来 2178 字/轮（2026-12-01 实测），
 * 而写进去的东西里有相当一部分是"写完就过期"的状态报告。
 *
 * 三条要求都在这组测试里：
 * ① 超限拒写，且**不截断**（截断是静默丢，比拒写坏得多）；
 * ② 拒写不改库（不能半条进库）；
 * ③ `previewWrite` 与 `write` 同一个答案（评估线量的不能是另一个系统）。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { MemoryStore, DEFAULTS } from '../lib/store.js';

async function makeStore(overrides = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'loom-gate-'));
  const store = new MemoryStore({ file: join(dir, 'store.json'), ...overrides });
  await store.open();
  return { store, dir, cleanup: () => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 60 }) };
}

/** 每条字都不一样、又互不相似，避免走进查重。 */
function textOf(length, tag) {
  const pool = `${tag}甲乙丙丁戊己庚辛壬癸子丑寅卯辰巳午未申酉戌亥`;
  let out = '';
  for (let i = 0; out.length < length; i += 1) out += pool[i % pool.length];
  return [...out].slice(0, length).join('');
}

test('槽位值超上限：拒写、不截断、库不变', async () => {
  const { store, cleanup } = await makeStore();
  try {
    assert.equal(DEFAULTS.maxSlotValueLength, 60);
    const result = await store.write({ kind: 'slot', entity: 'shuttle', attr: '状态', text: textOf(61, '一') });
    assert.equal(result.status, 'rejected');
    assert.equal(result.id, null);
    assert.equal(store.slots().length, 0, '拒写不该留下半条');
    assert.match(result.notes.join('\n'), /60/, '提示里要给出上限数字');
    assert.match(result.notes.join('\n'), /fact|world/, '提示里要给出替代写哪里');
  } finally {
    await cleanup();
  }
});

test('槽位边界：正好 60 字进得去，再写同键是覆盖不是新增', async () => {
  const { store, cleanup } = await makeStore();
  try {
    const first = await store.write({ kind: 'slot', entity: 'shuttle', attr: '状态', text: textOf(60, '一') });
    assert.equal(first.status, 'created');
    assert.equal(store.slots().length, 1);
    const second = await store.write({ kind: 'slot', entity: 'shuttle', attr: '状态', text: '换一句现况' });
    assert.equal(second.status, 'created');
    assert.equal(store.slots().length, 1);
    assert.equal(store.slots()[0].value, '换一句现况');
  } finally {
    await cleanup();
  }
});

test('槽位整块预算：合计推高就拒，缩小时放行（棘轮）', async () => {
  const { store, cleanup } = await makeStore({ slotBlockBudget: 100 });
  try {
    await store.write({ kind: 'slot', entity: 'a', attr: 'x', text: textOf(60, '一') });
    await store.write({ kind: 'slot', entity: 'b', attr: 'y', text: textOf(30, '二') });
    const before = store.slots().reduce((sum, row) => sum + [...row.value].length, 0);
    assert.equal(before, 90);

    // 90 + 20 = 110 > 100，且比现在更大 → 拒
    const push = await store.write({ kind: 'slot', entity: 'c', attr: 'z', text: textOf(20, '三') });
    assert.equal(push.status, 'rejected');
    assert.match(push.notes.join('\n'), /100/);
    assert.equal(store.slots().length, 2);

    // 覆盖已有那条（60 → 50）：合计变成 80，比现在小 → 放行
    const shrink = await store.write({ kind: 'slot', entity: 'a', attr: 'x', text: textOf(50, '四') });
    assert.equal(shrink.status, 'created');
  } finally {
    await cleanup();
  }
});

test('约束超单条上限：拒写，并指出该拆成约束 + fact', async () => {
  const { store, cleanup } = await makeStore();
  try {
    assert.equal(DEFAULTS.maxConstraintLength, 120);
    const result = await store.write({ kind: 'constraint', text: textOf(121, '一') });
    assert.equal(result.status, 'rejected');
    assert.equal(store.constraints().length, 0);
    assert.match(result.notes.join('\n'), /120/);
    assert.match(result.notes.join('\n'), /fact/);
  } finally {
    await cleanup();
  }
});

test('约束整块预算：超了拒，用 supersedes 换掉旧的（不含新条）才放行', async () => {
  const { store, cleanup } = await makeStore();
  try {
    const ids = [];
    for (let i = 0; i < 5; i += 1) {
      const result = await store.write({ kind: 'constraint', text: textOf(110, `约${i}`) });
      assert.equal(result.status, 'created', `第 ${i} 条应写进去：${result.notes.join('/')}`);
      ids.push(result.id);
    }
    const total = store.constraints().reduce((sum, row) => sum + [...row.text].length, 0);
    assert.equal(total, 550);

    // 550 + 110 = 660 > 600 且比现在大 → 拒
    const push = await store.write({ kind: 'constraint', text: textOf(110, '新一条') });
    assert.equal(push.status, 'rejected');
    assert.match(push.notes.join('\n'), /600/);

    // 换掉一条 110 字的旧约束，写一条 100 字的：合计 540 → 放行
    const swap = await store.write({ kind: 'constraint', text: textOf(100, '替换'), supersedes: [ids[0]] });
    assert.equal(swap.status, 'created');
    const relaxed = store.constraints().filter((row) => row.relaxedAt != null);
    assert.equal(relaxed.length, 1, '被 supersedes 的约束是解除留档，不是删除');
  } finally {
    await cleanup();
  }
});

test('previewWrite 与 write 同一个答案：尺寸闸两边都算', async () => {
  const { store, cleanup } = await makeStore();
  try {
    const tooLong = { kind: 'slot', entity: 'a', attr: 'x', text: textOf(61, '一') };
    assert.equal(store.previewWrite(tooLong).action, 'reject');
    assert.equal((await store.write(tooLong)).status, 'rejected');

    const fine = { kind: 'slot', entity: 'a', attr: 'x', text: textOf(60, '二') };
    assert.equal(store.previewWrite(fine).action, 'slot');
    assert.equal((await store.write(fine)).status, 'created');
  } finally {
    await cleanup();
  }
});

test('批量写入里一条被拒，不影响同一批其它条', async () => {
  const { store, cleanup } = await makeStore();
  try {
    const results = await store.writeMany([
      { kind: 'fact', text: '用户住在杭州' },
      { kind: 'slot', entity: 'a', attr: 'x', text: textOf(80, '一') },
      { kind: 'fact', text: '用户养了一只猫' },
    ]);
    assert.deepEqual(
      results.map((row) => row.status),
      ['created', 'rejected', 'created'],
    );
    assert.equal(store.slots().length, 0);
  } finally {
    await cleanup();
  }
});

test('非契约块的 kind 不受尺寸闸影响', async () => {
  const { store, cleanup } = await makeStore();
  try {
    const result = await store.write({ kind: 'fact', text: textOf(200, '一') });
    assert.equal(result.status, 'created');
  } finally {
    await cleanup();
  }
});
