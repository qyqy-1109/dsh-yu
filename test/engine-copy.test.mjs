import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Qoder 移植版（`qoder-plugin/yu/engine/`）是 `lib/` 的**拷贝**，不是拆分。
 *
 * 为什么要有这条测试：拷贝的代价是"改一处要记得改两处"，而"记得"不是机制。
 * 2026-11-30 修跨 kind 近重复时就已经踩过一次——`lib/store.js` 改完，
 * engine 那份还是旧的，两边算法不同而测试都绿（因为 engine 那侧没有测试）。
 *
 * 所以这里把"必须一致"写死成断言：
 * - 纯逻辑文件逐字相同，差一个字节就红；
 * - 两个允许不同的文件（宿主编排层）必须显式列出来，**新增文件不列就红**——
 *   逼下一次加文件的人做一次选择，而不是默默让两侧分叉。
 */

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const LIB = join(ROOT, 'lib');

/**
 * 拷贝可能在哪：先看仓库内（移植版曾经放在 `qoder-plugin/yu/engine/`），
 * 再看本机的兄弟目录（2026-11-30 18:13 起，Qoder 把移植版搬到 `Desktop/qoder-memory/`）。
 * 环境变量 `YU_ENGINE_COPY_DIR` 可以显式指定，换机器/换布局时不改代码。
 * 一个都找不到就 **skip**，不是红：那是"本机没有这份拷贝"，不是"漂了"。
 */
function engineDirs() {
  const explicit = process.env.YU_ENGINE_COPY_DIR?.trim();
  if (explicit !== undefined && explicit.length > 0) return [explicit];
  return [join(ROOT, 'qoder-plugin', 'yu', 'engine'), join(ROOT, '..', 'qoder-memory', 'engine')];
}

/** 找到第一个存在的拷贝目录；都没有就 null。 */
function findEngine() {
  for (const dir of engineDirs()) {
    if (existsSync(dir)) return dir;
  }
  return null;
}

const ENGINE = findEngine();

/** 纯逻辑：两份必须逐字相同。 */
const MUST_MATCH = [
  'ablate.js',
  'aliases.js',
  'entities.js',
  'graph.js',
  'growth.js',
  'health.js',
  'llm-summary.js',
  'rank.js',
  'store.js',
  'summary.js',
  'text.js',
  'usage.js',
];

/**
 * 允许不同，且理由必须写在这里（不是"暂时"）：
 * - `index.js`：DSH 的 host 半边（工具、路由、pre-step），Qoder 侧有它自己的入口；
 * - `private.js`：私人记录目录按宿主解析（Qoder 用 `~/.qoder-cn/...`）。
 */
const ALLOWED_TO_DIFFER = ['index.js', 'private.js'];

/**
 * 只属于主仓、刻意不拷进 Qoder `engine/` 的文件（且理由必须写清）：
 * - `client.js`：DSH 桌面端专属面板 bundle（走 `window.__ModuleLoader__` 契约）；
 * - `replay*.js`：离线历史会话抽取与校准评估线，运行时完全不用；
 * - `verify.js`：DSH 会话日志落库取证比对工具，绑定 DSH 日志结构。
 */
const HOST_OR_EVAL_ONLY = [
  'bridge.js',
  'client.js',
  'replay-assertion.js',
  'replay-compare.js',
  'replay-extract.js',
  'replay-proposition.js',
  'replay-recall.js',
  'replay.js',
  'verify.js',
];

test('engine 拷贝：纯逻辑文件与 lib 逐字一致（漂了就是两套口径）', (t) => {
  if (ENGINE === null) {
    t.skip(`本机没有 engine 拷贝（找过：${engineDirs().join(' / ')}）`);
    return;
  }
  const drifted = [];
  for (const name of MUST_MATCH) {
    const libPath = join(LIB, name);
    const enginePath = join(ENGINE, name);
    if (!existsSync(libPath)) {
      drifted.push(`${name}: lib 里没有这个文件`);
      continue;
    }
    if (!existsSync(enginePath)) {
      drifted.push(`${name}: engine 里缺这个文件`);
      continue;
    }
    if (readFileSync(libPath, 'utf8') !== readFileSync(enginePath, 'utf8')) {
      drifted.push(`${name}: 两侧内容不同`);
    }
  }
  assert.deepEqual(drifted, [], `移植拷贝与 lib 漂移了，改完一侧必须同步另一侧：\n${drifted.join('\n')}`);
});

test('engine 拷贝：lib 与 engine 双向新增文件都必须显式归类（不许默默分叉）', (t) => {
  const knownInLib = new Set([...MUST_MATCH, ...ALLOWED_TO_DIFFER, ...HOST_OR_EVAL_ONLY]);
  const unknownInLib = readdirSync(LIB)
    .filter((name) => name.endsWith('.js'))
    .filter((name) => !knownInLib.has(name));
  assert.deepEqual(
    unknownInLib,
    [],
    `lib 里新增了未归类的模块：${unknownInLib.join(', ')} —— 请显式归入 MUST_MATCH（须同步）、ALLOWED_TO_DIFFER 或 HOST_OR_EVAL_ONLY`,
  );

  if (ENGINE === null) {
    t.skip(`本机没有 engine 拷贝，仅完成 lib 侧归类校验（找过：${engineDirs().join(' / ')}）`);
    return;
  }
  const knownInEngine = new Set([...MUST_MATCH, ...ALLOWED_TO_DIFFER]);
  const unknownInEngine = readdirSync(ENGINE)
    .filter((name) => name.endsWith('.js'))
    .filter((name) => !knownInEngine.has(name));
  assert.deepEqual(
    unknownInEngine,
    [],
    `engine 里出现了没归类的文件：${unknownInEngine.join(', ')} —— 要么加进 MUST_MATCH（必须同步），要么加进 ALLOWED_TO_DIFFER（写清为什么可以不同）`,
  );
});
