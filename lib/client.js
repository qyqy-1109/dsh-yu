window.__ModuleLoader__.load({
  id: 'dsh-memory-loom',
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' });

    const React = require('react');

    /**
     * 界面语言（v0.30.6）。
     *
     * 面板文案原来全中文硬编码，英文用户点开就是一堵中文墙。这里只翻「chrome」——
     * 页签、按钮、页脚、种类/状态词、空状态；记忆正文与注入块保持原文
     * （翻译记忆内容既不该做，也翻不准）。
     *
     * 没有打包器：client bundle 里 import 不了兄弟模块，所以字典就放在这里。
     * 判定用 `window.navigator`（不是 Node 的全局 navigator），测试环境没有它 → 默认中文。
     */
    const EN_TEXT = {
      '记忆海': 'Memory Loom',
      '人格': 'Persona',
      '记忆库': 'Library', '摘要': 'Summaries', '召回': 'Recall', '流水': 'Audit', '设置': 'Settings',
      '事实': 'Fact', '世界': 'World', '约束': 'Constraint', '经历': 'Episode', '她的经历': 'Her own', '状态': 'State',
      '正常': 'ok', '空': 'empty', '降级': 'degraded', '关闭': 'off', '未跑': 'idle',
      '动效': 'Motion', '开': 'on', '关': 'off',
      '压力自检': 'Stress', '刷新': 'Refresh', '导出': 'Export', '导入': 'Import', '整理': 'Tidy',
      '焦点': 'Focus', '标签': 'Labels', '自转': 'Spin', '复位': 'Reset', '现在': 'Now', '光效': 'Glow',
      '呼吸': 'Breath', '逐星': 'stars', '只亮': 'focus', '整片': 'sea', '关': 'off', '金线': 'Gold', '共鸣': 'Resonance', '开': 'On', '只看': 'Only',
      '历史': 'History', '回到现在': 'Now',
      '查重': 'Dedupe', '半衰': 'Half-life',
      '活跃': 'Active', '已归档': 'Archived', '全部': 'All',
      '按文本过滤': 'Filter text',
      '还没有记忆': 'No memories yet', '没有匹配': 'No match',
      '还没有跑过召回': 'No recall yet',
      '回到顶部': 'Back to top',
      '没有需要整理的过程记录': 'Nothing to tidy',
      '已被取代': 'Superseded', '容量归档': 'Archived (capacity)', '过程记录归档': 'Archived (log)', '从未想起': 'Never recalled',
      '已解除': 'Relaxed', '亲口': 'Said by you',
    };

    /**
     * 语言判定：中文（zh-*）以外的都按英文处理。
     * @param {{language?: string}|null} nav
     * @returns {'zh'|'en'}
     */
    function detectLocale(nav) {
      const language = nav !== null && typeof nav === 'object' && typeof nav.language === 'string' ? nav.language : '';
      if (language.length === 0) return 'zh';
      return /^zh/i.test(language) ? 'zh' : 'en';
    }

    /**
     * 翻译一条界面文案；字典里没有就原样返回（宁可中文，也不要空标签）。
     * @param {'zh'|'en'} locale
     * @param {string} text
     * @returns {string}
     */
    function translateWith(locale, text) {
      const raw = String(text ?? '');
      if (locale !== 'en') return raw;
      return EN_TEXT[raw] ?? raw;
    }

    const UI_LOCALE = detectLocale(
      typeof window !== 'undefined' && window !== null && window.navigator !== undefined ? window.navigator : null,
    );
    const t = (text) => translateWith(UI_LOCALE, text);

    /** 面板开关：模块级共享，入口按钮只改这个，覆盖层自己听 —— 完全不依赖宿主切页 */
    const panelState = { open: false, listeners: new Set() };
    function subscribePanel(listener) {
      panelState.listeners.add(listener);
      return () => panelState.listeners.delete(listener);
    }
    function getPanelOpen() {
      return panelState.open;
    }
    function setPanelOpen(next) {
      if (panelState.open === next) return;
      panelState.open = next;
      for (const listener of panelState.listeners) listener();
    }
    function usePanelOpen() {
      // 每次渲染直接读模块状态，订阅只负责触发重渲染 —— 不缓存值，
      // 也就不会出现「状态变了但组件还拿着旧闭包」的情况（React 版本无关）。
      const [, forceRender] = React.useReducer((count) => count + 1, 0);
      React.useEffect(() => subscribePanel(forceRender), []);
      return getPanelOpen();
    }

    /** 客户端版本：挂载时上报，用来确认页面到底跑的是哪一版 */
    const CLIENT_VERSION = '0.90.1';
    const h = React.createElement;

    //#region 样式
    const CSS = `
/* 记忆海与人格：太极阴阳双页（方案 B · 暗夜星仪 × 美术馆手札）。
   记忆海在 DSH 浅色宿主内呈现为大圆角哑光黑曜石星仪 + 悬浮磨砂暗色抽屉 + 底部指令胶囊；
   人格页呈现为京都画册暖纸 + 发丝线 + 左栏索引排版，去掉 Windows 锯齿宋体与粗重边框。 */
.ml-page{
  --ml-ink:var(--dsw-alias-label-primary,#1f2328);
  --ml-ink-dim:var(--dsw-alias-label-secondary,#5b6470);
  --ml-ink-faint:var(--dsw-alias-label-tertiary,#8b95a4);
  --ml-line:var(--dsw-alias-border-l1,#e6e8eb);
  --ml-gold:#b8862c;
  --ml-ease-out:cubic-bezier(0.23,1,0.32,1);
  --ml-ease-drawer:cubic-bezier(0.32,0.72,0,1);
  position:relative;display:grid;grid-template-rows:auto minmax(0,1fr) auto;
  height:var(--ml-page-h, 100%);
  flex:1 1 auto;width:100%;min-height:0;
  -webkit-app-region:no-drag;
  -webkit-font-smoothing:antialiased;
  -moz-osx-font-smoothing:grayscale;
  text-rendering:optimizeLegibility;
  box-sizing:border-box;
  gap:10px;padding:12px 16px 9px;
  overflow:hidden;color:var(--ml-ink);
  background:var(--dsw-alias-bg-base,#fff);
  font-family:"PingFang SC","Microsoft YaHei UI","Segoe UI",system-ui,-apple-system,sans-serif;
  font-size:13px;line-height:1.6;
}
.ml-trigger{display:inline-flex;align-items:center;gap:6px;min-height:28px;padding:3px 9px;border:1px solid transparent;border-radius:8px;background:transparent;color:var(--dsw-alias-label-tertiary,#8b95a4);font-size:12px;line-height:18px;cursor:pointer;font-family:inherit}
.ml-trigger:hover,.ml-trigger:focus-visible{color:var(--dsw-alias-label-primary,#e8eaed);background:var(--dsw-alias-interactive-bg-hover,rgba(0,0,0,.06));outline:none}
.ml-trigger[data-open="true"]{color:var(--dsw-alias-label-primary,#e8eaed);border-color:var(--dsw-alias-border-l1,rgba(255,255,255,.18))}
.ml-trigger:focus-visible{box-shadow:0 0 0 2px var(--dsw-alias-state-business-primary,#4c8dff)}

/* 页头：极简轻量化，不与下方暗夜星仪争戏 */
.ml-head{display:flex;align-items:center;gap:10px;min-height:24px;padding:0 2px;flex-wrap:wrap}
.ml-head-mark{display:inline-flex;align-items:center;justify-content:center;width:20px;height:20px;border-radius:6px;background:rgba(18,20,26,.05)}
.ml-title{font-size:13.5px;font-weight:600;letter-spacing:.04em;white-space:nowrap}
.ml-stats{display:flex;gap:12px;align-items:center;margin-left:auto;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-variant-numeric:tabular-nums;font-size:11px;color:var(--ml-ink-faint);flex-wrap:wrap;min-width:0}
.ml-stats b{color:var(--ml-ink-dim);font-weight:600}
.ml-stat-pill{display:inline-flex;align-items:center;gap:4px;white-space:nowrap}
.ml-stat-more{border:0;background:transparent;color:var(--ml-ink-faint);font:inherit;font-size:10.5px;padding:2px 6px;border-radius:6px;cursor:pointer;transition:color 150ms var(--ml-ease-out),background 150ms var(--ml-ease-out),transform 120ms var(--ml-ease-out)}
.ml-stat-more:hover,.ml-stat-more[aria-expanded="true"]{color:var(--ml-ink);background:rgba(15,23,42,.05)}
.ml-stat-more:active{transform:scale(.97)}
.ml-stat-more:focus-visible{outline:none;box-shadow:0 0 0 2px rgba(184,134,44,.3)}
.ml-stat-drawer{display:flex;gap:14px;align-items:center;flex-wrap:wrap;width:100%;padding:6px 10px;margin-top:2px;border-radius:8px;background:rgba(15,23,42,.03);border:1px solid rgba(15,23,42,.06);font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-variant-numeric:tabular-nums;font-size:10.5px;color:var(--ml-ink-dim);transition:opacity 160ms var(--ml-ease-out),transform 160ms var(--ml-ease-out)}
@starting-style{.ml-stat-drawer{opacity:0;transform:translateY(-4px)}}
.ml-stat-drawer b{color:var(--ml-ink);font-weight:600}

/* ── 人格页：太极的**阳**（京都美术馆手札 · 仿宋书卷气无框宣纸排版） ──
   保留与记忆海的阴阳对仗（亮/暖/近/实/一），文字直接落回暖宣纸面、去掉卡片框，
   在 Windows 上使用真机仿宋（FangSong）呈现清雅书卷骨感。 */
.ml-page.ml-yang{
  --sun:#cfa170; --zhu:#9c5d44; --yang-1:#faf8f4; --yang-2:#f1eadf;
  --ink:#1e1916; --ink-2:#665a50; --ink-3:#9b8e82; --rule:#e7dfd4;
  background-color:var(--yang-1);
  background-image:radial-gradient(122% 84% at 18% -14%, rgba(207,161,112,.16) 0%, rgba(207,161,112,.05) 40%, transparent 64%);
  color:var(--ink);
  padding:22px 36px 14px;
  gap:0;
  font-family:"Source Han Serif SC","Noto Serif SC","Songti SC","STFangsong","FangSong","KaiTi",Georgia,serif;
}
.ml-yang ::selection{background:rgba(156,93,68,.16);color:var(--ink)}
.ml-yang .ml-yang-head{display:flex;align-items:baseline;gap:10px;padding:0 0 18px;border-bottom:1px solid var(--rule);max-width:820px;width:100%;margin:0 auto;box-sizing:border-box}
.ml-yang .ml-yang-dot{width:8px;height:8px;border-radius:50%;background:var(--zhu);flex:none;align-self:center;box-shadow:0 0 0 3px rgba(156,93,68,.12)}
.ml-yang .ml-yang-title{font-size:21px;font-weight:400;letter-spacing:.32em;color:var(--ink);white-space:nowrap}
.ml-yang .ml-yang-sub{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:9px;letter-spacing:.22em;color:var(--ink-3);text-transform:uppercase;opacity:.75}
.ml-yang .ml-yang-stats{display:flex;gap:14px;align-items:baseline;margin-left:auto;font-family:"PingFang SC","Microsoft YaHei UI",system-ui,sans-serif;font-variant-numeric:tabular-nums;font-size:11px;color:var(--ink-3);white-space:nowrap;overflow:hidden}
.ml-yang .ml-yang-stats b{font-weight:500;color:var(--ink-2)}
.ml-yang .ml-yang-body{min-height:0;overflow:auto;scroll-behavior:smooth;display:flex;flex-direction:column;gap:0;padding:4px 0 34px;width:100%;box-sizing:border-box}
.ml-yang .ml-yang-inner{max-width:820px;width:100%;margin:0 auto;display:flex;flex-direction:column;gap:0}

/* 出版物双栏结构：左栏悬停锚定大字索引，右栏宽裕宣纸正文 */
.ml-yang .ml-sheet{display:grid;grid-template-columns:156px minmax(0,1fr);gap:30px;align-items:start;padding:30px 0;border-bottom:1px solid var(--rule)}
.ml-yang .ml-sheet:last-child{border-bottom:0}
.ml-yang .ml-sheet>.ml-sheet-head{display:flex;flex-direction:column;gap:6px;padding-top:2px;position:sticky;top:8px}
.ml-yang .ml-sheet-head{display:flex;flex-direction:column;gap:6px;padding-top:2px}
.ml-yang .ml-sheet-id{display:flex;align-items:baseline;gap:8px}
.ml-yang .ml-sheet-no{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-variant-numeric:tabular-nums;font-size:9px;font-weight:500;color:var(--ink-3);letter-spacing:.08em;opacity:.52}
.ml-yang .ml-sheet-name{font-size:18px;font-weight:400;letter-spacing:.14em;color:var(--ink);white-space:nowrap}
.ml-yang .ml-sheet-note{font-family:"PingFang SC","Microsoft YaHei UI",system-ui,sans-serif;font-size:10.5px;color:var(--ink-3);line-height:1.5;opacity:.82}
.ml-yang .ml-sheet-act{margin-top:4px;display:flex;gap:8px;flex-wrap:wrap}
.ml-yang .ml-sheet-body{min-width:0;display:flex;flex-direction:column;gap:14px}

/* 主体（内核）：直接印在暖宣纸面，彻底去卡片框，靠留白与仿宋大字撑起画册气场 */
.ml-yang .ml-sheet[data-main="true"]{
  background:transparent;
  padding:36px 0 40px;
  margin:0;
  border-radius:0;
  border-bottom:1px solid var(--rule);
}
.ml-yang .ml-sheet[data-main="true"] .ml-sheet-name{font-size:23px;font-weight:400;letter-spacing:.18em;color:var(--ink)}
/* 注脚（其余六块）：温润克制，与内核形成主次留白节奏 */
.ml-yang .ml-sheet[data-aside="true"] .ml-sheet-name{font-size:18px;color:var(--ink);font-weight:400}

/* 按钮：实心朱（主动作）与无框静默文字链（次动作），不打断画册纸面 */
.ml-yang button.ml-ybtn{border:0;background:var(--zhu);color:#fffaf4;font-family:"PingFang SC","Microsoft YaHei UI",system-ui,sans-serif;font-size:11px;font-weight:500;letter-spacing:.08em;padding:5px 14px;border-radius:999px;cursor:pointer;box-shadow:0 2px 6px rgba(156,93,68,.18),inset 0 1px 0 rgba(255,255,255,.16);transition:background 150ms var(--ml-ease-out),color 150ms var(--ml-ease-out),opacity 150ms var(--ml-ease-out),transform 120ms var(--ml-ease-out)}
.ml-yang button.ml-ybtn:hover:not(:disabled){background:#854d37}
.ml-yang button.ml-ybtn:active:not(:disabled){transform:scale(.97)}
.ml-yang button.ml-ybtn:disabled{opacity:.36;cursor:default;box-shadow:none}
.ml-yang button.ml-ybtn:focus-visible{outline:none;box-shadow:0 0 0 2px rgba(156,93,68,.28)}
.ml-yang button.ml-ybtn[data-quiet="true"]{background:transparent;color:var(--ink-3);box-shadow:none;font-weight:400;padding:2px 7px;border-radius:5px;letter-spacing:.04em}
.ml-yang button.ml-ybtn[data-quiet="true"]:hover:not(:disabled){color:var(--zhu);background:rgba(156,93,68,.08)}

/* 内核正文：舒朗仿宋大字 + 充裕行距，像画册扉页题辞 */
.ml-yang .ml-core-text{font-size:22px;font-weight:400;line-height:2.08;letter-spacing:.04em;white-space:pre-wrap;text-wrap:pretty;color:var(--ink);padding:0}
.ml-yang .ml-core-empty{font-size:15px;line-height:2.0;color:var(--ink-3)}
/* 用量：3px 实心条（朱→金砂），满足阳之「实」 */
.ml-yang .ml-hair{position:relative;height:3px;border-radius:999px;background:var(--yang-2);overflow:hidden;max-width:300px;margin-top:6px}
.ml-yang .ml-hair>i{position:absolute;left:0;top:0;height:3px;border-radius:999px;background:linear-gradient(90deg,var(--zhu),var(--sun));transition:width 260ms var(--ml-ease-out)}
.ml-yang .ml-hair[data-over="true"]>i{background:#b4462f}
/* 输入：极简下划线 */
.ml-yang textarea.ml-plain,.ml-yang input.ml-plain{width:100%;box-sizing:border-box;border:0;border-bottom:1px solid var(--rule);background:transparent;color:var(--ink);font-family:inherit;font-size:18px;font-weight:400;line-height:1.95;padding:6px 0;resize:vertical;transition:border-color 160ms var(--ml-ease-out)}
.ml-yang input.ml-plain{font-size:12.5px;font-weight:400;letter-spacing:.01em;font-family:"PingFang SC","Microsoft YaHei UI",system-ui,sans-serif}
.ml-yang textarea.ml-plain::placeholder,.ml-yang input.ml-plain::placeholder{color:var(--ink-3);font-weight:400}
.ml-yang textarea.ml-plain:focus-visible,.ml-yang input.ml-plain:focus-visible{outline:none;border-bottom-color:var(--zhu)}
/* 注入原文预览：默认收起，点开才显现 */
.ml-yang .ml-note{white-space:pre-wrap;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11.5px;line-height:1.9;color:var(--ink-2);background:rgba(241,234,223,.62);border-radius:6px;padding:14px 16px;border:1px solid var(--rule);transition:opacity 160ms var(--ml-ease-out),transform 160ms var(--ml-ease-out)}
@starting-style{.ml-yang .ml-note{opacity:0;transform:translateY(-4px)}}
.ml-yang .ml-composed-bar{display:flex;align-items:center;gap:12px;flex-wrap:wrap}

/* 原理 / 线索行：安静编号 + 仿宋书卷正文 + 右侧轻账（出处链悬停显现） */
.ml-yang .ml-entry{display:grid;grid-template-columns:24px minmax(0,1fr) auto;gap:14px;align-items:baseline;padding:11px 6px;margin:0 -6px;border-radius:6px;border-bottom:1px solid rgba(231,223,212,.52);transition:background 150ms var(--ml-ease-out)}
@media (hover:hover) and (pointer:fine){.ml-yang .ml-entry:hover{background:rgba(241,234,223,.38)}}
.ml-yang .ml-entry:last-of-type{border-bottom:0}
.ml-yang .ml-entry-no{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-variant-numeric:tabular-nums;font-size:10.5px;font-weight:500;color:var(--ink-3);text-align:left;opacity:.72}
.ml-yang .ml-entry-text{font-size:16px;line-height:1.88;letter-spacing:.02em;text-wrap:pretty;color:var(--ink)}
.ml-yang .ml-entry-text[data-retired="true"]{color:var(--ink-3);text-decoration:line-through;text-decoration-color:var(--sun)}
.ml-yang .ml-entry-tally{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-variant-numeric:tabular-nums;font-size:10.5px;color:var(--ink-3);white-space:nowrap;display:inline-flex;align-items:center;gap:8px}
.ml-yang .ml-entry .ml-ybtn[data-quiet="true"]{opacity:.52}
.ml-yang .ml-entry:hover .ml-ybtn[data-quiet="true"],.ml-yang .ml-entry .ml-ybtn[data-quiet="true"]:focus-visible{opacity:1}

/* 取舍可视化条：横向朱砂进度条 + 50% 中立刻度参考线，一眼看清性格偏斜 */
.ml-yang .ml-choice-row{display:grid;grid-template-columns:minmax(0,1fr) 170px auto;gap:16px;align-items:center;padding:10px 6px;margin:0 -6px;border-radius:6px;border-bottom:1px solid rgba(231,223,212,.45);transition:background 150ms var(--ml-ease-out)}
@media (hover:hover) and (pointer:fine){.ml-yang .ml-choice-row:hover{background:rgba(241,234,223,.35)}}
.ml-yang .ml-choice-row:last-of-type{border-bottom:0}
.ml-yang .ml-choice-label{font-size:15px;letter-spacing:.02em;color:var(--ink);line-height:1.65;text-wrap:pretty}
.ml-yang .ml-choice-bar{position:relative;height:7px;border-radius:999px;background:var(--yang-2);overflow:hidden}
.ml-yang .ml-choice-bar::after{content:"";position:absolute;left:50%;top:1px;bottom:1px;width:1px;background:rgba(30,25,22,.14);pointer-events:none}
.ml-yang .ml-choice-bar>i{position:absolute;left:0;top:0;height:7px;border-radius:999px;background:linear-gradient(90deg,var(--zhu),var(--sun));transition:width 280ms var(--ml-ease-out)}

/* 成长记录：实心朱点 + 宣纸细脉连缀 */
.ml-yang .ml-timeline{display:flex;flex-direction:column}
.ml-yang .ml-tl{position:relative;padding:0 0 16px 20px}
.ml-yang .ml-tl:last-child{padding-bottom:2px}
.ml-yang .ml-tl::before{content:"";position:absolute;left:0;top:7px;width:6px;height:6px;border-radius:50%;background:var(--zhu);z-index:1}
.ml-yang .ml-tl:not(:last-child)::after{content:"";position:absolute;left:2.5px;top:15px;bottom:-4px;width:1px;background:linear-gradient(180deg,rgba(207,161,112,.45),rgba(231,223,212,.2))}
.ml-yang .ml-tl-when{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-variant-numeric:tabular-nums;font-size:9.5px;color:var(--ink-3)}
.ml-yang .ml-tl-what{font-size:13px;line-height:1.75;color:var(--ink);text-wrap:pretty}
.ml-yang .ml-tl-why{font-size:12px;line-height:1.7;color:var(--ink-2);text-wrap:pretty}
.ml-yang .ml-tl[data-undone="true"]{opacity:.45}
.ml-yang .ml-tl[data-undone="true"] .ml-tl-what{text-decoration:line-through;text-decoration-color:var(--sun)}
.ml-yang .ml-tl[data-undone="true"]::before{background:var(--yang-1);box-shadow:inset 0 0 0 1px var(--zhu)}
.ml-yang .ml-quiet{font-family:"PingFang SC","Microsoft YaHei UI",system-ui,sans-serif;font-size:11px;line-height:1.75;color:var(--ink-3)}

/* 时间轴：美术馆极简圆点/小柱条 */
.ml-yang .ml-strip{display:flex;gap:8px;align-items:flex-end;overflow-x:auto;padding:4px 0 6px}
.ml-yang .ml-day{border:0;background:transparent;cursor:pointer;display:flex;flex-direction:column;align-items:center;gap:4px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-variant-numeric:tabular-nums;font-size:9px;color:var(--ink-3);padding:4px 5px;border-radius:5px;transition:background 150ms var(--ml-ease-out),color 150ms var(--ml-ease-out),transform 120ms var(--ml-ease-out)}
.ml-yang .ml-day:hover{color:var(--ink);background:rgba(242,236,226,.78)}
.ml-yang .ml-day:active{transform:scale(.95)}
.ml-yang .ml-day:focus-visible{outline:none;box-shadow:0 0 0 2px rgba(156,93,68,.28)}
.ml-yang .ml-day[data-open="true"]{color:var(--zhu);background:rgba(242,236,226,.96)}
.ml-yang .ml-day>i{display:block;width:10px;background:var(--sun);border-radius:999px;opacity:.62;transition:opacity 150ms var(--ml-ease-out),background 150ms var(--ml-ease-out)}
.ml-yang .ml-day:hover>i{opacity:.85}
.ml-yang .ml-day[data-open="true"]>i{background:var(--zhu);opacity:1}

/* 引用链 */
.ml-yang .ml-tracebox{display:flex;flex-direction:column;gap:6px;border-left:3px solid var(--zhu);background:var(--yang-2);padding:10px 13px;margin-top:4px;border-radius:0 6px 6px 0;transition:opacity 160ms var(--ml-ease-out),transform 160ms var(--ml-ease-out)}
@starting-style{.ml-yang .ml-tracebox{opacity:0;transform:translateY(-4px)}}
.ml-yang .ml-trace-row{display:flex;gap:8px;align-items:baseline;font-size:12.5px;line-height:1.75;color:var(--ink)}
.ml-yang .ml-tag{font-family:"PingFang SC","Microsoft YaHei UI",system-ui,sans-serif;font-size:10px;line-height:1.6;padding:1px 6px;border-radius:999px;background:var(--yang-2);color:var(--ink-2);white-space:nowrap;flex:none}
.ml-yang .ml-tag[data-state="archived"]{background:#e9d9c6;color:#8a6a4a}
.ml-yang .ml-tag[data-state="missing"]{background:#f4dcd5;color:#a04a33}
.ml-yang .ml-tag[data-state="dormant"]{background:#efe6d8;color:#8c7456}
.ml-yang .ml-tag[data-state="retired"],.ml-yang .ml-tag[data-state="undone"]{background:var(--rule);color:var(--ink-3)}
.ml-yang .ml-yang-foot{display:flex;gap:14px;align-items:baseline;flex-wrap:wrap;padding:10px 0 0;border-top:1px solid var(--rule);font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-variant-numeric:tabular-nums;font-size:10px;color:var(--ink-3);max-width:820px;width:100%;margin:0 auto;box-sizing:border-box}
.ml-yang .ml-yang-body::-webkit-scrollbar{width:8px}
.ml-yang .ml-yang-body::-webkit-scrollbar-thumb{background:#dfd5c6;border-radius:4px}
.ml-yang .ml-yang-body::-webkit-scrollbar-track{background:transparent}

/* ── 星海视口：暗夜星仪（Linear 级黑曜石表面层级 × 顶缘微光发丝 × 物理阻尼动效） ── */
.ml-main{
  --ml-ink:#f2f4f8; --ml-ink-dim:#a6aebc; --ml-ink-faint:#6e7685;
  --ml-line:rgba(255,255,255,.085); --ml-edge:rgba(255,255,255,.20);
  --ml-rail:rgba(20,23,30,.86); --ml-gold:#dfba7a; --ml-void:#0b0d13;
  position:relative;display:block;min-height:0;overflow:hidden;
  color:var(--ml-ink);border:1px solid rgba(15,18,26,.22);border-radius:16px;
  background:radial-gradient(88% 72% at 12% 10%, rgba(222,178,122,.24) 0%, rgba(24,28,40,.66) 45%, var(--ml-void) 100%);
  box-shadow:0 16px 40px rgba(10,12,18,.16),inset 0 1px 0 rgba(255,255,255,.08);
}
.ml-main ::selection{background:rgba(223,186,122,.24);color:#fff}
.ml-stage{position:absolute;inset:0;min-width:0;min-height:0;overflow:hidden;display:grid;grid-template-rows:minmax(0,1fr);contain:strict}
.ml-canvas-wrap{position:relative;flex:1;min-height:0;cursor:grab;user-select:none;isolation:isolate;width:100%;height:100%;contain:layout paint}
.ml-canvas-wrap:active{cursor:grabbing}
.ml-nebula{position:absolute;inset:-40px;z-index:0;pointer-events:none;background-repeat:no-repeat;background-size:cover;background-position:center;will-change:auto}
/* 颗粒层退到画布之下、去掉全屏 overlay 混合，避免每帧触发 60fps 画布读回重合成 */
.ml-grain{position:absolute;inset:0;z-index:0;pointer-events:none;opacity:.035;background-repeat:repeat;background-size:128px 128px}
.ml-canvas{position:relative;z-index:1;display:block;width:100%;height:100%;touch-action:none;transform:translateZ(0)}
/* 轻量文字叠加层（仅在 WebGL 模式下绘制簇名、星标签与悬停胶囊，零 strokeText 开销） */
.ml-overlay{position:absolute;inset:0;z-index:2;display:block;width:100%;height:100%;pointer-events:none}
/* 操作提示居中放在底部胶囊正下方，彻底避免碰撞重叠 */
.ml-stage-tag{position:absolute;left:calc((100% - 332px) / 2);bottom:7px;transform:translateX(-50%);z-index:2;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:9.5px;letter-spacing:.03em;color:rgba(196,204,218,.44);pointer-events:none;user-select:none;white-space:nowrap;transition:left 240ms var(--ml-ease-drawer);contain:layout style}
.ml-stage-tag b{color:rgba(232,212,176,.74);font-weight:500}
.ml-main[data-rail-open="false"] .ml-stage-tag{left:50%}
.ml-fps{position:absolute;left:18px;top:16px;z-index:2;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-variant-numeric:tabular-nums;font-size:10px;color:rgba(220,210,196,.42);pointer-events:none;user-select:none;contain:layout style}

/* 底部悬浮黑曜石指令胶囊：用多层高光玻璃渐变替代实时 backdrop-filter，零 GPU 回读开销 */
.ml-viewtools{
  position:absolute;left:calc((100% - 332px) / 2);bottom:28px;transform:translateX(-50%);z-index:3;
  display:flex;flex-direction:column;align-items:center;gap:6px;pointer-events:auto;user-select:none;
  transition:left 240ms var(--ml-ease-drawer);contain:layout style;
}
.ml-main[data-rail-open="false"] .ml-viewtools{left:50%}
.ml-dock-bar{
  display:inline-flex;align-items:center;gap:3px;padding:4px 7px;border-radius:999px;
  background:linear-gradient(180deg,rgba(31,35,45,.92),rgba(16,19,26,.96));
  border:1px solid rgba(255,255,255,.12);box-shadow:0 12px 28px rgba(0,0,0,.52),inset 0 1px 0 rgba(255,255,255,.11);
}
.ml-dock-tray{
  display:inline-flex;align-items:center;gap:3px;padding:4px 7px;border-radius:999px;
  background:linear-gradient(180deg,rgba(33,37,48,.95),rgba(18,21,29,.97));
  border:1px solid rgba(255,255,255,.12);box-shadow:0 10px 24px rgba(0,0,0,.46),inset 0 1px 0 rgba(255,255,255,.09);
  transition:opacity 160ms var(--ml-ease-out),transform 160ms var(--ml-ease-out);
}
@starting-style{.ml-dock-tray{opacity:0;transform:translateY(4px) scale(.97)}}
.ml-viewtools button{border:1px solid transparent;background:transparent;color:#b8c0ce;font:inherit;font-size:11px;font-weight:500;padding:4px 11px;border-radius:999px;cursor:pointer;letter-spacing:.02em;white-space:nowrap;transition:background 150ms var(--ml-ease-out),color 150ms var(--ml-ease-out),border-color 150ms var(--ml-ease-out),transform 120ms var(--ml-ease-out)}
.ml-viewtools button:hover{color:#f5f7fb;background:rgba(255,255,255,.08)}
.ml-viewtools button:active{transform:scale(.96)}
.ml-viewtools button[data-on="true"]{background:rgba(223,186,122,.18);color:#f5dba8;border-color:rgba(223,186,122,.34);box-shadow:inset 0 1px 0 rgba(255,236,196,.12)}
.ml-viewtools button:focus-visible{outline:none;box-shadow:0 0 0 2px var(--ml-gold)}

.ml-void{position:absolute;inset:0;z-index:2;display:grid;place-items:center;pointer-events:none;padding-right:332px}
.ml-main[data-rail-open="false"] .ml-void{padding-right:0}
.ml-void-card{display:flex;flex-direction:column;align-items:center;gap:9px;text-align:center;padding:0 24px}
.ml-void-ring{width:74px;height:74px;border-radius:50%;border:1px dashed rgba(223,186,122,.32);display:grid;place-items:center;animation:ml-orbit 14s linear infinite}
.ml-void-ring i{display:block;width:7px;height:7px;border-radius:50%;background:var(--ml-gold);box-shadow:0 0 12px rgba(223,186,122,.8);margin-top:-37px}
@keyframes ml-orbit{to{transform:rotate(360deg)}}
@media (prefers-reduced-motion:reduce){.ml-void-ring{animation:none}}
.ml-void-title{font-size:15px;font-weight:500;letter-spacing:.12em;color:var(--ml-ink)}
.ml-void-text{font-size:12px;color:var(--ml-ink-dim);max-width:340px}
.ml-void-hints{display:flex;gap:6px;flex-wrap:wrap;justify-content:center;margin-top:4px}
.ml-void-hints span{font-size:10.5px;color:var(--ml-ink-dim);border:1px solid var(--ml-line);border-radius:999px;padding:3px 10px;background:rgba(255,255,255,.04)}

/* 历史页签 */
.ml-history{display:flex;flex-direction:column;gap:10px}
.ml-history-head{display:flex;align-items:baseline;gap:8px;font-size:11px;color:var(--ml-ink-dim)}
.ml-history-head b{color:var(--ml-gold);font-weight:600;font-family:ui-monospace,SFMono-Regular,Menlo,monospace}
.ml-history-track{display:flex;align-items:center;gap:10px;padding:8px 10px;border:1px solid var(--ml-line);border-radius:8px;background:rgba(255,255,255,.03)}
.ml-history input[type="range"]{flex:1;min-width:0;height:20px;margin:0;appearance:none;-webkit-appearance:none;background:transparent;cursor:pointer}
.ml-history input[type="range"]::-webkit-slider-runnable-track{height:3px;border-radius:999px;background:linear-gradient(90deg,rgba(160,185,230,.5),rgba(223,186,122,.85))}
.ml-history input[type="range"]::-webkit-slider-thumb{appearance:none;-webkit-appearance:none;width:12px;height:12px;border-radius:50%;background:#ecd09b;margin-top:-4.5px;box-shadow:0 0 10px rgba(223,186,122,.8)}
.ml-history input[type="range"]:focus-visible{outline:none}
.ml-history input[type="range"]:focus-visible::-webkit-slider-thumb{box-shadow:0 0 0 3px rgba(223,186,122,.35),0 0 10px rgba(223,186,122,.8)}
.ml-history-label{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-variant-numeric:tabular-nums;font-size:10.5px;color:var(--ml-ink-dim);white-space:nowrap}
.ml-history-actions{display:flex;gap:6px;flex-wrap:wrap}
.ml-scrub-label b,.ml-history-label b{color:var(--ml-gold);font-weight:500}

/* 悬浮暗色抽屉：去掉压在 60fps 画布上的 backdrop-filter，采用 Linear 炭黑层级 + 顶缘高光 + 阻尼曲线 */
.ml-rail{
  position:absolute;top:24px;right:18px;bottom:24px;width:316px;z-index:4;
  display:flex;flex-direction:column;min-height:0;
  background:linear-gradient(168deg,rgba(27,30,39,.94) 0%,rgba(18,20,27,.97) 60%,rgba(14,16,22,.98) 100%);
  border:1px solid rgba(255,255,255,.11);border-radius:14px;
  box-shadow:0 24px 54px rgba(0,0,0,.55),inset 0 1px 0 rgba(255,255,255,.10);overflow:hidden;
  contain:layout paint;transform:translateZ(0);
  transition:transform 260ms var(--ml-ease-drawer),opacity 200ms var(--ml-ease-out);
}
.ml-main[data-rail-open="false"] .ml-rail{transform:translateX(calc(100% + 24px));opacity:0;pointer-events:none;transition:transform 200ms var(--ml-ease-out),opacity 160ms var(--ml-ease-out)}
.ml-rail-reopen{
  position:absolute;top:16px;right:18px;z-index:4;
  border:1px solid rgba(255,255,255,.13);background:linear-gradient(180deg,rgba(31,35,45,.93),rgba(18,21,28,.96));
  color:#dce2ee;font:inherit;font-size:11px;font-weight:500;padding:5px 12px;border-radius:999px;cursor:pointer;
  box-shadow:0 8px 20px rgba(0,0,0,.42),inset 0 1px 0 rgba(255,255,255,.09);
  transition:color 150ms var(--ml-ease-out),border-color 150ms var(--ml-ease-out),transform 120ms var(--ml-ease-out);
}
.ml-rail-reopen:hover{color:#fff;border-color:rgba(255,255,255,.26)}
.ml-rail-reopen:active{transform:scale(.96)}
.ml-rail-head{display:flex;flex-direction:column;gap:7px;padding:10px 12px 9px;border-bottom:1px solid var(--ml-line);background:rgba(255,255,255,.012)}
.ml-seg{display:flex;gap:2px;padding:2px;border:1px solid rgba(255,255,255,.075);border-radius:8px;background:rgba(0,0,0,.28);user-select:none}
.ml-seg button{flex:1;border:0;border-radius:6px;background:transparent;color:var(--ml-ink-dim);font:inherit;font-size:10.5px;padding:4px 2px;cursor:pointer;white-space:nowrap;transition:background 150ms var(--ml-ease-out),color 150ms var(--ml-ease-out),transform 110ms var(--ml-ease-out)}
.ml-seg button[data-active="true"]{background:rgba(255,255,255,.13);color:#fff;font-weight:500;box-shadow:0 1px 2px rgba(0,0,0,.38),inset 0 1px 0 rgba(255,255,255,.09)}
.ml-seg button:hover{color:#fff}
.ml-seg button:active{transform:scale(.96)}
.ml-seg button:focus-visible{outline:none;box-shadow:0 0 0 1px var(--ml-gold)}
.ml-rail-bar{display:flex;align-items:center;gap:6px;justify-content:space-between}
.ml-lamps{display:flex;align-items:center;gap:5px;flex:1;min-width:0;user-select:none}
.ml-lamp{width:6px;height:6px;border-radius:50%;flex:none;box-sizing:border-box;cursor:default}
.ml-lamp[data-s="ok"]{background:#5bd1a9;box-shadow:0 0 6px rgba(91,209,169,.5)}
.ml-lamp[data-s="empty"]{border:1px solid var(--ml-ink-faint)}
.ml-lamp[data-s="degraded"]{background:#e08a63;box-shadow:0 0 6px rgba(224,138,99,.5)}
.ml-lamp[data-s="disabled"]{border:1px dashed var(--ml-ink-faint)}
.ml-lamp[data-s="unknown"]{border:1px dotted var(--ml-ink-faint)}
.ml-health-toggle{display:inline-flex;align-items:center;gap:3px;border:0;background:transparent;color:var(--ml-ink-faint);font:inherit;font-variant-numeric:tabular-nums;font-size:10px;padding:2px 5px;border-radius:4px;cursor:pointer;white-space:nowrap;transition:color 150ms var(--ml-ease-out),background 150ms var(--ml-ease-out)}
.ml-health-toggle:hover,.ml-health-toggle[aria-expanded="true"]{color:var(--ml-ink-dim);background:rgba(255,255,255,.04)}
.ml-health-toggle:focus-visible{outline:none;box-shadow:0 0 0 2px var(--ml-gold);border-radius:3px}
.ml-health{display:flex;flex-direction:column;gap:2px;padding:7px 9px;border:1px solid var(--ml-line);border-radius:9px;background:rgba(0,0,0,.28);transition:opacity 160ms var(--ml-ease-out),transform 160ms var(--ml-ease-out)}
@starting-style{.ml-health{opacity:0;transform:translateY(-4px)}}
.ml-health-row{display:grid;grid-template-columns:8px 1fr auto auto;gap:7px;align-items:center;font-size:10.5px;color:var(--ml-ink-dim);cursor:default;padding:2px 5px;margin:0 -5px;border-radius:5px;transition:background 130ms var(--ml-ease-out),color 130ms var(--ml-ease-out)}
.ml-health-row[data-focus="true"],.ml-health-row:hover{background:rgba(255,255,255,.045);color:var(--ml-ink)}
.ml-health-name{white-space:nowrap}
.ml-health-word{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:9.5px}
.ml-health-word[data-s="ok"]{color:#66d7b0}
.ml-health-word[data-s="degraded"]{color:#e08a63}
.ml-health-word[data-s="empty"],.ml-health-word[data-s="disabled"],.ml-health-word[data-s="unknown"]{color:var(--ml-ink-faint)}
.ml-health-value{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-variant-numeric:tabular-nums;font-size:9.5px;color:var(--ml-ink-faint)}
.ml-health-foot{margin-top:4px;padding-top:5px;border-top:1px solid rgba(255,255,255,.06);font-size:10px;line-height:1.5;color:var(--ml-ink-faint);text-wrap:pretty}
.ml-tools{display:flex;gap:5px;flex-wrap:wrap;padding-top:2px;transition:opacity 150ms var(--ml-ease-out),transform 150ms var(--ml-ease-out)}
@starting-style{.ml-tools{opacity:0;transform:translateY(-3px)}}
.ml-rail-body{flex:1;overflow:auto;overscroll-behavior:contain;padding:10px 12px 16px;display:flex;flex-direction:column;gap:8px}
.ml-top{position:absolute;right:14px;bottom:14px;z-index:2;display:inline-flex;align-items:center;gap:4px;border:1px solid rgba(255,255,255,.16);background:rgba(16,19,26,.94);color:#e2e8f4;font:inherit;font-size:10.5px;letter-spacing:.03em;padding:4px 10px;border-radius:999px;cursor:pointer;box-shadow:0 8px 20px rgba(0,0,0,.48),inset 0 1px 0 rgba(255,255,255,.08);transition:color 150ms var(--ml-ease-out),border-color 150ms var(--ml-ease-out),transform 120ms var(--ml-ease-out)}
.ml-top:hover{color:#fff;border-color:rgba(255,255,255,.32)}
.ml-top:active{transform:scale(.96)}
.ml-top:focus-visible{outline:none;box-shadow:0 0 0 2px var(--ml-gold)}
.ml-rail-body::-webkit-scrollbar{width:6px}
.ml-rail-body::-webkit-scrollbar-thumb{background:rgba(255,255,255,.12);border-radius:999px}
.ml-rail-body::-webkit-scrollbar-thumb:hover{background:rgba(255,255,255,.22)}
.ml-foot{display:flex;gap:12px;align-items:center;flex-wrap:wrap;padding:0 2px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-variant-numeric:tabular-nums;font-size:10px;color:var(--ml-ink-faint)}

.ml-input{width:100%;box-sizing:border-box;padding:7px 10px;border-radius:8px;border:1px solid var(--ml-line);background:rgba(0,0,0,.28);color:var(--ml-ink);font:inherit;font-size:12px;transition:border-color 150ms var(--ml-ease-out),background 150ms var(--ml-ease-out)}
.ml-input::placeholder{color:var(--ml-ink-faint)}
.ml-input:focus-visible{outline:none;border-color:rgba(223,186,122,.48);background:rgba(0,0,0,.38);box-shadow:0 0 0 2px rgba(223,186,122,.12)}
.ml-chips{display:flex;gap:4px;flex-wrap:wrap;align-items:center}
.ml-chip{border:1px solid var(--ml-line);background:rgba(255,255,255,.025);color:var(--ml-ink-dim);border-radius:999px;font:inherit;font-variant-numeric:tabular-nums;font-size:10.5px;padding:2px 8px;cursor:pointer;transition:background 150ms var(--ml-ease-out),color 150ms var(--ml-ease-out),border-color 150ms var(--ml-ease-out),transform 120ms var(--ml-ease-out)}
.ml-chip[data-active="true"],.ml-chip.is-on{background:rgba(223,186,122,.17);color:#f3d8a3;border-color:rgba(223,186,122,.34)}
.ml-chip:hover{color:#fff;border-color:rgba(255,255,255,.18)}
.ml-chip:active{transform:scale(.96)}
.ml-chip:focus-visible{outline:none;box-shadow:0 0 0 2px var(--ml-gold)}
.ml-btn{border:1px solid var(--ml-line);background:rgba(255,255,255,.045);color:var(--ml-ink-dim);border-radius:7px;font:inherit;font-size:10.5px;padding:3px 9px;cursor:pointer;box-shadow:inset 0 1px 0 rgba(255,255,255,.05);transition:background 150ms var(--ml-ease-out),color 150ms var(--ml-ease-out),border-color 150ms var(--ml-ease-out),transform 120ms var(--ml-ease-out);white-space:nowrap}
.ml-btn:hover:not(:disabled){border-color:var(--ml-edge);color:#fff;background:rgba(255,255,255,.09)}
.ml-btn:active:not(:disabled){transform:scale(.96)}
.ml-btn:disabled{opacity:.42;cursor:default}
.ml-btn[data-warn="true"]{border-color:rgba(223,186,122,.5);color:#f5cf8e;background:rgba(223,186,122,.13)}
.ml-btn:focus-visible{outline:none;box-shadow:0 0 0 2px var(--ml-gold)}
.ml-btn[data-danger="true"]{color:#f0927c;border-color:rgba(240,146,124,.35)}
.ml-btn[data-danger="true"]:hover:not(:disabled){background:rgba(240,146,124,.12);border-color:rgba(240,146,124,.55);color:#ffb09e}
.ml-actions{display:flex;gap:5px;flex-wrap:wrap}

.ml-row{display:block;width:100%;text-align:left;background:transparent;border:0;border-bottom:1px solid rgba(255,255,255,.05);color:inherit;font:inherit;padding:9px 8px;cursor:pointer;border-radius:8px;transition:background 140ms var(--ml-ease-out)}
@media (hover:hover) and (pointer:fine){.ml-row:hover{background:rgba(255,255,255,.05)}}
.ml-row[data-selected="true"]{background:rgba(223,186,122,.11);box-shadow:inset 2px 0 0 var(--ml-gold)}
.ml-row:focus-visible{outline:none;box-shadow:inset 0 0 0 1px var(--ml-gold)}
.ml-row-top{display:flex;align-items:center;gap:6px}
.ml-dot{width:6px;height:6px;border-radius:50%;flex:none}
.ml-kind{font-size:10px;letter-spacing:.04em;color:var(--ml-ink-dim)}
.ml-serial{margin-left:auto;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-variant-numeric:tabular-nums;font-size:9.5px;color:var(--ml-ink-faint)}
.ml-row-text{font-size:12px;line-height:1.58;margin-top:3px;color:#e8edf6;text-wrap:pretty;overflow:hidden;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical}
.ml-meta{display:flex;gap:8px;flex-wrap:wrap;margin-top:4px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-variant-numeric:tabular-nums;font-size:9.5px;color:var(--ml-ink-faint)}
.ml-empty{padding:16px 12px;text-align:center;color:var(--ml-ink-dim);font-size:11.5px;border:1px dashed var(--ml-line);border-radius:8px}
.ml-detail{border:1px solid rgba(255,255,255,.10);background:rgba(0,0,0,.32);box-shadow:inset 0 1px 0 rgba(255,255,255,.05);border-radius:9px;padding:11px 12px;margin:4px 0 6px;display:flex;flex-direction:column;gap:8px;transition:opacity 160ms var(--ml-ease-out),transform 160ms var(--ml-ease-out)}
@starting-style{.ml-detail{opacity:0;transform:translateY(-4px)}}
.ml-tracebox{display:flex;flex-direction:column;gap:6px;border-left:3px solid var(--ml-gold);background:rgba(255,255,255,.038);padding:9px 11px;margin-top:6px;border-radius:0 6px 6px 0;transition:opacity 160ms var(--ml-ease-out),transform 160ms var(--ml-ease-out)}
@starting-style{.ml-tracebox{opacity:0;transform:translateY(-4px)}}
.ml-trace-note{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:9.5px;line-height:1.75;color:var(--ml-ink-faint)}
.ml-trace-row{display:flex;gap:8px;align-items:baseline;font-size:12px;line-height:1.75;color:var(--ml-ink-dim);flex-wrap:wrap}
.ml-tag{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:9px;line-height:1.6;padding:1px 6px;border-radius:999px;background:rgba(255,255,255,.07);color:var(--ml-ink-faint);white-space:nowrap;flex:none}
.ml-tag[data-state="archived"]{background:rgba(233,217,198,.16);color:#d8bd97}
.ml-tag[data-state="missing"]{background:rgba(242,214,206,.16);color:#e2a08b}
.ml-tag[data-state="retired"],.ml-tag[data-state="undone"]{background:rgba(255,255,255,.04);color:var(--ml-ink-faint)}
.ml-quote{font-size:12.5px;line-height:1.7;padding-left:10px;border-left:2px solid var(--ml-gold);color:#f3f6fc;text-wrap:pretty}
.ml-kv{display:grid;grid-template-columns:auto 1fr;gap:3px 10px;margin:0;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-variant-numeric:tabular-nums;font-size:9.5px;color:var(--ml-ink-faint)}
.ml-kv dd{margin:0;color:var(--ml-ink-dim);overflow-wrap:anywhere}
.ml-block{border-left:2px solid rgba(255,255,255,.12);padding-left:9px}
.ml-block-title{font-size:11.5px;font-weight:500;letter-spacing:.03em;color:var(--ml-ink)}
.ml-block-text{white-space:pre-wrap;font-size:11px;color:var(--ml-ink-dim);margin-top:2px;line-height:1.6;text-wrap:pretty}
.ml-line-row{display:flex;align-items:center;gap:7px;padding:5px 0;border-bottom:1px solid rgba(255,255,255,.05)}
.ml-gen{font-size:9.5px;line-height:1;padding:2px 6px;border-radius:999px;border:1px solid var(--ml-line);color:var(--ml-ink-faint);white-space:nowrap}
.ml-gen[data-llm="true"]{color:#8fd6b4;border-color:rgba(120,220,170,.35)}
.ml-engine{display:flex;flex-wrap:wrap;align-items:center;gap:8px;padding:8px 10px;border:1px solid var(--ml-line);border-radius:8px;font-size:11px;color:var(--ml-ink-dim);background:rgba(255,255,255,.02)}
.ml-engine b{color:var(--ml-ink);font-weight:600}
.ml-engine[data-on="true"]{border-color:rgba(120,220,170,.3)}
.ml-tune{display:grid;grid-template-columns:1fr 84px auto;align-items:center;gap:8px;font-size:11px;color:var(--ml-ink-dim)}
.ml-tune-name{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ml-tune .ml-input{padding:4px 7px;font-size:11px;text-align:right;font-variant-numeric:tabular-nums}
.ml-tune-range{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-variant-numeric:tabular-nums;font-size:9.5px;color:var(--ml-ink-faint);white-space:nowrap}
.ml-summary{display:flex;flex-direction:column;gap:6px;padding:10px 11px;border:1px solid var(--ml-line);border-radius:9px;background:rgba(255,255,255,.028);box-shadow:inset 0 1px 0 rgba(255,255,255,.04)}
.ml-summary-head{display:flex;align-items:center;gap:8px;font-size:11.5px;flex-wrap:wrap}
.ml-summary-head b{color:var(--ml-ink);font-weight:600}
.ml-summary-text{font-size:11.5px;line-height:1.6;color:var(--ml-ink-dim);word-break:break-word;text-wrap:pretty}
.ml-threadline{height:2px;border-radius:1px;flex:none}
.ml-score{flex:none;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-variant-numeric:tabular-nums;font-size:9.5px;color:var(--ml-ink-faint)}
.ml-line-text{flex:1;min-width:0;font-size:11px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
@media (prefers-reduced-motion:reduce){
  .ml-yang .ml-yang-body{scroll-behavior:auto}
  .ml-rail,.ml-viewtools,.ml-stage-tag,.ml-dock-tray,.ml-health,.ml-tools,.ml-detail,.ml-tracebox,.ml-stat-drawer,.ml-yang .ml-note,.ml-yang .ml-tracebox{transition:opacity 150ms ease!important;transform:none!important}
  .ml-main[data-rail-open="false"] .ml-rail{transform:translateX(calc(100% + 24px))!important}
  .ml-stage-tag,.ml-viewtools{transform:translateX(-50%)!important}
  .ml-btn:active,.ml-chip:active,.ml-viewtools button:active,.ml-rail-reopen:active,.ml-top:active,.ml-yang button.ml-ybtn:active,.ml-yang .ml-day:active{transform:none!important}
}
@media (max-width:860px){
  .ml-yang .ml-sheet{grid-template-columns:1fr;gap:10px}
  .ml-yang .ml-sheet>.ml-sheet-head{position:static}
  .ml-yang .ml-choice-row{grid-template-columns:minmax(0,1fr) 100px auto}
  .ml-rail{top:auto;left:10px;right:10px;bottom:10px;width:auto;height:46%}
  .ml-viewtools{left:50%;bottom:calc(46% + 28px)}
  .ml-stage-tag{left:50%;bottom:calc(46% + 8px)}
  .ml-void{padding-right:0}
  .ml-stats{display:none}
}
`;
    const css = CSS;
    /**
     * 样式表按**版本号**注入。
     *
     * 原来只按固定 id 判断"注入过没有"：页面不整刷、只换了 client bundle 时（HMR），
     * 旧的 <style> 还在，新的 CSS 就被跳过 —— 表现是"改了 CSS 但界面上没变化"。
     * 现在把版本写进 id，发现对不上就换掉旧的。
     */
    const styleTagId = `dsh-memory-loom/panel.css@${CLIENT_VERSION}`;
    if (typeof document !== 'undefined') {
      const existing = typeof document.querySelectorAll === 'function'
        ? document.querySelectorAll('style[data-plugin="dsh-memory-loom"]')
        : [];
      let current = null;
      for (const node of existing) {
        if (node?.dataset?.pluginCss === styleTagId) current = node;
        else node?.remove?.();
      }
      if (current === null) {
        const tag = document.createElement('style');
        tag.dataset.plugin = 'dsh-memory-loom';
        tag.dataset.pluginCss = styleTagId;
        tag.textContent = css;
        document.head.appendChild(tag);
      } else if (current.textContent !== css) {
        current.textContent = css;
      }
    }
    //#endregion

    //#region 常量 / 纯函数
    const KINDS = ['fact', 'world', 'constraint', 'episode', 'self', 'slot', 'choice'];
    const KIND_COLOR = {
      fact: [138, 180, 255],
      world: [192, 162, 255],
      constraint: [255, 157, 112],
      episode: [88, 224, 176],
      self: [255, 212, 121],
      slot: [147, 164, 191],
      choice: [240, 178, 122],
    };
    const KIND_LABEL = { fact: t('事实'), world: t('世界'), constraint: t('约束'), episode: t('经历'), self: t('她的经历'), slot: t('状态'), choice: t('取舍') };
    const REDUCED_MOTION = typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches === true;

    // 相机参数照搬「记忆海」的观感：焦距 1100、初始距离 1200、俯仰 -0.30。
    const FOCAL = 1100;
    const CAM_DEFAULT = { yaw: 0.45, pitch: -0.3, dist: 1200, panX: 0, panY: 0 };
    const CAM_LIMITS = { minDist: 380, maxDist: 3200, maxPitch: 1.35 };

    /** 稳定散列：同一个 id 每次落在同一颗星上。 */
    function hash32(text) {
      let hash = 2166136261;
      for (let index = 0; index < text.length; index += 1) {
        hash ^= text.charCodeAt(index);
        hash = Math.imul(hash, 16777619) >>> 0;
      }
      return hash >>> 0;
    }
    /** 由 id 派生的稳定随机数 [0,1)。 */
    function rand01(seed) {
      return (hash32(seed) % 100000) / 100000;
    }

    function asScrubTime(value) {
      return typeof value === 'number' && Number.isFinite(value) ? value : null;
    }

    /** 数值覆盖值一律夹取：一个手滑写进去的 0 或 9999 就能把入口变成"看不见"。 */
    function clampNumber(raw, fallback, min, max) {
      const value = Number.parseFloat(String(raw ?? ''));
      if (!Number.isFinite(value)) return fallback;
      return Math.min(max, Math.max(min, value));
    }

    /** 点同一条再点一次就收起：选择语义抽成纯函数，方便离线盯住。 */
    function nextSelection(current, id) {
      if (id === null || id === undefined) return null;
      return current === id ? null : id;
    }

    /**
     * 一次「按下 → 抬起」算不算点击：位移 ≤ 5px 且不超过 800ms。
     *
     * 纯函数，不依赖任何跨事件的残留标记 —— 踩过的坑是 dragMoved 只在 onClick 里清，
     * 于是「在画布内拖动、在画布外松开」后第一次真点击被吞掉（"点了星星没反应"）。
     *
     * @param {{x: number, y: number, t?: number}|null} down
     * @param {{x: number, y: number}} up
     * @param {number} [now]
     * @returns {boolean}
     */
    function isClickGesture(down, up, now = 0) {
      if (down === null || down === undefined) return true;
      if (Math.hypot(up.x - down.x, up.y - down.y) > 5) return false;
      if (typeof down.t === 'number' && typeof now === 'number' && now > 0 && now - down.t > 800) return false;
      return true;
    }

    /**
     * 从星图定位到某条记忆时，需要放开哪些过滤。
     *
     * 星图画的是**全部**记忆（含已归档、含被「只看这组原文」聚焦掉的），而右侧列表默认
     * 只看活跃、还可能被种类/文本过滤 —— 不放开这些，点了星等于什么都没发生（行根本没渲染）。
     *
     * @param {{kind?: string, status?: string}|undefined} memory
     * @param {{statusFilter: string, kindFilter: string, textFilter: string, summaryFocus: string|null}} current
     * @returns {{statusFilter: string, kindFilter: string, clearText: boolean, clearSummaryFocus: boolean}}
     */
    function revealFiltersFor(memory, current) {
      const next = {
        statusFilter: current.statusFilter,
        kindFilter: current.kindFilter,
        clearText: false,
        clearSummaryFocus: false,
      };
      if (memory !== undefined && memory.status !== undefined && memory.status !== 'active' && current.statusFilter === 'active') {
        next.statusFilter = 'all';
      }
      if (memory !== undefined && memory.kind !== undefined && current.kindFilter !== 'all' && current.kindFilter !== memory.kind) {
        next.kindFilter = 'all';
      }
      if (typeof current.textFilter === 'string' && current.textFilter.length > 0) next.clearText = true;
      if (current.summaryFocus !== null && current.summaryFocus !== undefined) next.clearSummaryFocus = true;
      return next;
    }

    /**
     * 滚过这么多像素才浮出「回到顶端」。
     *
     * 阈值给得比一行高一些：刚滚两行就冒按钮会显得吵；一两百像素已经能看出"翻下去了"。
     */
    const TOP_BUTTON_THRESHOLD = 200;

    /**
     * 该不该显示「回到顶端」。
     * @param {number} scrollTop
     * @param {number} [threshold]
     * @returns {boolean}
     */
    function shouldShowTop(scrollTop, threshold = TOP_BUTTON_THRESHOLD) {
      const value = Number(scrollTop);
      return Number.isFinite(value) && value > threshold;
    }

    async function loadState(signal) {
      const response = await fetch('/memory-loom/api/state', { cache: 'no-store', signal });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return response.json();
    }

    async function postAction(path, body) {
      const response = await fetch(`/memory-loom/api/${path}`, {
        method: 'POST',
        cache: 'no-store',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body ?? {}),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return response.json();
    }

    function clockText(ts) {
      if (typeof ts !== 'number') return '—';
      const date = new Date(ts);
      const pad = (value) => String(value).padStart(2, '0');
      const time = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
      return date.toDateString() === new Date().toDateString() ? time : `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${time}`;
    }

    function serialOf(memory, ordered) {
      const index = ordered.findIndex((row) => row.id === memory.id);
      return `№${String((index < 0 ? ordered.length : index) + 1).padStart(4, '0')}`;
    }

    function stampOf(memory) {
      if (memory.status === 'archived') {
        if (memory.archivedReason === 'superseded') return t('已被取代');
        if (memory.archivedReason === 'capacity') return t('容量归档');
        if (memory.archivedReason === 'bulk-log') return t('过程记录归档');
        if (memory.archivedReason === 'unused') return t('从未想起');
        return t('已归档');
      }
      if (memory.relaxedAt != null) return t('已解除');
      if (memory.explicit === true) return t('亲口');
      return '';
    }

    /** 中文二元组 + ASCII 词：连线打分用（不引依赖）。 */
    const STOPWORDS = new Set(['今天', '明天', '昨天', '我们', '他们', '这个', '那个', '什么', '就是', '可以', '一下', '现在', '已经', '还是', '因为', '所以']);
    function keywordsOf(text, limit) {
      const normalized = String(text ?? '').toLowerCase().replace(/[^\u3400-\u4dbf\u4e00-\u9fff0-9a-z]+/g, ' ').trim();
      const out = new Map();
      for (const chunk of normalized.split(' ')) {
        if (chunk.length === 0) continue;
        if (!/[\u3400-\u4dbf\u4e00-\u9fff]/.test(chunk)) {
          if (chunk.length > 1) out.set(chunk, (out.get(chunk) ?? 0) + 1);
          continue;
        }
        const chars = [...chunk];
        for (let index = 0; index < chars.length - 1; index += 1) {
          const gram = chars[index] + chars[index + 1];
          if (STOPWORDS.has(gram)) continue;
          out.set(gram, (out.get(gram) ?? 0) + 1);
        }
      }
      return [...out.entries()]
        .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
        .slice(0, limit ?? 5)
        .map(([gram]) => gram);
    }

    /**
     * 三维布局：**按簇的大小分配体积**。
     *
     * 早先的问题（用户反馈"空的地方太空、密的地方太密"）：所有簇共用同一个球壳半径，
     * 一个 30 条的大簇和一条孤零零的小簇霸占一样大的位置 —— 大簇挤成一坨，
     * 小簇周围留出大片真空。现在改成三步：
     *
     * ① 每簇的**体积半径与 sqrt(成员数) 成正比**（体积∝数量），大簇占更大空间；
     * ② 簇心按斐波那契球面布点，再跑几十轮**松弛**：两个簇靠得比"半径和"还近就互相推开，
     *    同时轻微拉回球面，保证整体还是个球而不是炸开；
     * ③ 簇内点的扩散半径跟着簇体积走，并且略偏外壳（`rand^0.45`），
     *    免得所有点都挤在球心 —— 那是"密集处更密"的另一半原因。
     *
     * 位置只由 id 与簇决定 —— 重排数据不会让星乱跳（松弛的顺序也是确定的）。
     */
    function layoutSea(memories) {
      const clusterOf = (memory) => memory.scene || memory.kindLabel || KIND_LABEL[memory.kind] || '其它';
      const topics = [...new Set(memories.map(clusterOf))];
      // 按成员数分组（顺序确定：先按数量降序，再按名字）
      const groups = new Map();
      for (const memory of memories) {
        const key = clusterOf(memory);
        const list = groups.get(key) ?? [];
        list.push(memory);
        groups.set(key, list);
      }
      const entries = [...groups.entries()].sort(
        (left, right) => right[1].length - left[1].length || (left[0] < right[0] ? -1 : 1),
      );
      const largest = Math.max(1, ...entries.map(([, list]) => list.length));
      /** 簇体积半径：44（单点簇也得有体积）→ 140（最大簇） */
      const radiusOf = (count) => 44 + 96 * Math.sqrt(count / largest);
      const count = Math.max(1, entries.length);
      // 簇少的时候球壳也小一点，否则几颗星被甩得很开，满屏都是空的
      const shell = count <= 1 ? 0 : 210 + 26 * Math.sqrt(count);
      const nodes = entries.map(([cluster], index) => {
        const y = count === 1 ? 0 : 1 - (index / (count - 1)) * 2;
        const ring = Math.sqrt(Math.max(0, 1 - y * y));
        const phi = index * Math.PI * (3 - Math.sqrt(5)) + rand01(`${cluster}:phi`) * 0.5;
        const x = Math.cos(phi) * ring * shell;
        const yy = y * shell * 0.82;
        const z = Math.sin(phi) * ring * shell;
        return { cluster, x, y: yy, z, tx: x, ty: yy, tz: z, radius: radiusOf(entries[index][1].length) };
      });
      // 松弛：先把重叠的簇互相推开，再轻微拉回球面（两步都确定，所以结果可复现）
      for (let step = 0; step < 48; step += 1) {
        for (let i = 0; i < nodes.length; i += 1) {
          for (let j = i + 1; j < nodes.length; j += 1) {
            const a = nodes[i];
            const b = nodes[j];
            let dx = b.x - a.x;
            let dy = b.y - a.y;
            let dz = b.z - a.z;
            const dist = Math.hypot(dx, dy, dz) || 0.001;
            const need = a.radius + b.radius + 26;
            if (dist >= need) continue;
            const push = (need - dist) * 0.5;
            dx /= dist;
            dy /= dist;
            dz /= dist;
            a.x -= dx * push;
            a.y -= dy * push;
            a.z -= dz * push;
            b.x += dx * push;
            b.y += dy * push;
            b.z += dz * push;
          }
        }
        for (const node of nodes) {
          node.x += (node.tx - node.x) * 0.02;
          node.y += (node.ty - node.y) * 0.02;
          node.z += (node.tz - node.z) * 0.02;
        }
      }
      const centers = new Map();
      for (const node of nodes) centers.set(node.cluster, { x: node.x, y: node.y, z: node.z, radius: node.radius });
      /**
       * 簇内序号：按创建时间排序。
       *
       * 用序号（而不是纯 id 散列）换来了球面上的均匀分布，代价是"插入会挪动同簇其它星"——
       * 所以排序键必须是创建时间：新记忆永远排在最后，已有星的序号不变，画面上不重组。
       */
      const orderInCluster = new Map();
      for (const [cluster, list] of groups) {
        const ordered = [...list].sort(
          (left, right) => (left.createdAt ?? 0) - (right.createdAt ?? 0) || (left.id < right.id ? -1 : 1),
        );
        orderInCluster.set(cluster, new Map(ordered.map((memory, index) => [memory.id, index])));
      }
      const points = memories.map((memory) => {
        const cluster = clusterOf(memory);
        const center = centers.get(cluster) ?? { x: 0, y: 0, z: 0, radius: 60 };
        const groupSize = groups.get(cluster)?.length ?? 1;
        const index = orderInCluster.get(cluster)?.get(memory.id) ?? 0;
        /**
         * 方向：斐波那契球面，不是随机撒向。
         *
         * 随机撒在球**内**时，两点之间的距离大半消耗在**深度方向**上 —— 屏幕上根本看不出来。
         * 实测：三维间距 26.1 的两颗星，投影后只差 1.89px，看起来就是一颗更亮的星；
         * 92 颗星里有 24 对不到 6px。
         *
         * 斐波那契球面给的是**角距的几何下界**（约 1/√n 弧度）：不管相机转到哪个角度，
         * 两点在视线垂面上总有分量，所以"投影后重叠"从必然变成罕见。
         */
        const ny = groupSize <= 1 ? 0 : 1 - (2 * index + 1) / groupSize;
        const ring = Math.sqrt(Math.max(0, 1 - ny * ny));
        // 角度抖动 ±0.05 rad：纯斐波那契太整齐，像晶体不像星云；抖动由 id 决定，稳定不抖
        const phi = index * Math.PI * (3 - Math.sqrt(5)) + (rand01(`${memory.id}:a`) - 0.5) * 0.1;
        // 半径按 (i/n)^(1/3) 走：这是"体积均匀"的分布律。
        // 全部贴在球壳上是不行的 —— 球面投影到二维时赤道附近会被挤成一圈，
        // 边缘的点互相重叠（实测 92 星里仍有 7 对不到 6px，就是这种挤压造成的）。
        // 体积均匀投影到二维近似圆盘均匀，最近邻间距不随位置变化。
        const frac = groupSize <= 1 ? 0.5 : (index + 0.5) / groupSize;
        const spread = center.radius * (0.34 + 0.66 * Math.cbrt(frac));
        const weight =
          0.35 +
          Math.min(1, (memory.significance ?? 0) * 0.18) +
          Math.min(0.5, Math.log1p(memory.hits ?? 0) * 0.22) +
          (memory.explicit === true ? 0.3 : 0);
        return {
          id: memory.id,
          memory,
          kind: memory.kind,
          kindLabel: memory.kindLabel ?? KIND_LABEL[memory.kind] ?? memory.kind,
          cluster,
          text: memory.text,
          short: memory.text.length > 26 ? `${memory.text.slice(0, 26)}…` : memory.text,
          label: memory.text.length > 14 ? `${memory.text.slice(0, 14)}…` : memory.text,
          keywords: keywordsOf(memory.text, 5),
          weight,
          archived: memory.status === 'archived',
          explicit: memory.explicit === true,
          createdAt: memory.createdAt ?? 0,
          t: memory.createdAt ?? Date.now(),
          x: center.x + Math.cos(phi) * ring * spread,
          y: center.y + ny * spread * 0.72,
          z: center.z + Math.sin(phi) * ring * spread,
          phase: rand01(`${memory.id}:p`) * Math.PI * 2,
          radius: 1.1 + Math.min(2.4, weight * 1.4),
          rgb: KIND_COLOR[memory.kind] ?? KIND_COLOR.slot,
        };
      });
      // 撒点之后先推开重叠：低差异分布已经把最坏情况压到 3 对，这一步收拾剩下的边角
      // （minDist 取 26：再大就会把簇推出自己的球体，簇与簇开始混在一起）
      separatePoints(points, { minDist: 26 });
      // 预生成填充色字符串：帧内只改 globalAlpha，不再逐点拼 rgba()
      for (const point of points) {
        const [r, g, b] = point.rgb;
        point.fill = `rgba(${r},${g},${b},0.86)`;
        point.fillHot = `rgba(${r},${g},${b},1)`;
        point.glowColor = `rgba(${r},${g},${b},0.35)`;
        point.glowHot = `rgba(${r},${g},${b},0.55)`;
      }
      // 把整片海平移到质心：否则簇少的时候内容会偏在一角，画面上大片空着
      if (points.length > 0) {
        let cx = 0;
        let cy = 0;
        let cz = 0;
        for (const point of points) {
          cx += point.x;
          cy += point.y;
          cz += point.z;
        }
        cx /= points.length;
        cy /= points.length;
        cz /= points.length;
        for (const point of points) {
          point.x -= cx;
          point.y -= cy;
          point.z -= cz;
        }
      }
      return { points, topics, centers };
    }

    /**
     * 簇内近邻排斥：把靠得太近的星推开。
     *
     * 为什么必须有这一步：簇内位置是「id 散列 + 球内均匀随机」撒出来的，纯随机会**必然**
     * 出现"两颗星糊成一颗"。实测 92 颗星在 1100×700 的画布上，有 24 对投影距离不到 6px，
     * 最极端的一对只差 0.5px —— 屏幕上就是一颗更亮的星。
     *
     * 这不是美观问题：重叠的两条记忆只会有一条能被点中，另一条永远点不到，
     * 而"点一颗星看原文"是这张图唯一的交互入口。
     *
     * 确定性与稳定性：顺序固定、推开量固定，同样的数据每次排出同样的位置。
     * 只在过近时微调，绝大多数星一个像素都不动 —— 不会"重排数据星就乱跳"。
     *
     * @param {Array<{id: string, x: number, y: number, z: number}>} points 原地修改
     * @param {{minDist?: number, rounds?: number}} [options]
     */
    function separatePoints(points, options) {
      const minDist = options?.minDist ?? 14;
      const rounds = options?.rounds ?? 4;
      if (points.length < 2) return points;
      const cell = Math.max(1, minDist);
      for (let round = 0; round < rounds; round += 1) {
        // 每轮重建网格：位置在动，网格必须跟着动
        const grid = new Map();
        for (let index = 0; index < points.length; index += 1) {
          const point = points[index];
          const key = `${Math.floor(point.x / cell)},${Math.floor(point.y / cell)},${Math.floor(point.z / cell)}`;
          const bucket = grid.get(key);
          if (bucket === undefined) grid.set(key, [index]);
          else bucket.push(index);
        }
        let moved = 0;
        for (let index = 0; index < points.length; index += 1) {
          const point = points[index];
          const gx = Math.floor(point.x / cell);
          const gy = Math.floor(point.y / cell);
          const gz = Math.floor(point.z / cell);
          for (let dx = -1; dx <= 1; dx += 1) {
            for (let dy = -1; dy <= 1; dy += 1) {
              for (let dz = -1; dz <= 1; dz += 1) {
                const bucket = grid.get(`${gx + dx},${gy + dy},${gz + dz}`);
                if (bucket === undefined) continue;
                for (const otherIndex of bucket) {
                  // 每对只处理一次（bucket 里的 index 可能小于当前 index）
                  if (otherIndex <= index) continue;
                  const other = points[otherIndex];
                  let ox = other.x - point.x;
                  let oy = other.y - point.y;
                  let oz = other.z - point.z;
                  let dist = Math.hypot(ox, oy, oz);
                  if (dist >= minDist) continue;
                  // 完全重合时给一个由两个 id 决定的固定方向：
                  // 用 Math.random 会让每次重排位置都不一样，画面就会闪
                  if (dist < 0.0001) {
                    const theta = rand01(`${point.id}>${other.id}`) * Math.PI * 2;
                    const phi = Math.acos(2 * rand01(`${other.id}>${point.id}`) - 1);
                    ox = Math.sin(phi) * Math.cos(theta);
                    oy = Math.cos(phi);
                    oz = Math.sin(phi) * Math.sin(theta);
                    dist = 1;
                  }
                  const push = (minDist - dist) * 0.5;
                  const nx = ox / dist;
                  const ny = oy / dist;
                  const nz = oz / dist;
                  point.x -= nx * push;
                  point.y -= ny * push;
                  point.z -= nz * push;
                  other.x += nx * push;
                  other.y += ny * push;
                  other.z += nz * push;
                  moved += 1;
                }
              }
            }
          }
        }
        if (moved === 0) break;
      }
      return points;
    }

    /**
     * 连线：共享关键词 / 同簇才有候选，按分数排序，每点最多 `maxNeighbors` 条。
     * supersedes 关系单独成金线。
     *
     * 每条线带一个**世界坐标的弯曲控制点**：控制点写在三维里，所以转动相机时丝带的弯
     * 是跟着海一起转的，不是屏幕上的假弧。
     */
    /**
     * 一条边在**世界坐标**里的弯曲控制点。
     *
     * 写在三维里，所以转动相机时，丝带的弯是跟着海一起转的，不是屏幕上的假弧。
     * 偏移量由两端 id 散列决定 —— 同一对星每次都是同一个弧度，重排数据不抖。
     */
    function controlPoint(a, b) {
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const dz = b.z - a.z;
      const length = Math.hypot(dx, dy, dz) || 1;
      const bend = (rand01(`${a.id}>${b.id}`) - 0.5) * 2 * Math.min(26, length * 0.18);
      // 任取一个与连线不平行的轴做叉积，得到稳定的垂直方向
      const ux = Math.abs(dy) < 0.9 ? 0 : 1;
      const uy = Math.abs(dy) < 0.9 ? 1 : 0;
      const px = uy * dz - 0 * dy;
      const py = 0 * dx - ux * dz;
      const pz = ux * dy - uy * dx;
      const plen = Math.hypot(px, py, pz) || 1;
      return {
        x: (a.x + b.x) / 2 + (px / plen) * bend,
        y: (a.y + b.y) / 2 + (py / plen) * bend,
        z: (a.z + b.z) / 2 + (pz / plen) * bend,
      };
    }

    function buildEdges(points, options) {
      const maxNeighbors = options?.maxNeighbors ?? 4;
      const minScore = options?.minScore ?? 0.15;
      const maxEdges = options?.maxEdges ?? 1200;
      const edges = [];
      const seen = new Set();
      const degree = new Map();
      const byId = new Map(points.map((point) => [point.id, point]));
      const keyOf = (a, b) => (a < b ? `${a}|${b}` : `${b}|${a}`);
      const push = (a, b, score, kind) => {
        const key = keyOf(a.id, b.id);
        if (seen.has(key)) return false;
        seen.add(key);
        edges.push({
          a: a.id,
          b: b.id,
          score: Number(score.toFixed(3)),
          kind,
          control: controlPoint(a, b),
        });
        return true;
      };
      for (const point of points) {
        for (const targetId of point.memory.supersedes ?? []) {
          const target = byId.get(targetId);
          // 目标可能已经不在库里（归档修剪时物理删过）：这时画不出线，
          // 也不能静默 —— 详情面板会把"作废了 N 条（M 条已不在库里）"写出来。
          if (target !== undefined) push(point, target, 1, 'supersede');
        }
        // 反向也补一次：老条目身上的 supersededBy 指向新条目，两边任一还在都能画出金线
        const successor = point.memory.supersededBy;
        if (typeof successor === 'string' && successor.length > 0) {
          const target = byId.get(successor);
          if (target !== undefined) push(point, target, 1, 'supersede');
        }
      }

      // ② 关键词相似：同簇才做候选，避免 O(n²) 全量比较
      const byCluster = new Map();
      for (const point of points) {
        const list = byCluster.get(point.cluster) ?? [];
        list.push(point);
        byCluster.set(point.cluster, list);
      }
      const candidates = [];
      for (const [, list] of byCluster) {
        for (let i = 0; i < list.length; i += 1) {
          for (let j = i + 1; j < list.length; j += 1) {
            const left = list[i];
            const right = list[j];
            const setA = new Set(left.keywords);
            let shared = 0;
            for (const word of right.keywords) if (setA.has(word)) shared += 1;
            if (shared === 0) continue;
            const score = (2 * shared) / Math.max(1, left.keywords.length + right.keywords.length);
            if (score < minScore) continue;
            candidates.push({ a: left, b: right, score });
          }
        }
      }
      candidates.sort((left, right) => right.score - left.score);
      for (const candidate of candidates) {
        const da = degree.get(candidate.a.id) ?? 0;
        const db = degree.get(candidate.b.id) ?? 0;
        if (da >= maxNeighbors || db >= maxNeighbors) continue;
        if (push(candidate.a, candidate.b, candidate.score, 'topic')) {
          degree.set(candidate.a.id, da + 1);
          degree.set(candidate.b.id, db + 1);
        }
      }
      // 总量封顶：曲线描边的光栅成本跟条数线性相关，宁可少画几条也不能掉帧。
      // 候选已按分数降序，直接截断保留最强的那批（supersede 金线在数组前面，不会被截掉）。
      const capped = edges.length > maxEdges ? edges.slice(0, maxEdges) : edges;
      return capped;
    }

    /**
     * 兜底粘连：没连上任何线的点，连到**全场最近的一颗**（不限于同簇）。
     *
     * 记忆少的时候同簇往往只有一个点（场景各不相同），只按簇连会留下一堆孤点；
     * 跨簇连最近邻，才能让 7 颗记忆也读成一张网而不是一盘散沙。
     */
    function addCohesion(edges, points, options) {
      const maxNeighbors = options?.maxNeighbors ?? 4;
      const degree = new Map();
      const paired = new Set();
      for (const edge of edges) {
        degree.set(edge.a, (degree.get(edge.a) ?? 0) + 1);
        degree.set(edge.b, (degree.get(edge.b) ?? 0) + 1);
        paired.add(`${edge.a}|${edge.b}`);
        paired.add(`${edge.b}|${edge.a}`);
      }
      const extra = [];
      for (const point of points) {
        if ((degree.get(point.id) ?? 0) > 0) continue;
        let nearest = null;
        let best = Infinity;
        for (const other of points) {
          if (other === point) continue;
          if (paired.has(`${point.id}|${other.id}`)) continue;
          const distance = Math.hypot(other.x - point.x, other.y - point.y, other.z - point.z);
          if (distance < best) {
            best = distance;
            nearest = other;
          }
        }
        if (nearest === null) continue;
        paired.add(`${point.id}|${nearest.id}`);
        extra.push({
          a: point.id,
          b: nearest.id,
          score: 0.12,
          kind: 'topic',
          control: {
            x: (point.x + nearest.x) / 2,
            y: (point.y + nearest.y) / 2,
            z: (point.z + nearest.z) / 2,
          },
        });
        degree.set(point.id, (degree.get(point.id) ?? 0) + 1);
        degree.set(nearest.id, (degree.get(nearest.id) ?? 0) + 1);
      }
      void maxNeighbors;
      return extra.length === 0 ? edges : [...edges, ...extra];
    }

    /**
     * 共激活边：由**使用**产生的关系，和上面按关键词相似连出来的 `topic` 边是两回事。
     *
     * - `topic` 边说的是「这两条写得像」：静态，形状完全由分词这把尺子决定；
     * - `recall` 边说的是「这两条一起被想起来过」：动态，由真实召回历史累积，
     *   没人再需要时它自己会衰减掉。这一层才可能在长时间使用后长出没人预先写过的结构。
     *
     * 这一版**只用来画**：不参与注入顺序，也不影响任何召回决策。
     * 先让关系看得见，用一段时间判断它是不是真的有意义，再决定要不要让它反过来影响行为。
     *
     * @param {Array<{id: string, x: number, y: number, z: number}>} points 已经排好位置的星
     * @param {Array<{a: string, b: string, strength: number}>} list 服务端给的可见边
     * @param {{maxEdges?: number}} [options]
     * @returns {Array<{a: string, b: string, score: number, kind: string, control: object}>}
     */
    function buildRecallEdges(points, list, options) {
      const maxEdges = options?.maxEdges ?? 900;
      const rows = Array.isArray(list) ? list : [];
      if (rows.length === 0) return [];
      const byId = new Map(points.map((point) => [point.id, point]));
      // 强度归一化到 0–1：绝对权重每次共现都在涨，画线只该关心"相对强弱"
      let peak = 0;
      for (const row of rows) peak = Math.max(peak, Number(row?.strength) ?? 0);
      const scale = peak > 0 ? peak : 1;
      const edges = [];
      for (const row of rows) {
        const a = byId.get(row?.a);
        const b = byId.get(row?.b);
        // 端点不在这张图上（被过滤/已删除）：画不出来，跳过 —— 不能画一条连到虚空里的线
        if (a === undefined || b === undefined) continue;
        edges.push({
          a: a.id,
          b: b.id,
          score: Math.min(1, Math.max(0, (Number(row.strength) ?? 0) / scale)),
          kind: 'recall',
          control: controlPoint(a, b),
        });
        if (edges.length >= maxEdges) break;
      }
      return edges;
    }

    /** 相机取值收敛：俯仰夹住、距离夹住、yaw 允许无限转。 */
    function clampCamera(camera) {
      const dist = Math.min(CAM_LIMITS.maxDist, Math.max(CAM_LIMITS.minDist, camera.dist));
      const pitch = Math.max(-CAM_LIMITS.maxPitch, Math.min(CAM_LIMITS.maxPitch, camera.pitch));
      return { yaw: camera.yaw, pitch, dist, panX: camera.panX, panY: camera.panY };
    }

    /**
     * 呼吸的原始振荡：返回 −1…1。
     *
     * 为什么不能整屏同步：同步脉动看起来像"整块屏幕在闪"，是最廉价的那种动效。
     * 相位取自点自己的稳定散列，周期 2.8–5.4 秒（相邻两颗差得很远），
     * 读起来才像"星在慢慢呼吸"，而不是灯光秀。
     *
     * 注意周期别拉太长：3.6–7.2 秒那种，在暗背景上会被直接读成"静态" ——
     * 第一版就是这么翻车的（振幅 10%、周期近 7 秒，肉眼几乎察觉不到）。
     *
     * @param {number} time 毫秒
     * @param {number} phase 0–2π（每颗星的固定相位）
     * @returns {number}
     */
    function breathAt(time, phase) {
      const base = Number.isFinite(phase) ? phase : 0;
      const period = 3300 + ((Math.sin(base * 3.7) + 1) / 2) * 2300;
      return Math.sin((time / period) * Math.PI * 2 + base);
    }

    /**
     * 呼吸系数：每颗星都用自己的相位与周期慢速明暗，返回 1±amplitude。
     *
     * @param {number} time 毫秒
     * @param {number} phase 0–2π（每颗星的固定相位）
     * @param {number} [amplitude]
     * @returns {number}
     */
    function breathOf(time, phase, amplitude = 0.1) {
      if (!(amplitude > 0)) return 1;
      return 1 + amplitude * breathAt(time, phase);
    }

    /**
     * 拖拽一步的相机增量。
     *
     * 必须**按增量**算，不能按「离按下点的总位移」算：总位移配 clamp 会粘住 ——
     * 俯仰冲过上限之后继续拖，越界量被记进了起点；往回拖得先把这段"债"还完，视图才动，
     * 手感就是"Y 轴卡手、要拖半天才回来"。
     *
     * @param {{yaw: number, pitch: number}} camera
     * @param {number} dx 本次移动的横向像素
     * @param {number} dy 本次移动的纵向像素
     * @param {{maxPitch: number}} [limits]
     * @returns {{yaw: number, pitch: number, clamped: boolean}}
     */
    function stepOrbit(camera, dx, dy, limits = CAM_LIMITS) {
      const yaw = camera.yaw + dx * 0.006;
      const raw = camera.pitch - dy * 0.006;
      const pitch = Math.max(-limits.maxPitch, Math.min(limits.maxPitch, raw));
      return { yaw, pitch, clamped: pitch !== raw };
    }

    /**
     * 深度色调桶：0 远 / 1 中 / 2 近。
     *
     * 这是"空气透视"的落地点：远处的星要变冷、变淡、变小，近处要更白更实。
     * 切成 3 桶而不是连续值，是为了让精灵贴图能按桶缓存（连续取色就没法缓存了）。
     *
     * @param {number} f 透视系数（越大越近）
     * @returns {0|1|2}
     */
    function toneOf(f) {
      if (!(f > 0)) return 0;
      if (f >= 0.95) return 2;
      if (f >= 0.55) return 1;
      return 0;
    }

    /**
     * 后期合成计划：什么时候该跑 bloom。
     *
     * 只有「光效开 + 最高画质档」才跑：bloom 是多一次全屏合成的成本，
     * 掉帧时应当第一个被牺牲（降档路径会先把 quality 打下来）。
     *
     * @param {{quality: number, glow: boolean}} input
     * @returns {{bloom: boolean, scale: number, alpha: number}}
     */
    function planBloom(input) {
      const glow = input?.glow === true;
      const quality = Number(input?.quality ?? 0);
      const enabled = glow && quality >= 2;
      return { bloom: enabled, scale: enabled ? 0.25 : 0, alpha: enabled ? 0.3 : 0 };
    }

    /**
     * 自动取景：按**投影后的二维包围盒**算相机距离。
     *
     * 用三维半径算是不对的：簇主要沿 z 排布时，投影到屏幕上会明显缩水，
     * 结果整片海又窄又偏。这里扫一圈 yaw（转起来也不溢出画布），取各方向上
     * 最大的横向/纵向跨度，再解出刚好铺满画面的距离（投影尺寸反比于距离，可闭式求解）。
     */
    function fitDistance(points, width, height, fill = 0.82) {
      if (points.length === 0) return CAM_DEFAULT.dist;
      const cosPitch = Math.cos(CAM_DEFAULT.pitch);
      const sinPitch = Math.sin(CAM_DEFAULT.pitch);
      let spanX = 1;
      let spanY = 1;
      const samples = 8;
      for (let step = 0; step < samples; step += 1) {
        const yaw = (step / samples) * Math.PI * 2;
        const cosYaw = Math.cos(yaw);
        const sinYaw = Math.sin(yaw);
        let maxX = 0;
        let maxY = 0;
        for (const point of points) {
          const x1 = point.x * cosYaw - point.z * sinYaw;
          const z1 = point.x * sinYaw + point.z * cosYaw;
          const y1 = point.y * cosPitch - z1 * sinPitch;
          if (Math.abs(x1) > maxX) maxX = Math.abs(x1);
          if (Math.abs(y1) > maxY) maxY = Math.abs(y1);
        }
        spanX = Math.max(spanX, maxX * 2);
        spanY = Math.max(spanY, maxY * 2);
      }
      const needForWidth = (spanX * FOCAL) / Math.max(60, width * fill);
      const needForHeight = (spanY * FOCAL) / Math.max(60, height * fill);
      const distance = Math.max(needForWidth, needForHeight);
      return Math.min(CAM_LIMITS.maxDist, Math.max(CAM_LIMITS.minDist, distance));
    }

    /**
     * 透视投影：先绕 Y 转（yaw）、再绕 X 转（pitch），最后除以深度。
     *
     * 不再给每个点加 sin 抖动的「不规则运动」：那种 ±7px 的漂移每帧只移动 0.2px，
     * 会让小亮点不停跨过像素边界，看起来就是闪和顿。运动只留给相机。
     * @returns {{x: number, y: number, f: number, depth: number}}
     */
    function projectPoint(point, camera, width, height, time, drift) {
      void time;
      void drift;
      const wx = point.x + camera.panX;
      const wy = point.y + camera.panY;
      const wz = point.z;
      const cosYaw = Math.cos(camera.yaw);
      const sinYaw = Math.sin(camera.yaw);
      const cosPitch = Math.cos(camera.pitch);
      const sinPitch = Math.sin(camera.pitch);
      const x1 = wx * cosYaw - wz * sinYaw;
      const z1 = wx * sinYaw + wz * cosYaw;
      const y1 = wy * cosPitch - z1 * sinPitch;
      const z2 = wy * sinPitch + z1 * cosPitch;
      const depth = camera.dist + z2;
      const f = FOCAL / Math.max(140, depth);
      const offsetX = Number.isFinite(camera.offsetX) ? camera.offsetX : 0;
      return { x: width / 2 + offsetX + x1 * f, y: height / 2 + y1 * f, f, depth };
    }

    /**
     * 一次投影整片海（回放时把未到时刻的点标成幽灵）。
     * 投影结果从对象池复用，且在循环外预提三角函数 —— 每帧零临时对象分配，避免 V8 GC 停顿。
     */
    const projectionPool = [];
    function projectAll(points, camera, width, height, time, drift, at) {
      void time;
      void drift;
      const len = points.length;
      const projected = new Array(len);
      const cosYaw = Math.cos(camera.yaw);
      const sinYaw = Math.sin(camera.yaw);
      const cosPitch = Math.cos(camera.pitch);
      const sinPitch = Math.sin(camera.pitch);
      const panX = camera.panX;
      const panY = camera.panY;
      const dist = camera.dist;
      const centerX = width / 2 + (Number.isFinite(camera.offsetX) ? camera.offsetX : 0);
      const centerY = height / 2;
      const hasAt = at !== null && at !== undefined;
      for (let index = 0; index < len; index += 1) {
        const point = points[index];
        const p = projectionPool[index] ?? (projectionPool[index] = { x: 0, y: 0, f: 0, depth: 0, ghost: false, point: null });
        const wx = point.x + panX;
        const wy = point.y + panY;
        const wz = point.z;
        const x1 = wx * cosYaw - wz * sinYaw;
        const z1 = wx * sinYaw + wz * cosYaw;
        const y1 = wy * cosPitch - z1 * sinPitch;
        const z2 = wy * sinPitch + z1 * cosPitch;
        const depth = dist + z2;
        const f = FOCAL / (depth > 140 ? depth : 140);
        p.x = centerX + x1 * f;
        p.y = centerY + y1 * f;
        p.f = f;
        p.depth = depth;
        p.ghost = hasAt && (point.createdAt ?? 0) > at;
        p.point = point;
        projected[index] = p;
      }
      projected.sort((left, right) => right.depth - left.depth);
      return projected;
    }
    //#endregion

    //#region 绘制
    /**
     * 空间导引：只留三圈极淡的纬线。
     * 一开始画了经纬全网格，结果整屏变成一只线框地球 —— 点少的时候它比记忆还抢眼。
     * 现在只用几圈近乎看不见的纬线交代「有纵深」，重心还给星。
     */
    function buildGuides(points) {
      let radius = 170;
      for (const point of points) {
        const distance = Math.hypot(point.x, point.y, point.z);
        if (distance > radius) radius = distance;
      }
      // 三道交错倾斜的星仪轨道环（Orrery Rings）：香槟金与银白，形成克制的天文仪式感
      const specs = [
        { scale: 1.04, tiltX: 0.36, tiltZ: -0.24, stretchZ: 1.12, stroke: 'rgba(226,192,134,0.24)', width: 1.0 },
        { scale: 0.86, tiltX: -0.52, tiltZ: 0.42, stretchZ: 0.94, stroke: 'rgba(206,218,240,0.15)', width: 0.85 },
        { scale: 1.18, tiltX: 0.16, tiltZ: 0.56, stretchZ: 1.06, stroke: 'rgba(218,184,128,0.12)', width: 0.8 },
      ];
      const segments = 64;
      const rings = specs.map((spec) => {
        const r = radius * spec.scale;
        const cx = Math.cos(spec.tiltX);
        const sx = Math.sin(spec.tiltX);
        const cz = Math.cos(spec.tiltZ);
        const sz = Math.sin(spec.tiltZ);
        const pts = [];
        for (let step = 0; step <= segments; step += 1) {
          const angle = (step / segments) * Math.PI * 2;
          const x0 = Math.cos(angle) * r;
          const y0 = 0;
          const z0 = Math.sin(angle) * r * spec.stretchZ;
          // 先绕 X 倾角，再绕 Z 倾角
          const y1 = y0 * cx - z0 * sx;
          const z1 = y0 * sx + z0 * cx;
          const x2 = x0 * cz - y1 * sz;
          const y2 = x0 * sz + y1 * cz;
          pts.push({ x: x2, y: y2, z: z1 });
        }
        pts.stroke = spec.stroke;
        pts.lineWidth = spec.width;
        return pts;
      });
      return { rings, radius };
    }

    /** 画星仪轨道环：零临时对象就地投影，每条环平滑闭合，并在轨道节点点缀极细星标。 */
    function paintGuides(ctx, guides, camera, width, height) {
      if (guides === null) return 0;
      const cosYaw = Math.cos(camera.yaw);
      const sinYaw = Math.sin(camera.yaw);
      const cosPitch = Math.cos(camera.pitch);
      const sinPitch = Math.sin(camera.pitch);
      const panX = camera.panX;
      const panY = camera.panY;
      const dist = camera.dist;
      const centerX = width / 2 + (Number.isFinite(camera.offsetX) ? camera.offsetX : 0);
      const centerY = height / 2;
      for (let rIdx = 0; rIdx < guides.rings.length; rIdx += 1) {
        const ring = guides.rings[rIdx];
        ctx.strokeStyle = ring.stroke ?? 'rgba(223,186,122,0.18)';
        ctx.lineWidth = ring.lineWidth ?? 0.9;
        ctx.beginPath();
        for (let index = 0; index < ring.length; index += 1) {
          const pt = ring[index];
          const wx = pt.x + panX;
          const wy = pt.y + panY;
          const wz = pt.z;
          const x1 = wx * cosYaw - wz * sinYaw;
          const z1 = wx * sinYaw + wz * cosYaw;
          const y1 = wy * cosPitch - z1 * sinPitch;
          const z2 = wy * sinPitch + z1 * cosPitch;
          const depth = dist + z2;
          const f = FOCAL / (depth > 140 ? depth : 140);
          const sx = centerX + x1 * f;
          const sy = centerY + y1 * f;
          if (index === 0) ctx.moveTo(sx, sy);
          else ctx.lineTo(sx, sy);
        }
        ctx.stroke();
        // 轨道上点缀两颗极小香槟金星节
        if (ring.length > 20) {
          ctx.fillStyle = rIdx === 0 ? 'rgba(242,216,166,0.58)' : 'rgba(218,228,246,0.38)';
          const n1 = Math.floor(ring.length * 0.18);
          const n2 = Math.floor(ring.length * 0.66);
          for (let k = 0; k < 2; k += 1) {
            const pt = ring[k === 0 ? n1 : n2];
            const wx = pt.x + panX;
            const wy = pt.y + panY;
            const wz = pt.z;
            const x1 = wx * cosYaw - wz * sinYaw;
            const z1 = wx * sinYaw + wz * cosYaw;
            const y1 = wy * cosPitch - z1 * sinPitch;
            const z2 = wy * sinPitch + z1 * cosPitch;
            const depth = dist + z2;
            const f = FOCAL / (depth > 140 ? depth : 140);
            ctx.beginPath();
            ctx.arc(centerX + x1 * f, centerY + y1 * f, rIdx === 0 ? 1.8 : 1.3, 0, Math.PI * 2);
            ctx.fill();
          }
        }
      }
      ctx.lineWidth = 1;
      return guides.rings.length;
    }

    /** 簇光晕精灵：一张软圆点，按需拉伸。每帧新建径向渐变会白花 50ms 里的一部分。 */
    const haloSprites = new Map();
    function haloSprite(rgb) {
      const key = rgb.join(',');
      const cached = haloSprites.get(key);
      if (cached !== undefined) return cached;
      const size = 128;
      const sprite = document.createElement('canvas');
      sprite.width = size;
      sprite.height = size;
      const ctx = sprite.getContext('2d');
      if (ctx === null) {
        haloSprites.set(key, sprite);
        return sprite;
      }
      const half = size / 2;
      const gradient = ctx.createRadialGradient(half, half, 0, half, half, half);
      gradient.addColorStop(0, `rgba(${rgb.join(',')},0.20)`);
      gradient.addColorStop(0.55, `rgba(${rgb.join(',')},0.07)`);
      gradient.addColorStop(1, `rgba(${rgb.join(',')},0)`);
      ctx.fillStyle = gradient;
      ctx.fillRect(0, 0, size, size);
      haloSprites.set(key, sprite);
      return sprite;
    }

    /** 簇光晕（朴素模式）：一簇一片极淡的圆雾；焦点模式下没命中的簇要一起压暗。 */
    function paintClusterHalos(ctx, projected, width, height, quality, options = {}) {
      if (quality < 1) return 0;
      const focus = options?.focus ?? null;
      const onlyFocus = options?.onlyFocus === true;
      const groups = new Map();
      for (const p of projected) {
        if (p.ghost) continue;
        const key = p.point.cluster;
        const acc = groups.get(key) ?? { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity, n: 0, rgb: p.point.rgb, members: [] };
        acc.minX = Math.min(acc.minX, p.x);
        acc.maxX = Math.max(acc.maxX, p.x);
        acc.minY = Math.min(acc.minY, p.y);
        acc.maxY = Math.max(acc.maxY, p.y);
        acc.n += 1;
        acc.members.push(p.point.id);
        groups.set(key, acc);
      }
      let drawn = 0;
      const pulseOf = typeof options?.pulseOf === 'function' ? options.pulseOf : null;
      for (const [, acc] of groups) {
        if (acc.n < 1) continue;
        const cx = (acc.minX + acc.maxX) / 2;
        const cy = (acc.minY + acc.maxY) / 2;
        const radius = Math.max(46, Math.hypot((acc.maxX - acc.minX) / 2, (acc.maxY - acc.minY) / 2) * 1.9 + 28);
        if (cx < -radius || cx > width + radius || cy < -radius || cy > height + radius) continue;
        const focused = focus === null || !onlyFocus || acc.members.some((id) => focus.has(id));
        // 朴素模式同样要让光斑跟着星一起呼吸，否则"星在动、光斑不动"
        let pulse = 0;
        if (pulseOf !== null && acc.members.length > 0) {
          let sum = 0;
          for (const member of acc.members) {
            const value = pulseOf(member);
            if (Number.isFinite(value)) sum += value;
          }
          pulse = sum / acc.members.length;
        }
        ctx.globalAlpha = (focused ? 1 : 0.15) * (1 + 0.3 * pulse);
        const size = radius * 2 * (1 + 0.06 * pulse);
        ctx.drawImage(haloSprite(acc.rgb), cx - size / 2, cy - size / 2, size, size);
        drawn += 1;
      }
      ctx.globalAlpha = 1;
      return drawn;
    }

    /**
     * 胶片颗粒：128×128 的灰阶噪声平铺在画布上（CSS 叠层，不占帧内成本）。
     *
     * 为什么需要：大面积的径向渐变在 8bit 下必然有色带，一有带子就显"廉价"；
     * 一层 3% 的噪声能把色带打散，人也更容易把它读成"照片"而不是"渲染图"。
     */
    let grainCache = null;
    function grainDataUrl() {
      if (grainCache !== null) return grainCache;
      const size = 128;
      const canvas = document.createElement('canvas');
      canvas.width = size;
      canvas.height = size;
      const ctx = canvas.getContext('2d');
      if (ctx === null || typeof ctx.createImageData !== 'function' || typeof ctx.putImageData !== 'function') {
        grainCache = '';
        return '';
      }
      const image = ctx.createImageData(size, size);
      for (let index = 0; index < image.data.length; index += 4) {
        const value = 112 + Math.round(rand01(`grain:${index}`) * 86);
        image.data[index] = value;
        image.data[index + 1] = value;
        image.data[index + 2] = value;
        image.data[index + 3] = 255;
      }
      ctx.putImageData(image, 0, 0);
      grainCache = canvas.toDataURL('image/png');
      return grainCache;
    }

    /**
     * 星云精灵：一簇一张「真云」而不是一个软圆点。
     *
     * 廉价感的根源之一就是"一团均匀的光斑"。真星云有几个特征，这里逐条照做：
     * ① 不是圆的 —— 4–5 个大小不一的 blob 叠出来，边缘自然不规则；
     * ② 有冷暖差 —— 每簇主色再混一点紫 / 青 / 琥珀，单色会显得假；
     * ③ 有暗隙 —— 用 destination-out 挖几道低透明度的暗缝，看起来像被尘埃遮住；
     * ④ 有亮结 —— 云里点几颗更亮的小凸起，人眼会把它读成"深度"。
     *
     * 烘焙一次、按簇键缓存；每帧只做一次 drawImage。
     */
    const cloudSprites = new Map();
    const CLOUD_SIZE = 256;
    /** 和主色搭配的冷/暖邻居：单色云最假，混一点邻近色立刻"有气质" */
    const CLOUD_COMPANIONS = [
      [122, 96, 226],
      [70, 148, 208],
      [228, 168, 112],
    ];
    function cloudSprite(rgb, cacheKey) {
      const key = `${rgb[0]},${rgb[1]},${rgb[2]}:${cacheKey}`;
      const cached = cloudSprites.get(key);
      if (cached !== undefined) return cached;
      const sprite = document.createElement('canvas');
      sprite.width = CLOUD_SIZE;
      sprite.height = CLOUD_SIZE;
      const ctx = sprite.getContext('2d');
      if (ctx === null) {
        cloudSprites.set(key, sprite);
        return sprite;
      }
      const half = CLOUD_SIZE / 2;
      // ① + ② 叠 blob，每个 blob 稍微偏色
      const blobs = 4 + Math.floor(rand01(`${key}:n`) * 2);
      for (let index = 0; index < blobs; index += 1) {
        const cx = half + (rand01(`${key}:x:${index}`) - 0.5) * half * 0.95;
        const cy = half + (rand01(`${key}:y:${index}`) - 0.5) * half * 0.95;
        const radius = half * (0.38 + rand01(`${key}:r:${index}`) * 0.42);
        const companion = CLOUD_COMPANIONS[index % CLOUD_COMPANIONS.length];
        const tint = mixRgb(rgb, companion, 0.22 + rand01(`${key}:t:${index}`) * 0.3);
        const gradient = ctx.createRadialGradient(cx, cy, 0, cx, cy, radius);
        gradient.addColorStop(0, `rgba(${tint.join(',')},0.22)`);
        gradient.addColorStop(0.45, `rgba(${tint.join(',')},0.08)`);
        gradient.addColorStop(1, `rgba(${tint.join(',')},0)`);
        ctx.fillStyle = gradient;
        ctx.fillRect(0, 0, CLOUD_SIZE, CLOUD_SIZE);
      }
      // ③ 暗隙：挖掉几条低透明度的缝，云才有"纤维感"
      ctx.globalCompositeOperation = 'destination-out';
      const veins = 14 + Math.floor(rand01(`${key}:v`) * 10);
      for (let index = 0; index < veins; index += 1) {
        const cx = half + (rand01(`${key}:vx:${index}`) - 0.5) * CLOUD_SIZE * 0.9;
        const cy = half + (rand01(`${key}:vy:${index}`) - 0.5) * CLOUD_SIZE * 0.9;
        const radius = 10 + rand01(`${key}:vr:${index}`) * 34;
        const punch = ctx.createRadialGradient(cx, cy, 0, cx, cy, radius);
        punch.addColorStop(0, `rgba(0,0,0,${0.1 + rand01(`${key}:va:${index}`) * 0.16})`);
        punch.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = punch;
        ctx.fillRect(cx - radius, cy - radius, radius * 2, radius * 2);
      }
      // ④ 亮结
      ctx.globalCompositeOperation = 'source-over';
      const knots = 5 + Math.floor(rand01(`${key}:k`) * 5);
      for (let index = 0; index < knots; index += 1) {
        const cx = half + (rand01(`${key}:kx:${index}`) - 0.5) * half * 1.1;
        const cy = half + (rand01(`${key}:ky:${index}`) - 0.5) * half * 1.1;
        const radius = 3 + rand01(`${key}:kr:${index}`) * 7;
        const knot = ctx.createRadialGradient(cx, cy, 0, cx, cy, radius);
        const glow = mixRgb(rgb, [255, 255, 255], 0.45);
        knot.addColorStop(0, `rgba(${glow.join(',')},0.55)`);
        knot.addColorStop(1, `rgba(${glow.join(',')},0)`);
        ctx.fillStyle = knot;
        ctx.fillRect(cx - radius, cy - radius, radius * 2, radius * 2);
      }
      cloudSprites.set(key, sprite);
      return sprite;
    }

    /**
     * 每帧的云层计划（纯函数，方便离线盯住排序与剔除）。
     *
     * 只在最高画质档出云：云是整屏级别的填充，掉帧时必须第一个让位。
     * 排序按深度**从远到近**，近云才能压住远处的星，画面才有前后关系。
     *
     * @param {Array<{x: number, y: number, depth: number, ghost: boolean, point: {cluster: string, rgb: number[]}}>} projected
     * @param {number} width
     * @param {number} height
     * @param {{quality?: number}} [options]
     * @returns {Array<{cluster: string, rgb: number[], x: number, y: number, radius: number, depth: number}>}
     */
    function clusterCloudPlan(projected, width, height, options = {}) {
      const quality = options?.quality ?? 2;
      if (quality < 2) return [];
      const groups = new Map();
      for (const p of projected) {
        if (p.ghost) continue;
        const key = String(p.point.cluster ?? '其它');
        const acc = groups.get(key) ?? { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity, n: 0, depth: 0, rgb: p.point.rgb, members: [] };
        acc.minX = Math.min(acc.minX, p.x);
        acc.maxX = Math.max(acc.maxX, p.x);
        acc.minY = Math.min(acc.minY, p.y);
        acc.maxY = Math.max(acc.maxY, p.y);
        acc.n += 1;
        acc.depth += p.depth ?? 0;
        acc.members.push(p.point.id);
        groups.set(key, acc);
      }
      const plan = [];
      const focus = options?.focus ?? null;
      const onlyFocus = options?.onlyFocus === true;
      const pulseOf = typeof options?.pulseOf === 'function' ? options.pulseOf : null;
      for (const [cluster, acc] of groups) {
        if (acc.n === 0) continue;
        const x = (acc.minX + acc.maxX) / 2;
        const y = (acc.minY + acc.maxY) / 2;
        // 云比点云范围再外扩一圈，才像"星嵌在云里"；上限压到 440：太大的云就是一团雾
        const radius = Math.min(440, Math.max(100, Math.hypot((acc.maxX - acc.minX) / 2, (acc.maxY - acc.minY) / 2) * 1.05 + 72));
        if (x < -radius || x > width + radius || y < -radius || y > height + radius) continue;
        // 焦点模式：这一簇里有没有命中 —— 没有的话整片云也要跟着压暗，
        // 否则按钮按下后星暗了、云还亮着，看起来就是"还有些亮着"
        const focused = focus === null || !onlyFocus || acc.members.some((id) => focus.has(id));
        /**
         * 云要**跟着簇里的星一起呼吸**：取成员呼吸值的平均。
         *
         * 之前云有自己的 4.2 秒正弦（±8%），和星星的相位没关系 —— 结果就是
         * "星在呼吸、包着它的那团光没动"，看着很别扭。云是星的可见外壳，
         * 外壳必须跟着内核走，否则两层会互相拆台。
         */
        let pulse = 0;
        if (pulseOf !== null) {
          let sum = 0;
          let counted = 0;
          for (const member of acc.members) {
            const value = pulseOf(member);
            if (!Number.isFinite(value)) continue;
            sum += value;
            counted += 1;
          }
          pulse = counted === 0 ? 0 : sum / counted;
        }
        plan.push({ cluster, count: acc.n, rgb: acc.rgb, x, y, radius, depth: acc.depth / acc.n, focused, pulse });
      }
      plan.sort((left, right) => right.depth - left.depth);
      return plan;
    }

    /** 磨砂星云泡囊精灵：把柔雾渐变 + 玻璃细边 + 左上月牙高光烘焙进离屏贴图，帧内只做一次 drawImage。 */
    const orbSprites = new Map();
    const ORB_SPRITE_SIZE = 256;
    function orbSprite(rgb) {
      const key = `${rgb[0]},${rgb[1]},${rgb[2]}`;
      const cached = orbSprites.get(key);
      if (cached !== undefined) return cached;
      const sprite = document.createElement('canvas');
      sprite.width = ORB_SPRITE_SIZE;
      sprite.height = ORB_SPRITE_SIZE;
      const ctx = sprite.getContext('2d');
      if (ctx !== null) {
        const half = ORB_SPRITE_SIZE / 2;
        const r = half - 4;
        const fill = ctx.createRadialGradient(half - r * 0.28, half - r * 0.28, r * 0.06, half, half, r);
        fill.addColorStop(0, 'rgba(255,248,238,0.10)');
        fill.addColorStop(0.58, `rgba(${key},0.065)`);
        fill.addColorStop(1, 'rgba(220,228,244,0.025)');
        ctx.fillStyle = fill;
        ctx.beginPath();
        ctx.arc(half, half, r, 0, Math.PI * 2);
        ctx.fill();
        // 外环细玻璃边
        ctx.strokeStyle = 'rgba(232,236,246,0.26)';
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.arc(half, half, r, 0, Math.PI * 2);
        ctx.stroke();
        // 左上角高光月牙弧
        ctx.strokeStyle = 'rgba(246,226,192,0.42)';
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.arc(half, half, r, Math.PI * 1.05, Math.PI * 1.62);
        ctx.stroke();
      }
      orbSprites.set(key, sprite);
      return sprite;
    }

    /** 画云层：加性合成，微弱呼吸；云在星**之下**、但在远端星之上（靠深度排序近似）。 */
    function paintClusterClouds(ctx, projected, width, height, options = {}) {
      const plan = clusterCloudPlan(projected, width, height, options);
      if (plan.length === 0) return 0;
      const presence = options?.presence ?? null;
      // 一次线性扫描算齐每簇可见度，避免帧内 O(clusters × N) 嵌套循环
      let visByCluster = null;
      if (presence !== null) {
        visByCluster = new Map();
        for (let index = 0; index < projected.length; index += 1) {
          const p = projected[index];
          const key = String(p.point.cluster ?? '其它');
          let acc = visByCluster.get(key);
          if (acc === undefined) {
            acc = { sum: 0, count: 0 };
            visByCluster.set(key, acc);
          }
          acc.sum += presence.get(p.point.id) ?? 1;
          acc.count += 1;
        }
      }
      const cloudAlphaScale = Number.isFinite(options?.cloudAlphaScale) ? options.cloudAlphaScale : 1;
      let drawn = 0;
      if (cloudAlphaScale >= 0.02) {
        ctx.globalCompositeOperation = 'lighter';
        for (let index = 0; index < plan.length; index += 1) {
          const cloud = plan[index];
          let vis = 1;
          if (visByCluster !== null) {
            const acc = visByCluster.get(cloud.cluster);
            vis = acc === undefined || acc.count === 0 ? 0 : acc.sum / acc.count;
          }
          cloud.vis = vis;
          if (vis < 0.05) continue;
          // 越远越淡：空气透视
          const depthFade = Math.max(0.35, Math.min(1, 1.35 - cloud.depth / 2600));
          // 云跟着簇内星的平均呼吸一起动（幅度比星略小：外壳不该比内核更跳）
          const breathe = 1 + 0.28 * (cloud.pulse ?? 0);
          // 焦点模式：没命中的簇整片压到 18%，跟被压暗的星保持一致
          ctx.globalAlpha = 0.22 * cloudAlphaScale * depthFade * breathe * vis * (cloud.focused ? 1 : 0.18);
          // 云的尺寸也跟着呼吸一起胀缩，和星的光晕同步（只动透明度会显得"壳是死的"）
          const cloudSize = cloud.radius * 2 * (1 + 0.06 * (cloud.pulse ?? 0));
          ctx.drawImage(cloudSprite(cloud.rgb, cloud.cluster), cloud.x - cloudSize / 2, cloud.y - cloudSize / 2, cloudSize, cloudSize);
          drawn += 1;
        }
      } else {
        for (let index = 0; index < plan.length; index += 1) {
          const cloud = plan[index];
          let vis = 1;
          if (visByCluster !== null) {
            const acc = visByCluster.get(cloud.cluster);
            vis = acc === undefined || acc.count === 0 ? 0 : acc.sum / acc.count;
          }
          cloud.vis = vis;
        }
      }
      // 星团磨砂星云泡囊（Cluster Glass Orb）：走预烘焙精灵贴图，零每帧渐变光栅化开销
      ctx.globalCompositeOperation = 'source-over';
      const showClusterLabels = options?.showClusterLabels === true;
      if (showClusterLabels) {
        ctx.font = '12px "PingFang SC","Microsoft YaHei UI",system-ui,sans-serif';
        ctx.textAlign = 'center';
        ctx.lineWidth = 3;
        ctx.strokeStyle = 'rgba(14,16,23,0.78)';
        ctx.fillStyle = '#ece6dc';
      }
      for (let index = 0; index < plan.length; index += 1) {
        const cloud = plan[index];
        if ((cloud.count ?? 0) < 3 || (cloud.vis ?? 1) < 0.05) continue;
        const depthFade = Math.max(0.45, Math.min(1, 1.35 - cloud.depth / 2600));
        const focusFade = cloud.focused ? 1 : 0.16;
        const orbR = Math.max(46, Math.min(165, cloud.radius * 0.54 * (1 + 0.03 * (cloud.pulse ?? 0))));
        const orbSize = orbR * 2;
        ctx.globalAlpha = depthFade * focusFade * (cloud.vis ?? 1);
        ctx.drawImage(orbSprite(cloud.rgb), cloud.x - orbR, cloud.y - orbR, orbSize, orbSize);
        if (showClusterLabels && cloud.cluster && cloud.cluster.length > 0) {
          ctx.globalAlpha = 0.78 * depthFade * focusFade * (cloud.vis ?? 1);
          ctx.strokeText(cloud.cluster, cloud.x, cloud.y - orbR + 18);
          ctx.fillText(cloud.cluster, cloud.x, cloud.y - orbR + 18);
        }
      }
      if (showClusterLabels) ctx.textAlign = 'left';
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = 1;
      ctx.lineWidth = 1;
      return drawn;
    }

    /** 帧内复用：按透明度档位分桶，把上千条线压成十几次 stroke。 */
    const EDGE_BUCKETS = 10;
    const edgeBuckets = Array.from({ length: EDGE_BUCKETS }, () => []);
    /** 取代金线单独一桶：不能和最高透明度档共用，否则会被染成金色。 */
    const goldScratch = [];
    /**
     * 共激活线（青）也单独一桶，理由同上：颜色不同就不能共用一个 strokeStyle。
     * 它和冷蓝的相似度线、金色取代线是三种完全不同的关系，混在一起就都读不出来了。
     */
    const recallScratch = [];

    /**
     * 星点用预热精灵贴图：比逐点 arc()+fill() 便宜一个数量级。
     * 这是给「光晕」用的柔光精灵（只有热点会用到）。
     */
    const POINT_SPRITE_SIZE = 40;
    const pointSprites = new Map();
    function pointSprite(rgb, tone = 1) {
      const key = `${rgb[0]},${rgb[1]},${rgb[2]}:${tone}`;
      const cached = pointSprites.get(key);
      if (cached !== undefined) return cached;
      const sprite = document.createElement('canvas');
      sprite.width = POINT_SPRITE_SIZE;
      sprite.height = POINT_SPRITE_SIZE;
      const ctx = sprite.getContext('2d');
      if (ctx === null) {
        pointSprites.set(key, sprite);
        return sprite;
      }
      const half = POINT_SPRITE_SIZE / 2;
      const body = tone === 0 ? mixRgb(rgb, HAZE_RGB, 0.4) : tone === 2 ? mixRgb(rgb, [255, 255, 255], 0.2) : rgb;
      const gradient = ctx.createRadialGradient(half, half, 0, half, half, half);
      gradient.addColorStop(0, `rgba(${body.join(',')},1)`);
      gradient.addColorStop(0.18, `rgba(${body.join(',')},1)`);
      gradient.addColorStop(0.45, `rgba(${body.join(',')},0.34)`);
      gradient.addColorStop(1, `rgba(${body.join(',')},0)`);
      ctx.fillStyle = gradient;
      ctx.beginPath();
      ctx.arc(half, half, half, 0, Math.PI * 2);
      ctx.fill();
      pointSprites.set(key, sprite);
      return sprite;
    }

    /** 颜色混合：把 rgb 朝 target 拉 t（0–1）。 */
    function mixRgb(rgb, target, t) {
      const k = Math.max(0, Math.min(1, t));
      return [
        Math.round(rgb[0] + (target[0] - rgb[0]) * k),
        Math.round(rgb[1] + (target[1] - rgb[1]) * k),
        Math.round(rgb[2] + (target[2] - rgb[2]) * k),
      ];
    }

    /** 远处的星往冷灰蓝拉：这是"空气透视"，也是画面不显平的关键之一。 */
    const HAZE_RGB = [86, 108, 146];

    /**
     * 每颗星都有的「柔光层」精灵。
     *
     * 真正的星是「亮核 + 彩色扩散」，只有实心点就像贴纸。这一层用加性合成叠上去，
     * 再配一张低分辨率的 bloom，才会看起来真的在发光。按色调桶缓存（3 档 × 6 种层色）。
     */
    const softGlowSprites = new Map();
    function softGlowSprite(rgb, tone = 1) {
      const key = `${rgb[0]},${rgb[1]},${rgb[2]}:${tone}`;
      const cached = softGlowSprites.get(key);
      if (cached !== undefined) return cached;
      const size = 64;
      const sprite = document.createElement('canvas');
      sprite.width = size;
      sprite.height = size;
      const ctx = sprite.getContext('2d');
      if (ctx === null) {
        softGlowSprites.set(key, sprite);
        return sprite;
      }
      const half = size / 2;
      const body = tone === 0 ? mixRgb(rgb, HAZE_RGB, 0.4) : tone === 2 ? mixRgb(rgb, [255, 255, 255], 0.18) : rgb;
      const peak = tone === 0 ? 0.3 : tone === 2 ? 0.62 : 0.46;
      const gradient = ctx.createRadialGradient(half, half, 0, half, half, half);
      gradient.addColorStop(0, `rgba(${body.join(',')},${peak})`);
      gradient.addColorStop(0.28, `rgba(${body.join(',')},${peak * 0.5})`);
      gradient.addColorStop(0.62, `rgba(${body.join(',')},${peak * 0.14})`);
      gradient.addColorStop(1, `rgba(${body.join(',')},0)`);
      ctx.fillStyle = gradient;
      ctx.fillRect(0, 0, size, size);
      softGlowSprites.set(key, sprite);
      return sprite;
    }

    // 合并柔光图集（512×256 单张大画布 >= 256px，确保 Chromium 驻留 GPU 纹理，避免 21 张 64×64 小画布反复上传）
    const glowAtlasCache = { canvas: null, rects: new Map() };
    function getGlowAtlas(colors) {
      if (glowAtlasCache.canvas !== null) return glowAtlasCache;
      const tile = 64;
      const cols = 8;
      const rows = 4;
      const atlas = document.createElement('canvas');
      atlas.width = cols * tile;
      atlas.height = rows * tile;
      const actx = atlas.getContext('2d');
      if (actx === null) return null;
      let idx = 0;
      for (const rgb of colors) {
        for (let tone = 0; tone <= 2; tone += 1) {
          const key = `${rgb[0]},${rgb[1]},${rgb[2]}:${tone}`;
          if (glowAtlasCache.rects.has(key)) continue;
          const col = idx % cols;
          const row = (idx / cols) | 0;
          if (row >= rows) break;
          const sprite = softGlowSprite(rgb, tone);
          actx.drawImage(sprite, col * tile, row * tile);
          glowAtlasCache.rects.set(key, { x: col * tile, y: row * tile, size: tile });
          idx += 1;
        }
      }
      glowAtlasCache.canvas = atlas;
      return glowAtlasCache;
    }

    /**
     * 实心星点的「整像素尺寸档位」。
     *
     * 关键点：每帧按浮点尺寸缩放同一张大精灵，会让浏览器每帧重新采样一次，
     * 小亮点就会闪。这里把直径量化到离散档位、按 1:1 绘制，采样恒定 —— 闪烁消失。
     */
    const POINT_SIZE_STEPS = [2, 3, 4, 5, 6, 7, 8, 9, 10, 12, 14, 16, 18, 20, 24, 28, 32, 40];
    const dotSprites = new Map();
    function dotSprite(rgb, step, tone = 1) {
      const key = `${rgb[0]},${rgb[1]},${rgb[2]}:${step}:${tone}`;
      const cached = dotSprites.get(key);
      if (cached !== undefined) return cached;
      const sprite = document.createElement('canvas');
      sprite.width = step;
      sprite.height = step;
      const ctx = sprite.getContext('2d');
      if (ctx === null) {
        dotSprites.set(key, sprite);
        return sprite;
      }
      const half = step / 2;
      // 远：拉向冷灰、整体压暗；近：提亮并让白核更实 —— 只用三档，缓存得住
      const body = tone === 0 ? mixRgb(rgb, HAZE_RGB, 0.42) : tone === 2 ? mixRgb(rgb, [255, 255, 255], 0.16) : rgb;
      const bodyAlpha = tone === 0 ? 0.78 : tone === 2 ? 1 : 0.95;
      ctx.fillStyle = `rgba(${body.join(',')},${bodyAlpha})`;
      ctx.beginPath();
      ctx.arc(half, half, Math.max(0.5, half - 0.35), 0, Math.PI * 2);
      ctx.fill();
      if (step >= 8) {
        // 近处的大星给一点亮核，远的小点不需要
        ctx.fillStyle = tone === 0 ? 'rgba(190,205,230,0.32)' : tone === 2 ? 'rgba(255,255,255,0.78)' : 'rgba(255,255,255,0.55)';
        ctx.beginPath();
        ctx.arc(half, half, Math.max(0.5, half * (tone === 2 ? 0.5 : 0.42)), 0, Math.PI * 2);
        ctx.fill();
      }
      dotSprites.set(key, sprite);
      return sprite;
    }

    /** 直径（设备像素）→ 最近的档位。 */
    function nearestSizeStep(diameter) {
      let best = POINT_SIZE_STEPS[0];
      let bestDelta = Infinity;
      for (let index = 0; index < POINT_SIZE_STEPS.length; index += 1) {
        const step = POINT_SIZE_STEPS[index];
        const delta = Math.abs(step - diameter);
        if (delta < bestDelta) {
          bestDelta = delta;
          best = step;
        }
      }
      return best;
    }

    function bucketOf(alpha, max) {
      return Math.min(EDGE_BUCKETS - 1, Math.max(0, Math.floor((alpha / Math.max(0.0001, max)) * EDGE_BUCKETS)));
    }

    const edgeMidScratch = { x: 0, y: 0 };
    function paintEdges(ctx, edges, positions, options) {
      const focus = options?.focus ?? null;
      const onlyFocus = options?.onlyFocus === true;
      const presence = options?.presence ?? null;
      const projectWorld = options?.projectWorld ?? null;
      const projectWorldInto = options?.projectWorldInto ?? null;
      // 金线（取代关系）可以整类关掉：库里只有一两条时，一条亮金线飘在一堆冷色细线里很扎眼
      const showGold = options?.showGold !== false;
      // 共激活线同理：新库还没积累出关系时，这一层是空的，开关也不该让人以为坏了
      const showRecall = options?.showRecall !== false;
      // 「只看」：把相似度线整片藏起来，只留共激活线与取代金线 ——
      // 这一层的边天生稀薄，混在两千条蓝线里根本看不出有没有长出来
      const onlyRecall = options?.onlyRecall === true;
      const straight = options?.straight === true;
      for (let bucket = 0; bucket < EDGE_BUCKETS; bucket += 1) edgeBuckets[bucket].length = 0;
      goldScratch.length = 0;
      recallScratch.length = 0;
      let goldCount = 0;
      let recallCount = 0;
      let total = 0;
      let curved = 0;
      for (let index = 0; index < edges.length; index += 1) {
        const edge = edges[index];
        if (edge.kind === 'supersede' && !showGold) continue;
        if (edge.kind === 'recall' && !showRecall) continue;
        if (onlyRecall && edge.kind !== 'recall' && edge.kind !== 'supersede') continue;
        const a = positions.get(edge.a);
        const b = positions.get(edge.b);
        if (a === undefined || b === undefined) continue;
        // 可见度取两端最小值：一端还在淡出，整条线跟着淡，不会突然断
        const vis = presence === null ? (a.ghost || b.ghost ? 0 : 1) : Math.min(presence.get(edge.a) ?? 1, presence.get(edge.b) ?? 1);
        if (vis < 0.02) continue;
        if (onlyFocus && focus !== null && !(focus.has(edge.a) && focus.has(edge.b))) continue;
        const near = (a.f + b.f) * 0.5;
        // 共激活线用另一条曲线：它的 score 是"相对强度"（0–1），相似度线的 score 是 Jaccard，
        // 两者量纲不同，套同一个系数会让一类关系全军覆没
        const alpha =
          edge.kind === 'recall'
            ? Math.min(0.55, (0.06 + edge.score * 0.34) * near * 1.7) * vis
            : Math.min(0.5, (0.03 + edge.score * 0.18) * near * 1.7) * vis;
        // 远处几乎看不见的线直接跳过：省下的正是曲线光栅化的主要成本
        if (alpha < 0.03) continue;
        let mx = (a.x + b.x) * 0.5;
        let my = (a.y + b.y) * 0.5;
        if (edge.control !== undefined) {
          if (projectWorldInto !== null) {
            projectWorldInto(edge.control, edgeMidScratch);
            mx = edgeMidScratch.x;
            my = edgeMidScratch.y;
          } else if (projectWorld !== null) {
            const mid = projectWorld(edge.control);
            if (mid !== null && mid !== undefined) {
              mx = mid.x;
              my = mid.y;
            }
          }
        }
        const target = edge.kind === 'supersede' ? goldScratch : edge.kind === 'recall' ? recallScratch : edgeBuckets[bucketOf(alpha, 0.5)];
        target.push(a.x, a.y, mx, my, b.x, b.y);
        if (edge.kind === 'supersede') goldCount += 1;
        if (edge.kind === 'recall') recallCount += 1;
        curved += 1;
        total += 1;
      }
      ctx.globalCompositeOperation = 'lighter';
      for (let bucket = 0; bucket < EDGE_BUCKETS; bucket += 1) {
        const list = edgeBuckets[bucket];
        if (list.length === 0) continue;
        const alpha = 0.04 + (bucket / (EDGE_BUCKETS - 1)) * 0.24;
        // 线宽跟着深度走：近处的丝带略粗、远处的细到几乎看不见 —— 统一 1px 是"网格布"的来源
        ctx.lineWidth = bucket >= EDGE_BUCKETS * 0.6 ? 1.3 : 0.8;
        ctx.strokeStyle = `rgba(150,185,240,${alpha.toFixed(3)})`;
        ctx.beginPath();
        if (straight) {
          for (let index = 0; index < list.length; index += 6) {
            ctx.moveTo(list[index], list[index + 1]);
            ctx.lineTo(list[index + 4], list[index + 5]);
          }
        } else {
          for (let index = 0; index < list.length; index += 6) {
            ctx.moveTo(list[index], list[index + 1]);
            ctx.quadraticCurveTo(list[index + 2], list[index + 3], list[index + 4], list[index + 5]);
          }
        }
        ctx.stroke();
      }
      if (goldScratch.length > 0) {
        // 金线是"强调"，不是"主角"：0.62 的亮度配 1.5px 在冷色细线里太扎眼，压到 0.4 / 1.3
        ctx.lineWidth = 1.3;
        ctx.strokeStyle = 'rgba(233,192,122,.40)';
        ctx.beginPath();
        if (straight) {
          for (let index = 0; index < goldScratch.length; index += 6) {
            ctx.moveTo(goldScratch[index], goldScratch[index + 1]);
            ctx.lineTo(goldScratch[index + 4], goldScratch[index + 5]);
          }
        } else {
          for (let index = 0; index < goldScratch.length; index += 6) {
            ctx.moveTo(goldScratch[index], goldScratch[index + 1]);
            ctx.quadraticCurveTo(goldScratch[index + 2], goldScratch[index + 3], goldScratch[index + 4], goldScratch[index + 5]);
          }
        }
        ctx.stroke();
      }
      if (recallScratch.length > 0) {
        // 青色 = "这两条一起被想起来过"。比金线更淡、更细：
        // 关系是会变的（衰减、重连），它不是结论，只是使用留下的痕迹。
        // 「只看」模式下它是画面主角，给足亮度与线宽。
        ctx.lineWidth = onlyRecall ? 1.5 : 1.1;
        ctx.strokeStyle = onlyRecall ? 'rgba(140,232,204,.58)' : 'rgba(126,224,196,.40)';
        ctx.beginPath();
        if (straight) {
          for (let index = 0; index < recallScratch.length; index += 6) {
            ctx.moveTo(recallScratch[index], recallScratch[index + 1]);
            ctx.lineTo(recallScratch[index + 4], recallScratch[index + 5]);
          }
        } else {
          for (let index = 0; index < recallScratch.length; index += 6) {
            ctx.moveTo(recallScratch[index], recallScratch[index + 1]);
            ctx.quadraticCurveTo(recallScratch[index + 2], recallScratch[index + 3], recallScratch[index + 4], recallScratch[index + 5]);
          }
        }
        ctx.stroke();
      }
      ctx.globalCompositeOperation = 'source-over';
      ctx.lineWidth = 1;
      return { total, goldCount, recallCount, curved, buckets: EDGE_BUCKETS };
    }

    /** 可见度缓动：帧率无关（指数趋近），让时间轴上的星是「淡出/淡入」而不是硬切。 */
    function easePresence(current, target, dtMs) {
      const k = 1 - Math.exp(-Math.max(0, dtMs) / 110);
      const next = current + (target - current) * k;
      return Math.abs(next - target) < 0.004 ? target : next;
    }

    /**
     * 深空底：近黑基底 + 极弱的银河带 + 稀疏星尘 + 强暗角，烘焙一次当 CSS 背景。
     *
     * 两轮试错的结论：背景**不能自己"有内容"**。
     * - 大面低频渐变 = 糊（0.33 的毛病）；
     * - 上万颗星尘 + 明显银河带 = 抢眼（0.34 的毛病）：背景上又有一片星星，跟记忆星打架，
     *   整张图就变成"有很浓的背景感"的壁纸。
     *
     * 深空之所以深，是因为**背后几乎是空的**：真正的层次交给场景里的星、云、连线去撑，
     * 背景只负责"黑得下去"和"边缘收得住"。所以这里只剩：近黑基底、几乎看不见的银河痕迹、
     * 稀疏到像尘埃的碎光，以及一道很长的暗角。
     */
    function paintDeepSpace(canvas, width, height, dpr, colors) {
      const pad = 24;
      const w = width + pad;
      const h = height + pad;
      const scale = Math.min(1.5, Math.max(1, dpr || 1));
      canvas.width = Math.max(1, Math.round(w * scale));
      canvas.height = Math.max(1, Math.round(h * scale));
      const ctx = canvas.getContext('2d');
      ctx.setTransform(scale, 0, 0, scale, 0, 0);
      ctx.clearRect(0, 0, w, h);
      const palette = Array.isArray(colors) && colors.length > 0 ? colors : [[120, 150, 230]];

      // ① 基底：哑光炭蓝黑曜石（有空气感与深浅层次，彻底告别死黑块）
      const base = ctx.createLinearGradient(0, 0, w * 0.72, h);
      base.addColorStop(0, '#22242e');
      base.addColorStop(0.45, '#151822');
      base.addColorStop(1, '#0e1017');
      ctx.fillStyle = base;
      ctx.fillRect(0, 0, w, h);

      // ② 柔和收边暗角（放在暖光之前，不把左上日光压灭）
      const vignette = ctx.createRadialGradient(w * 0.36, h * 0.42, Math.min(w, h) * 0.22, w * 0.45, h * 0.5, Math.max(w, h) * 0.88);
      vignette.addColorStop(0, 'rgba(0,0,0,0)');
      vignette.addColorStop(0.72, 'rgba(10,12,18,0.28)');
      vignette.addColorStop(1, 'rgba(7,9,14,0.58)');
      ctx.fillStyle = vignette;
      ctx.fillRect(0, 0, w, h);

      // ③ 左上角柔润暖金日光晕（暗夜星仪核心光氛：琥珀暖光漫进炭黑夜空）
      const warmGlow = ctx.createRadialGradient(w * 0.12, h * 0.10, 0, w * 0.14, h * 0.12, Math.max(w, h) * 0.58);
      warmGlow.addColorStop(0, 'rgba(222,178,122,0.34)');
      warmGlow.addColorStop(0.28, 'rgba(186,142,96,0.17)');
      warmGlow.addColorStop(0.58, 'rgba(110,118,154,0.06)');
      warmGlow.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = warmGlow;
      ctx.fillRect(0, 0, w, h);

      // ④ 银河痕迹：两层压扁椭圆，透明度低到"如果不去看就看不见"
      const bandAngle = -0.42 + rand01('band:angle') * 0.14;
      for (let layer = 0; layer < 2; layer += 1) {
        const rgb = palette[(layer + 1) % palette.length];
        const cx = w * (0.36 + layer * 0.18);
        const cy = h * (0.5 - layer * 0.08);
        const radius = Math.max(w, h) * (0.52 + layer * 0.1);
        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate(bandAngle + layer * 0.06);
        ctx.scale(1, 0.16 + layer * 0.04);
        const band = ctx.createRadialGradient(0, 0, 0, 0, 0, radius);
        band.addColorStop(0, `rgba(${rgb.join(',')},0.032)`);
        band.addColorStop(0.55, `rgba(${rgb.join(',')},0.012)`);
        band.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = band;
        ctx.fillRect(-radius, -radius, radius * 2, radius * 2);
        ctx.restore();
      }

      // ⑤ 尘埃暗隙：只留三道极淡的，给银河一点层次
      for (let index = 0; index < 3; index += 1) {
        const cx = w * (0.2 + rand01(`dust:x:${index}`) * 0.6);
        const cy = h * (0.25 + rand01(`dust:y:${index}`) * 0.5);
        const radius = Math.max(w, h) * (0.12 + rand01(`dust:r:${index}`) * 0.16);
        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate(bandAngle + (rand01(`dust:a:${index}`) - 0.5) * 0.6);
        ctx.scale(1, 0.3);
        const lane = ctx.createRadialGradient(0, 0, 0, 0, 0, radius);
        lane.addColorStop(0, `rgba(6,8,14,${0.08 + rand01(`dust:o:${index}`) * 0.08})`);
        lane.addColorStop(1, 'rgba(6,8,14,0)');
        ctx.fillStyle = lane;
        ctx.fillRect(-radius, -radius, radius * 2, radius * 2);
        ctx.restore();
      }

      // ⑥ 碎光：稀疏、极暗的星尘，衬托出纵深但不跟记忆星抢戏
      ctx.globalCompositeOperation = 'lighter';
      const dustCount = Math.min(1800, Math.round((w * h) / 2600));
      for (let index = 0; index < dustCount; index += 1) {
        const x = rand01(`ds:x:${index}`) * w;
        const y = rand01(`ds:y:${index}`) * h;
        const bright = rand01(`ds:b:${index}`) ** 3.2;
        const size = 0.6 + bright * 0.9;
        const warm = rand01(`ds:t:${index}`) > 0.72;
        const rgb = warm ? [255, 232, 198] : [196, 212, 245];
        ctx.fillStyle = `rgba(${rgb.join(',')},${(0.05 + bright * 0.32).toFixed(3)})`;
        ctx.fillRect(x, y, size, size);
      }
      ctx.globalCompositeOperation = 'source-over';
      return canvas;
    }

    /**
     * 星点绘制（v1 光效）。
     *
     * 三层结构，缺一层就显"贴纸感"：
     * ① **柔光层**：每颗星都有的彩色扩散，加性合成（`lighter`），近强远弱；
     * ② **实体层**：实心点（按深度分三档色调：远冷灰、中本色、近提白）；
     * ③ **焦点层**：选中金环 / 悬停细环 / 召回命中只有更亮的光晕。
     *
     * 另外可传 `bloomCtx`（1/4 分辨率的离屏上下文，已 setTransform(scale)）：
     * 柔光会顺带画一份进去，最后整张叠回主画布就是 bloom。
     * 主循环先画柔光再画实体，所以远处的光会被近处的星压住 —— 有前后关系。
     */
    function paintPoints(ctx, projected, options) {
      const focus = options?.focus ?? null;
      const onlyFocus = options?.onlyFocus === true;
      const hovered = options?.hovered ?? null;
      const selected = options?.selected ?? null;
      const time = options?.time ?? 0;
      const quality = options?.quality ?? 2;
      const presence = options?.presence ?? null;
      const glowFor = options?.glowFor ?? pointSprite;
      const dpr = options?.dpr ?? 1;
      const dotFor = options?.dotFor ?? dotSprite;
      const halo = options?.halo === true && quality >= 1;
      const bloomCtx = options?.bloomCtx ?? null;
      const breathMode = options?.breathMode ?? 'stars';
      const glowAtlas = options?.glowAtlas ?? null;

      // 先把每颗星的可见度/尺寸算一遍（两遍绘制共用，避免重复算）
      let count = 0;
      for (let index = 0; index < projected.length; index += 1) {
        const p = projected[index];
        const point = p.point;
        const vis = presence === null ? (p.ghost ? 0 : 1) : presence.get(point.id) ?? 1;
        p.vis = vis < 0.02 ? 0 : vis;
        if (p.vis === 0) continue;
        const isFocus = focus !== null && focus.has(point.id);
        const dim = onlyFocus && focus !== null && !isFocus;
        p.base = Math.max(1.1, point.radius * (isFocus ? 1.7 : 1) * p.f * 2.6) * (0.55 + 0.45 * p.vis);
        p.tone = toneOf(p.f);
        p.depthAlpha = (dim ? 0.12 : Math.min(1, 0.22 + p.f * 1.05)) * p.vis;
        p.hot = isFocus || point.id === hovered || point.id === selected;
        // 呼吸的原始振荡（−1…1）：两遍绘制共用，避免各算一次
        p.pulse = pulseFor(breathMode, time, point.phase ?? 0, p.hot);
        count += 1;
      }

      // ① 柔光层：加性合成，近处更亮更大；每颗星按自己的相位慢速呼吸
      if (halo) {
        ctx.globalCompositeOperation = 'lighter';
        if (bloomCtx !== null) bloomCtx.globalCompositeOperation = 'lighter';
        for (let index = 0; index < projected.length; index += 1) {
          const p = projected[index];
          if (p.vis === 0) continue;
          const sizeScale = p.tone === 2 ? 6.2 : p.tone === 1 ? 5.2 : 4.2;
          /**
           * 呼吸：命中/悬停/选中的星幅度大一点（50%），其余 34%。
           *
           * 关键参数是被"看不出来"教出来的：
           * ① 振幅必须够 —— 10% 的透明度起伏在暗背景上等于没有；
           * ② 光晕**尺寸**也要跟着胀缩（幅度取透明度的一半），
           *    动尺寸比动透明度在余光里明显得多 —— 这才是"呼吸"被看见的原因。
           *
           * 但整体亮度被用户吐槽过"有点过于亮"：所以这里把三档色调系数从
           * 0.5/0.7/0.95 压到 0.34/0.5/0.7 —— 呼吸照旧，底噪降下来。
           */
          const amp = breathAmplitude(breathMode, p.hot);
          const size = p.base * sizeScale * (1 + amp * 0.55 * p.pulse);
          const alpha = Math.min(1, p.depthAlpha * (p.tone === 0 ? 0.34 : p.tone === 2 ? 0.7 : 0.5) * (1 + amp * p.pulse));
          const tileRect = glowAtlas !== null ? glowAtlas.rects.get(`${p.point.rgb[0]},${p.point.rgb[1]},${p.point.rgb[2]}:${p.tone}`) : undefined;
          ctx.globalAlpha = alpha;
          if (tileRect !== undefined) {
            ctx.drawImage(glowAtlas.canvas, tileRect.x, tileRect.y, tileRect.size, tileRect.size, p.x - size / 2, p.y - size / 2, size, size);
            if (bloomCtx !== null) {
              const bloomSize = size * 1.4;
              bloomCtx.globalAlpha = Math.min(1, alpha * 0.85);
              bloomCtx.drawImage(glowAtlas.canvas, tileRect.x, tileRect.y, tileRect.size, tileRect.size, p.x - bloomSize / 2, p.y - bloomSize / 2, bloomSize, bloomSize);
            }
          } else {
            const sprite = softGlowSprite(p.point.rgb, p.tone);
            ctx.drawImage(sprite, p.x - size / 2, p.y - size / 2, size, size);
            if (bloomCtx !== null) {
              const bloomSize = size * 1.4;
              bloomCtx.globalAlpha = Math.min(1, alpha * 0.85);
              bloomCtx.drawImage(sprite, p.x - bloomSize / 2, p.y - bloomSize / 2, bloomSize, bloomSize);
            }
          }
        }
        ctx.globalCompositeOperation = 'source-over';
        if (bloomCtx !== null) bloomCtx.globalCompositeOperation = 'source-over';
      }

      // ② 实体层 + ③ 焦点层
      ctx.globalCompositeOperation = 'source-over';
      for (let index = 0; index < projected.length; index += 1) {
        const p = projected[index];
        if (p.vis === 0) continue;
        const point = p.point;
        const [r, g, b] = point.rgb;
        const isFocus = focus !== null && focus.has(point.id);
        const isHot = point.id === hovered || point.id === selected;
        // 直径按设备像素取整到离散档位：同一档位 1:1 贴图，采样恒定，不闪。
        // 档位带迟滞：深度缓慢变化时不要在两档之间反复横跳（那本身就是一种闪烁）。
        const diameter = Math.min(40, Math.max(2, Math.round(p.base * 2 * dpr)));
        const target = nearestSizeStep(diameter);
        const current = point.dotStep ?? target;
        const step = Math.abs(target - current) >= 2 || Math.abs(diameter - current) > 1.2 ? target : current;
        point.dotStep = step;
        const sprite = dotFor(point.rgb, step, p.tone);
        // 位置**不吸附**：尺寸恒定后，亚像素位置只是同一张图的平移，采样平滑；
        // 反过来吸附到整像素会让慢速转动变成「每两帧跳一格」，那才是顿感的来源。
        const leftDev = p.x * dpr - (step >> 1);
        const topDev = p.y * dpr - (step >> 1);
        /**
         * 三种高亮必须看得出来源，不能都画成"被点中的样子"：
         * - **选中**（我刚点的）：金色实心环 + 最强光晕，常亮不呼吸；
         * - **悬停**（鼠标在上面）：同色细环 + 轻呼吸；
         * - **本轮召回命中**（焦点）：只有柔和光晕，**不画环** ——
         *   以前它和选中用同一个呼吸环，库一多就有七八颗星同时在闪，看着像"没点就选中了"。
         */
        if (quality > 0 && (isFocus || isHot)) {
          const isSelected = point.id === selected;
          const isHovered = point.id === hovered;
          const glowSprite = glowFor(point.rgb, p.tone);
          const glowSize = p.base * 7 * (1 + 0.18 * p.pulse);
          ctx.globalAlpha = Math.min(1, p.depthAlpha * (isSelected ? 0.42 : isHovered ? 0.34 : 0.24) * (1 + 0.3 * p.pulse));
          ctx.drawImage(glowSprite, p.x - glowSize / 2, p.y - glowSize / 2, glowSize, glowSize);
          if (isSelected || isHovered) {
            ctx.globalAlpha = (isSelected ? 0.95 : 0.5 + 0.25 * Math.sin(time / 600)) * p.vis;
            ctx.strokeStyle = isSelected ? 'rgba(233,192,122,0.95)' : `rgba(${r},${g},${b},1)`;
            ctx.lineWidth = isSelected ? 1.6 : 1.1;
            ctx.beginPath();
            ctx.arc(p.x, p.y, p.base * 3.2, 0, Math.PI * 2);
            ctx.stroke();
          }
        }
        /**
         * 实心核也带一点呼吸：
         * - 光效开着时只有 16%（光晕已经把"呼吸"演得很明显，核再大就糊）；
         * - 光效关掉时没有光晕可动，**呼吸只能落在核上**，所以给到 30% ——
         *   这是"关掉光效后完全看不出呼吸"的修法（用户实测反馈）。
         */
        const coreAmp = halo ? 0.16 : 0.3;
        ctx.globalAlpha = Math.min(1, p.depthAlpha * (1 + coreAmp * p.pulse));
        ctx.drawImage(sprite, leftDev / dpr, topDev / dpr, step / dpr, step / dpr);
      }
      ctx.globalAlpha = 1;
      return count;
    }

    /** 簇名占用的格子：克制点级标签数量（簇名已有泡囊浮标），告别星海文字打架。 */
    function labelBudget(count) {
      return Math.max(3, Math.min(10, Math.round(count * 0.08)));
    }

    /** 标签候选：按权重定序取前 N 个（只算一次，转相机不改变这一批）。 */
    function pickLabelCandidates(points, limit = 64) {
      return [...points].sort((left, right) => right.weight - left.weight).slice(0, limit);
    }

    /** 标签避让用的屏幕格子（帧内复用，不每帧新建 Set） */
    const labelCells = new Set();

    /**
     * 点旁短标签：候选按权重预先排好，所以转动时**不会换批**（换批就是割裂感的来源）。
     * 每个标签有自己的淡入淡出（alpha 缓动）；带深色底衬，避免压在星点上读不清；
     * 宽度只量一次并缓存，按真实宽度占格子，不会互相压字。
     */
    function paintLabels(ctx, candidates, positions, width, height, options) {
      const alphaMap = options?.alphaMap ?? null;
      const focus = options?.focus ?? null;
      const onlyFocus = options?.onlyFocus === true;
      const hovered = options?.hovered ?? null;
      const selected = options?.selected ?? null;
      const dt = options?.dt ?? 16;
      const presence = options?.presence ?? null;
      const maxRight = Number.isFinite(options?.maxRight) ? options.maxRight : width - 6;
      labelCells.clear();
      let drawn = 0;
      ctx.font = '11px ui-sans-serif, system-ui, "Microsoft YaHei", sans-serif';
      ctx.textAlign = 'left';
      for (let index = 0; index < candidates.length; index += 1) {
        const point = candidates[index];
        const p = positions.get(point.id);
        let target = 0;
        let planX = 0;
        let planY = 0;
        let planW = 0;
        // 可见度必须跟着回放走：否则幽灵点淡没了，它的标签还挂在原地
        const pointVis = presence === null || presence === undefined ? (p?.ghost ? 0 : 1) : presence.get(point.id) ?? 1;
        if (p !== undefined && p.f >= 0.5 && pointVis >= 0.35 && p.x < maxRight) {
          if (point.labelWidth === undefined) point.labelWidth = Math.ceil(ctx.measureText(point.label).width);
          planW = point.labelWidth;
          const preferRight = p.x + 9;
          // 右边放不下就翻到星点左边：强行贴边会把标签挤离它的星，看起来像两张皮
          if (preferRight + planW <= maxRight) {
            planX = preferRight;
          } else {
            planX = p.x - 9 - planW;
          }
          planY = p.y + 4;
          if (planX > 4 && planX + planW <= maxRight && planY > 16 && planY < height - 12) {
            const cols = Math.max(1, Math.ceil((planW + 18) / 56));
            const startCol = (planX / 56) | 0;
            const row = (planY / 24) | 0;
            let free = true;
            for (let col = 0; col < cols; col += 1) {
              const cell = `${startCol + col}:${row}`;
              if (labelCells.has(cell)) {
                free = false;
                break;
              }
            }
            if (free) {
              for (let col = 0; col < cols; col += 1) labelCells.add(`${startCol + col}:${row}`);
              target = 1;
            }
          }
        }
        const current = alphaMap === null ? target : alphaMap.get(point.id) ?? 0;
        const next = alphaMap === null ? target : easePresence(current, target, dt);
        if (alphaMap !== null) alphaMap.set(point.id, next);
        if (next < 0.06 || target === 0) continue;
        if (p === undefined) continue;
        const hot = point.id === hovered || point.id === selected || (focus !== null && focus.has(point.id));
        const faded = onlyFocus && focus !== null && !focus.has(point.id) ? 0.12 : 1;
        // 极细引线指向对应星点
        ctx.globalAlpha = next * faded * (hot ? 0.56 : 0.22);
        ctx.fillStyle = hot ? 'rgba(223,186,122,0.88)' : 'rgba(160,174,198,0.48)';
        if (planX > p.x) ctx.fillRect(p.x + 3, planY - 3, Math.max(1, planX - 5 - (p.x + 3)), 1);
        else ctx.fillRect(planX + planW + 4, planY - 3, Math.max(1, p.x - 3 - (planX + planW + 4)), 1);
        // 文字用炭黑柔描边当底衬：清晰通透、不显方框工具感
        ctx.globalAlpha = next * faded * (hot ? 1 : 0.84);
        ctx.lineWidth = 3.0;
        ctx.strokeStyle = 'rgba(13,15,21,0.88)';
        ctx.strokeText(point.label, planX, planY);
        ctx.fillStyle = hot ? '#f5e4c3' : '#c6cfde';
        ctx.fillText(point.label, planX, planY);
        drawn += 1;
      }
      ctx.globalAlpha = 1;
      return drawn;
    }
    //#endregion

    /**
     * 呼吸模式 → 某颗星此刻的振荡值（−1…1）。
     *
     * 用户"说不出来"的时候，光靠调数值是猜。这几种模式覆盖的是**不同的审美假设**，
     * 一次点一个、当场对比，比继续盲调有效：
     * - `stars`：逐星不同相位（像一群星各自呼吸）—— 默认；
     * - `focus`：只有本轮命中/悬停/选中的星在呼吸（其余完全静止）；
     * - `sea`：**整片同步**一起缓慢起伏（像一次深呼吸），幅度更小；
     * - `off`：静态。
     *
     * @param {'stars'|'focus'|'sea'|'off'} mode
     * @param {number} time
     * @param {number} phase
     * @param {boolean} hot 是否命中/悬停/选中
     * @returns {number}
     */
    function pulseFor(mode, time, phase, hot) {
      if (mode === 'off') return 0;
      if (mode === 'sea') {
        // 整片一起：固定相位、5.4 秒一次从容深呼吸
        return Math.sin((time / 5400) * Math.PI * 2);
      }
      if (mode === 'focus') return hot ? breathAt(time, phase) : 0;
      return breathAt(time, phase);
    }

    /**
     * 呼吸幅度：普通星清晰可辨但不频闪，焦点星更饱满，整片模式柔和深呼吸。
     * @param {'stars'|'focus'|'sea'|'off'} mode
     * @param {boolean} hot
     * @returns {number}
     */
    function breathAmplitude(mode, hot) {
      if (mode === 'sea') return 0.18;
      if (mode === 'off') return 0;
      return hot ? 0.44 : 0.29;
    }

    /**
     * WebGL 星点的帧内呼吸尺度与透明度计算（纯函数，供渲染循环与离线单测同源调用）。
     *
     * 核心光学设计（把「星核稳度」与「光晕吐纳」解耦）：
     * - 星核（`starSize`）只做 `±3.5%` 微动，保证几百颗星心清透稳健、绝不乱跳晃眼；
     * - 独立光晕尺度（`haloScale`）随呼吸舒展收缩 `±20%`（极值比 `1.5x`），叠加 `~1.77x` 线性明暗起伏；
     * - 静态底亮落在 `0.22..0.58`（焦点 `<=0.70`），既有清亮星光神采，又在 `1.0` 天花板下留足吸气余量。
     */
    function seaStarFrame({
      f,
      vis = 1,
      dim = false,
      isFocus = false,
      isSelected = false,
      isHovered = false,
      glow = true,
      breathMode = 'stars',
      time = 0,
      phase = 0,
      baseRadius = 2.2,
      weight = 0.5,
    }) {
      const isHot = isFocus || isSelected || isHovered;
      // 刚点选的星保持金色实心环常亮锚定，不跟着闪；其余按模式呼吸
      const pulse = isSelected ? 0 : pulseFor(breathMode, time, phase, isHot);
      const amp = isSelected ? 0 : breathAmplitude(breathMode, isHot);
      const base = Math.max(1.2, baseRadius * (isFocus ? 1.55 : 1.0) * f * 2.55) * (0.55 + 0.45 * vis);
      const tone = toneOf(f);

      const sizeAmp = isHot ? (glow ? 0.16 : 0.12) : (glow ? 0.12 : 0.08);
      const sizeScale = isSelected || isHovered ? 6.2 : glow ? (tone === 2 ? 5.5 : tone === 1 ? 4.8 : 4.0) : 2.6;
      const starSize = Math.max(4.2, base * sizeScale * (1 + amp * sizeAmp * pulse));
      const haloScale = glow ? 1 + amp * 0.68 * pulse : 1 + amp * 0.25 * pulse;

      let restAlpha;
      if (dim) {
        restAlpha = 0.09;
      } else if (isSelected) {
        restAlpha = 0.88;
      } else {
        const depthCurve = Math.min(0.58, 0.22 + f * 0.42);
        restAlpha = isHot ? Math.min(0.70, depthCurve + 0.16) : depthCurve;
      }
      const alphaGain = isHot ? 0.80 : 0.96;
      const alpha = Math.min(1.0, Math.max(0.03, restAlpha * vis * (1 + amp * alphaGain * pulse)));
      const glintBase = isHot ? 0.88 : weight > 0.78 && tone >= 1 && !dim ? 0.30 : 0.0;
      const glint = glintBase > 0 ? Math.max(0, glintBase * (1 + amp * 0.35 * pulse)) : 0.0;

      return { pulse, amp, tone, base, restAlpha, starSize, haloScale, alpha, glint };
    }

    /**
     * WebGL 星云泡囊的帧内呼吸半径与透明度（保持通透层次，随簇内平均相位轻柔起伏）。
     */
    function seaOrbFrame({ radius = 140, depth = 900, focused = true, vis = 1, pulse = 0 }) {
      const depthFade = Math.max(0.38, Math.min(0.76, 1.08 - depth / 2600));
      const focusFade = focused ? 1.0 : 0.16;
      const orbR = Math.max(82, Math.min(275, radius * 0.96 * (1 + 0.04 * pulse)));
      const alpha = Math.min(1.0, Math.max(0, depthFade * focusFade * vis * (1 + 0.12 * pulse)));
      return { orbR, alpha };
    }

    //#region 原生零依赖 WebGL 星仪引擎
    /**
     * 原生 WebGL 暗夜星仪渲染器（零第三方依赖，兼容 WebGL1 / WebGL2；无 GPU 时返回 null 自动回落 Canvas 2D）。
     *
     * 四道极简着色器管线（整片星海每帧仅 ~4 次 DrawCall，主线程耗时 < 0.5ms）：
     * 1) `bgProg`  ：全屏哑光炭蓝黑曜石 + 左上暖金日光晕 + 视差远景星尘 + 防色带颗粒；
     * 2) `lineProg`：三维香槟金星仪轨道环 + 预细分弧形记忆丝带（按深度自然远虚近实）；
     * 3) `orbProg` ：每簇菲涅尔（Fresnel）磨砂玻璃星云泡囊 + 有机云雾 + 左上月牙高光；
     * 4) `starProg`：黑体白核光学星点 + 指数柔光晕 + 亮星极细十字星芒 + 焦点/选中光环。
     */
    function createSeaGL(canvas) {
      if (canvas === null || canvas === undefined || typeof canvas.getContext !== 'function') return null;
      const opts = { alpha: false, antialias: true, depth: false, stencil: false, powerPreference: 'high-performance', preserveDrawingBuffer: false };
      let gl = null;
      try {
        gl = canvas.getContext('webgl2', opts) || canvas.getContext('webgl', opts) || canvas.getContext('experimental-webgl', opts);
      } catch {
        return null;
      }
      // 过滤测试桩 Proxy：真实 WebGL 上下文的 VERTEX_SHADER 必为数字常量 35633
      if (gl === null || gl === undefined || typeof gl.VERTEX_SHADER !== 'number' || typeof gl.createShader !== 'function') {
        return null;
      }

      const compile = (type, src) => {
        const shader = gl.createShader(type);
        if (!shader) return null;
        gl.shaderSource(shader, src);
        gl.compileShader(shader);
        if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
          gl.deleteShader(shader);
          return null;
        }
        return shader;
      };
      const link = (vsSrc, fsSrc) => {
        const vs = compile(gl.VERTEX_SHADER, vsSrc);
        const fs = compile(gl.FRAGMENT_SHADER, fsSrc);
        if (!vs || !fs) return null;
        const prog = gl.createProgram();
        if (!prog) return null;
        gl.attachShader(prog, vs);
        gl.attachShader(prog, fs);
        gl.linkProgram(prog);
        gl.deleteShader(vs);
        gl.deleteShader(fs);
        if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
          gl.deleteProgram(prog);
          return null;
        }
        return prog;
      };

      // ── 1) 背景着色器：暖金日光晕 × 炭蓝黑曜石 × 微视差星尘 × 胶片防色带颗粒 ──
      const bgProg = link(
        `attribute vec2 aPos;
        varying vec2 vUv;
        void main() {
          vUv = vec2(aPos.x * 0.5 + 0.5, 0.5 - aPos.y * 0.5);
          gl_Position = vec4(aPos, 0.0, 1.0);
        }`,
        `precision highp float;
        varying vec2 vUv;
        uniform vec2 uSize;
        uniform vec2 uParallax;
        uniform float uTime;

        float hash21(vec2 p) {
          p = fract(p * vec2(123.34, 456.21));
          p += dot(p, p + 45.32);
          return fract(p.x * p.y);
        }

        void main() {
          vec2 uv = vUv;
          float aspect = uSize.x / max(1.0, uSize.y);
          vec2 p = vec2((uv.x - 0.5) * aspect, uv.y - 0.5);

          // 哑光炭蓝黑曜石基底（无死黑感）
          vec3 col = mix(vec3(0.125, 0.138, 0.178), vec3(0.055, 0.063, 0.092), clamp(uv.x * 0.55 + uv.y * 0.65, 0.0, 1.0));

          // 柔和收边暗角
          float vig = smoothstep(0.18, 0.98, length(p * vec2(0.88, 1.05)));
          col *= mix(1.0, 0.64, vig);

          // 极弱斜向深空星河微光（随视角带轻微视差）
          vec2 gp = p + uParallax * 0.025;
          float ca = cos(-0.42), sa = sin(-0.42);
          vec2 gr = vec2(gp.x * ca - gp.y * sa, gp.x * sa + gp.y * ca);
          float band = exp(-gr.y * gr.y * 28.0) * exp(-gr.x * gr.x * 1.4);
          col += vec3(0.045, 0.058, 0.098) * band * 0.65;

          // 左上角柔润暖金日光晕（暗夜星仪核心光氛）
          vec2 sunPos = vec2(-0.5 * aspect + 0.16 * aspect, -0.39) + uParallax * 0.018;
          float sunD = length((p - sunPos) * vec2(0.82, 1.02));
          vec3 warmA = vec3(0.87, 0.70, 0.48) * exp(-sunD * 2.7) * 0.34;
          vec3 warmB = vec3(0.68, 0.51, 0.34) * exp(-sunD * 1.35) * 0.16;
          col += warmA + warmB;

          // 远景微尘星点（程序化稀疏网格 + 轻微视差 + 柔和闪烁）
          vec2 starGrid = (uv * uSize * 0.045) + uParallax * 1.4;
          vec2 id = floor(starGrid);
          vec2 f = fract(starGrid) - 0.5;
          float h = hash21(id);
          if (h > 0.915) {
            vec2 jitter = vec2(hash21(id + 7.1) - 0.5, hash21(id + 13.7) - 0.5) * 0.65;
            float d = length(f - jitter);
            float tw = 0.65 + 0.35 * sin(uTime * (0.0007 + fract(h * 19.3) * 0.0012) + h * 62.8);
            float br = pow(max(0.0001, (h - 0.915) / 0.085), 2.2) * tw;
            float star = smoothstep(0.11, 0.0, d) * br;
            vec3 tint = fract(h * 73.1) > 0.65 ? vec3(1.0, 0.91, 0.78) : vec3(0.76, 0.84, 0.98);
            col += tint * star * 0.36;
          }

          // 极细 1/255 胶片抖动，彻底消除 8bit 渐变色带
          float grain = (hash21(gl_FragCoord.xy + fract(uTime * 0.00001)) - 0.5) * 0.011;
          col = max(vec3(0.0), col + grain);
          gl_FragColor = vec4(col, 1.0);
        }`,
      );

      // ── 2) 线着色器：3D 香槟金星仪轨道环 + 弧形记忆连线（深度远虚近实 + 历史时间轴裁剪） ──
      const lineProg = link(
        `attribute vec3 aPos;
        attribute vec4 aColor;
        attribute float aBornSec;
        uniform vec2 uSize;
        uniform vec4 uCam;    // yaw, pitch, dist, offsetX
        uniform vec2 uPan;    // panX, panY
        uniform float uFocal;
        uniform float uAlphaScale;
        uniform float uScrubSec;
        varying vec4 vColor;
        void main() {
          float cy = cos(uCam.x), sy = sin(uCam.x);
          float cp = cos(uCam.y), sp = sin(uCam.y);
          vec3 w = vec3(aPos.x + uPan.x, aPos.y + uPan.y, aPos.z);
          float x1 = w.x * cy - w.z * sy;
          float z1 = w.x * sy + w.z * cy;
          float y1 = w.y * cp - z1 * sp;
          float z2 = w.y * sp + z1 * cp;
          float depth = uCam.z + z2;
          float f = uFocal / max(140.0, depth);
          float sx = uSize.x * 0.5 + uCam.w + x1 * f;
          float sy2 = uSize.y * 0.5 + y1 * f;
          float ndcX = (sx / uSize.x) * 2.0 - 1.0;
          float ndcY = 1.0 - (sy2 / uSize.y) * 2.0;
          float depthFade = clamp(0.28 + f * 0.78, 0.16, 1.0);
          float timeVis = (uScrubSec >= 0.0 && aBornSec >= 0.0 && aBornSec > uScrubSec) ? 0.0 : 1.0;
          vColor = vec4(aColor.rgb, aColor.a * depthFade * uAlphaScale * timeVis);
          gl_Position = vec4(ndcX, ndcY, 0.0, 1.0);
        }`,
        `precision highp float;
        varying vec4 vColor;
        void main() {
          if (vColor.a <= 0.001) discard;
          gl_FragColor = vColor;
        }`,
      );

      // ── 3) 星云泡囊着色器：逐像素菲涅尔玻璃球 + 有机星云微雾 + 左上暖金月牙高光 ──
      const orbProg = link(
        `attribute vec2 aCorner;
        attribute vec2 aCenter;
        attribute float aRadius;
        attribute vec3 aColor;
        attribute vec3 aParams; // alpha, seed, cloudGain
        uniform vec2 uSize;
        varying vec2 vUv;
        varying vec3 vColor;
        varying vec3 vParams;
        void main() {
          vec2 pos = aCenter + aCorner * aRadius;
          float ndcX = (pos.x / uSize.x) * 2.0 - 1.0;
          float ndcY = 1.0 - (pos.y / uSize.y) * 2.0;
          vUv = aCorner;
          vColor = aColor;
          vParams = aParams;
          gl_Position = vec4(ndcX, ndcY, 0.0, 1.0);
        }`,
        `precision highp float;
        varying vec2 vUv;
        varying vec3 vColor;
        varying vec3 vParams;
        uniform float uTime;

        void main() {
          float r = length(vUv);
          if (r > 1.0) discard;
          float alpha = vParams.x;
          float seed = vParams.y;
          float cloudGain = vParams.z;

          // 有机星云柔雾（低频三角波叠加，完全无色带无像素感）
          float t = uTime * 0.00018;
          float n1 = sin(vUv.x * 3.1 + seed + t) * cos(vUv.y * 2.7 - seed * 0.7 - t * 0.8);
          float n2 = sin((vUv.x - vUv.y) * 4.8 + seed * 1.9 - t * 0.6) * 0.5;
          float mist = clamp(0.68 + 0.32 * (n1 * 0.65 + n2 * 0.35), 0.25, 1.0);
          float outerAura = exp(-r * r * 3.8) * smoothstep(1.0, 0.22, r) * mist * cloudGain;
          vec3 warmMix = mix(vColor, vec3(0.92, 0.78, 0.60), 0.22);

          // 菲涅尔磨砂玻璃泡囊本体（边界在 glassR = 0.56）
          float glassR = 0.56;
          float inside = smoothstep(glassR + 0.012, glassR - 0.012, r);
          vec2 dir = r > 0.0001 ? vUv / r : vec2(0.0);
          // 左上暖金光源方向（匹配左上日光晕）
          float sunAlign = max(0.0, dot(dir, normalize(vec2(-0.72, -0.69))));

          // 球体内部微烟熏磨砂感 + 左上柔和漫反射
          float sunSafe = max(0.0001, sunAlign);
          float rNorm = max(0.0001, clamp(r / glassR, 0.0, 1.0));
          float bodyFill = inside * (0.042 + 0.048 * pow(sunSafe, 1.6) + 0.055 * pow(rNorm, 3.2));
          vec3 bodyCol = mix(vColor * 0.72 + vec3(0.18), vec3(0.98, 0.93, 0.85), 0.32 + 0.38 * sunAlign);

          // 极细玻璃轮廓边缘 + 左上暖金月牙反光弧
          float rimDist = abs(r - glassR);
          float thinRim = exp(-rimDist * rimDist * 19500.0);
          float crescent = thinRim * pow(sunSafe, 2.2);
          float softRim = exp(-rimDist * rimDist * 1400.0) * inside * 0.14;

          vec3 col = warmMix * outerAura * 0.28 + bodyCol * bodyFill;
          col += vec3(0.84, 0.88, 0.96) * (thinRim * 0.26 + softRim);
          col += vec3(0.98, 0.86, 0.68) * crescent * 0.48;

          float outAlpha = clamp((outerAura * 0.26 + bodyFill + thinRim * 0.36 + crescent * 0.42 + softRim) * alpha, 0.0, 1.0);
          gl_FragColor = vec4(col * alpha, outAlpha);
        }`,
      );

      // ── 4) 星点着色器：黑体白核 + 指数光学辉光 + 亮星十字星芒 + 焦点/选中光环 ──
      const starProg = link(
        `attribute vec2 aCorner;
        attribute vec2 aCenter;
        attribute float aSize;
        attribute vec3 aColor;
        attribute vec4 aState; // alpha, glint, ringKind(0无 1悬停 2选中 3新星闪), glowOn
        uniform vec2 uSize;
        varying vec2 vUv;
        varying vec3 vColor;
        varying vec4 vState;
        void main() {
          vec2 pos = aCenter + aCorner * aSize;
          float ndcX = (pos.x / uSize.x) * 2.0 - 1.0;
          float ndcY = 1.0 - (pos.y / uSize.y) * 2.0;
          vUv = aCorner;
          vColor = aColor;
          vState = aState;
          gl_Position = vec4(ndcX, ndcY, 0.0, 1.0);
        }`,
        `precision highp float;
        uniform float uGlow;
        varying vec2 vUv;
        varying vec3 vColor;
        varying vec4 vState;
        void main() {
          float r = length(vUv);
          if (r > 1.0) discard;
          float alpha = vState.x;
          float glint = vState.y;
          float ringKind = vState.z;
          float haloScale = max(0.5, vState.w);

          float edgeFade = smoothstep(1.0, 0.66, r);
          // ① 独立呼吸柔光晕：光晕随 haloScale 舒展收缩（±20%），星核稳住不乱跳，密集处也不糊成白团
          float rHalo = r / haloScale;
          float halo = exp(-rHalo * 5.6) * (0.27 * uGlow + 0.04) * edgeFade;
          // ② 清透宝石星核 + 暖白中心（峰值约 0.94，有星光神采且不顶破过曝）
          float body = exp(-r * r * 68.0) * (0.52 + 0.20 * (1.0 - uGlow));
          float hotCore = exp(-r * r * 250.0) * 0.38;

          vec3 col = vColor * (halo + body) + mix(vColor, vec3(1.0, 0.98, 0.94), 0.76) * hotCore;

          // ③ 亮星 / 焦点星的极细天文十字星芒（衍射光芒）
          if (glint > 0.01) {
            float spikeH = exp(-abs(vUv.y) * 46.0) * exp(-abs(vUv.x) * 4.5);
            float spikeV = exp(-abs(vUv.x) * 46.0) * exp(-abs(vUv.y) * 4.5);
            float glintCross = (spikeH + spikeV) * glint * smoothstep(1.0, 0.1, r);
            col += mix(vColor, vec3(1.0, 0.94, 0.84), 0.62) * glintCross * 0.50;
          }

          // ④ 选中金环 / 悬停细环（片元解析抗锯齿，零锯齿）
          if (ringKind > 0.5) {
            float ringR = ringKind > 2.5 ? 0.82 : 0.44;
            float dRing = abs(r - ringR);
            float ring = exp(-dRing * dRing * 1600.0);
            vec3 ringCol = ringKind > 1.5 && ringKind < 2.5 ? vec3(0.95, 0.80, 0.52) : mix(vColor, vec3(1.0), 0.35);
            col += ringCol * ring * (ringKind > 1.5 && ringKind < 2.5 ? 0.95 : 0.72);
          }

          gl_FragColor = vec4(col * alpha, 1.0);
        }`,
      );

      if (!bgProg || !lineProg || !orbProg || !starProg) return null;

      // 静态全屏三角形缓冲
      const bgBuf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, bgBuf);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);

      // 轨道环 / 边静态缓冲 / 焦点边缓冲；泡囊 / 星点动态小缓冲
      const guideBuf = gl.createBuffer();
      const topicEdgeBuf = gl.createBuffer();
      const goldEdgeBuf = gl.createBuffer();
      const recallEdgeBuf = gl.createBuffer();
      const focusTopicBuf = gl.createBuffer();
      const focusGoldBuf = gl.createBuffer();
      const focusRecallBuf = gl.createBuffer();
      const orbBuf = gl.createBuffer();
      const starBuf = gl.createBuffer();

      const loc = {
        bg: {
          aPos: gl.getAttribLocation(bgProg, 'aPos'),
          uSize: gl.getUniformLocation(bgProg, 'uSize'),
          uParallax: gl.getUniformLocation(bgProg, 'uParallax'),
          uTime: gl.getUniformLocation(bgProg, 'uTime'),
        },
        line: {
          aPos: gl.getAttribLocation(lineProg, 'aPos'),
          aColor: gl.getAttribLocation(lineProg, 'aColor'),
          aBornSec: gl.getAttribLocation(lineProg, 'aBornSec'),
          uSize: gl.getUniformLocation(lineProg, 'uSize'),
          uCam: gl.getUniformLocation(lineProg, 'uCam'),
          uPan: gl.getUniformLocation(lineProg, 'uPan'),
          uFocal: gl.getUniformLocation(lineProg, 'uFocal'),
          uAlphaScale: gl.getUniformLocation(lineProg, 'uAlphaScale'),
          uScrubSec: gl.getUniformLocation(lineProg, 'uScrubSec'),
        },
        orb: {
          aCorner: gl.getAttribLocation(orbProg, 'aCorner'),
          aCenter: gl.getAttribLocation(orbProg, 'aCenter'),
          aRadius: gl.getAttribLocation(orbProg, 'aRadius'),
          aColor: gl.getAttribLocation(orbProg, 'aColor'),
          aParams: gl.getAttribLocation(orbProg, 'aParams'),
          uSize: gl.getUniformLocation(orbProg, 'uSize'),
          uTime: gl.getUniformLocation(orbProg, 'uTime'),
        },
        star: {
          aCorner: gl.getAttribLocation(starProg, 'aCorner'),
          aCenter: gl.getAttribLocation(starProg, 'aCenter'),
          aSize: gl.getAttribLocation(starProg, 'aSize'),
          aColor: gl.getAttribLocation(starProg, 'aColor'),
          aState: gl.getAttribLocation(starProg, 'aState'),
          uSize: gl.getUniformLocation(starProg, 'uSize'),
          uGlow: gl.getUniformLocation(starProg, 'uGlow'),
        },
      };

      const state = {
        guideVerts: 0,
        topicVerts: 0,
        goldVerts: 0,
        recallVerts: 0,
        focusTopicVerts: 0,
        focusGoldVerts: 0,
        focusRecallVerts: 0,
        focusSignature: '',
        timeBase: 0,
        byId: new Map(),
        edges: [],
        guideNodes: [],
        orbData: new Float32Array(0),
        starData: new Float32Array(0),
      };

      const CORNERS = [-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1];

      const pushEdgeList = (buf, list, byId, rgb, alphaBase, alphaGain, segs) => {
        const out = [];
        for (let i = 0; i < list.length; i += 1) {
          const edge = list[i];
          const a = byId.get(edge.a);
          const b = byId.get(edge.b);
          if (a === undefined || b === undefined) continue;
          const ctrl = edge.control;
          const alpha = Math.min(0.52, alphaBase + (edge.score ?? 0.3) * alphaGain);
          const bornMs = Math.max(a.createdAt ?? 0, b.createdAt ?? 0);
          const bornSec = Math.max(0, (bornMs - state.timeBase) / 1000);
          for (let s = 0; s < segs; s += 1) {
            const t0 = s / segs;
            const t1 = (s + 1) / segs;
            let x0, y0, z0, x1, y1, z1;
            if (ctrl !== undefined) {
              const u0 = 1 - t0;
              const u1 = 1 - t1;
              x0 = u0 * u0 * a.x + 2 * u0 * t0 * ctrl.x + t0 * t0 * b.x;
              y0 = u0 * u0 * a.y + 2 * u0 * t0 * ctrl.y + t0 * t0 * b.y;
              z0 = u0 * u0 * a.z + 2 * u0 * t0 * ctrl.z + t0 * t0 * b.z;
              x1 = u1 * u1 * a.x + 2 * u1 * t1 * ctrl.x + t1 * t1 * b.x;
              y1 = u1 * u1 * a.y + 2 * u1 * t1 * ctrl.y + t1 * t1 * b.y;
              z1 = u1 * u1 * a.z + 2 * u1 * t1 * ctrl.z + t1 * t1 * b.z;
            } else {
              x0 = a.x + (b.x - a.x) * t0;
              y0 = a.y + (b.y - a.y) * t0;
              z0 = a.z + (b.z - a.z) * t0;
              x1 = a.x + (b.x - a.x) * t1;
              y1 = a.y + (b.y - a.y) * t1;
              z1 = a.z + (b.z - a.z) * t1;
            }
            out.push(x0, y0, z0, rgb[0], rgb[1], rgb[2], alpha, bornSec, x1, y1, z1, rgb[0], rgb[1], rgb[2], alpha, bornSec);
          }
        }
        gl.bindBuffer(gl.ARRAY_BUFFER, buf);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(out), gl.STATIC_DRAW);
        return out.length / 8;
      };

      const uploadGuides = (guides) => {
        const out = [];
        const nodes = [];
        if (guides !== null && Array.isArray(guides.rings)) {
          const colors = [
            [0.91, 0.77, 0.54, 0.30],
            [0.80, 0.86, 0.96, 0.18],
            [0.88, 0.74, 0.52, 0.14],
          ];
          for (let rIdx = 0; rIdx < guides.rings.length; rIdx += 1) {
            const ring = guides.rings[rIdx];
            const c = colors[rIdx % colors.length];
            for (let i = 0; i < ring.length - 1; i += 1) {
              const a = ring[i];
              const b = ring[i + 1];
              out.push(a.x, a.y, a.z, c[0], c[1], c[2], c[3], -1, b.x, b.y, b.z, c[0], c[1], c[2], c[3], -1);
            }
            if (ring.length > 20) {
              for (const nIdx of [Math.floor(ring.length * 0.18), Math.floor(ring.length * 0.66)]) {
                nodes.push({ pt: ring[nIdx], rgb: rIdx === 0 ? [0.97, 0.86, 0.66] : [0.85, 0.90, 0.98], size: rIdx === 0 ? 7.5 : 5.5 });
              }
            }
          }
        }
        state.guideNodes = nodes;
        gl.bindBuffer(gl.ARRAY_BUFFER, guideBuf);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(out), gl.STATIC_DRAW);
        state.guideVerts = out.length / 8;
      };

      const uploadEdges = (points, edges) => {
        const byId = new Map();
        let minCreated = Infinity;
        for (let i = 0; i < points.length; i += 1) {
          const pt = points[i];
          byId.set(pt.id, pt);
          const created = pt.createdAt ?? 0;
          if (created < minCreated) minCreated = created;
        }
        state.timeBase = Number.isFinite(minCreated) ? minCreated : 0;
        state.byId = byId;
        state.edges = edges;
        state.focusSignature = '';
        const topic = [];
        const gold = [];
        const recall = [];
        for (let i = 0; i < edges.length; i += 1) {
          const edge = edges[i];
          if (edge.kind === 'supersede') gold.push(edge);
          else if (edge.kind === 'recall') recall.push(edge);
          else topic.push(edge);
        }
        state.topicVerts = pushEdgeList(topicEdgeBuf, topic, byId, [0.60, 0.74, 0.96], 0.045, 0.18, 5);
        state.goldVerts = pushEdgeList(goldEdgeBuf, gold, byId, [0.95, 0.78, 0.50], 0.32, 0.24, 6);
        state.recallVerts = pushEdgeList(recallEdgeBuf, recall, byId, [0.52, 0.91, 0.80], 0.14, 0.34, 6);
      };

      const syncFocusEdges = (focus) => {
        const sig = focus === null ? '' : [...focus].sort().join(',');
        if (sig === state.focusSignature) return;
        state.focusSignature = sig;
        if (focus === null || focus.size === 0) {
          state.focusTopicVerts = 0;
          state.focusGoldVerts = 0;
          state.focusRecallVerts = 0;
          return;
        }
        const topic = [];
        const gold = [];
        const recall = [];
        for (let i = 0; i < state.edges.length; i += 1) {
          const edge = state.edges[i];
          if (!(focus.has(edge.a) && focus.has(edge.b))) continue;
          if (edge.kind === 'supersede') gold.push(edge);
          else if (edge.kind === 'recall') recall.push(edge);
          else topic.push(edge);
        }
        state.focusTopicVerts = pushEdgeList(focusTopicBuf, topic, state.byId, [0.60, 0.74, 0.96], 0.08, 0.24, 5);
        state.focusGoldVerts = pushEdgeList(focusGoldBuf, gold, state.byId, [0.95, 0.78, 0.50], 0.38, 0.28, 6);
        state.focusRecallVerts = pushEdgeList(focusRecallBuf, recall, state.byId, [0.52, 0.91, 0.80], 0.18, 0.38, 6);
      };

      const drawLineBuf = (buf, vertCount, camera, width, height, alphaScale, scrubSec) => {
        if (vertCount === 0 || alphaScale <= 0.005) return;
        gl.bindBuffer(gl.ARRAY_BUFFER, buf);
        gl.enableVertexAttribArray(loc.line.aPos);
        gl.vertexAttribPointer(loc.line.aPos, 3, gl.FLOAT, false, 32, 0);
        gl.enableVertexAttribArray(loc.line.aColor);
        gl.vertexAttribPointer(loc.line.aColor, 4, gl.FLOAT, false, 32, 12);
        if (loc.line.aBornSec >= 0) {
          gl.enableVertexAttribArray(loc.line.aBornSec);
          gl.vertexAttribPointer(loc.line.aBornSec, 1, gl.FLOAT, false, 32, 28);
        }
        gl.uniform2f(loc.line.uSize, width, height);
        gl.uniform4f(loc.line.uCam, camera.yaw, camera.pitch, camera.dist, camera.offsetX ?? 0);
        gl.uniform2f(loc.line.uPan, camera.panX, camera.panY);
        gl.uniform1f(loc.line.uFocal, FOCAL);
        gl.uniform1f(loc.line.uAlphaScale, alphaScale);
        gl.uniform1f(loc.line.uScrubSec, scrubSec);
        gl.drawArrays(gl.LINES, 0, vertCount);
      };

      const render = (params) => {
        if (typeof gl.isContextLost === 'function' && gl.isContextLost()) return;
        const { width, height, dpr, now, quality = 2, scrubAt = null, camera, projected, clouds, presence, focus, onlyFocus, hovered, selected, glow, breathMode, showGold, recallMode, flash } = params;
        const effTime = quality > 0 ? now : 0;
        const effBreath = quality > 0 ? breathMode : 'off';
        const scrubSec = scrubAt == null ? -1 : Math.max(0, (scrubAt - state.timeBase) / 1000);
        const pw = Math.max(1, Math.round(width * dpr));
        const ph = Math.max(1, Math.round(height * dpr));
        if (canvas.width !== pw || canvas.height !== ph) {
          canvas.width = pw;
          canvas.height = ph;
        }
        gl.viewport(0, 0, pw, ph);

        // 1) 全屏哑光星仪背景（不透明写入，零 clear 开销）
        gl.disable(gl.BLEND);
        gl.useProgram(bgProg);
        gl.bindBuffer(gl.ARRAY_BUFFER, bgBuf);
        for (let a = 1; a < 6; a += 1) gl.disableVertexAttribArray(a);
        gl.enableVertexAttribArray(loc.bg.aPos);
        gl.vertexAttribPointer(loc.bg.aPos, 2, gl.FLOAT, false, 0, 0);
        gl.uniform2f(loc.bg.uSize, width, height);
        gl.uniform2f(loc.bg.uParallax, Math.sin(camera.yaw), camera.pitch);
        gl.uniform1f(loc.bg.uTime, effTime);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        gl.disableVertexAttribArray(loc.bg.aPos);

        // 2) 三维星仪轨道环 + 预细分弧形连线（加性微光；焦点模式下只连亮命中点对，历史回放按时间轴裁剪）
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
        gl.useProgram(lineProg);
        drawLineBuf(guideBuf, state.guideVerts, camera, width, height, 1.0, -1);
        if (onlyFocus && focus !== null) {
          syncFocusEdges(focus);
          if (recallMode !== 'only') drawLineBuf(focusTopicBuf, state.focusTopicVerts, camera, width, height, 1.0, scrubSec);
          if (showGold) drawLineBuf(focusGoldBuf, state.focusGoldVerts, camera, width, height, 1.0, scrubSec);
          if (recallMode !== 'off') drawLineBuf(focusRecallBuf, state.focusRecallVerts, camera, width, height, recallMode === 'only' ? 1.45 : 1.0, scrubSec);
        } else {
          if (recallMode !== 'only') drawLineBuf(topicEdgeBuf, state.topicVerts, camera, width, height, 1.0, scrubSec);
          if (showGold) drawLineBuf(goldEdgeBuf, state.goldVerts, camera, width, height, 1.0, scrubSec);
          if (recallMode !== 'off') drawLineBuf(recallEdgeBuf, state.recallVerts, camera, width, height, recallMode === 'only' ? 1.45 : 1.0, scrubSec);
        }
        gl.disableVertexAttribArray(loc.line.aPos);
        gl.disableVertexAttribArray(loc.line.aColor);
        if (loc.line.aBornSec >= 0) gl.disableVertexAttribArray(loc.line.aBornSec);

        // 3) 菲涅尔磨砂星云泡囊（每簇一个 GPU 四边形，深度由远到近）
        if (clouds.length > 0) {
          const orbCount = clouds.length;
          const need = orbCount * 6 * 11;
          if (state.orbData.length < need) state.orbData = new Float32Array(need);
          const buf = state.orbData;
          let off = 0;
          let drawnOrbs = 0;
          for (let i = 0; i < orbCount; i += 1) {
            const c = clouds[i];
            if ((c.count ?? 0) < 3) continue;
            const vis = c.vis ?? 1;
            if (vis < 0.04) continue;
            const { orbR, alpha } = seaOrbFrame({
              radius: c.radius,
              depth: c.depth,
              focused: c.focused,
              vis,
              pulse: c.pulse ?? 0,
            });
            const seed = (hash32(c.cluster) % 1000) * 0.01;
            const cloudGain = glow ? 1.0 : 0.35;
            const r = c.rgb[0] / 255;
            const g = c.rgb[1] / 255;
            const b = c.rgb[2] / 255;
            for (let k = 0; k < 6; k += 1) {
              buf[off++] = CORNERS[k * 2];
              buf[off++] = CORNERS[k * 2 + 1];
              buf[off++] = c.x;
              buf[off++] = c.y;
              buf[off++] = orbR;
              buf[off++] = r;
              buf[off++] = g;
              buf[off++] = b;
              buf[off++] = alpha;
              buf[off++] = seed;
              buf[off++] = cloudGain;
            }
            drawnOrbs += 1;
          }
          if (drawnOrbs > 0) {
            gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
            gl.useProgram(orbProg);
            gl.bindBuffer(gl.ARRAY_BUFFER, orbBuf);
            gl.bufferData(gl.ARRAY_BUFFER, buf.subarray(0, off), gl.DYNAMIC_DRAW);
            const stride = 44;
            gl.enableVertexAttribArray(loc.orb.aCorner);
            gl.vertexAttribPointer(loc.orb.aCorner, 2, gl.FLOAT, false, stride, 0);
            gl.enableVertexAttribArray(loc.orb.aCenter);
            gl.vertexAttribPointer(loc.orb.aCenter, 2, gl.FLOAT, false, stride, 8);
            gl.enableVertexAttribArray(loc.orb.aRadius);
            gl.vertexAttribPointer(loc.orb.aRadius, 1, gl.FLOAT, false, stride, 16);
            gl.enableVertexAttribArray(loc.orb.aColor);
            gl.vertexAttribPointer(loc.orb.aColor, 3, gl.FLOAT, false, stride, 20);
            gl.enableVertexAttribArray(loc.orb.aParams);
            gl.vertexAttribPointer(loc.orb.aParams, 3, gl.FLOAT, false, stride, 32);
            gl.uniform2f(loc.orb.uSize, width, height);
            gl.uniform1f(loc.orb.uTime, effTime);
            gl.drawArrays(gl.TRIANGLES, 0, drawnOrbs * 6);
            gl.disableVertexAttribArray(loc.orb.aCorner);
            gl.disableVertexAttribArray(loc.orb.aCenter);
            gl.disableVertexAttribArray(loc.orb.aRadius);
            gl.disableVertexAttribArray(loc.orb.aColor);
            gl.disableVertexAttribArray(loc.orb.aParams);
          }
        }

        // 4) 黑体光学星点 + 十字星芒 + 轨道星节（单次 GPU 批画，加性发光）
        const totalStars = projected.length + state.guideNodes.length;
        const needStars = totalStars * 6 * 12;
        if (state.starData.length < needStars) state.starData = new Float32Array(needStars);
        const sbuf = state.starData;
        let soff = 0;
        let drawnStars = 0;
        const glowFlag = glow ? 1.0 : 0.0;

        // 轨道节点宝石
        const cy = Math.cos(camera.yaw), sy = Math.sin(camera.yaw);
        const cp = Math.cos(camera.pitch), sp = Math.sin(camera.pitch);
        const centerX = width * 0.5 + (camera.offsetX ?? 0);
        const centerY = height * 0.5;
        for (let i = 0; i < state.guideNodes.length; i += 1) {
          const n = state.guideNodes[i];
          const wx = n.pt.x + camera.panX;
          const wy = n.pt.y + camera.panY;
          const wz = n.pt.z;
          const x1 = wx * cy - wz * sy;
          const z1 = wx * sy + wz * cy;
          const y1 = wy * cp - z1 * sp;
          const z2 = wy * sp + z1 * cp;
          const f = FOCAL / Math.max(140, camera.dist + z2);
          const sx = centerX + x1 * f;
          const sy2 = centerY + y1 * f;
          for (let k = 0; k < 6; k += 1) {
            sbuf[soff++] = CORNERS[k * 2];
            sbuf[soff++] = CORNERS[k * 2 + 1];
            sbuf[soff++] = sx;
            sbuf[soff++] = sy2;
            sbuf[soff++] = n.size * (0.7 + 0.4 * f);
            sbuf[soff++] = n.rgb[0];
            sbuf[soff++] = n.rgb[1];
            sbuf[soff++] = n.rgb[2];
            sbuf[soff++] = 0.46 * Math.min(1, 0.36 + f * 0.65);
            sbuf[soff++] = 0.55;
            sbuf[soff++] = 0;
            sbuf[soff++] = 1.0;
          }
          drawnStars += 1;
        }

        // 记忆星点
        for (let i = 0; i < projected.length; i += 1) {
          const p = projected[i];
          const pt = p.point;
          const vis = presence === null ? (p.ghost ? 0 : 1) : presence.get(pt.id) ?? 1;
          if (vis < 0.02) continue;
          const isFocus = focus !== null && focus.has(pt.id);
          const isSelected = pt.id === selected;
          const isHovered = pt.id === hovered;
          const dim = onlyFocus && focus !== null && !isFocus;
          const { tone, starSize, haloScale, alpha, glint } = seaStarFrame({
            f: p.f,
            vis,
            dim,
            isFocus,
            isSelected,
            isHovered,
            glow,
            breathMode: effBreath,
            time: effTime,
            phase: pt.phase ?? 0,
            baseRadius: pt.radius,
            weight: pt.weight,
          });
          // 远处的星轻微偏冷灰蓝，近处的星更温润清透
          const rr = pt.rgb[0] / 255;
          const gg = pt.rgb[1] / 255;
          const bb = pt.rgb[2] / 255;
          const cr = tone === 0 ? rr * 0.65 + 0.14 : tone === 2 ? Math.min(1, rr * 0.88 + 0.12) : rr;
          const cg = tone === 0 ? gg * 0.65 + 0.17 : tone === 2 ? Math.min(1, gg * 0.88 + 0.12) : gg;
          const cb = tone === 0 ? bb * 0.68 + 0.22 : tone === 2 ? Math.min(1, bb * 0.88 + 0.12) : bb;
          let ringKind = isSelected ? 2 : isHovered ? 1 : 0;
          if (ringKind === 0 && flash !== null && flash.has(pt.id)) {
            const prog = (now - flash.get(pt.id)) / 900;
            if (prog >= 1) flash.delete(pt.id);
            else ringKind = 3;
          }
          for (let k = 0; k < 6; k += 1) {
            sbuf[soff++] = CORNERS[k * 2];
            sbuf[soff++] = CORNERS[k * 2 + 1];
            sbuf[soff++] = p.x;
            sbuf[soff++] = p.y;
            sbuf[soff++] = starSize;
            sbuf[soff++] = cr;
            sbuf[soff++] = cg;
            sbuf[soff++] = cb;
            sbuf[soff++] = alpha;
            sbuf[soff++] = glint;
            sbuf[soff++] = ringKind;
            sbuf[soff++] = haloScale;
          }
          drawnStars += 1;
        }

        if (drawnStars > 0) {
          gl.blendFunc(gl.ONE, gl.ONE);
          gl.useProgram(starProg);
          gl.bindBuffer(gl.ARRAY_BUFFER, starBuf);
          gl.bufferData(gl.ARRAY_BUFFER, sbuf.subarray(0, soff), gl.DYNAMIC_DRAW);
          const stride = 48;
          gl.enableVertexAttribArray(loc.star.aCorner);
          gl.vertexAttribPointer(loc.star.aCorner, 2, gl.FLOAT, false, stride, 0);
          gl.enableVertexAttribArray(loc.star.aCenter);
          gl.vertexAttribPointer(loc.star.aCenter, 2, gl.FLOAT, false, stride, 8);
          gl.enableVertexAttribArray(loc.star.aSize);
          gl.vertexAttribPointer(loc.star.aSize, 1, gl.FLOAT, false, stride, 16);
          gl.enableVertexAttribArray(loc.star.aColor);
          gl.vertexAttribPointer(loc.star.aColor, 3, gl.FLOAT, false, stride, 20);
          gl.enableVertexAttribArray(loc.star.aState);
          gl.vertexAttribPointer(loc.star.aState, 4, gl.FLOAT, false, stride, 32);
          gl.uniform2f(loc.star.uSize, width, height);
          gl.uniform1f(loc.star.uGlow, glowFlag);
          gl.drawArrays(gl.TRIANGLES, 0, drawnStars * 6);
          gl.disableVertexAttribArray(loc.star.aCorner);
          gl.disableVertexAttribArray(loc.star.aCenter);
          gl.disableVertexAttribArray(loc.star.aSize);
          gl.disableVertexAttribArray(loc.star.aColor);
          gl.disableVertexAttribArray(loc.star.aState);
        }
      };

      const dispose = () => {
        for (const buf of [bgBuf, guideBuf, topicEdgeBuf, goldEdgeBuf, recallEdgeBuf, focusTopicBuf, focusGoldBuf, focusRecallBuf, orbBuf, starBuf]) gl.deleteBuffer(buf);
        for (const prog of [bgProg, lineProg, orbProg, starProg]) gl.deleteProgram(prog);
      };

      return { uploadGuides, uploadEdges, render, dispose };
    }

    /**
     * 轻量文字叠加层（WebGL 模式专用）：零 CJK `strokeText`，用极薄圆角黑曜石胶囊 + `fillText` 绘制，
     * 并对簇名胶囊做屏幕空间防重叠避让（避免「约束」与「她的经历」相撞）。
     */
    /**
     * 离线胶囊文字精灵缓存：把簇名与星点短标签按原生 DPR 一次性烘焙成小画布，
     * 帧内用 `drawImage` 亚像素平移 —— 彻底消除 Windows 字体网格跳格颤动，同时把叠层耗时压到 ~0ms。
     */
    const labelPillCache = new Map();
    const clusterSmoothPos = new Map();
    const pointLabelSide = new Map();
    function labelPillSprite(kind, text, dpr) {
      // 2.5× 以上超采样烘焙 + 稍实字重（500）：笔画宽度跨过奈奎斯特临界，
      // 亚像素平移时在 .0 和 .5 像素相位下对比度几乎一致 —— 既零跳格抖动，也不忽清忽糊。
      const baseDpr = Math.max(1, Math.min(2, dpr || 1));
      const bakeScale = Math.max(2.5, baseDpr * 2);
      const key = `${kind}:${bakeScale.toFixed(2)}:${text}`;
      const cached = labelPillCache.get(key);
      if (cached !== undefined) return cached;
      if (labelPillCache.size > 96) labelPillCache.clear();
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d');
      const isCluster = kind === 'cluster';
      const isHot = kind === 'point-hot';
      const font = isCluster
        ? '500 12px "PingFang SC","Microsoft YaHei UI",system-ui,sans-serif'
        : '500 11.5px "PingFang SC","Microsoft YaHei UI",system-ui,sans-serif';
      let tw = text.length * 12;
      if (ctx !== null) {
        ctx.font = font;
        tw = Math.ceil(ctx.measureText(text).width);
      }
      const padX = isCluster ? 10 : 7;
      const w = tw + padX * 2 + 2;
      const h = isCluster ? 23 : 21;
      canvas.width = Math.max(1, Math.ceil(w * bakeScale));
      canvas.height = Math.max(1, Math.ceil(h * bakeScale));
      if (ctx !== null) {
        ctx.setTransform(bakeScale, 0, 0, bakeScale, 0, 0);
        ctx.font = font;
        ctx.textBaseline = 'middle';
        ctx.textAlign = 'center';
        ctx.fillStyle = isCluster ? 'rgba(18,21,29,0.74)' : 'rgba(15,18,26,0.64)';
        ctx.beginPath();
        if (typeof ctx.roundRect === 'function') ctx.roundRect(1, 1, w - 2, h - 2, isCluster ? 999 : 5);
        else ctx.rect(1, 1, w - 2, h - 2);
        ctx.fill();
        if (isCluster) {
          ctx.strokeStyle = 'rgba(232,216,188,0.20)';
          ctx.lineWidth = 1.15;
          ctx.stroke();
        }
        ctx.fillStyle = isCluster ? '#f2ece2' : isHot ? '#f7e7c8' : '#d5dce8';
        ctx.fillText(text, w * 0.5, h * 0.5 + 0.4);
      }
      const entry = { canvas, w, h };
      labelPillCache.set(key, entry);
      return entry;
    }

    function paintOverlayLabels(ctx, params) {
      const { width, height, dpr, showLabels, clouds, candidates, positions, focus, onlyFocus, hovered, selected, presence, alphaMap, dt, maxRight } = params;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);
      ctx.imageSmoothingEnabled = true;
      if ('imageSmoothingQuality' in ctx) ctx.imageSmoothingQuality = 'high';
      const placedBoxes = [];
      const overlaps = (x, y, w, h, padX = 6, padY = 4) => {
        for (let i = 0; i < placedBoxes.length; i += 1) {
          const b = placedBoxes[i];
          if (x < b.x + b.w + padX && x + w + padX > b.x && y < b.y + b.h + padY && y + h + padY > b.y) return true;
        }
        return false;
      };

      // ① 簇名轻胶囊：2.5× 超采样精灵 + 亚像素丝滑平移 + 连续阻尼避让
      if (showLabels && clouds.length > 0) {
        const sorted = clouds.filter((c) => (c.count ?? 0) >= 3 && (c.vis ?? 1) >= 0.1 && c.cluster).sort((a, b) => (b.count ?? 0) - (a.count ?? 0));
        const offK = 1 - Math.exp(-Math.max(1, dt) / 110);
        const rK = 1 - Math.exp(-Math.max(1, dt) / 160);
        for (let i = 0; i < sorted.length; i += 1) {
          const c = sorted[i];
          const sprite = labelPillSprite('cluster', c.cluster, dpr);
          const pw = sprite.w;
          const ph = sprite.h;
          const rawOrbR = Math.max(46, Math.min(155, c.radius * 0.54));
          let mem = clusterSmoothPos.get(c.cluster);
          if (mem === undefined) {
            mem = { offY: 0, r: rawOrbR };
            clusterSmoothPos.set(c.cluster, mem);
          } else {
            mem.r += (rawOrbR - mem.r) * rK;
          }
          const baseX = Math.max(pw * 0.5 + 10, Math.min(maxRight - pw * 0.5 - 6, c.x));
          const baseY = Math.max(26, Math.min(height - 76, c.y - mem.r + 12));
          // 计算柔和纵向避让偏移（优先往上轻推，不来回跳变）
          let targetOffY = 0;
          for (let pass = 0; pass < 3; pass += 1) {
            let pushed = false;
            const testX = baseX - pw * 0.5;
            const testY = baseY + targetOffY - ph * 0.5;
            for (let j = 0; j < placedBoxes.length; j += 1) {
              const b = placedBoxes[j];
              if (testX < b.x + b.w + 8 && testX + pw + 8 > b.x && testY < b.y + b.h + 4 && testY + ph + 4 > b.y) {
                const upTarget = b.y - ph * 0.5 - 5 - baseY;
                const downTarget = b.y + b.h + ph * 0.5 + 5 - baseY;
                targetOffY = baseY + upTarget > 24 ? upTarget : downTarget;
                pushed = true;
                break;
              }
            }
            if (!pushed) break;
          }
          mem.offY += (targetOffY - mem.offY) * offK;
          const drawX = baseX - pw * 0.5;
          const drawY = Math.max(20, Math.min(height - 74 - ph, baseY + mem.offY - ph * 0.5));
          placedBoxes.push({ x: drawX, y: drawY, w: pw, h: ph });
          const focusFade = c.focused ? 1 : 0.18;
          ctx.globalAlpha = 0.92 * (c.vis ?? 1) * focusFade;
          ctx.drawImage(sprite.canvas, drawX, drawY, pw, ph);
        }
      }

      // ② 高权重星点短标签：2.5× 超采样精灵 + 亚像素平移 + 左右翻转迟滞
      if (showLabels && candidates.length > 0) {
        for (let i = 0; i < candidates.length; i += 1) {
          const point = candidates[i];
          const p = positions.get(point.id);
          const hot = point.id === hovered || point.id === selected || (focus !== null && focus.has(point.id));
          const sprite = labelPillSprite(hot ? 'point-hot' : 'point', point.label, dpr);
          const bw = sprite.w;
          const bh = sprite.h;
          let target = 0;
          let bx = 0;
          let by = 0;
          const pointVis = presence === null ? (p?.ghost ? 0 : 1) : presence.get(point.id) ?? 1;
          if (p !== undefined && p.f >= 0.55 && pointVis >= 0.35 && p.x < maxRight - 10) {
            const preferRight = p.x + 12;
            let side = pointLabelSide.get(point.id) ?? 1;
            // 18px 迟滞带宽，防止星点贴近右侧抽屉时标签左右狂闪
            if (side === 1 && preferRight + bw > maxRight + 10) side = -1;
            else if (side === -1 && preferRight + bw < maxRight - 18) side = 1;
            pointLabelSide.set(point.id, side);
            bx = side === 1 ? preferRight : p.x - 12 - bw;
            by = p.y - bh * 0.5;
            if (bx > 8 && bx + bw <= maxRight && by > 22 && by + bh < height - 68 && !overlaps(bx, by, bw, bh, 8, 5)) {
              placedBoxes.push({ x: bx, y: by, w: bw, h: bh });
              target = 1;
            }
          }
          const current = alphaMap.get(point.id) ?? 0;
          const next = easePresence(current, target, dt);
          alphaMap.set(point.id, next);
          if (next < 0.06 || target === 0 || p === undefined) continue;
          const faded = onlyFocus && focus !== null && !focus.has(point.id) ? 0.14 : 1;
          ctx.globalAlpha = next * faded * (hot ? 0.62 : 0.26);
          ctx.fillStyle = hot ? 'rgba(226,192,134,0.9)' : 'rgba(170,184,208,0.55)';
          if (bx > p.x) ctx.fillRect(p.x + 4, p.y, Math.max(1, bx - p.x - 4), 1);
          else ctx.fillRect(bx + bw, p.y, Math.max(1, p.x - 4 - (bx + bw)), 1);
          ctx.globalAlpha = next * faded * (hot ? 0.98 : 0.86);
          ctx.drawImage(sprite.canvas, bx, by, bw, bh);
        }
      }

      // ③ 悬停跟手黑曜石微胶囊
      if (hovered !== null) {
        const p = positions.get(hovered);
        if (p !== undefined) {
          const text = p.point.short;
          ctx.globalAlpha = 1;
          ctx.font = '12px "PingFang SC","Microsoft YaHei UI",system-ui,sans-serif';
          const tw = Math.ceil(ctx.measureText(text).width);
          const boxX = Math.max(12, Math.min(p.x + 14, maxRight - tw - 16));
          const boxY = Math.max(28, p.y - 22);
          ctx.fillStyle = 'rgba(18,21,29,0.92)';
          ctx.strokeStyle = 'rgba(226,192,134,0.42)';
          ctx.lineWidth = 1;
          ctx.beginPath();
          if (typeof ctx.roundRect === 'function') ctx.roundRect(boxX - 8, boxY - 14, tw + 16, 22, 6);
          else ctx.rect(boxX - 8, boxY - 14, tw + 16, 22);
          ctx.fill();
          ctx.stroke();
          ctx.fillStyle = '#f5f7fb';
          ctx.fillText(text, boxX, boxY);
        }
      }
      ctx.globalAlpha = 1;
    }
    //#endregion

    //#region 记忆海画布
    function MemorySea({ memories, recallEdges, dataKey, selectedId, onSelect, stressToken, onStressReport, animate, scrubAt, onScrub, focusIds, railOpen = true, draggingRef = null }) {
      const wrapRef = React.useRef(null);
      const stageRef = React.useRef(null);
      const canvasRef = React.useRef(null);
      const overlayRef = React.useRef(null);
      const glRef = React.useRef(null);
      const badgeRef = React.useRef(null);
      const nebulaRef = React.useRef(null);
      const grainRef = React.useRef(null);
      const modelRef = React.useRef({
        points: [],
        edges: [],
        /**
         * 共激活边（使用痕迹）：和 `edges`（关键词相似）分开存。
         * 两类关系的更新节奏完全不同 —— 相似度只在数据变化时重算，
         * 共激活边每轮召回都在动，混在一个数组里就得为了几条边重排整片海。
         */
        recallEdges: [],
        /** 绘制用的总表（edges + recallEdges），两个来源任一变化时重建一次，帧内不再拼数组 */
        allEdges: [],
        positions: new Map(),
        projected: [],
        camera: { ...CAM_DEFAULT },
        quality: 2,
        hovered: null,
        selected: null,
        flash: new Map(),
        stress: null,
        dragging: null,
        dragMoved: false,
        /** 本次手势的按下位置与时刻（点击判定用，每次按下覆盖） */
        down: null,
        velocity: null,
        lastMoveAt: 0,
        autoOrbit: true,
        showLabels: true,
        onlyFocus: false,
        /** 光效：加性柔光 + bloom。可以关掉退回"朴素"渲染（设置记忆在 localStorage） */
        glow: (() => {
          try {
            return window.localStorage.getItem('memory-loom:glow') !== '0';
          } catch {
            return true;
          }
        })(),
        /** 呼吸模式：stars / focus / sea / off（记忆在 localStorage） */
        breathMode: (() => {
          try {
            const saved = window.localStorage.getItem('memory-loom:breath');
            return saved === 'focus' || saved === 'sea' || saved === 'off' ? saved : 'stars';
          } catch {
            return 'stars';
          }
        })(),
        /** 是否画金线（取代关系）：库里只有一两条时会显得突兀，给个开关 */
        showGold: (() => {
          try {
            return window.localStorage.getItem('memory-loom:gold') !== '0';
          } catch {
            return true;
          }
        })(),
        /**
         * 共激活线的显示方式：off / on / only。
         *
         * 为什么不是开关：这一层的边天生稀薄（真实库跑了 6 轮才有 6 条），
         * 开和关在画面上几乎看不出差别 —— 用户点了按钮会以为没生效。
         * `only` 把相似度线整片藏起来只留青线，那一眼就能看出"关系到底长出来没有"。
         */
        recallMode: (() => {
          try {
            const saved = window.localStorage.getItem('memory-loom:recall');
            if (saved === '0' || saved === 'off') return 'off';
            if (saved === 'only') return 'only';
            return 'on';
          } catch {
            return 'on';
          }
        })(),
        /** bloom 用的 1/4 分辨率离屏画布（懒建） */
        bloom: null,
        presence: new Map(),
        labelCandidates: [],
        labelAlpha: new Map(),
        guides: null,
        dust: null,
        nebula: null,
        lastNow: 0,
        size: { width: 0, height: 0, dpr: 1 },
        canvasRect: null,
        railOpen: railOpen !== false,
        offsetX: railOpen !== false ? -164 : 0,
        dragTarget: null,
        bloomBlend: 1,
        cloudBlend: 1,
        hoverClient: { x: 0, y: 0, dirty: false },
        lastCursor: 'grab',
        glDirtyGuides: true,
        glDirtyEdges: true,
        glStressActive: false,
        overlayHadContent: false,
      });
      const scrubRef = React.useRef(null);
      const focusRef = React.useRef(null);

      React.useEffect(() => {
        modelRef.current.railOpen = railOpen !== false;
        const model = modelRef.current;
        const viewport = model.size;
        if (viewport.width > 0 && model.points.length > 0) {
          const visibleW = model.railOpen && viewport.width > 860 ? Math.max(300, viewport.width - 336) : viewport.width;
          model.camera.dist = fitDistance(model.points, visibleW, viewport.height, 0.86);
        }
      }, [railOpen]);

      React.useEffect(() => {
        modelRef.current.animate = animate !== false;
      }, [animate]);
      React.useEffect(() => {
        scrubRef.current = asScrubTime(scrubAt);
      }, [scrubAt]);
      React.useEffect(() => {
        focusRef.current = focusIds instanceof Set && focusIds.size > 0 ? focusIds : null;
      }, [focusIds]);
      React.useEffect(() => {
        modelRef.current.selected = selectedId;
      }, [selectedId]);

      /** 数据变化：重排三维坐标、重算连线（这是唯一的重活，不在帧里）。 */
      const memoriesRef = React.useRef(memories);
      memoriesRef.current = memories;
      /** 关系表也要用 ref 拿最新的：dataKey effect 只在布局变化时跑，不能依赖它的闭包 */
      const recallEdgesRef = React.useRef(recallEdges);
      recallEdgesRef.current = recallEdges;

      /**
       * 重建共激活边，并刷新绘制用的总表。
       *
       * 单独抽出来是因为它有两个触发源：**位置**变了（点换了）和**关系**变了（又一起被
       * 想起来过）。两者都只该动线、不该重排位置 —— 每轮召回都重排一次，画面会一直抖。
       */
      const syncRecallEdges = React.useCallback((model) => {
        model.recallEdges = buildRecallEdges(model.points, recallEdgesRef.current);
        model.allEdges = model.recallEdges.length === 0 ? model.edges : model.edges.concat(model.recallEdges);
        model.glDirtyEdges = true;
      }, []);

      React.useEffect(() => {
        const model = modelRef.current;
        const { points } = layoutSea(memoriesRef.current);
        model.points = points;
        model.edges = addCohesion(buildEdges(points, { maxNeighbors: 3, maxEdges: 450, minScore: 0.16 }), points, { maxNeighbors: 3 });
        syncRecallEdges(model);
        const ids = new Set(points.map((point) => point.id));
        // 新点闪一下（首轮不闪）；新点的可见度从 0 开始，靠缓动淡入
        if (model.seenPoints === undefined) model.seenPoints = new Set();
        const firstLoad = model.seenPoints.size === 0;
        for (const point of points) {
          const isNew = !model.seenPoints.has(point.id);
          if (isNew && !firstLoad) {
            model.flash.set(point.id, performance.now());
            model.presence.set(point.id, 0);
          } else if (!model.presence.has(point.id)) {
            model.presence.set(point.id, 1);
          }
          model.seenPoints.add(point.id);
        }
        for (const id of [...model.seenPoints]) if (!ids.has(id)) model.seenPoints.delete(id);
        for (const id of [...model.presence.keys()]) if (!ids.has(id)) model.presence.delete(id);
        // 标签候选：按权重定序，只做一次；转相机不改变这一批，所以不会闪进闪出
        model.labelCandidates = pickLabelCandidates(points, labelBudget(points.length));
        model.labelAlpha = new Map();
        model.guides = buildGuides(points);
        model.glDirtyGuides = true;
        model.glDirtyEdges = true;
        // 自动取景：按左侧可见视口重算相机距离，避开右侧悬浮抽屉
        const viewport = model.size;
        if (viewport.width > 0 && points.length > 0) {
          const visibleW = model.railOpen && viewport.width > 860 ? Math.max(300, viewport.width - 336) : viewport.width;
          model.camera.dist = fitDistance(points, visibleW, viewport.height, 0.86);
        }
      }, [dataKey]);

      /**
       * 关系变化只重连、不重排。
       *
       * 签名只取「条数 + 最强值」：强度每次共现都会微涨，逐条比对没有意义；
       * 条数变了或出现了更强的关系，就说明这一轮确实长出了新东西。
       */
      const recallKey = React.useMemo(() => {
        const list = Array.isArray(recallEdges) ? recallEdges : [];
        let peak = 0;
        for (const row of list) peak = Math.max(peak, Number(row?.strength) ?? 0);
        return `${list.length}:${peak.toFixed(3)}`;
      }, [recallEdges]);
      React.useEffect(() => {
        syncRecallEdges(modelRef.current);
      }, [recallKey, dataKey, syncRecallEdges]);

      // 尺寸与 DPR
      React.useEffect(() => {
        const wrap = wrapRef.current;
        if (wrap === null) return undefined;
        const apply = () => {
          const rect = wrap.getBoundingClientRect();
          modelRef.current.canvasRect = rect;
          const usingGL = glRef.current !== null;
          // WebGL 模式走 GPU 硬件加速，可开满原生高分屏 DPR（最高 2×）；Canvas 2D 兜底模式收敛到 1.25
          const dpr = Math.min(usingGL ? 2 : 1.25, window.devicePixelRatio || 1);
          const size = modelRef.current.size;
          // 阈值放宽到 2px：滚动条出现/消失会让宽度抖 1px，反复重设 canvas 尺寸就是灾难级的卡顿
          if (Math.abs(rect.width - size.width) < 2 && Math.abs(rect.height - size.height) < 2 && dpr === size.dpr) return;
          modelRef.current.size = { width: rect.width, height: rect.height, dpr };
          const canvas = canvasRef.current;
          if (canvas !== null) {
            canvas.width = Math.max(1, Math.round(rect.width * dpr));
            canvas.height = Math.max(1, Math.round(rect.height * dpr));
          }
          const overlay = overlayRef.current;
          if (overlay !== null) {
            overlay.width = Math.max(1, Math.round(rect.width * dpr));
            overlay.height = Math.max(1, Math.round(rect.height * dpr));
          }
          // 星尘位置在 resize 时算一次，帧内只改透明度（2D 兜底用）
          modelRef.current.dust = Array.from({ length: 60 }, (_, index) => ({
            x: ((hash32(`bg${index}`) % 10000) / 10000) * rect.width,
            y: ((hash32(`bgy${index}`) % 10000) / 10000) * rect.height,
            phase: index,
          }));
          // 深空底只在 2D 兜底模式下烘焙 PNG；WebGL 模式直接由全屏着色器渲染，零合成开销
          if (!usingGL) {
            const nebula = modelRef.current.nebula ?? document.createElement('canvas');
            modelRef.current.nebula = nebula;
            const nebulaWidth = Math.max(64, Math.round(rect.width));
            const nebulaHeight = Math.max(64, Math.round(rect.height));
            if (modelRef.current.nebulaTimer !== undefined) clearTimeout(modelRef.current.nebulaTimer);
            modelRef.current.nebulaTimer = setTimeout(() => {
              if (glRef.current !== null) return;
              try {
                paintDeepSpace(nebula, nebulaWidth, nebulaHeight, dpr, Object.values(KIND_COLOR));
                if (nebulaRef.current !== null) nebulaRef.current.style.backgroundImage = `url(${nebula.toDataURL('image/png')})`;
              } catch {
                /* 导出失败就不显示深空底，不影响主画布 */
              }
            }, 120);
          }
          // 尺寸变化后重新取景（点云没变、视口变了）
          const model = modelRef.current;
          if (model.points.length > 0) {
            const visibleW = model.railOpen && rect.width > 860 ? Math.max(300, rect.width - 336) : rect.width;
            model.camera.dist = fitDistance(model.points, visibleW, rect.height, 0.86);
          }
        };
        apply();
        const observer = new ResizeObserver(apply);
        observer.observe(wrap);
        return () => observer.disconnect();
      }, []);

      // 颗粒贴图只生成一次（128×128 噪点），之后交给 CSS 平铺；失败就当没有这层
      React.useEffect(() => {
        const node = grainRef.current;
        if (node === null) return;
        try {
          const url = grainDataUrl();
          if (url !== '') node.style.backgroundImage = `url(${url})`;
        } catch {
          /* 生成失败不影响主画布 */
        }
      }, []);

      // 压力自检：临时塞 320 颗合成星
      React.useEffect(() => {
        if (!stressToken) return undefined;
        const synthetic = Array.from({ length: 320 }, (_, index) => ({
          id: `stress-${index}`,
          kind: KINDS[index % KINDS.length],
          kindLabel: KIND_LABEL[KINDS[index % KINDS.length]],
          text: '压力自检合成星',
          scene: index % 3 === 0 ? '自检簇' : undefined,
          createdAt: Date.now() - index * 1000,
          hits: index % 7,
          significance: (index % 5) + 1,
          status: 'active',
          supersedes: [],
        }));
        const { points } = layoutSea(synthetic);
        modelRef.current.stress = {
          points,
          edges: addCohesion(buildEdges(points, { maxNeighbors: 4, maxEdges: 1200, minScore: 0.15 }), points, { maxNeighbors: 4 }),
          until: performance.now() + 3000,
        };
      }, [stressToken]);

      // 预热全套星点 / 柔光 / 泡囊精灵（覆盖远中近三档 tone 与全部常用尺寸档位），分批在空闲期完成：
      // 避免拖拽旋转时现场 createElement('canvas') 上传新 GPU 纹理导致 30-50ms 单帧尖峰。
      React.useEffect(() => {
        const colors = Object.values(KIND_COLOR);
        const steps = [2, 3, 4, 5, 6, 7, 8, 9, 10, 12, 14, 16];
        let index = 0;
        let timer = 0;
        const nextBatch = () => {
          // WebGL 模式全由着色器解析绘制，不需要预热 2D 精灵画布
          if (glRef.current !== null) return;
          if (index >= colors.length) {
            getGlowAtlas(colors);
            return;
          }
          const color = colors[index];
          index += 1;
          orbSprite(color);
          haloSprite(color);
          for (let tone = 0; tone <= 2; tone += 1) {
            softGlowSprite(color, tone);
            pointSprite(color, tone);
            for (let s = 0; s < steps.length; s += 1) dotSprite(color, steps[s], tone);
          }
          timer = setTimeout(nextBatch, 40);
        };
        timer = setTimeout(nextBatch, 60);
        return () => clearTimeout(timer);
      }, []);

      React.useEffect(() => {
        const canvas = canvasRef.current;
        if (canvas === null) return undefined;
        // 优先启用原生零依赖 WebGL 星仪引擎；无 GPU 或测试桩环境自动无缝回退到 Canvas 2D
        let glEngine = createSeaGL(canvas);
        glRef.current = glEngine;
        const ctx = glEngine === null ? canvas.getContext('2d') : null;
        if (glEngine === null && ctx === null) return undefined;
        const overlay = overlayRef.current;
        const overlayCtx = glEngine !== null && overlay !== null && typeof overlay.getContext === 'function' ? overlay.getContext('2d') : null;
        if (glEngine !== null) {
          // WebGL 启动后把主画布 DPR 提升至原生高分屏（最高 2×）
          const rect = wrapRef.current?.getBoundingClientRect?.();
          if (rect && rect.width > 0 && rect.height > 0) {
            const hiDpr = Math.min(2, window.devicePixelRatio || 1);
            modelRef.current.size = { width: rect.width, height: rect.height, dpr: hiDpr };
            canvas.width = Math.max(1, Math.round(rect.width * hiDpr));
            canvas.height = Math.max(1, Math.round(rect.height * hiDpr));
            if (overlay !== null) {
              overlay.width = canvas.width;
              overlay.height = canvas.height;
            }
          }
          modelRef.current.glDirtyGuides = true;
          modelRef.current.glDirtyEdges = true;
        }
        // GPU 休眠唤醒丢上下文后自动重建着色器与缓冲，避免恢复后永久黑屏
        const onContextLost = (event) => {
          event?.preventDefault?.();
          glEngine = null;
          glRef.current = null;
        };
        const onContextRestored = () => {
          const restored = createSeaGL(canvas);
          if (restored !== null) {
            glEngine = restored;
            glRef.current = restored;
            modelRef.current.glDirtyGuides = true;
            modelRef.current.glDirtyEdges = true;
          }
        };
        if (typeof canvas.addEventListener === 'function') {
          canvas.addEventListener('webglcontextlost', onContextLost);
          canvas.addEventListener('webglcontextrestored', onContextRestored);
        }

        let raf = 0;
        let last = performance.now();
        let fps = 60;
        let windowStart = last;
        let windowMaxDelta = 0;
        let windowMaxDrawMs = 0;
        let windowWorstDetail = '';
        let low = 0;
        let high = 0;
        let paused = false;
        const glowAtlas = glEngine === null ? getGlowAtlas(Object.values(KIND_COLOR)) : null;

        const draw = (now) => {
          const t0 = performance.now();
          const model = modelRef.current;
          const { width, height, dpr } = model.size;
          if (width <= 0 || height <= 0) return;

          const quality = REDUCED_MOTION || model.animate === false ? 0 : model.quality;
          const at = scrubRef.current;
          const focus = focusRef.current;
          const dt = Math.min(34, Math.max(0, now - (model.lastNow === 0 ? now - 16 : model.lastNow)));
          model.lastNow = now;

          // 数据：正常 / 自检
          let points = model.points;
          let edges = model.allEdges;
          let stressNow = false;
          // 自检用的是合成星，没有共激活关系 —— 换回纯边表，否则会拿合成 id 去查真实位置
          if (model.stress !== null && now < model.stress.until) {
            points = model.stress.points;
            edges = model.stress.edges;
            stressNow = true;
          } else if (model.stress !== null) {
            const reported = { fps: Math.round(fps), count: model.stress.points.length, quality: model.quality };
            model.stress = null;
            if (typeof onStressReport === 'function') onStressReport(reported);
          }

          // 相机：拖拽时按 VSync 帧周期平滑逼近目标角，消除鼠标高回报率与 60Hz 刷新拍频错位导致的肉眼撕裂感
          if (model.dragging !== null && model.dragTarget !== null) {
            const dragK = 1 - Math.exp(-Math.max(1, dt) / 16);
            model.camera.yaw += (model.dragTarget.yaw - model.camera.yaw) * dragK;
            model.camera.pitch += (model.dragTarget.pitch - model.camera.pitch) * dragK;
            model.camera.panX += (model.dragTarget.panX - model.camera.panX) * dragK;
            model.camera.panY += (model.dragTarget.panY - model.camera.panY) * dragK;
          } else if (model.dragging === null) {
            const velocity = model.velocity;
            if (velocity !== null) {
              const decay = Math.exp(-dt / 220);
              model.camera.yaw += velocity.yaw * dt;
              model.camera.pitch = Math.max(-CAM_LIMITS.maxPitch, Math.min(CAM_LIMITS.maxPitch, model.camera.pitch + velocity.pitch * dt));
              velocity.yaw *= decay;
              velocity.pitch *= decay;
              if (Math.abs(velocity.yaw) + Math.abs(velocity.pitch) < 0.0002) model.velocity = null;
            } else if (model.autoOrbit && !REDUCED_MOTION) {
              // 自转与画质档位无关：档位只影响特效，不该让海停下来
              model.camera.yaw += 0.00006 * dt;
            }
          }
          // 右侧抽屉展开时，星海投影中心平滑向左偏移至左侧可见视口正中；收起抽屉时平滑居中
          const targetOffsetX = model.railOpen && width > 860 ? -164 : 0;
          const easeK = 1 - Math.exp(-Math.max(0, dt) / 140);
          model.offsetX = Math.abs(targetOffsetX - model.offsetX) < 0.5 ? targetOffsetX : model.offsetX + (targetOffsetX - model.offsetX) * easeK;
          const camera = model.cameraScratch ?? (model.cameraScratch = { yaw: 0, pitch: 0, dist: CAM_DEFAULT.dist, panX: 0, panY: 0, offsetX: 0 });
          camera.yaw = model.camera.yaw;
          camera.pitch = Math.max(-CAM_LIMITS.maxPitch, Math.min(CAM_LIMITS.maxPitch, model.camera.pitch));
          camera.dist = Math.min(CAM_LIMITS.maxDist, Math.max(CAM_LIMITS.minDist, model.camera.dist));
          camera.panX = model.camera.panX;
          camera.panY = model.camera.panY;
          camera.offsetX = model.offsetX;
          const maxRight = model.railOpen && width > 860 ? Math.max(240, width - 344) : width - 12;

          // 可见度缓动：时间轴拖动时星星是淡出/淡入，不是硬切
          const presence = model.presence;
          for (let index = 0; index < points.length; index += 1) {
            const point = points[index];
            const target = at === null || (point.createdAt ?? 0) <= at ? 1 : 0;
            const current = presence.has(point.id) ? presence.get(point.id) : target;
            const next = easePresence(current, target, dt);
            if (next !== current) presence.set(point.id, next);
          }

          // 投影 + 深度排序（WebGL 与 2D 共用，保证点选命中与文字叠层亚像素对齐）
          const projected = projectAll(points, camera, width, height, now, quality > 0, at);
          model.projected = projected;
          const positions = model.positions;
          positions.clear();
          for (let index = 0; index < projected.length; index += 1) {
            const p = projected[index];
            positions.set(p.point.id, p);
          }

          // 悬停命中节流到每帧最多一次（不放在高频 pointermove 里触发布局回流）
          if (model.dragging === null && model.hoverClient.dirty) {
            model.hoverClient.dirty = false;
            const rect = model.canvasRect ?? canvas.getBoundingClientRect();
            const mx = model.hoverClient.x - rect.left;
            const my = model.hoverClient.y - rect.top;
            let best = null;
            let bestDist = 16;
            for (let index = 0; index < projected.length; index += 1) {
              const p = projected[index];
              if (p.ghost) continue;
              const dist = Math.hypot(p.x - mx, p.y - my);
              if (dist < bestDist) {
                bestDist = dist;
                best = p.point;
              }
            }
            model.hovered = best === null ? null : best.id;
            const nextCursor = best === null ? 'grab' : 'pointer';
            if (model.lastCursor !== nextCursor && wrapRef.current !== null) {
              model.lastCursor = nextCursor;
              wrapRef.current.style.cursor = nextCursor;
            }
          }

          const isHotId = (id) => (focus !== null && focus.has(id)) || id === model.hovered || id === model.selected;
          const pulseOf = (id) => {
            const item = positions.get(id);
            if (item === undefined) return 0;
            return pulseFor(quality > 0 ? model.breathMode : 'off', now, item.point.phase ?? 0, isHotId(id));
          };

          // ── 分支 A：原生零依赖 WebGL 星仪渲染路径（< 1ms CPU，原生高分屏丝滑满帧） ──
          if (glEngine !== null) {
            if (stressNow !== model.glStressActive) {
              model.glStressActive = stressNow;
              model.glDirtyEdges = true;
            }
            if (model.glDirtyGuides) {
              glEngine.uploadGuides(model.guides);
              model.glDirtyGuides = false;
            }
            if (model.glDirtyEdges) {
              glEngine.uploadEdges(points, edges);
              model.glDirtyEdges = false;
            }
            const tGl0 = performance.now();
            const clouds = clusterCloudPlan(projected, width, height, { quality, focus, onlyFocus: model.onlyFocus, pulseOf });
            if (clouds.length > 0) {
              const visMap = new Map();
              for (let i = 0; i < projected.length; i += 1) {
                const p = projected[i];
                const k = String(p.point.cluster ?? '其它');
                let acc = visMap.get(k);
                if (acc === undefined) {
                  acc = { sum: 0, count: 0 };
                  visMap.set(k, acc);
                }
                acc.sum += presence.get(p.point.id) ?? 1;
                acc.count += 1;
              }
              for (let i = 0; i < clouds.length; i += 1) {
                const acc = visMap.get(clouds[i].cluster);
                clouds[i].vis = acc === undefined || acc.count === 0 ? 1 : acc.sum / acc.count;
              }
            }
            glEngine.render({
              width,
              height,
              dpr,
              now,
              quality,
              scrubAt: at,
              camera,
              projected,
              clouds,
              presence,
              focus,
              onlyFocus: model.onlyFocus,
              hovered: model.hovered,
              selected: model.selected,
              glow: model.glow,
              breathMode: model.breathMode,
              showGold: model.showGold,
              recallMode: model.recallMode,
              flash: model.flash,
            });
            const tText0 = performance.now();
            if (overlayCtx !== null && overlay !== null) {
              const needOverlay = model.showLabels || model.hovered !== null;
              if (needOverlay) {
                const ow = Math.max(1, Math.round(width * dpr));
                const oh = Math.max(1, Math.round(height * dpr));
                if (overlay.width !== ow || overlay.height !== oh) {
                  overlay.width = ow;
                  overlay.height = oh;
                }
                paintOverlayLabels(overlayCtx, {
                  width,
                  height,
                  dpr,
                  showLabels: model.showLabels,
                  clouds,
                  candidates: model.labelCandidates,
                  positions,
                  focus,
                  onlyFocus: model.onlyFocus,
                  hovered: model.hovered,
                  selected: model.selected,
                  presence,
                  alphaMap: model.labelAlpha,
                  dt,
                  maxRight,
                });
                model.overlayHadContent = true;
              } else if (model.overlayHadContent) {
                overlayCtx.setTransform(1, 0, 0, 1, 0, 0);
                overlayCtx.clearRect(0, 0, overlay.width, overlay.height);
                model.overlayHadContent = false;
              }
            }
            const tEnd = performance.now();
            const drawMs = tEnd - t0;
            if (drawMs > windowMaxDrawMs) {
              windowMaxDrawMs = drawMs;
              windowWorstDetail = `GL${Math.round(tText0 - tGl0)} 字${Math.round(tEnd - tText0)}`;
            }
            return;
          }

          // ── 分支 B：Canvas 2D 自动兜底渲染路径（无 WebGL 环境与测试桩专用） ──
          if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
            canvas.width = Math.round(width * dpr);
            canvas.height = Math.round(height * dpr);
          }
          ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
          ctx.clearRect(0, 0, width, height);

          // 背景星尘：位置预计算，帧内只改 globalAlpha（不拼 rgba 字符串）
          ctx.fillStyle = '#96b4ff';
          const dustGain = (quality + 1) / 3;
          const dust = model.dust;
          if (dust !== null) {
            for (let index = 0; index < dust.length; index += 1) {
              const dot = dust[index];
              ctx.globalAlpha = (0.04 + (Math.sin(now / 2600 + dot.phase) + 1) * 0.05) * dustGain;
              ctx.fillRect(dot.x, dot.y, 1, 1);
            }
          }
          ctx.globalAlpha = 1;

          // 空间导引 → 云层（或朴素光斑）→ 连线 → 点 → 标签（由后往前压）
          paintGuides(ctx, model.guides, camera, width, height);
          const dragging = model.dragging !== null;
          const cloudTarget = dragging ? 0 : 1;
          const cloudK = 1 - Math.exp(-Math.max(1, dt) / 140);
          model.cloudBlend = Math.abs(cloudTarget - model.cloudBlend) < 0.01 ? cloudTarget : model.cloudBlend + (cloudTarget - model.cloudBlend) * cloudK;
          const tCloud0 = performance.now();
          if (model.glow) paintClusterClouds(ctx, projected, width, height, { quality, presence, focus, onlyFocus: model.onlyFocus, pulseOf, showClusterLabels: model.showLabels, cloudAlphaScale: model.cloudBlend });
          else paintClusterHalos(ctx, projected, width, height, quality, { focus, onlyFocus: model.onlyFocus, pulseOf });
          const tEdge0 = performance.now();

          // 线：分桶批量描边；拖拽期间改走直线批画（Skia 路径光栅化提速 5–10 倍），松手恢复弧线
          const cosYawE = Math.cos(camera.yaw);
          const sinYawE = Math.sin(camera.yaw);
          const cosPitchE = Math.cos(camera.pitch);
          const sinPitchE = Math.sin(camera.pitch);
          const centerXE = width / 2 + camera.offsetX;
          const centerYE = height / 2;
          const projectWorldInto = (world, out) => {
            const wx = world.x + camera.panX;
            const wy = world.y + camera.panY;
            const wz = world.z;
            const x1 = wx * cosYawE - wz * sinYawE;
            const z1 = wx * sinYawE + wz * cosYawE;
            const y1 = wy * cosPitchE - z1 * sinPitchE;
            const z2 = wy * sinPitchE + z1 * cosPitchE;
            const depth = camera.dist + z2;
            const f = FOCAL / (depth > 140 ? depth : 140);
            out.x = centerXE + x1 * f;
            out.y = centerYE + y1 * f;
          };
          paintEdges(ctx, edges, positions, { focus, onlyFocus: model.onlyFocus, presence, projectWorldInto, showGold: model.showGold, showRecall: model.recallMode !== 'off', onlyRecall: model.recallMode === 'only', straight: dragging });
          const tPoint0 = performance.now();

          // 后期计划：只有「光效开 + 最高画质档」才跑 bloom；主动拖拽时暂停额外全屏 bloom 叠层，松手后平滑淡回
          const post = planBloom({ quality, glow: model.glow });
          const bloomTarget = post.bloom && model.dragging === null ? 1 : 0;
          const bloomK = 1 - Math.exp(-Math.max(1, dt) / 140);
          model.bloomBlend = Math.abs(bloomTarget - model.bloomBlend) < 0.01 ? bloomTarget : model.bloomBlend + (bloomTarget - model.bloomBlend) * bloomK;
          let bloomCtx = null;
          if (post.bloom && model.bloomBlend > 0.02) {
            if (model.bloom === null) {
              model.bloom = { canvas: document.createElement('canvas'), ctx: null, width: 0, height: 0 };
            }
            const bloom = model.bloom;
            if (bloom.ctx === null) bloom.ctx = bloom.canvas.getContext('2d');
            const bw = Math.max(1, Math.round(width * post.scale));
            const bh = Math.max(1, Math.round(height * post.scale));
            if (bloom.width !== bw || bloom.height !== bh) {
              bloom.canvas.width = bw;
              bloom.canvas.height = bh;
              bloom.width = bw;
              bloom.height = bh;
            }
            bloomCtx = bloom.ctx;
            if (bloomCtx !== null) {
              bloomCtx.setTransform(1, 0, 0, 1, 0, 0);
              bloomCtx.clearRect(0, 0, bw, bh);
              // 用缩放变换，绘制时继续用 CSS 像素坐标，省得每处都乘以 scale
              bloomCtx.setTransform(post.scale, 0, 0, post.scale, 0, 0);
              bloomCtx.globalAlpha = 1;
            }
          }

          // 点（三层：柔光 → 实体 → 焦点；柔光同时写进 bloom 层）
          paintPoints(ctx, projected, {
            focus,
            onlyFocus: model.onlyFocus,
            hovered: model.hovered,
            selected: model.selected,
            time: now,
            quality,
            presence,
            dpr,
            halo: model.glow,
            breathMode: model.breathMode,
            bloomCtx,
            glowAtlas,
          });

          // bloom：1/4 分辨率柔光整张叠回主画布（加性），松手后按 bloomBlend 平滑淡入
          if (bloomCtx !== null && model.bloom !== null) {
            ctx.globalCompositeOperation = 'lighter';
            ctx.globalAlpha = post.alpha * model.bloomBlend;
            ctx.drawImage(model.bloom.canvas, 0, 0, width, height);
            ctx.globalCompositeOperation = 'source-over';
            ctx.globalAlpha = 1;
          }

          // 悬停命中节流到每帧最多一次（不放在高频 pointermove 里触发布局回流）
          if (model.dragging === null && model.hoverClient.dirty) {
            model.hoverClient.dirty = false;
            const rect = model.canvasRect ?? canvas.getBoundingClientRect();
            const mx = model.hoverClient.x - rect.left;
            const my = model.hoverClient.y - rect.top;
            let best = null;
            let bestDist = 16;
            for (let index = 0; index < projected.length; index += 1) {
              const p = projected[index];
              if (p.ghost) continue;
              const dist = Math.hypot(p.x - mx, p.y - my);
              if (dist < bestDist) {
                bestDist = dist;
                best = p.point;
              }
            }
            model.hovered = best === null ? null : best.id;
            const nextCursor = best === null ? 'grab' : 'pointer';
            if (model.lastCursor !== nextCursor && wrapRef.current !== null) {
              model.lastCursor = nextCursor;
              wrapRef.current.style.cursor = nextCursor;
            }
          }

          // 标签：候选在数据变化时就排好（按权重），所以转动时不会换批
          if (model.showLabels) {
            paintLabels(ctx, model.labelCandidates, positions, width, height, {
              alphaMap: model.labelAlpha,
              focus,
              onlyFocus: model.onlyFocus,
              hovered: model.hovered,
              selected: model.selected,
              dt,
              presence,
              maxRight,
            });
          }

          // 新点闪光
          if (model.flash.size > 0 && quality > 0) {
            for (const [id, started] of model.flash) {
              const progress = (now - started) / 900;
              if (progress >= 1) {
                model.flash.delete(id);
                continue;
              }
              const p = positions.get(id);
              if (p === undefined) continue;
              const [r, g, b] = p.point.rgb;
              const ease = 1 - progress;
              ctx.globalAlpha = ease * 0.8;
              ctx.strokeStyle = `rgba(${r},${g},${b},1)`;
              ctx.lineWidth = 1.2;
              ctx.beginPath();
              ctx.arc(p.x, p.y, 4 + progress * 26, 0, Math.PI * 2);
              ctx.stroke();
              ctx.globalAlpha = 1;
            }
          }

          // 悬停：跟手的黑曜石微胶囊
          if (model.hovered !== null) {
            const p = positions.get(model.hovered);
            if (p !== undefined) {
              const text = p.point.short;
              ctx.font = '12px "PingFang SC","Microsoft YaHei UI",system-ui,sans-serif';
              const metrics = ctx.measureText(text);
              const boxX = Math.max(12, Math.min(p.x + 12, maxRight - metrics.width - 14));
              const boxY = Math.max(26, p.y - 22);
              ctx.fillStyle = 'rgba(18,21,28,0.92)';
              ctx.strokeStyle = 'rgba(223,186,122,0.34)';
              ctx.lineWidth = 1;
              ctx.beginPath();
              if (typeof ctx.roundRect === 'function') ctx.roundRect(boxX - 8, boxY - 14, metrics.width + 16, 22, 6);
              else ctx.rect(boxX - 8, boxY - 14, metrics.width + 16, 22);
              ctx.fill();
              ctx.stroke();
              ctx.fillStyle = '#f2f5fa';
              ctx.fillText(text, boxX, boxY);
            }
          }
          const tEnd = performance.now();
          const drawMs = tEnd - t0;
          if (drawMs > windowMaxDrawMs) {
            windowMaxDrawMs = drawMs;
            windowWorstDetail = `云${Math.round(tEdge0 - tCloud0)} 线${Math.round(tPoint0 - tEdge0)} 点${Math.round(tEnd - tPoint0)}`;
          }
        };

        const tick = (now) => {
          const delta = now - last;
          last = now;
          if (delta > 0 && delta < 500) fps = fps * 0.9 + (1000 / delta) * 0.1;
          if (delta < 500 && delta > windowMaxDelta) windowMaxDelta = delta;
          if (now - windowStart >= 500) {
            const measured = fps;
            if (!REDUCED_MOTION) {
              if (measured < 45) {
                low += 1;
                high = 0;
                if (low >= 2 && modelRef.current.quality > 0) modelRef.current.quality -= 1;
              } else if (measured > 57) {
                high += 1;
                low = 0;
                if (high >= 6 && modelRef.current.quality < 2) modelRef.current.quality += 1;
              } else {
                low = 0;
                high = 0;
              }
            }
            if (badgeRef.current !== null) {
              const tier = REDUCED_MOTION ? '静态' : ['省电', '标准', '细腻'][modelRef.current.quality];
              const backend = glEngine !== null ? 'WebGL' : '2D';
              // 平均帧率看不出「偶尔漏一帧」，同时报出渲染底座与纯绘制耗时
              const jitter = Math.round(windowMaxDelta);
              const drawPeak = Math.round(windowMaxDrawMs);
              const nextText = `${Math.round(measured)} fps · ${backend} · ${tier}${jitter > 28 && !REDUCED_MOTION ? ` · 抖 ${jitter}ms (绘${drawPeak}ms ${windowWorstDetail})` : ''}`;
              if (badgeRef.current.textContent !== nextText) badgeRef.current.textContent = nextText;
            }
            windowStart = now;
            windowMaxDelta = 0;
            windowMaxDrawMs = 0;
            windowWorstDetail = '';
          }
          draw(now);
          raf = requestAnimationFrame(tick);
        };

        const start = () => {
          if (paused) return;
          last = performance.now();
          windowStart = last;
          raf = requestAnimationFrame(tick);
        };
        const stop = () => {
          cancelAnimationFrame(raf);
          raf = 0;
        };
        const onVisibility = () => {
          paused = document.hidden;
          if (paused) stop();
          else start();
        };
        start();
        document.addEventListener('visibilitychange', onVisibility);
        return () => {
          stop();
          document.removeEventListener('visibilitychange', onVisibility);
          if (typeof canvas.removeEventListener === 'function') {
            canvas.removeEventListener('webglcontextlost', onContextLost);
            canvas.removeEventListener('webglcontextrestored', onContextRestored);
          }
          if (glEngine !== null) {
            glEngine.dispose();
            glRef.current = null;
          }
        };
      }, [onStressReport]);

      const pick = React.useCallback((clientX, clientY) => {
        const canvas = canvasRef.current;
        if (canvas === null) return null;
        const rect = canvas.getBoundingClientRect();
        const mx = clientX - rect.left;
        const my = clientY - rect.top;
        let best = null;
        let bestDist = 16;
        for (const p of modelRef.current.projected) {
          if (p.ghost) continue;
          const dist = Math.hypot(p.x - mx, p.y - my);
          if (dist < bestDist) {
            bestDist = dist;
            best = p.point;
          }
        }
        return best;
      }, []);

      /**
       * 这次「按下 → 抬起」算不算一次点击。
       *
       * 以前用的是 dragMoved 这个累积标记：一旦拖动过，标记就为 true，而它**只在 onClick 里清**。
       * 于是「在画布上拖动 → 指针在画布外松开」时 click 不会触发、标记留在 true，
       * 下一次真点星星就被吞掉 —— 表现就是"有时候点了没反应"。
       * 现在改成按下/抬起的位移与时长现算，不再依赖任何跨事件的残留状态。
       */
      const onClick = React.useCallback(
        (event) => {
          const model = modelRef.current;
          if (!isClickGesture(model.down, { x: event.clientX, y: event.clientY }, performance.now())) return;
          // 优先取松手瞬间命中，若自转导致差 1–2px 脱靶则回退到按下瞬间锁定的那颗星
          const hit = pick(event.clientX, event.clientY) ?? model.down?.hit ?? null;
          if (hit !== null && !hit.id.startsWith('stress-')) onSelect(hit.id);
        },
        [pick, onSelect],
      );

      const onPointerDown = React.useCallback((event) => {
        const model = modelRef.current;
        if (event.button !== 0 && event.button !== 2) return;
        event.preventDefault();
        if (draggingRef !== null && draggingRef !== undefined) draggingRef.current = true;
        const downHit = event.button === 0 ? pick(event.clientX, event.clientY) : null;
        model.dragging = {
          // x/y 是"上一次"的位置：拖拽按增量推进（见 stepOrbit 的注释）
          x: event.clientX,
          y: event.clientY,
          // origin 只用来判断"这次算不算拖动"
          originX: event.clientX,
          originY: event.clientY,
          mode: event.button === 2 ? 'pan' : 'orbit',
          yaw: model.camera.yaw,
          pitch: model.camera.pitch,
          panX: model.camera.panX,
          panY: model.camera.panY,
        };
        model.dragTarget = {
          yaw: model.camera.yaw,
          pitch: model.camera.pitch,
          panX: model.camera.panX,
          panY: model.camera.panY,
        };
        model.dragMoved = false;
        model.velocity = null;
        model.hovered = null;
        model.lastMoveAt = performance.now();
        // 记下按下的位置、时刻与命中的星：点击判定只看这一次手势，不留跨事件的残留标记
        model.down = { x: event.clientX, y: event.clientY, t: performance.now(), hit: downHit };
        event.currentTarget.setPointerCapture?.(event.pointerId);
        if (wrapRef.current !== null && model.lastCursor !== 'grabbing') {
          model.lastCursor = 'grabbing';
          wrapRef.current.style.cursor = 'grabbing';
        }
      }, [draggingRef, pick]);

      const onPointerMove = React.useCallback(
        (event) => {
          const model = modelRef.current;
          if (model.dragging !== null && model.dragTarget !== null) {
            const now = performance.now();
            const dx = event.clientX - model.dragging.x;
            const dy = event.clientY - model.dragging.y;
            const travel = Math.hypot(event.clientX - model.dragging.originX, event.clientY - model.dragging.originY);
            if (travel > 4) model.dragMoved = true;
            const elapsed = Math.max(8, now - model.lastMoveAt);
            if (model.dragging.mode === 'orbit') {
              const step = stepOrbit(model.dragTarget, dx, dy);
              // 平滑速度估计：避免高回报率鼠标 1ms 间隔制造离谱速度尖峰
              const instYaw = (step.yaw - model.dragTarget.yaw) / elapsed;
              const instPitch = step.clamped ? 0 : (step.pitch - model.dragTarget.pitch) / elapsed;
              if (model.velocity === null) {
                model.velocity = { yaw: instYaw, pitch: instPitch };
              } else {
                model.velocity.yaw = model.velocity.yaw * 0.55 + instYaw * 0.45;
                model.velocity.pitch = model.velocity.pitch * 0.55 + instPitch * 0.45;
              }
              model.dragTarget.yaw = step.yaw;
              model.dragTarget.pitch = step.pitch;
            } else {
              const k = model.camera.dist / FOCAL;
              model.dragTarget.panX -= dx * k;
              model.dragTarget.panY -= dy * k;
            }
            model.dragging.x = event.clientX;
            model.dragging.y = event.clientY;
            model.lastMoveAt = now;
            return;
          }
          // 悬停命中只记坐标，交给 rAF 帧内统一计算，彻底消除高频 pointermove 同步回流
          model.hoverClient.x = event.clientX;
          model.hoverClient.y = event.clientY;
          model.hoverClient.dirty = true;
        },
        [],
      );

      const endDrag = React.useCallback(() => {
        const model = modelRef.current;
        if (model.dragging !== null && performance.now() - model.lastMoveAt > 90) {
          model.velocity = null;
        }
        model.dragging = null;
        model.dragTarget = null;
        if (draggingRef !== null && draggingRef !== undefined) draggingRef.current = false;
        if (wrapRef.current !== null && model.lastCursor !== 'grab') {
          model.lastCursor = 'grab';
          wrapRef.current.style.cursor = 'grab';
        }
      }, [draggingRef]);

      const onWheel = React.useCallback((event) => {
        event.preventDefault();
        const model = modelRef.current;
        // 需要非被动监听才能 preventDefault：这里用 React 的 wheel 也能拦，但触控板惯性会连着来
        const factor = event.deltaY > 0 ? 1.08 : 0.92;
        model.camera.dist = Math.min(CAM_LIMITS.maxDist, Math.max(CAM_LIMITS.minDist, model.camera.dist * factor));
      }, []);

      // 用原生 passive pointermove 取代 React 合成事件：绕过 500–1000Hz 鼠标下每秒上千次 SyntheticEvent 分配
      React.useEffect(() => {
        const canvas = canvasRef.current;
        if (canvas === null || typeof canvas.addEventListener !== 'function') return undefined;
        const handler = (event) => onPointerMove(event);
        canvas.addEventListener('pointermove', handler, { passive: true });
        return () => canvas.removeEventListener('pointermove', handler);
      }, [onPointerMove]);

      React.useEffect(() => {
        const wrap = wrapRef.current;
        if (wrap === null) return undefined;
        const handler = (event) => onWheel(event);
        wrap.addEventListener('wheel', handler, { passive: false });
        return () => wrap.removeEventListener('wheel', handler);
      }, [onWheel]);

      const resetView = React.useCallback(() => {
        const model = modelRef.current;
        const viewport = model.size;
        const visibleW = model.railOpen && viewport.width > 860 ? Math.max(300, viewport.width - 336) : viewport.width;
        const dist = viewport.width > 0 && model.points.length > 0 ? fitDistance(model.points, visibleW, viewport.height, 0.86) : CAM_DEFAULT.dist;
        model.camera = { ...CAM_DEFAULT, dist };
      }, []);
      // 初值直接取 model 里已经读过的 localStorage：按钮的亮灭必须和实际渲染一致，
      // 否则"上次关掉金线、这次重启后按钮是亮的、线却不画"，看着就是坏了。
      const [layersOpen, setLayersOpen] = React.useState(false);
      const [viewState, setViewState] = React.useState(() => ({
        auto: true,
        labels: true,
        onlyFocus: false,
        glow: modelRef.current.glow,
        breath: modelRef.current.breathMode,
        showGold: modelRef.current.showGold,
        recallMode: modelRef.current.recallMode,
      }));
      const toggleAuto = React.useCallback(() => {
        const model = modelRef.current;
        model.autoOrbit = !model.autoOrbit;
        setViewState((current) => ({ ...current, auto: model.autoOrbit }));
      }, []);
      const toggleLabels = React.useCallback(() => {
        const model = modelRef.current;
        model.showLabels = !model.showLabels;
        setViewState((current) => ({ ...current, labels: model.showLabels }));
      }, []);
      const toggleFocus = React.useCallback(() => {
        const model = modelRef.current;
        model.onlyFocus = !model.onlyFocus;
        setViewState((current) => ({ ...current, onlyFocus: model.onlyFocus }));
      }, []);
      // 光效开关：加性柔光 + bloom 关掉就退回朴素渲染（记忆在 localStorage，刷新后还在）
      const toggleGlow = React.useCallback(() => {
        const model = modelRef.current;
        model.glow = !model.glow;
        try {
          window.localStorage.setItem('memory-loom:glow', model.glow ? '1' : '0');
        } catch {
          /* 隐私模式写不了就不写 */
        }
        setViewState((current) => ({ ...current, glow: model.glow }));
      }, []);
      // 呼吸模式轮换：逐星 → 只亮命中 → 整片 → 关
      const BREATH_ORDER = ['stars', 'focus', 'sea', 'off'];
      const BREATH_WORD = { stars: t('逐星'), focus: t('只亮'), sea: t('整片'), off: t('关') };
      const RECALL_WORD = { on: t('开'), only: t('只看'), off: t('关') };
      const toggleBreath = React.useCallback(() => {
        const model = modelRef.current;
        const next = BREATH_ORDER[(BREATH_ORDER.indexOf(model.breathMode) + 1) % BREATH_ORDER.length];
        model.breathMode = next;
        try {
          window.localStorage.setItem('memory-loom:breath', next);
        } catch {
          /* 隐私模式写不了就不写 */
        }
        setViewState((current) => ({ ...current, breath: next }));
      }, []);
      // 金线开关：库里只有一两条取代关系时，一条亮金线飘在冷色细线里很扎眼
      const toggleGold = React.useCallback(() => {
        const model = modelRef.current;
        model.showGold = !model.showGold;
        try {
          window.localStorage.setItem('memory-loom:gold', model.showGold ? '1' : '0');
        } catch {
          /* 隐私模式写不了就不写 */
        }
        setViewState((current) => ({ ...current, showGold: model.showGold }));
      }, []);
      // 共激活线：关 / 开 / 只看（只看会把相似度线整片藏起来，一眼看出关系长出来没有）
      const toggleRecall = React.useCallback(() => {
        const model = modelRef.current;
        const order = ['on', 'only', 'off'];
        const next = order[(order.indexOf(model.recallMode) + 1) % order.length];
        model.recallMode = next;
        try {
          window.localStorage.setItem('memory-loom:recall', next);
        } catch {
          /* 隐私模式写不了就不写 */
        }
        setViewState((current) => ({ ...current, recallMode: next }));
      }, []);

      // 时间轴已经搬到右侧「历史」页签：这里不再自己算区间与可见数，
      // 舞台只负责按 scrubAt 把未到时刻的星画成幽灵（presence / ghost 由 projected 决定）。
      return h(
        'div',
        { className: 'ml-stage', ref: stageRef },
        h(
          'div',
          { className: 'ml-canvas-wrap', ref: wrapRef },
          h('div', { className: 'ml-nebula', ref: nebulaRef, 'aria-hidden': 'true' }),
          // 颗粒层：只生成一次、贴图平铺；放在画布之上，压掉渐变色带
          h('div', { className: 'ml-grain', ref: grainRef, 'aria-hidden': 'true' }),
          h('canvas', {
            className: 'ml-canvas',
            ref: canvasRef,
            onPointerEnter: () => {
              const node = canvasRef.current;
              if (node !== null && typeof node.getBoundingClientRect === 'function') {
                modelRef.current.canvasRect = node.getBoundingClientRect();
              }
            },
            onPointerDown,
            onPointerUp: endDrag,
            onPointerCancel: endDrag,
            onPointerLeave: () => {
              endDrag();
              modelRef.current.hovered = null;
              modelRef.current.hoverClient.dirty = false;
            },
            onClick,
            onContextMenu: (event) => event.preventDefault(),
            role: 'img',
            'aria-label': `记忆海，共 ${memories.length} 颗星`,
          }),
          h('canvas', { className: 'ml-overlay', ref: overlayRef, 'aria-hidden': 'true' }),
          memories.length === 0
            ? h(
                'div',
                { className: 'ml-void' },
                h(
                  'div',
                  { className: 'ml-void-card' },
                  h('div', { className: 'ml-void-ring' }, h('i', null)),
                  h('div', { className: 'ml-void-title' }, '海水还是空的'),
                  h('div', { className: 'ml-void-text' }, '记忆会在对话里自己长出来：说一句「记住…」，或者让我判断这件事值得留下来。'),
                  h(
                    'div',
                    { className: 'ml-void-hints' },
                    h('span', {}, '记住：我对花生过敏'),
                    h('span', {}, '我家猫叫年糕'),
                    h('span', {}, '以后别在十点后发消息'),
                  ),
                ),
              )
            : null,
          h(
            'div',
            { className: 'ml-viewtools' },
            layersOpen
              ? h(
                  'div',
                  { className: 'ml-dock-tray' },
                  h('button', { type: 'button', 'data-on': viewState.glow ? 'true' : 'false', onClick: toggleGlow, title: '加性柔光 + bloom：关掉退回朴素渲染' }, t('光效')),
                  h('button', { type: 'button', 'data-on': viewState.breath !== 'off' ? 'true' : 'false', onClick: toggleBreath, title: '呼吸模式：逐星 / 只亮命中 / 整片同步 / 关' }, `${t('呼吸')}·${BREATH_WORD[viewState.breath] ?? ''}`),
                  h('button', { type: 'button', 'data-on': viewState.showGold ? 'true' : 'false', onClick: toggleGold, title: '是否显示金线（取代关系）：库里只有一两条时可以关掉' }, t('金线')),
                  h('button', { type: 'button', 'data-on': viewState.recallMode !== 'off' ? 'true' : 'false', onClick: toggleRecall, title: '共激活线：被一起想起来过的记忆之间连一条青线。「只看」把相似度线藏起来，只留关系。只观测，不影响召回' }, `${t('共鸣')}·${RECALL_WORD[viewState.recallMode] ?? ''}`),
                )
              : null,
            h(
              'div',
              { className: 'ml-dock-bar' },
              h('button', { type: 'button', 'data-on': viewState.auto ? 'true' : 'false', onClick: toggleAuto }, t('自转')),
              h('button', { type: 'button', 'data-on': viewState.labels ? 'true' : 'false', onClick: toggleLabels }, t('标签')),
              h('button', { type: 'button', 'data-on': viewState.onlyFocus ? 'true' : 'false', onClick: toggleFocus, title: '只连亮本轮召回命中的点' }, t('焦点')),
              h('button', { type: 'button', 'data-on': layersOpen ? 'true' : 'false', onClick: () => setLayersOpen((current) => !current), title: '展开星海图层与光效控制' }, layersOpen ? '图层 ▾' : '图层 ▴'),
              h('button', { type: 'button', onClick: resetView }, t('复位')),
            ),
          ),
          h(
            'span',
            { className: 'ml-stage-tag' },
            '左键旋转 · 滚轮缩放 · 右键平移 · ',
            h('b', {}, '点星看原文'),
          ),
          h('span', { className: 'ml-fps', ref: badgeRef }, '— fps'),
        ),
      );
    }
    //#endregion

    //#region 侧栏
    /** 状态词的中文说法：面板里不直接把 ok/empty 当给人看的标签。 */
    const STATUS_TEXT = { ok: t('正常'), empty: t('空'), degraded: t('降级'), disabled: t('关闭'), unknown: t('未跑') };

    function Lamps({ layers, right = null }) {
      const [open, setOpen] = React.useState(false);
      const [hoveredKey, setHoveredKey] = React.useState(null);
      const list = Array.isArray(layers) ? layers : [];
      const ok = list.filter((layer) => layer.status === 'ok').length;
      const focusedLayer =
        list.find((layer) => layer.key === hoveredKey) ??
        list.find((layer) => layer.status !== 'ok') ??
        list[0] ??
        null;
      return h(
        'div',
        { style: { display: 'flex', flexDirection: 'column', gap: 6, width: '100%' } },
        h(
          'div',
          { className: 'ml-lamps', role: 'list' },
          ...list.map((layer) =>
            h('span', {
              key: layer.key,
              className: 'ml-lamp',
              'data-s': layer.status,
              role: 'listitem',
              title: `${layer.name}：${STATUS_TEXT[layer.status] ?? layer.status} — ${layer.detail}`,
            }),
          ),
          h(
            'button',
            {
              type: 'button',
              className: 'ml-health-toggle',
              'aria-expanded': open,
              title: '六层状况：写入 / 摘要 / 召回 / 约束 / 槽位 / 经历',
              onClick: () => setOpen((current) => !current),
            },
            `${open ? '收起' : '正常'} ${ok}/${list.length}`,
            h('span', { 'aria-hidden': 'true' }, open ? '▴' : '▾'),
          ),
          right === null ? null : h('div', { style: { marginLeft: 'auto', display: 'inline-flex', gap: 4, flex: 'none' } }, right),
        ),
        open
          ? h(
              'div',
              { className: 'ml-health', role: 'list', onMouseLeave: () => setHoveredKey(null) },
              ...list.map((layer) =>
                h(
                  'div',
                  {
                    className: 'ml-health-row',
                    key: layer.key,
                    role: 'listitem',
                    'data-focus': focusedLayer?.key === layer.key ? 'true' : 'false',
                    onMouseEnter: () => setHoveredKey(layer.key),
                  },
                  h('span', { className: 'ml-lamp', 'data-s': layer.status, 'aria-hidden': 'true' }),
                  h('span', { className: 'ml-health-name' }, layer.name),
                  h('span', { className: 'ml-health-word', 'data-s': layer.status }, STATUS_TEXT[layer.status] ?? layer.status),
                  h('span', { className: 'ml-health-value' }, String(layer.value ?? '')),
                ),
              ),
              focusedLayer !== null && typeof focusedLayer.detail === 'string' && focusedLayer.detail.length > 0
                ? h('div', { className: 'ml-health-foot' }, `${focusedLayer.name}：${focusedLayer.detail}`)
                : null,
            )
          : null,
      );
    }

    /**
     * 「作废了 N 条」的说明。
     *
     * 金线画不出来的情况必须说清楚：被作废的旧条目可能在归档修剪时被物理删除，
     * 那时 `supersedes` 里就留着一个悬空 id —— 用户看到"只有一条金线"会以为是脚本坏了。
     *
     * @param {{supersedes?: string[]}} memory
     * @param {Array<{id: string}>} ordered 全量记忆（含归档）
     * @returns {string}
     */
    function supersedeNote(memory, ordered) {
      const ids = Array.isArray(memory.supersedes) ? memory.supersedes : [];
      if (ids.length === 0) return '0 条';
      // 优先取服务端基于全库 memories 算好的缺失计数，避免面板窗口（2000 条）截断时把老条目误判成已物理删除
      if (typeof memory.supersedeMissingCount === 'number') {
        return memory.supersedeMissingCount === 0 ? `${ids.length} 条` : `${ids.length} 条（${memory.supersedeMissingCount} 条已不在库里）`;
      }
      const known = new Set((ordered ?? []).map((row) => row.id));
      const missing = ids.filter((id) => !known.has(id)).length;
      return missing === 0 ? `${ids.length} 条` : `${ids.length} 条（${missing} 条已不在库里）`;
    }

    function MemoryRow({ memory, ordered, selected, onSelect }) {
      const stamp = stampOf(memory);
      const rgb = KIND_COLOR[memory.kind] ?? KIND_COLOR.slot;
      return h(
        'button',
        {
          type: 'button',
          className: 'ml-row',
          'data-selected': selected ? 'true' : 'false',
          'aria-expanded': selected,
          title: selected ? '再点一次收起详情' : '点开看详情',
          onClick: () => onSelect(memory.id),
        },
        h(
          'div',
          { className: 'ml-row-top' },
          h('span', { className: 'ml-dot', style: { background: memory.status === 'archived' ? 'transparent' : `rgb(${rgb.join(',')})`, border: `1px solid rgb(${rgb.join(',')})` } }),
          h('span', { className: 'ml-kind' }, memory.kindLabel ?? KIND_LABEL[memory.kind]),
          stamp.length > 0 ? h('span', { className: 'ml-kind', style: { color: '#e9c07a' } }, `· ${stamp}`) : null,
          h('span', { className: 'ml-serial' }, serialOf(memory, ordered)),
        ),
        h('div', { className: 'ml-row-text' }, memory.text),
        h('div', { className: 'ml-meta' }, h('span', {}, memory.age), h('span', {}, `命中${memory.hits}`), h('span', {}, `权重${memory.weight}`), memory.eventDate ? h('span', {}, memory.eventDate) : null),
      );
    }

    function Detail({ memory, ordered, halfLifeDays, onAction, busy, onTrace, onAblate }) {
      /**
       * 消融的状态就放在这一条自己身上：换个条目就重来。
       * 不做跨条目的历史 —— 那会变成一块"看起来像排行榜"的东西，
       * 而抽样本来就不是排行。
       */
      const [ablateOpen, setAblateOpen] = React.useState(false);
      const [ablateDraft, setAblateDraft] = React.useState('');
      const [ablateBusy, setAblateBusy] = React.useState(false);
      const [ablateResult, setAblateResult] = React.useState(null);

      /**
       * 消融块：入口写得低调（一个 quiet 按钮），因为它是工具不是指标。
       * 结果就地展示，不落库、不留历史 —— 见上面「不做排行榜」。
       */
      const ablateBlock =
        typeof onAblate !== 'function'
          ? null
          : h(
              'div',
              {},
              h(
                'div',
                { className: 'ml-actions' },
                h(
                  'button',
                  { type: 'button', className: 'ml-btn', 'data-quiet': 'true', onClick: () => setAblateOpen(!ablateOpen) },
                  ablateOpen ? '收起消融' : '消融一次',
                ),
              ),
              ablateOpen === false
                ? null
                : h(
                    'div',
                    {},
                    h('div', { className: 'ml-quiet' }, '同一个问题问两次：一次带这条，一次不带，看回答变没变。花两次模型调用。'),
                    h('input', {
                      className: 'ml-input',
                      value: ablateDraft,
                      placeholder: '要问的话（留空就用你上一轮那句）',
                      onChange: (event) => setAblateDraft(event.target.value),
                    }),
                    h(
                      'div',
                      { className: 'ml-actions' },
                      h(
                        'button',
                        {
                          type: 'button',
                          className: 'ml-btn',
                          disabled: ablateBusy,
                          onClick: async () => {
                            setAblateBusy(true);
                            setAblateResult(null);
                            try {
                              setAblateResult(await onAblate(memory.id, ablateDraft));
                            } catch (failure) {
                              setAblateResult({ error: failure instanceof Error ? failure.message : String(failure) });
                            } finally {
                              setAblateBusy(false);
                            }
                          },
                        },
                        ablateBusy ? '跑着呢…' : '跑',
                      ),
                    ),
                    ablateResult === null
                      ? null
                      : ablateResult.error
                        ? h('div', { className: 'ml-quiet' }, ablateResult.error)
                        : ablateResult.note
                          ? h('div', { className: 'ml-quiet' }, ablateResult.note)
                          : h(
                              'div',
                              {},
                              h('div', { className: 'ml-quiet' }, `问题：${ablateResult.question} · 两段相似度 ${ablateResult.similarity}`),
                              h('div', { className: 'ml-quote' }, `带这条（${ablateResult.withMemory?.chars ?? 0} 字）：${ablateResult.withMemory?.text ?? ''}`),
                              h('div', { className: 'ml-quote' }, `不带这条（${ablateResult.withoutMemory?.chars ?? 0} 字）：${ablateResult.withoutMemory?.text ?? ''}`),
                              h(
                                'div',
                                { className: 'ml-quiet' },
                                '这是近似：只放了问题与注入块，没有系统提示、没有工具、没有历史。它答的是「这条对这个问法有没有可见影响」，不等于那一轮真被用上了。',
                              ),
                            ),
                  ),
            );
      const recallSignal = Number.isFinite(memory.recallHits) ? Math.max(0, memory.recallHits) : Math.max(0, memory.hits ?? 0);
      const scale = 1 + 0.35 * Math.log1p(recallSignal);
      const salienceGuard =
        (typeof memory.tone === 'string' && memory.tone.trim().length > 0) || (Number(memory.significance) || 0) >= 4
          ? 1.5
          : 1;
      const effectiveHalfLife = Math.max(1, halfLifeDays) * salienceGuard;
      const stamp = stampOf(memory);
      const rgb = KIND_COLOR[memory.kind] ?? KIND_COLOR.slot;
      const width = 250;
      const height = 40;
      const path = Array.from({ length: 25 }, (_, index) => {
        const day = (30 * index) / 24;
        // 与后端 store.js weightOf 对齐：ACT-R 风格幂律长尾衰减（含情感/重要度护盾）
        const value = scale * (1 + day / effectiveHalfLife) ** -0.5;
        const x = (width * index) / 24;
        const y = height - (height - 4) * (value / Math.max(scale, 1));
        return `${index === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`;
      }).join(' ');
      return h(
        'div',
        { className: 'ml-detail' },
        h(
          'div',
          { className: 'ml-meta', style: { marginTop: 0 } },
          h('span', {}, serialOf(memory, ordered)),
          h('span', {}, memory.kindLabel ?? KIND_LABEL[memory.kind]),
          stamp.length > 0 ? h('span', { style: { color: '#e9c07a' } }, stamp) : null,
        ),
        h('div', { className: 'ml-quote' }, memory.text),
        memory.kind === 'slot'
          ? h(
              'dl',
              { className: 'ml-kv' },
              h('dt', {}, '实体'), h('dd', {}, memory.entity ?? '-'),
              h('dt', {}, '属性'), h('dd', {}, memory.attr ?? '-'),
            )
          : null,
        h(
          'dl',
          { className: 'ml-kv' },
          h('dt', {}, '写入'), h('dd', {}, `${clockText(memory.createdAt)}（${memory.age}）`),
          memory.eventDate ? h('dt', {}, '事件日') : null, memory.eventDate ? h('dd', {}, memory.eventDate) : null,
          memory.scene ? h('dt', {}, '场景') : null, memory.scene ? h('dd', {}, memory.scene) : null,
          memory.significance != null ? h('dt', {}, '重要度') : null, memory.significance != null ? h('dd', {}, String(memory.significance)) : null,
          h('dt', {}, '命中'), h('dd', {}, `${memory.hits} 次`),
          h('dt', {}, '来源'), h('dd', {}, memory.source === 'explicit' ? '用户原话' : '模型写入'),
          memory.sources?.length ? h('dt', {}, '出处') : null,
          memory.sources?.length ? h('dd', {}, `${memory.sources.length} 条（下面「出处与用途」能点开看）`) : null,
          memory.derivedBy ? h('dt', {}, '用上') : null,
          memory.derivedBy ? h('dd', {}, `写进了 ${memory.derivedBy} 条别的记忆`) : null,
          memory.supersedes?.length ? h('dt', {}, '作废了') : null,
          memory.supersedes?.length
            ? h('dd', {}, supersedeNote(memory, ordered))
            : null,
          memory.archivedReason ? h('dt', {}, '归档') : null, memory.archivedReason ? h('dd', {}, memory.archivedReason) : null,
        ),
        ablateBlock,
        h(
          'svg',
          { viewBox: `0 0 ${width} ${height}`, width: '100%', height: 40, role: 'img', 'aria-label': '权重衰减' },
          h('path', { d: path, fill: 'none', stroke: `rgb(${rgb.join(',')})`, strokeWidth: 1.3 }),
        ),
        h(
          'div',
          { className: 'ml-actions' },
          // 出处与用途：只在这条真有边的时候给入口 —— 空入口点了只会得到"没有可追的边"
          typeof onTrace === 'function' && ((memory.sources?.length ?? 0) > 0 || (memory.derivedBy ?? 0) > 0)
            ? h('button', { type: 'button', className: 'ml-btn', disabled: busy, onClick: () => onTrace('memory', memory.id) }, '出处与用途')
            : null,
          // 约束支持解除留档；记忆与状态槽位均支持软删归档退租（可恢复）及彻底删除
          memory.kind === 'slot' ? null : memory.status === 'active' && memory.kind === 'constraint' && memory.relaxedAt == null
            ? h('button', { type: 'button', className: 'ml-btn', disabled: busy, onClick: () => onAction('relax', memory.id) }, '解除')
            : null,
          memory.status === 'active'
            ? h(
                'button',
                {
                  type: 'button',
                  className: 'ml-btn',
                  disabled: busy,
                  title: memory.kind === 'slot' ? '将过期状态槽位退租归档（不再每轮注入，可恢复）' : undefined,
                  onClick: () => onAction('forget', memory.id, {}),
                },
                '归档',
              )
            : h(
                'button',
                {
                  type: 'button',
                  className: 'ml-btn',
                  disabled: busy,
                  title: '从归档恢复为活跃记忆（摘要归纳错了就用这个）',
                  onClick: () => onAction('restore', memory.id, {}),
                },
                '恢复',
              ),
          h('button', { type: 'button', className: 'ml-btn', 'data-danger': 'true', disabled: busy, onClick: () => onAction('forget', memory.id, { hard: true }) }, '彻底删除'),
        ),
      );
    }

    /**
     * 历史：把「时间回放」从画面底部搬到侧栏页签。
     *
     * 为什么搬：底部那条在宿主 main 槽里无论怎么证（grid 行 / flex:none / min-height /
     * 整页高度兜底）都会被挤出去，反复修了四版还是"打开闪一下就没了"。
     * 放到侧栏页签里，它跟其它面板一样是**容器内滚动**的内容 —— 不存在被裁掉的可能。
     *
     * 交互保留原语义：拖到某个时刻，星图上只留那时已经存在、或在那之前写入的记忆；
     * 右边实时列出「那一刻已有的记忆」，点一条直接在记忆库里定位。
     */
    function HistoryPane({ memories, scrubAt, onScrub, onPick }) {
      const times = memories.map((memory) => memory.createdAt ?? 0);
      const minT = times.length > 0 ? Math.min(...times) : Date.now();
      const maxT = times.length > 0 ? Math.max(...times) : Date.now() + 1000;
      const span = Math.max(1000, maxT - minT);
      const value = scrubAt == null ? maxT : Math.min(maxT, Math.max(minT, scrubAt));
      const visible = scrubAt == null ? memories : memories.filter((memory) => (memory.createdAt ?? 0) <= scrubAt);
      // 那一刻已有记忆，按写入时间倒序取最近 12 条 —— 回看时最关心"那阵子在记什么"
      const recent = [...visible]
        .sort((left, right) => (right.createdAt ?? 0) - (left.createdAt ?? 0))
        .slice(0, 12);
      const oldest = visible.length > 0 ? Math.min(...visible.map((memory) => memory.createdAt ?? 0)) : null;

      return h(
        'div',
        { className: 'ml-history' },
        h(
          'div',
          { className: 'ml-history-head' },
          h('b', {}, scrubAt == null ? `全部 ${memories.length} 颗` : `${visible.length}/${memories.length} 颗`),
          h('span', {}, scrubAt == null ? '拖滑杆回到过去' : `停在 ${clockText(scrubAt)}`),
        ),
        h(
          'div',
          { className: 'ml-history-track' },
          h('input', {
            type: 'range',
            min: minT,
            max: maxT,
            step: Math.max(1000, Math.floor(span / 600)),
            value,
            'aria-label': '历史：拖到某个时刻，只看那时已经存在的记忆',
            'aria-valuetext': scrubAt == null ? '全部' : `${clockText(scrubAt)}，${visible.length} 条`,
            disabled: memories.length === 0,
            onChange: (event) => {
              const next = Number(event.target.value);
              if (!Number.isFinite(next)) return;
              onScrub(next >= maxT ? null : next);
            },
            onDoubleClick: () => onScrub(null),
          }),
        ),
        h(
          'div',
          { className: 'ml-history-actions' },
          h('button', { type: 'button', className: 'ml-btn', onClick: () => onScrub(null), disabled: scrubAt == null }, t('回到现在')),
          scrubAt == null
            ? null
            : h(
                'button',
                {
                  type: 'button',
                  className: 'ml-btn',
                  title: '往回退到更早的一天',
                  onClick: () => onScrub(Math.max(minT, value - 24 * 3600 * 1000)),
                },
                '− 1 天',
              ),
        ),
        h(
          'div',
          { className: 'ml-history-label' },
          oldest === null ? '这段时间还没有记忆' : `这段时间最早一条：${clockText(oldest)}`,
        ),
        recent.length === 0
          ? h('div', { className: 'ml-empty' }, '那一刻还没有记忆')
          : h(
              'div',
              { className: 'ml-list' },
              ...recent.map((memory) =>
                h(
                  'button',
                  {
                    key: memory.id,
                    type: 'button',
                    className: 'ml-row',
                    title: '在记忆库里定位这一条',
                    onClick: () => onPick(memory.id),
                  },
                  h('div', { className: 'ml-meta' }, h('span', {}, clockText(memory.createdAt ?? 0)), h('span', {}, memory.kindLabel ?? KIND_LABEL[memory.kind] ?? memory.kind)),
                  h('div', { className: 'ml-line-text' }, memory.text),
                ),
              ),
            ),
      );
    }

    function RecallPane({ recall, recallCount, usedTotal, onQuery, results, busy }) {
      const [text, setText] = React.useState('');
      const hits = (recall?.hits ?? []).filter((hit) => typeof hit.score === 'number');
      const scored = [...hits].sort((left, right) => right.score - left.score);
      const maxScore = Math.max(0.001, ...scored.map((hit) => hit.score));
      /**
       * 闸门说人话。
       *
       * 「这一轮为什么只想起一条」是面板最该回答的问题之一：预算收紧是刻意设计，
       * 不写出来就会被当成"召回不准"。
       */
      const gateLabel = (gate) => {
        if (gate.need === 0) return '闸门：关';
        if (gate.budget === 0) return `闸门：不注入（内容词 ${gate.tokens} 个）`;
        if (gate.tokens < gate.need) return `闸门：只给一条（内容词 ${gate.tokens} 个）`;
        return `闸门：正常（内容词 ${gate.tokens} 个）`;
      };
      return h(
        React.Fragment,
        null,
        h(
          'div',
          null,
          h(
            'div',
            { className: 'ml-meta', style: { marginTop: 0 } },
            h('span', {}, `召回 ${recallCount} 次`),
            recall ? h('span', {}, `阈值 ${recall.threshold}`) : null,
            h(
              'span',
              { title: '被用上的次数：下一轮你的话里出现这条记忆的指纹词，才算用上（不是"被注入"）' },
              `用上 ${usedTotal} 次`,
            ),
            recall?.size === undefined
              ? null
              : h('span', { title: '这一轮注入的正文体积' }, `注入 ${recall.size.chars} 字 / ${recall.size.blocks} 块 / ${recall.size.entries} 条`),
            recall?.gate === undefined ? null : h('span', {}, gateLabel(recall.gate)),
          ),
          recall === null || recall === undefined
            ? h('div', { className: 'ml-empty', style: { marginTop: 8 } }, t('还没有跑过召回'))
            : h(
                React.Fragment,
                null,
                ...(recall.blocks ?? []).map((block) =>
                  h('div', { className: 'ml-block', key: block.name, style: { marginTop: 8 } }, h('div', { className: 'ml-block-title' }, block.title), h('div', { className: 'ml-block-text' }, block.text)),
                ),
                scored.length === 0
                  ? h('div', { className: 'ml-empty', style: { marginTop: 8 } }, '没有打分的命中')
                  : h(
                      'div',
                      { style: { marginTop: 8 } },
                      ...scored.map((hit) =>
                        h(
                          'div',
                          { className: 'ml-line-row', key: `${hit.block}-${hit.id}` },
                          h('span', { className: 'ml-threadline', style: { width: `${Math.max(8, (hit.score / maxScore) * 46)}px`, background: hit.weak ? '#39445e' : `rgb(${(KIND_COLOR[hit.kind] ?? KIND_COLOR.slot).join(',')})` } }),
                          h('span', { className: 'ml-line-text', title: hit.text }, hit.text),
                          h('span', { className: 'ml-score' }, hit.score.toFixed(2)),
                        ),
                      ),
                    ),
              ),
        ),
        h(
          'div',
          { style: { marginTop: 10 } },
          h('input', {
            className: 'ml-input',
            placeholder: '试查：用户住在哪',
            value: text,
            onChange: (event) => setText(event.target.value),
            onKeyDown: (event) => {
              if (event.key === 'Enter' && text.trim().length > 0) onQuery(text.trim());
            },
          }),
          h(
            'div',
            { className: 'ml-actions', style: { marginTop: 6 } },
            h('button', { type: 'button', className: 'ml-btn', disabled: busy || text.trim().length === 0, onClick: () => onQuery(text.trim()) }, busy ? '检索中…' : '检索'),
          ),
          results === null
            ? null
            : results.results.length === 0
              ? h('div', { className: 'ml-empty', style: { marginTop: 8 } }, `没有命中（阈值 ${results.threshold}）`)
              : h(
                  'div',
                  { style: { marginTop: 8 } },
                  ...results.results.map((row) =>
                    h(
                      'div',
                      { className: 'ml-line-row', key: row.id },
                      h('span', { className: 'ml-threadline', style: { width: `${Math.max(8, (row.score / Math.max(0.001, results.results[0].score)) * 46)}px`, background: `rgb(${(KIND_COLOR[row.kind] ?? KIND_COLOR.slot).join(',')})` } }),
                      h('span', { className: 'ml-line-text', title: row.text }, row.text),
                      h('span', { className: 'ml-score' }, row.score.toFixed(2)),
                    ),
                  ),
                ),
        ),
      );
    }

    function AuditPane({ events, meta }) {
      const [showRecall, setShowRecall] = React.useState(false);
      const rows = events ?? [];
      const isRecallEvent = (event) => event?.kind === 'recall' || event?.kind === 'recall.entries';
      const recallCount = rows.filter(isRecallEvent).length;
      const governanceRows = rows.filter((event) => !isRecallEvent(event));
      const shownRows = showRecall || governanceRows.length === 0 ? rows : governanceRows;
      return h(
        'div',
        null,
        h(
          'div',
          { className: 'ml-meta', style: { marginTop: 0, alignItems: 'center' } },
          h('span', {}, `写入${meta?.writeCount ?? 0}`),
          h('span', {}, `去重${meta?.dedupeCount ?? 0}`),
          h('span', {}, `归档${meta?.archiveCount ?? 0}`),
          h('span', {}, `解除${meta?.relaxCount ?? 0}`),
          recallCount > 0 && governanceRows.length > 0
            ? h(
                'button',
                {
                  type: 'button',
                  className: `ml-chip${showRecall ? ' is-on' : ''}`,
                  style: { marginLeft: 'auto' },
                  onClick: () => setShowRecall((prev) => !prev),
                },
                showRecall ? `收起召回埋点(${recallCount})` : `含召回埋点(${recallCount})`,
              )
            : null,
        ),
        shownRows.length === 0
          ? h('div', { className: 'ml-empty', style: { marginTop: 8 } }, '还没有埋点')
          : h(
              'div',
              { style: { marginTop: 8 } },
              ...shownRows.map((event, index) =>
                h(
                  'div',
                  { className: 'ml-line-row', key: `${event.ts}-${index}` },
                  h('span', { className: 'ml-score' }, clockText(event.ts)),
                  h('span', { className: 'ml-line-text', title: JSON.stringify(event.payload) }, event.kind),
                ),
              ),
            ),
      );
    }
    //#endregion

    /** 侧栏导航栏里的图标：和「插件 / 自动化任务」同一列，宽栏时宿主还会显示文字 */
    function MemoryLoomIcon(props) {
      const size = typeof props?.size === 'number' ? props.size : 16;
      const active = props?.active === true;
      return h(
        'svg',
        { width: size, height: size, viewBox: '0 0 24 24', 'aria-hidden': 'true', fill: 'none' },
        h('circle', { cx: 7, cy: 16, r: 2, fill: 'currentColor', opacity: active ? 1 : 0.7 }),
        h('circle', { cx: 12.5, cy: 7.5, r: 2.4, fill: 'currentColor', opacity: active ? 1 : 0.9 }),
        h('circle', { cx: 18, cy: 15, r: 1.7, fill: 'currentColor', opacity: active ? 1 : 0.65 }),
        h('path', {
          d: 'M7 16 L12.5 7.5 L18 15',
          stroke: 'currentColor',
          strokeWidth: 0.9,
          strokeOpacity: active ? 0.9 : 0.4,
          strokeDasharray: '2 3',
        }),
      );
    }

    /**
     * 成长页签：把 `pnpm growth` 的读数搬进面板。
     *
     * 为什么它值得占一个页签：这些数**只有在会被看见时才会改变行为**。
     * 之前它只活在命令行里，等于每次都得有人记得去跑 —— 而人不记得，
     * 于是"有读数"退化成"有读数的可能"。
     *
     * 这里同时是自我叙事的编辑口：整段替换、必须写理由、旧版自动进历史、可回滚。
     */
    function GrowthPane(props) {
      const busy = props?.busy === true;
      const [report, setReport] = React.useState(null);
      const [failure, setFailure] = React.useState(null);

      const load = React.useCallback(async () => {
        try {
          const response = await fetch('/memory-loom/api/growth', { cache: 'no-store' });
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          setReport(await response.json());
          setFailure(null);
        } catch (error) {
          setFailure(error instanceof Error ? error.message : String(error));
        }
      }, []);

      React.useEffect(() => {
        load();
      }, [load]);

      if (failure !== null) return h('div', { className: 'ml-empty' }, `读不到成长读数：${failure}`);
      if (report === null) return h('div', { className: 'ml-empty' }, '正在算成长读数…');

      const contract = report.contract ?? { chars: 0, total: 0, blocks: [] };
      const revise = report.revise ?? { revisedRows: 0, rows: 0 };
      const growth = report.growth ?? { buckets: [], direction: 'flat' };
      const signal = report.narrative ?? { has: false, chars: 0, versions: 0, drift: null, copyOnly: false };
      const transfer = report.transfer ?? { tracked: 0, candidates: 0, transferred: 0, threshold: 0.3, top: [] };
      const internalize = report.internalize ?? { count: 0, candidates: [] };
      const disabled = busy === true;
      const scarNodes =
        report.groups.length === 0
          ? [h('div', { key: 'scar-empty', className: 'ml-meta' }, '没有聚到同根因的条目：疤痕还没有重复到值得合并的程度')]
          : report.groups.map((group, index) =>
              h(
                'div',
                { key: `scar-${index}`, className: 'ml-block' },
                h('div', { className: 'ml-block-title' }, `组 ${index + 1}｜${group.size} 条｜${group.stable ? '稳定' : '不稳（与组外差距不足）'}`),
                h('div', { className: 'ml-block-text' }, group.skeletonText),
                h(
                  'div',
                  { className: 'ml-meta' },
                  `共同根因词：${group.sharedTokens.slice(0, 6).map((item) => item.token).join('、') || '—'}｜估算可省 ${group.save.saved} 字`,
                ),
                h(
                  'div',
                  { className: 'ml-meta' },
                  `回测：平均 ${(group.backtest.average * 100).toFixed(0)}%／最低 ${(group.backtest.minimum * 100).toFixed(0)}% → ${group.backtest.pass ? '通过' : '未通过'}`,
                ),
              ),
            );

      return h(
        React.Fragment,
        null,
        h(
          'div',
          { className: 'ml-summary' },
          h(
            'div',
            { className: 'ml-summary-head' },
            h('b', {}, report.headline),
            h('span', { className: 'ml-meta' }, `契约块 ${contract.chars} 字 / ${contract.total} 条`),
            h('span', { className: 'ml-meta' }, `改写 ${revise.revisedRows}/${revise.rows}`),
          ),
          ...contract.blocks.map((block) =>
            h('div', { key: `block-${block.name}`, className: 'ml-meta' }, `${block.title} ${block.count} 条 · ${block.chars} 字`),
          ),
        ),
        h(
          'div',
          { className: 'ml-summary' },
          h('div', { className: 'ml-summary-head' }, h('b', {}, '同根因疤痕'), h('span', { className: 'ml-meta' }, `${report.groups.length} 组`)),
          ...scarNodes,
        ),
        h(
          'div',
          { className: 'ml-summary' },
          h(
            'div',
            { className: 'ml-summary-head' },
            h('b', {}, '密度'),
            h('span', { className: 'ml-meta' }, `趋势：${growth.direction === 'up' ? '变密' : growth.direction === 'down' ? '变胖' : '持平'}`),
            h('span', { className: 'ml-meta' }, `每桶 ${growth.bucketDays ?? 0} 天`),
          ),
          ...growth.buckets.map((bucket) =>
            h(
              'div',
              { key: `bucket-${bucket.day}`, className: 'ml-meta' },
              `${bucket.day}　新增 ${bucket.added}　活跃 ${bucket.active}　密度 ${bucket.density.toFixed(1)}　契约 ${bucket.contractChars} 字`,
            ),
          ),
        ),
        h(
          'div',
          { className: 'ml-summary' },
          h(
            'div',
            { className: 'ml-summary-head' },
            h('b', {}, '迁移'),
            h('span', { className: 'ml-meta' }, `有语境记录 ${transfer.tracked} 条`),
            h('span', { className: 'ml-meta' }, `跨话题想起 ${transfer.candidates} 条`),
            h('span', { className: 'ml-meta' }, `候选 ${transfer.transferred} 条`),
          ),
          transfer.tracked === 0
            ? h('div', { className: 'ml-meta' }, '还没有迁移痕迹：要等记忆在「不同话题」里被想起来')
            : null,
          ...transfer.top.map((item) =>
            h(
              'div',
              { key: `transfer-${item.id}`, className: 'ml-block' },
              h('div', { className: 'ml-block-text' }, item.text),
              h('div', { className: 'ml-meta' }, `${item.contexts} 个语境｜语境间平均相似度 ${item.spread}（越低越不像同一件事）`),
            ),
          ),
          h('div', { className: 'ml-meta' }, '注意：这只说明「换了话题也会想起它」，不说明它在那件事上改变了判断 —— 后者只能人看。'),
        ),
        h(
          'div',
          { className: 'ml-summary' },
          h(
            'div',
            { className: 'ml-summary-head' },
            h('b', {}, '内化候选'),
            h('span', { className: 'ml-meta' }, `${internalize.count ?? 0} 项`),
          ),
          (internalize.candidates?.length ?? 0) === 0
            ? h('div', { className: 'ml-meta' }, '暂无待内化条目：当同一价值轴取舍反复偏向一侧，或多条硬约束同根因堆积时，这里会给出升格为原理的提案。')
            : null,
          ...(internalize.candidates ?? []).map((item, index) =>
            h(
              'div',
              { key: `intern-${index}`, className: 'ml-block' },
              h('div', { className: 'ml-block-title' }, `${item.label}｜${item.ratio}`),
              h('div', { className: 'ml-block-text' }, item.hint),
            ),
          ),
        ),
        h(
          'div',
          { className: 'ml-summary' },
          h(
            'div',
            { className: 'ml-summary-head' },
            h('b', {}, '自我叙事'),
            h(
              'span',
              { className: 'ml-meta' },
              `${signal.chars} 字 · 历史 ${signal.versions} 版${signal.drift === null ? '' : ` · 与最早版差异 ${(signal.drift * 100).toFixed(0)}%`}`,
            ),
            h('button', { type: 'button', className: 'ml-btn', disabled, onClick: () => load() }, '重算'),
          ),
          // 这一页只管读数。人格（内核 / 原理 / 成长记录）已经搬去「人格」页 ——
          // 数字和内容放两页，是为了让"我变成了什么样"和"我是谁"不互相挤占。
          h('div', { className: 'ml-meta' }, '内核与原理在左侧「人格」页：这里只回答"我变成了什么样"，不回答"我是谁"。'),
          signal.copyOnly
            ? h('div', { className: 'ml-meta', style: { color: '#e9c07a' } }, '版本之间几乎一字未改：这是誊抄，不是成长')
            : null,
        ),
        h(
          'div',
          { className: 'ml-summary' },
          h('div', { className: 'ml-summary-head' }, h('b', {}, '建议')),
          ...report.notes.map((text, index) => h('div', { key: `note-${index}`, className: 'ml-meta' }, `· ${text}`)),
        ),
      );
    }

    //#region 主面板
    const MODES = [
      ['list', t('记忆库')],
      ['history', t('历史')],
      ['summary', t('摘要')],
      ['recall', t('召回')],
      ['growth', t('成长')],
      ['audit', t('流水')],
      ['tune', t('设置')],
    ];
    const LIST_LIMIT = 120;

    /**
     * 摘要面板：第四层过去生成出来却从没被看见过（只有注入在用）。
     * 这里把归纳结果、覆盖了多少条、以及原文指向都摆出来，才好判断"压得对不对"。
     */
    /**
     * 出处与用途：两个页面共用一块。
     *
     * 抽出来的直接原因：0.61.0 在记忆海那边引用了 `showTrace`，可那个函数只活在人格页里，
     * 点开详情就 ReferenceError → 整页白。**同一块 UI 抄两份，迟早一边忘了定义。**
     * 所以这里只有一处实现，谁用谁传 trace 进来。
     */
    function TracePanel({ trace, onClose, style, buttonClass, noteClass }) {
      if (trace === null || trace === undefined) return null;
      const closeButton = buttonClass ?? 'ml-btn';
      const note = noteClass ?? 'ml-trace-note';
      const node = trace.node ?? null;
      const out = Array.isArray(trace.out) ? trace.out : [];
      const inn = Array.isArray(trace.in) ? trace.in : [];
      return h(
        'div',
        { className: 'ml-tracebox', style },
        h(
          'div',
          { className: 'ml-sheet-head' },
          h(
            'span',
            { className: 'ml-sheet-note' },
            node?.kind === 'core' ? '内核改写史' : node?.kind === 'principle' ? '这条原理的出处' : '这条记忆的出处与用途',
          ),
          typeof onClose === 'function'
            ? h(
                'button',
                { type: 'button', className: closeButton, 'data-quiet': 'true', style: { marginLeft: 'auto' }, onClick: onClose },
                '收起',
              )
            : null,
        ),
        node === null
          ? h('div', { className: note }, '这个节点已经不在库里了。')
          : h(
              'div',
              { className: 'ml-trace-row' },
              h('span', { className: 'ml-tag', 'data-state': node.state ?? 'active' }, TRACE_STATE[node.state] ?? '节点'),
              h('span', {}, node.title),
            ),
        ...out.map((row) =>
          h(
            'div',
            { key: `out-${row.id}`, className: 'ml-trace-row' },
            h(
              'span',
              { className: 'ml-tag', 'data-state': row.state ?? 'active' },
              node?.kind === 'principle' ? TRACE_STATE[row.state] ?? row.state : '出处',
            ),
            h('span', {}, row.title),
            node?.kind !== 'principle' && row.state !== 'active'
              ? h('span', { className: 'ml-tag', 'data-state': row.state }, TRACE_STATE[row.state] ?? row.state)
              : null,
            row.reason ? h('span', { className: note }, row.reason) : null,
          ),
        ),
        ...inn.map((row) =>
          h(
            'div',
            { key: `in-${row.id}`, className: 'ml-trace-row' },
            h('span', { className: 'ml-tag', 'data-state': row.state ?? 'active' }, row.edge === 'derived' ? '用上了' : '被引用'),
            h('span', {}, row.title),
            row.state !== 'active'
              ? h('span', { className: 'ml-tag', 'data-state': row.state }, TRACE_STATE[row.state] ?? row.state)
              : null,
          ),
        ),
        out.length === 0 && inn.length === 0
          ? h(
              'div',
              { className: note },
              node?.kind === 'principle'
                ? '这条原理没有挂证据（多半是迁移来的旧叙事）—— 它是结论，不是长出来的。'
                : '没有可追的边。',
            )
          : null,
      );
    }

    function SummaryPane({ summaries, archivedBySummary, onRestoreSummary, onTryRun, tryRun, memories }) {
      if (!Array.isArray(summaries) || summaries.length === 0) {
        return h(
          'div',
          { className: 'ml-empty' },
          '还没有摘要：同一主题重复到一定量（不再等活跃到 1200 条），冗余会被自动归纳到这里。',
        );
      }
      /** 成员还在不在：摘要唯一的价值来源是"能落回原文"，优先使用服务端全库核对结果，避免窗口截断误报断链。 */
      const memberStats = (summary) => {
        const ids = Array.isArray(summary.memberIds) ? summary.memberIds : [];
        if (typeof summary.missingCount === 'number') {
          return { total: ids.length, missing: summary.missingCount };
        }
        const alive = new Set((memories ?? []).map((row) => row.id));
        const missing = ids.filter((id) => !alive.has(id)).length;
        return { total: ids.length, missing };
      };
      return h(
        React.Fragment,
        null,
        tryRun?.text ? h('div', { className: 'ml-summary' }, h('div', { className: 'ml-summary-head' }, h('b', {}, '试跑结果'), h('span', { className: 'ml-gen', 'data-llm': 'true' }, '模型')), h('div', { className: 'ml-summary-text' }, tryRun.text)) : null,
        tryRun?.error ? h('div', { className: 'ml-meta', style: { color: '#f08a72' } }, '试跑失败：' + tryRun.error) : null,
        ...summaries
          /**
           * 不要再 `.reverse()`：服务端 `snapshot()` 已经按 createdAt 倒序给过来（最新在前）。
           * 这里翻一次就变成正序，面板第一屏永远是最旧的那几条 ——
           * 2026-12-02 用户看到"摘要停在 11 月 10 多号"，库里其实每天都有新的，
           * 只是被这句 reverse 挡在了列表最底下。同一个列表两个排序口径，必错。
           */
          .map((summary) =>
            h(
              'div',
              { key: summary.id, className: 'ml-summary' },
              h(
                'div',
                { className: 'ml-summary-head' },
                h('b', {}, summary.topic ?? '主题'),
                h('span', { className: 'ml-meta' }, `覆盖 ${summary.memberCount ?? summary.memberIds?.length ?? 0} 条`),
                h(
                  'span',
                  { className: 'ml-meta', title: '摘要的原文一条都不该丢；这里不是 0 就说明指针断了' },
                  memberStats(summary).missing === 0
                    ? '原文都在'
                    : `${memberStats(summary).missing} 条原文已不在库`,
                ),
                h('span', { className: 'ml-score' }, dateLabel(summary.createdAt)),
                h(
                  'span',
                  {
                    className: 'ml-gen',
                    'data-llm': summary.generator === 'llm' ? 'true' : 'false',
                    title: summary.llmError ? `模型归纳失败：${summary.llmError}` : '',
                  },
                  summary.generator === 'llm' ? '模型' : '抽取',
                ),
              ),
              h('div', { className: 'ml-summary-text' }, summary.text),
              h(
                'div',
                { className: 'ml-tools' },
                archivedBySummary.get(summary.id) === undefined
                  ? null
                  : h('button', {
                      type: 'button',
                      className: 'ml-btn',
                      onClick: () => archivedBySummary.get(summary.id)(),
                    }, `查看原文 ${summary.memberCount ?? ''}`),
                summary.generator === 'llm' || onTryRun === undefined
                  ? null
                  : h('button', {
                      type: 'button',
                      className: 'ml-btn',
                      title: '用模型重写这一条，看看质量（不改库）',
                      onClick: () => onTryRun(summary.id),
                    }, '试跑'),
                onRestoreSummary === undefined
                  ? null
                  : h('button', {
                      type: 'button',
                      className: 'ml-btn',
                      title: '归纳错了就整组回退：恢复成员并删除这条摘要',
                      onClick: () => onRestoreSummary(summary.id),
                    }, '撤销归纳'),
              ),
            ),
          ),
      );
    }

    /**
     * 设置面板：把"调手感"的旋钮摆到界面上。
     * 只显示宿主登记过的可调项（TUNABLE），越界由服务端夹取 —— 面板不做权限外的修改。
     */
    function TunePane({ tunables, tunableText, summarize, busy, onTune }) {
      const entries = Object.entries(tunables ?? {});
      if (entries.length === 0 && Object.keys(tunableText ?? {}).length === 0) return h('div', { className: 'ml-empty' }, '没有可调参数。');
      return h(
        React.Fragment,
        null,
        h(
          'div',
          { className: 'ml-engine', 'data-on': summarize?.enabled === true ? 'true' : 'false' },
          h('b', {}, '摘要引擎'),
          h('span', {}, summarize?.engine ?? '（未知）'),
          summarize?.provider ? h('span', { className: 'ml-score' }, `${summarize.provider} · ${summarize.model}`) : null,
          summarize?.active === true ? h('span', { className: 'ml-score' }, '归纳中…') : null,
          (summarize?.pending ?? 0) > 0 ? h('span', { className: 'ml-score' }, `排队 ${summarize.pending}`) : null,
        ),
        h('div', { className: 'ml-meta', style: { marginTop: 0 } }, '改完立即生效，并写进库（重启后保留）。'),
        ...Object.entries(tunableText ?? {}).map(([key, spec]) =>
          h(
            'label',
            { key, className: 'ml-tune' },
            h('span', { className: 'ml-tune-name' }, spec.label ?? key),
            h('input', {
              key: `${key}:${String(spec.value ?? '')}`,
              className: 'ml-input',
              type: 'text',
              placeholder: '留空=自动发现',
              defaultValue: String(spec.value ?? ''),
              disabled: busy,
              style: { gridColumn: 'span 2', textAlign: 'left' },
              onKeyDown: (event) => {
                if (event.key === 'Enter') onTune(key, event.currentTarget.value);
              },
              onBlur: (event) => {
                const next = event.currentTarget.value.trim();
                if (next !== String(spec.value ?? '')) onTune(key, next);
              },
            }),
          ),
        ),
        ...entries.map(([key, spec]) =>
          h(
            'label',
            { key, className: 'ml-tune' },
            h('span', { className: 'ml-tune-name' }, spec.label ?? key),
            h('input', {
              key: `${key}:${String(spec.value ?? '')}`,
              className: 'ml-input',
              type: 'number',
              min: spec.min,
              max: spec.max,
              step: spec.step ?? 1,
              defaultValue: String(spec.value),
              disabled: busy,
              onKeyDown: (event) => {
                if (event.key === 'Enter') onTune(key, event.currentTarget.value);
              },
              onBlur: (event) => {
                const next = Number.parseFloat(event.currentTarget.value);
                if (Number.isFinite(next) && next !== Number(spec.value)) onTune(key, next);
              },
            }),
            h('span', { className: 'ml-tune-range' }, `${spec.min}–${spec.max}`),
          ),
        ),
      );
    }

    /** 短日期：面板里只需要能分辨早晚。 */
    function dateLabel(epochMs) {
      if (typeof epochMs !== 'number' || !Number.isFinite(epochMs)) return '';
      const date = new Date(epochMs);
      const pad = (value) => String(value).padStart(2, '0');
      return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
    }

    /** 侧栏图标：人格不是星图，是一枚内核外面围着一圈。 */
    function PersonaLoomIcon(props) {
      const size = typeof props?.size === 'number' ? props.size : 16;
      const active = props?.active === true;
      return h(
        'svg',
        { width: size, height: size, viewBox: '0 0 24 24', 'aria-hidden': 'true', fill: 'none' },
        h('circle', { cx: 12, cy: 12, r: 8.4, stroke: 'currentColor', strokeWidth: 0.9, strokeOpacity: active ? 0.6 : 0.32, strokeDasharray: '2 3' }),
        h('circle', { cx: 12, cy: 12, r: 2.6, fill: 'currentColor', opacity: active ? 1 : 0.85 }),
        h('circle', { cx: 12, cy: 12, r: 5, stroke: 'currentColor', strokeWidth: 0.7, strokeOpacity: active ? 0.55 : 0.3 }),
      );
    }

    const OP_LABEL = { core: '写内核', add: '加一条', merge: '合两条', retire: '退一条', evidence: '记证据', dismiss: '搁置提案', restore: '回退' };
    /** 引用链里一个节点的状态：归档与丢失必须分开说，不许都装成"在"。 */
    const TRACE_STATE = { active: '在库里', archived: '已归档', missing: '已不在库里', retired: '已退役', undone: '已回退', live: '生效', locked: '锁定' };
    const TL_KIND = { memory: '记忆', choice: '取舍', principle: '人格', core: '内核' };

    /** 时间轴上的时刻：只要时分。 */
    function hhmm(ts) {
      const value = Number(ts);
      if (!Number.isFinite(value) || value <= 0) return '—';
      const date = new Date(value);
      return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
    }

    /**
     * 人格页：一口气读完"我是谁"。
     *
     * 为什么单开一页、而不是塞进记忆海：记忆海管**记忆**（发生过什么、按需检索），
     * 这一页管**人格**（每轮都付款的那段文本）。两者付费方式不同、被读取的方式也不同，
     * 混在一页里，人就会拿"记得多不多"去衡量"我像不像我"。
     *
     * 为什么这里只能改内核：内核是三观，只有人能改（工具侧没有入口，store 还会再拒一次
     * 非面板来源）。原理的增删走 memory_self 的 add / merge / retire —— 每条都必须带
     * 理由和证据，那是模型的工作，不该由手滑的输入框来完成。
     */
    function PersonaPage(props) {
      const busy = props?.busy === true;
      const [view, setView] = React.useState(null);
      const [error, setError] = React.useState(null);
      const [editing, setEditing] = React.useState(false);
      const [draft, setDraft] = React.useState('');
      const [reason, setReason] = React.useState('');
      const [note, setNote] = React.useState(null);
      const [working, setWorking] = React.useState(false);
      /** 回退理由：写一次，管这一屏所有「回到这一步之前」——理由必填这条规矩不能藏起来 */
      const [undoReason, setUndoReason] = React.useState('');
      /** 引用链：点「出处」才拉一次（纯读）；时间轴按天分组，点某天展开 */
      const [trace, setTrace] = React.useState(null);
      const [timelineDays, setTimelineDays] = React.useState([]);
      const [openDay, setOpenDay] = React.useState(null);
      /**
       * 时间轴默认收着：它占的是页首最贵的位置，而大多数人一进来想看的是内核。
       * 选择记在 localStorage 里，跟「记忆海」那条动效开关一个路子 —— 用户点过一次就别再替他决定。
       */
      const [timelineOpen, setTimelineOpen] = React.useState(() => {
        try {
          return window.localStorage.getItem('memory-loom:timeline') === '1';
        } catch {
          return false;
        }
      });
      const toggleTimeline = React.useCallback(() => {
        setTimelineOpen((current) => {
          const next = !current;
          try {
            window.localStorage.setItem('memory-loom:timeline', next ? '1' : '0');
          } catch {
            /* 隐私模式写不了就不写 */
          }
          return next;
        });
      }, []);
      /** 还没说完：新建一条的草稿、关掉一条的理由；此刻注入默认收起（不重复抄写内核） */
      const [loopDraft, setLoopDraft] = React.useState('');
      const [loopReason, setLoopReason] = React.useState('');
      const [composedOpen, setComposedOpen] = React.useState(false);
      const [retiredOpen, setRetiredOpen] = React.useState(false);
      const panelRef = React.useRef(null);
      const loadedCore = React.useRef(null);
      /** 上一次渲染用的内容签名：没变就不 setState（轮询不能白掉帧） */
      const signatureRef = React.useRef('');

      const load = React.useCallback(async () => {
        try {
          const response = await fetch('/memory-loom/api/self', { cache: 'no-store' });
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          const next = await response.json();
          /**
           * 内容签名：没变就不 setState。
           *
           * 这一页现在会自己轮询（见下面），而每 5 秒无条件 setState 会白掉一帧；
           * 更要紧的是——**写库的不一定是这一页**：模型用 memory_self 加了一条原理，
           * 这一页根本不知道。所以它必须自己去看。
           */
          const signature = [
            next?.core?.text ?? '',
            (next?.principles ?? [])
              .map(
                (row) =>
                  `${row.id}:${row.status}:${row.evidence?.proven ?? 0}/${row.evidence?.broken ?? 0}:${(row.staleEvidence ?? []).length}`,
              )
              .join(','),
            (next?.choices ?? []).map((row) => `${row.axis ?? ''}:${row.aCount}:${row.bCount}`).join(','),
            (next?.oplog ?? []).map((row) => `${row.id}:${row.undone ? 1 : 0}`).join(','),
            (next?.loops?.open ?? []).map((row) => row.id).join(','),
            (next?.loops?.closed ?? []).map((row) => row.id).join(','),
          ].join('|');
          if (signature === signatureRef.current) {
            setError(null);
            return;
          }
          signatureRef.current = signature;
          setView(next);
          setError(null);
          // 外部的内核变了（比如换了库）才覆盖草稿，别吞掉正在输入的字
          const text = next?.core?.text ?? '';
          if (loadedCore.current !== text) {
            loadedCore.current = text;
            setDraft(text);
          }
        } catch (failure) {
          setError(failure instanceof Error ? failure.message : String(failure));
        }
      }, []);

      // 挂载就读一次，之后每 5 秒自己看一眼 —— 写库的常常不是我，是工具那头
      React.useEffect(() => {
        const controller = new AbortController();
        load();
        const timer = setInterval(() => load(), 5000);
        return () => {
          clearInterval(timer);
          controller.abort();
        };
      }, [load]);

      /**
       * 时间轴自己一条轮询（10 秒）：它和 selfView 是两份数据，
       * 塞在一起会让签名互相拖累——一边变了另一边也跟着重画。
       */
      React.useEffect(() => {
        const pull = async () => {
          try {
            const response = await fetch('/memory-loom/api/timeline?days=14', { cache: 'no-store' });
            if (!response.ok) return;
            const data = await response.json();
            setTimelineDays(Array.isArray(data?.days) ? data.days : []);
          } catch {
            /* 时间轴读不到不该影响这一页 */
          }
        };
        pull();
        const timer = setInterval(pull, 10000);
        return () => clearInterval(timer);
      }, []);

      /** 引用链：点「出处」才去拉，纯读，不写库 */
      const showTrace = React.useCallback(async (kind, id) => {        try {
          const response = await fetch(
            `/memory-loom/api/trace?kind=${encodeURIComponent(kind)}&id=${encodeURIComponent(id)}`,
            { cache: 'no-store' },
          );
          if (!response.ok) {
            setTrace({ node: null, out: [], in: [] });
            return;
          }
          setTrace(await response.json());
        } catch {
          setTrace({ node: null, out: [], in: [] });
        }
      }, []);

      // 页面高度兜底：和记忆海同一个理由（宿主 main 槽多为自动高度）
      React.useEffect(() => {
        const apply = () => {
          const node = panelRef.current;
          if (node === null || typeof node.getBoundingClientRect !== 'function') return;
          const rect = node.getBoundingClientRect();
          const available = Math.max(240, Math.round(window.innerHeight - rect.top - 10));
          node.style.setProperty('--ml-page-h', `${available}px`);
        };
        apply();
        const timer = setTimeout(apply, 400);
        window.addEventListener('resize', apply);
        return () => {
          clearTimeout(timer);
          window.removeEventListener('resize', apply);
        };
      }, []);

      const saveCore = async () => {
        setWorking(true);
        setNote(null);
        try {
          const result = await postAction('self', { action: 'core', text: draft, reason });
          if (result?.ok !== true) {
            setNote(result?.error ?? '没有改动');
            return;
          }
          setNote(`内核已更新（${result.chars} 字）`);
          setReason('');
          setEditing(false);
          if (result.view !== undefined) setView(result.view);
          await load();
        } catch (failure) {
          setNote(failure instanceof Error ? failure.message : String(failure));
        } finally {
          setWorking(false);
        }
      };

      const doRestore = async (id) => {
        setWorking(true);
        setNote(null);
        try {
          const result = await postAction('self', { action: 'restore', id, reason: undoReason });
          if (result?.ok !== true) {
            setNote(result?.error ?? '没有改动');
            return;
          }
          setNote(`已回退 ${result.steps} 步`);
          setUndoReason('');
          if (result.view !== undefined) setView(result.view);
          await load();
        } catch (failure) {
          setNote(failure instanceof Error ? failure.message : String(failure));
        } finally {
          setWorking(false);
        }
      };

      if (error !== null) {
        return h(
          'div',
          { className: 'ml-page ml-yang', role: 'region', 'aria-label': '人格', tabIndex: -1 },
          h('div', { className: 'ml-yang-body' }, h('div', { className: 'ml-quiet' }, `读不到人格：${error}`)),
        );
      }
      if (view === null) {
        return h(
          'div',
          { className: 'ml-page ml-yang', role: 'region', 'aria-label': '人格', tabIndex: -1 },
          h('div', { className: 'ml-yang-body' }, h('div', { className: 'ml-quiet' }, '正在读人格…')),
        );
      }

      const budget = view.budget ?? {};
      const core = view.core;
      const composed = view.composed ?? { text: '', chars: 0 };
      const injected = view.injected ?? composed;
      const principles = Array.isArray(view.principles) ? view.principles : [];
      const oplog = Array.isArray(view.oplog) ? view.oplog : [];
      const choices = Array.isArray(view.choices) ? view.choices : [];
      const counts = view.counts ?? { live: 0, retired: 0, adds: 0, merges: 0, retires: 0 };
      const draftChars = Array.from(draft).length;
      const coreMax = budget.coreMax ?? 120;
      const totalMax = budget.totalMax ?? 600;
      const overCore = draftChars > coreMax;
      const disabled = working || busy === true;
      const shownCoreChars = editing ? draftChars : (budget.coreChars ?? 0);
      const ratio = (value, max) => `${Math.min(100, ((Number(value) || 0) / Math.max(1, Number(max) || 1)) * 100)}%`;

      /** 一「张」画册页：左栏安静索引，右栏宽裕正文。props 用来标主体/注脚。 */
      const sheet = (no, name, note, act, props, ...body) =>
        h(
          'div',
          { className: 'ml-sheet', ...(props ?? {}) },
          h(
            'div',
            { className: 'ml-sheet-head' },
            h('div', { className: 'ml-sheet-id' }, h('span', { className: 'ml-sheet-no' }, no), h('span', { className: 'ml-sheet-name' }, name)),
            note === null || note === undefined ? null : h('span', { className: 'ml-sheet-note' }, note),
            act === null || act === undefined ? null : h('span', { className: 'ml-sheet-act' }, act),
          ),
          h('div', { className: 'ml-sheet-body' }, ...body),
        );

      const coreSheet = sheet(
        '01',
        '内核',
        `${shownCoreChars} / ${coreMax} 字`,
        editing
          ? null
          : h(
              'button',
              {
                type: 'button',
                className: 'ml-ybtn',
                'data-quiet': 'true',
                onClick: () => {
                  setEditing(true);
                  setDraft(core?.text ?? '');
                },
              },
              core === null ? '写下' : '修改',
            ),
        { 'data-main': 'true' },
        editing
          ? h(
              React.Fragment,
              null,
              h('textarea', {
                className: 'ml-plain',
                rows: 4,
                style: { minHeight: 84, marginTop: 4 },
                value: draft,
                placeholder: `不超过 ${coreMax} 字：我信什么、不做什么`,
                onChange: (event) => setDraft(event.target.value),
              }),
              overCore ? h('div', { className: 'ml-quiet', style: { color: '#b4462f' } }, `超了 ${draftChars - coreMax} 字：内核要短到背得下来`) : null,
              h('input', {
                className: 'ml-plain',
                style: { marginTop: 8 },
                value: reason,
                placeholder: '这次改了什么（必填，会进成长记录）',
                onChange: (event) => setReason(event.target.value),
              }),
              h(
                'div',
                { style: { display: 'flex', gap: 8, marginTop: 10, alignItems: 'center' } },
                h('button', { type: 'button', className: 'ml-ybtn', disabled: disabled || overCore, onClick: saveCore }, working ? '写入中…' : '落笔'),
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'ml-ybtn',
                    'data-quiet': 'true',
                    onClick: () => {
                      setEditing(false);
                      setDraft(core?.text ?? '');
                      setReason('');
                    },
                  },
                  '不写了',
                ),
              ),
              note === null ? null : h('div', { className: 'ml-quiet', style: { marginTop: 6 } }, note),
            )
          : core === null
            ? h('div', { className: 'ml-core-empty' }, '还空着。这一段是三观与底线：一旦写下，只有你能改，模型连入口都没有。')
            : h('div', { className: 'ml-core-text' }, core.text),
        h('div', { className: 'ml-hair', 'data-over': overCore ? 'true' : 'false' }, h('i', { style: { width: ratio(shownCoreChars, coreMax) } })),
      );

      const composedSheet = sheet(
        '05',
        '注入原文',
        `${injected.chars ?? 0} / ${totalMax} 字`,
        h(
          'button',
          {
            type: 'button',
            className: 'ml-ybtn',
            'data-quiet': 'true',
            onClick: () => setComposedOpen((current) => !current),
          },
          composedOpen ? '收起预览' : '预览原文',
        ),
        { 'data-aside': 'true' },
        h(
          'div',
          { className: 'ml-composed-bar' },
          h('div', { className: 'ml-hair', style: { flex: '1 1 180px' } }, h('i', { style: { width: ratio(injected.chars, totalMax) } })),
          h('span', { className: 'ml-quiet' }, '每轮都在场，平时收起避免与内核重复；点击左侧可逐字核对真正注入的文本。'),
        ),
        composedOpen
          ? h('div', { className: 'ml-note' }, injected.text?.length > 0 ? injected.text : '（空：内核与原理都还没写，这段不会出现在上下文里）')
          : null,
      );

      /**
       * 引用链面板：点「出处」展开，只读。
       * 归档 / 丢失必须分开标出来 —— 把归档的记忆显示成正常，等于谎报出处还在。
       */
      /** 还没说完：用户自己也能补一条、也能关掉（我是补充，不是唯一入口） */
      const submitLoop = async (action, body) => {
        setWorking(true);
        setNote(null);
        try {
          const result = await postAction('loops', { action, ...body });
          if (result?.ok !== true) {
            setNote(result?.error ?? '没有改动');
            return;
          }
          setLoopDraft('');
          setLoopReason('');
          signatureRef.current = '';
          await load();
        } catch (failure) {
          setNote(failure instanceof Error ? failure.message : String(failure));
        } finally {
          setWorking(false);
        }
      };

      /**
       * 出处与用途：内容在 TracePanel 里（一份实现），这里只管开关。
       * 纸色那一页要传自己的按钮/注脚类名 —— 默认那套是深色卡片的，
       * 不传的话「收起」会变成纸面上一个小黑框（就是这样被抓出来的）。
       */
      const traceBox =
        trace === null
          ? null
          : h(TracePanel, { trace, onClose: () => setTrace(null), buttonClass: 'ml-ybtn', noteClass: 'ml-quiet' });

      /** 时间轴：最近十四天，移到页面下半部，不抢内核开场焦点。 */
      const timelineStrip = sheet(
        '06',
        '时间轴',
        timelineOpen ? `${timelineDays.length} 天有记录 · 最近 14 天` : `${timelineDays.length} 天有记录`,
        h(
          'button',
          { type: 'button', className: 'ml-ybtn', 'data-quiet': 'true', onClick: toggleTimeline, title: timelineOpen ? '把时间轴收起来' : '展开看最近十四天' },
          timelineOpen ? '收起' : '展开',
        ),
        { 'data-aside': 'true' },
        timelineOpen === false
          ? h('div', { className: 'ml-quiet' }, '最近 14 天心路与记忆变动按日收拢，展开后点击任意一天查看明细。')
          : timelineDays.length === 0
            ? h('div', { className: 'ml-quiet' }, '最近这些天什么都没发生。')
            : h(
                'div',
                { className: 'ml-strip' },
                ...[...timelineDays].reverse().map((day) =>
                  h(
                    'button',
                    {
                      key: day.day,
                      type: 'button',
                      className: 'ml-day',
                      'data-open': openDay === day.day ? 'true' : 'false',
                      title: `${day.day}｜${day.events.length} 件`,
                      onClick: () => setOpenDay(openDay === day.day ? null : day.day),
                    },
                    h('i', { style: { height: `${Math.min(24, 6 + day.events.length * 3)}px` } }),
                    h('span', {}, String(day.day).slice(5)),
                  ),
                ),
              ),
        timelineOpen === false || openDay === null
          ? null
          : h(
              'div',
              { className: 'ml-timeline' },
              ...((timelineDays.find((day) => day.day === openDay)?.events ?? []).map((event) =>
                h(
                  'div',
                  { key: `${event.kind}-${event.id}`, className: 'ml-tl', 'data-undone': event.undone ? 'true' : 'false' },
                  h('div', { className: 'ml-tl-when' }, `${hhmm(event.ts)} · ${TL_KIND[event.kind] ?? event.kind}`),
                  h('div', { className: 'ml-tl-what' }, event.title),
                ),
              )),
            ),
      );

      /** 还没说完：悬着的线索，每轮注入最多三条 */
      const loopView = view.loops ?? { open: [], closed: [], block: null };
      const loopSheet = sheet(
        '04',
        '还没说完',
        `${loopView.open.length} 条悬着${loopView.block === null ? ' · 不进注入' : ` · 注入 ${[...String(loopView.block.text)].length} 字`}`,
        null,
        { 'data-aside': 'true' },
        loopView.open.length === 0
          ? h('div', { className: 'ml-quiet' }, '没有悬着的事。这一块空着的时候，整块不会出现在上下文里。')
          : null,
        ...loopView.open.map((row) =>
          h(
            'div',
            { key: row.id, className: 'ml-entry' },
            h('span', { className: 'ml-entry-no' }, row.openedBy === 'user' ? '你' : '我'),
            h('span', { className: 'ml-entry-text' }, row.text),
            h(
              'span',
              { className: 'ml-entry-tally' },
              h(
                'button',
                {
                  type: 'button',
                  className: 'ml-ybtn',
                  'data-quiet': 'true',
                  disabled: disabled || String(loopReason ?? '').trim().length === 0,
                  title: String(loopReason ?? '').trim().length === 0 ? '先在下面写一句为什么关' : '关掉它',
                  onClick: () => submitLoop('close', { id: row.id, reason: loopReason }),
                },
                '关掉',
              ),
            ),
          ),
        ),
        h('input', {
          className: 'ml-plain',
          style: { marginTop: 6 },
          value: loopDraft,
          placeholder: '什么没完（≤60 字；你可以自己补一条）',
          onChange: (event) => setLoopDraft(event.target.value),
        }),
        h('input', {
          className: 'ml-plain',
          style: { marginTop: 6 },
          value: loopReason,
          placeholder: '关掉理由（关任何一条都要填）',
          onChange: (event) => setLoopReason(event.target.value),
        }),
        h(
          'div',
          { className: 'ml-sheet-head', style: { marginTop: 10 } },
          h(
            'button',
            {
              type: 'button',
              className: 'ml-ybtn',
              disabled: disabled || String(loopDraft ?? '').trim().length === 0,
              onClick: () => submitLoop('open', { text: loopDraft }),
            },
            '记一条',
          ),
        ),
        loopView.closed.length === 0
          ? null
          : h(
              'div',
              { className: 'ml-quiet', style: { marginTop: 10 } },
              `关掉的 ${loopView.closed.length} 条（理由留着，才分得清"做完了"和"不想了"）：`,
            ),
        ...loopView.closed
          .slice(0, 5)
          .map((row) => h('div', { key: `closed-${row.id}`, className: 'ml-quiet' }, `· ${row.text} — ${row.closeReason ?? ''}`)),
        h('div', { className: 'ml-quiet' }, '上限 3 条、总长 120 字；超了写「还有 N 条」，不静默丢。'),
      );

      const activePrinciples = principles.filter((row) => row.status !== 'retired');
      const retiredPrinciples = principles.filter((row) => row.status === 'retired');
      const renderPrincipleRow = (row, index) =>
        h(
          'div',
          { key: row.id, className: 'ml-entry' },
          h('span', { className: 'ml-entry-no' }, String(index + 1).padStart(2, '0')),
          h(
            'span',
            { className: 'ml-entry-text', 'data-retired': row.status === 'retired' ? 'true' : 'false' },
            row.text,
            row.status !== 'retired' && Array.isArray(row.staleEvidence) && row.staleEvidence.length > 0
              ? h('span', { className: 'ml-tag', 'data-state': 'missing', style: { marginLeft: 6 } }, '证据已变动')
              : row.status !== 'retired' && row.dormant === true
                ? h('span', { className: 'ml-tag', 'data-state': 'dormant', style: { marginLeft: 6 }, title: '已满 21 天尚无事后验证或反例记录' }, '待核验')
                : null,
          ),
          h(
            'span',
            { className: 'ml-entry-tally' },
            h(
              'button',
              {
                type: 'button',
                className: 'ml-ybtn',
                'data-quiet': 'true',
                onClick: () => showTrace('principle', row.id),
              },
              '出处',
            ),
            row.status === 'retired' ? '退役' : `验${row.evidence?.proven ?? 0} 破${row.evidence?.broken ?? 0}`,
          ),
        );

      const principleSheet = sheet(
        '02',
        '原理',
        `${budget.principleCount ?? 0} / ${budget.principleLimit ?? 9} 在生效${retiredPrinciples.length > 0 ? ` · 退役 ${retiredPrinciples.length}` : ''}`,
        null,
        { 'data-aside': 'true' },
        principles.length === 0
          ? h('div', { className: 'ml-quiet' }, '还没有原理。它会从经历里长出来：一次被推翻，一次反复做同样的取舍。')
          : null,
        ...activePrinciples.map((row, index) => renderPrincipleRow(row, index)),
        retiredPrinciples.length === 0
          ? null
          : h(
              'div',
              { style: { marginTop: 4 } },
              h(
                'button',
                {
                  type: 'button',
                  className: 'ml-ybtn',
                  'data-quiet': 'true',
                  onClick: () => setRetiredOpen((current) => !current),
                },
                retiredOpen ? `收起已退役 ${retiredPrinciples.length} 条 ▴` : `已退役 ${retiredPrinciples.length} 条 ▾`,
              ),
              retiredOpen ? h('div', { style: { marginTop: 4 } }, ...retiredPrinciples.map((row, index) => renderPrincipleRow(row, index))) : null,
            ),
        traceBox,
        h('div', { className: 'ml-quiet' }, '增删不在这张纸上：加 / 合 / 退走 memory_self，每次都得带理由和证据 —— 输入框点不出这句话。'),
      );

      const choiceSheet = sheet(
        '03',
        '取舍',
        `${choices.reduce((sum, row) => sum + (row.total ?? 0), 0)} 次 · ${choices.length} 种两难`,
        null,
        { 'data-aside': 'true' },
        choices.length === 0
          ? h('div', { className: 'ml-quiet' }, '还没有取舍记录。性格不是"我是怎样的人"，是"在这种两难里我反复选了哪边"；这一块空着，就说明还只有结论，没有原料。')
          : null,
        ...choices.map((row) => {
          const total = Math.max(1, (row.aCount ?? 0) + (row.bCount ?? 0));
          const dominant = Math.max(row.aCount ?? 0, row.bCount ?? 0);
          const pct = `${Math.round((dominant / total) * 100)}%`;
          return h(
            'div',
            { key: row.axis ? `axis:${row.axis}` : `${row.a}|${row.b}`, className: 'ml-choice-row' },
            h(
              'span',
              { className: 'ml-choice-label' },
              `${row.a} ／ ${row.b}`,
              row.axis
                ? h(
                    'span',
                    {
                      className: 'ml-tag',
                      'data-state': row.inferred ? 'dormant' : undefined,
                      style: { marginLeft: 6 },
                      title: row.inferred ? '由通用双向对立张力推断归拢（非写入时显式标注，未改动原始记录）' : '写入时显式指定的价值轴',
                    },
                    row.inferred ? '推断轴' : '归轴',
                  )
                : null,
            ),
            h('div', { className: 'ml-choice-bar', title: `${dominant} / ${total}` }, h('i', { style: { width: pct } })),
            h(
              'span',
              { className: 'ml-entry-tally' },
              row.aCount === row.bCount
                ? `${row.aCount}:${row.bCount} 持平`
                : `${dominant}:${total - dominant} 偏「${String(row.aCount > row.bCount ? row.a : row.b).slice(0, 7)}」`,
            ),
          );
        }),
        h('div', { className: 'ml-quiet' }, '看分布不看条数：一边倒才算偏好，五五开就是我在这件事上还没有性格。两个选项的先后由代码定序，与我选了哪边无关。'),
      );

      const oplogSheet = sheet(
        '07',
        '成长记录',
        `加 ${counts.adds ?? 0} · 合 ${counts.merges ?? 0} · 退 ${counts.retires ?? 0}`,
        null,
        { 'data-aside': 'true' },
        oplog.length === 0 ? h('div', { className: 'ml-quiet' }, '还没有记录。') : null,
        oplog.length === 0
          ? null
          : h(
              'div',
              { className: 'ml-timeline' },
              ...oplog.map((row) =>
                h(
                  'div',
                  { key: row.id, className: 'ml-tl', 'data-undone': row.undone ? 'true' : 'false' },
                  h(
                    'div',
                    { className: 'ml-tl-when' },
                    `${dateLabel(row.ts)} · ${OP_LABEL[row.op] ?? row.op}${row.undone ? ' · 已回退' : ''}`,
                  ),
                  row.after === null || row.after === undefined
                    ? null
                    : h('div', { className: 'ml-tl-what' }, row.before !== null && row.before !== undefined ? `${row.before} → ${row.after}` : row.after),
                  h('div', { className: 'ml-tl-why' }, row.reason || '（没写理由）'),
                  row.undoable
                    ? h(
                        'button',
                        {
                          type: 'button',
                          className: 'ml-ybtn',
                          'data-quiet': 'true',
                          style: { marginTop: 7 },
                          disabled: disabled || String(undoReason ?? '').trim().length === 0,
                          title:
                            String(undoReason ?? '').trim().length === 0
                              ? '先在下面写回退理由'
                              : '撤掉这一步，以及它之后的所有改动',
                          onClick: () => doRestore(row.id),
                        },
                        '回到这一步之前',
                      )
                    : null,
                ),
              ),
            ),
        oplog.length === 0
          ? null
          : h('input', {
              className: 'ml-plain',
              style: { marginTop: 6 },
              value: undoReason,
              placeholder: '回退理由（必填）：为什么要撤掉那一步',
              onChange: (event) => setUndoReason(event.target.value),
            }),
        note === null ? null : h('div', { className: 'ml-quiet', style: { marginTop: 6 } }, note),
        h('div', { className: 'ml-quiet' }, '只加不减不是成长，是僵化：这条线会告诉你我有没有真的做减法。'),
      );

      return h(
        'div',
        { className: 'ml-page ml-yang', role: 'region', 'aria-label': '人格', tabIndex: -1, ref: panelRef },
        h(
          'div',
          { className: 'ml-yang-head' },
          h('span', { className: 'ml-yang-dot', 'aria-hidden': 'true' }),
          h('span', { className: 'ml-yang-title' }, '人格'),
          h('span', { className: 'ml-yang-sub' }, 'persona'),
          h(
            'span',
            { className: 'ml-yang-stats' },
            h('span', {}, '内核 ', h('b', {}, core === null ? '未定' : `${budget.coreChars ?? 0} 字`)),
            h('span', {}, '原理 ', h('b', {}, String(budget.principleCount ?? 0))),
            h('span', { title: '注入里【还没说完】的条数' }, '悬着 ', h('b', {}, String(loopView.open.length))),
            h('span', {}, '预算 ', h('b', {}, `${injected.chars ?? 0}/${totalMax}`)),
            h('span', { title: '近期的改动方向：只会加，说明还在累积而不是成长' }, '加/合/退 ', h('b', {}, `${counts.adds ?? 0}/${counts.merges ?? 0}/${counts.retires ?? 0}`)),
          ),
          h('button', { type: 'button', className: 'ml-ybtn', 'data-quiet': 'true', onClick: () => load() }, '重读'),
        ),
        h(
          'div',
          { className: 'ml-yang-body' },
          h('div', { className: 'ml-yang-inner' }, coreSheet, principleSheet, choiceSheet, loopSheet, composedSheet, timelineStrip, oplogSheet),
        ),
        h(
          'div',
          { className: 'ml-yang-foot' },
          h('span', {}, '人格 · 每轮付款的那段文本'),
          h('span', {}, `预算 ${budget.totalChars ?? 0} / ${totalMax} 字`),
          h('span', { style: { marginLeft: 'auto' } }, `v${CLIENT_VERSION}`),
        ),
      );
    }

    function MemorySeaPage(props) {
      const [state, setState] = React.useState(null);
      const [error, setError] = React.useState(null);
      const [mode, setMode] = React.useState('list');
      const [selectedId, setSelectedId] = React.useState(null);
      /** 只看某条摘要的原文（从摘要页跳过来） */
      const [summaryFocus, setSummaryFocus] = React.useState(null);
      const [kindFilter, setKindFilter] = React.useState('all');
      /** 默认只看活跃：归档（被归纳/手动归档）不该混在日常视图里 */
      const [statusFilter, setStatusFilter] = React.useState('active');
      const [textFilter, setTextFilter] = React.useState('');
      const [results, setResults] = React.useState(null);
      const [busy, setBusy] = React.useState(false);
      const [stressToken, setStressToken] = React.useState(0);
      const [stressReport, setStressReport] = React.useState(null);
      const [scrubAt, setScrubAt] = React.useState(null);
      /** 星图点选的递增计数：同一颗星再点一次也要重新滚动定位 */
      const [focusTick, setFocusTick] = React.useState(0);
      /** 侧栏列表的滚动位置：只用来决定「回到顶端」露不露头 */
      const [railScroll, setRailScroll] = React.useState(0);
      const railBodyRef = React.useRef(null);
      /** 摘要试跑结果：不写库，只用来看模型产出质量 */
      const [tryRun, setTryRun] = React.useState(null);
      /** 渐进折叠：页头指标、右侧工具条、分类片与磨砂抽屉开关，默认保持呼吸感 */
      const [statsOpen, setStatsOpen] = React.useState(false);
      const [toolsOpen, setToolsOpen] = React.useState(false);
      const [kindsOpen, setKindsOpen] = React.useState(false);
      const [railOpen, setRailOpen] = React.useState(true);
      /** 待确认的导入：选完文件先亮一次「确认覆盖」，按了才真写 */
      const [pendingImport, setPendingImport] = React.useState(null);
      /** 待确认的过程记录整理：先预览条数，再确认归档 */
      const [pendingTidy, setPendingTidy] = React.useState(null);
      /** 待确认的「从未被想起」整理（同一套预览 → 确认） */
      const [pendingUnused, setPendingUnused] = React.useState(null);
      /**
       * 出处与用途：详情里那颗「出处与用途」按钮要的东西。
       *
       * 这个 state 和 `showTrace` 以前**只存在于人格页**，记忆海这边直接引用名字，
       * 点开详情就 ReferenceError → 整页白（0.63.1 修的就是这个）。
       * 现在两页各有一份，UI 走同一个 TracePanel。
       */
      const [trace, setTrace] = React.useState(null);
      const showTrace = React.useCallback(async (kind, id) => {
        try {
          const response = await fetch(
            `/memory-loom/api/trace?kind=${encodeURIComponent(kind)}&id=${encodeURIComponent(id)}`,
            { cache: 'no-store' },
          );
          if (!response.ok) {
            setTrace({ node: null, out: [], in: [] });
            return;
          }
          setTrace(await response.json());
        } catch {
          setTrace({ node: null, out: [], in: [] });
        }
      }, []);
      const importFileRef = React.useRef(null);
      /** 最近一次「回对话」尝试的结果：成功了也显示，方便确认链路通不通 */
      const [closeNote, setCloseNote] = React.useState('');
      const [animate, setAnimate] = React.useState(() => {
        try {
          return window.localStorage.getItem('memory-loom:animate') !== '0';
        } catch {
          return true;
        }
      });
      const toggleAnimate = React.useCallback(() => {
        setAnimate((current) => {
          const next = !current;
          try {
            window.localStorage.setItem('memory-loom:animate', next ? '1' : '0');
          } catch {
            /* 隐私模式写不了就不写 */
          }
          return next;
        });
      }, []);
      const panelRef = React.useRef(null);
      /**
       * 把页面高度钉在可视区里。
       *
       * 宿主 main 槽的高度是 auto 时，`.ml-page{height:100%}` 会退化成 content 高度：
       * 右侧列表一长（记忆一多），整页比窗口还高，底部页脚与时间轴就被挤出屏幕 ——
       * 表现正是"打开时闪一下就没了"（首屏列表还空，所以那一瞬间是可见的）。
       * 这里实测页面顶端到窗口底部的可用高度，写进 --ml-page-h 兜底。
       */
      React.useEffect(() => {
        const apply = () => {
          const node = panelRef.current;
          if (node === null || typeof node.getBoundingClientRect !== 'function') return;
          const rect = node.getBoundingClientRect();
          const available = Math.max(240, Math.round(window.innerHeight - rect.top - 10));
          node.style.setProperty('--ml-page-h', `${available}px`);
        };
        apply();
        const timer = setTimeout(apply, 400);
        window.addEventListener('resize', apply);
        return () => {
          clearTimeout(timer);
          window.removeEventListener('resize', apply);
        };
      }, []);
      /** 行节点：从星图点选时把它滚进视野，不然选中了也看不见 */
      const rowRefs = React.useRef(new Map());
      /** 上一次渲染用的数据签名：内容没变就不 setState，避免每轮轮询白掉一帧。 */
      const stateSignatureRef = React.useRef('');
      /** 正在拖拽星海时延后后台大 JSON 轮询，防止主线程解析卡住旋转帧 */
      const seaDraggingRef = React.useRef(false);

      // 同一个目标再点一次就收起：切换选中条目时同步清掉上一条的引用链面板，防止张冠李戴
      const selectFromChart = React.useCallback((id) => {
        setTrace(null);
        setSelectedId((current) => nextSelection(current, id));
        setMode('list');
      }, []);

      /**
       * 星图点选 = 定位到那一条，**不是**开关切换。
       *
       * 三件事一起做，缺一样就会出现「点了星星没反应」：
       * ① 切回记忆库页（其它页根本没有列表行）；
       * ② 放开会把目标过滤掉的筛选（归档 / 种类 / 文本 / 只看某组原文）；
       * ③ 递增 focusTick，保证"再点同一颗星"也能重新滚过去（只改 selectedId 会被 React 拦掉）。
       */
      const focusFromStar = React.useCallback(
        (id) => {
          const target = (state?.memories ?? []).find((memory) => memory.id === id);
          const next = revealFiltersFor(target, { statusFilter, kindFilter, textFilter, summaryFocus });
          setTrace(null);
          setRailOpen(true);
          setSelectedId(id);
          setMode('list');
          setStatusFilter(next.statusFilter);
          setKindFilter(next.kindFilter);
          if (next.clearText) setTextFilter('');
          if (next.clearSummaryFocus) setSummaryFocus(null);
          setFocusTick((tick) => tick + 1);
        },
        [state?.memories, statusFilter, kindFilter, textFilter, summaryFocus],
      );


      const refresh = React.useCallback(async (signal) => {
        try {
          const next = await loadState(signal);
          // 内容没变就不重渲染：每 5 秒一次的全量 setState 本身就会制造一次掉帧
          const signature = [
            next?.memories?.length ?? 0,
            next?.counts?.active ?? 0,
            next?.counts?.archived ?? 0,
            next?.counts?.constraintsRelaxed ?? 0,
            next?.recallCount ?? 0,
            next?.events?.[0]?.ts ?? 0,
            (next?.health?.layers ?? []).map((layer) => layer.status).join(''),
            (next?.memories ?? []).reduce(
              (sum, memory) =>
                sum +
                (memory.hits ?? 0) +
                (memory.updatedAt ?? 0) +
                String(memory.text ?? '').length +
                String(memory.subject ?? '').length,
              0,
            ),
            (next?.slots ?? []).map((slot) => `${slot.id}:${slot.updatedAt ?? 0}:${String(slot.value ?? '').length}`).join(','),
            (next?.summaries ?? []).map((summary) => `${summary.id}:${summary.generator ?? ''}:${summary.memberCount ?? 0}`).join(','),
            `${next?.summarize?.pending ?? 0}:${next?.summarize?.active ? 1 : 0}`,
            JSON.stringify(next?.cfg ?? {}),
          ].join('|');
          if (signature === stateSignatureRef.current) {
            setError(null);
            return;
          }
          stateSignatureRef.current = signature;
          setState(next);
          setError(null);
        } catch (failure) {
          if (failure?.name === 'AbortError') return;
          setError(failure instanceof Error ? failure.message : String(failure));
        }
      }, []);

      // 页面挂载即开始工作：后台静默轮询拉宽至 12s，且在拖拽中或切出标签页时主动避让，避免大 JSON 解析抢占拖拽帧
      React.useEffect(() => {
        const controller = new AbortController();
        refresh(controller.signal);
        const timer = setInterval(() => {
          if (seaDraggingRef.current || (typeof document !== 'undefined' && document.hidden)) return;
          refresh(controller.signal);
        }, 12000);
        return () => {
          controller.abort();
          clearInterval(timer);
        };
      }, [refresh]);

      React.useEffect(() => {
        const timer = setTimeout(() => panelRef.current?.focus(), 0);
        return () => clearTimeout(timer);
      }, []);

      // 从星图点选 / 换了一条：把那一行（连同就地展开的详情）滚进视野中央
      React.useEffect(() => {
        if (selectedId === null || mode !== 'list') return;
        const node = rowRefs.current.get(selectedId);
        if (node !== undefined && typeof node.scrollIntoView === 'function') {
          node.scrollIntoView({ block: 'center' });
        }
      }, [selectedId, mode, focusTick, statusFilter, kindFilter, textFilter, summaryFocus]);

      // 切页签后同一个滚动容器会保留旧位置：重新读一次，免得短列表上还挂着「回到顶端」
      React.useEffect(() => {
        const node = railBodyRef.current;
        if (node !== null && node !== undefined) setRailScroll(node.scrollTop ?? 0);
      }, [mode]);

      const act = React.useCallback(
        async (kind, id, body) => {
          setBusy(true);
          try {
            if (kind === 'relax') await postAction('relax', { id });
            else if (kind === 'restore') await postAction('restore', { id, ...body });
            else await postAction('forget', { id, ...body });
            await refresh();
          } catch (failure) {
            setError(failure instanceof Error ? failure.message : String(failure));
          } finally {
            setBusy(false);
          }
        },
        [refresh],
      );

      /**
       * 消融：一次只测一条，结果只摆在当前这条的详情里，不进任何读数。
       * 抽样一旦被读成统计量，就又是 used 那个坑 —— 这里连"历史记录"都不留。
       */
      const onAblate = React.useCallback(async (id, question) => {
        const response = await fetch('/memory-loom/api/ablate', {
          method: 'POST',
          cache: 'no-store',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ id, question }),
        });
        const body = await response.json();
        if (body.ok !== true) return { error: body.error ?? '没跑成' };
        if (body.injected === false) return { note: body.note ?? '这一问没有召回它' };
        return body;
      }, []);

      const onTryRun = React.useCallback(async (summaryId) => {
        setBusy(true);
        setTryRun(null);
        try {
          const response = await fetch('/memory-loom/api/summarize', {
            method: 'POST',
            cache: 'no-store',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ summaryId }),
          });
          const body = await response.json();
          setTryRun(body.ok === true ? { text: body.text } : { error: body.error ?? '未知错误' });
        } catch (failure) {
          setTryRun({ error: failure instanceof Error ? failure.message : String(failure) });
        } finally {
          setBusy(false);
        }
      }, []);

      const onTune = React.useCallback(
        async (key, value) => {
          setBusy(true);
          try {
            // 数值项夹取交给服务端；文本项原样提交（空串表示回落到自动发现）
            const raw = typeof value === 'number' ? value : String(value ?? '').trim();
            const field = typeof value === 'number' ? Number.parseFloat(String(value)) : raw;
            if (typeof field === 'number' && !Number.isFinite(field)) return;
            await postAction('tune', { patch: { [key]: field } });
            await refresh();
          } catch (failure) {
            setError(failure instanceof Error ? failure.message : String(failure));
          } finally {
            setBusy(false);
          }
        },
        [refresh],
      );

      const runQuery = React.useCallback(async (query) => {
        setBusy(true);
        try {
          const response = await fetch('/memory-loom/api/search', {
            method: 'POST',
            cache: 'no-store',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ query, limit: 12 }),
          });
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          setResults(await response.json());
        } catch (failure) {
          setError(failure instanceof Error ? failure.message : String(failure));
        } finally {
          setBusy(false);
        }
      }, []);

      const onStressReport = React.useCallback((report) => setStressReport(report), []);

      /**
       * 失败信息的人话版。
       *
       * 404 的真实原因基本只有一个：**宿主还是旧代码** —— 页面刷新只换了 client bundle，
       * 插件的路由要重启 DSH 才注册。不解释这一层，用户只会看到「HTTP 404」，以为插件坏了。
       */
      const describeFailure = React.useCallback(
        (failure) => {
          const message = failure instanceof Error ? failure.message : String(failure);
          const server = state?.serverVersion;
          if (!message.includes('404')) return message;
          if (typeof server === 'string' && server.length > 0) {
            return server === CLIENT_VERSION
              ? `宿主 v${server} 没有这个接口（插件可能没激活）`
              : `宿主 v${server} 比面板 v${CLIENT_VERSION} 旧：重启 DSH 后这个按钮才会生效`;
          }
          return '宿主没有这个接口：重启 DSH 后再试';
        },
        [state?.serverVersion],
      );

      /** 导出整库：拿服务端那份 JSON 直接下载，不走另一套序列化，保证与磁盘同形。 */
      const onExport = React.useCallback(async () => {
        setBusy(true);
        setError(null);
        try {
          const response = await fetch('/memory-loom/api/export', { cache: 'no-store' });
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          const text = await response.text();
          const stamp = new Date().toISOString().slice(0, 10);
          const url = URL.createObjectURL(new Blob([text], { type: 'application/json;charset=utf-8' }));
          const anchor = document.createElement('a');
          anchor.href = url;
          anchor.download = `memory-loom-store-${stamp}.json`;
          document.body.appendChild(anchor);
          anchor.click();
          anchor.remove();
          URL.revokeObjectURL(url);
        } catch (failure) {
          setError(describeFailure(failure));
        } finally {
          setBusy(false);
        }
      }, [describeFailure]);

      /** 选中文件：先读进内存等确认（导入是整体替换，不能点一下就干）。 */
      const onImportFile = React.useCallback(async (event) => {
        const file = event?.target?.files?.[0];
        if (event?.target !== undefined) event.target.value = '';
        if (file === undefined || file === null) return;
        try {
          const text = await file.text();
          setPendingImport({ name: file.name ?? '记忆库.json', size: text.length, text });
          setError(null);
        } catch (failure) {
          setError(describeFailure(failure));
        }
      }, [describeFailure]);

      const confirmImport = React.useCallback(async () => {
        if (pendingImport === null) return;
        setBusy(true);
        try {
          const result = await postAction('import', { json: pendingImport.text });
          if (result?.ok !== true) throw new Error(result?.error ?? '导入失败');
          setPendingImport(null);
          await refresh();
        } catch (failure) {
          setError(describeFailure(failure));
        } finally {
          setBusy(false);
        }
      }, [pendingImport, refresh, describeFailure]);

      /** 过程记录整理：先只预览（不改库），有候选才亮确认按钮。 */
      const onTidyPreview = React.useCallback(async () => {
        setBusy(true);
        setError(null);
        try {
          const result = await postAction('tidy', { apply: false });
          if (result?.count === 0) {
            setPendingTidy(null);
            setCloseNote('没有需要整理的过程记录');
          } else {
            setPendingTidy({ count: result.count, preview: result.preview ?? [] });
          }
        } catch (failure) {
          setError(describeFailure(failure));
        } finally {
          setBusy(false);
        }
      }, [describeFailure]);

      const confirmTidy = React.useCallback(async () => {
        setBusy(true);
        try {
          const result = await postAction('tidy', { apply: true });
          if (result?.ok !== true) throw new Error(result?.error ?? '整理失败');
          setPendingTidy(null);
          setCloseNote(`已归档 ${result.archived ?? result.count} 条过程记录（可单条恢复）`);
          await refresh();
        } catch (failure) {
          setError(describeFailure(failure));
        } finally {
          setBusy(false);
        }
      }, [refresh, describeFailure]);

      /**
       * 「从未被想起」整理：同一套两步。
       *
       * 为什么只出候选、不自动清：`hits` 是曝光信号不是价值信号 ——
       * 一条从没被召回的记忆可能是"写得很好、只是还没遇到对的问题"。
       * 判错的代价是丢掉一条有用的结论，判对的收益只是省一点上下文。
       */
      const onTidyUnusedPreview = React.useCallback(async () => {
        setBusy(true);
        setError(null);
        try {
          const result = await postAction('tidy-unused', { apply: false });
          if (result?.count === 0) {
            setPendingUnused(null);
            // 只说"0 条"等于点了没反应。必须说清：有几条从没被想起、最早的几天后到期
            const stats = result?.stats ?? {};
            const never = stats.never ?? 0;
            setCloseNote(
              never === 0
                ? '没有从未被想起的条目'
                : `现在可清 0 条：有 ${never} 条从未被想起，最早还要 ${stats.soonestInDays ?? '—'} 天到期（fact/self 满 7 天、world 满 30 天）`,
            );
          } else {
            setPendingUnused({ count: result.count, preview: result.preview ?? [] });
          }
        } catch (failure) {
          setError(describeFailure(failure));
        } finally {
          setBusy(false);
        }
      }, [describeFailure]);

      const confirmTidyUnused = React.useCallback(async () => {
        setBusy(true);
        try {
          const result = await postAction('tidy-unused', { apply: true });
          if (result?.ok !== true) throw new Error(result?.error ?? '整理失败');
          setPendingUnused(null);
          setCloseNote(`已归档 ${result.archived ?? result.count} 条从未被想起的记忆（可单条恢复）`);
          await refresh();
        } catch (failure) {
          setError(describeFailure(failure));
        } finally {
          setBusy(false);
        }
      }, [refresh, describeFailure]);

      const counts = state?.counts ?? {};
      const active = counts.active ?? 0;
      const memories = state?.memories ?? [];
      // 宿主版本与面板版本不一致 = 插件路由还是旧的（页面刷新不会重挂服务端）
      const staleServer = typeof state?.serverVersion === 'string' && state.serverVersion !== CLIENT_VERSION;
      // 数据签名：除增删与命中外，槽位改值、约束解除、补写主体也必须触发星图与排序表刷新
      const dataKey = React.useMemo(() => {
        const list = state?.memories ?? [];
        let hits = 0;
        let last = 0;
        let updated = 0;
        let archived = 0;
        let relaxed = 0;
        let textHash = 0;
        for (const memory of list) {
          hits += memory.hits ?? 0;
          last = Math.max(last, memory.createdAt ?? 0);
          updated = Math.max(updated, memory.updatedAt ?? 0);
          if (memory.status === 'archived') archived += 1;
          if (memory.relaxedAt != null) relaxed += 1;
          textHash = (textHash * 31 + hash32(`${memory.text ?? ''}|${memory.subject ?? ''}`)) | 0;
        }
        return `${list.length}:${hits}:${last}:${updated}:${archived}:${relaxed}:${textHash}`;
      }, [state]);
      const ordered = React.useMemo(
        () => [...memories].sort((left, right) => (left.createdAt ?? 0) - (right.createdAt ?? 0)),
        [dataKey],
      );
      const focusIds = React.useMemo(() => {
        const hits = state?.recall?.hits ?? [];
        return new Set(hits.filter((hit) => typeof hit.id === 'string').map((hit) => hit.id));
      }, [state?.recall]);
      const baseForKinds = memories.filter((memory) => {
        if (statusFilter === 'active' && memory.status !== 'active') return false;
        if (statusFilter === 'archived' && memory.status === 'active') return false;
        if (summaryFocus !== null && memory.summarizedBy !== summaryFocus) return false;
        if (textFilter.trim().length > 0 && !memory.text.includes(textFilter.trim())) return false;
        return true;
      });
      const filtered = baseForKinds.filter((memory) => kindFilter === 'all' || memory.kind === kindFilter);

      /** 摘要 → 跳到记忆库只看这组原文 */
      const archivedBySummary = new Map(
        (state?.summaries ?? []).map((summary) => [
          summary.id,
          () => {
            setSummaryFocus(summary.id);
            setMode('list');
          },
        ]),
      );

      const railBody =
        mode === 'tune'
          ? h(TunePane, { tunables: state?.tunables, tunableText: state?.tunableText, summarize: state?.summarize, busy, onTune })
          : mode === 'history'
          ? h(HistoryPane, { memories, scrubAt, onScrub: setScrubAt, onPick: focusFromStar })
          : mode === 'summary'
          ? h(SummaryPane, { summaries: state?.summaries, archivedBySummary, memories: state?.memories, onRestoreSummary: (summaryId) => act('restore', '', { summaryId }), onTryRun, tryRun })
          : mode === 'recall'
          ? h(RecallPane, { recall: state?.recall ?? null, recallCount: state?.recallCount ?? 0, usedTotal: state?.counts?.usedTotal ?? 0, onQuery: runQuery, results, busy })
          : mode === 'growth'
          ? h(GrowthPane, { busy })
          : mode === 'audit'
            ? h(AuditPane, { events: state?.events, meta: state?.meta })
            : h(
                React.Fragment,
                null,
                h('input', {
                  className: 'ml-input',
                  placeholder: t('按文本过滤'),
                  value: textFilter,
                  onChange: (event) => setTextFilter(event.target.value),
                }),
                summaryFocus === null
                  ? null
                  : h(
                      'div',
                      { className: 'ml-chips' },
                      h('button', {
                        type: 'button',
                        className: 'ml-chip',
                        'data-active': 'true',
                        onClick: () => setSummaryFocus(null),
                      }, `只看这组原文 ×`),
                    ),
                h(
                  'div',
                  { className: 'ml-chips' },
                  ...['active', 'archived', 'all'].map((key) => {
                    const label = key === 'active' ? t('活跃') : key === 'archived' ? t('已归档') : t('全部');
                    const count = memories.filter((memory) =>
                      key === 'all' ? true : key === 'active' ? memory.status === 'active' : memory.status !== 'active',
                    ).length;
                    return h(
                      'button',
                      {
                        type: 'button',
                        key,
                        className: 'ml-chip',
                        'data-active': statusFilter === key ? 'true' : 'false',
                        onClick: () => setStatusFilter(key),
                      },
                      `${label} ${count}`,
                    );
                  }),
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'ml-chip',
                      'data-active': kindsOpen || kindFilter !== 'all' ? 'true' : 'false',
                      style: { marginLeft: 'auto' },
                      onClick: () => setKindsOpen((current) => !current),
                    },
                    kindFilter === 'all' ? (kindsOpen ? '分类 ▴' : '分类 ▾') : `${KIND_LABEL[kindFilter]} ▾`,
                  ),
                ),
                kindsOpen || kindFilter !== 'all'
                  ? h(
                      'div',
                      { className: 'ml-chips' },
                      h('button', { type: 'button', className: 'ml-chip', 'data-active': kindFilter === 'all' ? 'true' : 'false', onClick: () => setKindFilter('all') }, `${t('全部')} ${baseForKinds.length}`),
                      ...KINDS.map((kind) =>
                        h(
                          'button',
                          { type: 'button', key: kind, className: 'ml-chip', 'data-active': kindFilter === kind ? 'true' : 'false', onClick: () => setKindFilter(kind) },
                          `${KIND_LABEL[kind]} ${baseForKinds.filter((memory) => memory.kind === kind).length}`,
                        ),
                      ),
                    )
                  : null,
                ...(filtered.length === 0
                  ? [h('div', { className: 'ml-empty', key: 'none' }, memories.length === 0 ? t('还没有记忆') : t('没有匹配'))]
                  : (() => {
                      // 超过前 LIST_LIMIT 条的星被点中时，自动把该条提到列表首位，确保任何一颗星都能跳转并就地展开详情
                      const visibleRows = filtered.slice(0, LIST_LIMIT);
                      if (selectedId !== null && !visibleRows.some((item) => item.id === selectedId)) {
                        const picked = filtered.find((item) => item.id === selectedId);
                        if (picked !== undefined) visibleRows.unshift(picked);
                      }
                      return visibleRows;
                    })().map((memory) =>
                      h(
                        'div',
                        {
                          key: memory.id,
                          ref: (node) => {
                            if (node === null) rowRefs.current.delete(memory.id);
                            else rowRefs.current.set(memory.id, node);
                          },
                        },
                        h(MemoryRow, { memory, ordered, selected: memory.id === selectedId, onSelect: selectFromChart }),
                        // 详情就地展开在这一条下面 —— 列表长了也不用滚回顶部
                        memory.id === selectedId
                          ? h(
                              'div',
                              {},
                              h(Detail, { memory, ordered, halfLifeDays: state?.cfg?.halfLifeDays ?? 30, busy, onAction: act, onTrace: showTrace, onAblate }),
                              // 出处与用途就地贴在详情下面，和人格页共用同一块渲染
                              h(TracePanel, { trace, onClose: () => setTrace(null) }),
                            )
                          : null,
                      ),
                    )),
                (() => {
                  /**
                   * 这两个数以前是一个：`共 ${filtered.length}` —— 而那是**窗口**长度，
                   * 全库 653 行时窗口只有 400，人就会以为"库就 400 条、而且不长了"。
                   * 截断可以，但不能不说。
                   */
                  const totals = state?.totals ?? null;
                  const parts = [];
                  if (filtered.length > LIST_LIMIT) parts.push(`只显示前 ${LIST_LIMIT} 条（当前筛选 ${filtered.length} 条）`);
                  if (totals !== null && totals.truncated === true) {
                    parts.push(`面板窗口 ${totals.shown} / 全库 ${totals.all} 条：更早的 ${totals.all - totals.shown} 条没有载入`);
                  } else if (totals !== null) {
                    parts.push(`全库 ${totals.all} 条（${totals.memories} 条记忆 + ${totals.slots} 个槽位）`);
                  }
                  return parts.length === 0
                    ? null
                    : h('div', { className: 'ml-meta', style: { justifyContent: 'center' } }, parts.join('　·　'));
                })(),
              );

      return h(
        'div',
        { className: 'ml-page', role: 'region', 'aria-label': '记忆海', tabIndex: -1, ref: panelRef },
        h(
          'div',
          { className: 'ml-head' },
                    h(
                      'span',
                      { className: 'ml-head-mark' },
                      h(
                        'svg',
                        { width: 18, height: 18, viewBox: '0 0 24 24', 'aria-hidden': 'true' },
                        h('circle', { cx: 6, cy: 17, r: 1.7, fill: `rgb(${KIND_COLOR.episode.join(',')})` }),
                        h('circle', { cx: 12, cy: 7.5, r: 2, fill: `rgb(${KIND_COLOR.fact.join(',')})` }),
                        h('circle', { cx: 18.5, cy: 14, r: 1.6, fill: `rgb(${KIND_COLOR.world.join(',')})` }),
                        h('path', { d: 'M6 17 L12 7.5 L18.5 14', fill: 'none', stroke: 'rgba(140,180,240,.5)', strokeWidth: 0.9, strokeDasharray: '2 3' }),
                      ),
                    ),
                    h('span', { className: 'ml-title' }, '记忆海'),
                    h(
                      'span',
                      { className: 'ml-stats' },
                      h(
                        'span',
                        {
                          className: 'ml-stat-pill',
                          title:
                            (counts.slots ?? 0) > 0
                              ? `活跃记忆 ${active} 条，另含覆盖式状态槽位 ${counts.slots} 个（列表「活跃」芯片合计 ${active + (counts.slots ?? 0)}）`
                              : '活跃记忆条数',
                        },
                        h('b', {}, String(active)),
                        (counts.slots ?? 0) > 0 ? ` 在册 · +${counts.slots} 槽` : ' 在册',
                      ),
                      h(
                        'span',
                        {
                          className: 'ml-stat-pill',
                          title:
                            `可删 ${counts.archivedTrimmable ?? 0} 条 / 线 ${counts.archiveCap ?? 0}` +
                            `；另有 ${counts.archivedProtected ?? 0} 条是摘要原文，永不删`,
                        },
                        '归档 ',
                        h('b', {}, String(counts.archived ?? 0)),
                      ),
                      h('span', { className: 'ml-stat-pill' }, '召回 ', h('b', {}, String(state?.recallCount ?? 0))),
                      h(
                        'button',
                        {
                          type: 'button',
                          className: 'ml-stat-more',
                          'aria-expanded': statsOpen,
                          onClick: () => setStatsOpen((current) => !current),
                          title: '展开完整治理与观测指标',
                        },
                        statsOpen ? '指标 ▴' : '指标 ▾',
                      ),
                      stressReport === null ? null : h('span', { style: { color: '#b8862c' } }, `自检 ${stressReport.count}星 ${stressReport.fps}fps`),
                      error === null ? null : h('span', { style: { color: '#c85a44' } }, `· ${error}`),
                    ),
                    statsOpen
                      ? h(
                          'div',
                          { className: 'ml-stat-drawer' },
                          counts.archivedTrimmable === undefined
                            ? null
                            : h('span', {}, '可删 ', h('b', {}, `${counts.archivedTrimmable}/${counts.archiveCap}`), `（保护 ${counts.archivedProtected ?? 0}）`),
                          h('span', {}, '关系 ', h('b', {}, String(state?.graph?.edges ?? 0))),
                          h('span', { title: '被用上的次数（不是被注入的次数）；口径见 used-report：a 未接线则为 null 而非 0' }, '用上 ', h('b', {}, String(counts.usedTotal ?? 0))),
                          h('span', { title: '因果引用：被后续活跃结论（sources）或生效原理（bornFrom）立为证据的次数' }, '引证 ', h('b', {}, String(counts.citationsTotal ?? 0))),
                          h('span', { title: '被改写的次数：被推翻、被解除、或被形状相近的新条目撞上 —— 它记的是"这条不够用"' }, '改写 ', h('b', {}, String(counts.revisedTotal ?? 0))),
                          h('span', { title: '自我叙事的历史版本数（0 说明还没写过第一版）' }, '叙事 ', h('b', {}, String(counts.narrativeVersions ?? 0)), ' 版'),
                        )
                      : null,
                  ),
                  h(
                    'div',
                    { className: 'ml-main', 'data-rail-open': railOpen ? 'true' : 'false' },
                    h(MemorySea, {
                      memories: ordered,
                      recallEdges: state?.edges ?? [],
                      dataKey,
                      selectedId,
                      onSelect: focusFromStar,
                      stressToken,
                      onStressReport,
                      animate,
                      scrubAt,
                      onScrub: setScrubAt,
                      focusIds,
                      railOpen,
                      draggingRef: seaDraggingRef,
                    }),
                    railOpen
                      ? null
                      : h(
                          'button',
                          {
                            type: 'button',
                            className: 'ml-rail-reopen',
                            onClick: () => setRailOpen(true),
                            title: '展开右侧记忆抽屉',
                          },
                          '展开抽屉 ◂',
                        ),
                    h(
                      'div',
                      { className: 'ml-rail' },
                      h(
                        'div',
                        { className: 'ml-rail-head' },
                        h(
                          'div',
                          { className: 'ml-seg', role: 'tablist' },
                          ...MODES.map(([key, label]) =>
                            h(
                              'button',
                              {
                                key,
                                type: 'button',
                                role: 'tab',
                                'data-active': mode === key ? 'true' : 'false',
                                'aria-selected': mode === key,
                                onClick: () => setMode(key),
                              },
                              label,
                            ),
                          ),
                        ),
                        h(
                          'div',
                          { className: 'ml-rail-bar' },
                          h(Lamps, {
                            layers: state?.health?.layers,
                            right: h(
                              React.Fragment,
                              null,
                              h(
                                'button',
                                {
                                  type: 'button',
                                  className: 'ml-btn',
                                  'data-warn': pendingTidy !== null || pendingUnused !== null || pendingImport !== null ? 'true' : 'false',
                                  onClick: () => setToolsOpen((current) => !current),
                                  title: '展开库维护工具（导出 / 导入 / 整理 / 动效 / 自检）',
                                },
                                toolsOpen ? '工具 ▴' : '工具 ▾',
                              ),
                              h('button', { type: 'button', className: 'ml-btn', onClick: () => refresh(), title: t('刷新') }, t('刷新')),
                              h('button', { type: 'button', className: 'ml-btn', onClick: () => setRailOpen(false), title: '收起抽屉进入全景星仪' }, '▸'),
                            ),
                          }),
                        ),
                        toolsOpen || pendingTidy !== null || pendingUnused !== null || pendingImport !== null
                          ? h(
                              'div',
                              { className: 'ml-tools' },
                              h('button', { type: 'button', className: 'ml-btn', onClick: toggleAnimate, title: '星海动效开关' }, `${t('动效')} ${animate ? t('开') : t('关')}`),
                              h('button', { type: 'button', className: 'ml-btn', onClick: () => setStressToken((token) => token + 1) }, t('压力自检')),
                              h('button', { type: 'button', className: 'ml-btn', onClick: onExport, disabled: busy, title: '把整库导出成 JSON（与磁盘同形，可直接当备份）' }, t('导出')),
                              pendingTidy === null
                                ? h('button', { type: 'button', className: 'ml-btn', onClick: onTidyPreview, disabled: busy, title: '把「v0.30.1 修了什么」这类开发过程记录批量归档（可恢复）' }, t('整理'))
                                : h(
                                    'button',
                                    {
                                      type: 'button',
                                      className: 'ml-btn',
                                      'data-warn': 'true',
                                      disabled: busy,
                                      onClick: confirmTidy,
                                      title: '只归档、不删除：归档后能单条恢复',
                                    },
                                    UI_LOCALE === 'en' ? `Archive ${pendingTidy.count}` : `确认归档 ${pendingTidy.count} 条`,
                                  ),
                              pendingUnused === null
                                ? h('button', { type: 'button', className: 'ml-btn', onClick: onTidyUnusedPreview, disabled: busy, title: '把满期仍零召回的条目批量归档（fact 满 7 天 / self 满 21 天 / world 满 30 天，可单条恢复）' }, '清死重')
                                : h(
                                    'button',
                                    {
                                      type: 'button',
                                      className: 'ml-btn',
                                      'data-warn': 'true',
                                      disabled: busy,
                                      onClick: confirmTidyUnused,
                                      title: '只归档、不删除：归档后能单条恢复',
                                    },
                                    `确认归档 ${pendingUnused.count} 条`,
                                  ),
                              pendingImport === null
                                ? h('button', { type: 'button', className: 'ml-btn', onClick: () => importFileRef.current?.click(), disabled: busy, title: '从一份导出的 JSON 恢复整库（写之前会自动备份）' }, t('导入'))
                                : h(
                                    'button',
                                    {
                                      type: 'button',
                                      className: 'ml-btn',
                                      'data-warn': 'true',
                                      disabled: busy,
                                      onClick: confirmImport,
                                      title: '整体替换当前记忆库（已自动备份一份）',
                                    },
                                    UI_LOCALE === 'en'
                                      ? `Overwrite ${Math.max(1, Math.round(pendingImport.size / 1024))}KB`
                                      : `确认覆盖 ${Math.max(1, Math.round(pendingImport.size / 1024))}KB`,
                                  ),
                            )
                          : null,
                        h('input', {
                          ref: importFileRef,
                          type: 'file',
                          accept: 'application/json,.json',
                          style: { display: 'none' },
                          onChange: onImportFile,
                        }),
                      ),
                      h(
                        'div',
                        {
                          className: 'ml-rail-body',
                          ref: railBodyRef,
                          // 只记位置用来决定按钮露不露头；真正的滚动由浏览器做，不拦事件
                          onScroll: (event) => setRailScroll(event.currentTarget.scrollTop),
                        },
                        railBody,
                      ),
                      shouldShowTop(railScroll)
                        ? h(
                            'button',
                            {
                              type: 'button',
                              className: 'ml-top',
                              title: t('回到顶部'),
                              onClick: () => {
                                const node = railBodyRef.current;
                                if (node === null) return;
                                if (typeof node.scrollTo === 'function') node.scrollTo({ top: 0, behavior: 'smooth' });
                                else node.scrollTop = 0;
                                setRailScroll(0);
                              },
                            },
                            `↑ ${t('回到顶部')}`,
                          )
                        : null,
                    ),
                  ),
                  h(
                    'div',
                    { className: 'ml-foot' },
                    h('span', {}, `${active}/${state?.cfg?.maxActiveMemories ?? 0}`),
                    h('span', {}, `${t('查重')} ${state?.cfg?.dedupeThreshold ?? '-'}`),
                    h('span', {}, `${t('召回')} ${state?.cfg?.recallThreshold ?? '-'}`),
                    h('span', {}, `${t('半衰')} ${state?.cfg?.halfLifeDays ?? '-'}d`),
                    staleServer ? h('b', { style: { color: '#c2701f' } }, `宿主 v${state.serverVersion} ≠ 面板 v${CLIENT_VERSION}：刷新页面或重启 DSH`) : null,
                    closeNote === '' ? null : h('b', { style: { color: '#c2701f' } }, closeNote),
                    h('span', { style: { marginLeft: 'auto' } }, `v${CLIENT_VERSION} · store.json`),
                  ),
      );
    }
    //#endregion

    /**
     * 错误边界：**白屏本身就是缺陷**。
     *
     * 一次渲染异常会把整页卸掉，用户看到的是一片白，而且什么线索都没留下。
     * 这里接住它：把错误写进 /api/diag（服务端落 client-diag.log），页面就地显示原因。
     * 没有这一层，排查只能靠猜 —— 而我们刚吃过一次"看着有、其实不动"的亏。
     */
    class PaneBoundary extends React.Component {
      constructor(props) {
        super(props);
        this.state = { error: null };
      }

      static getDerivedStateFromError(error) {
        return { error };
      }

      componentDidCatch(error, info) {
        try {
          fetch('/memory-loom/api/diag', {
            method: 'POST',
            cache: 'no-store',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              kind: 'render-error',
              where: String(this.props?.where ?? ''),
              version: CLIENT_VERSION,
              message: String(error?.message ?? error),
              stack: String(error?.stack ?? '').slice(0, 2000),
              componentStack: String(info?.componentStack ?? '').slice(0, 2000),
              at: Date.now(),
            }),
          });
        } catch {
          /* 报不上去也不能再炸一次 */
        }
      }

      render() {
        if (this.state.error === null) return this.props?.children ?? null;
        const message = String(this.state.error?.message ?? this.state.error);
        return h(
          'div',
          { className: 'ml-page', role: 'region', 'aria-label': '出错了' },
          h('div', { className: 'ml-empty' }, `这一页炸了：${message}`),
          h('div', { className: 'ml-meta' }, '错误已写进 client-diag.log，可以去那儿看堆栈。'),
          h(
            'button',
            { type: 'button', className: 'ml-btn', style: { marginTop: 8 }, onClick: () => this.setState({ error: null }) },
            '再试一次',
          ),
        );
      }
    }

    /** 把一整页包进错误边界；包一层壳而不是改每个页面。 */
    function withBoundary(Inner, where) {
      function BoundedPage(props) {
        return h(PaneBoundary, { where }, h(Inner, props));
      }
      BoundedPage.displayName = `Bounded(${where})`;
      return BoundedPage;
    }


    const inject = ['slots'];

    const PANEL_ID = 'memory-loom';
    const PERSONA_ID = 'memory-loom-persona';

    function apply(ctx) {
      // 页面本体：main 是 keyed 槽，侧栏点它时宿主就切到这一页。
      // 外面包一层错误边界：渲染炸了要能看见原因，而不是整页白掉。
      ctx.slots.inject('main', () =>
        ctx.slots.register({ name: 'main', key: PANEL_ID }, withBoundary(MemorySeaPage, '记忆海')),
      );
      // 「人格」是和记忆海并列的另一页：记忆管"发生过什么"，人格管"我是谁"。
      ctx.slots.inject('main', () =>
        ctx.slots.register({ name: 'main', key: PERSONA_ID }, withBoundary(PersonaPage, '人格')),
      );
      // 入口：侧栏导航栏（宿主自己枚举 sidebar.panellist 生成列表，插件/自动化任务都在这一列）
      ctx.slots.inject('sidebar.panellist', () =>
        ctx.slots.register(
          { name: 'sidebar.panellist', id: PANEL_ID, order: 6, label: t('记忆海') },
          MemoryLoomIcon,
        ),
      );
      ctx.slots.inject('sidebar.panellist', () =>
        ctx.slots.register(
          { name: 'sidebar.panellist', id: PERSONA_ID, order: 7, label: t('人格') },
          PersonaLoomIcon,
        ),
      );
    }

    exports.apply = apply;
    exports.inject = inject;
    exports.__internals = {
      // 详情与行：白屏这类问题要能离线重放，所以把组件本身也导出来
      Detail,
      MemoryRow,
      // 页面本体（注册时外面还包了一层错误边界，测试直接渲染这里）
      MemorySeaPage,
      PersonaPage,
      PaneBoundary,
      layoutSea,
      separatePoints,
      buildEdges,
      buildRecallEdges,
      controlPoint,
      addCohesion,
      fitDistance,
      buildGuides,
      paintGuides,
      paintClusterHalos,
      projectPoint,
      projectAll,
      clampCamera,
      stepOrbit,
      toneOf,
      breathOf,
      breathAt,
      pulseFor,
      breathAmplitude,
      seaStarFrame,
      seaOrbFrame,
      planBloom,
      softGlowSprite,
      cloudSprite,
      clusterCloudPlan,
      paintClusterClouds,
      supersedeNote,
      paintEdges,
      paintPoints,
      paintLabels,
      pickLabelCandidates,
      labelBudget,
      keywordsOf,
      hash32,
      asScrubTime,
      nextSelection,
      clampNumber,
      setPanelOpen,
      getPanelOpen,
      easePresence,
      paintDeepSpace,
      HistoryPane,
      pointSprite,
      dotSprite,
      nearestSizeStep,
      POINT_SIZE_STEPS,
      CAM_DEFAULT,
      CAM_LIMITS,
      FOCAL,
      KIND_COLOR,
      KIND_LABEL,
      // 交互判据：点击手势与"点星要看哪一行"的过滤放开规则，都是纯函数，可以离线盯
      isClickGesture,
      revealFiltersFor,
      shouldShowTop,
      // 语言：字典与判定都导出，测试可以不依赖浏览器就盯住「英文环境翻成什么、缺词怎么办」
      EN_TEXT,
      detectLocale,
      translateWith,
      UI_LOCALE,
    };
    return module.exports;
  },
});
