/**
 * 通用无头宿主桥接层：把 `lib/index.js` 的 `apply(ctx, config)` 直接暴露给任意非 DSH 宿主
 * （MCP stdio 服务、CLI 生命周期钩子、独立本地面板服务），做到**零引擎拷贝、单一真源**。
 *
 * 隔离原则：共享同一份代码与治理链，但每个宿主必须指自己独立的 `storePath`
 * （例如 Antigravity 默认落在 `~/.gemini/memory-loom/store.json`），绝不与 DSH 共写同一个 JSON 库。
 *
 * @module dsh-memory-loom/bridge
 */

import { mkdir, open, readFile, rename, stat, unlink } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { apply, SOURCE_KIND } from './index.js';
import { defaultPrivateDir } from './private.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Windows 兼容的原子重命名：杀软扫描或并发只读打开瞬间可能短暂抛 EPERM/EBUSY/EACCES，
 * 指数退避重试 5 次后再抛出，避免误丢状态或中断落盘。
 */
export async function renameWithRetry(from, to, maxAttempts = 6) {
  let lastError;
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    try {
      await rename(from, to);
      return;
    } catch (error) {
      lastError = error;
      const code = error?.code;
      if (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES') throw error;
      await sleep(15 * (attempt + 1));
    }
  }
  throw lastError;
}

/**
 * 解析外部宿主的数据目录、库路径、私人记录目录与跨进程锁路径。
 *
 * @param {{storePath?: string, dataDir?: string, hostSubdir?: string}} [options]
 */
export function resolveBridgePaths(options = {}) {
  const explicitStore = String(options.storePath ?? process.env.MEMORY_LOOM_STORE ?? '').trim();
  const explicitDir = String(options.dataDir ?? process.env.MEMORY_LOOM_DATA_DIR ?? '').trim();
  const hostSubdir = String(options.hostSubdir ?? '.gemini').trim() || '.gemini';

  const resolvedStore =
    explicitStore.length > 0
      ? resolve(explicitStore)
      : join(explicitDir.length > 0 ? resolve(explicitDir) : join(homedir(), hostSubdir, 'memory-loom'), 'store.json');

  const resolvedDir = dirname(resolvedStore);
  return {
    dataDir: resolvedDir,
    storePath: resolvedStore,
    privateDir: defaultPrivateDir({ storePath: resolvedStore }),
    lockFile: join(resolvedDir, '.store.lock'),
    turnStateFile: join(resolvedDir, '.turn-state.json'),
  };
}

/**
 * 跨进程原子文件锁（`wx` 排他创建 + 崩溃陈旧锁超时接管）。
 * 短命生命周期 Hook 进程与常驻 MCP Server 进程共享同一个 `store.json` 时，靠它串行化「读最新 → 改 → 原子写回」。
 */
export async function withStoreLock(lockFile, run, options = {}) {
  const timeoutMs = options.timeoutMs ?? 5000;
  const staleMs = options.staleMs ?? 15_000;
  const startedAt = Date.now();
  const token = `${process.pid}:${randomUUID().slice(0, 8)}`;
  for (;;) {
    try {
      await mkdir(dirname(lockFile), { recursive: true });
      const handle = await open(lockFile, 'wx');
      try {
        await handle.writeFile(`${token} ${Date.now()}`);
      } finally {
        // 写完立即关闭句柄：Windows 上长持锁句柄会导致陈旧锁 unlink 进入 delete-pending 占死后续抢锁
        await handle.close().catch(() => {});
      }
      break;
    } catch (error) {
      const code = error?.code;
      if (code !== 'EEXIST' && code !== 'EPERM' && code !== 'EACCES') throw error;
      try {
        const info = await stat(lockFile);
        if (Date.now() - info.mtimeMs > staleMs) {
          await unlink(lockFile).catch(() => {});
          await sleep(10);
          continue;
        }
      } catch {
        // 锁刚释放，立即重试
      }
      if (Date.now() - startedAt > timeoutMs) {
        throw new Error(`memory-loom: 等待跨进程存储锁超时（${lockFile}）`);
      }
      await sleep(10 + Math.floor(Math.random() * 25));
    }
  }
  try {
    return await run();
  } finally {
    // 仅当锁文件仍归本进程 token 所有时才释放，绝不误删慢进程恢复后后来者的新锁
    try {
      const current = (await readFile(lockFile, 'utf8')).trim();
      if (current.startsWith(token)) {
        await unlink(lockFile).catch(() => {});
      }
    } catch {
      // 锁已被接管或清理
    }
  }
}

/** 从 `agent/pre-step` 返回的 `decision` 中提取本插件注入的纯文本。 */
export function extractInjectedText(decision) {
  const parts = [];
  for (const message of decision?.messages ?? []) {
    if (message?.source?.kind !== SOURCE_KIND) continue;
    for (const part of message.content ?? []) {
      if (part?.type === 'text' && typeof part.text === 'string') {
        parts.push(part.text);
      }
    }
  }
  return parts.join('\n');
}

/** MCP 客户端通常要求工具顶层 `inputSchema.type === "object"`；保留 `oneOf` 约束的同时补齐顶层 `type`。 */
export function normalizeMcpToolSchema(schema) {
  if (!schema || typeof schema !== 'object') return { type: 'object', properties: {} };
  return schema.type === 'object' ? schema : { type: 'object', ...schema };
}

/**
 * 在无 DSH 容器的进程里挂载完整的 `dsh-memory-loom` 宿主层。
 *
 * @param {object} [rawConfig]
 */
export function createHeadlessHost(rawConfig = {}) {
  const captured = {
    tools: [],
    sections: [],
    routes: [],
    listeners: [],
    disposers: [],
  };
  const noop = () => {};
  const webServer = {
    register(route) {
      captured.routes.push(route);
      return noop;
    },
  };
  const ctx = {
    tools: {
      register(definition) {
        captured.tools.push(definition);
        return noop;
      },
    },
    systemPrompt: {
      section(sec) {
        captured.sections.push(sec);
        return noop;
      },
    },
    effect(fn) {
      try {
        const cleanup = fn();
        if (typeof cleanup === 'function') captured.disposers.push(cleanup);
      } catch {
        // 无头环境忽略非关键副作用异常
      }
      return noop;
    },
    get(serviceName) {
      if (serviceName === 'webServer') return webServer;
      return undefined;
    },
    inject() {
      return noop;
    },
    on(event, handler) {
      captured.listeners.push({ event, handler });
      return noop;
    },
    logger: { info() {}, warn() {} },
  };

  const config = {
    profile: 'workspace',
    useLlmSummary: false,
    offStageReflection: false,
    autoCapture: true,
    injectRecall: true,
    ...rawConfig,
  };
  apply(ctx, config);

  return {
    config,
    tools: captured.tools,
    policy: captured.sections.map((s) => s.text).join('\n\n'),
    routes: captured.routes,
    preStep: captured.listeners.find((l) => l.event === 'agent/pre-step')?.handler ?? null,
    async dispose() {
      for (const cleanup of captured.disposers.splice(0)) {
        await Promise.resolve(cleanup()).catch(() => {});
      }
    },
  };
}
