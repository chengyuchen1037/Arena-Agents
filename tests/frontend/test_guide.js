"use strict";
// The guidance for a first-time user (static/js/guide.js, v0.15): the list of what is missing before a game starts, the tour, the glossary.
// Run: node tests/frontend/test_guide.js
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..", "..");
const View = require(path.join(ROOT, "static", "js", "view.js"));
require(path.join(ROOT, "static", "js", "guide.js"));
const Guide = globalThis.ArenaGuideUI;
const HTML_SRC = fs.readFileSync(path.join(ROOT, "static", "index.html"), "utf8");
const PROVIDERS_SRC = fs.readFileSync(path.join(ROOT, "static", "js", "providers.js"), "utf8");

const tests = [];
const test = (name, fn) => tests.push([name, fn]);

// ---- fixtures ------------------------------------------------------------------------------------------------------------
const NAMES = ["Alice", "Bob", "Carol"];
const participants = NAMES.map((name, i) => ({ id: `N${i + 1}`, seat: String(i + 1), name, bot_id: `b-${i + 1}` }));
const problem = (scope, code, message, fix, who = {}) => ({ scope, bot_id: who.bot_id || null, seat: who.seat || null, name: who.name || null, items: [{ code, message, fix }] });
const usable = { id: "p1", name: "anthropic", api_key_set: true, read_only: false, models: [{ id: "m1" }, { id: "m2" }] };

function session(problems, extra = {}) {
  return {
    status: "idle",
    participants,
    bots: { bots: participants.map((p) => ({ id: p.bot_id, name: p.name, init: { status: "ready", error: null } })), init_job: null, ready: { ok: !problems.length, problems } },
    ...extra,
  };
}
const stepOf = (m, key) => m.steps.find((s) => s.key === key);
const states = (m) => m.steps.map((s) => `${s.key}:${s.state}`).join(" ");

// ---- the model -----------------------------------------------------------------------------------------------------------
test("the list is there only before a game starts (not while it runs, not after it, not in a replay)", () => {
  assert.equal(Guide.prepModel(session([]), [usable], View).show, true);
  for (const status of ["running", "paused", "finished"]) assert.equal(Guide.prepModel(session([], { status }), [usable], View).show, false, status);
  assert.equal(Guide.prepModel(session([], { replay: true }), [usable], View).show, false);
  assert.equal(Guide.prepModel(null, [], View).show, false);
});

test("a first visit: no provider is step one, and the later steps wait for it", () => {
  const problems = [
    problem("binding", "no_binding", "主持人没有绑定模型。", "bind_model", { name: "主持人" }),
    problem("binding", "no_binding", "没有绑定模型。", "bind_model", { seat: "N1", bot_id: "b-1", name: "Alice" }),
    problem("player", "not_initialized", "还没有初始化。", "init", { seat: "N1", bot_id: "b-1", name: "Alice" }),
  ];
  const m = Guide.prepModel(session(problems), [], View);
  assert.equal(states(m), "provider:todo binding:blocked core:done init:blocked");
  assert.deepEqual(stepOf(m, "provider").action, { id: "providers", label: "接入模型服务" });
  assert.equal(stepOf(m, "binding").action, null, "nothing to bind with yet");
  assert.equal(stepOf(m, "init").action, null);
  assert.deepEqual([m.doneCount, m.total, m.ready], [1, 4, false]);
  assert.deepEqual(m.steps.map((s) => s.no), [1, 2, 3, 4]);
});

test("a provider that cannot be used yet (no key, or no model) is not a provider", () => {
  assert.equal(Guide.usableProvider(usable), true);
  assert.equal(Guide.usableProvider({ ...usable, api_key_set: false }), false);
  assert.equal(Guide.usableProvider({ ...usable, api_key_set: false, read_only: true }), true, "a key from the environment");
  assert.equal(Guide.usableProvider({ ...usable, models: [] }), false);
  const m = Guide.prepModel(session([]), [{ ...usable, models: [] }], View);
  assert.equal(stepOf(m, "provider").state, "todo");
  assert.match(stepOf(m, "provider").summary, /API Key.*至少添加一个模型/);
  assert.equal(stepOf(m, "provider").action.label, "去补全 Provider");
});

test("the problems of the start check are sorted into the steps, with the server's sentence and the way to fix each", () => {
  const problems = [
    problem("binding", "no_binding", "主持人没有绑定模型。", "bind_model", { name: "主持人" }),
    problem("player", "core_incomplete", "底层设定不完整：缺少「说话方式」。", "edit_core", { seat: "N2", bot_id: "b-2", name: "Bob" }),
    problem("player", "not_initialized", "还没有初始化。", "init", { seat: "N2", bot_id: "b-2", name: "Bob" }),
    problem("player", "not_initialized", "还没有初始化。", "init", { seat: "N3", bot_id: "b-3", name: "Carol" }),
    problem("contract", "contract_missing", "没有官方契约。", "import_contract"),
  ];
  const m = Guide.prepModel(session(problems), [usable], View);
  assert.equal(states(m), "provider:done binding:todo core:todo init:blocked other:todo");
  assert.match(stepOf(m, "provider").summary, /已接入 1 个 Provider，共 2 个模型/);
  assert.deepEqual(stepOf(m, "binding").issues.map((i) => [i.who, i.fix, i.focusId, i.fixLabel]), [["主持人", "bind_model", "moderator", "去绑定模型"]]);
  assert.deepEqual(stepOf(m, "core").issues.map((i) => [i.who, i.message, i.focusId, i.fixLabel]), [["2 号 Bob", "底层设定不完整：缺少「说话方式」。", "b-2", "去编辑底层设定"]]);
  assert.equal(stepOf(m, "init").issues.length, 2);
  assert.equal(stepOf(m, "other").issues[0].fixLabel, "去导入契约");
  assert.equal(m.ready, false);
});

test("only the initialization is left: one button does all of it; the reason of a failed run is said in place", () => {
  const s = session([
    problem("player", "init_failed", "初始化失败，需要重试。", "init", { seat: "N2", bot_id: "b-2", name: "Bob" }),
    problem("player", "not_initialized", "还没有初始化。", "init", { seat: "N3", bot_id: "b-3", name: "Carol" }),
  ]);
  s.bots.bots[1].init = { status: "failed", error: "调用模型失败（HTTP 400：`temperature` is deprecated for this model.）" };
  const m = Guide.prepModel(s, [usable], View);
  assert.equal(states(m), "provider:done binding:done core:done init:todo");
  assert.deepEqual(stepOf(m, "init").action, { id: "init-all", label: "全部初始化" });
  assert.match(stepOf(m, "init").issues[0].message, /初始化失败，需要重试。（上次失败：调用模型失败（HTTP 400：`temperature` is deprecated/);
  assert.equal(stepOf(m, "init").issues[1].message, "还没有初始化。");
  // one player: the button says so
  s.bots.ready.problems.pop();
  assert.equal(stepOf(Guide.prepModel(s, [usable], View), "init").action.label, "初始化");
  // while the job runs the step is under way and has no button
  s.bots.init_job = { job_id: "j1", ids: ["b-2"] };
  const running = stepOf(Guide.prepModel(s, [usable], View), "init");
  assert.deepEqual([running.state, running.action], ["running", null]);
});

test("everything is ready: every step is done and the start is offered; the server's verdict wins over the steps", () => {
  const m = Guide.prepModel(session([]), [usable], View);
  assert.deepEqual([states(m), m.doneCount, m.total, m.ready], ["provider:done binding:done core:done init:done", 4, 4, true]);
  const refused = session([]);
  refused.bots.ready.ok = false; // (a reason the page does not know how to show)
  assert.equal(Guide.prepModel(refused, [usable], View).ready, false);
  const old = session([]);
  delete old.bots.ready; // (an older backend: the steps decide)
  assert.equal(Guide.prepModel(old, [usable], View).ready, true);
});

test("the demo needs no provider and no binding", () => {
  const m = Guide.prepModel(session([], { demo: true }), [], View);
  assert.deepEqual([states(m), m.demo, m.ready], ["provider:done binding:done core:done init:done", true, true]);
  assert.match(stepOf(m, "provider").summary, /演示模式/);
  assert.equal(stepOf(m, "provider").action, null);
});

// ---- the tour and the glossary -------------------------------------------------------------------------------------------
test("the tour points only at what is on the screen, in order; every stop exists in the page", () => {
  const all = Guide.tourSteps();
  assert.equal(all.length, Guide.TOUR.length);
  assert.ok(all.length >= 8);
  for (const t of all) {
    assert.ok(HTML_SRC.includes(`id="${t.target}"`), `${t.target} is in index.html`);
    assert.ok(t.title && t.text.length > 20, t.target);
  }
  const some = Guide.tourSteps((id) => id !== "prep-panel" && id !== "btn-start");
  assert.equal(some.length, all.length - 2);
  assert.deepEqual(some.map((t) => t.target), all.map((t) => t.target).filter((id) => id !== "prep-panel" && id !== "btn-start"));
});

test("every term a '?' in the page asks for is in the glossary; a term is said once", () => {
  const keys = Guide.GLOSSARY.map((g) => g.key);
  assert.equal(new Set(keys).size, keys.length);
  const asked = new Set([...HTML_SRC.matchAll(/data-help="([a-z_]+)"/g)].map((m) => m[1]));
  assert.ok(asked.size >= 4, [...asked].join());
  for (const key of asked) assert.ok(keys.includes(key), key);
  for (const g of Guide.GLOSSARY) assert.ok(g.term && g.text.length >= 30, g.key);
});

// ---- the page ------------------------------------------------------------------------------------------------------------
test("模型设置 is one entry with two tabs: the Provider dialog is reached from the bindings dialog and back, not from a button of its own", () => {
  const header = HTML_SRC.slice(HTML_SRC.indexOf('id="board-header-right"'), HTML_SRC.indexOf('id="participants-grid"'));
  assert.match(header, /id="btn-open-bindings-modal"[\s\S]*模型设置/);
  assert.ok(!header.includes("btn-open-provider-modal"), "no Provider button beside it");
  const bindings = HTML_SRC.slice(HTML_SRC.indexOf('id="bindings-modal"'), HTML_SRC.indexOf('id="budget-modal"'));
  const provider = HTML_SRC.slice(HTML_SRC.indexOf('id="provider-modal"'), HTML_SRC.indexOf('id="bindings-modal"'));
  assert.match(bindings, /class="ms-tab" role="tab" aria-selected="false" id="btn-open-provider-modal"/);
  assert.match(provider, /class="ms-tab" role="tab" aria-selected="false" id="btn-ms-to-bindings"/);
  for (const dialog of [bindings, provider]) {
    assert.match(dialog, /<span class="modal-title">模型设置<\/span>/);
    assert.match(dialog, /① 接入模型（Provider）[\s\S]*② 模型绑定/);
  }
  // a tab closes its dialog and opens the other one
  assert.match(PROVIDERS_SRC, /hide\(el\.bindingsModal\);\s*openProviderModal\(\);/);
  assert.match(PROVIDERS_SRC, /hide\(el\.providerModal\);\s*openBindingsFresh\(\);/);
});

// ---- the list on the page (a small DOM of its own) -------------------------------------------------------------------------
class El {
  constructor(id) {
    this.id = id;
    this.hidden = false;
    this.innerHTML = "";
    this.style = {};
    this.listeners = {};
    this.attrs = {};
    this.classes = new Set();
    const self = this;
    this.classList = { toggle: (c, on) => (on ? self.classes.add(c) : self.classes.delete(c)), add: (c) => self.classes.add(c), remove: (c) => self.classes.delete(c) };
    this.parentNode = null;
  }
  addEventListener(type, fn) {
    (this.listeners[type] = this.listeners[type] || []).push(fn);
  }
  getAttribute(name) {
    return this.attrs[name] === undefined ? null : this.attrs[name];
  }
  getBoundingClientRect() {
    return { left: 10, top: 10, width: 100, height: 30, bottom: 40, right: 110 };
  }
  scrollIntoView() {}
  /** A click on a button with these data attributes inside this element. */
  clickOn(attrs) {
    const target = { getAttribute: (n) => (attrs[n] === undefined ? null : attrs[n]), closest: (sel) => (Object.keys(attrs).some((a) => sel.includes(`[${a}]`)) ? target : null) };
    for (const fn of this.listeners.click || []) fn({ target, preventDefault() {} });
  }
}

function page(sessionRef, providers) {
  const els = new Map();
  const get = (id) => {
    if (!els.has(id)) els.set(id, new El(id));
    return els.get(id);
  };
  const store = new Map();
  const win = {
    innerWidth: 1280,
    innerHeight: 800,
    document: { getElementById: get, addEventListener() {} },
    addEventListener() {},
    localStorage: { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) },
  };
  get("prep-panel").parentNode = get("feed-list");
  const calls = [];
  // guide.js was loaded on globalThis: `create` reads the document from the root it was given at load time
  const saved = { document: globalThis.document, localStorage: globalThis.localStorage, innerWidth: globalThis.innerWidth, innerHeight: globalThis.innerHeight };
  Object.assign(globalThis, { document: win.document, localStorage: win.localStorage, innerWidth: win.innerWidth, innerHeight: win.innerHeight });
  const ui = Guide.create({
    View,
    showToast: (m) => calls.push(["toast", m]),
    getSession: () => sessionRef.current,
    isReplaying: () => Boolean(sessionRef.replaying),
    getProviders: () => providers,
    openProviders: () => calls.push(["openProviders"]),
    openBindings: () => calls.push(["openBindings"]),
    closeProviders: () => calls.push(["closeProviders"]),
    closeBindings: () => calls.push(["closeBindings"]),
    focusBot: (botId, fix) => {
      calls.push(["focus", botId, fix]);
      return true;
    },
    initAll: () => calls.push(["initAll"]),
    start: () => calls.push(["start"]),
  });
  const restore = () => Object.assign(globalThis, saved);
  return { ui, get, calls, store, restore };
}

test("the list is drawn in the feed before the start, takes the user to each fix, and goes away when the game runs", () => {
  const ref = {
    current: session([
      problem("player", "core_incomplete", "底层设定不完整：缺少「说话方式」。", "edit_core", { seat: "N2", bot_id: "b-2", name: "Bob" }),
      problem("player", "not_initialized", "还没有<初始化>。", "init", { seat: "N3", bot_id: "b-3", name: "Carol" }),
    ]),
  };
  const p = page(ref, [usable]);
  try {
    const prep = p.get("prep-panel");
    p.ui.render();
    assert.equal(prep.hidden, false);
    assert.ok(p.get("feed-list").classes.has("has-prep"));
    assert.match(prep.innerHTML, /开局准备 <span class="prep-progress">2 \/ 4<\/span>/);
    assert.match(prep.innerHTML, /data-prep-step="core"[\s\S]*2 号 Bob[\s\S]*data-prep-action="fix" data-prep-fix="edit_core" data-prep-bot="b-2">去编辑底层设定/);
    assert.match(prep.innerHTML, /还没有&lt;初始化&gt;。/, "the server's sentence is text, not markup");
    assert.match(prep.innerHTML, /class="btn btn-primary-outline prep-start" data-prep-action="start" disabled/);
    assert.match(prep.innerHTML, /看 1 分钟界面讲解/);

    // the same content is not drawn twice
    prep.innerHTML = "KEEP";
    p.ui.render();
    assert.equal(prep.innerHTML, "KEEP");
    p.ui.render(true);
    assert.notEqual(prep.innerHTML, "KEEP");

    prep.clickOn({ "data-prep-action": "fix", "data-prep-fix": "edit_core", "data-prep-bot": "b-2" });
    prep.clickOn({ "data-prep-action": "providers" });
    prep.clickOn({ "data-prep-action": "bindings" });
    assert.deepEqual(p.calls, [["focus", "b-2", "edit_core"], ["closeBindings"], ["openProviders"], ["closeProviders"], ["openBindings"]]);

    // everything fixed: the start is offered and works
    p.calls.length = 0;
    ref.current = session([]);
    p.ui.render();
    assert.match(prep.innerHTML, /4 \/ 4/);
    assert.match(prep.innerHTML, /data-prep-action="start" {2}title="开始对局"/);
    prep.clickOn({ "data-prep-action": "start" });
    assert.deepEqual(p.calls, [["start"]]);

    // collapsed to one line (kept for the next visit), and back
    prep.clickOn({ "data-prep-action": "collapse" });
    assert.match(prep.innerHTML, /class="prep-bar"[\s\S]*开局准备 4 \/ 4[\s\S]*一切就绪/);
    assert.equal(p.store.get(Guide.COLLAPSED_KEY), "1");
    prep.clickOn({ "data-prep-action": "expand" });
    assert.match(prep.innerHTML, /class="prep-card"/);
    assert.equal(p.store.has(Guide.COLLAPSED_KEY), false);

    // the game runs: the feed is the feed again
    ref.current = session([], { status: "running" });
    p.ui.render();
    assert.deepEqual([prep.hidden, prep.innerHTML, p.get("feed-list").classes.has("has-prep")], [true, "", false]);
    // a replay on screen: nothing to prepare either
    ref.current = session([]);
    ref.replaying = true;
    p.ui.render();
    assert.equal(prep.hidden, true);
  } finally {
    p.restore();
  }
});

test("the tour walks its stops, can go back, and is not offered again once it was seen", () => {
  const ref = { current: session([]) };
  const p = page(ref, [usable]);
  try {
    const layer = p.get("tour-layer");
    layer.hidden = true;
    p.ui.render();
    p.ui.startTour();
    assert.equal(p.ui.isTourOpen(), true);
    assert.equal(layer.hidden, false);
    const total = Guide.TOUR.length;
    assert.match(layer.innerHTML, new RegExp(`1 / ${total}[\\s\\S]*参与者栏`));
    assert.ok(!layer.innerHTML.includes('data-tour-action="prev"'), "the first stop has no way back");
    layer.clickOn({ "data-tour-action": "next" });
    assert.match(layer.innerHTML, new RegExp(`2 / ${total}[\\s\\S]*模型设置`));
    layer.clickOn({ "data-tour-action": "prev" });
    assert.match(layer.innerHTML, new RegExp(`1 / ${total}`));
    for (let i = 1; i < total; i += 1) layer.clickOn({ "data-tour-action": "next" });
    assert.match(layer.innerHTML, new RegExp(`${total} / ${total}[\\s\\S]*完成`));
    layer.clickOn({ "data-tour-action": "next" });
    assert.deepEqual([p.ui.isTourOpen(), layer.hidden, layer.innerHTML], [false, true, ""]);
    assert.equal(p.store.get(Guide.TOUR_SEEN_KEY), "1");
    assert.ok(!p.get("prep-panel").innerHTML.includes("看 1 分钟界面讲解"), "seen: the list no longer offers it");
  } finally {
    p.restore();
  }
});

(async () => {
  let failed = 0;
  for (const [name, fn] of tests) {
    try {
      await fn();
      console.log(`ok   - ${name}`);
    } catch (err) {
      failed += 1;
      console.log(`FAIL - ${name}`);
      console.log(err && err.stack ? err.stack : err);
    }
  }
  console.log(`\n${tests.length - failed}/${tests.length} passed`);
  process.exit(failed ? 1 : 0);
})();
