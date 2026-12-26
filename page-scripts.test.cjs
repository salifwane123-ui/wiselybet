// Every inline <script> in every page must parse: one syntax error stops the whole script, which can blank a page.
const test = require("node:test");
const assert = require("node:assert/strict");
const { readdirSync, readFileSync } = require("node:fs");
const { join } = require("node:path");
const { Script, runInNewContext } = require("node:vm");

const pages = readdirSync(__dirname).filter(name => name.endsWith(".html")).sort();

function inlineScripts(html) {
  return [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)]
    .filter(([, attributes]) => !/\bsrc\s*=/i.test(attributes))
    .map(match => ({
      code: match[2],
      line: html.slice(0, match.index).split("\n").length,
      type: (/\btype\s*=\s*["']?([^"'\s>]+)/i.exec(match[1])?.[1] || "text/javascript").toLowerCase()
    }));
}

test("the checker finds the site's pages and scripts", () => {
  for (const page of ["index.html", "login.html", "subscribe.html", "game.html", "terms.html", "privacy.html", "responsible-gaming.html", "404.html"]) {
    assert.ok(pages.includes(page), `${page} is missing`);
  }
  assert.ok(inlineScripts(readFileSync(join(__dirname, "index.html"), "utf8")).length >= 5, "index.html's inline scripts were not found");
});

test("mobile dashboard and privacy dialogs retain compact, touch-safe layouts", () => {
  const index = readFileSync(join(__dirname, "index.html"), "utf8");
  const traffic = readFileSync(join(__dirname, "traffic.js"), "utf8");
  assert.match(index, /@media \(max-width: 360px\)[\s\S]*\.topbar-actions \.feed-status \{ display: none; \}/);
  assert.match(index, /@media \(max-width: 560px\)[\s\S]*\.sidebar-link \{[\s\S]*min-height: 50px/);
  assert.match(traffic, /@media \(max-width:560px\)[\s\S]*\.traffic-actions \{ display:grid; grid-template-columns:1fr; \}/);
});

test("mobile workspace and footer occupy separate rows around the dashboard", () => {
  const index = readFileSync(join(__dirname, "index.html"), "utf8");
  const boardStyles = index.slice(index.indexOf("    /* Market board */"), index.indexOf("  </style>"));
  assert.match(boardStyles, /grid-template-areas:\s*"deals"\s*"topbar"\s*"sports"\s*"intro"\s*"notice"\s*"sync"\s*"dashboard"\s*"footer"/);
  assert.match(boardStyles, /\.workspace-intro\s*\{\s*grid-area:\s*intro/);
  assert.match(boardStyles, /\.site-footer\s*\{\s*grid-area:\s*footer/);
});

test("support chat renders messages as text and preserves saved-message email warnings", async () => {
  const elements = {};
  for (const id of ["chat-dialog", "chat-messages", "chat-message", "chat-status", "chat-warning", "chat-send", "chat-open", "chat-guest", "chat-fields", "chat-form"]) {
    elements[id] = { events: {}, hidden: false, value: "", children: [],
      addEventListener(name, callback) { this.events[name] = callback; },
      replaceChildren(...children) { this.children = children; } };
  }
  elements["chat-dialog"].querySelector = () => ({});
  let history = [{ sender: "admin", message: "<b>hello</b>", createdAt: 1 }];
  const window = { setInterval() {} };
  runInNewContext(readFileSync(join(__dirname, "support-chat.js"), "utf8"), {
    window, document: { hidden: false, querySelector: selector => elements[selector.slice(1)], createElement: () => ({}) },
    fetch: async (path, options = {}) => {
      if (options.method === "POST") {
        history = [...history, { sender: "user", message: JSON.parse(options.body).message, createdAt: 2 }];
        return { ok: true, json: async () => ({ ok: true, emailWarning: "Alert failed" }) };
      }
      return { ok: true, json: async () => ({ messages: history }) };
    }
  });
  window.initSupportChat({ signedIn: true, openDialog: dialog => { dialog.open = true; } });
  elements["chat-open"].events.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.match(elements["chat-messages"].children[0].textContent, /<b>hello<\/b>/);
  elements["chat-message"].value = "Need help";
  await elements["chat-form"].events.submit({ preventDefault() {} });
  assert.match(elements["chat-messages"].children[1].textContent, /Need help/);
  assert.equal(elements["chat-message"].value, "");
  assert.equal(elements["chat-warning"].textContent, "Alert failed");
  assert.equal(elements["chat-warning"].hidden, false);
});

test("trial duration uses readable units across day, hour and minute boundaries", () => {
  const { formatTrialDuration } = require("./trial-duration.js");
  assert.equal(formatTrialDuration(7 * 86400), "7 days 0 hours");
  assert.equal(formatTrialDuration(6 * 86400 + 23 * 3600 + 55 * 60), "6 days 23 hours");
  assert.equal(formatTrialDuration(86400 - 1), "23 hours 59 minutes");
  assert.equal(formatTrialDuration(3600), "1 hour 0 minutes");
  assert.equal(formatTrialDuration(3599), "59 minutes 59 seconds");
  assert.equal(formatTrialDuration(60), "1 minute 0 seconds");
  assert.equal(formatTrialDuration(1), "1 second");
  assert.equal(formatTrialDuration(0), "0 seconds");
});

test("the dashboard trial badge displays the remaining time and redirects only at expiry", () => {
  const { formatTrialDuration } = require("./trial-duration.js");
  const html = readFileSync(join(__dirname, "index.html"), "utf8");
  const clock = /\(function trialClock\(\) \{[\s\S]*?\n    \}\)\(\);/.exec(html);
  assert.ok(clock);
  let now = 1000, tick, redirected = "", cleared = false;
  const badge = { hidden: true, classList: { toggle() {}, add() {} } };
  runInNewContext(clock[0], {
    document: { querySelector: () => badge },
    window: { wiselySub: { status: "trial", remainingMs: 7 * 86400_000 }, wiselySubLoadedAt: now, formatTrialDuration },
    signedIn: true, embedMode: false,
    Date: { now: () => now },
    setInterval: fn => { tick = fn; return 1; },
    clearInterval: () => { cleared = true; },
    location: { replace: url => { redirected = url; } }
  });
  assert.equal(badge.textContent, "⏱ Free trial · 7 days 0 hours left");
  assert.equal(badge.hidden, false);
  now += 7 * 86400_000 - 1000;
  tick();
  assert.equal(badge.textContent, "⏱ Free trial · 1 second left");
  assert.equal(redirected, "");
  now += 1000;
  tick();
  assert.equal(badge.textContent, "Trial ended");
  assert.equal(redirected, "/subscribe");
  assert.equal(cleared, true);
});

test("the decorative character appears only for wins and pauses for hidden pages or reduced motion", () => {
  const html = readFileSync(join(__dirname, "index.html"), "utf8");
  const script = /<script id="peek-face-script">([\s\S]*?)<\/script>/.exec(html);
  assert.ok(script);
  const classes = new Set(), timers = new Map(), listeners = {};
  let nextTimer = 0, now = 0;
  const motion = { matches: false, addEventListener: (event, fn) => { listeners.motion = fn; } };
  const document = {
    hidden: false,
    documentElement: { classList: { contains: () => false } },
    getElementById: () => ({ classList: { add: name => classes.add(name), remove: (...names) => names.forEach(name => classes.delete(name)) } }),
    addEventListener: (event, fn) => { listeners[event] = fn; }
  };
  const window = { matchMedia: () => motion };
  runInNewContext(script[1], {
    document, window, Date: { now: () => now },
    setTimeout: (fn, delay) => { const id = ++nextTimer; timers.set(id, { fn, delay }); return id; },
    clearTimeout: id => timers.delete(id)
  });
  const runTimer = expected => {
    assert.equal(timers.size, 1);
    const [id, timer] = timers.entries().next().value;
    assert.equal(timer.delay, expected);
    timers.delete(id);
    now += expected;
    timer.fn();
  };
  assert.equal(timers.size, 0, "no random appearance is scheduled");
  assert.equal(classes.size, 0);
  document.hidden = true;
  listeners.visibilitychange();
  assert.equal(timers.size, 0);
  document.hidden = false;
  listeners.visibilitychange();
  assert.equal(timers.size, 0, "becoming visible does not schedule random appearances");
  motion.matches = true;
  listeners.motion();
  assert.equal(classes.size, 0);
  assert.equal(timers.size, 0);
  motion.matches = false;
  listeners.motion();
  assert.equal(timers.size, 0);
  window.wiselyCharacter.celebrate("pick");
  assert.equal(classes.size, 0, "a pick does not appear immediately");
  window.wiselyCharacter.celebrate("pick");
  window.wiselyCharacter.celebrate("parlay");
  runTimer(3000);
  assert.deepEqual([...classes], ["is-entering"], "the pick appears after the delay");
  runTimer(2000);
  assert.deepEqual([...classes], ["is-counting"]);
  runTimer(4000);
  runTimer(2000);
  assert.deepEqual([...classes], ["is-entering"]);
  runTimer(2000);
  assert.deepEqual([...classes], ["is-bowing"], "a completed parlay takes priority over queued picks");
  runTimer(4000);
  runTimer(2000);
  runTimer(2000);
  assert.deepEqual([...classes], ["is-counting"], "the second pick is not dropped");
  document.hidden = true;
  listeners.visibilitychange();
  assert.equal(classes.size, 0);
  assert.equal(timers.size, 0);
  document.hidden = false;
  listeners.visibilitychange();
  assert.deepEqual([...classes], ["is-entering"], "a hidden-page interruption resumes the pending hit");
  motion.matches = true;
  listeners.motion();
  assert.equal(classes.size, 0);
  assert.equal(timers.size, 0);
  window.wiselyCharacter.celebrate("parlay");
  motion.matches = false;
  listeners.motion();
  assert.equal(timers.size, 0, "reduced motion discards celebrations rather than replaying them later");
  window.wiselyCharacter.celebrate("pick");
  now += 1000;
  document.hidden = true;
  listeners.visibilitychange();
  assert.equal(timers.size, 0, "hiding during the delay cancels the timer");
  document.hidden = false;
  listeners.visibilitychange();
  assert.equal(classes.size, 0);
  runTimer(2000);
  assert.deepEqual([...classes], ["is-entering"], "a delayed reaction resumes with its remaining delay");
  runTimer(2000);
  runTimer(4000);
  assert.deepEqual([...classes], ["is-leaving"]);
  runTimer(2000);
  assert.equal(classes.size, 0);
  assert.equal(timers.size, 0, "a completed appearance does not schedule another");
  window.wiselyCharacter.celebrate("parlay");
  assert.equal(classes.size, 0, "a parlay does not appear immediately");
  runTimer(3000);
  runTimer(2000);
  assert.deepEqual([...classes], ["is-bowing"], "a parlay bows after the delay");
});

test("background bird flies occasionally and stops for reduced motion or hidden pages", () => {
  const html = readFileSync(join(__dirname, "index.html"), "utf8");
  const code = inlineScripts(html).find(script => script.code.includes('document.getElementById("background-bird")')).code;
  const handlers = {}, classes = new Set(), properties = {};
  const bird = {
    classList: { add: name => classes.add(name), remove: name => classes.delete(name) },
    style: { setProperty: (name, value) => { properties[name] = value; } },
    addEventListener: (name, listener) => { handlers[`bird:${name}`] = listener; }
  };
  const motion = { matches: false, addEventListener: (name, listener) => { handlers[`motion:${name}`] = listener; } };
  const document = { hidden: false, getElementById: () => bird, addEventListener: (name, listener) => { handlers[name] = listener; } };
  let pending = null;
  const window = {
    matchMedia: () => motion,
    setTimeout: (callback, delay) => { pending = { callback, delay }; return 1; },
    clearTimeout: () => { pending = null; }
  };
  runInNewContext(code, { window, document, Math: { random: () => .25 } });
  assert.equal(pending.delay, 6000);
  pending.callback(); pending = null;
  assert.ok(classes.has("is-flying"));
  assert.equal(properties["--bird-start"], "-45px");
  assert.equal(properties["--bird-end"], "100vw");
  handlers["bird:animationend"]({ target: {}, animationName: "bird-flap" });
  assert.ok(classes.has("is-flying"));
  handlers["bird:animationend"]({ target: bird, animationName: "bird-crossing" });
  assert.equal(classes.has("is-flying"), false);
  assert.equal(pending.delay, 29000);
  document.hidden = true; handlers.visibilitychange();
  assert.equal(pending, null);
  document.hidden = false; motion.matches = true; handlers.visibilitychange();
  assert.equal(pending, null);
  motion.matches = false; handlers["motion:change"]();
  assert.equal(pending.delay, 6000);
  pending.callback();
  motion.matches = true; handlers["motion:change"]();
  assert.equal(classes.has("is-flying"), false);
  assert.equal(pending, null);
});

test("the first-time tour waits for privacy preferences before opening", () => {
  const html = readFileSync(join(__dirname, "index.html"), "utf8");
  const code = inlineScripts(html).find(script => script.code.includes('const doneKey = "wiselybet.tour.v1"')).code;
  for (const promptInitiallyOpen of [true, false]) {
    let promptOpen = promptInitiallyOpen, observer;
    const timers = [];
    const nodes = new Map();
    const node = () => ({
      hidden: true, children: [], classList: { add() {}, remove() {}, toggle() {} },
      style: {}, append(child) { this.children.push(child); }, addEventListener() {},
      getBoundingClientRect: () => ({ width: 300, height: 200 }),
      focus() {}, replaceChildren() {}, scrollIntoView() {}
    });
    const document = {
      body: {},
      querySelector(selector) {
        if (selector === ".traffic-overlay") return promptOpen ? {} : null;
        if (!nodes.has(selector)) nodes.set(selector, node());
        return nodes.get(selector);
      },
      createElement: node, addEventListener() {}
    };
    document.querySelector("#age-gate").hidden = true;
    class MutationObserver {
      constructor(callback) { this.callback = callback; observer = this; }
      observe() {}
      disconnect() {}
    }
    runInNewContext(code, {
      document, MutationObserver, URLSearchParams, location: { search: "" },
      localStorage: { getItem: () => null, setItem() {} },
      window: { addEventListener() {}, scrollTo() {}, innerWidth: 320, innerHeight: 568 },
      setTimeout: (callback, delay) => timers.push({ callback, delay })
    });
    if (!promptInitiallyOpen) {
      promptOpen = true;
      const timer = timers.shift();
      assert.equal(timer.delay, 900);
      timer.callback();
    }
    assert.equal(timers.length, 0);
    assert.equal(document.querySelector("#tour-overlay").hidden, true);
    promptOpen = false;
    observer.callback();
    const timer = timers.shift();
    assert.equal(timer.delay, 900);
    timer.callback();
    assert.equal(document.querySelector("#tour-overlay").hidden, false);
  }
});

for (const page of pages) {
  test(`${page}: every inline script parses`, () => {
    for (const { code, line, type } of inlineScripts(readFileSync(join(__dirname, page), "utf8"))) {
      if (/json$/.test(type)) {
        assert.doesNotThrow(() => JSON.parse(code), `${page}: the JSON script on line ${line} is invalid`);
      } else if (/^(text|application)\/(x-)?(javascript|ecmascript)$/.test(type)) {
        try {
          new Script(code, { filename: page, lineOffset: line - 1 });
        } catch (error) {
          assert.fail(`${page}: the inline script starting on line ${line} doesn't parse.\n${error.stack}`);
        }
      } else {
        assert.fail(`${page}: line ${line} has a <script type="${type}"> this test can't check yet`);
      }
    }
  });
}
