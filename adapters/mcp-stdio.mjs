/**
 * 通用零依赖 MCP 服务器（stdio 传输）：直接复用本仓 `lib/index.js` 的 8 个工具与写路径治理链。
 *
 * 特点：
 * - **零引擎拷贝**：任何改动只发生在 `lib/`，DSH 与 MCP 宿主天然同源；
 * - **双帧兼容**：自动识别标准行分隔 JSON-RPC（MCP 2024-11-05 / 2025-03-26+）与 `Content-Length` 帧头；
 * - **跨进程一致性**：每次 `tools/call` 获取跨进程文件锁并重新加载最新库，不盖掉生命周期 Hook 刚写入的数据。
 *
 * 用法：
 *   node adapters/mcp-stdio.mjs --store ~/.gemini/memory-loom/store.json
 *   MEMORY_LOOM_DATA_DIR=~/.gemini/memory-loom node adapters/mcp-stdio.mjs
 */

import { createRequire } from 'node:module';
import { createHeadlessHost, normalizeMcpToolSchema, resolveBridgePaths, withStoreLock } from '../lib/bridge.js';

const SERVER_NAME = 'yu-memory';
const SERVER_VERSION = (() => {
  try {
    return createRequire(import.meta.url)('../package.json').version ?? '0.83.0';
  } catch {
    return '0.83.0';
  }
})();

const PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];

function parseCliOptions(argv) {
  const out = { noInstructions: process.env.MEMORY_LOOM_MCP_INSTRUCTIONS === '0' };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--store' && argv[i + 1]) out.storePath = argv[++i];
    else if (argv[i] === '--data-dir' && argv[i + 1]) out.dataDir = argv[++i];
    else if (argv[i] === '--no-instructions') out.noInstructions = true;
  }
  return out;
}

const cliOptions = parseCliOptions(process.argv.slice(2));
const paths = resolveBridgePaths(cliOptions);

// 启动期传 deferOpen: true，纯粹做静态工具 schema 提取，绝不在跨进程锁外触发 store.open() 建库或迁移写盘
const runtimeHost = createHeadlessHost({ storePath: paths.storePath, deferOpen: true });
const toolDefinitions = runtimeHost.tools.map((tool) => ({
  name: tool.name,
  description: tool.description,
  inputSchema: normalizeMcpToolSchema(tool.parameters),
}));

let useContentLengthFraming = false;

function sendRpc(payload) {
  const json = JSON.stringify({ jsonrpc: '2.0', ...payload });
  if (useContentLengthFraming) {
    const byteLen = Buffer.byteLength(json, 'utf8');
    process.stdout.write(`Content-Length: ${byteLen}\r\n\r\n${json}`);
  } else {
    process.stdout.write(`${json}\n`);
  }
}

function isReadOnlyToolCall(name, args) {
  if (name === 'memory_search' || name === 'memory_stats' || name === 'memory_private') return true;
  if (name === 'memory_self' && (!args?.action || args.action === 'read')) return true;
  if (name === 'memory_loop' && (!args?.action || args.action === 'list')) return true;
  return false;
}

let callQueue = Promise.resolve();

function executeToolSerialized(name, args) {
  const runBody = async () => {
    const tool = runtimeHost.tools.find((entry) => entry.name === name);
    if (tool === undefined) throw new Error(`memory-loom: 未知工具 ${name}`);
    const value = await tool.execute(args ?? {}, { agent: { session: { id: 'antigravity-mcp' } } });
    let text = '';
    if (typeof tool.output?.render === 'function') {
      const blocks = tool.output.render(args ?? {}, value);
      if (Array.isArray(blocks)) {
        text = blocks
          .filter((b) => b?.type === 'text' && typeof b.text === 'string')
          .map((b) => b.text)
          .join('\n');
      }
    }
    return { result: value, rendered: text };
  };

  callQueue = callQueue.then(async () => {
    try {
      const { result, rendered } = isReadOnlyToolCall(name, args)
        ? await runBody()
        : await withStoreLock(paths.lockFile, runBody);
      const outText = rendered.length > 0 ? rendered : JSON.stringify(result);
      return { content: [{ type: 'text', text: outText }], isError: result?.ok === false };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return { content: [{ type: 'text', text: message }], isError: true };
    }
  });
  return callQueue;
}

function handleMessage(request) {
  if (!request || request.jsonrpc !== '2.0' || typeof request.method !== 'string') {
    sendRpc({ id: null, error: { code: -32600, message: 'Invalid JSON-RPC request' } });
    return;
  }
  // Notification（无 id，如 notifications/initialized）不回包
  if (request.id === undefined) return;
  if (typeof request.id !== 'string' && typeof request.id !== 'number') {
    sendRpc({ id: null, error: { code: -32600, message: 'Invalid request id' } });
    return;
  }

  const { id, method, params = {} } = request;
  const fail = (code, message) => sendRpc({ id, error: { code, message } });

  switch (method) {
    case 'initialize': {
      const requested = String(params?.protocolVersion ?? '');
      const negotiated = PROTOCOL_VERSIONS.includes(requested) ? requested : '2025-03-26';
      return sendRpc({
        id,
        result: {
          protocolVersion: negotiated,
          capabilities: { tools: {} },
          serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
          ...(!cliOptions.noInstructions && typeof runtimeHost.policy === 'string' && runtimeHost.policy.length > 0
            ? { instructions: runtimeHost.policy }
            : {}),
        },
      });
    }
    case 'ping':
      return sendRpc({ id, result: {} });
    case 'tools/list':
      return sendRpc({ id, result: { tools: toolDefinitions } });
    case 'resources/list':
      return sendRpc({ id, result: { resources: [] } });
    case 'prompts/list':
      return sendRpc({ id, result: { prompts: [] } });
    case 'tools/call': {
      const name = params?.name;
      const args = params?.arguments ?? {};
      if (typeof name !== 'string' || name.length === 0) return fail(-32602, 'Tool name is required');
      if (args === null || typeof args !== 'object' || Array.isArray(args)) {
        return fail(-32602, 'Tool arguments must be an object');
      }
      executeToolSerialized(name, args).then(
        (result) => sendRpc({ id, result }),
        (err) => fail(-32603, err instanceof Error ? err.message : String(err)),
      );
      return;
    }
    default:
      return fail(-32601, `Method not found: ${method}`);
  }
}

const MAX_BUFFER_BYTES = 1024 * 1024;
let inbox = Buffer.alloc(0);
let framingDetected = false;

function drainInbox() {
  while (inbox.length > 0) {
    if (!framingDetected) {
      const preview = inbox.toString('utf8', 0, Math.min(inbox.length, 32)).trimStart();
      if (preview.length === 0) return;
      useContentLengthFraming = /^content-length:/i.test(preview);
      framingDetected = true;
    }

    if (useContentLengthFraming) {
      const headerEnd = inbox.indexOf('\r\n\r\n');
      if (headerEnd === -1) return;
      const headerText = inbox.toString('utf8', 0, headerEnd);
      const match = /content-length:\s*(\d+)/i.exec(headerText);
      if (!match) {
        inbox = inbox.subarray(headerEnd + 4);
        continue;
      }
      const bodyLen = Number(match[1]);
      const totalLen = headerEnd + 4 + bodyLen;
      if (inbox.length < totalLen) return;
      const bodyText = inbox.toString('utf8', headerEnd + 4, totalLen);
      inbox = inbox.subarray(totalLen);
      try {
        handleMessage(JSON.parse(bodyText));
      } catch {
        sendRpc({ id: null, error: { code: -32700, message: 'Parse error' } });
      }
    } else {
      const nl = inbox.indexOf(0x0a);
      if (nl === -1) return;
      const line = inbox.toString('utf8', 0, nl).trim();
      inbox = inbox.subarray(nl + 1);
      if (line.length === 0) continue;
      try {
        handleMessage(JSON.parse(line));
      } catch {
        sendRpc({ id: null, error: { code: -32700, message: 'Parse error' } });
      }
    }
  }
}

process.stdin.on('data', (chunk) => {
  inbox = Buffer.concat([inbox, chunk]);
  if (inbox.length > MAX_BUFFER_BYTES) {
    process.stderr.write('yu-memory: stdin buffer exceeded 1MB limit\n');
    process.exit(1);
  }
  drainInbox();
});
