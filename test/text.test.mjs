import { test } from 'node:test';
import assert from 'node:assert/strict';

import { classifyDecision, classifyExplicit, describeAge } from '../lib/text.js';

test('取舍分类：定稿/否决口吻才记，临时微调不记', () => {
  assert.deepEqual(classifyDecision('改成侧栏入口'), { kind: 'fact', text: '改成侧栏入口' });
  assert.deepEqual(classifyDecision('就要这版，定稿'), { kind: 'fact', text: '就要这版，定稿' });
  assert.deepEqual(classifyDecision('不要用 PowerShell 回写文件'), { kind: 'constraint', text: '不要用 PowerShell 回写文件' });
  assert.deepEqual(classifyDecision('以后都别用玻璃拟态'), { kind: 'constraint', text: '以后都别用玻璃拟态' });
  // 临时微调不记
  assert.equal(classifyDecision('再大一点'), null);
  assert.equal(classifyDecision('先这样试试'), null);
  assert.equal(classifyDecision('今天天气不错'), null);
  // 太长的不记（防止把整段对话塞进来）
  assert.equal(classifyDecision('改'.repeat(100)), null);
  // 「记住…」走显式通道，不会重复
  assert.equal(classifyExplicit('记住：我不吃辣').explicit, true);
});

test('长期约定里的「立刻/马上」不该把它降成一次性提醒', () => {
  assert.equal(classifyExplicit('记住以后收到消息必须立刻回复').kind, 'constraint', '「以后」已经是长期口径，里面的「立刻」不该把整句判成一次性');
  assert.equal(classifyExplicit('记住今后必须马上回滚').kind, 'constraint');
  // 真的一次性仍不算长期约束
  assert.equal(classifyExplicit('别忘了今晚不能喝咖啡').kind, 'fact');
});

test('定稿口吻压过「这次」：明确的定稿不该被临时措辞吞掉', () => {
  assert.deepEqual(classifyDecision('这次就用这个方案，定稿'), { kind: 'fact', text: '这次就用这个方案，定稿' });
  // 没有定稿词的「这次…」仍然只是临时微调
  assert.equal(classifyDecision('这次先这样'), null);
});

test('时距的边界：不出现「约 12 个月前」「约 23 个月」这种说法', () => {
  const day = 86_400_000;
  const now = Date.now();
  assert.equal(describeAge(now - 350 * day, now), '约 11 个月前');
  assert.equal(describeAge(now - 360 * day, now), '约 11 个月前');
  assert.equal(describeAge(now - 400 * day, now).startsWith('约 1 年前'), true);
});
