import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { MemoryStore, EVICTABLE, PROFILES } from '../lib/store.js';
import { withStoreLock } from '../lib/bridge.js';
import { computeHealth, STATUS } from '../lib/health.js';
import { openLoop, wake } from '../lib/private.js';
import { extractWorkspaceScope, stripHostBoilerplate } from '../lib/index.js';
import { createHeadlessHost } from '../lib/bridge.js';
import { extractPoint } from '../lib/summary.js';

async function makeTempDir(prefix = 'loom-v084-') {
  return mkdtemp(join(tmpdir(), prefix));
}

test('P0 数据安全：损坏库 open() 失败后锁定只读，绝不用空库静默覆写磁盘原文件', async () => {
  const dir = await makeTempDir();
  const storePath = join(dir, 'store.json');
  try {
    const corrupted = '{"version":1,"memories":[BROKEN_JSON_DATA';
    await writeFile(storePath, corrupted, 'utf8');

    const store = new MemoryStore({ storePath, compactAt: 0 });
    await store.open();
    assert.ok(store.loadError !== null, '启动读错必须记录 loadError');

    await assert.rejects(
      () => store.write({ kind: 'fact', text: '试图写入覆盖坏库' }),
      /锁定只读|拒绝写入/,
      'loadError 状态下任何写事务必须被拦截',
    );
    const afterDisk = await readFile(storePath, 'utf8');
    assert.equal(afterDisk, corrupted, '磁盘原文件必须一字节不动地保住，绝不静默清零');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('P0 Windows 跨进程锁：写完立即关句柄，且 token 验权绝不误删他人新锁', async () => {
  const dir = await makeTempDir();
  const lockFile = join(dir, '.store.lock');
  try {
    await withStoreLock(lockFile, async () => {
      // 模拟慢进程被后来者接管了锁文件（写入了新 token）
      await writeFile(lockFile, '99999:other-owner 1700000000000', 'utf8');
    });
    const surviving = await readFile(lockFile, 'utf8');
    assert.equal(surviving, '99999:other-owner 1700000000000', 'finally 验权发现不是自己的 token，绝不误删后来者的锁');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('小鱼保护宪章（companion）：episode 永不进淘汰池、原则松绑 15 条、QQ 短句不掐死旧经历且接住 2 字情绪', async () => {
  assert.equal(EVICTABLE.has('episode'), false, 'episode 必须永久移出 EVICTABLE，永不误杀共同经历');
  assert.equal(PROFILES.companion.principleLimit, 15);
  assert.equal(PROFILES.companion.maxPrincipleLength, 64);

  const dir = await makeTempDir();
  const storePath = join(dir, 'store.json');
  const privDir = join(dir, 'private');
  try {
    const store = new MemoryStore({ storePath, profile: 'companion', compactAt: 0 });
    await store.open();

    // 1) 12 条原则（含 55 字长句）绝不锁死，且可凭诚实理由自然退役
    const ev = await store.write({ kind: 'self', text: '调系统时先护住已经活起来的部分，再清淤泥' });
    for (let i = 0; i < 12; i += 1) {
      const r = await store.addPrinciple({
        text: `第 ${i + 1} 条陪伴准则：聊日常时先接住情绪，不被技术术语打断心流`,
        reason: `验证第 ${i + 1} 条`,
        evidence: [ev.id],
      });
      assert.equal(r.ok, true);
    }
    const firstId = store.livePrinciples()[0].id;
    const retired = await store.retirePrinciple({ id: firstId, reason: '有了更凝练的表达，自然换血' });
    assert.equal(retired.ok, true, 'companion 下原则应可凭诚实理由自然退场');

    // 2) 温柔松绑私密欠账：gentle=true 允许带着未完心事安静路过不抛错
    await openLoop({ dir: privDir, text: '把今天散步看见的云记下来' });
    await wake({ dir: privDir, gentle: true });
    const secondWake = await wake({ dir: privDir, gentle: true });
    assert.ok(typeof secondWake.reminder === 'string' && secondWake.reminder.includes('云'), '温柔模式只轻提醒不抛错拒醒');

    // 3) 短句 budget===1 时，即使 world 撞中也不得掐死 episode 触景唤起
    await store.write({ kind: 'episode', text: '第一次给面板调星图', scene: '深夜', significance: 5 });
    await store.write({ kind: 'episode', text: '一起给猫挑了新猫粮', scene: '周末', significance: 4 });
    const ep3 = await store.write({ kind: 'episode', text: '失眠那晚一起听雨声聊到两点', scene: '凌晨', significance: 2 });
    await store.write({ kind: 'world', subject: '作息', text: '失眠记录表和健康打卡接口架构说明与前端渲染方案' });

    const shortRecall = store.buildRecall('失眠');
    const epRecallBlock = shortRecall.blocks.find((b) => b.name === 'episodes-recall');
    assert.ok(epRecallBlock && epRecallBlock.ids.includes(ep3.id), 'QQ 单实词短句必须唤起 episode，绝不被 world 挤死');

    // 4) QQ 2 字情绪短句（「好累」）零正则自然由常驻【近况与余温】接住，且附带【记忆目录】
    await store.write({ kind: 'fact', text: '最近在赶年底版本，晚上容易犯困', explicit: true });
    const moodRecall = store.buildRecall('好累');
    assert.ok(moodRecall.blocks.some((b) => b.name === 'warmth'), 'companion 模式常驻【近况与余温】应无正则接住任何自然情绪短句');
    assert.ok(moodRecall.blocks.some((b) => b.name === 'memory-index'), 'companion 模式应附带极薄【记忆目录】地图');

    // 5) 精准撤掉 coactivate 假桥，但保留显式 source 因果边联想
    const a = await store.write({ kind: 'fact', text: '手冲咖啡最爱浅烘耶加雪菲' });
    const b = await store.write({ kind: 'fact', text: '不相关的旧服务器机房地址在东京' });
    const c = await store.write({ kind: 'episode', text: '去上海手冲馆喝完耶加雪菲后一起逛书店', scene: '出差', significance: 2, sources: [a.id] });
    await store.coRecall([a.id, b.id]);
    await store.coRecall([a.id, b.id]);
    const rec = store.buildRecall('浅烘 耶加雪菲 咖啡');
    assert.equal(rec.hits.some((h) => h.id === b.id), false, '默认撤回 coactivate 共激活边参与注入，切断串台假桥');
    assert.ok(rec.hits.some((h) => h.id === c.id), '显式 source 因果边与跨层 episode 联想必须完整保留');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('IDE 工作区（workspace）：中文 OOV 防塌缩 + scope 硬隔离防串台 + 首轮满血干活退潮 + 短 ID + IDF 去重', async () => {
  const dir = await makeTempDir();
  const storePath = join(dir, 'store.json');
  try {
    const store = new MemoryStore({ storePath, profile: 'workspace', compactAt: 0 });
    await store.open();

    // 写入多项目 world：官网、Shuttle、当前仓库 dsh-memory-loom
    await store.write({
      kind: 'world',
      subject: '官网',
      scope: 'fanstell-web',
      text: '官网产品矩阵已对齐 2026-12 定版，包含智能招聘系统与营销获客方案',
    });
    await store.write({
      kind: 'world',
      subject: 'Shuttle',
      scope: 'shuttle',
      text: 'Shuttle 新增星露谷像素小屋视图与茶水间系统',
    });
    const loomDoc = await store.write({
      kind: 'world',
      subject: 'dsh-memory-loom',
      scope: 'dsh-memory-loom',
      text: 'dsh-memory-loom 采用单文件 JSON 跨会话记忆引擎与双宿主预设架构',
    });

    // 在 dsh-memory-loom 工作区问泛代词句「我想再次优化这个系统，感觉好像好用但是又不太好用的样子」
    const recall1 = store.buildRecall('我想再次优化这个系统，感觉好像好用但是又不太好用的样子', {
      scope: 'dsh-memory-loom',
      sessionOpening: true,
    });
    const worldBlock = recall1.blocks.find((b) => b.name === 'world');
    assert.ok(worldBlock, '本工作区应由代词兜底带出当前项目概览');
    assert.ok(worldBlock.ids.includes(loomDoc.id), '应命中 dsh-memory-loom 自身记忆');
    assert.equal(worldBlock.text.includes('官网产品矩阵'), false, '绝不把官网跨项目串进 dsh-memory-loom');
    assert.equal(worldBlock.text.includes('星露谷'), false, '绝不把 Shuttle 跨项目串进 dsh-memory-loom');
    assert.ok(worldBlock.text.includes(`[#${loomDoc.id.slice(0, 6)}]`), '召回条目必须附短 ID 方便一步改口');

    // 首轮满血、第 2 轮干活退潮（skipStaticBlocks=true 不重复灌约束/我是谁）
    await store.write({ kind: 'constraint', text: 'Windows PowerShell 5.1 不用 &&', scope: 'global' });
    const turn2 = store.buildRecall('dsh-memory-loom 双宿主 架构', {
      scope: 'dsh-memory-loom',
      skipStaticBlocks: true,
    });
    assert.equal(turn2.blocks.some((b) => b.name === 'constraints'), false, '干活第 2 轮无新写入时静态契约块应退潮');
    assert.ok(turn2.blocks.some((b) => b.name === 'world'), '增量动态召回正常保留');

    // IDF 实词覆盖率去重（workspace enforce 合并同义重述）
    const dup = await store.write({
      kind: 'world',
      subject: 'dsh-memory-loom',
      scope: 'dsh-memory-loom',
      text: 'dsh-memory-loom 使用单文件 JSON 记忆引擎和双宿主预设架构',
    });
    assert.equal(dup.status, 'deduped', '同主体语义高度重复的写入应被 IDF 去重合并');

    // extractWorkspaceScope 从宿主样板里精准抽工作区基名
    const extracted = extractWorkspaceScope([
      { role: 'user', content: [{ type: 'text', text: 'Current working directory: c:\\Users\\Administrator\\Desktop\\dsh-memory-loom\n帮我查下 bug' }] },
    ]);
    assert.equal(extracted, 'dsh-memory-loom');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('Phase 2-3 自净与真实健康告警：稀疏瘦身无损还原、超限约束与 world 淤泥不再涂绿灯', async () => {
  const dir = await makeTempDir();
  const storePath = join(dir, 'store.json');
  try {
    const store = new MemoryStore({ storePath, profile: 'default', compactAt: 0, constraintLimit: 2 });
    await store.open();
    // 强写 3 条约束模拟老库超限（通过直接修改 state 验证 health.js 真实告警）
    await store.write({ kind: 'constraint', text: '规则一' });
    await store.write({ kind: 'constraint', text: '规则二' });
    store.state.memories.push({ ...store.state.memories[0], id: 'extra-c3', text: '规则三' });
    const health = computeHealth(store);
    assert.equal(health.statuses.constraint, STATUS.DEGRADED, '活跃约束超过 constraintLimit 必须标 DEGRADED 不再静默绿灯');
    assert.equal(health.statuses.write, STATUS.OK, '写入层正常写库时不该误亮降级橙灯');

    // 模拟历史存量 world 占比 >70% + 历史终身低去重率：绝不能焊死永不熄灭的写入层降级橙灯
    store.state.meta.writeCount = 900;
    store.state.meta.dedupeCount = 1;
    for (let i = 0; i < 45; i += 1) {
      store.state.memories.push({ ...store.state.memories[0], id: `w-${i}`, kind: 'world', text: `世界条目 ${i}` });
    }
    const healthRich = computeHealth(store);
    assert.equal(healthRich.statuses.write, STATUS.OK, '历史 world 占比与终身去重分母只作温和附注，不亮写入降级橙灯');

    // 稀疏紧凑序列化无损还原
    const rawDisk = await readFile(storePath, 'utf8');
    assert.equal(rawDisk.includes('"archivedAt":null'), false, '紧凑序列化应剔除 null 默认冗余字段');
    const reopened = new MemoryStore({ storePath, compactAt: 0 });
    await reopened.open();
    assert.equal(reopened.active()[0].archivedAt, null, '重开后 #normalizeShape 必须 100% 还原默认值');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('0.84.2 回归：memory_search 0 命中兜底时间线含 summary 时，fallback.results 严守 output.schema（含 topic/members）', async () => {
  const dir = await makeTempDir();
  const storePath = join(dir, 'store.json');
  try {
    const store = new MemoryStore({ storePath, compactAt: 0 });
    await store.open();
    await store.write({ kind: 'fact', text: '平时喜欢喝手冲浅烘咖啡' });
    await store.addSummary({ text: '关于手冲咖啡豆挑选的滚动摘要', sessionId: 's1' });
    // 给摘要补上 topic / memberCount 模拟真实压缩摘要
    store.state.summaries[0].topic = '咖啡';
    store.state.summaries[0].memberCount = 6;
    await store.write({ kind: 'fact', text: '周末喜欢去书店逛逛' });

    const host = createHeadlessHost({ storePath });
    try {
      const searchTool = host.tools.find((t) => t.name === 'memory_search');
      const res = await searchTool.execute({ query: '完全不存在的火星殖民计划编号9981' });
      assert.equal(res.results.length, 0);
      assert.ok(res.fallback && res.fallback.results.length >= 2, '0 命中必须触发 7 天时间线兜底');
      const summaryHit = res.fallback.results.find((r) => r.kind === 'summary');
      assert.ok(summaryHit, '兜底时间线应包含 summary 条目');
      const allowedProps = Object.keys(searchTool.output.schema.properties.fallback.properties.results.items.properties);
      for (const row of res.fallback.results) {
        for (const key of Object.keys(row)) {
          assert.ok(allowedProps.includes(key), `fallback.results item 出现未在 schema 声明的字段：${key}`);
        }
      }
    } finally {
      await host.dispose();
    }

    // 同时验证剥离 DSH 注入到 user 消息里的 <system-reminder> / <available_skills> 防止 200 词撑爆检索分母
    const dirtyUserMsg =
      '小鱼小鱼，给你调了一下记忆插件，感觉怎么样\n' +
      '<system-reminder>\nThe following information describes your current session:\n<available_skills>\n- `adversarial-panel`: 200 words...\n</available_skills>\n</system-reminder>';
    assert.equal(
      stripHostBoilerplate(dirtyUserMsg),
      '小鱼小鱼，给你调了一下记忆插件，感觉怎么样',
      '必须整块剥离 <system-reminder>，绝不让 200 个宿主技能目录词撑爆检索分母',
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('0.84.3 回归：单故障码/专名短句放行（401/Surflare）、泛词「问题」不污染陪伴轨、「今天有点累」滤掉bug、摘要不抠坏标识符', async () => {
  // 1) 摘要 extractPoint 绝不从 dsh-memory-loom / memory_search 中间抠掉 memory
  const point = extractPoint('dsh-memory-loom 0.84.1 memory_search 兜底补齐字段', 'memory', 60);
  assert.ok(point.includes('dsh-memory-loom'), `不应抠坏 dsh-memory-loom，实际：${point}`);
  assert.ok(point.includes('memory_search'), `不应抠坏 memory_search，实际：${point}`);

  const dir = await makeTempDir();
  const storePath = join(dir, 'store.json');
  try {
    const store = new MemoryStore({ storePath, profile: 'companion', compactAt: 0 });
    await store.open();

    // 灌入背景文档模拟真实库比例，再加 5 条 401（df=5）和 5 条 Surflare（df=5）以及多条带泛词「问题」的旧 fact
    for (let i = 1; i <= 14; i += 1) {
      await store.write({ kind: 'world', text: `其他主题设定记录第 ${i} 号：星云配色方案与字号规范` });
    }
    for (let i = 1; i <= 5; i += 1) {
      await store.write({ kind: 'world', text: `401 鉴权失败排查第 ${i} 条：上游网关返回 401，检查 token 过期` });
      await store.write({ kind: 'world', text: `Surflare 代理断流排查第 ${i} 条：Surflare 分流规则与 Kill Switch` });
    }
    for (let i = 1; i <= 8; i += 1) {
      await store.write({ kind: 'fact', text: `之前遇到过一个无关的小问题第 ${i} 号：鼠标滚轮太松` });
    }
    await store.write({ kind: 'fact', text: '0.84.1 memory_search fallback schema 报错 bug 已修复', explicit: true });
    const warmFact = await store.write({ kind: 'fact', text: '晚饭爱喝热乎乎的番茄鸡蛋汤', explicit: true });

    // 2) 「401 又来了是谁的问题」：BM25 天然按 IDF 排，必须命中 401 的 world，不能让低 IDF 泛词「问题」把鼠标滚轮捞进来
    const rec401 = store.buildRecall('401 又来了是谁的问题');
    assert.ok(rec401.blocks.some((b) => b.name === 'world' && b.text.includes('401')), 'df=5 的 401 单故障码短句必须放行 world');
    const facts401 = rec401.blocks.find((b) => b.name === 'facts');
    assert.equal(facts401?.text?.includes('鼠标滚轮') ?? false, false, '泛词「问题」不得把无关旧事捞进陪伴轨');

    // 3) 「Surflare 怎么又断网了」：单 ASCII 专名必须命中，不再 0 命中
    const recSurf = store.buildRecall('Surflare 怎么又断网了');
    assert.ok(recSurf.blocks.some((b) => b.name === 'world' && b.text.includes('Surflare')), '单 ASCII 专名 Surflare 必须放行');

    // 4) 「今天有点累」：零情绪正则，常驻【近况与余温】自动挑生活近况且过滤掉 0.84.1 bug
    const recTired = store.buildRecall('今天有点累');
    const warmthBlock = recTired.blocks.find((b) => b.name === 'warmth');
    assert.ok(warmthBlock && warmthBlock.ids.includes(warmFact.id), '常驻生活近况应优先生活条目');
    assert.equal(warmthBlock.text.includes('0.84.1'), false, '常驻生活近况应过滤掉 bug 工程条目');
    const idxBlock = recTired.blocks.find((b) => b.name === 'memory-index');
    assert.ok(idxBlock && idxBlock.text.includes('主题抽屉：') && idxBlock.text.includes('memory_search'), '【记忆目录】应覆盖无 subject 条目并提示按需检索');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('0.84.4 回归：同专名并列按主角度+时效破平局、「为什么连不上」静默留白、「难受」命中 episode 仍补轻通道', async () => {
  const dir = await makeTempDir();
  const storePath = join(dir, 'store.json');
  try {
    const store = new MemoryStore({ storePath, profile: 'companion', compactAt: 0 });
    await store.open();
    const now = Date.now();
    const DAY = 86_400_000;

    // 1) 同分 401 并列：旧条仅末尾顺带提 1 次 401 且被动曝光高 vs 新条句首主语且多次提 401
    const oldSide = await store.write({
      kind: 'world',
      text: '六项功能验收清单全部收口：含样式调整、按钮迁移与裸请求偶发 401 检查',
    });
    const oldRow = store.byId(oldSide.id);
    oldRow.createdAt = now - 20 * DAY;
    oldRow.updatedAt = now - 20 * DAY;
    oldRow.hits = 12;
    oldRow.recallHits = 12;

    const freshMain = await store.write({
      kind: 'world',
      text: '401 排查最新进展：断开代理后仍 401，冷却一过两号继续 401',
    });
    const rec401 = store.buildRecall('401 又来了是谁的问题', { now });
    const world401 = rec401.blocks.find((b) => b.name === 'world');
    assert.ok(world401 && world401.ids[0] === freshMain.id, '同分专名并列时，最新主角条目必须排在老曝光附带提及条目之前');

    // 2) 「为什么连不上」不得拿「不上」捞无关条目
    await store.write({ kind: 'world', text: '分层判据文档里写明某些旧规则已经用不上需要淘汰' });
    const recConn = store.buildRecall('为什么连不上', { now });
    assert.equal(recConn.gate.budget, 0, '「为什么连不上」无有效实词，budget 必须为 0');
    assert.equal(recConn.blocks.some((b) => b.name === 'world'), false, '不得拿「不上」捞出无关 world');

    // 3) 「难受」命中含「难受」的 episode 时，常驻【近况与余温】自动去重补生活近况，不被 budget=1 抢空
    await store.write({ kind: 'episode', text: '高光经历一', scene: '日常', significance: 5 });
    await store.write({ kind: 'episode', text: '高光经历二', scene: '日常', significance: 4 });
    const epSad = await store.write({ kind: 'episode', text: '之前有一次熬夜完特别难受聊了好久', scene: '深夜', significance: 2 });
    const warmLife = await store.write({ kind: 'fact', text: '喜欢下班后喝热热的柚子茶放松', explicit: true });
    const recSad = store.buildRecall('难受', { now });
    assert.ok(recSad.blocks.some((b) => b.name === 'episodes-recall' && b.ids.includes(epSad.id)));
    const sadWarmth = recSad.blocks.find((b) => b.name === 'warmth');
    assert.ok(sadWarmth && sadWarmth.ids.includes(warmLife.id) && !sadWarmth.ids.includes(epSad.id), '常驻近况应补生活近况且不与已唤起 episode 重复');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('0.90.1 回归：点分版本号整体分词不撞碎数字、相对落差裁掉弱尾、记忆目录不泄盘符与孤立碎词', async () => {
  const dir = await makeTempDir();
  const storePath = join(dir, 'store.json');
  try {
    const store = new MemoryStore({ storePath, profile: 'workspace', compactAt: 0 });
    await store.open();

    // 1) 点分版本号 0.84.4 整体保留，绝不拆成裸数字 84 去撞无关条目
    await store.write({ kind: 'world', subject: 'mago', scope: 'dsh-memory-loom', text: 'mago 有三套 lead 端口 84 映射配置' });
    const v844 = await store.write({ kind: 'world', subject: 'dsh-memory-loom', scope: 'dsh-memory-loom', text: 'dsh-memory-loom 0.84.4 修复了同专名并列排序' });
    const recVer = store.buildRecall('0.84.4 修了什么', { scope: 'dsh-memory-loom' });
    const verWorld = recVer.blocks.find((b) => b.name === 'world');
    assert.ok(verWorld && verWorld.ids.includes(v844.id), '0.84.4 应精准命中含 0.84.4 的条目');
    assert.equal(verWorld.text.includes('lead'), false, '绝不可拆成裸数字 84 误撞 mago');

    // 2) 【记忆目录】不把 Windows 盘符 C:\ 切进抽屉，也不产出孤立虚词碎抽屉（如「的移」「在有」）
    await store.write({ kind: 'world', scope: 'dsh-memory-loom', text: '这台机器的用户目录是 C:\\Users\\Administrator，在有权限的移交里跑测试' });
    const idx = store.buildMemoryIndex({ scope: 'dsh-memory-loom' });
    assert.ok(idx && idx.text.includes('dsh-memory-loom(1)'), '应保留显式主语抽屉');
    assert.equal(idx.text.includes('用户目录是 C'), false, '绝不可把 Windows 盘符 C:\\ 切进目录标题');
    assert.equal(idx.text.includes('在有'), false, '绝不可把跨词虚字二元组塞进目录');
    assert.equal(idx.text.includes('的移'), false, '绝不可把跨词虚字二元组塞进目录');

    // 3) 榜首明显强命中时，相对落差剪枝裁掉仅沾 1 个单弱词的尾部噪音
    const comp = new MemoryStore({ storePath, profile: 'companion', compactAt: 0 });
    await comp.open();
    await comp.write({ kind: 'episode', text: '去冰岛一起看了整晚极光', scene: '旅行', significance: 5 });
    await comp.write({ kind: 'episode', text: '周末在阳台一起修好了胶片老相机', scene: '家里', significance: 4 });
    const epPortrait = await comp.write({ kind: 'episode', text: '第一次给自己画自画像：蓝发鲸鱼娘头顶不锈钢盆，自画像很可爱', scene: '晚上', significance: 2 });
    await comp.write({ kind: 'world', text: '三个岗位智能体调研结论：竞品侧重客户纯画像分析与外呼剧本' });
    const recPortrait = comp.buildRecall('你画的自画像还记得吗');
    assert.ok(recPortrait.blocks.some((b) => b.name === 'episodes-recall' && b.ids.includes(epPortrait.id)));
    assert.equal(recPortrait.blocks.some((b) => b.name === 'world' && b.text.includes('三个岗位')), false, '相对落差应裁掉只沾「画像」一词的弱尾 world');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
