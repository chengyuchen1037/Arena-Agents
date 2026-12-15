/* Arena-Agents - the guidance for a first-time user (v0.15).
 *
 * Four things, all of them on top of what the page already has (nothing here talks to the server):
 *
 *   1. 开局准备 (`#prep-panel`): while a game has not started, the feed shows what is still missing before "开始" works - a model
 *      service (Provider), the model bindings, the players' core, their initialization - each with the server's own sentence and a
 *      button that goes to the place that fixes it.  The list is the start check (`session.bots.ready.problems`, contract §13.7)
 *      plus the providers the page has loaded: nothing is decided here that the server does not decide again on "开始".
 *   2. 模型设置: the Provider dialog and the bindings dialog are the two tabs of one thing (the tabs themselves are wired in
 *      providers.js); `openModelSettings(tab)` opens one of them from the list.
 *   3. 界面讲解: a short tour that points at the parts of the page one after another (`Guide.startTour()`).
 *   4. 名词解释: `[data-help="term"]` buttons open a small note; the help dialog (`#help-modal`) lists all of them.
 *
 * `prepModel` / `tourSteps` / `GLOSSARY` are pure (no DOM): the tests call them directly.
 */
(function (root) {
  "use strict";

  const COLLAPSED_KEY = "arena_prep_collapsed_v1";
  const TOUR_SEEN_KEY = "arena_tour_seen_v1";

  // ---------------------------------------------------------------------------------------------------------------------
  // 名词解释
  // ---------------------------------------------------------------------------------------------------------------------
  const GLOSSARY = [
    {
      key: "provider",
      term: "Provider（模型服务）",
      text: "一个模型服务的接入信息：接口协议、地址（Base URL）和 API Key。一个 Provider 下可以添加多个模型，每个模型有自己的价格。先接入 Provider，才能给玩家绑定模型。",
    },
    {
      key: "binding",
      term: "模型绑定",
      text: "决定主持人和每位玩家各用哪个 Provider 的哪个模型、思考多深。每个角色都要绑定一个模型才能开局；不同玩家可以用不同的模型。",
    },
    {
      key: "template",
      term: "模型模板",
      text: "3 个可以保存的「Provider + 模型 + 思考深度」组合。勾选几个角色后点「应用模板」，就能一次给他们绑定好，不用逐个选择。",
    },
    {
      key: "depth",
      term: "思考深度",
      text: "模型在回答前推理的力度（low / medium / high / xhigh）。越深通常判断越细，但更慢、更贵。拿不准时用 medium。",
    },
    {
      key: "core",
      term: "底层设定",
      text: "玩家的人设，分三节：身份、说话方式、分析方式（还可以加附加段落）。三节都写了才算完整，才能初始化。不想自己写，可以在玩家详情里写几个要点，交给主持人模型整理。",
    },
    {
      key: "init",
      term: "初始化",
      text: "玩家用自己绑定的模型读一遍平台契约和规则，写出自己的笔记和打法。开局前每位玩家都要初始化一次；改了名字、头像或底层设定后需要重做。会消耗少量 token。",
    },
    {
      key: "review",
      term: "复盘",
      text: "一局结束后，玩家用自己的模型回顾这一局，更新自己的记忆，也可能对底层设定提出修改建议（需要你确认才生效）。",
    },
    {
      key: "contract",
      term: "契约与规则",
      text: "官方契约说明玩家怎样通过工具在平台上行动；规则是当前剧本的玩法。两者在「设置」里查看和导入，一般不用改。",
    },
    {
      key: "viewpoint",
      term: "视角",
      text: "全局视角能看到全部频道、全部消息和开局后的身份。也可以切换到某位玩家的视角，只看他能看到的内容。",
    },
    {
      key: "takeover",
      term: "接管",
      text: "你亲自坐到一个座位上发言和行动，这个座位的 AI 会暂停。只能在开局前或暂停时接管，随时可以退出。",
    },
    {
      key: "channel",
      term: "频道",
      text: "发言所在的地方：公共频道所有人可见，群聊和私聊只有成员可见。开局后由主持人建立，左侧列表可以切换。",
    },
    {
      key: "demo",
      term: "演示模式",
      text: "不需要任何模型和 API Key：由脚本化的机器人扮演主持人和玩家，走真实的流程和界面，没有费用。启动服务前设置环境变量 ARENA_DEMO=1 即可（数据单独存放，不会混进真实对局）。",
    },
  ];

  function glossaryOf(key) {
    return GLOSSARY.find((g) => g.key === key) || null;
  }

  // ---------------------------------------------------------------------------------------------------------------------
  // 开局准备：the model
  // ---------------------------------------------------------------------------------------------------------------------
  const list = (x) => (Array.isArray(x) ? x : []);

  /** A provider the bindings can use: it has a key (or is managed by the environment) and at least one model. */
  function usableProvider(p) {
    return Boolean(p && (p.api_key_set || p.read_only) && list(p.models).length > 0);
  }

  /**
   * What is missing before this game can start, as the steps of the list.
   *   {show, demo, steps: [{key, no, title, help, state, summary, issues: [{who, message, fix, focusId, fixLabel}], action}], doneCount,
   *    total, ready, initRunning}
   * `state`: "done" | "todo" | "running" | "blocked" (an earlier step has to be done first).  `action`: {id, label} - the step's own
   * button - or null.  `show` is false when there is nothing to prepare on this screen (the game has started, or a replay is shown).
   */
  function prepModel(session, providers, View) {
    const s = session || {};
    const out = { show: false, demo: Boolean(s.demo), steps: [], doneCount: 0, total: 0, ready: false, initRunning: false };
    if (s.replay || s.status !== "idle") return out;
    out.show = true;
    const bots = s.bots && typeof s.bots === "object" ? s.bots : {};
    const ready = bots.ready && typeof bots.ready === "object" ? bots.ready : null;
    const model = View && typeof View.startCheckModel === "function" ? View.startCheckModel(s, ready ? ready.problems : []) : { groups: [] };
    const labels = (View && View.FIX_LABELS) || {};
    const summaries = new Map(list(bots.bots).map((b) => [b && b.id, b]));
    const byFix = { bind_model: [], core: [], init: [], other: [] };
    for (const g of list(model.groups)) {
      for (const it of list(g.items)) {
        const issue = { who: g.title, message: it.message, fix: it.fix, focusId: g.focusId || "", fixLabel: it.fixLabel || labels[it.fix] || "" };
        if (it.fix === "bind_model") byFix.bind_model.push(issue);
        else if (it.fix === "edit_core" || it.fix === "import_core") byFix.core.push(issue);
        else if (it.fix === "init") {
          // the reason of the last failed run is on the bot itself: say it here instead of sending the user to the log
          const bot = summaries.get(g.botId);
          const init = bot && bot.init;
          if (init && (init.status === "failed" || init.status === "timeout") && init.error && !String(issue.message).includes(String(init.error))) {
            issue.message = `${issue.message}（上次失败：${init.error}）`;
          }
          byFix.init.push(issue);
        } else byFix.other.push(issue);
      }
    }
    const usable = list(providers).filter(usableProvider);
    const anyProvider = list(providers).length > 0;
    out.initRunning = Boolean(bots.init_job);

    const steps = [];
    // ① a model service
    if (out.demo) {
      steps.push({ key: "provider", title: "接入模型服务", help: "provider", state: "done", summary: "演示模式：由脚本机器人扮演，不需要模型和 API Key。", issues: [], action: null });
    } else if (usable.length) {
      const models = usable.reduce((n, p) => n + list(p.models).length, 0);
      steps.push({
        key: "provider", title: "接入模型服务", help: "provider", state: "done",
        summary: `已接入 ${usable.length} 个 Provider，共 ${models} 个模型。`, issues: [],
        action: { id: "providers", label: "管理 Provider" },
      });
    } else {
      steps.push({
        key: "provider", title: "接入模型服务", help: "provider", state: "todo",
        summary: anyProvider
          ? "已有 Provider，但还不能用：需要填写 API Key，并至少添加一个模型。"
          : "还没有接入任何模型服务。填写接口地址和 API Key，再添加至少一个模型。",
        issues: [], action: { id: "providers", label: anyProvider ? "去补全 Provider" : "接入模型服务" },
      });
    }
    const providerDone = steps[0].state === "done";
    // ② the bindings
    if (out.demo) {
      steps.push({ key: "binding", title: "给角色绑定模型", help: "binding", state: "done", summary: "演示模式不需要绑定模型。", issues: [], action: null });
    } else if (!providerDone) {
      steps.push({ key: "binding", title: "给角色绑定模型", help: "binding", state: "blocked", summary: "先完成上一步，再为主持人和每位玩家选择模型。", issues: [], action: null });
    } else if (byFix.bind_model.length) {
      steps.push({
        key: "binding", title: "给角色绑定模型", help: "binding", state: "todo",
        summary: `还有 ${byFix.bind_model.length} 个角色没有可用的模型。`, issues: byFix.bind_model,
        action: { id: "bindings", label: "打开模型绑定" },
      });
    } else {
      steps.push({
        key: "binding", title: "给角色绑定模型", help: "binding", state: "done",
        summary: "主持人和每位玩家都已绑定模型。", issues: [], action: { id: "bindings", label: "调整绑定" },
      });
    }
    // ③ the players' core
    steps.push(
      byFix.core.length
        ? {
            key: "core", title: "完善玩家设定", help: "core", state: "todo",
            summary: `${byFix.core.length} 处底层设定还不完整。点开玩家，补上缺的小节（也可以写几个要点交给主持人模型整理）。`,
            issues: byFix.core, action: null,
          }
        : { key: "core", title: "完善玩家设定", help: "core", state: "done", summary: "每位玩家的底层设定都完整。", issues: [], action: null }
    );
    // ④ the initialization
    const bindingDone = steps[1].state === "done";
    if (out.initRunning) {
      steps.push({ key: "init", title: "初始化玩家", help: "init", state: "running", summary: "正在初始化：玩家在读契约和规则、写自己的笔记…", issues: [], action: null });
    } else if (byFix.init.length) {
      const blocked = !bindingDone || byFix.core.length > 0;
      steps.push({
        key: "init", title: "初始化玩家", help: "init", state: blocked ? "blocked" : "todo",
        summary: blocked
          ? `${byFix.init.length} 位玩家还没有初始化。先完成前面的步骤。`
          : `${byFix.init.length} 位玩家还没有初始化（会用各自绑定的模型，消耗少量 token）。`,
        issues: byFix.init, action: blocked ? null : { id: "init-all", label: byFix.init.length > 1 ? "全部初始化" : "初始化" },
      });
    } else {
      steps.push({ key: "init", title: "初始化玩家", help: "init", state: "done", summary: "每位玩家都已初始化。", issues: [], action: null });
    }
    // ⑤ only when something else is in the way (the official contract, the scenario's rules, the data)
    if (byFix.other.length) {
      steps.push({ key: "other", title: "契约与规则", help: "contract", state: "todo", summary: "还有其它问题需要处理。", issues: byFix.other, action: null });
    }
    steps.forEach((st, i) => {
      st.no = i + 1;
    });
    out.steps = steps;
    out.total = steps.length;
    out.doneCount = steps.filter((st) => st.state === "done").length;
    // the server's verdict when it gave one; without it (an older backend, a legacy game) the steps decide
    out.ready = out.doneCount === out.total && (!ready || ready.ok !== false);
    return out;
  }

  // ---------------------------------------------------------------------------------------------------------------------
  // 界面讲解：the steps
  // ---------------------------------------------------------------------------------------------------------------------
  const TOUR = [
    { target: "board-section", title: "参与者栏", text: "这里是主持人和 12 位玩家。点一位玩家的卡片可以打开详情：底层设定、记忆、初始化，以及对局中的「思考记录」。开局前可以拖动卡片调整座位。" },
    { target: "btn-open-bindings-modal", title: "模型设置", text: "接入模型服务（Provider）和给每个角色绑定模型都在这里，是同一个窗口里的两个页签。按钮上的圆点是绿色时，表示所有角色都有可用的模型。" },
    { target: "btn-init-all", title: "全局初始化", text: "让还没有准备好的玩家读一遍契约和规则，写出自己的笔记。旁边的数字是各状态的人数。" },
    { target: "prep-panel", title: "开局准备", text: "开局前这里列出还差什么：每一项都有说明和直达的按钮。全部打勾后就可以开始。" },
    { target: "btn-start", title: "开始 / 暂停 / 继续", text: "点「开始」后主持人发身份、建立频道并推进对局。对局随时可以暂停和继续，每次变化都会自动保存。" },
    { target: "channels-panel", title: "频道", text: "开局后这里是公共频道、群聊和私聊的列表，带未读数。点一个频道，右侧就显示它的内容。" },
    { target: "feed-panel", title: "信息流", text: "当前频道里的发言和请求卡片按时间排列。工具调用不在这里显示，写在日志里。" },
    { target: "btn-viewpoint", title: "视角与接管", text: "默认是全局视角，能看到一切。可以切换成某位玩家的视角，或者接管一个座位亲自参与。" },
    { target: "usage-telemetry-pill", title: "用量与费用", text: "本局累计的 token 和按价格估算的费用。旁边的「上限」可以给这一局设一个封顶值。" },
    { target: "btn-open-calllog", title: "日志", text: "每一次模型调用和报错都在这里。某个玩家没反应或初始化失败时，先来这里看原因。" },
    { target: "btn-open-help", title: "帮助", text: "随时可以从这里重看这段讲解，查看第一次使用的顺序和名词解释。" },
  ];

  /** The steps of the tour whose target is on the screen now (`isVisible(id)`), in order. */
  function tourSteps(isVisible) {
    return TOUR.filter((t) => (typeof isVisible === "function" ? isVisible(t.target) : true));
  }

  // ---------------------------------------------------------------------------------------------------------------------
  // The DOM half
  // ---------------------------------------------------------------------------------------------------------------------
  function create(ctx) {
    const doc = root.document;
    const $ = (id) => (doc && typeof doc.getElementById === "function" ? doc.getElementById(id) : null);
    const { View } = ctx;
    const showToast = typeof ctx.showToast === "function" ? ctx.showToast : () => {};
    const el = {
      prep: $("prep-panel"),
      helpModal: $("help-modal"),
      helpBody: $("help-body"),
      helpPop: $("help-pop"),
      tour: $("tour-layer"),
    };
    const st = { sig: "hidden", collapsed: readFlag(COLLAPSED_KEY), tour: null, popKey: "" };

    function esc(v) {
      return String(v == null ? "" : v)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
    }

    function storage() {
      try {
        return root.localStorage || null;
      } catch (_e) {
        return null; // (a browser that refuses storage: the choices last until the page is closed)
      }
    }
    function readFlag(key) {
      const ls = storage();
      try {
        return Boolean(ls && ls.getItem(key));
      } catch (_e) {
        return false;
      }
    }
    function writeFlag(key, on) {
      const ls = storage();
      try {
        if (!ls) return;
        if (on) ls.setItem(key, "1");
        else ls.removeItem(key);
      } catch (_e) {
        /* (the choice is kept in memory only) */
      }
    }

    const closestFrom = (node, sel) => (node && typeof node.closest === "function" ? node.closest(sel) : null);

    // ----------------------------------------------------------------------------------------------------- 开局准备
    const STATE_ICON = { done: "✔", todo: "!", running: "⏳", blocked: "·" };
    const STATE_TEXT = { done: "已完成", todo: "待处理", running: "进行中", blocked: "等待上一步" };

    function stepHtml(step) {
      const issues = step.issues
        .slice(0, 12)
        .map(
          (it) =>
            `<li class="prep-issue"><span class="prep-issue-who">${esc(it.who)}</span><span class="prep-issue-text">${esc(it.message)}</span>` +
            (it.fix && it.fixLabel
              ? `<button type="button" class="btn btn-xs" data-prep-action="fix" data-prep-fix="${esc(it.fix)}" data-prep-bot="${esc(it.focusId)}">${esc(it.fixLabel)}</button>`
              : "") +
            `</li>`
        )
        .join("");
      const more = step.issues.length > 12 ? `<li class="prep-issue prep-issue-more">…还有 ${step.issues.length - 12} 项</li>` : "";
      const action = step.action
        ? `<button type="button" class="btn btn-xs ${step.state === "done" ? "" : "btn-primary-outline"}" data-prep-action="${esc(step.action.id)}">${esc(step.action.label)}</button>`
        : "";
      return (
        `<li class="prep-step is-${esc(step.state)}" data-prep-step="${esc(step.key)}">` +
        `<span class="prep-mark" title="${esc(STATE_TEXT[step.state] || "")}" aria-label="${esc(STATE_TEXT[step.state] || "")}">${esc(STATE_ICON[step.state] || "")}</span>` +
        `<div class="prep-step-body"><div class="prep-step-head"><span class="prep-step-title">${step.no}. ${esc(step.title)}</span>` +
        `<button type="button" class="help-dot" data-help="${esc(step.help)}" aria-label="${esc(step.title)}是什么">?</button>${action}</div>` +
        `<div class="prep-step-summary">${esc(step.summary)}</div>` +
        (issues ? `<ul class="prep-issues">${issues}${more}</ul>` : "") +
        `</div></li>`
      );
    }

    function prepHtml(m) {
      const progress = `${m.doneCount} / ${m.total}`;
      if (st.collapsed) {
        return (
          `<div class="prep-bar"><span class="prep-bar-title">开局准备 ${esc(progress)}</span>` +
          `<span class="prep-bar-text">${m.ready ? "一切就绪，可以开始了。" : "还有步骤没有完成。"}</span>` +
          (m.ready ? `<button type="button" class="btn btn-xs btn-primary-outline" data-prep-action="start">开始对局</button>` : "") +
          `<button type="button" class="btn btn-xs" data-prep-action="expand">展开</button></div>`
        );
      }
      const lead = m.ready
        ? "一切就绪。点「开始对局」，主持人会发身份、建立频道并推进对局。"
        : m.demo
          ? "演示模式：不需要模型。完成下面还没打勾的步骤就能开始。"
          : "第一次使用？按顺序完成下面几步就能开局。每一步右侧的按钮会带你到对应的位置。";
      const tourLine = readFlag(TOUR_SEEN_KEY)
        ? ""
        : `<div class="prep-tip">还不熟悉界面？<button type="button" class="btn btn-xs" data-prep-action="tour">看 1 分钟界面讲解</button>` +
          (m.demo ? "" : `<button type="button" class="btn btn-xs" data-help="demo">没有 API Key？了解演示模式</button>`) +
          `</div>`;
      return (
        `<div class="prep-card"><div class="prep-head"><div><h3 class="prep-title">开局准备 <span class="prep-progress">${esc(progress)}</span></h3>` +
        `<p class="prep-lead">${esc(lead)}</p></div><button type="button" class="btn btn-xs" data-prep-action="collapse" title="收起为一行">收起</button></div>` +
        `<ol class="prep-steps">${m.steps.map(stepHtml).join("")}</ol>` +
        `<div class="prep-foot"><button type="button" class="btn btn-primary-outline prep-start" data-prep-action="start" ${m.ready ? "" : "disabled"} ` +
        `title="${m.ready ? "开始对局" : "先完成上面的步骤"}">开始对局</button>` +
        `<span class="form-hint">${m.ready ? "对局开始后这里换成信息流。" : "还有步骤没有完成；直接点顶部的「开始」也会告诉你差什么。"}</span></div>` +
        tourLine +
        `</div>`
      );
    }

    function render(force) {
      if (!el.prep) return;
      const session = ctx.getSession ? ctx.getSession() : null;
      const replaying = ctx.isReplaying ? ctx.isReplaying() : false;
      const providers = ctx.getProviders ? ctx.getProviders() : [];
      const m = replaying ? { show: false } : prepModel(session, providers, View);
      const sig = m.show ? JSON.stringify([m.steps, m.ready, m.demo, st.collapsed, readFlag(TOUR_SEEN_KEY)]) : "hidden";
      if (!force && sig === st.sig) return;
      const appeared = m.show && st.sig === "hidden";
      st.sig = sig;
      el.prep.hidden = !m.show;
      el.prep.innerHTML = m.show ? prepHtml(m) : "";
      // the list is read from its top: the feed around it may have followed its own bottom before the list was there
      if (appeared && el.prep.parentNode) el.prep.parentNode.scrollTop = 0;
      // the empty feed says "点击开始" under the list: while the list is there, that sentence is noise
      if (el.prep.parentNode && el.prep.parentNode.classList && typeof el.prep.parentNode.classList.toggle === "function") {
        el.prep.parentNode.classList.toggle("has-prep", Boolean(m.show));
      }
    }

    function onPrepClick(evt) {
      const btn = closestFrom(evt.target, "[data-prep-action]");
      if (!btn) return;
      const action = btn.getAttribute("data-prep-action");
      if (action === "providers") openModelSettings("providers");
      else if (action === "bindings") openModelSettings("bindings");
      else if (action === "fix") {
        const fix = btn.getAttribute("data-prep-fix") || "";
        const botId = btn.getAttribute("data-prep-bot") || "";
        const ok = ctx.focusBot ? ctx.focusBot(botId || null, fix) : false;
        if (!ok && fix === "bind_model") openModelSettings("bindings");
        else if (!ok) showToast("没有找到对应的位置，请从参与者栏打开这位玩家。");
      } else if (action === "init-all") {
        if (ctx.initAll) ctx.initAll();
      } else if (action === "start") {
        if (ctx.start) ctx.start();
      } else if (action === "tour") startTour();
      else if (action === "collapse" || action === "expand") {
        st.collapsed = action === "collapse";
        writeFlag(COLLAPSED_KEY, st.collapsed);
        render(true);
      }
    }

    // ----------------------------------------------------------------------------------------------------- 模型设置
    /** Open one tab of "模型设置" ("providers" | "bindings"); the other dialog is closed. */
    function openModelSettings(tab) {
      if (tab === "providers") {
        if (ctx.closeBindings) ctx.closeBindings();
        if (ctx.openProviders) ctx.openProviders();
      } else {
        if (ctx.closeProviders) ctx.closeProviders();
        if (ctx.openBindings) ctx.openBindings();
      }
    }

    function onDocClick(evt) {
      const help = closestFrom(evt.target, "[data-help]");
      if (help) {
        if (typeof evt.preventDefault === "function") evt.preventDefault();
        toggleHelpPop(help);
        return;
      }
      if (st.popKey && !closestFrom(evt.target, "#help-pop")) hideHelpPop();
    }

    // ----------------------------------------------------------------------------------------------------- 名词解释
    function hideHelpPop() {
      st.popKey = "";
      if (el.helpPop) el.helpPop.hidden = true;
    }

    function toggleHelpPop(anchor) {
      if (!el.helpPop) return;
      const key = anchor.getAttribute("data-help") || "";
      const g = glossaryOf(key);
      if (!g || st.popKey === key) return hideHelpPop();
      st.popKey = key;
      el.helpPop.innerHTML = `<div class="help-pop-term">${esc(g.term)}</div><div class="help-pop-text">${esc(g.text)}</div>`;
      el.helpPop.hidden = false;
      placeNear(el.helpPop, anchor, 320);
    }

    /** Put the floating `node` under (or above) `anchor`, inside the window. */
    function placeNear(node, anchor, width) {
      if (!anchor || typeof anchor.getBoundingClientRect !== "function" || !node.style) return;
      const r = anchor.getBoundingClientRect();
      const vw = root.innerWidth || 1024;
      const vh = root.innerHeight || 768;
      const w = Math.min(width, vw - 16);
      node.style.width = `${w}px`;
      const left = Math.max(8, Math.min(r.left, vw - w - 8));
      node.style.left = `${left}px`;
      const h = node.offsetHeight || 120;
      const below = r.bottom + 8;
      node.style.top = `${below + h > vh - 8 && r.top - h - 8 > 8 ? r.top - h - 8 : Math.min(below, Math.max(8, vh - h - 8))}px`;
    }

    function openHelp() {
      if (!el.helpModal) return;
      if (el.helpBody) {
        el.helpBody.innerHTML =
          `<div class="help-brand"><img src="static/img/logo.svg" alt="" aria-hidden="true" /><div><div class="help-brand-name">Arena-Agents</div>` +
          `<div class="help-brand-sub">AI 狼人杀 · 多智能体博弈沙盒</div></div></div>` +
          `<div class="help-actions"><button type="button" class="btn btn-primary-outline" data-help-action="tour">▶ 界面讲解（约 1 分钟）</button>` +
          `<button type="button" class="btn" data-help-action="prep">显示「开局准备」清单</button></div>` +
          `<h4 class="help-heading">第一次使用的顺序</h4>` +
          `<ol class="help-order"><li>在「模型设置 → 接入模型」里添加一个 Provider 和至少一个模型，点「测试连接」确认可用。</li>` +
          `<li>在「模型设置 → 模型绑定」里给主持人和每位玩家选模型（用模板可以一次绑定多人）。</li>` +
          `<li>点顶栏的「全局初始化」，等每位玩家写完自己的笔记。</li><li>点「开始」。</li></ol>` +
          `<h4 class="help-heading">名词解释</h4><dl class="help-glossary">` +
          GLOSSARY.map((g) => `<dt>${esc(g.term)}</dt><dd>${esc(g.text)}</dd>`).join("") +
          `</dl>`;
      }
      el.helpModal.style.display = "flex";
    }
    function closeHelp() {
      if (el.helpModal) el.helpModal.style.display = "none";
    }

    // ----------------------------------------------------------------------------------------------------- 界面讲解
    function isVisible(id) {
      const node = $(id);
      if (!node || node.hidden) return false;
      if (typeof node.getBoundingClientRect !== "function") return false;
      const r = node.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    }

    function startTour() {
      if (!el.tour) return;
      closeHelp();
      hideHelpPop();
      if (st.collapsed) {
        st.collapsed = false; // (the list is one of the stops)
        render(true);
      }
      const steps = tourSteps(isVisible);
      if (!steps.length) return;
      st.tour = { steps, index: 0 };
      el.tour.hidden = false;
      drawTour();
    }

    function endTour() {
      if (!st.tour) return;
      st.tour = null;
      if (el.tour) {
        el.tour.hidden = true;
        el.tour.innerHTML = "";
      }
      writeFlag(TOUR_SEEN_KEY, true);
      render(true);
    }

    function drawTour() {
      const t = st.tour;
      if (!t || !el.tour) return;
      const step = t.steps[t.index];
      const node = $(step.target);
      if (node && typeof node.scrollIntoView === "function") node.scrollIntoView({ block: "nearest", inline: "nearest" });
      const r = node && typeof node.getBoundingClientRect === "function" ? node.getBoundingClientRect() : { left: 0, top: 0, width: 0, height: 0, bottom: 0 };
      const pad = 4;
      const last = t.index === t.steps.length - 1;
      el.tour.innerHTML =
        `<div class="tour-hole" style="left:${Math.max(0, r.left - pad)}px;top:${Math.max(0, r.top - pad)}px;width:${r.width + pad * 2}px;height:${r.height + pad * 2}px"></div>` +
        `<div class="tour-card" id="tour-card" role="dialog" aria-modal="true" aria-labelledby="tour-title">` +
        `<div class="tour-count">${t.index + 1} / ${t.steps.length}</div><div class="tour-title" id="tour-title">${esc(step.title)}</div>` +
        `<div class="tour-text">${esc(step.text)}</div><div class="tour-buttons">` +
        `<button type="button" class="btn btn-xs" data-tour-action="end">${last ? "关闭" : "跳过"}</button><span class="tour-spacer"></span>` +
        (t.index > 0 ? `<button type="button" class="btn btn-xs" data-tour-action="prev">上一步</button>` : "") +
        `<button type="button" class="btn btn-xs btn-primary-outline" data-tour-action="next">${last ? "完成" : "下一步"}</button></div></div>`;
      const card = $("tour-card");
      if (card) placeNear(card, node, 340);
    }

    function onTourClick(evt) {
      const btn = closestFrom(evt.target, "[data-tour-action]");
      if (!btn || !st.tour) return;
      const action = btn.getAttribute("data-tour-action");
      if (action === "end") return endTour();
      if (action === "prev") st.tour.index = Math.max(0, st.tour.index - 1);
      else if (st.tour.index >= st.tour.steps.length - 1) return endTour();
      else st.tour.index += 1;
      drawTour();
    }

    // ----------------------------------------------------------------------------------------------------- wiring
    const on = (node, type, fn) => {
      if (node && typeof node.addEventListener === "function") node.addEventListener(type, fn);
    };
    on(el.prep, "click", onPrepClick);
    on(el.tour, "click", onTourClick);
    on(doc, "click", onDocClick);
    on(doc, "keydown", (evt) => {
      if (evt.key !== "Escape") return;
      if (st.tour) endTour();
      else if (st.popKey) hideHelpPop();
    });
    on(root, "resize", () => {
      if (st.tour) drawTour();
      hideHelpPop();
    });
    on($("btn-open-help"), "click", openHelp);
    on($("btn-close-help"), "click", closeHelp);
    on($("btn-help-ok"), "click", closeHelp);
    on(el.helpBody, "click", (evt) => {
      const btn = closestFrom(evt.target, "[data-help-action]");
      if (!btn) return;
      const action = btn.getAttribute("data-help-action");
      if (action === "tour") startTour();
      else if (action === "prep") {
        st.collapsed = false;
        writeFlag(COLLAPSED_KEY, false);
        closeHelp();
        render(true);
      }
    });

    return {
      render,
      onSession: () => render(false),
      openModelSettings,
      openHelp,
      closeHelp,
      startTour,
      endTour,
      isTourOpen: () => Boolean(st.tour),
      _state: st, // exposed for tests
    };
  }

  root.ArenaGuideUI = { create, prepModel, tourSteps, usableProvider, GLOSSARY, TOUR, COLLAPSED_KEY, TOUR_SEEN_KEY };
})(typeof window !== "undefined" ? window : globalThis);
