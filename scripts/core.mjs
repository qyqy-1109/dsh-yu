/**
 * 人类专属内核（`self.core`）查看与设定入口。
 *
 * 为什么单独一个命令行工具：在无独立面板的无头宿主（如 Antigravity / CLI）里，
 * 模型侧 MCP 工具依然严禁拥有写 `self.core` 的权限（D3 红线：会改自己三观的系统没法审视该不该改），
 * 因此留给用户从终端直接查看或写入 `self.core`。
 *
 * 用法：
 *   node scripts/core.mjs --store ~/.gemini/memory-loom/store.json
 *   node scripts/core.mjs --store ~/.gemini/memory-loom/store.json --set "实话实说，先量再改，绝不越界代写。" --reason "立初始内核"
 */

import { resolveBridgePaths, withStoreLock } from '../lib/bridge.js';
import { MemoryStore } from '../lib/store.js';

function parseArgs(argv) {
  const out = { storePath: undefined, text: null, reason: null };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    if (flag === '--store' && argv[i + 1]) out.storePath = argv[++i];
    else if (flag === '--set' && argv[i + 1] !== undefined) out.text = argv[++i];
    else if (flag === '--reason' && argv[i + 1] !== undefined) out.reason = argv[++i];
    else throw new Error(`未知参数：${flag}`);
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
const paths = resolveBridgePaths({ storePath: args.storePath });

await withStoreLock(paths.lockFile, async () => {
  const store = new MemoryStore({ storePath: paths.storePath });
  await store.open();
  if (args.text === null) {
    const view = store.selfView();
    console.log(`库：${paths.storePath}`);
    console.log(`内核（${view.budget.coreChars}/${view.budget.coreMax} 字）：${view.core?.text ?? '（尚未设定）'}`);
    console.log(`生效原理：${view.counts.live}/${view.budget.principleLimit} 条｜常驻总计 ${view.budget.totalChars}/${view.budget.totalMax} 字`);
    return;
  }
  const res = await store.setCore({
    text: args.text,
    reason: args.reason ?? '用户经终端更新内核',
    source: 'panel',
  });
  console.log(`内核已更新（${res.chars} 字，原先 ${res.previousChars} 字）。`);
});
