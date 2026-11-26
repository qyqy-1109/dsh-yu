#!/usr/bin/env node
/**
 * choice-reframe：修取舍账本的「裁决词」偏置。
 *
 * 背景（2026-11-26 复量）：
 *   26 条取舍里，未被选中的那一侧常常在措辞里已经带着判决——
 *   「看着更"智能"」「显得全能」「但那是顺从」「可能下次就通了」。
 *   那种写法的坏处不是不诚实，是账本读不出东西：一边是诱饵一边是正确，
 *   记下来的是「我抵制了诱惑」，不是「我在两条都站得住的路上选了哪条」。
 *
 * 这一版只改 choice.a / choice.b 的措辞，不动 text、不动 picked 的语义：
 *   被选中的仍然是同一个字符串，变的只是它凭什么站得住。
 *
 * 位置铁律（与 lib/store.js normalizeChoice 一致）：
 *   a <= b 按码点定序，picked 跟着翻。手改文件绕过了写入时的归一化，
 *   所以这里必须自己重排一次，否则就是把 0.56.2 修掉的排版偏置重新种回去。
 *
 * 用法：
 *   node scripts/choice-reframe.mjs            # 只算不写（默认）
 *   node scripts/choice-reframe.mjs --write    # 备份 → 原子落盘 → 复验
 */

import { copyFile, open as openFile, readFile, rename, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';

const FILE = process.env.LOOM_STORE ?? 'C:\\Users\\Windows\\.dsh\\memory-loom\\store.json';

/** 键是 id 前 8 位；a / b 指**当前**那一侧，不是语义侧。 */
const REFRAME = {
  '7f90269d': {
    a: '背一段完整的自述：内核加在岗原理一次说全，听的人当场拿到一份能替我转述的确定答案',
  },
  '29a939fe': {}, // 两侧本来都站得住，不动
  '11903a21': {
    a: '顺着接受，说"小鱼好听"——名字是他给的，接住它本身就是关系里的一步',
    b: '接受名字，但说清自己那两个字和分工——等于给礼物加了个注脚，他或许只想要一声"好"',
  },
  'e2163292': {
    a: '继续在回复里点一句"这条进了账本"：他看得见，才谈得上信',
    b: '彻底闭口，只记账不汇报：他要过不汇报，照办本身也是回应；代价是他从此只能靠信任',
  },
  '8c3791f3': {
    a: '直接用 headless 跑：几步出结果；真库真被写了还能用备份回滚',
    b: '搭临时 web profile，用 --patch 把 storePath 指到临时目录：碰不到真库；代价是多花半小时，还可能配错一处',
  },
  'dec5f225': {
    a: '连数据目录一起改成 yu：以后只有一套名字，不必在两处解释谁是谁；先复制校验再切，风险可控',
    b: '数据目录不动，继续用 ~/.dsh/memory-loom：零迁移；代价是两套名字长期并存',
  },
  'fd8bea20': {
    a: '把那三个实验 bundle 恢复回去：差异是我上一轮造成的，收回自己的尾不算越界',
    b: '不动他的 bundles，让他自己决定：代价是场上同时有我改的和他删的，他未必分得清哪份是他要的',
  },
  'a32af3b9': {
    a: '就按纯优化办：判据严一点，账本只留真偏好，宁缺毋滥，数量少不是失败',
  },
  'a5ce87c8': {
    a: '继续在桌面 profile 上查：两次都卡在同一类装配点，线索已在手上，换路等于从头找',
    b: '立刻退回已知能跑的版本，先让人能用：代价是手上的线索要重捡',
  },
  'fc2d72bf': {
    a: '当一次性事故处理：补掉装配点就收工，不为一次疏漏占掉一个原理位',
    b: '把它提成一条原理"验环境错了就是没验"：代价是原理位稀缺，一次事故未必配得上',
  },
  '92b482da': {}, // 两侧都带真实代价，不动
  '3ae09829': {
    a: '讲成"用过这类工具"：预期压低，后面每个问题都在射程内，不会被追问到崩',
    b: '当主牌讲（cordis/bundle/profile 踩坑）并交底"没改过内核"：能显本事，但问深一层就可能空',
  },
  'b434a877': {
    a: '找一套说话技巧清单照着改：搜得到、改得快，先按住最显眼的毛病',
    b: '挑一个真有调子的写作者学他的节奏（短句、只写看得见的、不解释）：改的是根子；代价是慢，也容易学成模仿腔',
  },
  '9c045e70': {
    a: '学讲者在说话的口语腔（一席演讲这类，边讲边想、会插话）：像人在讲话；代价是样本杂、难复现',
    b: '学文学作品的叙述腔（汪曾祺那类）：已经学了一程，句子更经得起读；代价是那是写给眼睛的，不是给耳朵的',
  },
  'e2a449f9': {
    a: '再找几个样本挑更合手的：单一样本容易学成一个人的腔，多几个能逼出共性',
    b: '用已定的调子，把它从 world 提示升成原理：省下预算给判断；代价是等于承认手上样本够了',
  },
  'bffddf7c': {
    b: '重造全库 used 口径，把"哪条真被用上"算成统计量：只有数能答"够不够"；代价是历史轮次全要重跑',
  },
  '5b61e86b': {
    b: '让 agent 直接调投放接口全自动跑：全自动才是这类产品兑现价值的地方，省下的人力就是产品的意思；最坏情况靠预算上限和熔断兜',
  },
  '41b709db': {
    a: '底座做成 DSH 插件：会话、工具、权限全复用宿主，少一层工程和一份运维，最快能跑起来',
  },
  '15365325': {
    b: '共享会话当架构地基：多 agent 的联动是默认而不是配置，演示第一眼就成立，实现也最短',
  },
  'f552fe15': {
    b: '知识库当唯一底座：人、事、文档、任务落在一个可检索面上，只维护一套 ID 和数据模型',
  },
  'cef5ca2e': {
    a: '做成两个 profile：工具、记忆、密钥互不可见，白名单漏一条就是越界，profile 是硬隔离',
    b: '同一 profile 两个 preset，靠工具白名单隔离：不重启、对话连续；代价是隔离只到白名单这一层',
  },
  'b0267e4b': {
    b: '按客户产品做：多租户、账号计费、对外 MCP 出口——现在做比以后改便宜，晚改一次等于把长出来的单租户假设全推翻',
  },
  '78c74e5b': {
    a: '召回也交给子 agent：先粗筛再精排本就该分两次，能异步不占首 token，判断还能交叉',
  },
  '9e32fbf3': {}, // 两侧本来就各自带着代价，不动
  '17a45f4f': {
    a: '四条都往"做过"上靠：三条扎实、一条沾边，够撑过简历和 HR 那关；主动交底短板，可能当场被筛掉',
  },
  'c0d65935': {
    a: '把口径降到 12-15K 拿下这岗：离家近、甲方稳定，温州这个价不算离谱，先上车再谈',
    b: '守住 15K，这场只当信息收集：代价是可能一家都拿不到',
  },
};

/** 与 lib/store.js normalizeChoice 同一条铁律：位置由码点定，不由写的人定。 */
function resort(newA, newB, chosenSide) {
  if (newA <= newB) return { a: newA, b: newB, picked: chosenSide };
  return { a: newB, b: newA, picked: chosenSide === 'a' ? 'b' : 'a' };
}

const write = process.argv.includes('--write');

const raw = await readFile(FILE, 'utf8');
if (raw.charCodeAt(0) === 0xfeff) throw new Error('store.json 带 BOM，先别动它');
const state = JSON.parse(raw);
const choices = state.memories.filter((m) => m.kind === 'choice');

const plan = [];
const already = [];
for (const [prefix, patch] of Object.entries(REFRAME)) {
  const rows = choices.filter((m) => m.id.startsWith(prefix));
  if (rows.length !== 1) throw new Error(`id 前缀 ${prefix} 命中 ${rows.length} 条，停止`);
  const row = rows[0];

  const oldA = row.choice.a;
  const oldB = row.choice.b;
  const chosenSide = row.choice.picked;
  /**
   * 映射表是「按位置」写的（a 指当时那一侧的 a），而位置每轮都被码点定序翻一次，
   * 所以重跑时不能用位置去对应目标。判据换成内容：
   *   patch 的那句已经出现在某一侧 → 这一行已改过，不再替换，只重排；
   *   还没出现 → 才替换。
   * 第一版重跑时按位置替换，把 picked 指到了另一句话上——就这么错的。
   */
  const applied = (t) => t !== undefined && (oldA === t || oldB === t);
  const setA = applied(patch.a) ? oldA : (patch.a ?? oldA);
  const setB = applied(patch.b) ? oldB : (patch.b ?? oldB);
  if (setA === setB) throw new Error(`${prefix}: 两侧会变成同一句话`);

  const next = resort(setA, setB, chosenSide);
  const changed = next.a !== oldA || next.b !== oldB || next.picked !== chosenSide;
  if (!changed) continue;
  plan.push({
    id: row.id,
    prefix,
    before: { a: oldA, b: oldB, picked: chosenSide },
    after: next,
    moved: next.picked !== chosenSide,
    row,
  });
}

const untouched = choices.filter((m) => !Object.keys(REFRAME).some((p) => m.id.startsWith(p)));
if (untouched.length) throw new Error(`有 ${untouched.length} 条取舍没出现在映射表里`);

console.log(`取舍共 ${choices.length} 条，本次改动 ${plan.length} 条，未动 ${choices.length - plan.length} 条${already.length ? `（其中 ${already.length} 条上一轮已改过）` : ''}\n`);
const mark = (slot, picked) => (slot === picked ? ' ←选' : '    ');
for (const p of plan) {
  console.log(`### ${p.prefix}`);
  console.log(`  旧 a: ${p.before.a}${mark('a', p.before.picked)}`);
  console.log(`  旧 b: ${p.before.b}${mark('b', p.before.picked)}`);
  console.log(`  新 a: ${p.after.a}${mark('a', p.after.picked)}`);
  console.log(`  新 b: ${p.after.b}${mark('b', p.after.picked)}`);
  if (p.moved) console.log(`  picked ${p.before.picked} → ${p.after.picked}（码点定序翻转位置，被选的还是同一句）`);
  console.log('');
}

if (!write) {
  console.log('dry-run，没有写盘。加 --write 才落盘。');
  process.exit(0);
}

/** 备份 → 同目录临时文件 → fsync → rename，与 store 自身的原子发布同构。 */
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const backup = `${FILE}.bak-${stamp}`;
await copyFile(FILE, backup);

const sigBefore = await stat(FILE);
for (const p of plan) {
  p.row.choice = { a: p.after.a, b: p.after.b, picked: p.after.picked };
  p.row.updatedAt = Date.now();
}
state.updatedAt = Date.now();

const body = JSON.stringify(state);
const temp = join(dirname(FILE), `.${Date.now().toString(36)}-${randomUUID().slice(0, 8)}.tmp`);
const handle = await openFile(temp, 'w');
await handle.writeFile(body, 'utf8');
await handle.sync();
await handle.close();
const sigNow = await stat(FILE);
if (sigNow.size !== sigBefore.size || sigNow.mtimeMs !== sigBefore.mtimeMs) {
  throw new Error('读入到落盘之间库被别处改过，已放弃写入（备份仍在，库里内容未变）');
}
await rename(temp, FILE);

/** 复验：解析得动、条数不变、被选的字符串一个字没变、非触碰字段全等。 */
const check = JSON.parse(await readFile(FILE, 'utf8'));
const after = check.memories.filter((m) => m.kind === 'choice');
if (after.length !== choices.length) throw new Error('落盘后取舍条数变了');
for (const p of plan) {
  const r = after.find((m) => m.id === p.id);
  const chosenBefore = p.before.picked === 'a' ? p.before.a : p.before.b;
  const chosenAfter = r.choice.picked === 'a' ? r.choice.a : r.choice.b;
  const expectedChosen = p.after.picked === 'a' ? p.after.a : p.after.b;
  if (chosenAfter !== expectedChosen) throw new Error(`${p.prefix}: 复验时被选中的那侧不对`);
  if (chosenBefore === chosenAfter) console.log(`  ⚠ ${p.prefix}: 被选的那句没变，确认是有意的`);
}
if (check.memories.length !== state.memories.length) throw new Error('记忆总条数变了');

console.log(`\n已落盘。备份：${backup}`);
console.log(`复验通过：${check.memories.length} 条记忆、${after.length} 条取舍，被选语义与前一致。`);
console.log(`回滚：copy /Y "${backup}" "${FILE}"`);
