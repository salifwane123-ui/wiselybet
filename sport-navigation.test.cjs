const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { runInNewContext } = require("node:vm");
const soccerSupport = require("./soccer.js");
const html = readFileSync("index.html", "utf8");
const source = html.slice(html.indexOf("    function renderSportNavigation("), html.indexOf("    function normalizeTeamName("));

test("market workspace shortcuts point to existing dashboard sections", () => {
  const $ = require("cheerio").load(html);
  const shortcuts = $(".workspace-shortcuts a").toArray();
  assert.deepEqual(shortcuts.map(link => $(link).attr("href")), ["#game-list", "#player-picks", "#upcoming-games"]);
  for (const link of shortcuts) {
    assert.ok($(link).text().trim());
    assert.equal($($(link).attr("href")).length, 1);
  }
});

test("games are grouped by local date after date and team filters", () => {
  const items = [];
  const node = (tag, className = "", textContent = "") => ({
    tag, className, textContent, children: [],
    append(...children) { this.children.push(...children); },
    replaceChildren(...children) { this.children = children; }
  });
  const matchesElement = { replaceChildren() { items.length = 0; }, append(item) { items.push(item); } };
  const dateSelect = node("select");
  dateSelect.value = "all";
  const teamSearch = { value: "" };
  const context = {
    currentEvents: [], matchesElement, dateSelect, teamSearch, dateFilterElement: {},
    upcomingListElement: node("div"), upcomingCountElement: {}, sportSelect: { value: "tennis" },
    document: { querySelector: () => ({}) }, Option: function (text, value) { this.text = text; this.value = value; },
    element: node, createMatchTeams: event => node("span", "", event.home_team),
    renderUpcomingGames() {}, updatePlayerPropsControls() {}, updateUpcomingLiveScores() {}, isSoccer: () => false
  };
  const dates = html.slice(html.indexOf("    function localDateKey("), html.indexOf("    function renderSportNavigation("));
  const render = html.slice(html.indexOf("    function matchDateKey("), html.indexOf("    const matchupInsightCache"));
  runInNewContext(dates + render, context);
  const events = [
    { id: "later", home_team: "Falcons", commence_time: "2026-12-05T18:00:00" },
    { id: "second", home_team: "Wolves", commence_time: "2026-12-04T20:00:00" },
    { id: "first", home_team: "Falcons", commence_time: "2026-12-04T10:00:00" },
    { id: "unknown", home_team: "Falcons", commence_time: null }
  ];
  context.renderMatches(events);
  const rows = () => items.map(item => item.tag === "h3" ? item.textContent : item.id);
  const firstDay = context.formatDateKey("2026-12-04");
  const secondDay = context.formatDateKey("2026-12-05");
  assert.deepEqual(rows(), [firstDay, "match-first", "match-second", secondDay, "match-later", "Date unavailable", "match-unknown"]);
  teamSearch.value = "Falcons";
  context.renderFilteredMatches();
  assert.deepEqual(rows(), [firstDay, "match-first", secondDay, "match-later", "Date unavailable", "match-unknown"]);
  dateSelect.value = "2026-12-05";
  context.renderFilteredMatches();
  assert.deepEqual(rows(), [secondDay, "match-later"]);
  teamSearch.value = "No matching team";
  context.renderFilteredMatches();
  assert.equal(items.length, 1);
  assert.match(items[0].textContent, /No games match/);
});

test("game feed indicator follows loading, failure and recovery without accepting stale responses", async () => {
  const requests = [];
  const indicator = { dataset: {}, lastElementChild: {}, setAttribute(name, value) { this[name] = value; } };
  const context = {
    gameFeedIndicator: indicator, sportSelect: { value: "basketball_nba" }, oddsRequestId: 0,
    statusElement: {}, refreshButton: {}, matchesElement: { append() {} },
    document: { querySelector: () => ({}) }, bestParlayState: { sport: "basketball_nba" },
    bestParlaySport: () => "basketball_nba", refreshBestParlayIfOld() {}, showSkeletons() {},
    clearOddsView() {}, updatePlayerPropsControls() {}, renderMatches() {}, loadLiveScores() {}, showBanner() {},
    getJson: () => new Promise((resolve, reject) => requests.push({ resolve, reject }))
  };
  const start = html.indexOf("    function setGameFeedState(");
  const end = html.indexOf("    // Guests browse fixtures", start);
  assert.ok(start >= 0 && end > start);
  runInNewContext(html.slice(start, end), context);
  const initial = context.loadGames();
  assert.equal(indicator.dataset.state, "loading");
  requests[0].reject(new Error("Provider quota reached"));
  await initial;
  assert.equal(indicator.dataset.state, "error");
  assert.equal(indicator.lastElementChild.textContent, "Game feed unavailable");
  assert.equal(context.statusElement.textContent, "Provider quota reached");
  const old = context.loadGames();
  const latest = context.loadGames();
  requests[2].resolve([]);
  await latest;
  requests[1].reject(new Error("Old failure"));
  await old;
  assert.equal(indicator.dataset.state, "ready");
  assert.equal(indicator["aria-label"], "Game feed updated");
  assert.equal(context.statusElement.textContent, "0 games");
});

function setup({ hover = true, phone = false, selected = "basketball_nba", leagues = true, triggerTop = phone ? 780 : 350 } = {}) {
  class Node {
    constructor(tag, className = "", text = "") {
      Object.assign(this, { tag, className, textContent: text, children: [], dataset: {}, style: {}, attributes: {}, listeners: {} });
    }
    append(...nodes) { nodes.forEach(node => { node.parent = this; this.children.push(node); }); }
    remove() { if (this.parent) this.parent.children = this.parent.children.filter(node => node !== this); }
    replaceChildren(...nodes) { this.children = nodes; }
    setAttribute(name, value) { this.attributes[name] = value; }
    removeAttribute(name) { delete this.attributes[name]; }
    get classList() { return { contains: name => this.className.split(" ").includes(name) }; }
    addEventListener(name, callback) { this.listeners[name] = callback; }
    contains(node) { return this === node || this.children.some(child => child.contains(node)); }
    focus() { document.activeElement = this; }
    getBoundingClientRect() { return this.className === "soccer-league-panel" ? { width: 260, height: 350 } : { top: triggerTop, bottom: triggerTop + 52, right: phone ? 370 : 200 }; }
    querySelectorAll(selector) {
      const match = node => selector === ".sport-nav-button:not(.soccer-nav-toggle)"
        ? node.className.includes("sport-nav-button") && !node.className.includes("soccer-nav-toggle")
        : selector === '[aria-current="true"]' ? node.attributes["aria-current"] === "true"
        : selector === "button" ? node.tag === "button" : node.className.split(" ").includes(selector.slice(1));
      return this.children.flatMap(child => [...(match(child) ? [child] : []), ...child.querySelectorAll(selector)]);
    }
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  }
  const body = new Node("body");
  const document = { body, activeElement: null, listeners: {},
    getElementById(id) { return body.children.find(node => node.id === id) || null; },
    addEventListener(name, listener) { this.listeners[name] = listener; } };
  const timers = new Map();
  const window = {
    innerWidth: phone ? 390 : 1200, innerHeight: phone ? 844 : 900, listeners: {},
    matchMedia(query) { return { matches: query.includes("max-width") ? phone : hover }; },
    clearTimeout(id) { timers.delete(id); }, setTimeout(callback) { timers.set(callback, callback); return callback; },
    addEventListener(name, listener) { this.listeners[name] = listener; }
  };
  const nav = new Node("nav");
  const select = { value: selected, changes: 0, dispatchEvent() { this.changes++; context.updateSportNavigation(); } };
  const context = { document, window, soccerSupport, tennisSupport: require("./tennis.js"), isSoccer: soccerSupport.isSoccer, sportNavigationElement: nav,
    sportSelect: select, Event: class {}, element: (...args) => new Node(...args) };
  runInNewContext(source, context);
  const sports = [{ key: "basketball_nba", title: "NBA" }, ...(leagues ? Object.entries(soccerSupport.leagues).map(([key, league]) => ({ key, title: league.title })) : [])];
  context.renderSportNavigation(sports);
  return { nav, document, window, select, context, timers,
    group: nav.querySelector(".soccer-nav-group"), toggle: nav.querySelector(".soccer-nav-toggle"), panel: document.getElementById("soccer-league-panel") };
}

test("seven soccer leagues share one Soccer button while NBA remains separate", () => {
  const app = setup();
  assert.equal(app.nav.children.length, 2);
  assert.equal(app.panel.querySelectorAll("button").length, 7);
  assert.equal(app.panel.hidden, true);
  assert.equal(app.toggle.attributes["aria-controls"], "soccer-league-panel");
  const choices = app.panel.querySelectorAll("button");
  assert.equal(choices[0].dataset.code, "EPL");
  assert.equal(choices[0].dataset.region, "England");
  assert.equal(choices[0].attributes["aria-label"], "Premier League, England");
  assert.equal(choices[0].querySelector(".soccer-choice-check").attributes["aria-hidden"], "true");
});

test("click opens, league choice selects and closes, and a second click dismisses", () => {
  const app = setup();
  app.toggle.listeners.click();
  assert.equal(app.panel.hidden, false);
  const choice = app.panel.querySelectorAll("button")[1];
  choice.listeners.click();
  assert.equal(app.select.value, "soccer_spain_la_liga");
  assert.equal(app.select.changes, 1);
  assert.equal(app.panel.hidden, true);
  assert.equal(app.toggle.attributes["aria-current"], "true");
  assert.equal(choice.attributes["aria-current"], "true");
  app.toggle.listeners.click();
  app.toggle.listeners.click();
  assert.equal(app.panel.hidden, true);
});

test("fine-pointer hover opens and leaving closes, while touch does not hover-open", () => {
  const app = setup();
  app.group.listeners.pointerenter();
  assert.equal(app.panel.hidden, false);
  app.group.listeners.pointerleave();
  for (const callback of app.timers.values()) callback();
  assert.equal(app.panel.hidden, true);
  const phone = setup({ hover: false, phone: true });
  phone.group.listeners.pointerenter();
  assert.equal(phone.panel.hidden, true);
  phone.toggle.listeners.click();
  assert.equal(phone.panel.hidden, false);
  assert.ok(Number.parseFloat(phone.panel.style.top) + 350 < 780);
  assert.ok(Number.parseFloat(phone.panel.style.left) + 260 <= 390);
});

test("Escape, outside click and focus departure close; ArrowDown focuses a league", () => {
  const app = setup();
  app.group.listeners.keydown({ key: "ArrowDown", target: app.toggle, preventDefault() {} });
  assert.equal(app.document.activeElement, app.panel.querySelector("button"));
  app.group.listeners.keydown({ key: "Escape", preventDefault() {} });
  assert.equal(app.panel.hidden, true);
  assert.equal(app.document.activeElement, app.toggle);
  app.toggle.listeners.click();
  app.document.listeners.click({ target: {} });
  assert.equal(app.panel.hidden, true);
  app.toggle.listeners.click();
  app.group.listeners.focusout({ relatedTarget: {} });
  assert.equal(app.panel.hidden, true);
});

test("phone menu opens below an inline sports row when there is more space below", () => {
  const app = setup({ phone: true, hover: false, triggerTop: 120 });
  app.toggle.listeners.click();
  assert.equal(app.panel.style.top, "180px");
  assert.equal(app.panel.style.maxHeight, "652px");
});

test("dropdown sport changes update the Soccer selection and preserve the full selector", () => {
  const app = setup({ selected: "soccer_usa_mls" });
  assert.match(app.toggle.attributes["aria-label"], /MLS selected/);
  app.select.value = "basketball_nba";
  app.context.updateSportNavigation();
  assert.equal(app.toggle.attributes["aria-current"], "false");
  assert.equal(setup({ leagues: false }).group, null);
});

test("league menu is outside the sidebar, preserves keyboard and hover handling, and cleans up on rerender", () => {
  const app = setup();
  assert.equal(app.panel.parent, app.document.body);
  assert.equal(app.group.contains(app.panel), false);
  app.toggle.listeners.click();
  const choice = app.panel.querySelector("button");
  app.group.listeners.focusout({ relatedTarget: choice });
  app.document.listeners.click({ target: choice });
  app.document.listeners.scroll({ target: app.panel });
  assert.equal(app.panel.hidden, false);
  app.panel.listeners.keydown({ key: "Escape", preventDefault() {} });
  assert.equal(app.panel.hidden, true);
  assert.equal(app.document.activeElement, app.toggle);
  app.document.activeElement = null;
  app.group.listeners.pointerenter();
  app.group.listeners.pointerleave();
  app.panel.listeners.pointerenter();
  assert.equal(app.timers.size, 0);
  app.panel.listeners.pointerleave();
  for (const callback of app.timers.values()) callback();
  assert.equal(app.panel.hidden, true);
  app.context.renderSportNavigation([{ key: "basketball_nba", title: "NBA" }]);
  assert.equal(app.document.getElementById("soccer-league-panel"), null);
});

test("sport button colors override generic hover styles and retain readable contrast", () => {
  assert.ok(html.includes('#soccer-league-panel .soccer-league-choice:hover:not(:disabled)'));
  assert.ok(html.includes('#sport-navigation .sport-nav-button[aria-current="true"]:hover:not(:disabled)'));
  const luminance = hex => {
    const channels = hex.match(/[\da-f]{2}/gi).map(value => {
      const channel = Number.parseInt(value, 16) / 255;
      return channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4;
    });

    test("tennis stays visible when no tournament is offered and names active tournaments clearly", async () => {
      const start = html.indexOf("async function initialize()");
      const end = html.indexOf('    sportSelect.addEventListener("change", () => {', start);
      assert.ok(start >= 0 && end > start);
      async function initializeWith(sports) {
        const options = [], navigation = [];
        const c = {
          window: { wiselyUser: true }, statusElement: {}, getJson: async () => sports, setGameFeedState() {},
          tennisSupport: require("./tennis.js"), supportedSports: ["basketball_nba"],
          playerPropSports: {}, trackerStatsBySport: {}, marketToTrackerStatBySport: {},
          sportSelect: { replaceChildren() { options.length = 0; }, append(option) { options.push(option); } },
          document: { createElement: () => ({}) }, renderSportNavigation: items => navigation.push(...items),
          refreshButton: {}, loadGames: async () => {}, bestParlaySports: () => [], loadBestParlay: async () => {},
          showBanner: error => { throw new Error(error); }
        };
        runInNewContext(html.slice(start, end), c);
        await c.initialize();
        return { options, navigation, config: c.playerPropSports };
      }
      const base = [{ key: "basketball_nba", title: "NBA", active: true }];
      const empty = await initializeWith(base);
      assert.ok(empty.options.some(option => option.value === "tennis_unavailable" && option.textContent === "Tennis"));
      assert.match(empty.config.tennis_unavailable.unavailable, /no tennis tournaments/i);
      const active = await initializeWith([...base, { key: "tennis_atp_open", title: "ATP Open", active: true }]);
      assert.ok(active.options.some(option => option.value === "tennis_atp_open" && option.textContent === "Tennis · ATP Open"));
      assert.ok(active.navigation.some(sport => sport.title === "Tennis · ATP Open"));
      assert.ok(!active.options.some(option => option.value === "tennis_unavailable"));
    });

    test("unavailable tennis displays an explanation without requesting a nonexistent sport", async () => {
      const start = html.indexOf("    async function loadGames()");
      const end = html.indexOf("    // Guests browse fixtures", start);
      const notices = [], c = {
        sportSelect: { value: "tennis_unavailable" }, oddsRequestId: 0,
        clearOddsView() {}, updatePlayerPropsControls() {}, statusElement: {}, setGameFeedState() {},
        matchesElement: { append: item => notices.push(item) },
        element: (tag, cls, text) => ({ text }), refreshButton: { disabled: true },
        getJson: () => { throw new Error("Unexpected provider request"); }
      };
      runInNewContext(html.slice(start, end), c);
      await c.loadGames();
      assert.match(c.statusElement.textContent, /no tennis tournaments/i);
      assert.match(notices[0].text, /reload/i);
      assert.equal(c.refreshButton.disabled, false);
    });
    return channels[0] * .2126 + channels[1] * .7152 + channels[2] * .0722;
  };
  for (const [text, background] of [
    ["edf2e8", "263420"], ["e1f2c9", "2b3d20"],
    ["26331f", "edf3e5"], ["29420f", "e3edcf"],
    ["edf2e8", "171e18"], ["b3bfb0", "171e18"], ["b3bfb0", "2b3d20"],
    ["59674e", "ffffff"], ["59674e", "e3edcf"]
  ]) {
    const values = [luminance(text), luminance(background)].sort((a, b) => b - a);
    assert.ok((values[0] + .05) / (values[1] + .05) >= 4.5);
  }
  assert.match(html, /background: #171e18; color: #edf2e8; border-color: #40503b/);
});
