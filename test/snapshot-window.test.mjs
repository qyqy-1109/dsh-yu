/**
 * 面板窗口与 world 满仓的两条"静默"。
 *
 * 起因（2026-12-01）：用户看到"只有 400 条、一大半已归档、而且不长了"，问是满了还是 bug。
 * 实测：全库 653 行，写入正常（24h 79 条），但 ——
 * ① `snapshot()` 写死 400 行，面板只拿到最新 400，列表底下那句「共 400」被人当成库的大小；
 * ② world 240/240 满，写一条挤一条，notes 只说"归档 1 条最久没用的"，不说挤掉了谁。
 *
 * 这一组测试盯的就是"不再静默"：窗口截断要能自查，换人要能点名，同族重复要能提示。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { DEFAULTS, MemoryStore, looksLikeReleaseNote } from '../lib/store.js';
import { similarity } from '../lib/text.js';

async function makeStore(overrides = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'loom-window-'));
  const store = new MemoryStore({ file: join(dir, 'store.json'), ...overrides });
  await store.open();
  return { store, dir, cleanup: () => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 60 }) };
}

const OLD = '回放扫描 0.2.0 基线（引擎 2e25821 / 代码 b6fa7e9d236a）：231 会话覆盖 0.47';
const NEWER = '回放扫描 0.2.1 基线（引擎 efd6eaa / 代码 21e736338244 / 规则 b7bffff5ac8b）：修正了分母口径';
const UNRELATED = '用户住在杭州，周末常去西湖边跑步。';

test('快照窗口默认装得下全库，且三个数分开给', async () => {
  const { store, cleanup } = await makeStore();
  try {
    await store.write({ kind: 'fact', text: '用户养了一只叫团子的猫' });
    await store.write({ kind: 'fact', text: '用户在做记忆插件' });
    await store.write({ kind: 'slot', entity: 'a', attr: 'x', text: '在写测试' });
    const shot = store.snapshot();
    assert.equal(shot.totals.memories, 2);
    assert.equal(shot.totals.slots, 1);
    assert.equal(shot.totals.all, 3);
    assert.equal(shot.totals.shown, 3);
    assert.equal(shot.totals.truncated, false);
    assert.ok(shot.totals.limit >= 1000, '窗口默认要装得下全库，不能还是 400');
  } finally {
    await cleanup();
  }
});

test('真截断时必须自己说出来（truncated + 差多少条）', async () => {
  const { store, cleanup } = await makeStore();
  try {
    for (const text of ['用户住在杭州', '用户养了一只猫', '用户在做记忆插件', '用户喜欢短句']) {
      await store.write({ kind: 'fact', text });
    }
    const shot = store.snapshot({ memoryLimit: 2 });
    assert.equal(shot.memories.length, 2);
    assert.equal(shot.totals.shown, 2);
    assert.equal(shot.totals.all, 4);
    assert.equal(shot.totals.truncated, true, '截断了不说是最坏的一种沉默');
  } finally {
    await cleanup();
  }
});

test('world 满了：换掉谁必须点名（note + 事件都带 id）', async () => {
  const { store, cleanup } = await makeStore({ maxWorld: 2 });
  try {
    const first = await store.write({ kind: 'world', text: '项目甲：文件总线已经收口，剩仲裁顺序没验' });
    assert.equal(first.status, 'created');
    await store.write({ kind: 'world', text: '项目乙：console 的只读守卫已按四个写入口堵上' });
    const third = await store.write({ kind: 'world', text: '项目丙：adapter 一致性表 32 PASS / 0 FAIL' });
    assert.equal(third.status, 'created');

    const note = third.notes.find((text) => text.includes('挤掉'));
    assert.ok(note !== undefined, '挤掉了别人却不说是这次要修的事');
    assert.match(note, /归档/, '要说清被挤掉的那条去哪了（归档 ≠ 丢失）');

    const evicted = store.state.memories.filter((row) => row.archivedReason === 'world-capacity');
    assert.equal(evicted.length, 1);
    assert.ok(note.includes(evicted[0].text.slice(0, 8)), 'note 里要能认出是哪一条');

    const event = store.state.events.filter((item) => item.kind === 'world.evict').at(-1);
    assert.deepEqual(event.payload.ids, [evicted[0].id], '事件里也要点名，事后才能对账');
  } finally {
    await cleanup();
  }
});

test('world 默认上限 600：不再写一条挤一条', async () => {
  assert.equal(DEFAULTS.maxWorld, 600, '240 是按"常驻池"拍的，world 实际只按相关度注入 topK');
});

test('发布记录提示：版本号 + 已 push 会提醒，普通方法结论不提醒', async () => {
  assert.equal(looksLikeReleaseNote('0.76.0（abc1234）已 push：world 上限提到 600'), true);
  assert.equal(looksLikeReleaseNote('world 里的版本记录应该分流到 fact，别占知识池名额'), false);
  assert.equal(looksLikeReleaseNote('0.72.0 落地，超限拒写'), true);
  const { store, cleanup } = await makeStore();
  try {
    const release = await store.write({ kind: 'world', text: '0.76.0（abc1234）已 push：world 上限提到 600' });
    assert.ok(release.notes.some((note) => note.includes('发布记录')), '这类只活一次的发布记录要被点出来');
    const event = store.state.events.filter((item) => item.kind === 'world.release-note').at(-1);
    assert.equal(event?.payload.id, release.id);

    const method = await store.write({ kind: 'world', text: 'world 里的版本记录应该分流到 fact，别占知识池名额' });
    assert.equal(method.notes.some((note) => note.includes('发布记录')), false, '提到"版本"但没说已 push，不是发布记录');
  } finally {
    await cleanup();
  }
});

test('world 同族体检：同一件事的另一版会提示 supersedes，不相干的不提', async () => {
  const { store, cleanup } = await makeStore();
  try {
    // 阈值自检：夹具的相似度必须真的落在 [下界, 查重线) 这段里，
    // 否则分词一改，这条测试就变成"永远不触发"的绿灯。
    const score = similarity(OLD, NEWER);
    assert.ok(score >= DEFAULTS.worldSiblingThreshold && score < DEFAULTS.dedupeThreshold, `夹具相似度 ${score} 不在带内`);

    const first = await store.write({ kind: 'world', text: OLD });
    assert.equal(first.notes.some((text) => text.includes('同一件事的另一版')), false, '库里没有同族时不该报警');

    const second = await store.write({ kind: 'world', text: NEWER });
    assert.equal(second.status, 'created');
    const hint = second.notes.find((text) => text.includes('同一件事的另一版'));
    assert.ok(hint !== undefined, '同一件事的第二个版本必须提示，否则 world 只会越写越挤');
    assert.match(hint, /supersedes/);

    const third = await store.write({ kind: 'world', text: UNRELATED });
    assert.equal(third.notes.some((text) => text.includes('同一件事的另一版')), false, '不相干的别狼来了');
  } finally {
    await cleanup();
  }
});
