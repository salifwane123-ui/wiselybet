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
