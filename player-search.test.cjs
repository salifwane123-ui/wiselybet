const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { runInNewContext } = require("node:vm");
const playerSearch = require("./player-search.js");
const soccerSupport = require("./soccer.js");
const html = readFileSync("index.html", "utf8");
const server = readFileSync("server.mjs", "utf8");
const between = (source, start, end) => {
  const from = source.indexOf(start), to = source.indexOf(end, from);
  assert.ok(from >= 0 && to > from, `${start} … ${end}`);
  return source.slice(from, to);
};
// Objects built inside a vm context have that context's prototypes; compare plain copies.
const plain = value => JSON.parse(JSON.stringify(value));
const trackControls = node => ({
  trackerStatsBySport: { basketball_nba: [] },
  createTrackControls(group, sport, eventId, market) {
    const button = node("button", "track-toggle", "Track");
    const form = node("div", "track-form");
    const hint = node("p", "track-hint");
    form.hidden = true;
    hint.hidden = true;
    button.addEventListener("click", () => { form.hidden = !form.hidden; });
    button.trackArgs = [group.player, sport, eventId, market];
    return { button, form, hint };
  }
});

const roster = [
  "Shai Gilgeous-Alexander", "Darius Garland", "Jalen Brunson", "Jalen Green", "Jay Huff", "LeBron James",
  "Giannis Antetokounmpo", "Karl-Anthony Towns", "Luka Dončić", "Josh Allen", "Josh Hines-Allen", "Travis Kelce",
  "Ja'Marr Chase", "Amon-Ra St. Brown", "Patrick Mahomes", "Michael Porter Jr.", "Martin Ødegaard"
].map(name => ({ name, search: playerSearch.prepare(name) }));
const names = (query, limit) => playerSearch.rank(roster, query, limit).results.map(entry => entry.name);

test("player dashboards show actual market data and label missing history rather than sample statistics", () => {
  const node = (tag, cls, text = "") => ({
    tag, cls, textContent: text, children: [], dataset: {}, style: {}, attributes: {}, handlers: {},
    append(...items) { this.children.push(...items); },
    replaceChildren(...items) { this.children = items; },
    setAttribute(key, value) { this.attributes[key] = value; },
    addEventListener(type, handler) { this.handlers[type] = handler; }
  });
  const context = {
    element: node,
    ...trackControls(node),
    document: { createElementNS: (namespace, tag) => ({ ...node(tag, ""), setAttribute() {} }), createTextNode: text => node("#text", "", text) },
    footballSupport: { anytimeMarket: "player_anytime_td" }, rotowireProjectionUrls: {},
    marketHeatClass: () => "heat-warm", createPublicPickReview: () => node("div", "public-pick-review"),
    createPickVisual: () => node("span", "visual"),
    createTeamIdentity: team => node("span", "team-identity", team.name),
    createFollowButton: () => node("button", "follow"),
    createLockedButton: label => node("a", "locked", label),
    formatAmericanOdds: price => `price:${price}`,
    propMarketSelect: { value: "player_points", selectedOptions: [{ textContent: "Points" }] },
    window: { wiselyPremium: true }
  };
  runInNewContext(between(html, "    function renderPropOddsHistory(", "    async function loadPlayerProps("), context);
  const line = { point: 20.5, sides: new Map([
    ["over", { price: 1.7, bookmaker: "Book A", impliedProbability: .6 }],
    ["under", { price: 2.2, bookmaker: "Book B", impliedProbability: .4 }]
  ]) };
  const secondLine = { point: 21.5, sides: new Map([["over", { price: 2, bookmaker: "Book C" }]]) };
  const thirdLine = { point: 22.5, sides: new Map([["over", { price: 3, bookmaker: "Book D" }]]) };
  const card = context.createPropDashboard({ player: "Player", lines: [line, secondLine, thirdLine] }, "basketball_nba",
    { home_team: "Home", away_team: "Away" }, "player_points", "game", 0);
  const text = item => [item.textContent, ...item.children.flatMap(child => text(child))];
  const shown = text(card);
  assert.ok(shown.includes("Player"));
  assert.ok(shown.includes("20.5"));
  assert.ok(shown.includes("Book A"));
  assert.ok(shown.includes("Best at Book C"));
  assert.ok(!shown.includes("Best at Book D"));
  assert.ok(shown.includes("Showing 2 of 3 lines"));
  assert.ok(shown.includes("Over"));
  assert.ok(shown.includes("Under"));
  assert.ok(shown.includes("Unavailable"));
  assert.ok(shown.includes("price:1.7"));
  assert.ok(shown.some(value => value.includes("unavailable for this sport or market")));
  assert.ok(shown.includes("Odds history is temporarily unavailable."));
  const linesPanel = card.children[0].children[1].children[1];
  const profile = card.children[0].children[0];
  const actions = profile.children.find(child => child.cls === "prop-dashboard-actions");
  const trackButton = actions.children.find(child => child.cls === "track-toggle");
  assert.deepEqual(trackButton.trackArgs, ["Player", "basketball_nba", "game", "player_points"]);
  assert.equal(card.children[1].hidden, true);
  trackButton.handlers.click();
  assert.equal(card.children[1].hidden, false);
  context.window.wiselyPremium = false;
  const lockedCard = context.createPropDashboard({ player: "Player", lines: [line] }, "basketball_nba",
    { home_team: "Home", away_team: "Away" }, "player_points", "game", 0);
  assert.ok(text(lockedCard).includes("🔒 Track"));
  assert.equal(lockedCard.children.length, 1);
  context.window.wiselyPremium = true;
  const unsupportedCard = context.createPropDashboard({ player: "Player", lines: [line] }, "unsupported",
    { home_team: "Home", away_team: "Away" }, "player_points", "game", 0);
  assert.ok(!text(unsupportedCard).includes("Track"));
  assert.equal(unsupportedCard.children.length, 1);
  assert.equal(linesPanel.children.filter(child => child.cls === "prop-line").length, 2);
  const historyPanel = linesPanel.children.find(child => child.tag === "details");
  assert.ok(text(historyPanel).includes("Odds history"));
  historyPanel.open = true;
  historyPanel.handlers.toggle();
  const redrawnCard = context.createPropDashboard({ player: "Player", lines: [line] }, "basketball_nba",
    { home_team: "Home", away_team: "Away" }, "player_points", "game", 0);
  assert.equal(redrawnCard.children[0].children[1].children[1].children.find(child => child.tag === "details").open, true);
  const totalLine = context.createPropLine({ player: "Game" }, line, "totals", "basketball_nba", {}, true);
  assert.ok(text(totalLine).includes("Over"));
  assert.ok(text(totalLine).includes("Under"));
  assert.ok(!totalLine.children.some(child => child.cls === "public-pick-review"));
  const winnerLine = context.createPropLine({ player: "Player" },
    { sides: new Map([["Player", { price: 2, bookmaker: "Book A" }]]) }, "match_winner", "tennis", {}, false);
  assert.ok(text(winnerLine).includes("Win"));
  assert.equal(winnerLine.children.filter(child => child.cls === "prop-side").length, 1);
  const touchdownLine = context.createPropLine({ player: "Player" }, line, "player_anytime_td", "americanfootball_nfl", {}, false);
  assert.ok(text(touchdownLine).includes("Yes"));
  assert.ok(text(touchdownLine).includes("No"));
  assert.equal(card.dataset.player, "player");
  assert.ok(!html.includes('<script src="/player-stats.js"></script>'));
  assert.ok(!html.includes('<script src="/player-card-enhanced.js"></script>'));

  const history = node("section", "");
  const quote = { player: "Player", point: 20.5, side: "over", bookmaker: "Book A", price: 1.7 };
  context.renderPropOddsHistory(history, { available: true, samples: [
    { observedAt: "2026-01-01T10:00:00Z", quotes: [quote] },
    { observedAt: "2026-01-01T10:15:00Z", quotes: [{ ...quote, bookmaker: "Other", price: 2 }] },
    { observedAt: "2026-01-01T10:30:00Z", quotes: [{ ...quote, price: 1.8 }] }
  ] }, "Player", line, ["over", line.sides.get("over")]);
  assert.ok(history.children.some(child => child.tag === "svg"));
  assert.ok(text(history).some(value => value.includes("price:1.7 to price:1.8")));
  const performance = node("section", "");
  context.renderPropPerformance(performance, { scope: "current NFL season", checkedAt: "2026-01-01T10:00:00Z", games: [
    { date: "2025-12-01T00:00:00Z", home: true, opponent: { name: "Kansas City Chiefs", abbreviation: "KC" }, isNextOpponent: true, score: [27, 20], stats: { passing_yards: 200, rushing_yards: 20 } },
    { date: "2025-11-24T00:00:00Z", stats: { passing_yards: 100 } }
  ] }, "player_pass_rush_yds", "americanfootball_nfl");
  assert.ok(text(performance).includes("220"));
  assert.ok(!text(performance).includes("100"));
  assert.ok(text(performance).some(value => value.includes("across 1 reported game")));
  const wrapper = performance.children[0], controls = wrapper.children[0], chart = wrapper.children[1];
  assert.ok(text(chart).includes("KC"));
  const graph = chart.children[0].children[0];
  const column = graph.children[2].children[0];
  const bar = column.children[0].children[1];
  assert.match(bar.attributes["aria-label"], /Home vs Kansas City Chiefs, team score 27–20/);
  assert.match(bar.attributes["aria-label"], /next opponent/);
  assert.match(column.cls, /is-next-opponent/);
  assert.equal(graph.children[1].children[0].textContent, "220");
  assert.equal(graph.children[1].children[0].style.top, graph.children[2].children[1].children[0].style.top);
  assert.match(bar.cls, /is-above/);
  bar.handlers.click();
  assert.match(chart.children[1].textContent, /Kansas City Chiefs/);
  controls.children[2].handlers.click();
  assert.ok(text(chart).some(value => value.includes("No reported games")));
  assert.equal(controls.children[2].attributes["aria-pressed"], "true");
  controls.children[1].handlers.click();
  assert.ok(text(chart).includes("220"));
  const missing = node("section", "");
  context.renderPropPerformance(missing, { scope: "current NFL season", games: [
    { date: "2025-11-24T00:00:00Z", stats: { passing_yards: 100 } }
  ] }, "player_pass_rush_yds");
  assert.ok(text(missing).some(value => value.includes("recent games returned")));

  const negative = node("section", "");
  const negativeData = { scope: "current NFL season", checkedAt: "2026-01-01T10:00:00Z", games: [
    { date: "2025-12-01", home: false, opponent: { name: "Kansas City Chiefs", abbreviation: "KC" }, stats: { rushing_yards: -2 } },
    { date: "2025-11-24", home: null, opponent: null, stats: { rushing_yards: 0 } }
  ] };
  context.renderPropPerformance(negative, negativeData, "player_rush_yds", "americanfootball_nfl", "player-key");
  const negWrapper = negative.children[0], negControls = negWrapper.children[0], negResult = negWrapper.children[1];
  assert.ok(text(negResult).includes("-2"));
  assert.ok(text(negResult).includes("Opponent unavailable"));
  const negGraph = negResult.children[0].children[0];
  const negativeBars = negGraph.children[2].children.filter(column => column.cls.split(" ").includes("prop-performance-column")).map(column => column.children[0].children[1]);
  assert.match(negativeBars[0].cls, /is-above/);
  assert.doesNotMatch(negativeBars[1].cls, /is-above/);
  assert.match(negativeBars[1].attributes["aria-label"], /below average/);
  assert.ok(text(negResult).some(value => value.includes("Average: -1 ")));
  const allLine = negGraph.children[2].children[2].children[0].style.top;
  assert.equal(negGraph.children[1].children[0].textContent, "-1");
  assert.equal(negGraph.children[1].children[0].style.top, allLine);
  assert.ok(Math.abs(parseFloat(allLine) - (2 / 3.3 * 100)) < 0.001);
  negControls.children[2].handlers.click();
  assert.ok(text(negResult).some(value => value.includes("unknown venue")));
  assert.ok(text(negResult).some(value => value.includes("Average: -2 ")));
  const awayGraph = negResult.children[0].children[0];
  assert.notEqual(awayGraph.children[2].children[1].children[0].style.top, allLine);
  assert.ok(Math.abs(parseFloat(awayGraph.children[2].children[1].children[0].style.top) - (3 / 3.3 * 100)) < 0.001);
  assert.equal(awayGraph.children[1].children[0].textContent, "-2");
  assert.equal(awayGraph.children[1].children[0].style.top, awayGraph.children[2].children[1].children[0].style.top);
  assert.match(awayGraph.children[2].children[0].children[0].children[1].cls, /is-above/);
  const redrawn = node("section", "");
  context.renderPropPerformance(redrawn, negativeData, "player_rush_yds", "americanfootball_nfl", "player-key");
  assert.equal(redrawn.children[0].children[0].children[2].attributes["aria-pressed"], "true");
  assert.ok(!text(redrawn).includes("Opponent unavailable"));

  const ten = node("section", "");
  const tenGames = Array.from({ length: 10 }, (_, index) => ({
    date: `2026-11-${String(index + 1).padStart(2, "0")}`, home: index % 2 === 0,
    opponent: { name: index === 3 ? "Kansas City Chiefs" : "Other Team", abbreviation: "KC" },
    isNextOpponent: index === 3, stats: { rushing_yards: index }
  }));
  context.renderPropPerformance(ten, { scope: "current NFL season", checkedAt: "2026-12-01T00:00:00Z", games: tenGames },
    "player_rush_yds", "americanfootball_nfl");
  const tenResult = ten.children[0].children[1], viewport = tenResult.children[0];
  const tenGraph = viewport.children[0];
  assert.equal(tenGraph.children[2].children.filter(item => item.cls.split(" ").includes("prop-performance-column")).length, 10);
  assert.match(tenGraph.cls, /is-dense/);
  assert.equal(viewport.tabIndex, 0);
  assert.equal(tenGraph.children[2].children.filter(item => item.cls.includes("is-next-opponent")).length, 1);
  assert.equal(tenGraph.children[1].children[0].textContent, "4.5");
  assert.equal(tenGraph.children[1].children[0].style.top, tenGraph.children[2].children[10].children[0].style.top);
});

test("player dashboards load automatically, deduplicate redraws and retry rate limits in sequence", async () => {
  const node = (tag, cls, text = "") => ({
    tag, cls, textContent: text, children: [], dataset: {}, style: {}, isConnected: true,
    append(...items) { this.children.push(...items); },
    replaceChildren(...items) { this.children = items; },
    setAttribute() {}, addEventListener() {},
    remove() { this.removed = true; }
  });
  const calls = [], timers = [];
  const context = {
    URLSearchParams, AbortSignal, element: node,
    ...trackControls(node),
    document: { hidden: false },
    footballSupport: { anytimeMarket: "player_anytime_td" }, rotowireProjectionUrls: {},
    sportSelect: { value: "basketball_nba" },
    propEventSelect: { value: "game" },
    playerPicksElement: { hidden: false },
    createPickVisual: () => node("span", "visual"),
    createFollowButton: () => node("button", "follow"),
    createLockedButton: () => node("a", "locked"),
    formatAmericanOdds: String,
    propMarketSelect: { value: "player_points", selectedOptions: [{ textContent: "Points" }] },
    window: { wiselyPremium: true, setTimeout: (callback, delay) => timers.push({ callback, delay }) },
    getJson: async path => {
      calls.push(path);
      if (calls.length === 1) throw Object.assign(new Error("Busy"), { status: 429 });
      return { scope: "previous 120 days", checkedAt: new Date().toISOString(),
        games: [{ date: "2026-12-01", stats: { pts: 25 } }] };
    }
  };
  runInNewContext(between(html, "    function renderPropOddsHistory(", "    async function loadPlayerProps("), context);
  const line = { point: 20.5, sides: new Map() };
  const dashboard = player => context.createPropDashboard({ player, lines: [line] }, "basketball_nba",
    { home_team: "Boston Celtics", away_team: "New York Knicks", commence_time: "2026-12-05T00:00:00Z" }, "player_points", "game", 0)
    .children[0].children[1].children[0];
  const first = dashboard("Jaylen Brown");
  first.isConnected = false;
  const redrawn = dashboard("Jaylen Brown");
  const second = dashboard("Another Player");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.length, 1, "The second player waits while the provider is rate-limited");
  assert.match(calls[0], /^\/api\/player-performance\?/);
  assert.equal(timers[0].delay, 65000);
  assert.match(redrawn.children[1].textContent, /continue automatically/);
  assert.equal(redrawn.children.some(child => child.tag === "button"), false);
  timers[0].callback();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.length, 3, "The redrawn card shares the same request");
  const text = item => [item.textContent, ...item.children.flatMap(child => text(child))];
  assert.ok(text(redrawn).some(value => value.includes("Average: 25")));
  assert.ok(text(second).some(value => value.includes("Average: 25")));
  assert.ok(!text(first).some(value => value.includes("Average: 25")));
  const cached = dashboard("Jaylen Brown");
  assert.ok(text(cached).some(value => value.includes("Average: 25")));
  assert.equal(calls.length, 3);
});

test("automatic player statistics show provider errors without inventing results", async () => {
  const node = (tag, cls, text = "") => ({
    tag, cls, textContent: text, children: [], dataset: {}, isConnected: true,
    append(...items) { this.children.push(...items); }, setAttribute() {}, addEventListener() {}
  });
  const context = {
    URLSearchParams, AbortSignal, element: node, document: { hidden: false },
    ...trackControls(node),
    footballSupport: { anytimeMarket: "player_anytime_td" }, rotowireProjectionUrls: {},
    sportSelect: { value: "basketball_nba" }, propEventSelect: { value: "game" }, playerPicksElement: { hidden: false },
    createPickVisual: () => node("span", "visual"), createFollowButton: () => node("button", "follow"),
    createLockedButton: () => node("a", "locked"), formatAmericanOdds: String,
    propMarketSelect: { value: "player_points", selectedOptions: [{ textContent: "Points" }] }, window: { wiselyPremium: true },
    getJson: async () => { throw new Error("Statistics provider rejected account access."); }
  };
  runInNewContext(between(html, "    function renderPropOddsHistory(", "    async function loadPlayerProps("), context);
  const card = context.createPropDashboard({ player: "Player", lines: [{ point: 20.5, sides: new Map() }] }, "basketball_nba",
    { home_team: "Home", away_team: "Away", commence_time: "2026-12-05T00:00:00Z" }, "player_points", "game", 0);
  await new Promise(resolve => setImmediate(resolve));
  const performance = card.children[0].children[1].children[0];
  assert.match(performance.children[1].textContent, /rejected account access/);
  assert.ok(!performance.children.some(child => child.textContent.includes("Average:")));
});

test("automatic statistics skip queued players after changing games", async () => {
  const node = (tag, cls, text = "") => ({
    tag, cls, textContent: text, children: [], dataset: {}, isConnected: true,
    append(...items) { this.children.push(...items); }, setAttribute() {}, addEventListener() {}, remove() {}
  });
  let finishFirst;
  const calls = [];
  const data = { scope: "previous 120 days", checkedAt: new Date().toISOString(), games: [] };
  const context = {
    URLSearchParams, AbortSignal, element: node, document: { hidden: false },
    ...trackControls(node),
    footballSupport: { anytimeMarket: "player_anytime_td" }, rotowireProjectionUrls: {},
    sportSelect: { value: "basketball_nba" }, propEventSelect: { value: "old" }, playerPicksElement: { hidden: false },
    createPickVisual: () => node("span", "visual"), createFollowButton: () => node("button", "follow"),
    createLockedButton: () => node("a", "locked"), formatAmericanOdds: String,
    propMarketSelect: { value: "player_points", selectedOptions: [{ textContent: "Points" }] }, window: { wiselyPremium: true },
    getJson: path => {
      calls.push(path);
      return calls.length === 1 ? new Promise(resolve => { finishFirst = resolve; }) : Promise.resolve(data);
    }
  };
  runInNewContext(between(html, "    function renderPropOddsHistory(", "    async function loadPlayerProps("), context);
  const event = { home_team: "Home", away_team: "Away", commence_time: "2026-12-05T00:00:00Z" };
  const make = (name, id) => context.createPropDashboard({ player: name, lines: [{ point: 20.5, sides: new Map() }] },
    "basketball_nba", event, "player_points", id, 0).children[0].children[1].children[0];
  const first = make("First Player", "old"), queued = make("Queued Player", "old");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.length, 1);
  first.isConnected = false;
  queued.isConnected = false;
  context.propEventSelect.value = "new";
  const current = make("Current Player", "new");
  finishFirst(data);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.length, 2);
  assert.match(calls[1], /Current\+Player/);
  assert.ok(current.children.some(child => child.textContent.includes("No values")));
});

test("names are compared without accents, punctuation, case or generational suffixes", () => {
  assert.equal(playerSearch.normalize("Luka Dončić"), "luka doncic");
  assert.equal(playerSearch.normalize("Martin Ødegaard"), "martin odegaard");
  assert.equal(playerSearch.normalize("P.J. Washington"), "pj washington");
  assert.equal(playerSearch.normalize("Ja'Marr Chase"), "jamarr chase");
  assert.equal(playerSearch.normalize("Amon-Ra St. Brown"), "amon ra st brown");
  assert.deepEqual(playerSearch.prepare("Michael Porter Jr.").tokens, ["michael", "porter"]);
  assert.deepEqual(playerSearch.prepare("Jr").tokens, ["jr"]);
  assert.equal(playerSearch.score("luka doncic", "Luka Dončić"), 100);
  assert.equal(playerSearch.score("michael porter", "Michael Porter Jr."), 100);
});

test("similar names are found by first name, typo, initials, run-together or partial spelling", () => {
  assert.deepEqual(names("jalen"), ["Jalen Brunson", "Jalen Green"]);
  assert.equal(names("lebrn")[0], "LeBron James");
  assert.equal(names("antetokoum")[0], "Giannis Antetokounmpo");
  assert.equal(names("travis kelsey")[0], "Travis Kelce");
  assert.equal(names("pat mahomes")[0], "Patrick Mahomes");
  assert.equal(names("sga")[0], "Shai Gilgeous-Alexander");
  assert.equal(names("kat")[0], "Karl-Anthony Towns");
  assert.equal(names("jalenbrun")[0], "Jalen Brunson");
  assert.equal(names("gilgeousalexander")[0], "Shai Gilgeous-Alexander");
  assert.equal(names("jamarr")[0], "Ja'Marr Chase");
  assert.equal(names("st. brown")[0], "Amon-Ra St. Brown");
  assert.equal(names("odegaard")[0], "Martin Ødegaard");
  assert.deepEqual(names("josh allen").slice(0, 2), ["Josh Allen", "Josh Hines-Allen"]);
});

test("a run-together query must start at a word, and short words don't match inside longer ones", () => {
  assert.ok(!names("sga").includes("Darius Garland"));
  assert.deepEqual(names("son"), []);
  assert.deepEqual(playerSearch.rank(roster, "zzzz"), { results: [], approximate: false, total: 0 });
  assert.deepEqual(playerSearch.rank(roster, "   "), { results: [], approximate: false, total: 0 });
});

test("partial matches are only offered, marked approximate, when nothing matches the whole name", () => {
  const reply = playerSearch.rank(roster, "jay brunson");
  assert.equal(reply.approximate, true);
  assert.equal(reply.results[0].name, "Jalen Brunson");
  assert.ok(reply.results.some(entry => entry.name === "Jay Huff"));
  assert.equal(playerSearch.rank(roster, "jalen").approximate, false);
  const limited = playerSearch.rank(roster, "jalen", 1);
  assert.equal(limited.results.length, 1);
  assert.equal(limited.total, 2);
});

const directory = {};
runInNewContext([
  between(server, "const rosterGroupNotes =", "function espnTeamList("),
  between(server, "function playerDirectoryEntries(", "async function playerDirectoryTeams("),
  between(server, "function normalizeTeamName(", "function teamsMatch("),
  "result.playerDirectoryEntries = playerDirectoryEntries;"
].join("\n"), { soccerSupport, playerSearch, result: directory });

test("college football matching recognizes a provider's school name without matching other cities", () => {
  const context = { soccerSupport };
  runInNewContext(between(server, "function normalizeTeamName(", "async function verifyPerformanceSeason("), context);
  const school = { displayName: "Montana State Bobcats", shortDisplayName: "Montana St", name: "Bobcats", location: "Montana State" };
  assert.equal(context.teamsMatch(school, "Montana State", "americanfootball_ncaaf"), true);
  assert.equal(context.teamsMatch(school, "Montana", "americanfootball_ncaaf"), false);
  assert.equal(context.teamsMatch(school, "Montana State", "basketball_nba"), false);
});

test("the server's player directory lists every rostered player with team names for matching games", () => {
  const teams = [
    { id: "12", displayName: "LA Clippers", shortDisplayName: "Clippers", location: "LA", name: "Clippers", color: "123456",
      logos: [{ href: "https://example.test/dark.png", rel: ["dark"] }, { href: "https://example.test/logo.png", rel: ["default"] }] },
    { id: "1", displayName: "LSU Tigers", shortDisplayName: "LSU", location: "LSU", name: "Tigers" },
    { id: "2", displayName: "Auburn Tigers", shortDisplayName: "Auburn", location: "Auburn", name: "Tigers" },
    { id: "3", displayName: "Missing Roster", location: "Missing", name: "Roster" }
  ];
  const rosters = [
    { athletes: [
      { id: "7", displayName: "Kawhi Leonard", position: { abbreviation: "F" }, jersey: "2", headshot: { href: "https://example.test/kawhi.png" } },
      { id: "7", displayName: "Kawhi Leonard" },
      { id: "8", fullName: "James Harden" },
      { id: "9" }
    ] },
    { athletes: [
      { position: "offense", items: [{ id: "20", displayName: "Garrett Nussmeier", position: { abbreviation: "QB" }, jersey: "13" }] },
      { position: "practiceSquad", items: [{ id: "21", displayName: "Practice Player", position: { abbreviation: "WR" } }] }
    ] },
    { athletes: [{ position: "injuredReserveOrOut", items: [{ id: "30", displayName: "Hurt Player" }] }] },
    null
  ];
  const players = plain(directory.playerDirectoryEntries("americanfootball_ncaaf", teams, rosters));
  assert.deepEqual(players.map(player => player.name), ["Kawhi Leonard", "James Harden", "Garrett Nussmeier", "Practice Player", "Hurt Player"]);
  const { search, ...kawhi } = players[0];
  assert.deepEqual(search.tokens, ["kawhi", "leonard"]);
  assert.deepEqual(kawhi, { name: "Kawhi Leonard", team: "LA Clippers", teamNames: ["LA Clippers", "Clippers"], nickname: "Clippers",
    teamColor: "123456", teamLogo: "https://example.test/logo.png", position: "F", jersey: "2", headshot: "https://example.test/kawhi.png", note: "" });
  // Two teams are the Tigers, so neither nickname is enough to find a game.
  assert.equal(players[2].nickname, "");
  assert.equal(players[2].teamLogo, "");
  assert.deepEqual(players[2].teamNames, ["LSU Tigers", "LSU"]);
  assert.equal(players[3].note, "Practice squad");
  assert.equal(players[4].note, "Injured reserve/out");

  const soccer = plain(directory.playerDirectoryEntries("soccer_epl", [
    { id: "349", displayName: "AFC Bournemouth", shortDisplayName: "Bournemouth", location: "Bournemouth", name: "AFC Bournemouth" }
  ], [{ athletes: [{ id: "1", displayName: "Antoine Semenyo", position: { abbreviation: "F" } }] }]));
  assert.equal(soccer[0].nickname, "");
  assert.deepEqual(soccer[0].teamNames, ["AFC Bournemouth", "Bournemouth"]);
});

test("pick visuals use matching roster photos, real jersey numbers and game team logos", async () => {
  const node = (tag, cls, text = "") => ({
    tag, cls, textContent: text, children: [], attrs: {}, events: {}, style: {}, dataset: {},
    setAttribute(name, value) { this.attrs[name] = value; },
    append(...items) { this.children.push(...items); },
    addEventListener(name, fn) { this.events[name] = fn; },
    remove() { this.removed = true; }
  });
  let requests = 0;
  const c = {
    tennisSupport: require("./tennis.js"),
    element: node, document: { createElementNS: (namespace, tag) => node(tag) },
    playerSearch, soccerSupport, isSoccer: soccerSupport.isSoccer, URLSearchParams, console,
    localDateKey: () => "2026-01-01",
    getJson: async () => {
      requests += 1;
      return { results: [
        { name: "Alex Smith", team: "Los Angeles Clippers", teamNames: ["LA Clippers"], nickname: "Clippers",
          jersey: "00", teamColor: "123456", teamLogo: "https://example.test/logo.png", headshot: "https://example.test/face.png" },
        { name: "Alex Smith", team: "Other Team", teamNames: ["Other Team"], jersey: "12" },
        { name: "No Number", team: "LA Clippers", teamNames: ["LA Clippers"], jersey: "", headshot: "https://example.test/no-number.png" },
        { name: "No Photo", team: "LA Clippers", teamNames: ["LA Clippers"], jersey: "13", teamColor: "123456", teamLogo: "https://example.test/logo.png", headshot: "" }
      ] };
    },
    fetchLiveGame: async () => ({ teams: [{ name: "LA Clippers", logo: "https://example.test/logo.png" }] })
  };
  runInNewContext([
    between(html, "    function normalizeTeamName(", "    function createTeamIdentity(")
  ].join("\n"), c);
  const numbers = [], photoNumbers = [], failedPhotoNumbers = [], wrongNumbers = [], missingNumbers = [], noPhotoNumbers = [];
  const player = c.createPickVisual({ name: "Alex Smith", sport: "basketball_nba", home: "LA Clippers", away: "Lakers",
    onJersey: number => numbers.push(number), onPhotoJersey: number => photoNumbers.push(number) });
  const failedPhoto = c.createPickVisual({ name: "Alex Smith", sport: "basketball_nba", home: "LA Clippers", away: "Lakers",
    onPhotoJersey: number => failedPhotoNumbers.push(number) });
  const wrongGame = c.createPickVisual({ name: "Alex Smith", sport: "basketball_nba", home: "Bulls", away: "Lakers", onJersey: number => wrongNumbers.push(number) });
  const missing = c.createPickVisual({ name: "No Number", sport: "basketball_nba", home: "LA Clippers", away: "Lakers",
    onPhotoJersey: number => missingNumbers.push(number) });
  const noPhoto = c.createPickVisual({ name: "No Photo", sport: "basketball_nba", home: "LA Clippers", away: "Lakers",
    onPhotoJersey: number => noPhotoNumbers.push(number) });
  const team = c.createPickVisual({ name: "LA Clippers", sport: "basketball_nba", home: "LA Clippers", away: "Lakers",
    date: "2026-01-01", kind: "team" });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(requests, 3, "copies share the roster lookup");
  assert.equal(player.children[0].children[1].textContent, "00");
  assert.deepEqual(numbers, ["00"], "the tracker receives the verified jersey number");
  assert.deepEqual(wrongNumbers, [], "a number is not shown for a different game's player");
  assert.equal(player.children[0].children[0].attrs.fill, "#123456");
  assert.equal(player.children[1].src, "https://example.test/face.png");
  assert.deepEqual(photoNumbers, [], "the photo badge waits until the image has loaded");
  player.children[1].events.load();
  assert.deepEqual(photoNumbers, ["00"], "the loaded photo receives the verified jersey number");
  assert.equal(player.children[0].style.display, "none", "a loaded photo hides the jersey");
  failedPhoto.children[1].events.error();
  assert.equal(failedPhoto.children[1].removed, true, "failed photos leave the numbered jersey visible");
  assert.notEqual(failedPhoto.children[0].style.display, "none");
  assert.deepEqual(failedPhotoNumbers, [], "a jersey fallback does not get a duplicate badge");
  missing.children[1].events.load();
  assert.deepEqual(missingNumbers, [], "a missing number is not displayed on the photo");
  assert.equal(noPhoto.children[0].children[1].textContent, "13");
  assert.equal(noPhoto.children[0].children[0].attrs.fill, "#123456");
  assert.equal(noPhoto.children.length, 1);
  assert.deepEqual(noPhotoNumbers, [], "a missing photo does not get a duplicate badge");
  assert.equal(wrongGame.children[0].children[1].textContent, "?", "a different game's player is not guessed");
  assert.equal(wrongGame.children.length, 1);
  assert.equal(team.children[1].src, "https://example.test/logo.png");
  team.children[1].events.load();
  assert.equal(team.children[0].style.display, "none");

  Object.assign(c, {
    ...trackControls(node),
    createFollowButton: () => node("button", "follow"),
    createLockedButton: () => node("a", "locked"),
    formatAmericanOdds: String,
    footballSupport: { anytimeMarket: "player_anytime_td" }, rotowireProjectionUrls: {},
    propMarketSelect: { selectedOptions: [{ textContent: "Points" }] },
    window: { wiselyPremium: true }
  });
  runInNewContext(between(html, "    function renderPropOddsHistory(", "    async function loadPlayerProps("), c);
  const dashboardPhoto = name => c.createPropDashboard(
    { player: name, lines: [{ point: 20.5, sides: new Map() }] }, "basketball_nba",
    { home_team: "LA Clippers", away_team: "Lakers" }, "player_points", "game", 0
  ).children[0].children[0].children[0];
  const photo = dashboardPhoto("Alex Smith"), failed = dashboardPhoto("Alex Smith");
  const noPhotoCard = dashboardPhoto("No Photo"), noNumberCard = dashboardPhoto("No Number"), wrongGameCard = dashboardPhoto("Unknown Player");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(photo.attrs["aria-label"], "Alex Smith, Los Angeles Clippers, jersey number 00");
  const logo = photo.children.find(child => child.cls === "prop-dashboard-team-badge");
  assert.equal(logo.src, "https://example.test/logo.png");
  assert.equal(logo.style.visibility, "hidden");
  logo.events.load();
  assert.equal(logo.style.visibility, "visible");
  assert.equal(photo.children[0].children.length, 1, "the jersey badge waits for the photo");
  photo.children[0].children[0].children[1].events.load();
  assert.equal(photo.children[0].children[1].textContent, "#00");
  assert.equal(photo.children[0].children[1].cls, "prop-dashboard-jersey-badge");
  failed.children[0].children[0].children[1].events.error();
  assert.equal(failed.children[0].children.length, 1, "a failed photo keeps the jersey without a jersey badge");
  const failedLogo = failed.children[1];
  failedLogo.events.error();
  assert.equal(failedLogo.removed, true, "a failed team logo is removed");
  assert.equal(failed.children[0].children[0].children[0].children[1].textContent, "00");
  assert.equal(noPhotoCard.children[0].children[0].children[0].children[0].attrs.fill, "#123456");
  assert.equal(noPhotoCard.children[0].children[0].children[0].children[1].textContent, "13");
  assert.equal(noPhotoCard.children[1].src, "https://example.test/logo.png", "the logo also appears with a jersey fallback");
  noNumberCard.children[0].children[0].children[1].events.load();
  assert.equal(noNumberCard.children[0].children.length, 1, "unknown numbers do not get badges");
  assert.equal(noNumberCard.attrs["aria-label"], "No Number, LA Clippers, jersey number unavailable");
  assert.equal(wrongGameCard.children.length, 1, "an unmatched player has no guessed logo");
});

function pageGames({ sport = "basketball_nba", events = [], eventId = "", date = "all" } = {}) {
  const context = {
    soccerSupport,
    isSoccer: soccerSupport.isSoccer,
    sportSelect: { value: sport },
    dateSelect: { value: date },
    propEventSelect: { value: eventId },
    currentEvents: events,
    result: {}
  };
  runInNewContext([
    between(html, "    function localDateKey(", "    function formatDateKey("),
    between(html, "    function normalizeTeamName(", "    function teamNamesMatch("),
    between(html, "    function playerTeamIs(", "    function setPlayerDirectoryActive("),
    "Object.assign(result, { playerTeamIs, playerDirectoryGame, playerDirectoryGameText });"
  ].join("\n"), context);
  return context.result;
}

test("the page finds a suggested player's game even when the odds feed names the team differently", () => {
  const { playerTeamIs } = pageGames();
  const clipper = { teamNames: ["LA Clippers", "Clippers"], nickname: "Clippers" };
  assert.equal(playerTeamIs(clipper, "Los Angeles Clippers"), true);
  assert.equal(playerTeamIs(clipper, "LA Clippers"), true);
  assert.equal(playerTeamIs(clipper, "Los Angeles Lakers"), false);
  assert.equal(playerTeamIs({ teamNames: ["Brooklyn Nets"], nickname: "Nets" }, "Charlotte Hornets"), false);
  assert.equal(playerTeamIs({ teamNames: ["Portland Trail Blazers"], nickname: "Trail Blazers" }, "Portland Trailblazers"), true);
  assert.equal(playerTeamIs({ teamNames: ["Hawai'i Rainbow Warriors"], nickname: "" }, "Hawaii Rainbow Warriors"), true);
  assert.equal(playerTeamIs({ teamNames: ["LSU Tigers", "LSU"], nickname: "" }, "Auburn Tigers"), false);
  assert.equal(playerTeamIs(clipper, ""), false);

  const { playerTeamIs: soccerTeamIs } = pageGames({ sport: "soccer_epl" });
  assert.equal(soccerTeamIs({ teamNames: ["Manchester United", "Man United"], nickname: "" }, "Manchester United"), true);
  assert.equal(soccerTeamIs({ teamNames: ["AFC Bournemouth", "Bournemouth"], nickname: "" }, "Bournemouth"), true);
  assert.equal(soccerTeamIs({ teamNames: ["Manchester City"], nickname: "" }, "Manchester United"), false);
});

test("a suggested player opens the game on screen first, then the date filter's game, then the soonest", () => {
  const later = new Date(Date.now() + 2 * 86_400_000);
  const soon = new Date(Date.now() + 3_600_000);
  const events = [
    { id: "a", home_team: "Boston Celtics", away_team: "Los Angeles Clippers", commence_time: soon.toISOString() },
    { id: "b", home_team: "Los Angeles Clippers", away_team: "Utah Jazz", commence_time: later.toISOString() },
    { id: "c", home_team: "Denver Nuggets", away_team: "Miami Heat", commence_time: soon.toISOString() }
  ];
  const clipper = { teamNames: ["LA Clippers", "Clippers"], nickname: "Clippers" };
  const pick = options => {
    const page = pageGames({ events, ...options });
    const game = page.playerDirectoryGame(clipper);
    return { id: game?.event.id, home: game?.home, text: page.playerDirectoryGameText(game) };
  };
  const first = pick({});
  assert.equal(first.id, "a");
  assert.equal(first.home, false);
  assert.match(first.text, /^@ Boston Celtics · /);
  assert.deepEqual(pick({ eventId: "b" }), { id: "b", home: true, text: "This game" });
  const laterKey = `${later.getFullYear()}-${String(later.getMonth() + 1).padStart(2, "0")}-${String(later.getDate()).padStart(2, "0")}`;
  assert.equal(pick({ date: laterKey }).id, "b");
  assert.match(pick({ date: laterKey }).text, /^vs Utah Jazz · /);
  const nobody = pageGames({ events });
  assert.equal(nobody.playerDirectoryGame({ teamNames: ["Phoenix Suns"], nickname: "Suns" }), null);
  assert.equal(nobody.playerDirectoryGameText(null), "No game listed");
  const started = pageGames({ events: [{ ...events[0], commence_time: new Date(Date.now() - 60_000).toISOString() }] });
  assert.equal(started.playerDirectoryGameText(started.playerDirectoryGame(clipper)), "@ Boston Celtics · Started");
});

test("the matcher ships to the page and the search endpoint is open to guests", () => {
  assert.ok(html.includes('<script src="/player-search.js"></script>'));
  assert.match(server, /url\.pathname === "\/player-search\.js"/);
  assert.match(between(server, "const guestAllowed =", "\n"), /"\/api\/players"/);
  assert.match(html, /id="prop-search"[^>]*role="combobox"[^>]*aria-controls="prop-search-list"/);
  assert.match(html, /id="prop-search-list" role="listbox"/);
});

test("the prop cards filter by similar names, and a guest's miss mentions the locked players", () => {
  const filter = (query, lockedPlayers) => {
    const cards = ["lebron james", "jalen brunson", "karl-anthony towns"].map(player => ({ dataset: { player }, hidden: false }));
    const placed = [];
    const wall = lockedPlayers === undefined ? null
      : { dataset: { lockedPlayers: String(lockedPlayers) }, before: message => placed.push({ ...message, beforeWall: true }) };
    const context = {
      playerSearch,
      propSearchInput: { value: query },
      propResultsElement: {
        querySelectorAll: selector => selector === ".prop-player" ? cards : [],
        querySelector: selector => selector === ".props-wall" ? wall : null,
        append: message => placed.push(message)
      },
      propCountElement: { textContent: "", dataset: { total: "3 players · 3 lines" } },
      element: (tag, className, textContent) => ({ className, textContent }),
      activePlayerSignal: null,
      closePlayerSignal() {},
      result: {}
    };
    runInNewContext(`${between(html, "    function applyPropSearch(", '    propSearchInput.addEventListener("input", applyPropSearch);')}
      result.applyPropSearch = applyPropSearch;`, context);
    context.result.applyPropSearch();
    return {
      shown: cards.filter(card => !card.hidden).map(card => card.dataset.player),
      count: context.propCountElement.textContent,
      messages: plain(placed)
    };
  };

  assert.deepEqual(filter("lebrn"), { shown: ["lebron james"], count: "1 of 3 players", messages: [] });
  assert.deepEqual(filter("kat").shown, ["karl-anthony towns"]);
  assert.equal(filter("").shown.length, 3);
  assert.deepEqual(filter("Paolo Banchero", 7).messages, [{
    className: "empty-state prop-no-match",
    textContent: 'No unlocked player matches "Paolo Banchero" for this game and market.',
    beforeWall: true
  }]);
  assert.equal(filter("Paolo Banchero", 0).messages[0].textContent, 'No player matches "Paolo Banchero" for this game and market.');
  assert.deepEqual(filter("Paolo Banchero").messages, [{
    className: "empty-state prop-no-match",
    textContent: 'No player matches "Paolo Banchero" for this game and market.'
  }]);
});
