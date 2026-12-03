import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { MemoryStore, buildContractBlocks } from '../lib/store.js';
import { analyzeGrowth, contractCost, growthCurve } from '../lib/growth.js';
import { computeHealth } from '../lib/health.js';
import { apply, renderInjection, runOffStageReflection } from '../lib/index.js';
import { defaultPrivateDir, openLoop, closeLoop, readNote, wake } from '../lib/private.js';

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
    const second = await store.write({
      kind: 'constraint',
      text: '面试题只交架构图、关键片段与测试思路，不交可运行实现；不接对方账号与真实数据，不连他们环境',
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
    assert.match(narrativeBlock.text, /立论证据已变动，待重核/, '注入的自我块应如实反映证据动摇');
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
  const { store, cleanup } = await makeTempStore();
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
    const notedRes = await runOffStageReflection({
      llmService: mockLlm,
      route: { provider: 'deepseek-official', model: 'deepseek-chat' },
      prompts: ['今天改了架构', '去掉了静默覆盖'],
      privateDir: privDir,
    });
    assert.equal(notedRes.action, 'noted');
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
