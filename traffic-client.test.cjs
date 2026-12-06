const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { runInNewContext } = require("node:vm");
const { webcrypto } = require("node:crypto");
const code = readFileSync(require("node:path").join(__dirname, "traffic.js"), "utf8");

function openPage(storage, requests, options = {}) {
  let overlay = null;
  const preferences = { addEventListener(type, handler) { this.handler = handler; }, focus() {} };
  const document = {
    activeElement: preferences,
    head: { append() {} },
    body: { hasAttribute: name => name === "data-traffic-preferences-only" && Boolean(options.preferencesOnly),
      append(node) { if (node.className === "traffic-overlay") overlay = node; } },
    createElement() {
      return {
        listeners: {},
        addEventListener(type, handler) { this.listeners[type] = handler; },
        querySelector(selector) {
          if (selector === "button") return { focus() {} };
          if (selector === ".traffic-error") return { hidden: true };
        },
        remove() { overlay = null; },
        setAttribute() {}
      };
    },
    querySelector(selector) { return selector === ".traffic-overlay" ? overlay : null; },
    querySelectorAll() { return [preferences]; }
  };
  const window = {}; window.top = options.embedded ? {} : window;
  const localStorage = {
    getItem: () => storage.value || null,
    setItem: (key, value) => { if (options.blocked) throw new Error("storage blocked"); storage.value = value; },
    removeItem: () => { delete storage.value; }
  };
  runInNewContext(code, {
    window, document, localStorage, crypto: webcrypto, Uint8Array, Date,
    fetch: async (url, init) => { requests.push({ url, ...init }); return { ok: true }; },
    console
  });
  return {
    preferences,
    hasDialog: () => Boolean(overlay),
    choose(choice) { overlay.listeners.click({ target: { closest: () => ({ dataset: { choice } }) } }); }
  };
}

test("consent gates page opens, withdrawal stops them, and embedded pages do not count", () => {
  const storage = {}, requests = [];
  let page = openPage(storage, requests);
  assert.equal(page.hasDialog(), true);
  assert.equal(requests.length, 0);
  page.choose("allow");
  assert.equal(requests.length, 1);
  const first = JSON.parse(requests[0].body);
  assert.equal(requests[0].credentials, "omit");
  assert.match(first.id, /^[a-f0-9]{32}$/);
  page = openPage(storage, requests);
  assert.equal(requests.length, 2);
  assert.equal(JSON.parse(requests[1].body).id, first.id);
  openPage(storage, requests, { embedded: true });
  assert.equal(requests.length, 2);
  page.preferences.handler();
  page.choose("deny");
  assert.deepEqual(JSON.parse(storage.value), { choice: "deny" });
  page = openPage(storage, requests);
  assert.equal(page.hasDialog(), false);
  assert.equal(requests.length, 2);
});

test("a visitor can continue without tracking if browser storage is blocked", () => {
  const requests = [];
  const page = openPage({}, requests, { blocked: true });
  page.choose("deny");
  assert.equal(page.hasDialog(), false);
  assert.equal(requests.length, 0);
});

test("the privacy page lets visitors change their choice without prompting or counting a page view", () => {
  const requests = [], storage = { value: JSON.stringify({ choice: "allow", id: "a".repeat(32), created: Date.now() }) };
  const page = openPage(storage, requests, { preferencesOnly: true });
  assert.equal(page.hasDialog(), false);
  assert.equal(requests.length, 0);
  page.preferences.handler();
  assert.equal(page.hasDialog(), true);
  page.choose("deny");
  assert.deepEqual(JSON.parse(storage.value), { choice: "deny" });
  assert.equal(requests.length, 0);
  page.preferences.handler();
  page.choose("allow");
  assert.equal(JSON.parse(storage.value).choice, "allow");
  assert.equal(requests.length, 0);
  openPage(storage, requests);
  assert.equal(requests.length, 1);
});
