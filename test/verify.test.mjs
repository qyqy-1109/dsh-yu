/**
 * 校验通道 v0（取证，不判真伪）。
 *
 * 这一层的分寸全在"不装懂"上，四条都钉成测试：
 * - 只收人和工具说的话：模型自己打的字不算证据（否则错笔记会自我验证）；
 * - 只认具体串（路径／版本号／数字／标识符）：抽象词比对等于用噪声证明一切；
 * - 找不到不等于错：`no-footprint` 不是判决，`no-evidence` 也不是；
 * - 不做矛盾判定（那要蕴含判断，零模型给不出来）。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { zstdCompressSync } from 'node:zlib';

import {
  VERDICTS,
  evidenceOf,
  judgeMemory,
  literalsOf,
  normalizeSessionId,
  readSession,
  verifyAll,
  verifySession,
} from '../lib/verify.js';

const AT = Date.parse('2026-12-01T10:00:00+08:00');

function userRow(text, at = AT) {
  return { type: 'user/message', time: at, data: { source: { kind: 'user' }, content: [{ type: 'text', text }] } };
}
function injectedRow(text, at = AT) {
  return { type: 'user/message', time: at, data: { source: { kind: 'plugin' }, content: [{ type: 'text', text }] } };
}
function assistantRow(text, at = AT) {
  return { type: 'assistant/message', time: at, data: { content: [{ type: 'text', text }] } };
}
function toolCallRow(args, at = AT) {
  return { type: 'tool/call', time: at, data: { name: 'pwsh', callId: 'c1', arguments: args } };
}
function toolResultRow(text, at = AT) {
  return { type: 'tool/result', time: at, data: { message: { toolCallId: 'c1', content: [{ type: 'text', text }] } } };
}
function memoryRow(text, overrides = {}) {
  return { id: 'm1', kind: 'world', text, createdAt: AT, sessionId: 'session-abc', status: 'active', ...overrides };
}

test('证据只收人和工具说的话：模型自己的字（assistant / tool 参数）不算', () => {
  const evidence = evidenceOf([
    userRow('你去看看这个工作区'),
    injectedRow('<memory-loom>注入块</memory-loom>'),
    assistantRow('我把版本升到了 0.99.9'),
    toolCallRow('{"command":"echo 0.99.9"}'),
    toolResultRow('当前版本 0.73.1'),
  ]);
  assert.match(evidence.text, /你去看看这个工作区/);
  assert.match(evidence.text, /0\.73\.1/);
  assert.equal(evidence.text.includes('0.99.9'), false, '自己说过的话不能给自己作证');
  assert.equal(evidence.text.includes('注入块'), false, '注入块不是用户原话');
  assert.equal(evidence.snippets.length, 1);
  assert.equal(evidence.toolResults, 1);
});

test('具体串：路径、版本号、标识符、三位数算证据；抽象词不算', () => {
  const literals = literalsOf('把 C:\\Temp 拷出去就好了；版本 0.73.1；记忆 381 条；maxArchive 提到 500');
  assert.ok(literals.includes('C:\\Temp'));
  assert.ok(literals.includes('0.73.1'));
  assert.ok(literals.includes('381'));
  assert.ok(literals.includes('maxArchive'));
  assert.equal(literals.includes('记忆'), false);
});

test('四种结局都只描述"有没有出处"，措辞里必须写明不等于错', () => {
  assert.deepEqual(VERDICTS, ['footprinted', 'partial', 'no-footprint', 'no-evidence']);

  const evidence = '机器回了：当前版本 0.73.1，路径 C:\\Temp';
  const full = judgeMemory({ memory: memoryRow('版本 0.73.1，拷到 C:\\Temp'), evidence });
  assert.equal(full.verdict, 'footprinted');

  const some = judgeMemory({ memory: memoryRow('版本 0.73.1，路径 D:\\nowhere'), evidence });
  assert.equal(some.verdict, 'partial');
  assert.match(some.reasons.join(''), /不等于错/);

  const none = judgeMemory({ memory: memoryRow('版本 9.9.9 已上线'), evidence });
  assert.equal(none.verdict, 'no-footprint');
  assert.match(none.reasons.join(''), /不等于错/);

  const noLiteral = judgeMemory({ memory: memoryRow('这件事已经收口了'), evidence });
  assert.equal(noLiteral.verdict, 'no-evidence');
  assert.match(noLiteral.reasons.join(''), /不是它错/);

  const noSource = judgeMemory({ memory: memoryRow('版本 0.73.1'), evidence: '' });
  assert.equal(noSource.verdict, 'no-evidence');
});

test('证据摘录：挑命中最多的那句原话，给 80 字以内', () => {
  const snippets = [
    { at: AT, text: '无关的一句话' },
    { at: AT, text: '我把 0.73.1 装上了，路径是 C:\\Temp，跑通了' },
  ];
  const judged = judgeMemory({ memory: memoryRow('0.73.1 装在 C:\\Temp'), evidence: snippets.map((s) => s.text).join('\n'), snippets });
  assert.equal(judged.quotes.length, 1);
  assert.match(judged.quotes[0], /0\.73\.1/);
  assert.ok(judged.quotes[0].length <= 80);
});

test('会话 id 两种形态都认（踩过：只认自己的形状，漏抓裸 id）', () => {
  assert.equal(normalizeSessionId('session-ABC-1'), normalizeSessionId('abc-1'));
  assert.equal(normalizeSessionId(' session-x '), 'x');
});

async function makeLogRoot({ sessionId, rows }) {
  const root = await mkdtemp(join(tmpdir(), 'loom-verify-src-'));
  const dir = join(root, 'slug-one', sessionId);
  await mkdir(dir, { recursive: true });
  const lines = rows.map((row) => JSON.stringify(row)).join('\n');
  const half = Math.ceil(lines.length / 2);
  const frames = Buffer.concat([
    zstdCompressSync(Buffer.from(lines.slice(0, half), 'utf8')),
    zstdCompressSync(Buffer.from(lines.slice(half), 'utf8')),
  ]);
  await writeFile(join(dir, 'session.v4.jsonl.zstd'), frames);
  return root;
}

test('端到端：工具结果里有的找得到；只出现在我自己话里的找不到', async () => {
  const root = await makeLogRoot({
    sessionId: 'session-abc',
    rows: [
      userRow('把插件装到这台机器上'),
      assistantRow('我决定用 0.99.9 这个版本，路径放在 D:\\fake'),
      toolResultRow('安装完成：版本 0.73.1，路径 C:\\Users\\Administrator\\.dsh'),
    ],
  });
  try {
    const result = verifySession({
      memories: [
        memoryRow('版本 0.73.1，装在 C:\\Users\\Administrator\\.dsh', { id: 'hit', sessionId: 'abc' }),
        memoryRow('版本 0.99.9，路径 D:\\fake', { id: 'self-talk', sessionId: 'abc' }),
      ],
      root,
      sessionId: 'abc',
    });
    assert.equal(result.checked, 2);
    const byId = new Map(result.rows.map((row) => [row.memoryId, row]));
    assert.equal(byId.get('hit').verdict, 'footprinted');
    // 关键的一条：只在我自己嘴里出现过的东西，不算有出处
    assert.notEqual(byId.get('self-talk').verdict, 'footprinted');
    assert.equal(result.source.found, true);
    assert.equal(result.source.toolResults, 1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('全库跑：按会话分组、只读一次日志、读不到的会话单列 no-evidence', async () => {
  const root = await makeLogRoot({
    sessionId: 'session-abc',
    rows: [toolResultRow('当前版本 0.73.1')],
  });
  try {
    const report = verifyAll({
      memories: [
        memoryRow('版本 0.73.1', { id: 'a', sessionId: 'abc' }),
        memoryRow('版本 9.9.9', { id: 'b', sessionId: 'abc' }),
        memoryRow('版本 9.9.9', { id: 'c', sessionId: 'ghost' }),
      ],
      root,
    });
    assert.equal(report.total, 3);
    assert.equal(report.counts.footprinted, 1);
    assert.equal(report.counts['no-footprint'], 1);
    assert.equal(report.counts['no-evidence'], 1);
    assert.equal(report.sessions.length, 2);
    assert.equal(report.sessions.find((item) => item.sessionId === 'ghost').found, false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
