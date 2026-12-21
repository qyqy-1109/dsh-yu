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

import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';

function resolvePathsFast(options = {}) {
  const explicitStore = String(options.storePath ?? process.env.MEMORY_LOOM_STORE ?? '').trim();
  const explicitDir = String(options.dataDir ?? process.env.MEMORY_LOOM_DATA_DIR ?? '').trim();
  const resolvedStore =
    explicitStore.length > 0
      ? resolve(explicitStore)
      : join(explicitDir.length > 0 ? resolve(explicitDir) : join(homedir(), '.gemini', 'memory-loom'), 'store.json');
  const resolvedDir = dirname(resolvedStore);
  return {
    dataDir: resolvedDir,
    storePath: resolvedStore,
    privateDir: join(resolvedDir, 'private'),
    lockFile: join(resolvedDir, '.store.lock'),
    turnStateFile: join(resolvedDir, '.turn-state.json'),
  };
}

function resolveWorkspaceScope(input) {
  const candidates = [
    input?.workspaceRoot,
    input?.workspacePath,
    input?.workspaceDir,
    input?.cwd,
    Array.isArray(input?.workspaceRoots) ? input.workspaceRoots[0] : null,
    process.env.MEMORY_LOOM_WORKSPACE,
    process.cwd(),
  ];
  for (const raw of candidates) {
    if (typeof raw !== 'string') continue;
    const cleaned = raw.trim().replace(/[\\/]+$/, '');
    if (cleaned.length === 0) continue;
    const base = basename(cleaned).toLowerCase();
    // 排除系统盘根目录/用户主目录/桌面本身这类泛目录，避免把非项目目录误当成项目硬隔离锚点
    if (base.length >= 2 && base !== 'administrator' && base !== 'users' && base !== 'desktop') {
      return base;
    }
  }
  return null;
}
function hashPrompt(prompt) {
  return createHash('sha1').update(String(prompt)).digest('hex').slice(0, 16);
}

/** 判别是否属于同一轮用户提问的重复触发（工具循环或子代理/系统事件唤醒重置 invocationNum=1）。 */
function isSameRoundRepeat(prevConv, prompt, invNum, now) {
  if (!prevConv) return false;
  const pHash = hashPrompt(prompt);
  const sameText = prevConv.promptHash ? prevConv.promptHash === pHash : prevConv.lastPrompt === prompt;
  if (!sameText) return false;
  // 工具步循环（invNum > 1）一律拦截
  if (Number.isFinite(invNum) && invNum > 1) return true;
  const elapsed = now - Number(prevConv.at ?? 0);
  // 非短指令（>10 字）用户不会在同一会话里逐字复述两遍：30 分钟内均视为工具/事件唤醒重入
  const charLen = [...prompt].length;
  if (charLen > 10) return elapsed < 30 * 60_000;
  // 短续聊指令（如「继续」「好的」）：60 秒内拦截重入，超过 60 秒视为新一轮放行
  return elapsed < 60_000;
}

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

async function saveTurnState(file, state, renameFn) {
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
    await renameFn(tmp, file);
  } catch {
    await unlink(tmp).catch(() => {});
  }
}

async function handleSessionStart(paths) {
  const { statusLoop } = await import('../lib/private.js');
  const debt = await statusLoop({ dir: paths.privateDir });
  const lines = ['【yu 跨会话记忆已就绪】'];
  if (debt.open !== null && debt.open !== undefined) {
    lines.push(`- 私人欠账：${debt.open.text}`);
  }
  return lines.join('\n');
}

async function handlePreInvocation(paths, input) {
  const prompt = String(input.lastUserInput ?? input.prompt ?? '').trim();
  if (prompt.length === 0) return '';
  const convId = String(input.conversationId ?? input.sessionId ?? 'antigravity-default');
  const invNum = Number(input.invocationNum);
  const nowCheck = Date.now();

  // 无锁零引擎快路径：重复触发秒退，不加载引擎、不抢 .store.lock、不读 store.json
  const fastState = await loadTurnState(paths.turnStateFile);
  if (isSameRoundRepeat(fastState.conversations[convId] ?? null, prompt, invNum, nowCheck)) {
    return '';
  }

  const { createHeadlessHost, extractInjectedText, renameWithRetry, withStoreLock } = await import('../lib/bridge.js');

  return withStoreLock(paths.lockFile, async () => {
    const turnState = await loadTurnState(paths.turnStateFile);
    const prevConv = turnState.conversations[convId] ?? null;
    if (isSameRoundRepeat(prevConv, prompt, invNum, Date.now())) {
      return '';
    }

    const priorTurnsSinceWrite = prevConv?.turnsSinceWrite ?? 0;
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
        priorWriteSig: prevConv?.writeSig ?? '',
        workspaceScope: resolveWorkspaceScope(input),
      };
      const result = await host.preStep(payload, async () => ({ kind: 'continue', messages }));
      const injected = extractInjectedText(result);

      await host.dispose();

      const afterSig = typeof payload.outWriteSig === 'string' ? payload.outWriteSig : (prevConv?.writeSig ?? '');
      const afterCount = typeof payload.outWriteCount === 'number' ? payload.outWriteCount : (prevConv?.writeCount ?? 0);
      const hadNewWrite = prevConv !== null && typeof prevConv.writeSig === 'string' && prevConv.writeSig.length > 0 && afterSig !== prevConv.writeSig;

      const now = Date.now();
      turnState.conversations[convId] = {
        lastPrompt: prompt,
        promptHash: hashPrompt(prompt),
        totalTurns: priorTotalTurns + 1,
        turnsSinceWrite: hadNewWrite ? 0 : priorTurnsSinceWrite + 1,
        writeSig: afterSig,
        writeCount: afterCount,
        pendingInjection: payload.outPendingInjection ?? null,
        primingQueue: Array.isArray(payload.outPrimingQueue) ? payload.outPrimingQueue : (prevConv?.primingQueue ?? []),
        at: now,
      };
      await saveTurnState(paths.turnStateFile, turnState, renameWithRetry);
      return injected;
    } finally {
      await host.dispose().catch(() => {});
    }
  });
}

async function main() {
  const cli = parseCliArgs(process.argv.slice(2));
  const paths = resolvePathsFast({ storePath: cli.storePath, dataDir: cli.dataDir });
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
          : '';

    if (typeof sysText === 'string' && sysText.trim().length > 0) {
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
    const { appendDiagLine } = await import('../lib/index.js').catch(() => ({ appendDiagLine: null }));
    if (appendDiagLine) {
      await appendDiagLine(logFile, `${new Date().toISOString()} [ERROR] ${msg}\n`).catch(() => {});
    }
    process.stdout.write('{}\n');
  }
}

await main();
