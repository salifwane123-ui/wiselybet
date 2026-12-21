const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { runInNewContext } = require("node:vm");

const source = readFileSync(join(__dirname, "parlay-screenshots.js"), "utf8");

test("screenshot review reports unavailable without submitting or modifying saved data", () => {
  const handlers = {}, messages = [], saved = new Map([["parlay_screenshots_v1", "existing data"]]);
  const link = {
    setAttribute() {},
    addEventListener(name, handler) { handlers[name] = handler; }
  };
  const sidebar = {
    querySelector: () => null,
    appendChild(node) { assert.equal(node, link); }
  };
  const document = {
    readyState: "complete",
    querySelector: selector => selector.startsWith("nav") ? sidebar : null,
    createElement: () => link
  };
  const localStorage = {
    getItem: key => saved.get(key),
    setItem() { assert.fail("Unavailable review must not write data"); }
  };
  runInNewContext(source, {
    document, localStorage,
    window: { alert: message => messages.push(message), addParlayScreenshotToTracker() { assert.fail("Must not create a tracker"); } }
  });
  let prevented = false;
  handlers.click({ preventDefault() { prevented = true; } });
  assert.ok(prevented);
  assert.match(messages[0], /unavailable/i);
  assert.match(messages[0], /no screenshots can be submitted or reviewed/i);
  assert.equal(saved.get("parlay_screenshots_v1"), "existing data");
});

test("screenshot availability link initializes after the document is ready", () => {
  let ready, added = false;
  const link = { setAttribute() {}, addEventListener() {} };
  const sidebar = { querySelector: () => null, appendChild() { added = true; } };
  runInNewContext(source, {
    document: {
      readyState: "loading",
      addEventListener(name, handler) { assert.equal(name, "DOMContentLoaded"); ready = handler; },
      querySelector: selector => selector.startsWith("nav") ? sidebar : null,
      createElement: () => link
    },
    window: {}
  });
  assert.equal(added, false);
  ready();
  assert.equal(added, true);
});
