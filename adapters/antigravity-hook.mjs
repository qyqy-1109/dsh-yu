/**
 * Antigravity 生命周期 Hook 适配器（对接 `hooks.json` 的 `SessionStart` 与 `PreInvocation`）。
 *
 * 严格遵循 Antigravity Hooks 协议：
 * - 从 `stdin` 读取 camelCase JSON（`conversationId`、`lastUserInput`、`invocationNum` 等）；
 * - 向 `stdout` 输出单行 JSON：`{"injectSteps":[{"systemMessage":{"systemMessage":"..."}}]}` 或 `{}`；
 * - **同轮防重注入**：Antigravity 的 `PreInvocation` 在单次用户提问的多次工具循环里会重复触发
 *   （`invocationNum = 1, 2, 3...` 而 `lastUserInput` 不变），且 `systemMessage` 会保留在会话轨迹里；
 *   因此这里按 `(conversationId, lastUserInput)` 精确去重，每个新用户提问只执行并注入**一次**；
 * - **跨轮指代连续**：在 `.turn-state.json` 保存该会话上一句用户提问，使短句追问（"那这个呢"）依然能拼出完整召回查询；
 * - **失败放行（fail-open）**：任何异常只记 `hook.log`，输出 `{}` 并 `exit 0`，绝不阻塞宿主对话。
 */

import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { appendDiagLine, runOffStageReflection } from '../lib/index.js';
import { createHeadlessHost, extractInjectedText, resolveBridgePaths, withStoreLock } from '../lib/bridge.js';
import { MemoryStore, renderSelfForContract } from '../lib/store.js';
import { statusLoop } from '../lib/private.js';

const THIS_SCRIPT = fileURLToPath(import.meta.url);

function parseCliArgs(argv) {
  const out = { event: null, storePath: undefined, dataDir: undefined };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--store' && argv[i + 1]) out.storePath = argv[++i];
    else if (arg === '--data-dir' && argv[i + 1]) out.dataDir = argv[++i];
    else if (!arg.startsWith('-') && out.event === null) out.event = arg;
  }
  return out;
}

async function readStdinText() {
  if (process.stdin.isTTY) return '';
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

async function loadTurnState(file) {
  try {
    const raw = JSON.parse(await readFile(file, 'utf8'));
    if (raw && typeof raw === 'object' && raw.conversations && typeof raw.conversations === 'object') {
      return raw;
    }
  } catch {
    // 首次运行或状态损坏直接重建
  }
  return { conversations: {} };
}

async function saveTurnState(file, state) {
  await mkdir(join(file, '..'), { recursive: true });
  const keys = Object.keys(state.conversations);
  if (keys.length > 50) {
    const sorted = keys.sort((a, b) => (state.conversations[a]?.at ?? 0) - (state.conversations[b]?.at ?? 0));
    for (const oldKey of sorted.slice(0, keys.length - 40)) {
      delete state.conversations[oldKey];
    }
  }
  const tmp = `${file}.${randomUUID().slice(0, 8)}.tmp`;
  try {
    await writeFile(tmp, JSON.stringify(state), 'utf8');
    await rename(tmp, file);
  } catch {
    await unlink(tmp).catch(() => {});
  }
}

async function handleSessionStart(paths) {
  return withStoreLock(paths.lockFile, async () => {
    const store = new MemoryStore({ storePath: paths.storePath });
    await store.open();
    const counts = store.counts();
    const loops = store.loopsView();
    const debt = await statusLoop({ dir: paths.privateDir });

    const lines = [
      `【yu 跨会话记忆已就绪】已连通跨会话记忆（活跃 ${counts.active} 条，未完话头 ${loops.open.length} 条）。`,
    ];
    if (debt.open !== null && debt.open !== undefined) {
      lines.push(`- 私人欠账：${debt.open.text}（已醒过 ${debt.open.wakes} 次未关）。`);
    }
    return lines.join('\n');
  });
}

async function readWriteActivity(storePath) {
  try {
    const parsed = JSON.parse(await readFile(storePath, 'utf8'));
    const meta = parsed?.meta ?? {};
    const oplogLen = Array.isArray(parsed?.self?.oplog) ? parsed.self.oplog.length : 0;
    const slotsSig = (Array.isArray(parsed?.slots) ? parsed.slots : [])
      .map((s) => `${s?.id ?? ''}:${s?.updatedAt ?? 0}`)
      .join(',');
    const loopsSig = (Array.isArray(parsed?.loops) ? parsed.loops : [])
      .map((l) => `${l?.id ?? ''}:${l?.closedAt ?? 0}`)
      .join(',');
    const sig = [
      Number(meta.writeCount ?? 0),
      Number(meta.dedupeCount ?? 0),
      Number(meta.archiveCount ?? 0),
      Number(meta.forgetCount ?? 0),
      Number(meta.relaxCount ?? 0),
      oplogLen,
      slotsSig,
      loopsSig,
    ].join('|');
    return { sig, legacyCount: Number(meta.writeCount ?? 0) + oplogLen };
  } catch {
    return { sig: '', legacyCount: 0 };
  }
}

function readReflectEnv() {
  const url = String(process.env.MEMORY_LOOM_LLM_URL ?? '').trim();
  const model = String(process.env.MEMORY_LOOM_LLM_MODEL ?? '').trim();
  const apiKey = String(process.env.MEMORY_LOOM_LLM_KEY ?? '').trim();
  if (url.length === 0 || model.length === 0) return null;
  return { url, model, apiKey };
}

/** 跨宿主轻量 OpenAI 兼容流包装（仅在显式配置了 MEMORY_LOOM_LLM_URL + MODEL 时由后台子进程调用）。 */
function createEnvLlmService(envCfg) {
  return {
    async *stream({ messages, system, maxTokens, signal }) {
      const endpoint = envCfg.url.endsWith('/chat/completions')
        ? envCfg.url
        : `${envCfg.url.replace(/\/+$/, '')}/chat/completions`;
      const headers = new Headers({ 'Content-Type': 'application/json' });
      if (envCfg.apiKey.length > 0) headers.set('Authorization', `Bearer ${envCfg.apiKey}`);
      const payloadMessages = [];
      if (typeof system === 'string' && system.length > 0) payloadMessages.push({ role: 'system', content: system });
      for (const msg of messages ?? []) {
        const text = Array.isArray(msg.content) ? msg.content.map((p) => p?.text ?? '').join('\n') : String(msg.content ?? '');
        payloadMessages.push({ role: msg.role ?? 'user', content: text });
      }
      const response = await fetch(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify({ model: envCfg.model, messages: payloadMessages, max_tokens: maxTokens ?? 900, temperature: 0.4 }),
        signal,
      });
      if (!response.ok) {
        yield { type: 'finish', reason: { kind: 'error', failure: { message: `HTTP ${response.status}` } } };
        return;
      }
      const data = await response.json();
      const text = String(data?.choices?.[0]?.message?.content ?? '');
      if (text.length > 0) yield { type: 'text-delta', text };
      const finishReason = data?.choices?.[0]?.finish_reason === 'length' ? 'max-tokens' : 'stop';
      yield { type: 'finish', reason: { kind: finishReason } };
    },
  };
}

async function handleBackgroundReflect(paths, input) {
  const envCfg = readReflectEnv();
  if (envCfg === null) return '';
  const prompts = Array.isArray(input.prompts) ? input.prompts : [];
  if (prompts.length < 2) return '';
  // 开库本身会落盘（首次建库 / 迁移回写），要和宿主、MCP 一样进跨进程存储锁；LLM 调用放到锁外，别让锁等模型
  const personaText = await withStoreLock(paths.lockFile, async () => {
    const store = new MemoryStore({ storePath: paths.storePath });
    await store.open();
    return renderSelfForContract(store.state) ?? '';
  });
  await runOffStageReflection({
    llmService: createEnvLlmService(envCfg),
    route: { provider: 'env', model: envCfg.model },
    prompts,
    personaText,
    privateDir: paths.privateDir,
  });
  return '';
}

function maybeSpawnOffStageReflection(paths, turnState, prevActiveId, now) {
  const envCfg = readReflectEnv();
  if (envCfg === null || !prevActiveId) return;
  const finished = turnState.conversations[prevActiveId];
  if (!finished || finished.reflected === true) return;
  if ((finished.totalTurns ?? 0) < 6 || !Array.isArray(finished.prompts) || finished.prompts.length < 2) return;
  if (now - Number(turnState.lastReflectionAt ?? 0) < 86_400_000) return;

  finished.reflected = true;
  turnState.lastReflectionAt = now;
  try {
    const child = spawn(
      process.execPath,
      [THIS_SCRIPT, 'Reflect', '--store', paths.storePath, '--data-dir', paths.dataDir],
      { detached: true, stdio: ['pipe', 'ignore', 'ignore'] },
    );
    child.stdin.end(JSON.stringify({ prompts: finished.prompts.slice(-10) }));
    child.unref();
  } catch {
    /* 后台回味启动失败不影响主对话 */
  }
}

async function handlePreInvocation(paths, input) {
  const prompt = String(input.lastUserInput ?? input.prompt ?? '').trim();
  if (prompt.length === 0) return '';
  const convId = String(input.conversationId ?? input.sessionId ?? 'antigravity-default');

  return withStoreLock(paths.lockFile, async () => {
    const turnState = await loadTurnState(paths.turnStateFile);
    const prevConv = turnState.conversations[convId] ?? null;

    // 同一轮用户消息后续的工具步循环（invocationNum > 1）：不再重复注入；
    // 若跨轮用户再次说了相同的短句（如连续说「继续」「好的」），invocationNum === 1，正常放行。
    const invNum = Number(input.invocationNum);
    const sameRoundRepeat =
      prevConv !== null &&
      prevConv.lastPrompt === prompt &&
      (Number.isFinite(invNum) && invNum > 0
        ? invNum > 1
        : Date.now() - Number(prevConv.at ?? 0) < 30_000);
    if (sameRoundRepeat) {
      return '';
    }

    const beforeActivity = await readWriteActivity(paths.storePath);
    const hadNewWrite =
      prevConv !== null &&
      (typeof prevConv.writeSig === 'string'
        ? beforeActivity.sig !== prevConv.writeSig
        : typeof prevConv.writeCount === 'number' && beforeActivity.legacyCount > prevConv.writeCount);
    const priorTurnsSinceWrite = hadNewWrite ? 0 : (prevConv?.turnsSinceWrite ?? 0);
    // 独立累计本会话真实总轮数：不能与 turnsSinceWrite 混用，否则某轮写库归零后下一轮会被误判为新会话首轮
    const priorTotalTurns = prevConv !== null ? Math.max(1, Math.floor(Number(prevConv.totalTurns ?? 1))) : 0;

    const host = createHeadlessHost({ storePath: paths.storePath });
    try {
      if (host.preStep === null) return '';
      const messages = [
        {
          id: 'curr-user',
          role: 'user',
          content: [{ type: 'text', text: prompt }],
        },
      ];

      const payload = {
        step: 1,
        signal: { aborted: false },
        agent: { session: { id: convId } },
        previousUserText: prevConv?.lastPrompt ?? '',
        priorTurnsSinceWrite,
        priorTotalTurns,
        priorPendingInjection: prevConv?.pendingInjection ?? null,
        priorPrimingQueue: Array.isArray(prevConv?.primingQueue) ? prevConv.primingQueue : [],
      };
      const result = await host.preStep(payload, async () => ({ kind: 'continue', messages }));
      const injected = extractInjectedText(result);

      // 先排空在途写入，再采一次最终写活跃度签名
      await host.dispose();
      const afterActivity = await readWriteActivity(paths.storePath);

      const now = Date.now();
      const prevActiveId = typeof turnState.activeConvId === 'string' && turnState.activeConvId !== convId ? turnState.activeConvId : null;
      if (prevActiveId !== null) {
        maybeSpawnOffStageReflection(paths, turnState, prevActiveId, now);
      }

      const prompts = Array.isArray(prevConv?.prompts) ? [...prevConv.prompts] : [];
      prompts.push([...prompt].slice(0, 240).join(''));
      if (prompts.length > 10) prompts.splice(0, prompts.length - 10);

      turnState.activeConvId = convId;
      turnState.conversations[convId] = {
        lastPrompt: prompt,
        totalTurns: priorTotalTurns + 1,
        turnsSinceWrite: afterActivity.sig !== beforeActivity.sig ? 0 : priorTurnsSinceWrite + 1,
        writeSig: afterActivity.sig,
        writeCount: afterActivity.legacyCount,
        pendingInjection: payload.outPendingInjection ?? null,
        primingQueue: Array.isArray(payload.outPrimingQueue) ? payload.outPrimingQueue : (prevConv?.primingQueue ?? []),
        prompts,
        reflected: prevConv?.reflected === true,
        at: now,
      };
      await saveTurnState(paths.turnStateFile, turnState);
      return injected;
    } finally {
      await host.dispose().catch(() => {});
    }
  });
}

async function main() {
  const cli = parseCliArgs(process.argv.slice(2));
  const paths = resolveBridgePaths({ storePath: cli.storePath, dataDir: cli.dataDir });
  const logFile = join(paths.dataDir, 'hook.log');

  try {
    const raw = await readStdinText();
    const input = raw.trim().length > 0 ? JSON.parse(raw) : {};
    const event = cli.event ?? input.hookEventName ?? 'PreInvocation';

    const sysText =
      event === 'SessionStart'
        ? await handleSessionStart(paths)
        : event === 'PreInvocation'
          ? await handlePreInvocation(paths, input)
          : event === 'Reflect'
            ? await handleBackgroundReflect(paths, input)
            : '';

    if (typeof sysText === 'string' && sysText.trim().length > 0) {
      await appendDiagLine(logFile, `${new Date().toISOString()} [${event}] injected=${[...sysText].length}chars\n`).catch(() => {});
      process.stdout.write(
        `${JSON.stringify({
          injectSteps: [
            {
              systemMessage: {
                systemMessage: sysText,
              },
            },
          ],
        })}\n`,
      );
      return;
    }

    process.stdout.write('{}\n');
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    await appendDiagLine(logFile, `${new Date().toISOString()} [ERROR] ${msg}\n`).catch(() => {});
    process.stdout.write('{}\n');
  }
}

await main();
