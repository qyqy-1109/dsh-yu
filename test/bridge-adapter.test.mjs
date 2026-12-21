import { test } from 'node:test';
import assert from 'node:assert/strict';
import { access, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const MCP_SCRIPT = join(ROOT, 'adapters', 'mcp-stdio.mjs');
const HOOK_SCRIPT = join(ROOT, 'adapters', 'antigravity-hook.mjs');

function runHook(event, dataDir, payload) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [HOOK_SCRIPT, event, '--data-dir', dataDir], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    child.stdout.on('data', (chunk) => {
      out += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk) => {
      err += chunk.toString('utf8');
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0) reject(new Error(`hook exited ${code}: ${err}`));
      else resolve(JSON.parse(out.trim()));
    });
    child.stdin.end(JSON.stringify(payload));
  });
}

test('无头桥接与 Antigravity 适配器：MCP stdio 写入 + Hook 按轮召回 + 同轮工具步去重 + 追问指代连续', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'loom-agy-'));
  const mcp = spawn(process.execPath, [MCP_SCRIPT, '--data-dir', dir], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  const pending = new Map();
  let buf = '';
  mcp.stdout.on('data', (chunk) => {
    buf += chunk.toString('utf8');
    let nl;
    while ((nl = buf.indexOf('\n')) !== -1) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      if (msg.id !== undefined && pending.has(msg.id)) {
        pending.get(msg.id)(msg);
        pending.delete(msg.id);
      }
    }
  });

  let seq = 1;
  const rpc = (method, params = {}) =>
    new Promise((resolve) => {
      const id = seq++;
      pending.set(id, resolve);
      mcp.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });

  try {
    const init = await rpc('initialize', { protocolVersion: '2025-03-26' });
    assert.equal(init.result.serverInfo.name, 'yu-memory');

    const listed = await rpc('tools/list');
    assert.equal(listed.result.tools.length, 8, 'MCP 应原样暴露 8 个核心工具');
    for (const tool of listed.result.tools) {
      assert.equal(tool.inputSchema.type, 'object', `${tool.name} 顶层 inputSchema.type 必须是 object`);
    }

    // 启动期 deferOpen=true：未发生真实 tools/call 前绝不在锁外擅自建 store.json
    await assert.rejects(() => access(join(dir, 'store.json')), 'MCP 启动静态提取 schema 阶段不得无锁建库写盘');

    const writeRes = await rpc('tools/call', {
      name: 'memory_write',
      arguments: {
        kind: 'world',
        subject: '星图着色器',
        text: '星图呼吸采用稳核舒晕方案：星核尺寸稳在原位，外圈 haloScale 独立舒展 20%',
      },
    });
    assert.equal(writeRes.result.isError, false);
    assert.match(writeRes.result.content[0].text, /已写入记忆.*world/);
    assert.equal(writeRes.result.content[0].text.includes('"status":"created"'), false, 'MCP 返回应以可读文本为主，不再追加整包裸 JSON 污染上下文');
    assert.ok(typeof init.result.instructions === 'string' && init.result.instructions.includes('memory_write'), 'MCP initialize 应透传使用口径 instructions');

    // SessionStart 应返回极简就绪提示（不再报活跃条数与官僚统计）
    const startOut = await runHook('SessionStart', dir, { conversationId: 'conv-1' });
    assert.ok(Array.isArray(startOut.injectSteps) && startOut.injectSteps.length === 1);
    const startText = startOut.injectSteps[0].systemMessage.systemMessage;
    assert.match(startText, /yu 跨会话记忆已就绪/);
    assert.equal(startText.includes('活跃'), false, 'SessionStart 不应再打印活跃条数统计');

    // Reflect 后台替身路径已撤除，直接静默放行
    const reflOut = await runHook('Reflect', dir, { prompts: ['a', 'b'] });
    assert.deepEqual(reflOut, {}, 'Reflect 分支已撤除，应静默返回 {}');

    // PreInvocation 第 1 次调用（用户新消息）：命中刚通过 MCP 写入的记忆
    const pre1 = await runHook('PreInvocation', dir, {
      conversationId: 'conv-1',
      invocationNum: 1,
      lastUserInput: '帮我看看星图着色器的稳核舒晕参数',
    });
    const sys1 = pre1.injectSteps?.[0]?.systemMessage?.systemMessage ?? '';
    assert.match(sys1, /稳核舒晕方案/, 'PreInvocation 应跨进程读到 MCP 刚落库的记忆');

    // 同一轮对话里的工具步循环（invocationNum=2，lastUserInput 未变）：必须静默返回 {} 防轨迹膨胀
    const pre1Repeat = await runHook('PreInvocation', dir, {
      conversationId: 'conv-1',
      invocationNum: 2,
      lastUserInput: '帮我看看星图着色器的稳核舒晕参数',
    });
    assert.deepEqual(pre1Repeat, {}, '同一句用户消息的后续工具循环绝不重复注入');

    // 0.84 防唤醒复灌：长句相同 lastUserInput 即使 invocationNum 被事件唤醒重置为 1，30 分钟内也必须静默去重，根治单轮连灌 9 次
    const repeatWakeup = await runHook('PreInvocation', dir, {
      conversationId: 'conv-1',
      invocationNum: 1,
      lastUserInput: '帮我看看星图着色器的稳核舒晕参数',
    });
    assert.deepEqual(
      repeatWakeup,
      {},
      '同一长句在事件唤醒重置 invocationNum=1 时必须去重拦截，防止单轮狂灌',
    );

    // 下一句短追问（指代前文）并复述锚词「稳核舒晕」：跨短命 Hook 进程既要召回，又要结案 usedCount
    const pre2 = await runHook('PreInvocation', dir, {
      conversationId: 'conv-1',
      invocationNum: 1,
      lastUserInput: '那这个呢？',
    });
    const sys2 = pre2.injectSteps?.[0]?.systemMessage?.systemMessage ?? '';
    assert.match(sys2, /稳核舒晕方案/, '短追问应结合上一句上下文召回相关记忆');

    // 写一个 slot（不涨 meta.writeCount），再穿插一个新会话 conv-2，然后回到 conv-1：
    // 1) slot 更新必须重置 conv-1 的 turnsSinceWrite；2) conv-1 已是第 3 轮，绝不能误判成新会话首轮塞入「余温」
    const slotRes = await rpc('tools/call', {
      name: 'memory_write',
      arguments: { kind: 'slot', entity: 'yu-memory', attr: '阶段', text: '深层漏洞收口' },
    });
    assert.equal(slotRes.result.isError, false);

    await runHook('PreInvocation', dir, {
      conversationId: 'conv-2',
      invocationNum: 1,
      lastUserInput: '另一个会话插一句嗨',
    });

    const pre3 = await runHook('PreInvocation', dir, {
      conversationId: 'conv-1',
      invocationNum: 1,
      lastUserInput: '稳核舒晕方案现在的 haloScale 阶段核完没',
    });
    const sys3 = pre3.injectSteps?.[0]?.systemMessage?.systemMessage ?? '';
    assert.equal(sys3.includes('【上次散场前留下的余温】'), false, '老会话第 3 轮即使刚写过槽位也不得误判成新会话首轮');

    const turnState = JSON.parse(await readFile(join(dir, '.turn-state.json'), 'utf8'));
    assert.equal(turnState.conversations['conv-1'].totalTurns, 3, '真实总轮数应独立累加至 3（重复唤醒已去重拦截）');
    assert.equal(turnState.conversations['conv-1'].turnsSinceWrite, 0, 'slot 写入被识别为写活跃后应归零未写计数');
    assert.ok(Array.isArray(turnState.conversations['conv-1'].primingQueue) && turnState.conversations['conv-1'].primingQueue.length >= 1, '跨短命 Hook 进程应持续传递会话 Priming 队列');
    const diskStore = JSON.parse(await readFile(join(dir, 'store.json'), 'utf8'));
    assert.ok((diskStore.memories[0].recallHits ?? diskStore.memories[0].hits ?? 0) >= 1, '跨短命 Hook 进程应正常累计召回命中');
  } finally {
    mcp.kill();
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 60 });
  }
});
