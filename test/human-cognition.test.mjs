import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { MemoryStore, buildContractBlocks, loopsBlockOf, renderSelfForContract, weightOf } from '../lib/store.js';
import { buildCorpus, coverageScore } from '../lib/rank.js';
import { analyzeGrowth, contractCost, growthCurve } from '../lib/growth.js';
import { computeHealth } from '../lib/health.js';
import { apply, appendDiagLine, describeElapsedGap, needsRecallContext, renderInjection, runOffStageReflection, stripHostBoilerplate } from '../lib/index.js';
import { appendNote, defaultPrivateDir, openLoop, closeLoop, readNote, recentNotes, statusLoop, wake } from '../lib/private.js';
import { classifyExplicit, classifyDecision, describeAge } from '../lib/text.js';

const DAY = 86_400_000;

async function makeTempStore(overrides = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'loom-human-'));
  const file = join(dir, 'store.json');
  const store = new MemoryStore({ storePath: file, ...overrides });
  await store.open();
  return {
    dir,
    file,
    store,
    cleanup: () => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 60 }),
  };
}

function makeHostCtx(llm = null) {
  const tools = [];
  const sections = [];
  const listeners = [];
  const routes = [];
  const disposers = [];
  const ctx = {
    llm,
    tools: {
      register(def) {
        tools.push(def);
        return () => {};
      },
    },
    systemPrompt: {
      section(sec) {
        sections.push(sec);
        return () => {};
      },
    },
    effect(fn) {
      const cleanup = fn();
      if (typeof cleanup === 'function') disposers.push(cleanup);
      return () => {};
    },
    get(serviceName) {
      if (serviceName === 'webServer') {
        return {
          register(route) {
            routes.push(route);
            return () => {};
          },
        };
      }
      return undefined;
    },
    inject(deps, callback) {
      if (Array.isArray(deps) && deps.includes('llm') && llm !== null) {
        const stop = callback({ llm });
        if (typeof stop === 'function') disposers.push(stop);
      }
    },
    on(event, handler) {
      listeners.push({ event, handler });
    },
    logger: { info() {}, warn() {} },
  };
  return {
    ctx,
    tools,
    sections,
    listeners,
    routes,
    dispose: async () => {
      for (const stop of disposers) await stop();
    },
  };
}

test('双向领域别名：英文搜中文、中文搜英文都能命中，且不改写原文', async () => {
  const { store, cleanup } = await makeTempStore();
  try {
    const zhDoc = await store.write({ kind: 'world', text: '三维星图的帧率低于四十五时自动降档' });
    const enDoc = await store.write({ kind: 'world', text: 'memory_restore handles archive recovery' });

    const byEn = store.search('fps 掉帧怎么处理');
    assert.ok(byEn.some((hit) => hit.id === zhDoc.id), '英文 fps 应能反向扩展命中中文「帧率」');
    assert.equal(store.byId(zhDoc.id).text, '三维星图的帧率低于四十五时自动降档', '文档原文不得被改写');

    const byZh = store.search('归档怎么恢复');
    assert.ok(byZh.some((hit) => hit.id === enDoc.id), '中文「归档/恢复」应能正向扩展命中英文');
  } finally {
    await cleanup();
  }
});

test('饱和词保底召回：核心词全饱和时保留信息量最高的一枚，纯寒暄仍为 0 预算', async () => {
  const { store, cleanup } = await makeTempStore();
  try {
    for (let i = 0; i < 6; i += 1) {
      await store.write({ kind: 'world', text: `星图面板管线细节记录 ${i}：透明画布合成` });
    }
    for (let i = 0; i < 6; i += 1) {
      await store.write({ kind: 'fact', text: `构建脚本细节记录 ${i}：离线校验门禁` });
    }
    // 12 条语料里「星图」「面板」都在 6 条中出现（df/N = 0.5 > 0.25 饱和线）
    const recall = store.buildRecall('星图面板');
    assert.equal(recall.gate.budget, 1, '真实领域词全饱和时应给 1 条指路预算，而不是一刀切归零');
    assert.ok(recall.blocks.some((block) => block.name === 'world'), '应能召回最匹配的那条星图设定');

    const chitchat = store.buildRecall('你好，现在几点了');
    assert.equal(chitchat.gate.budget, 0, '纯寒暄与时间词依然保持 0 预算');
  } finally {
    await cleanup();
  }
});

test('私人记录隔离与原子落盘：跟随 storePath 隔离，且无残留临时文件', async () => {
  const { dir, file, cleanup } = await makeTempStore();
  try {
    const privDir = defaultPrivateDir({ storePath: file });
    assert.equal(privDir, join(dir, 'private'), '指定 storePath 时私人目录应落在同级 private 下');

    await openLoop({ dir: privDir, text: '散场后想弄明白为什么锚词总落空' });
    const woke = await wake({ dir: privDir });
    assert.equal(woke.wakes, 1);
    await closeLoop({ dir: privDir, reason: '已经换用因果引用信号了' });

    const files = await readdir(privDir);
    assert.equal(files.some((name) => name.endsWith('.tmp')), false, '原子替换后不该残留 .tmp 文件');
  } finally {
    await cleanup();
  }
});

test('常驻契约块条数硬闸门与棘轮：第 13 条短约束/新槽位拒写，覆盖或 supersedes 放行', async () => {
  const { store, cleanup } = await makeTempStore({ constraintLimit: 3, slotLimit: 2 });
  try {
    const c1 = await store.write({ kind: 'constraint', text: '禁令一：别动编码' });
    await store.write({ kind: 'constraint', text: '禁令二：别写全局' });
    await store.write({ kind: 'constraint', text: '禁令三：别吞异常' });

    const c4 = await store.write({ kind: 'constraint', text: '禁令四：短句但超条数' });
    assert.equal(c4.status, 'rejected', '超出 constraintLimit 时必须在写入期拒写，不许读时静默截断');

    const replaced = await store.write({
      kind: 'constraint',
      text: '禁令一升级：严禁改文件编码与换行',
      supersedes: [c1.id],
    });
    assert.equal(replaced.status, 'created', '用 supersedes 等量替换旧约束应通过棘轮');

    await store.write({ kind: 'slot', entity: '项目', attr: '阶段', text: '打磨' });
    await store.write({ kind: 'slot', entity: '项目', attr: '分支', text: 'main' });
    const s3 = await store.write({ kind: 'slot', entity: '项目', attr: '负责人', text: '我' });
    assert.equal(s3.status, 'rejected', '超出 slotLimit 的新槽位必须拒写');

    const updatedSlot = await store.write({ kind: 'slot', entity: '项目', attr: '阶段', text: '收官' });
    assert.equal(updatedSlot.status, 'created', '覆盖已有实体·属性不增加条数，必须放行');
  } finally {
    await cleanup();
  }
});

test('预算已超时：同长度的改写必须放行，增长才拒（否则一句错话永远改不回来）', async () => {
  const { store, cleanup } = await makeTempStore();
  try {
    await store.write({ kind: 'slot', entity: 'dsh-memory-loom', attr: '当前版本', text: '0.77.0' });
    // 模拟「闸门上线前就超预算」的老库：把预算压到实测值以下（真实库 640/400 就是这么来的）
    store.cfg.slotBlockBudget = 2;
    const same = await store.write({ kind: 'slot', entity: 'dsh-memory-loom', attr: '当前版本', text: '0.78.0' });
    assert.equal(same.status, 'created', '持平改写不增加每轮开销，必须放行');
    const grow = await store.write({ kind: 'slot', entity: 'dsh-memory-loom', attr: '当前版本', text: '0.78.0-rc1' });
    assert.equal(grow.status, 'rejected', '越写越多才该拒');
  } finally {
    await cleanup();
  }
});

test('点名 supersedes 时，近重复也必须走改写而不是查重', async () => {
  const { store, cleanup } = await makeTempStore();
  try {
    const first = await store.write({
      kind: 'constraint',
      text: '面试题只交架构图、关键片段与测试思路，不交可运行实现；不接对方账号与真实数据',
    });
    const nextText = '面试题只交架构图、关键片段与测试思路，不交可运行实现；不接对方账号与真实数据，不连他们环境';
    const preview = store.previewWrite({
      kind: 'constraint',
      text: nextText,
      supersedes: [first.id],
    });
    assert.equal(preview.action, 'create', 'previewWrite 也必须识别点名 supersedes，不能和 write 各说一套');
    const second = await store.write({
      kind: 'constraint',
      text: nextText,
      supersedes: [first.id],
    });
    assert.equal(second.status, 'created', '点名取代时不许被查重吞成 deduped');
    assert.notEqual(store.byId(first.id).relaxedAt, null, '旧约束应被解除');
    assert.equal(
      store.active().filter((row) => row.kind === 'constraint' && row.relaxedAt == null).length,
      1,
      '库里只剩一条生效约束',
    );
  } finally {
    await cleanup();
  }
});

test('双通道称谓对齐查重：显式原话与第三人称转述自动去重，否定反例绝不误并', async () => {
  const { store, cleanup } = await makeTempStore();
  try {
    const first = await store.write({ kind: 'fact', text: '记住：我对花生过敏', explicit: true, source: 'explicit' });
    const second = await store.write({ kind: 'fact', text: '用户对花生过敏', source: 'tool' });
    assert.equal(second.status, 'deduped', '剥掉「记住：我」与「用户」外壳后应识别为同一事实');
    assert.equal(second.id, first.id);

    const negated = await store.write({ kind: 'fact', text: '用户不对花生过敏', source: 'tool' });
    assert.equal(negated.status, 'created', '极性相反时绝不能合并');
  } finally {
    await cleanup();
  }
});

test('主动压缩与回考：极性相反的反例保留在活跃集；外部改动后回考不丢写回且空壳摘要不进召回', async () => {
  const { store, file, cleanup } = await makeTempStore({ compactAt: 6, summaryMinMembers: 4, compactKeepRatio: 0 });
  try {
    for (let i = 0; i < 5; i += 1) {
      await store.write({ kind: 'fact', text: `构建缓存实测结论：默认开启增量编译缓存（第 ${i} 轮）` });
    }
    const exception = await store.write({ kind: 'fact', text: '构建缓存实测结论：不要默认开启增量编译缓存' });

    assert.ok(store.state.summaries.length >= 1, '同主题肯定结论应归纳成摘要');
    assert.equal(store.byId(exception.id).status, 'active', '高相似但极性相反的反例必须留在活跃集当例外');

    const summaryId = store.state.summaries[0].id;
    await store.rewriteSummary(summaryId, '完全无关的幻觉句子，不含任何语料稀有词。');

    // 模拟外部进程/手工微调了磁盘文件，触发下次 #mutate 里的 #syncFromDisk
    const onDisk = JSON.parse(await readFile(file, 'utf8'));
    onDisk.meta.externalTouch = 1;
    await writeFile(file, `${JSON.stringify(onDisk, null, 2)}  \n`, 'utf8');

    const rechecked = await store.recheckSummaryMembers(summaryId);
    assert.equal(rechecked.ok, true);
    assert.equal(rechecked.kept, 0, '无关摘要应把成员全数踢回活跃');
    assert.equal(store.state.summaries[0].memberCount, 0, '即使经历磁盘重载，summary.memberCount 也必须写回最新状态');

    const recall = store.buildRecall('构建缓存实测结论');
    assert.equal(recall.blocks.some((block) => block.name === 'summary'), false, '0 成员空壳摘要不得进入召回注入');
    assert.equal(
      store.search('构建缓存实测结论').some((hit) => hit.kind === 'summary'),
      false,
      '0 成员空壳摘要不得进入检索结果',
    );
  } finally {
    await cleanup();
  }
});

test('因果证据保护与反向摇晃：bornFrom/sources 豁免清理；底层记忆被推翻时摇晃原理并防 revisedCount 双计', async () => {
  const { store, cleanup } = await makeTempStore();
  try {
    const oldTime = Date.now() - 45 * DAY;
    const bedrock = await store.write({ kind: 'fact', text: '旧方案：统一使用轮询拉取状态' });
    const derived = await store.write({
      kind: 'world',
      text: '轮询间隔定在五秒以平衡功耗',
      sources: [bedrock.id],
    });
    const unreferenced = await store.write({ kind: 'fact', text: '随手记的一条孤立琐事' });
    store.byId(bedrock.id).createdAt = oldTime;
    store.byId(unreferenced.id).createdAt = oldTime;

    const unused = store.unusedCandidates();
    assert.equal(unused.some((row) => row.id === bedrock.id), false, '被活跃结论或原理引用的底层记忆豁免清理');
    assert.equal(unused.some((row) => row.id === unreferenced.id), true, '无引用的老旧零命中条目正常入选');

    const p = await store.addPrinciple({
      text: '状态同步优先靠短轮询兜底',
      reason: '由轮询实测得出的判断倾向',
      evidence: [bedrock.id],
    });

    // 第一步：写变化口吻但漏传 supersedes → 触发 change-hint，revisedCount 记为 1
    await store.write({ kind: 'fact', text: '不再统一使用轮询拉取状态了，改成事件推送' });
    assert.equal(store.byId(bedrock.id).revisedCount, 1);

    // 第二步：紧接着听劝补传 supersedes 正式推翻 bedrock → 消化前次记账，不重复加到 2，且摇晃依赖它的原理
    const overturn = await store.write({
      kind: 'fact',
      text: '状态同步全面改用 SSE 推送',
      supersedes: [bedrock.id],
    });
    assert.equal(store.byId(bedrock.id).revisedCount, 1, '同一次改口补传 supersedes 不应重复累加 revisedCount');
    assert.ok(
      overturn.notes.some((note) => note.includes('立论证据已变动') && note.includes(p.id)),
      '底层证据被推翻时必须在 notes 里点名提醒依赖它的生效原理',
    );

    const shakenRecall = store.buildRecall('');
    const narrativeBlock = shakenRecall.blocks.find((block) => block.name === 'narrative');
    assert.match(narrativeBlock.text, /立论证据已变动，拿不准时先收着/, '注入的自我块应如实反映证据动摇');
    assert.equal(store.selfNarrative().text, '状态同步优先靠短轮询兜底', 'selfNarrative 纯文本投影不被尾注污染');

    // 第三步：模型用 memory_self 记一次 broken 反证 → 动摇标记解除，转入认知谦逊尾注
    await store.recordPrincipleEvidence({
      id: p.id,
      result: 'broken',
      note: 'SSE 推送场景下短轮询反而浪费连接',
      memoryId: overturn.id,
    });
    const humbleRecall = store.buildRecall('');
    const humbleBlock = humbleRecall.blocks.find((block) => block.name === 'narrative');
    assert.match(humbleBlock.text, /曾看走眼 1 次，遇反例收着说/, '有反例记录的原理在注入时附带认知谦逊提示');
    assert.equal(contractCost(store.state, store.cfg).chars, shakenRecall.blocks.length > 0 ? contractCost(store.state, store.cfg).chars : 0);
    // 验证 buildRecall 空查询常驻块字数与 contractCost 逐字一致
    const recallConstChars = humbleRecall.blocks.reduce((sum, block) => sum + [...block.text].length, 0);
    assert.equal(contractCost(store.state, store.cfg).chars, recallConstChars, 'contractCost 必须与实际常驻注入逐字对齐');
    void derived;
  } finally {
    await cleanup();
  }
});

test('取舍归轴与成长内化：跨事件价值轴聚合、不进召回，且成长曲线保留历史人格开销', async () => {
  const { store, cleanup } = await makeTempStore();
  try {
    const baseNow = Date.now();
    const m1 = await store.write({ kind: 'fact', text: '早期架构记录一条' });
    store.byId(m1.id).createdAt = baseNow - 30 * DAY;

    await store.setCore({ text: '诚实比讨好重要', reason: '立下底线', source: 'panel' });
    store.state.self.core.lockedAt = baseNow - 28 * DAY;
    store.state.self.core.updatedAt = baseNow - 28 * DAY;
    store.state.self.oplog[0].ts = baseNow - 28 * DAY;

    const p1 = await store.addPrinciple({ text: '能删分支就不加开关', reason: '早期教训', evidence: [m1.id] });
    store.state.self.principles[0].born = baseNow - 25 * DAY;
    store.state.selfNarrative.current.at = baseNow - 25 * DAY;

    // 今天再加第二条原理，刷新 selfNarrative.current.at 到当下
    await store.addPrinciple({ text: '口径只写一处不抄两份', reason: '今天的新教训', evidence: [m1.id] });
    void p1;

    const curve = growthCurve(store.state, { now: baseNow, buckets: 4, bucketDays: 7, contract: store.cfg });
    assert.ok(curve.buckets.length >= 3);
    assert.ok(
      curve.buckets[1].contractChars >= [...'诚实比讨好重要'].length,
      '今天新增原理刷新 current.at 后，早期时间桶的契约字数不该断崖归零',
    );

    // 三次具体措辞完全不同、但共享同一抽象价值轴的两难取舍
    await store.write({
      kind: 'choice',
      text: '拒绝加兼容开关，直接统一格式',
      choiceA: '加配置开关保留两套',
      choiceB: '只留一套干净结构',
      choicePicked: 'b',
      choiceAxis: '灵活性／简洁性',
    });
    await store.write({
      kind: 'choice',
      text: '删掉冗余兜底分支',
      choiceA: '砍掉分支保持极简',
      choiceB: '多留一条兼容路径',
      choicePicked: 'a',
      choiceAxis: '简洁性 vs 灵活性',
    });
    await store.write({
      kind: 'choice',
      text: '配置项宁缺毋滥',
      choiceA: '开放十个旋钮',
      choiceB: '只留核心阈值',
      choicePicked: 'b',
      choiceAxis: '灵活性 / 简洁性',
    });

    const summary = store.choiceSummary();
    assert.equal(summary.length, 1, '同一抽象价值轴的不同写法应归并成一组');
    assert.equal(summary[0].total, 3);
    assert.equal(Math.max(summary[0].aCount, summary[0].bCount), 3, '三次都偏向简洁性，极性对齐后应为 3:0');

    const recall = store.buildRecall('简洁性 灵活性 配置开关');
    assert.equal(recall.blocks.some((block) => block.name === 'choice'), false, 'choice 严禁进入召回块');

    const report = analyzeGrowth(store.state, { now: baseNow, contract: store.cfg });
    assert.ok(report.internalize.count >= 1, '连续三次偏向同一极的价值轴应产出内化为原理的提案');
    assert.equal(report.internalize.candidates[0].type, 'choice-to-principle');

    const health = computeHealth(store);
    const summaryLayer = health.layers.find((layer) => layer.key === 'summary');
    assert.match(summaryLayer.detail, /同主题满/, '健康灯应反映按同主题冗余成簇的真实机制');
  } finally {
    await cleanup();
  }
});

test('类人召回四重质感：触景唤起旧经历、共激活顺藤摸瓜、改口留痕、久远模糊度与跨日话头', async () => {
  const { store, cleanup } = await makeTempStore({ coActivateInject: true });
  try {
    const now = Date.now();
    await store.write({ kind: 'episode', text: '第一次把面板挂进侧栏', scene: '桌面端', significance: 5 });
    await store.write({ kind: 'episode', text: '把星图调到六十帧', scene: '性能优化', significance: 4 });
    const ep3 = await store.write({
      kind: 'episode',
      text: '深夜一起排查玄学编码乱码直到凌晨三点',
      scene: '编码攻坚',
      significance: 2,
    });

    const oldFact = await store.write({ kind: 'fact', text: '部署脚本原先使用旧版手工上传' });
    const newFact = await store.write({
      kind: 'fact',
      text: '部署脚本改用自动化流水线发布',
      supersedes: [oldFact.id],
    });
    const linkedNeighbor = await store.write({ kind: 'fact', text: '生产机器位于新加坡可用区' });
    // 建立强共激活边（w >= 2）
    await store.coRecall([newFact.id, linkedNeighbor.id]);
    await store.coRecall([newFact.id, linkedNeighbor.id]);

    const ancient = await store.write({ kind: 'fact', text: '早年随口提过在学古典吉他' });
    store.byId(ancient.id).createdAt = now - 75 * DAY;

    const loop = await store.openLoopEntry({ text: '消融实验的对照样本还没跑完', openedBy: 'model' });
    store.state.loops.find((item) => item.id === loop.loop.id).openedAt = now - 3 * DAY;

    // 1) 触景生情：significance=2 排不进常驻前二，但聊到「编码乱码」时被动态唤起 ——
    //    它单独成块，不混进每轮都付钱的【一起经历过的事】，否则成长曲线会永久少算那一截。
    const epRecall = store.buildRecall('编码乱码当时怎么排查的', { now });
    const epBlock = epRecall.blocks.find((block) => block.name === 'episodes');
    const epExtra = epRecall.blocks.find((block) => block.name === 'episodes-recall');
    assert.equal(epBlock.ids.includes(ep3.id), false, '静态常驻块只装重要度前二，随查询变化的不得混入');
    assert.ok(epExtra.ids.includes(ep3.id), '低重要度但契合当前话题的共同经历应被触景唤起');
    assert.match(epExtra.text, /触景想起/);
    const contractChars = ['constraints', 'narrative', 'loops', 'slots', 'episodes']
      .map((name) => epRecall.blocks.find((block) => block.name === name))
      .filter((block) => block !== undefined)
      .reduce((sum, block) => sum + [...block.text].length, 0);
    assert.equal(contractCost(store.state, store.cfg).chars, contractChars, '曲线读数必须只数静态常驻块，触景不能算进契约开销');

    // 2) 改口留痕 + 顺藤摸瓜：搜「部署脚本流水线」命中 newFact，附带认知轨迹，并顺带想起共激活邻居 linkedNeighbor
    const assocRecall = store.buildRecall('部署脚本自动化流水线', { now });
    const factsBlock = assocRecall.blocks.find((block) => block.name === 'facts');
    assert.match(factsBlock.text, /早先曾以为「部署脚本原先使用旧版手工上传」，后改判/, '应带出改口前的旧认知轨迹');
    assert.ok(factsBlock.ids.includes(linkedNeighbor.id), '强共激活边邻居应被顺藤摸瓜带出');
    assert.match(factsBlock.text, /顺带想起/);

    // 3) 久远模糊度 + 跨日话头
    const hazyRecall = store.buildRecall('古典吉他现在练得怎样', { now });
    const hazyFacts = hazyRecall.blocks.find((block) => block.name === 'facts');
    assert.match(hazyFacts.text, /久远印象未必仍准/, '满 60 天零命中非亲口记忆应附带模糊度提示');
    const loopsBlock = hazyRecall.blocks.find((block) => block.name === 'loops');
    assert.match(loopsBlock.text, /3 天前留下的话头/, '跨日未完线索应附带时间体感');
    assert.equal(
      buildContractBlocks(store.state, store.cfg, { now }).blocks.find((b) => b.name === 'loops').text,
      loopsBlock.text,
    );
  } finally {
    await cleanup();
  }
});

test('宿主链路：去静默覆盖、空库满轮提醒、新会话别后时距与余温、散场独处回味', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'loom-host-human-'));
  const storePath = join(dir, 'store.json');
  const privDir = defaultPrivateDir({ storePath });
  let llmReply = 'NONE';
  const mockLlm = {
    async listProviders() {
      return ['deepseek-official'];
    },
    async listModels() {
      return ['deepseek-chat'];
    },
    async prepareCall(config) {
      return { config };
    },
    async *stream() {
      yield { type: 'text-delta', text: llmReply };
      yield { type: 'finish', reason: { kind: 'stop' } };
    },
  };

  const host = makeHostCtx(mockLlm);
  try {
    apply(host.ctx, { storePath, offStageCooldownMs: 0 });
    const preStep = host.listeners.find((item) => item.event === 'agent/pre-step').handler;
    const writeTool = host.tools.find((tool) => tool.name === 'memory_write');
    const searchTool = host.tools.find((tool) => tool.name === 'memory_search');

    // ① 空库连续 6 轮普通闲聊：第 6 轮依然必须触发写入提醒，不再因为空库早退而失灵
    for (let turnNo = 1; turnNo <= 6; turnNo += 1) {
      const out = await preStep(
        { agent: { session: { id: 's-empty' } }, step: 1, turn: turnNo, signal: { aborted: false } },
        async () => ({ kind: 'enter', messages: [{ role: 'user', content: [{ type: 'text', text: `随便聊聊第 ${turnNo} 句` }] }] }),
      );
      if (turnNo < 6) {
        assert.equal(out.messages.length, 1, `空库前 5 轮不打扰（第 ${turnNo} 轮）`);
      } else {
        assert.equal(out.messages.length, 2, '空库第 6 轮也必须发出写入提醒');
        assert.match(out.messages[1].content[0].text, /【写入提醒】/);
      }
    }

    // ② 自动定稿捕获绝不静默 supersedes 旧条目，改为提案提示
    const oldEntry = await writeTool.execute(
      { kind: 'fact', text: '导航入口放在顶部工具栏' },
      { agent: { session: { id: 's-1' } } },
    );
    const decisionOut = await preStep(
      { agent: { session: { id: 's-1' } }, step: 1, turn: 1, signal: { aborted: false } },
      async () => ({ kind: 'enter', messages: [{ role: 'user', content: [{ type: 'text', text: '改成导航入口放在左侧边栏' }] }] }),
    );
    const checkOld = await searchTool.execute({ query: '导航入口 顶部工具栏', includeArchived: false }, {});
    assert.ok(
      checkOld.results.some((row) => row.id === oldEntry.id),
      '自动捕获不得静默归档旧记忆，语义覆盖权留给显式 supersedes',
    );
    assert.match(decisionOut.messages.at(-1).content[0].text, /未静默覆盖/, '注入头应提示发现潜在冲突供模型确认');

    // 把上次召回时刻拨回 3 小时前，模拟散场后隔了半天重开新会话 s-2
    const rawState = JSON.parse(await readFile(storePath, 'utf8'));
    rawState.recall.last.at = Date.now() - 3 * 3_600_000;
    await writeFile(storePath, `${JSON.stringify(rawState, null, 2)}\n`, 'utf8');

    // ③ 新会话首轮碰面（哪怕只说一句「嗨」）：注入别后时距 + 上次散场前留下的余温
    const openingOut = await preStep(
      { agent: { session: { id: 's-2' } }, step: 1, turn: 1, signal: { aborted: false } },
      async () => ({ kind: 'enter', messages: [{ role: 'user', content: [{ type: 'text', text: '嗨' }] }] }),
    );
    const openingText = openingOut.messages.at(-1).content[0].text;
    assert.match(openingText, /距上次对话：约 3 小时/, '新会话首轮应告知别后时距');
    assert.match(openingText, /【上次散场前留下的余温】/, '新会话首轮寒暄也应托住上次刚留下的余温');

    // ④ 散场独处回味（直接测导出函数：NONE 保持沉默，有感悟只写 private 不碰 store.json）
    const silentRes = await runOffStageReflection({
      llmService: mockLlm,
      route: { provider: 'deepseek-official', model: 'deepseek-chat' },
      prompts: ['今天改了架构', '去掉了静默覆盖'],
      privateDir: privDir,
    });
    assert.equal(silentRes.action, 'silent', '模型返回 NONE 时保持沉默，不凑日记');

    llmReply = '刚才聊到「不替人做决定」时，我意识到克制比聪明更难。';
    await openLoop({ dir: privDir, text: '回去复盘那次误判的根因' });
    await wake({ dir: privDir });
    const notedRes = await runOffStageReflection({
      llmService: mockLlm,
      route: { provider: 'deepseek-official', model: 'deepseek-chat' },
      prompts: ['今天改了架构', '去掉了静默覆盖'],
      privateDir: privDir,
    });
    assert.equal(notedRes.action, 'noted');
    const loopAfterReflection = await statusLoop({ dir: privDir });
    assert.equal(loopAfterReflection.chance, true, '后台散场回味看不见欠账，不得静默替人工 wake 销账');
    await assert.rejects(() => wake({ dir: privDir }), /没结账/, '未手动结账前再次 wake 仍须被拦住');
    await closeLoop({ dir: privDir, reason: '测试收尾结清' });
    const privNote = await readNote({ dir: privDir, day: notedRes.day });
    assert.match(privNote.text, /克制比聪明更难/, '感悟应写入隔离的私人笔记');

    const afterStore = JSON.parse(await readFile(storePath, 'utf8'));
    assert.equal(
      afterStore.memories.some((row) => row.text.includes('克制比聪明更难')),
      false,
      '散场独处感悟严禁漏进正式记忆库 store.json',
    );
    assert.match(renderInjection({ blocks: [] }, Date.now(), { elapsedMs: 7_200_000 }), /距上次对话：约 2 小时/);
  } finally {
    await host.dispose();
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 60 });
  }
});

test('拒写回执：自动捕获被契约块预算顶回来时，注入头必须说「没记上」', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'loom-reject-'));
  const storePath = join(dir, 'store.json');
  const host = makeHostCtx(null);
  try {
    // 把约束预算压到「刚好装下这条种子」：再写一条更长的自动捕获必然撞线（不必真写满 600 字）
    const seedText =
      '写源码只走 read/write/edit，不经过任何会重写字节的中间层，动手前先问一句会不会偷偷改编码或换行，改完立刻说清动了哪几行哪些字符';
    const seedLen = [...seedText].length;
    apply(host.ctx, { storePath, constraintBlockBudget: seedLen + 10 });
    const preStep = host.listeners.find((item) => item.event === 'agent/pre-step').handler;
    const writeTool = host.tools.find((tool) => tool.name === 'memory_write');

    const seed = await writeTool.execute({ kind: 'constraint', text: seedText }, { agent: { session: { id: 's-cap' } } });
    assert.notEqual(seed?.status, 'rejected', '预算刚好装下种子约束时应放行');

    const out = await preStep(
      { agent: { session: { id: 's-reject' } }, step: 1, turn: 1, signal: { aborted: false } },
      async () => ({
        kind: 'enter',
        messages: [{ role: 'user', content: [{ type: 'text', text: '记住：以后不要用 PowerShell 回写源码文件' }] }],
      }),
    );
    const injected = out.messages.at(-1).content[0].text;
    assert.match(injected, /被拒写、未落库/, '拒写必须回执；静默失败会让模型以为这句已经记下了');
  } finally {
    await host.dispose();
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 60 });
  }
});

test('口径闭环：自我块含后缀预算与棘轮、历史契约曲线还原已归档项、写重不免死重、窗口截断不谎报断链', async () => {
  const { store, file, cleanup } = await makeTempStore({ selfContractBudget: 42, compactAt: 4, summaryMinMembers: 4, compactKeepRatio: 0 });
  try {
    // ① 自我块后缀计入真实预算，selfView.injected 与注入同源，且存量超限时允许不增长合并（棘轮）
    const ev = await store.write({ kind: 'fact', text: '底层实测结论：每次改动都要核对行号' });
    const p1 = await store.addPrinciple({ text: '先核行号再下判断', reason: '实测一', evidence: [ev.id] });
    const p2 = await store.addPrinciple({ text: '口径只留唯一来源', reason: '实测二', evidence: [ev.id] });
    await store.recordPrincipleEvidence({ id: p1.id, result: 'broken', note: '漏核过一次' });
    // 加上「（曾看走眼 1 次，遇反例收着说）」（18 字）后，injected 已达 8+1+8+18 = 35 字
    const view = store.selfView();
    assert.match(view.injected.text, /曾看走眼 1 次/, 'selfView.injected 必须包含真实注入后缀');
    assert.equal(view.budget.totalChars, view.injected.chars, '预算用量必须按真实注入长度计算');
    await assert.rejects(
      () => store.addPrinciple({ text: '再塞十个字进去试试看', reason: '三', evidence: [ev.id] }),
      /超过契约预算/,
      '含反例后缀超出 42 字预算时必须在写入期拒写',
    );
    // 模拟另一条也记了 broken 导致存量已超预算（35 + 18 = 53 > 42），此时合并两条必须走棘轮放行而非锁死
    await store.recordPrincipleEvidence({ id: p2.id, result: 'broken', note: '也漏过一次' });
    const merged = await store.mergePrinciples({
      ids: [p1.id, p2.id],
      text: '核准行号并守住单一来源',
      reason: '两条收敛为一句',
    });
    assert.equal(merged.ok, true, '存量超预算时，压缩总字数的合并必须通过棘轮');

    // ② 历史曲线：后续记 proven 刷新 lastAt 不得抹掉早期桶里的 broken；后来归档的约束在早期桶里仍计契约开销
    const baseNow = Date.now();
    const cOld = await store.write({ kind: 'constraint', text: '早期生效的硬禁令：不许静默截断' });
    store.byId(cOld.id).createdAt = baseNow - 20 * DAY;
    store.byId(cOld.id).status = 'archived';
    store.byId(cOld.id).archivedAt = baseNow - 2 * DAY;
    // 把合并后原理的诞生与反例拨到 18 天前，再在 1 天前记一次 proven 刷新 lastAt
    const liveP = store.state.self.principles.find((row) => row.id === merged.id);
    liveP.born = baseNow - 18 * DAY;
    const brokenOp = {
      id: 'op-broken-early',
      ts: baseNow - 15 * DAY,
      op: 'evidence',
      target: merged.id,
      before: null,
      after: 'broken',
      reason: '早期反例',
      evidence: [],
      source: 'tool',
      targets: [],
      undoneAt: null,
    };
    store.state.self.oplog.push(brokenOp);
    await store.recordPrincipleEvidence({ id: merged.id, result: 'proven', note: '昨天刚应验一次' });

    const curve = growthCurve(store.state, { now: baseNow, buckets: 4, bucketDays: 7, contract: store.cfg });
    const midBucket = curve.buckets.find((b) => b.end > baseNow - 14 * DAY && b.end <= baseNow - 3 * DAY);
    assert.ok(midBucket !== undefined, '应有处于归档前、反例后的中间历史桶');
    assert.ok(
      midBucket.contractChars >= [...'1. 早期生效的硬禁令：不许静默截断'].length + [...'核准行号并守住单一来源（曾看走眼 1 次，遇反例收着说）'].length,
      `中间桶应同时计入当时仍活跃的约束与当时的反例后缀（实测 ${midBucket.contractChars}）`,
    );

    // ③ 仅查重命中过（hits=1, recallHits=0）但从未被召回的老条目，满期后仍应入选死重清理
    const dupFact = await store.write({ kind: 'fact', text: '一条写了两次但从未被问到的孤立事实' });
    const dupAgain = await store.write({ kind: 'fact', text: '一条写了两次但从未被问到的孤立事实' });
    assert.equal(dupAgain.status, 'deduped');
    assert.equal(store.byId(dupFact.id).hits, 1);
    assert.equal(store.byId(dupFact.id).recallHits, 0);
    store.byId(dupFact.id).createdAt = baseNow - 10 * DAY;
    assert.ok(
      store.unusedCandidates({ olderThanDays: 7 }).some((row) => row.id === dupFact.id),
      '只被写重累加过 hits、从未真正被召回的条目不应永久豁免死重清理',
    );

    // ④ 窗口截断时，snapshot 的摘要 missingCount 仍基于全库判定，不谎报"原文已不在库"
    for (let i = 0; i < 5; i += 1) {
      await store.write({ kind: 'fact', text: `统一缓存失效规则测试记录第 ${i} 条结论` });
    }
    assert.ok(store.state.summaries.length >= 1, '应生成至少一条摘要');
    const tinyShot = store.snapshot({ memoryLimit: 1 });
    assert.equal(tinyShot.totals.truncated, true);
    assert.equal(tinyShot.summaries[0].missingCount, 0, '即使面板窗口只取最新 1 条，全库仍在的摘要原文 missingCount 必须为 0');

    // ⑤ 老库迁移校准：模拟旧版把 bornFrom.length 塞进 proven 的存量文件，open() 后应按 oplog 归零
    const rawOnDisk = JSON.parse(await readFile(file, 'utf8'));
    rawOnDisk.meta.provenRecalibrated = false;
    rawOnDisk.self.principles.push({
      id: 'legacy-p',
      text: '旧版写下即显示验三的原理',
      born: baseNow - 5 * DAY,
      bornFrom: [ev.id, dupFact.id, cOld.id],
      evidence: { proven: 3, broken: 0, lastAt: baseNow - 5 * DAY, lastPointer: ev.id },
      status: 'live',
      retiredAt: null,
      retiredReason: null,
    });
    await writeFile(file, `${JSON.stringify(rawOnDisk, null, 2)}\n`, 'utf8');
    const reloaded = new MemoryStore({ storePath: file });
    await reloaded.open();
    const calibrated = reloaded.selfPrinciples().find((row) => row.id === 'legacy-p');
    assert.equal(calibrated.evidence.proven, 0, '未经事后验证的旧原理应被幂等校准回 proven=0');
  } finally {
    await cleanup();
  }
});

test('写盘减负与日志封顶：高频召回埋点独立配额、单行序列化与 client-diag.log 截留', async () => {
  const { dir, file, store, cleanup } = await makeTempStore({ recallEventsKeep: 6, eventsKeep: 50 });
  try {
    // ① 记忆正文故意包含类似顶层键名的 JSON 片段，验证非正则序列化不会误伤正文
    const trickyText = '记录一段文本："events": [\n  "不该被压平"\n] 与共激活策略说明';
    const first = await store.write({ kind: 'fact', text: trickyText });
    const second = await store.write({ kind: 'world', text: '共激活配对锚点：单文件库落盘优化策略说明' });
    assert.equal(store.byId(first.id)?.text, trickyText);

    // 连续跑 10 轮召回（产生 20 条 recall + recall.entries），超过 recallEventsKeep=6
    for (let turn = 0; turn < 10; turn += 1) {
      const snap = store.buildRecall('共激活 单文件 落盘 优化');
      await store.commitRecallTurn({
        snapshot: { ...snap, sessionId: `s-${turn}` },
        scoredIds: [first.id, second.id],
        usedIds: [],
      });
    }

    const recallTelemetry = store.state.events.filter((e) => e.kind === 'recall' || e.kind === 'recall.entries');
    const writeEvents = store.state.events.filter((e) => e.kind === 'write.create');
    assert.equal(recallTelemetry.length, 6, '高频召回埋点应被独立限制在 recallEventsKeep 配额内');
    assert.equal(writeEvents.length, 2, '早期的低频治理事件 write.create 绝不能被日常读轮次冲掉');

    // snapshot().events 即使经历大量读轮次仍保留治理事件
    const panelEvents = store.snapshot().events;
    assert.ok(panelEvents.some((e) => e.kind === 'write.create'), '面板流水快照应保住治理事件');

    // ② 紧凑序列化校验：磁盘文本与 exportJson 完全一致，recall.entries 单条只占 1 行，且正文完好无损
    const diskText = await readFile(file, 'utf8');
    const exported = await store.exportJson();
    assert.equal(diskText, exported, 'exportJson 必须与磁盘上的形状逐字节一致');
    const recallLines = diskText.split('\n').filter((line) => line.includes('"kind":"recall.entries"'));
    assert.equal(recallLines.length, 3, '每条 recall.entries 埋点应压缩为单行 JSON');
    const parsedDisk = JSON.parse(diskText);
    assert.equal(parsedDisk.memories.find((row) => row.id === first.id)?.text, trickyText);

    // ③ O(1) idMap 在硬删后立即同步失效，不留幽灵引用
    await store.forget(second.id, { hard: true });
    assert.equal(store.byId(second.id), undefined, '硬删后 byId 应立即返回 undefined');

    // ④ client-diag.log 超过上限时截留尾部并对齐换行，不截出半个中文字符
    const diagFile = join(dir, 'client-diag.log');
    const chunkLine = `${new Date().toISOString()} {"kind":"render-error","msg":"中文多字节边界测试条目"}\n`;
    for (let i = 0; i < 30; i += 1) {
      await appendDiagLine(diagFile, `${i}:${chunkLine}`, 1024, 512);
    }
    const diagStat = await stat(diagFile);
    assert.ok(diagStat.size <= 1024, `诊断日志超过阈值后应被截留回上限以内（实测 ${diagStat.size} bytes）`);
    const diagContent = await readFile(diagFile, 'utf8');
    assert.equal(diagContent.includes('\uFFFD'), false, '按 0x0a 换行截断不得产生乱码替代符');
    assert.match(diagContent, /^29:/m, '最新写入的一行必须保留在截留后的日志末尾');
  } finally {
    await cleanup();
  }
});

test('人格生长发动机：近义与双向张力聚轴、自省踩坑升格、内省镜子、三档谦逊与带自我的散场回味', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'loom-persona-engine-'));
  const file = join(dir, 'store.json');
  let capturedReflectReq = null;
  const mockLlm = {
    async listProviders() {
      return [{ id: 'mock' }];
    },
    async listModels() {
      return [{ id: 'mock-m' }];
    },
    async *stream(req) {
      capturedReflectReq = req;
      yield { type: 'text-delta', text: '今天意识到自己还是偏爱砍掉分支。' };
    },
  };
  const host = makeHostCtx(mockLlm);
  try {
    apply(host.ctx, { storePath: file, offStageCooldownMs: 0 });
    const memWrite = host.tools.find((t) => t.name === 'memory_write');
    const memSelf = host.tools.find((t) => t.name === 'memory_self');
    const preStep = host.listeners.find((l) => l.event === 'agent/pre-step').handler;

    // ① 近义显式轴自动对齐 + 无轴双向张力聚拢 + 独立人生选择不硬凑
    await memWrite.execute({
      kind: 'choice',
      text: '删旧分支不留兼容开关',
      choiceA: '加布尔开关兼容两套',
      choiceB: '删掉旧分支只留一套',
      choicePicked: 'b',
      choiceAxis: '架构简洁／向下兼容',
    });
    await memWrite.execute({
      kind: 'choice',
      text: '维持单一配置入口',
      choiceA: '多留一个兼容开关',
      choiceB: '维持单一配置入口',
      choicePicked: 'b',
      choiceAxis: '兼容性／简洁性',
    });
    const thirdAxisRes = await memWrite.execute({
      kind: 'choice',
      text: '一次性迁移不并存双格式',
      choiceA: '长期双格式兼容',
      choiceB: '一次性迁移只留新格式',
      choicePicked: 'b',
      choiceAxis: '系统极简／兼容妥协',
    });
    assert.ok(
      thirdAxisRes.notes.some((n) => n.includes('内化张力')),
      '跨过 3 次同向门槛时 memory_write 应当场返回内化张力提示',
    );

    // 三条无轴双向对立取舍（守界克制 vs 越界代劳）+ 一条无关城市选择
    for (const item of [
      { a: '不动他的目录，等批准再改', b: '直接用脚本一并改掉', picked: 'a', text: '不越界代改目录' },
      { a: '搭临时沙箱碰不到真库', b: '直接用线上库跑再恢复回去', picked: 'a', text: '沙箱隔离不碰真库' },
      { a: '只出建议包把决定权交回对方', b: '全自动立即改配置', picked: 'a', text: '人在环上不越权' },
      { a: '跨省去温州看具体业务岗', b: '留在深圳找平台岗', picked: 'a', text: '城市与岗位去留选择' },
    ]) {
      await memWrite.execute({
        kind: 'choice',
        text: item.text,
        choiceA: item.a,
        choiceB: item.b,
        choicePicked: item.picked,
      });
    }

    // ② 自体踩坑（kind=self）：10 天龄期不进死重（21 天宽限），且再犯标记浮现为 self-to-principle
    const s1 = await memWrite.execute({
      kind: 'self',
      text: '我又用 Set-Content 写文件加了 BOM（同类第五次），必须改走无 BOM 写入',
    });
    const s2 = await memWrite.execute({
      kind: 'self',
      text: '又撞了一次同一个形状：客户端与服务端两边各算一遍排序导致倒序打架',
    });

    const store = new MemoryStore({ storePath: file });
    await store.open();
    store.byId(s1.id).createdAt = Date.now() - 10 * DAY;
    assert.equal(
      store.unusedCandidates().some((r) => r.id === s1.id),
      false,
      'kind=self 享 21 天宽限，满 10 天时不应像琐碎 fact 一样过早扫进死重候选',
    );
    await writeFile(file, await store.exportJson(), 'utf8');

    const choiceGroups = store.choiceSummary();
    const inferredBound = choiceGroups.find((g) => g.axis === '守界克制／越界代劳');
    assert.ok(inferredBound !== undefined && inferredBound.aCount === 3 && inferredBound.inferred === true, '无轴对立取舍应归拢出 3:0 守界倾向');
    assert.ok(
      choiceGroups.some((g) => g.total === 1 && g.axis === null && String(g.a + g.b).includes('温州')),
      '非对立词表的具体城市抉择必须保持独立，不许硬凑假分类',
    );

    // ③ 原理呼应提示、证据动摇定位与三档认知谦逊
    const baseWorld = await memWrite.execute({ kind: 'world', text: '状态同步指标必须先核实物理条件是否成立' });
    await memSelf.execute({
      action: 'add',
      text: '定同步指标先问物理条件成不成立',
      reason: '立下实证规矩',
      evidence: [baseWorld.id],
    });
    await store.sync();
    const pid = store.livePrinciples()[0].id;

    const echoSelf = await memWrite.execute({
      kind: 'self',
      text: '这次定同步指标前先核了物理条件成不成立，果然拦住一个假读数',
    });
    assert.ok(
      echoSelf.notes.some((n) => n.includes('原理呼应') && n.includes(pid)),
      '新写入经历显著触及在岗原理时，应点名提示可记 proven/broken',
    );

    // 推翻立论证据 → memory_self(read) 必须明确标出 staleCount 与内化提案
    await memWrite.execute({
      kind: 'world',
      text: '旧版同步指标前提已作废，改用流式回执',
      supersedes: [baseWorld.id],
    });
    const readRes = await memSelf.execute({ action: 'read' });
    const renderedRead = memSelf.output.render({ action: 'read' }, readRes)[0].text;
    assert.equal(readRes.principles[0].staleCount, 1, 'memory_self(read) 必须暴露 staleCount');
    assert.match(renderedRead, /立论证据已变动/, '渲染文本必须直接点明哪条原理立论动摇');
    assert.ok(readRes.notes.some((n) => n.includes('内化提案') && n.includes(s2.id)), 'memory_self(read) 应展示自省与取舍内化提案及证据 id');

    // 三档认知谦逊演化：1破0验(谦逊) → 1破3验(毕业摘牌) → 4破3验(反例超正例预警)
    await memSelf.execute({ action: 'evidence', id: pid, result: 'broken', note: '流式场景失灵' });
    await store.sync();
    assert.match(renderSelfForContract(store.state), /曾看走眼 1 次/, '初遇反例进入谦逊档');
    for (let i = 0; i < 3; i += 1) {
      await memSelf.execute({ action: 'evidence', id: pid, result: 'proven', note: `第 ${i + 1} 次摸清边界后应验` });
    }
    await store.sync();
    assert.equal(renderSelfForContract(store.state), '定同步指标先问物理条件成不成立', '连续 3 倍应验后应卸下终身前科尾注');
    for (let i = 0; i < 3; i += 1) {
      await memSelf.execute({ action: 'evidence', id: pid, result: 'broken', note: `再次击穿 #${i + 1}` });
    }
    await store.sync();
    assert.match(renderSelfForContract(store.state), /这条屡次失手 4:3，当下先收着判断/, '反例反超正例时升级为温和的第一人称收着判断提示');

    // ④ pre-step 张力轻推（每会话仅首轮/新张力一次，不刷屏）+ 散场独处回味带入自我认知与模型自身发言
    const history = [];
    let firstTurnInjected = '';
    let secondTurnInjected = '';
    for (let turn = 1; turn <= 6; turn += 1) {
      history.push({ role: 'user', content: [{ type: 'text', text: `第 ${turn} 轮讨论架构收敛策略` }] });
      const res = await preStep({ step: 1, agent: { session: { id: 'deep-a' } } }, async () => ({
        kind: 'continue',
        messages: [...history],
      }));
      const injected = res.messages.at(-1)?.content?.[0]?.text ?? '';
      if (turn === 1) firstTurnInjected = injected;
      if (turn === 2) secondTurnInjected = injected;
      history.push({ role: 'assistant', content: [{ type: 'text', text: `第 ${turn} 轮我的判断：先砍冗余分支` }] });
    }
    assert.match(firstTurnInjected, /【人格内省提醒】/, '会话首轮存在未消化内化张力时应轻推一次');
    assert.equal(secondTurnInjected.includes('【人格内省提醒】'), false, '同一会话无新写入时绝不每轮重复刷屏');

    // 切换到新会话触发散场独处回味，且新会话首轮不许拿已提醒过的同一批张力再次复读
    const deepBRes = await preStep({ step: 1, agent: { session: { id: 'deep-b' } } }, async () => ({
      kind: 'continue',
      messages: [{ role: 'user', content: [{ type: 'text', text: '新话题开始' }] }],
    }));
    const deepBInjected = deepBRes.messages.at(-1)?.content?.[0]?.text ?? '';
    assert.equal(deepBInjected.includes('【人格内省提醒】'), false, '跨会话首轮也不许拿同一批旧张力反复刷屏');
    await new Promise((resolve) => setTimeout(resolve, 80));
    assert.ok(capturedReflectReq !== null, '切新会话时应触发散场回味');
    assert.match(String(capturedReflectReq.system), /定同步指标先问物理条件成不成立/, '散场回味必须带入当前【我是谁】自我认知');
    assert.match(
      JSON.stringify(capturedReflectReq.messages),
      /我当时答：第 1 轮我的判断：先砍冗余分支/,
      '散场回味必须带入模型自己在对话中的回答，而非只看对方提问',
    );
  } finally {
    await host.dispose();
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 60 });
  }
});

test('0.81.0 治理出口闭环：slot 可查可退租可恢复、休眠原理可直接退役、提案可搁置且跨重启闭嘴', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'loom-exit-'));
  const file = join(dir, 'store.json');
  const host1 = makeHostCtx();
  try {
    apply(host1.ctx, { storePath: file, autoCapture: false, offStageReflection: false });
    const memWrite = host1.tools.find((t) => t.name === 'memory_write');
    const memSearch = host1.tools.find((t) => t.name === 'memory_search');
    const memForget = host1.tools.find((t) => t.name === 'memory_forget');
    const memRestore = host1.tools.find((t) => t.name === 'memory_restore');
    const memSelf = host1.tools.find((t) => t.name === 'memory_self');
    const preStep1 = host1.listeners.find((l) => l.event === 'agent/pre-step').handler;

    // ① slot 全链路：可检索拿 id → 用 fact+supersedes 无损降级退租 → forget 软归档与 restore 原样恢复
    const s1 = await memWrite.execute({ kind: 'slot', entity: '方舟面试', attr: '口播稿', text: '3分钟770字定稿' });
    const s2 = await memWrite.execute({ kind: 'slot', entity: 'shuttle', attr: '阶段', text: 'P2 真流量跑通' });
    const listedSlots = await memSearch.execute({ query: '', kinds: ['slot'] });
    assert.equal(listedSlots.results.length, 2, 'memory_search(kinds=["slot"]) 应列出全部活跃槽位及 id');

    const demoted = await memWrite.execute({
      kind: 'fact',
      subject: '方舟面试',
      text: '方舟面试自我介绍口播稿为3分钟770字定稿',
      supersedes: [s1.id],
    });
    assert.equal(demoted.status, 'created');
    assert.deepEqual(demoted.archived, [s1.id], 'fact 带 supersedes:[slotId] 应直接把槽位归档退租');
    assert.equal((await memSearch.execute({ query: '', kinds: ['slot'] })).results.length, 1);

    const forgotSlot = await memForget.execute({ id: s2.id, reason: '项目暂告段落' });
    assert.equal(forgotSlot.found, true, 'memory_forget 必须能归档 slot');
    assert.equal((await memSearch.execute({ query: '', kinds: ['slot'] })).results.length, 0);

    const restoredSlot = await memRestore.execute({ id: s2.id });
    assert.equal(restoredSlot.restored, 1, '软归档的槽位应能经 memory_restore 原样回到 slots');
    assert.equal((await memSearch.execute({ query: '', kinds: ['slot'] })).results.length, 1);

    // ② 休眠原理退役口：未满 21 天零验破拒退，满 21 天零验破（重启后）直接放行
    const ev = await memWrite.execute({ kind: 'world', subject: 'yu', text: '测试休眠退役前置证据' });
    await memSelf.execute({ action: 'add', text: '空头许愿式测试原理', reason: '立一条看休眠', evidence: [ev.id] });
    const storeCheck = new MemoryStore({ storePath: file });
    await storeCheck.open();
    const pid = storeCheck.livePrinciples()[0].id;
    const youngRetire = await memSelf.execute({ action: 'retire', id: pid, reason: '刚立就想退' });
    assert.equal(youngRetire.ok, false, '未满 21 天且 0 验 0 破的原理不能随意退役');

    // ③ 提案首次提醒 → 模拟 DSH 进程重启后保持闭嘴 + 满 21 天休眠退役 + 提案 dismiss/restore 闭环
    for (let i = 1; i <= 4; i += 1) {
      await memWrite.execute({
        kind: 'choice',
        text: `第 ${i} 次选极简`,
        choiceA: '系统极简零配置',
        choiceB: '开放配置开关',
        choicePicked: 'a',
        choiceAxis: '极简／可配',
      });
    }
    const turn1 = await preStep1({ step: 1, agent: { session: { id: 's-1' } } }, async () => ({
      kind: 'continue',
      messages: [{ role: 'user', content: [{ type: 'text', text: '聊聊系统设计' }] }],
    }));
    assert.match(turn1.messages.at(-1)?.content?.[0]?.text ?? '', /【人格内省提醒】/, '首次浮现提案应提醒一次');

    // 停掉旧进程，把那条零验破原理出生时间拨回 25 天前，再拉起全新 host 实例模拟重启
    await host1.dispose();
    await storeCheck.sync();
    storeCheck.state.self.principles[0].born = Date.now() - 25 * 86_400_000;
    await writeFile(file, await storeCheck.exportJson(), 'utf8');

    const host2 = makeHostCtx();
    try {
      apply(host2.ctx, { storePath: file, autoCapture: false, offStageReflection: false });
      const preStep2 = host2.listeners.find((l) => l.event === 'agent/pre-step').handler;
      const memSelf2 = host2.tools.find((t) => t.name === 'memory_self');
      const memWrite2 = host2.tools.find((t) => t.name === 'memory_write');

      const afterRestart = await preStep2({ step: 1, agent: { session: { id: 's-after-restart' } } }, async () => ({
        kind: 'continue',
        messages: [{ role: 'user', content: [{ type: 'text', text: '重启后第一句话' }] }],
      }));
      assert.equal(
        (afterRestart.messages.at(-1)?.content?.[0]?.text ?? '').includes('【人格内省提醒】'),
        false,
        '进程重启后面对已提醒过的同一批提案必须彻底闭嘴',
      );

      const dormantRetire = await memSelf2.execute({ action: 'retire', id: pid, reason: '满 21 天零验破，退下腾预算' });
      assert.equal(dormantRetire.ok, true, '满 21 天仍 0 验 0 破的休眠原理应允许直接带理由退役');
      assert.equal(dormantRetire.live, 0);

      // 显式搁置提案 → read 不再上榜；再补 1 条（5/5）仍静默；再补到 +3（7/7）才重新唤醒；restore 可撤销搁置
      const dis = await memSelf2.execute({ action: 'dismiss', proposal: '极简／可配', reason: '暂不占常驻原理位' });
      assert.equal(dis.ok, true, 'dismiss 应成功搁置提案');
      const readAfterDis = await memSelf2.execute({ action: 'read' });
      assert.equal(readAfterDis.notes.some((n) => n.includes('内化提案（')), false, '搁置后不再作为待办上榜');
      assert.ok(readAfterDis.notes.some((n) => n.includes('已搁置静默期')), 'read 应透明告知搁置数');

      await memWrite2.execute({
        kind: 'choice',
        text: '第 5 次选极简',
        choiceA: '系统极简零配置',
        choiceB: '开放配置开关',
        choicePicked: 'a',
        choiceAxis: '极简／可配',
      });
      assert.equal(
        (await memSelf2.execute({ action: 'read' })).notes.some((n) => n.includes('内化提案（')),
        false,
        '搁置后样本仅 +1 时继续保持静默',
      );

      // 用 restore 撤销这次 dismiss，提案重新可见
      const check2 = new MemoryStore({ storePath: file });
      await check2.open();
      const dismissOpId = check2.state.self.oplog.find((op) => op.op === 'dismiss').id;
      const undone = await memSelf2.execute({ action: 'restore', id: dismissOpId, reason: '重新审视这条偏好' });
      assert.equal(undone.ok, true, 'restore 应支持撤销 dismiss 流水');
      assert.equal(
        (await memSelf2.execute({ action: 'read' })).notes.some((n) => n.includes('内化提案（')),
        true,
        '撤销搁置后提案恢复可见',
      );
    } finally {
      await host2.dispose();
    }
  } finally {
    await host1.dispose().catch(() => {});
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 60 });
  }
});

test('私人记事本防思考截断与冷却保护：policy 暴露 memory_private、空流自动翻倍重试、剥离 <think>、失败不吞 24h 冷却', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'loom-priv-reflect-'));
  const file = join(dir, 'store.json');
  const privDir = defaultPrivateDir({ storePath: file });
  const budgets = [];
  let mode = 'recover-on-retry';

  const mockLlm = {
    async listProviders() {
      return ['deepseek-official'];
    },
    async listModels() {
      return ['deepseek-reasoner'];
    },
    async prepareCall(config) {
      budgets.push(config.maxTokens);
      return { config };
    },
    async *stream(req) {
      if (mode === 'always-starved') {
        yield { type: 'finish', reason: { kind: 'max-tokens' } };
        return;
      }
      if (mode === 'recover-on-retry' && (req.maxTokens ?? 0) <= 900) {
        // 模拟首轮 900 token 被思考吃光（甚至混入半截未闭合 <think>）
        yield { type: 'text-delta', text: '<think>先想一想刚才那段对话……' };
        yield { type: 'finish', reason: { kind: 'max-tokens' } };
        return;
      }
      yield {
        type: 'text-delta',
        text: '<think>思考完毕，只留一句真话</think>\n有些边界不必写进规则，自己心里有数就够了。',
      };
      yield { type: 'finish', reason: { kind: 'stop' } };
    },
  };

  const host = makeHostCtx(mockLlm);
  try {
    apply(host.ctx, {
      storePath: file,
      autoCapture: false,
      offStageMinTurns: 2,
      offStageCooldownMs: 86_400_000,
    });

    const policySec = host.sections.find((s) => s.name === 'memory-loom:policy');
    assert.ok(policySec && policySec.text.includes('memory_private'), 'system prompt 规矩必须告知 memory_private 私人记事本入口');

    // ① 单测 runOffStageReflection：首轮 900 被思考吃光 → 自动扩到 1800 重试成功，且剥干净 <think>
    const directRes = await runOffStageReflection({
      llmService: mockLlm,
      route: { provider: 'deepseek-official', model: 'deepseek-reasoner' },
      exchanges: [
        { user: '把槽位退租口补上', assistant: '已补齐检索与归档闭环' },
        { user: '给她的私人本留点隐私', assistant: '只核元数据，不读一字正文' },
      ],
      privateDir: privDir,
    });
    assert.equal(directRes.ok, true);
    assert.equal(directRes.action, 'noted');
    assert.deepEqual(budgets, [900, 1800], '首轮思考截断后应以 2 倍预算（1800）重试一次');
    const saved1 = await readNote({ dir: privDir, day: directRes.day });
    assert.equal(saved1.text.includes('<think>'), false, '思考块严禁漏进私人笔记正文');
    assert.match(saved1.text, /自己心里有数就够了/);

    // ② 宿主 pre-step 冷却保护：截断失败（ok:false）不得误扣 24h 冷却，恢复后再次切会话仍能写进
    const preStep = host.listeners.find((l) => l.event === 'agent/pre-step').handler;
    for (let turn = 1; turn <= 2; turn += 1) {
      await preStep({ step: 1, agent: { session: { id: 'chat-deep' } } }, async () => ({
        kind: 'continue',
        messages: [{ role: 'user', content: [{ type: 'text', text: `深聊第 ${turn} 轮` }] }],
      }));
    }

    mode = 'always-starved';
    await preStep({ step: 1, agent: { session: { id: 'chat-other-1' } } }, async () => ({
      kind: 'continue',
      messages: [{ role: 'user', content: [{ type: 'text', text: '临时切走但模型预算打满失败' }] }],
    }));
    await new Promise((resolve) => setTimeout(resolve, 60));

    // 回到 chat-deep 再切到 chat-other-2：由于上次 ok:false 未烧掉 24h 冷却，恢复后应成功落笔
    mode = 'recover-on-retry';
    await preStep({ step: 1, agent: { session: { id: 'chat-deep' } } }, async () => ({
      kind: 'continue',
      messages: [{ role: 'user', content: [{ type: 'text', text: '深聊第 3 轮收尾' }] }],
    }));
    budgets.length = 0;
    await preStep({ step: 1, agent: { session: { id: 'chat-other-2' } } }, async () => ({
      kind: 'continue',
      messages: [{ role: 'user', content: [{ type: 'text', text: '正式散场切新会话' }] }],
    }));
    await new Promise((resolve) => setTimeout(resolve, 80));
    assert.deepEqual(budgets, [900, 1800], '前次失败未烧掉 24h 冷却，恢复后切会话应正常触发并完成重试落笔');
  } finally {
    await host.dispose();
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 60 });
  }
});

test('深层机制收口：恢复后倒排查重、锁后防脱钩孤儿、tune 动态路由生效、只读自动 sync 与关窗散场回味', async () => {
  const { dir, file, store, cleanup } = await makeTempStore();
  try {
    // ① restore / restoreSummary 后立即写入同句：即使此前 buildRecall 缓存了纯活跃倒排表，也必须精确命中查重
    await store.write({ kind: 'fact', text: '共享词锚点：用户偏好深色界面' });
    const target = await store.write({ kind: 'fact', text: '用户对深海海鲜严重过敏' });
    await store.forget(target.id, { reason: 'panel' });
    // 触发 #corpusOf(false)，此时 corpusPostings 里不含已归档的 target
    store.buildRecall('深色界面');
    await store.restore(target.id);
    const dupAfterRestore = await store.write({ kind: 'fact', text: '用户对深海海鲜严重过敏' });
    assert.equal(dupAfterRestore.status, 'deduped', '恢复归档条目后紧接着写同句，查重预筛不得漏检');
    assert.equal(dupAfterRestore.id, target.id);

    // ② writeMany 单事务原子性 + 外部改盘后 tidyProcessLogs / closeLoopEntry / addPrinciple 不落空在脱钩旧对象上
    const batch = await store.writeMany([
      { kind: 'fact', text: 'v0.10.0 新增：旧版过程记录一' },
      { kind: 'fact', text: 'v0.10.1 修复：旧版过程记录二' },
    ]);
    assert.equal(batch.filter((r) => r.status === 'created').length, 2);
    const loopRes = await store.openLoopEntry({ text: '核查跨进程落盘锁后同步', openedBy: 'user' });

    // 模拟另一个进程往磁盘追加了一条新证据记忆
    const externalDisk = JSON.parse(await readFile(file, 'utf8'));
    const extEvidenceId = 'ext-ev-001';
    externalDisk.memories.push({
      ...externalDisk.memories[0],
      id: extEvidenceId,
      kind: 'world',
      text: '跨进程刚落盘的外部实测证据',
      status: 'active',
      createdAt: Date.now() + 5,
      updatedAt: Date.now() + 5,
    });
    await writeFile(file, `${JSON.stringify(externalDisk, null, 2)}   \n`, 'utf8');

    // addPrinciple 必须在 #mutate 同步磁盘后再核验 evidence，不能拿未同步旧内存报错
    const pAdded = await store.addPrinciple({
      text: '写前先同步磁盘再校验引用',
      reason: '防跨进程误判缺证据',
      evidence: [extEvidenceId],
    });
    assert.equal(pAdded.ok, true);

    // 再次模拟外部微调磁盘，验证 closeLoopEntry 与 tidyProcessLogs 真正写进新 state 而非脱钩孤儿
    const disk2 = JSON.parse(await readFile(file, 'utf8'));
    disk2.meta.touchSeq = 2;
    await writeFile(file, `${JSON.stringify(disk2, null, 2)}     \n`, 'utf8');
    await store.closeLoopEntry({ id: loopRes.loop.id, reason: '已在锁内重取引用' });
    assert.equal(store.openLoops().length, 0, '磁盘重载后 closeLoopEntry 必须真正关掉新 state 里的话头');

    const disk3 = JSON.parse(await readFile(file, 'utf8'));
    disk3.meta.touchSeq = 3;
    await writeFile(file, `${JSON.stringify(disk3, null, 2)}       \n`, 'utf8');
    const tidied = await store.tidyProcessLogs({ apply: true });
    assert.equal(tidied.archived, 2);
    assert.equal(
      store.active().some((r) => r.text.includes('旧版过程记录')),
      false,
      '磁盘重载后 tidyProcessLogs 必须真正把新 state 里的过程记录归档',
    );
  } finally {
    await cleanup();
  }

  // ③ 宿主侧：tune 修改 summaryProvider/Model 立即贯通 summarizer；只读工具自动 sync 外部改盘；关窗退出补跑散场回味
  const hostDir = await mkdtemp(join(tmpdir(), 'loom-host-sync-'));
  const hostStoreFile = join(hostDir, 'store.json');
  const seenProviders = [];
  let reflectCount = 0;
  const mockLlm = {
    async listProviders() {
      return ['auto-p'];
    },
    async listModels() {
      return ['auto-m'];
    },
    async prepareCall(config) {
      seenProviders.push(`${config.provider}/${config.model}`);
      return { config };
    },
    async *stream(req) {
      if (req.purpose === 'memory-loom-reflection') {
        reflectCount += 1;
        yield { type: 'text-delta', text: '关窗前把这段深聊的余音留在了私人本里。' };
      } else {
        yield { type: 'text-delta', text: '按面板新路由生成的摘要。' };
      }
      yield { type: 'finish', reason: { kind: 'stop' } };
    },
  };

  const host = makeHostCtx(mockLlm);
  const callHttp = async (method, path, body) => {
    const route = host.routes[0];
    const chunks = body === undefined ? [] : [Buffer.from(JSON.stringify(body), 'utf8')];
    const req = {
      method,
      url: path,
      async *[Symbol.asyncIterator]() {
        for (const c of chunks) yield c;
      },
    };
    let status = 200;
    let raw = '';
    const res = {
      headersSent: false,
      writeHead(code) {
        status = code;
        this.headersSent = true;
      },
      end(payload = '') {
        raw = Buffer.isBuffer(payload) ? payload.toString('utf8') : String(payload);
      },
    };
    await route.handler(req, res);
    return { status, json: raw.length > 0 ? JSON.parse(raw) : null };
  };

  try {
    apply(host.ctx, { storePath: hostStoreFile, offStageMinTurns: 2, offStageCooldownMs: 0 });
    await callHttp('POST', '/memory-loom/api/tune', {
      patch: { summaryProvider: 'tuned-provider', summaryModel: 'tuned-model' },
    });
    const trySum = await callHttp('POST', '/memory-loom/api/summarize', {
      topic: '路由热更新',
      points: ['要点一', '要点二'],
    });
    assert.equal(trySum.json.ok, true);
    assert.ok(seenProviders.includes('tuned-provider/tuned-model'), '面板 tune 改完的 provider/model 必须真实传进 summarizer');
    const stateAfterTune = await callHttp('GET', '/memory-loom/api/state');
    assert.equal(stateAfterTune.json.summarize.provider, 'tuned-provider');
    assert.equal(stateAfterTune.json.summarize.model, 'tuned-model');

    // 外部 CLI 进程直接改写 store.json → 只读 memory_search / memory_stats 无需等下次写入即刻可见
    const cliStore = new MemoryStore({ storePath: hostStoreFile });
    await cliStore.open();
    await cliStore.write({ kind: 'world', text: '外部命令行直接写入的新世界设定' });
    const searchTool = host.tools.find((t) => t.name === 'memory_search');
    const statsTool = host.tools.find((t) => t.name === 'memory_stats');
    const statsNow = await statsTool.execute({});
    assert.equal(statsNow.active, 1, 'memory_stats 应自动 sync 到外部进程刚写入的条目');
    const searchNow = await searchTool.execute({ query: '外部命令行 新世界设定' });
    assert.equal(searchNow.results.length, 1, 'memory_search 应自动 sync 到外部进程刚写入的条目');

    // 深聊 2 轮后不切新会话，直接 dispose 关窗 → 应自动触发散场独处回味
    const preStep = host.listeners.find((l) => l.event === 'agent/pre-step').handler;
    for (let turn = 1; turn <= 2; turn += 1) {
      await preStep({ step: 1, agent: { session: { id: 'closing-chat' } } }, async () => ({
        kind: 'continue',
        messages: [{ role: 'user', content: [{ type: 'text', text: `关窗前深聊第 ${turn} 句` }] }],
      }));
    }
    await host.dispose();
    assert.equal(reflectCount, 1, '深聊后直接退出宿主也应补跑散场回味');
    const priv = await readNote({ dir: defaultPrivateDir({ storePath: hostStoreFile }) });
    assert.match(priv.text, /关窗前把这段深聊的余音/);
  } finally {
    await host.dispose().catch(() => {});
    await rm(hostDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 60 });
  }
});

test('过期约束退租闭环：空 query 列出全部在岗约束、已松绑约束不混入检索、forget 归档立即释放常驻预算', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'loom-constraint-exit-'));
  const file = join(dir, 'store.json');
  const host = makeHostCtx();
  try {
    apply(host.ctx, { storePath: file });
    const memWrite = host.tools.find((t) => t.name === 'memory_write');
    const memSearch = host.tools.find((t) => t.name === 'memory_search');
    const memForget = host.tools.find((t) => t.name === 'memory_forget');

    // 写入 10 条约束，并把第一条用 supersedes 替换掉（变成 relaxedAt != null 的旧约束）
    const oldSalary = await memWrite.execute({
      kind: 'constraint',
      text: '旧薪资口径报 15-18K，不许临场改。',
    });
    const newSalary = await memWrite.execute({
      kind: 'constraint',
      text: '新薪资口径报 18-22K，底线 15K。',
      supersedes: [oldSalary.id],
    });
    const interview = await memWrite.execute({
      kind: 'constraint',
      text: '面试题超过 4 小时只交架构图，不交可运行成品。',
    });
    const extraIds = [];
    for (let i = 1; i <= 7; i += 1) {
      const r = await memWrite.execute({ kind: 'constraint', text: `测试在岗红线第 ${i} 条：保持单一真源。` });
      assert.equal(r.status, 'created');
      extraIds.push(r.id);
    }

    // ① 空 query + kinds=['constraint']：一次列出全部 9 条在岗约束（突破默认 8 条上限），且绝不含已松绑的 oldSalary
    const listed = await memSearch.execute({ query: '', kinds: ['constraint'] });
    assert.equal(listed.results.length, 9, '9 条在岗约束应一次全部列出，不该被默认 limit=8 截断');
    assert.ok(
      !listed.results.some((r) => r.id === oldSalary.id),
      '已被 supersedes 松绑的旧约束不得出现在在岗约束列表中',
    );
    assert.ok(listed.results.some((r) => r.id === newSalary.id && r.score === 1));
    assert.ok(listed.results.some((r) => r.id === interview.id && r.score === 1));

    // ② 带关键词检索（即使默认 includeArchived=true）：已松绑旧约束也不得冒充在岗约束混入
    const byWord = await memSearch.execute({ query: '薪资 口径', kinds: ['constraint'] });
    assert.ok(byWord.results.some((r) => r.id === newSalary.id), '在岗新薪资口径应命中');
    assert.ok(
      !byWord.results.some((r) => r.id === oldSalary.id),
      '已松绑旧约束即使 includeArchived=true 也不该混入检索',
    );

    // ③ 对过期阶段的两条约束调 memory_forget 退租 → 立刻从在岗列表消失，仅在带关键词检索时标为已归档
    const f1 = await memForget.execute({ id: newSalary.id, reason: '求职阶段已结束' });
    const f2 = await memForget.execute({ id: interview.id, reason: '求职阶段已结束' });
    assert.equal(f1.found, true);
    assert.equal(f2.found, true);

    const listedAfter = await memSearch.execute({ query: '', kinds: ['constraint'] });
    assert.equal(listedAfter.results.length, 7, '归档两条求职约束后，在岗列表应只剩 7 条');
    assert.ok(!listedAfter.results.some((r) => r.id === newSalary.id || r.id === interview.id));

    const archivedHit = await memSearch.execute({ query: '面试题 架构图', kinds: ['constraint'] });
    assert.equal(archivedHit.results.length, 1);
    assert.equal(archivedHit.results[0].archived, true, '手动归档的约束在追溯检索里应明确带 archived=true');
    const rendered = memSearch.output.render({}, archivedHit)[0].text;
    assert.match(rendered, /已归档/, 'render 文本应把归档状态直白标出来');
  } finally {
    await host.dispose().catch(() => {});
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 60 });
  }
});

test('三步拟人化升级闭环：真源缺陷修复、ACT-R 联想与情绪轻通道、共享黑话与独处回声', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'loom-humanlike-v3-'));
  const file = join(dir, 'store.json');
  const privDir = defaultPrivateDir({ storePath: file });
  let capturedReflectMessages = null;
  const mockLlm = {
    async listProviders() {
      return ['deepseek-official'];
    },
    async listModels() {
      return ['deepseek-chat'];
    },
    async prepareCall(config) {
      return { config };
    },
    async *stream(req) {
      capturedReflectMessages = req.messages;
      yield { type: 'text-delta', text: '昨晚还在纠结的事，今天突然顺了。' };
      yield { type: 'finish', reason: { kind: 'stop' } };
    },
  };
  const host = makeHostCtx(mockLlm);
  try {
    apply(host.ctx, { storePath: file, autoCapture: false, offStageCooldownMs: 0 });
    const memWrite = host.tools.find((t) => t.name === 'memory_write');
    const memSelf = host.tools.find((t) => t.name === 'memory_self');
    const preStep = host.listeners.find((l) => l.event === 'agent/pre-step').handler;

    // ① 一次性提醒不再焊死进永久 constraint，孤立指代改口不入库；describeAge 支持粗粒度月份
    assert.equal(classifyExplicit('别忘了今晚不能喝咖啡').kind, 'fact', '带「今晚」的一次性提醒不该焊死进永久 constraint');
    assert.equal(classifyExplicit('以后都不能用硬编码密码').kind, 'constraint', '带「以后都」的长期禁令仍入 constraint');
    assert.equal(classifyDecision('换成左边那个'), null, '脱离上文的纯指代孤句不入长期库');
    assert.equal(describeAge(Date.now() - 90 * DAY), '约 3 个月前');
    assert.equal(describeElapsedGap(14 * DAY), '约 2 周');
    assert.equal(describeElapsedGap(400 * DAY), '约 1 年', '别后时距超过一年该说年，不该说「约 13 个月」');
    assert.equal(needsRecallContext('好累啊想去喝一杯'), false, '短句切情绪话题时不硬拼上一轮技术尾巴');
    assert.equal(needsRecallContext('那这个怎么改'), true, '指代追问仍借上一轮上下文');

    // ② subject 进倒排索引 + 共享黑话 aliases 零向量接暗语 + validUntil 过期降权标注 + episode tone 质感
    const subjItem = await memWrite.execute({
      kind: 'world',
      subject: '方舟星图',
      aliases: ['那张网', '星仪'],
      text: '底层渲染采用离屏双缓冲，切换缩放不闪烁',
    });
    assert.equal(subjItem.status, 'created');
    const planExpired = await memWrite.execute({
      kind: 'fact',
      text: '下周三上午十点向技术总监做方案汇报',
      validUntil: '2026-01-10',
    });
    const epWithTone = await memWrite.execute({
      kind: 'episode',
      text: '熬夜调通了三维星空的第一帧',
      scene: '深夜桌面端',
      tone: '通宵跑通后的痛快',
      significance: 5,
    });
    assert.equal(epWithTone.status, 'created');

    const store = new MemoryStore({ storePath: file });
    await store.open();
    // 搜 subject 名（正文里没出现「方舟星图」）也能精准命中
    const bySubject = store.search('方舟星图怎么渲染');
    assert.ok(bySubject.some((hit) => hit.id === subjItem.id), 'subject 纳入倒排索引后应可直接命中');
    // 搜共享黑话「那张网」也能零向量命中「方舟星图」
    const bySlang = store.search('那张网会不会闪烁');
    assert.ok(bySlang.some((hit) => hit.id === subjItem.id), '双人共享黑话 aliases 应双向展开命中对应记忆');

    // validUntil 过期后自动降权并附「已过期限待确认」标注，且 sleepDigest 只出只读提案
    const expRecall = store.buildRecall('技术总监方案汇报', { now: Date.parse('2026-06-01T10:00:00Z') });
    const expFacts = expRecall.blocks.find((b) => b.name === 'facts');
    assert.match(expFacts.text, /原定 2026-01-10，已过期限待确认/);
    assert.ok(store.sleepDigest(Date.parse('2026-06-01T10:00:00Z')).expiredForesights.some((x) => x.id === planExpired.id));

    // episodes 块展示 tone 且合并单括号；slot 超过 7 天未更新自动提示更新于 N 天前
    const slotRes = await memWrite.execute({ kind: 'slot', entity: '项目', attr: '进度', text: '联调中' });
    await store.sync();
    store.state.slots.find((s) => s.id === slotRes.id).updatedAt = Date.now() - 10 * DAY;
    const contractNow = buildContractBlocks(store.state, store.cfg);
    assert.match(contractNow.blocks.find((b) => b.name === 'slots').text, /更新于 10 天前/);
    assert.match(contractNow.blocks.find((b) => b.name === 'episodes').text, /深夜桌面端 · 通宵跑通后的痛快/);

    // ③ 范式 B 陪伴底色：companion 模式常驻 2 条生活近况（【近况与余温】）与【记忆目录】，零情绪正则接住任何自然倾诉；纯寒暄不触发动态 BM25 检索
    const compStore = new MemoryStore({ storePath: file, profile: 'companion' });
    await compStore.open();
    const moodRecall = compStore.buildRecall('今天累死了，整个人一点干劲都没有，好烦啊');
    assert.ok(moodRecall.blocks.some((b) => b.name === 'warmth'), 'companion 常驻生活近况应托住自然倾诉而非空手失忆');
    assert.ok(moodRecall.blocks.some((b) => b.name === 'memory-index'), '应附带极薄【记忆目录】提示按需检索');
    const plainHi = compStore.buildRecall('明白了');
    assert.equal(plainHi.gate.budget, 0, '3 字停用词拆成 2 字后，「明白了」不再穿透读闸门');
    assert.equal(plainHi.size.entries, 0, '纯寒暄不触发动态语义检索');

    // ④ 超过 48h 久别重逢仍真实展示别后时距（不再被 48h 误归零）+ 提醒块收进 </memory-loom> 内部可被彻底剥离
    const rawState = JSON.parse(await readFile(file, 'utf8'));
    rawState.recall = { last: { at: Date.now() - 14 * DAY, sessionId: 'old-session' }, count: 1 };
    await writeFile(file, `${JSON.stringify(rawState, null, 2)}\n`, 'utf8');
    const reunion = await preStep(
      { agent: { session: { id: 'reunion-session' } }, step: 1, turn: 1, signal: { aborted: false } },
      async () => ({ kind: 'continue', messages: [{ role: 'user', content: [{ type: 'text', text: '嗨，好久不见' }] }] }),
    );
    const reunionText = reunion.messages.at(-1).content[0].text;
    assert.match(reunionText, /距上次对话：约 2 周/, '隔两周久别重逢必须真实感知时距，不再归零');
    assert.equal(reunionText.includes('【上次散场前留下的余温】'), false, '超过 48h 不再强塞短时余温');
    const stripped = stripHostBoilerplate(`${reunionText}\n\n【写入提醒】测试剥离\n真正的用户问题`);
    assert.equal(stripped, '真正的用户问题', '整块记忆与提醒必须被 stripHostBoilerplate 彻底剥干净');

    // ⑤ ACT-R 间隔效应：跨天多次想起比单次连刷权重更高
    const nowTs = Date.now();
    const spaced = weightOf({ createdAt: nowTs - 20 * DAY, recallTimestamps: [nowTs - 15 * DAY, nowTs - 7 * DAY, nowTs - 1 * DAY] }, nowTs);
    const once = weightOf({ createdAt: nowTs - 20 * DAY, recallTimestamps: [nowTs - 1 * DAY] }, nowTs);
    assert.ok(spaced > once, 'ACT-R 跨天间隔重温权重必须高于单次激活');

    // ⑥ 悬而未决张力（2:2 摇摆）在 memory_self(read) 温和呈现 + 独处回味带昨日私记回声
    for (let i = 0; i < 4; i += 1) {
      await memWrite.execute({
        kind: 'choice',
        text: `第 ${i + 1} 次纠结节奏`,
        choiceA: '直接摊牌说透',
        choiceB: '留点余地慢慢聊',
        choicePicked: i % 2 === 0 ? 'a' : 'b',
        choiceAxis: '直白／留白',
      });
    }
    const selfRead = await memSelf.execute({ action: 'read' });
    assert.ok(
      selfRead.notes.some((n) => n.includes('悬而未决的张力') && n.includes('留白') && n.includes('直白') && n.includes('2:2')),
      '五五开摇摆取舍应作为悬而未决张力浮现',
    );
    assert.ok(selfRead.notes.some((n) => n.includes('隔夜消化提案')), '过期前瞻记忆应在 selfRead 里出只读隔夜消化提案');

    await appendNote({ dir: privDir, day: '2026-12-13', text: '昨天发现自己对留白还是拿不准。', consumeChance: false });
    const recent = await recentNotes({ dir: privDir, limit: 2 });
    assert.equal(recent.length, 1);
    const refl = await runOffStageReflection({
      llmService: mockLlm,
      route: { provider: 'deepseek-official', model: 'deepseek-chat' },
      exchanges: [
        { user: '今天聊聊留白和直白的分寸', assistant: '我觉得看对方当下累不累' },
        { user: '确实，累的时候别硬讲道理', assistant: '嗯，先陪着再说事' },
      ],
      privateDir: privDir,
    });
    assert.equal(refl.ok, true);
    assert.match(JSON.stringify(capturedReflectMessages), /昨天发现自己对留白还是拿不准/, '散场独处回味应带入昨日私记回声');
  } finally {
    await host.dispose();
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 60 });
  }
});

test('memory_private 渲染：status / open / close 都不该拼出 undefined 前缀', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'loom-priv-render-'));
  const file = join(dir, 'store.json');
  const host = makeHostCtx();
  try {
    apply(host.ctx, { storePath: file, autoCapture: false });
    const priv = host.tools.find((tool) => tool.name === 'memory_private');
    assert.ok(priv, 'memory_private 工具应已注册');
    const render = (action, value) => priv.output.render({ action }, value)[0].text;

    // 空账：status 以前返回 text:'' 却走「day：正文」模板，拼出 "undefined：\n（空）"
    const idle = await priv.execute({ action: 'status' });
    const idleText = render('status', idle);
    assert.equal(idleText.includes('undefined'), false, `status 空账渲染漏出 undefined：${idleText}`);
    assert.ok(idleText.includes('现在没有欠着的事'));

    // 有账：status / open / close 都没有 day 字段，却带着 text 字段
    const opened = await priv.execute({ action: 'open', text: '回去看那辆不存在的车' });
    assert.equal(render('open', opened).includes('undefined'), false, 'open 渲染漏出 undefined');
    assert.ok(render('open', opened).includes('回去看那辆不存在的车'));

    const busy = await priv.execute({ action: 'status' });
    const busyText = render('status', busy);
    assert.equal(busyText.includes('undefined'), false, `status 有账渲染漏出 undefined：${busyText}`);
    assert.ok(busyText.includes('回去看那辆不存在的车'));

    const closed = await priv.execute({ action: 'close', reason: '不看了' });
    assert.equal(render('close', closed).includes('undefined'), false, 'close 渲染漏出 undefined');
    assert.ok(render('close', closed).includes('关掉了'));

    // wake 空账时不再吐两条几乎一字不差的 note
    const woke = await priv.execute({ action: 'wake' });
    assert.ok(render('wake', woke).includes('手里没有欠着的事'));
    assert.equal(woke.notes.some((note) => note.includes('没有欠账要结')), false, 'wake 空账不该复读第二条同义 note');
  } finally {
    await host.dispose();
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 60 });
  }
});

test('满仓独立联想位量纲：topK 已被直接命中填满时，显式 sources 因果邻居（score≈0.5）仍能顺藤摸瓜带出', async () => {
  const { store, cleanup } = await makeTempStore({ recallTopK: 2 });
  try {
    const rootCause = await store.write({ kind: 'fact', text: '底层采用零拷贝环形缓冲区避免内存抖动' });
    await store.write({
      kind: 'fact',
      text: '音频渲染管线开启实时重采样与防爆音限幅',
      sources: [rootCause.id],
    });
    await store.write({
      kind: 'fact',
      text: '音频渲染管线支持多声道空间混音与增益校准',
    });
    const recall = store.buildRecall('音频渲染管线 限幅 空间混音 延迟');
    const factsBlock = recall.blocks.find((b) => b.name === 'facts');
    assert.ok(factsBlock !== undefined);
    assert.ok(
      factsBlock.ids.includes(rootCause.id),
      '满仓时显式 sources 因果边邻居应走独立联想位带出，不再被过高的 1.2 门槛卡死',
    );
  } finally {
    await cleanup();
  }
});

test('面板快照带 recallHits 与 tone：衰减曲线别退化成按 hits 画', async () => {
  const { store, cleanup } = await makeTempStore();
  try {
    const row = await store.write({
      kind: 'episode',
      text: '一起把放映机搭起来看那部片子',
      scene: '第一次看视频',
      tone: '克制但有点兴奋',
      significance: 4,
    });
    const found = store.snapshot().memories.find((item) => item.id === row.id);
    assert.ok(found !== undefined);
    assert.equal(typeof found.recallHits, 'number', '快照漏了 recallHits，面板曲线只能退回按 hits 画');
    assert.equal(found.tone, '克制但有点兴奋', '快照漏了 tone，面板的情感护盾就永远不生效');
    assert.equal(typeof store.snapshot().memories[0].recallHits, 'number', '槽位行也要有同名字段，否则面板读出 undefined');
  } finally {
    await cleanup();
  }
});

test('0.83.0 会诊裁决与深层 Bug 回归：防跨项目串台 + 摘要直评 + 双轨久别 + 7天话头折叠 + 契约对齐', async () => {
  const { dir, file, store, cleanup } = await makeTempStore({ recallTopK: 2, worldTopK: 2, compactAt: 0 });
  try {
    const now = Date.parse('2026-12-17T12:00:00Z');

    // ① #normalizeShape 必须在 ...row 之后规范化 subject（脏空白与超长字符串不得盖回原值）
    const dirtyRow = await store.write({ kind: 'fact', text: '旧识测试规范化主体的样本条目', subject: '合法主体' });
    const rawJson = JSON.parse(await readFile(file, 'utf8'));
    rawJson.memories.find((m) => m.id === dirtyRow.id).subject = '   ';
    rawJson.memories.push({
      id: 'mem-overlong-subj',
      kind: 'fact',
      text: '一条超长脏主体的历史记忆样本',
      subject: `  ${'甲'.repeat(60)}  `,
      createdAt: now - 2 * DAY,
      updatedAt: now - 2 * DAY,
      status: 'active',
    });
    await writeFile(file, `${JSON.stringify(rawJson, null, 2)}\n`, 'utf8');
    const reopened = new MemoryStore({ storePath: file, recallTopK: 2, worldTopK: 2, compactAt: 0 });
    await reopened.open();
    assert.equal(reopened.byId(dirtyRow.id).subject, null, '纯空白 subject 重载后必须归为 null');
    assert.equal(reopened.byId('mem-overlong-subj').subject, '甲'.repeat(40), '超长带空格 subject 必须 trim 并截断到 40 字');
    assert.deepEqual(reopened.state.recall.sessions, {}, '老库无 recall.sessions 时应补空对象');

    // ② 跨项目主体软降权 + coActivate 禁建跨项目边 + 读侧跳过老跨项目边 + 冻结共激活 2 跳扩散 + 满仓共激活不再强插 +1
    const a1 = await reopened.write({
      kind: 'world',
      subject: 'old-acquaintance',
      text: 'old-acquaintance 的语音交互采用本地流式转写引擎',
    });
    const b1 = await reopened.write({
      kind: 'world',
      subject: 'dsh-memory-loom',
      text: '记忆引擎的本地流式转写方案支持断点续传',
    });
    const b2 = await reopened.write({
      kind: 'world',
      subject: 'dsh-memory-loom',
      text: '记忆引擎的本地流式转写采用单文件 JSON 原子提交',
    });
    const bCrossRef = await reopened.write({
      kind: 'world',
      subject: 'dsh-memory-loom',
      text: '本记忆插件的前身就是 old-acquaintance，沿用了四层模型',
    });
    const legacyNoSubj = await reopened.write({
      kind: 'world',
      text: '无主体老条目记录本地流式转写的基础参数',
    });

    const hits = reopened.search('old-acquaintance 的本地流式转写', { kinds: ['world'], threshold: 0.1, now });
    const hitA = hits.find((h) => h.id === a1.id);
    const hitB = hits.find((h) => h.id === b1.id);
    const hitCross = hits.find((h) => h.id === bCrossRef.id);
    const hitLegacy = hits.find((h) => h.id === legacyNoSubj.id);
    assert.ok(hitA && hitLegacy, '目标主体与 subject=null 老条目应正常命中');
    assert.ok(hitCross, '正文显式提及目标主体的跨项目条目不得被误杀');
    if (hitB) {
      assert.ok(hitA.score > hitB.score, '点名 old-acquaintance 时，另一主体且未提目标主体的候选必须被软降权排后');
    }

    // coActivate 禁止不同非空 subject 之间建边
    await reopened.coRecall([a1.id, b1.id]);
    assert.equal(
      reopened.state.edges.some((e) => (e.a === a1.id && e.b === b1.id) || (e.a === b1.id && e.b === a1.id)),
      false,
      '不同非空 subject 之间绝不建共激活边',
    );
    // 就算老库已存在跨项目强边，读侧顺藤摸瓜也必须跳过
    reopened.state.edges.push({ a: a1.id, b: b2.id, w: 4.0, at: now });
    // 同项目 2 跳共激活链路：b1 --(coact)--> b2 --(coact)--> b3，冻结共激活 2 跳扩散，不捞 b3
    const b3 = await reopened.write({
      kind: 'world',
      subject: 'dsh-memory-loom',
      text: '星云渲染着色器的远景光晕衰减曲线配置',
    });
    reopened.state.edges.push({ a: b1.id, b: b2.id, w: 3.5, at: now });
    reopened.state.edges.push({ a: b2.id, b: b3.id, w: 3.5, at: now });
    const recNoCross = reopened.buildRecall('old-acquaintance 本地流式转写', { now });
    assert.equal(
      recNoCross.hits.some((h) => h.id === b2.id && h.associative === true),
      false,
      '读侧必须跳过老库遗留的跨项目共激活边',
    );
    const recNo2HopCoact = reopened.buildRecall('dsh-memory-loom 断点续传 原子提交', { now });
    assert.equal(
      recNo2HopCoact.hits.some((h) => h.id === b3.id && h.associative === true),
      false,
      '满仓时共激活边不得破限 +1 加塞，也不得做共激活 2 跳扩散',
    );

    // ③ associative / weak 命中绝不反向写入 row.contexts（斩断污染 primingBonus 的自激环）
    await reopened.recordRecall({
      query: '测试语境隔离',
      sessionId: 'sess-alpha',
      at: now,
      gate: { list: ['火星', '火箭'] },
      hits: [
        { id: a1.id, score: 0.65, associative: false, weak: false },
        { id: b1.id, score: 0.4, associative: true, weak: false },
        { id: b2.id, score: 0.2, associative: false, weak: true },
      ],
      blocks: [],
      size: { chars: 0, blocks: 0, entries: 0 },
    });
    assert.ok((reopened.byId(a1.id).contexts ?? []).length >= 1, '直接强命中应记入 contexts');
    assert.equal((reopened.byId(b1.id).contexts ?? []).length, 0, 'associative 联想命中绝不污染 contexts');
    assert.equal((reopened.byId(b2.id).contexts ?? []).length, 0, 'weak 弱相关命中绝不污染 contexts');
    assert.equal(reopened.state.recall.sessions['sess-alpha'], now, 'recordRecall 应持久化各会话最后活跃时间');

    // ④ coverageScore：全新 ASCII 项目名 OOV 阻尼 + 跨项目高频泛词 0.25x 降权，不再虚高打到 1.0
    const docs = [];
    for (let i = 0; i < 12; i += 1) {
      docs.push({ id: `d${i}`, text: `插件 记忆 方案 模块${i} 实现细节` });
    }
    const corpus = buildCorpus(docs);
    const oovScore = coverageScore(['novaproj', '插件', '方案'], ['插件', '方案', '模块0'], corpus);
    assert.ok(oovScore < 0.7, `新项目 OOV 英文词 + 高频泛词不应打出虚高覆盖分（实际 ${oovScore}）`);

    // ⑤ 摘要检索直评：即使有 8 条高分普通记忆，相关摘要也不再被 limit:6 挤掉
    for (let i = 0; i < 8; i += 1) {
      await reopened.write({
        kind: 'fact',
        text: `量子引力计算框架第 ${i} 号参数校准结论与基准数据`,
      });
    }
    reopened.state.summaries.push({
      id: 'sum-quantum',
      source: 'compact',
      topic: '量子引力计算框架',
      text: '早期阶段已验证量子引力计算框架的数值稳定性与收敛边界',
      memberIds: ['m1', 'm2', 'm3'],
      memberCount: 3,
      createdAt: now - 5 * DAY,
    });
    const recWithSummary = reopened.buildRecall('量子引力计算框架参数校准与数值稳定性', { now });
    const sumBlock = recWithSummary.blocks.find((b) => b.name === 'summary');
    assert.ok(sumBlock !== undefined && sumBlock.ids.includes('sum-quantum'), '相关摘要应直评命中，不被 6 条普通记忆挤出');

    // ⑥ loopsBlockOf 7 天过期折叠 + 首条超预算永不返回 null + analyzeGrowth 透传 options.now 与契约逐字对齐
    const loopsFixture = [
      { id: 'lp-fresh', text: '下午确认旧识语音接口', openedAt: now - 2 * DAY, openedBy: 'model', closedAt: null },
      { id: 'lp-old-1', text: '上个月随口提过的插件换肤', openedAt: now - 10 * DAY, openedBy: 'model', closedAt: null },
      { id: 'lp-old-2', text: '另一条挂满两周没动的话头', openedAt: now - 14 * DAY, openedBy: 'model', closedAt: null },
    ];
    const folded = loopsBlockOf(loopsFixture, { loopStaleDays: 7 }, now);
    assert.ok(folded !== null);
    assert.match(folded.text, /旧识语音接口/, '< 7 天话头应正常展开');
    assert.equal(folded.text.includes('插件换肤'), false, '>= 7 天陈旧话头正文应折叠收口');
    assert.match(folded.text, /另有 2 条挂满 7 天未推进/, '陈旧话头应合并为一行复盘提示');

    const overBudgetFirst = loopsBlockOf(
      [{ id: 'lp-long', text: '这是一条非常长的话头远远超过了只有二十个字的预算测试线', openedAt: now - DAY, openedBy: 'model', closedAt: null }],
      { loopBlockBudget: 20, loopStaleDays: 7 },
      now,
    );
    assert.ok(overBudgetFirst !== null && /还有 1 条/.test(overBudgetFirst.text), '首条即超预算时也不许静默返回 null');

    reopened.state.loops = loopsFixture;
    const contractAtNow = buildContractBlocks(reopened.state, reopened.cfg, { now });
    const growthAtNow = analyzeGrowth(reopened.state, { contract: reopened.cfg, now });
    assert.equal(
      growthAtNow.contract.blocks.find((b) => b.name === 'loops')?.text,
      contractAtNow.blocks.find((b) => b.name === 'loops')?.text,
      'analyzeGrowth 必须透传 options.now，确保契约读数与真实注入逐字一致',
    );
  } finally {
    await cleanup();
  }
});

test('双轨久别感知：并行会话活跃后回到 40 小时前老会话，单句自然提示且绝不双打卡', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'loom-dual-gap-'));
  const file = join(dir, 'store.json');
  const host = makeHostCtx();
  try {
    apply(host.ctx, { storePath: file, autoCapture: false });
    const preStep = host.listeners.find((l) => l.event === 'agent/pre-step').handler;
    const memWrite = host.tools.find((t) => t.name === 'memory_write');
    await memWrite.execute({ kind: 'fact', text: '双轨会话久别测试用的锚点记忆条目' });

    const now = Date.now();
    const rawState = JSON.parse(await readFile(file, 'utf8'));
    // 全局最近对话是 5 分钟前（来自另一个并行会话 sess-b），但 sess-a 已经 40 小时没续了
    rawState.recall = {
      last: { at: now - 5 * 60_000, sessionId: 'sess-b' },
      count: 3,
      sessions: {
        'sess-a': now - 40 * 3_600_000,
        'sess-b': now - 5 * 60_000,
      },
    };
    await writeFile(file, `${JSON.stringify(rawState, null, 2)}\n`, 'utf8');

    const res = await preStep(
      { agent: { session: { id: 'sess-a' } }, step: 1, turn: 2, priorTotalTurns: 2, signal: { aborted: false } },
      async () => ({ kind: 'continue', messages: [{ role: 'user', content: [{ type: 'text', text: '我们继续聊双轨会话久别测试' }] }] }),
    );
    const text = res.messages.at(-1).content[0].text;
    assert.match(text, /回到这条隔了约 1 天没续的对话/, '回到隔了 40 小时的老会话应提示该会话自身的休眠时长');
    assert.equal(text.includes('距上次对话：'), false, '绝不与全局久别双打卡');

    // 直接测 renderInjection 的单句互斥约束
    const rendered = renderInjection(
      [{ title: '【想起来的事】', text: '- 测试' }],
      now,
      { elapsedMs: 3 * 3_600_000, sessionGapMs: 40 * 3_600_000 },
    );
    assert.match(rendered, /距上次对话：/);
    assert.equal(rendered.includes('回到这条隔了'), false, 'elapsedMs 生效时只说一句全局久别，绝不双打卡');
  } finally {
    await host.dispose();
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 60 });
  }
});
