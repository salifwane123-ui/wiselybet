const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { runInNewContext: runInVm } = require("node:vm");
const tennisSupport = require("./tennis.js");
const runInNewContext = (code, context) => runInVm(code, Object.assign(context, { tennisSupport }));
const soccerSupport = require("./soccer.js");
const parlayAlerts = require("./parlay-alerts.js");
const unpausedAlerts = { ...parlayAlerts, suggestionsPaused: false, suggestionHistoryPaused: false, suggestionAlertsPaused: false };
const html = readFileSync("index.html", "utf8");
const server = readFileSync("server.mjs", "utf8");
const slice = (text, start, end) => {
  const from = text.indexOf(start), to = text.indexOf(end, from);
  assert.ok(from >= 0 && to > from);
  return text.slice(from, to);
};
const supportedSports = ["basketball_nba", "icehockey_nhl", "americanfootball_nfl", "americanfootball_ncaaf",
  "baseball_mlb", "basketball_wnba", ...Object.keys(soccerSupport.leagues)];
const pickEstimateCode = slice(html, "    function parlayPickEstimate(", "    function createParlayEvidence(");

test("live suggestions refresh after 30 seconds, including empty or failed results", () => {
  let now = 30_000, calls = 0, games = "live";
  const c = {
    Date: class extends Date { static now() { return now; } },
    document: { hidden: false },
    bestParlayState: { loadedAt: 1, data: null, loading: false },
    bestParlaySport: () => "basketball_nba", bestParlayBook: () => "fanduel",
    bestParlayGames: () => games, bestParlayPool: () => [], legStarted: () => false,
    loadBestParlay: () => { calls++; }
  };
  runInNewContext(slice(html, "    const parlayLegCounts =", "    const liveSkipWords =") +
    slice(html, "    function refreshBestParlayIfOld(", "    function parlayPickEstimate("), c);
  c.refreshBestParlayIfOld();
  assert.equal(calls, 0);
  now++;
  c.refreshBestParlayIfOld();
  assert.equal(calls, 1);
  c.bestParlayState.loading = true;
  c.refreshBestParlayIfOld();
  assert.equal(calls, 1);
  c.bestParlayState.loading = false;
  c.document.hidden = true;
  c.refreshBestParlayIfOld();
  assert.equal(calls, 1);
  c.document.hidden = false;
  games = "upcoming";
  c.refreshBestParlayIfOld();
  assert.equal(calls, 1);
  assert.match(html, /window\.setInterval\(refreshBestParlayIfOld, 1_000\)/);
});

test("single and cross-sport live suggestion caches expire after 30 seconds", async () => {
  const ttls = [];
  const c = {
    parlayRules: { maxGames: 8 }, bestParlayMarkets: { basketball_nba: [], icehockey_nhl: [] },
    parlayLastGood: new Map(), cachedValue: () => null,
    cached: async (key, ttl, fn) => { ttls.push({ key, ttl }); return fn(); },
    buildParlayResponse: async sport => ({ sport, legs: [], alternates: [] }),
    combineBestParlays: () => ({ legs: [], alternates: [] }), console
  };
  runInNewContext(slice(server, "async function bestParlayFor(", "const rateWindowMs"), c);
  for (const gameFilter of ["live", "both", "upcoming"]) {
    ttls.length = 0;
    await c.bestParlayForAllSports("fanduel", true, "all", "live-performance", ["basketball_nba", "icehockey_nhl"], gameFilter);
    assert.equal(ttls.length, 3);
    assert.ok(ttls.every(entry => entry.ttl === (gameFilter === "upcoming" ? 60_000 : 30_000)));
  }
});

test("live alert scanning discovers tennis and Champions League without changing parlay sports", async () => {
  const now = Date.now(), scanned = [];
  let discoveryFails = false;
  const markets = { basketball_nba: ["player_points"], tennis_atp_old: ["match_winner", "totals"] };
  const c = {
    tennisSupport, soccerSupport, bestParlayMarkets: markets,
    fetchOddsApi: async endpoint => {
      if (endpoint === "sports/") {
        if (discoveryFails) throw new Error("offline");
        return [{ key: "tennis_atp_sample", active: true }, { key: "tennis_wta_old", active: false }];
      }
      return [{ id: "old-live", home_team: "Home", away_team: "Away",
        commence_time: new Date(now - 13 * 60 * 60_000).toISOString() }];
    },
    cached: async (key, ttl, fn) => fn(),
    parlayLiveGame: async sport => { scanned.push(sport); return { state: "in" }; },
    marketsWithoutAlternates: new Set(), alternateMarketKey: market => `alternate_${market}`,
    fetchEventOdds: async () => ({ data: { bookmakers: [] }, fetchedAt: now }),
    livePickAlerts: ({ sport }) => [{ sport }], console: { error() {} }
  };
  runInNewContext(slice(server, "async function mapConcurrent(", "const rateWindowMs"), c);
  const result = await c.livePickAlertsForBook("draftkings");
  assert.ok(scanned.includes("tennis_atp_sample"));
  assert.ok(scanned.includes("soccer_uefa_champs_league"));
  assert.ok(scanned.includes("basketball_nba"), "a live event older than 12 hours is checked");
  assert.deepEqual(Array.from(result.coverage.tennis_atp_sample), ["totals"]);
  assert.deepEqual(Array.from(result.coverage.soccer_uefa_champs_league), ["totals", "team_totals"]);
  assert.equal(Object.hasOwn(result.coverage, "tennis_wta_old"), false);
  assert.equal(Object.hasOwn(markets, "soccer_uefa_champs_league"), false);
  assert.equal(Object.hasOwn(markets, "tennis_atp_sample"), false);
  discoveryFails = true;
  const partial = await c.livePickAlertsForBook("draftkings");
  assert.ok(partial.unavailable.includes("tennis discovery"));
  assert.ok(partial.alerts.some(alert => alert.sport === "basketball_nba"));
});

test("live alert scan returns a verified tennis offer for click-time rechecking", async () => {
  const { livePickAlerts } = await import("./best-parlay.mjs");
  const now = Date.now(), updated = new Date(now).toISOString();
  const sport = "tennis_atp_sample";
  const event = { id: "tennis1", home_team: "Home", away_team: "Away",
    commence_time: new Date(now - 60_000).toISOString() };
  const game = { state: "in", updatedAt: updated, periodLabel: "Set 2",
    tennis: { scoresKnown: true, review: false },
    teams: [{ name: "Home", score: 10, players: [] }, { name: "Away", score: 8, players: [] }] };
  const c = {
    tennisSupport, soccerSupport, bestParlayMarkets: {},
    fetchOddsApi: async endpoint => endpoint === "sports/" ? [{ key: sport, active: true }] : [event],
    cached: async (key, ttl, fn) => fn(), parlayLiveGame: async () => game,
    marketsWithoutAlternates: new Set(), alternateMarketKey: market => `alternate_${market}`,
    fetchEventOdds: async () => ({ fetchedAt: now, data: { bookmakers: [{ key: "draftkings", last_update: updated,
      markets: [{ key: "totals", last_update: updated, outcomes: [
        { name: "Over", point: 18.5, price: 1.8 }, { name: "Under", point: 18.5, price: 1.8 }
      ] }] }] } }),
    livePickAlerts, console
  };
  runInNewContext(slice(server, "async function mapConcurrent(", "const rateWindowMs"), c);
  const scan = await c.livePickAlertsForBook("draftkings");
  const alert = scan.alerts.find(item => item.sport === sport);
  assert.ok(alert);
  assert.equal(alert.current, 18);
  assert.equal(alert.line, 18.5);
  assert.equal(alert.near, true);
  const checked = await c.livePickAlertsForSport(sport, "draftkings", event.id, scan.coverage[sport]);
  assert.equal(checked.alerts[0].eventId, alert.eventId);
  assert.equal(checked.alerts[0].line, alert.line);
});

test("live alert scans reuse event odds and report provider quota failures", async () => {
  let now = Date.now(), requests = 0, quota = false, invalid = false;
  class Clock extends Date { constructor(...args) { super(...(args.length ? args : [now])); } static now() { return now; } }
  const event = { id: "game1", home_team: "Home", away_team: "Away",
    commence_time: new Date(now - 60_000).toISOString() };
  const c = {
    Date: Clock, tennisSupport, soccerSupport: { ...soccerSupport, leagues: {} }, bestParlayMarkets: { basketball_nba: ["player_points"] },
    fetchOddsApi: async endpoint => endpoint === "sports/" ? [] : [event],
    parlayLiveGame: async () => ({ state: "in" }),
    marketsWithoutAlternates: new Set(), alternateMarketKey: market => `${market}_alternate`,
    oddsRequestFor: () => async () => {
      requests++;
      if (quota) throw new Error("Usage quota has been reached.");
      if (invalid) return {};
      return { commence_time: event.commence_time, bookmakers: [{ key: "draftkings",
        markets: [{ key: "player_points", outcomes: [{ name: "Over" }] }] }] };
    },
    livePickAlerts: () => [{ sport: "basketball_nba" }], console: { error() {} },
    propsTtlMs: () => 60_000
  };
  runInNewContext(slice(server, "const apiCache = new Map();", "async function parlayEventOdds(") +
    slice(server, "async function mapConcurrent(", "const rateWindowMs"), c);
  const first = await c.livePickAlertsForSport("basketball_nba", "draftkings");
  assert.equal(first.alerts.length, 1);
  now += 16_000;
  assert.equal((await c.livePickAlertsForSport("basketball_nba", "draftkings")).alerts.length, 1);
  assert.equal(requests, 1, "15-second scans reuse shared live odds rather than spending new credits");
  now += 45_000;
  quota = true;
  const failed = await c.livePickAlertsForBook("draftkings");
  assert.equal(requests, 2);
  assert.ok(failed.unavailable.includes("basketball_nba"));
  assert.equal(failed.quotaExceeded, true);
  quota = false;
  invalid = true;
  now += 16_000;
  assert.equal((await c.livePickAlertsForSport("basketball_nba", "draftkings")).unavailable, true);
  invalid = false;
  now += 16_000;
  assert.equal((await c.livePickAlertsForSport("basketball_nba", "draftkings")).alerts.length, 1);
  assert.equal(requests, 4, "invalid quotes are reported and not cached as successful empty data");
});

test("parlay workspace keeps each filter labeled and connected to its existing control", () => {
  const $ = require("cheerio").load(html);
  const workspace = $("#best-parlay");
  assert.equal(workspace.length, 1);
  assert.equal(workspace.find("details.bp-panel:not([open]) > summary #bp-panel-status").length, 1);
  assert.equal(workspace.find("details.bp-panel > .bp-inner").length, 1);
  for (const id of ["bp-book", "bp-games-select", "bp-period-select", "bp-markets-select",
    "bp-stat-select", "bp-side-select", "bp-legs", "bp-state"]) {
    assert.equal(workspace.find(`#${id}`).length, 1, id);
    assert.equal(workspace.find(`label[for="${id}"]`).length, 1, id);
  }
  assert.equal(workspace.find("#bp-sport-toggle").attr("popovertarget"), "bp-sport-select");
  assert.equal(workspace.find("#bp-sport-select").length, 1);
  assert.equal(workspace.find("details.bp-config:not([open]) > summary #bp-board-summary").length, 1);
  assert.equal(workspace.find("details.bp-config #bp-book").length, 1);
  assert.equal(workspace.find("#bp-state").is("[hidden]"), true);
  assert.equal(workspace.find(".bp-refine summary #bp-filter-summary").length, 1);
  for (const id of ["bp-period-select", "bp-stat-select", "bp-side-select", "bp-legs"]) {
    assert.equal(workspace.find(`.bp-refine #${id}`).length, 1, id);
  }
  assert.equal(workspace.find(".bp-refine #bp-state").length, 0);
  assert.equal(workspace.find("#bp-viewport").length, 1);
  assert.equal(workspace.find("#bp-details").length, 1);
  assert.match(html, /\.best-parlay\.is-unavailable \.bp-config\s*\{\s*display:\s*none/);
  assert.doesNotMatch(html, /\.best-parlay\.is-paused \.bp-(?:config|pickers)\s*\{\s*display:\s*none/);
});

test("compact studio summary identifies the first pick and preserves empty and historical states", () => {
  const c = { bestParlayLegText: (leg, sport) => `${leg.player} ${sport} ${leg.pick}` };
  runInNewContext(slice(html, "    function bestParlayCompactSummary(", "    function bestParlayFocusSpot("), c);
  const empty = { querySelector: () => ({ textContent: "Choose your sportsbook" }) };
  assert.equal(c.bestParlayCompactSummary(null, empty, false), "Choose your sportsbook");
  assert.equal(c.bestParlayCompactSummary(null, { querySelector: () => null }, true), "Finding suggestions…");
  const shown = { legs: [{ player: "Player", sport: "NBA", pick: "Over 25.5" }, { player: "Other" }], data: {} };
  assert.equal(c.bestParlayCompactSummary(shown, empty, false), "2 legs · First: Player NBA Over 25.5");
  shown.data.previous = true;
  assert.match(c.bestParlayCompactSummary(shown, empty, false), /^Previous · 2 legs · First:/);
});

test("collapsed board summary reflects book, sport, filters and a required state", () => {
  const c = {};
  runInNewContext(slice(html, "    function bestParlayFilterSummary(", "    // The book and state lists"), c);
  const choice = (value, text) => ({ value, selectedOptions: [{ textContent: text }] });
  const book = choice("", "Choose a book"), games = choice("both", "Both"), markets = choice("only", "Totals only");
  const state = choice("", "Your state");
  const filters = "This week (Sun–Sat) · Player stat paused · Over only · Standard · 3 legs";
  assert.equal(c.bestParlayBoardSummary("NBA", book, games, markets, state, false, filters),
    `NBA · Choose sportsbook · Both · Totals only · ${filters}`);
  book.value = "betmgm";
  book.selectedOptions[0].textContent = "BetMGM";
  assert.equal(c.bestParlayBoardSummary("NBA", book, games, markets, state, true, filters),
    `NBA · BetMGM · Both · Totals only · Choose state · ${filters}`);
  state.value = "NY";
  state.selectedOptions[0].textContent = "New York";
  assert.match(c.bestParlayBoardSummary("NBA", book, games, markets, state, true, filters), /BetMGM · Both · Totals only · New York/);
});

test("collapsed filter summary reflects selections and explains when totals pause the stat", () => {
  const c = {};
  runInNewContext(slice(html, "    function bestParlayFilterSummary(", "    // The book and state lists"), c);
  const choice = text => ({ selectedOptions: [{ textContent: text }] });
  const period = choice("Today only"), stat = choice("Points"), side = choice("Over only"), legs = choice("Standard · 3 legs");
  assert.equal(c.bestParlayFilterSummary(period, stat, side, legs), "Today only · Points · Over only · Standard · 3 legs");
  stat.disabled = true;
  assert.equal(c.bestParlayFilterSummary(period, stat, side, legs), "Today only · Player stat paused · Over only · Standard · 3 legs");
  period.selectedOptions[0].textContent = "This week (Sun–Sat)";
  stat.disabled = false;
  assert.match(c.bestParlayFilterSummary(period, stat, side, legs), /^This week \(Sun–Sat\) · Points/);
});

test("parlay evidence, totals and copied picks distinguish game context from odds estimates", async () => {
  const node = (tag, cls, text = "") => ({ tag, text, children: [], dataset: {}, style: { setProperty() {} },
    setAttribute() {}, append(...values) { this.children.push(...values); } });
  const content = el => typeof el === "string" ? el : [el.text, ...el.children.map(content)].filter(Boolean).join(" ");
  const c = { element: node, countText: (n, noun) => `${n} ${noun}`, marketHeatClass: () => "heat-warm",
    sportsbookTitle: () => "FanDuel", parlayLegTarget: () => 2, formatAmericanOdds: String, formatPayout: String,
    document: { createDocumentFragment: node }, bpStats: { replaceChildren(...items) { this.items = items; } } };
  runInNewContext(slice(html, "    function parlayPickEstimate(", "    function createBestParlayLeg(") +
    slice(html, "    function parlayNeedsBookQuote(", "    function renderPayoutPreview(") +
    slice(html, "    function formatParlayChance(", "    function formatPayout(") +
    slice(html, "    function renderBestParlayStats(", "    function renderBestParlayDetails("), c);
  const live = { probability: 0.5, estimatedHitProbability: 0.6, books: 3, price: 2 };
  const upcoming = { probability: 0.7, books: 8, price: 1.4, bettorCount: 0 };
  const render = (leg, read) => content(c.createParlayEvidence(leg, read, "fanduel"));
  assert.match(render(live, { remainingMinutes: 14.8 }), /Est. hit chance: 60% \(live; odds 50%\) Playing time: ~15 more court min Bettors: Not reported/);
  assert.match(render(upcoming, null), /70% \(odds only\) Playing time: Not projected Bettors: 0 Why: 70% comes from sportsbook odds with the margin removed/);
  assert.match(render({ ...live, bettorCount: 1324 }, { left: 19 }), /Playing time: Not projected Bettors: 1,324 Why:/);
  assert.match(render(live, { notes: [{ text: "18 points so far." }] }), /adds 10\.0 percentage points.*18 points so far.*not a validated prediction/);
  assert.match(render({ ...live, estimatedHitProbability: 0.45 }, null), /subtracts 5\.0 percentage points/);
  assert.doesNotMatch(render(live, null), /no separate player-performance model/i);
  assert.match(render({ ...upcoming, line: 12.5, side: "over", probabilitySupportLine: 14.5 }, null), /Over 14\.5.*reference line is at least as difficult/);
  assert.match(render({ ...upcoming, line: 12.5, side: "over", probabilitySupportLine: 14.5 }, null), /Reference line:.*not an estimate of the exact line/);
  assert.match(render({ ...upcoming, line: 18.5, side: "under", probabilitySupportLine: 16.5 }, null), /Under 16\.5.*reference line is at least as difficult/);
  assert.match(render({ ...live, estimatedHitProbability: 0.998 }, { remainingMinutes: 0 }), />99% .*Playing time: ~0 more court min/);
  c.renderBestParlayStats([live, upcoming], { book: "fanduel", scope: "mixed" });
  assert.match(content(c.bpStats.items.at(-1)), /Est. parlay chance 42%$/);
  c.renderBestParlayStats([{ ...live, eventId: "game" }, { ...upcoming, eventId: "game" }], { book: "fanduel" });
  assert.match(content(c.bpStats.items.at(-1)), /Parlay chance Not estimated$/);
  c.renderBestParlayStats([live, { ...upcoming, line: 12.5, probabilitySupportLine: 14.5 }], { book: "fanduel" });
  assert.match(content(c.bpStats.items.at(-1)), /Parlay chance Not estimated$/);
  const context = { selectionBasis: "live-context", contextScore: 0.06, price: 4 };
  assert.match(render(context, { remainingMinutes: 12 }), /Pick basis: Live game context Playing time: ~12 more court min/);
  assert.doesNotMatch(render(context, null), /Est\. hit chance|NaN/);
  assert.match(render(context, null), /Break-even at your book: 25%.*not a predicted win rate/);
  c.renderBestParlayStats([context, upcoming], { book: "fanduel", scope: "mixed" });
  assert.match(content(c.bpStats.items.at(-1)), /Parlay chance Not estimated$/);
  assert.match(content(c.bpStats.items[2]), /\$10 pays 56$/);
  let copied;
  Object.assign(c, { liveLegRead: () => null, bestParlayLegText: leg => leg.player, window: { setTimeout() {} },
    navigator: { clipboard: { writeText: async text => { copied = text; } } } });
  runInNewContext(slice(html, "    async function copyBestParlay(", "    function showBestParlaySlide("), c);
  await c.copyBestParlay([{ ...context, player: "Sample", away: "Away", home: "Home" }], { sport: "basketball_nba", book: "fanduel" }, {});
  assert.match(copied, /Sample \(4\).*Pick basis: live game context/);
  assert.doesNotMatch(copied, /NaN|Est\. hit chance|%/);
});

test("ticket check compares only current, independent, exact-line estimates", () => {
  const c = {};
  runInNewContext(slice(html, "    function parlayPickEstimate(", "    function parlayPercentLabel(") +
    slice(html, "    function parlayNeedsBookQuote(", "    function renderPayoutPreview("), c);
  const legs = [
    { eventId: "a", sport: "basketball_nba", probability: 0.8, line: 20.5 },
    { eventId: "b", sport: "basketball_nba", probability: 0.7, line: 10.5 },
    { eventId: "c", sport: "basketball_nba", probability: 0.6, line: 5.5 }
  ];
  const comparison = c.parlayTicketComparison(legs, {});
  assert.ok(Math.abs(comparison.two - 0.56) < 1e-10);
  assert.ok(Math.abs(comparison.all - 0.336) < 1e-10);
  assert.equal(c.parlayTicketComparison(legs, { stale: true }), null);
  assert.equal(c.parlayTicketComparison(legs, { previous: true }), null);
  assert.equal(c.parlayTicketComparison([legs[0], legs[1], { ...legs[2], eventId: "a" }], {}), null);
  assert.equal(c.parlayTicketComparison([legs[0], legs[1], { ...legs[2], eventId: "" }], {}), null);
  assert.equal(c.parlayTicketComparison([legs[0], legs[1], { ...legs[2], probabilitySupportLine: 6.5 }], {}), null);
  assert.equal(c.parlayTicketComparison([legs[0], legs[1], { ...legs[2], selectionBasis: "live-context" }], {}), null);
  assert.equal(c.parlayTicketComparison([legs[0], legs[1], { ...legs[2], probability: 1.1 }], {}), null);
});

test("ticket check can shorten the current ticket without changing a saved suggestion", () => {
  const nodes = { "bp-ticket-check-summary": {}, "bp-ticket-check-comparison": {}, "bp-use-two": {} };
  const events = [];
  const c = {
    document: { getElementById: id => nodes[id] },
    Event: class { constructor(type, options) { this.type = type; this.bubbles = options.bubbles; } },
    bpLegsSelect: { value: "4", dispatchEvent: event => events.push(event) },
    bpMoreButton: { focus() { events.push("focused"); } },
    bestParlayState: { shown: { data: {}, legs: [{}, {}, {}] } }
  };
  runInNewContext(slice(html, "    function parlayPickEstimate(", "    function parlayPercentLabel(") +
    slice(html, "    function parlayNeedsBookQuote(", "    function renderPayoutPreview(") +
    slice(html, "    function formatParlayChance(", "    function formatPayout("), c);
  const legs = [
    { eventId: "a", probability: 0.8 }, { eventId: "b", probability: 0.7 }, { eventId: "c", probability: 0.6 }
  ];
  c.renderParlayTicketCheck(legs, {});
  assert.match(nodes["bp-ticket-check-comparison"].textContent, /First 2: 56% vs all 3: 34%.*independent.*not validated/);
  assert.equal(nodes["bp-use-two"].hidden, false);
  c.useFirstTwoParlayLegs();
  assert.equal(c.bpLegsSelect.value, "2");
  assert.equal(events[0].type, "change");
  assert.equal(events[0].bubbles, true);
  assert.equal(events[1], "focused");
  c.bestParlayState.shown.data.previous = true;
  c.renderParlayTicketCheck(legs, { previous: true });
  assert.equal(nodes["bp-use-two"].hidden, true);
  c.useFirstTwoParlayLegs();
  assert.equal(events.length, 2);
});

test("available suggestion checks explain comparable prices, reports and same-game risk without inventing evidence", () => {
  const node = (tag, cls, text = "") => ({ text, children: [], dataset: {}, style: { setProperty() {} },
    setAttribute() {}, append(...values) { this.children.push(...values); } });
  const content = el => typeof el === "string" ? el : [el.text, ...el.children.map(content)].filter(Boolean).join(" ");
  const c = { element: node, sportsbookTitle: name => name, formatAmericanOdds: String,
    marketHeatClass: () => "", countText: (n, noun) => `${n} ${noun}` };
  runInNewContext(slice(html, "    function parlayPickEstimate(", "    function createBestParlayLeg("), c);
  const leg = { player: "Player", eventId: "game", sport: "basketball_nba", price: 1.8, probability: 0.6,
    marketCheck: { books: 3, bestPrice: 1.9, bestBookTitle: "Other", medianPrice: 1.85, medianLine: 20.5,
      lineBooks: 4, marketProbability: 0.6, probabilityBooks: 2 },
    availability: [{ name: "Teammate", team: "Home", status: "Out" }] };
  const text = content(c.createParlayEvidence(leg, { notes: [{ tone: "warn", text: "Foul trouble may reduce minutes." }] }, "chosen"));
  assert.match(text, /below the median price 1\.85.*Best: 1\.9 at Other.*Break-even at your book: 56%/);
  assert.match(text, /Median main line: 20\.5 \(4 books\).*No-vig market reference: 60%.*not an independent probability/);
  assert.match(text, /Teammate \(Home\): Out.*final availability are not confirmed/);
  assert.match(text, /Live concern: Foul trouble may reduce minutes/);
  assert.doesNotMatch(content(c.createParlayEvidence({ probability: 0.6 }, null, "chosen")), /Price check:|Availability:|Live concern:/);
  assert.match(content(c.createParlayEvidence({ probability: 0.6, price: 2 }, null, "chosen")), /Break-even at your book: 50%.*not a predicted win rate/);
  assert.doesNotMatch(content(c.createParlayEvidence(leg, null, "chosen", true)), /Price check:|Availability:/);
  assert.match(c.parlayFitConcern(leg, [leg, { eventId: "game", sport: "basketball_nba" }], "all"), /correlated/);
  assert.equal(c.parlayFitConcern(leg, [leg, { eventId: "game", sport: "icehockey_nhl" }], "all"), "");
});

test("payout preview separates stake from profit and never invents a same-game quote", () => {
  const input = { valueAsNumber: 12.50, validity: { valid: true } }, output = {}, note = {};
  const shown = { data: {}, legs: [{ eventId: "a", price: 2 }, { eventId: "b", price: 1.5 }] };
  const c = { bestParlayState: { shown }, document: { getElementById: id => ({ "bp-paper-stake": input, "bp-paper-result": output, "bp-preview-note": note })[id] } };
  runInNewContext(slice(html, "    function parlayNeedsBookQuote(", "    function legStarted("), c);
  c.renderPayoutPreview();
  assert.equal(output.textContent, "Total return: $37.50 · Net profit: $25.00. Stake at risk: $12.50.");
  shown.legs[1].eventId = "a";
  shown.data.previous = true;
  c.renderPayoutPreview();
  assert.match(output.textContent, /book quote needed.*\$12\.50/i);
  assert.match(note.textContent, /Historical prices.*Same-game/);
  input.validity.valid = false;
  c.renderPayoutPreview();
  assert.match(output.textContent, /whole cents/);
  assert.equal(c.parlaySourceTime(undefined), "Not reported");
});

test("explicit game filters use only the chosen slate and Both merges live with upcoming", async () => {
  const calls = [];
  const events = [{ id: "live", live: true }, { id: "future", commence_time: new Date(Date.now() + 3600000).toISOString() }];
  const c = {
    contextParlaySport: (await import("./best-parlay.mjs")).contextParlaySport,
    parlayRules: { maxGames: 8, minLiveLegs: 2 }, bestParlayMarkets: { basketball_wnba: ["player_points"], basketball_nba: ["player_points"], americanfootball_nfl: ["player_pass_yds"] },
    cached: async (key, ttl, fn) => fn(), fetchPlayerInjuries: async () => [], injuredPlayers: () => new Set(),
    fetchOddsApi: async () => events, selectSlate: list => ({ scope: "soon", events: list }),
    parlayLiveGame: async () => ({ state: "in" }),
    parlayEventOdds: async (sport, event) => { calls.push(event.id); return {}; },
    buildBestParlay: options => ({ legs: [{ player: options.events[0]?.id, live: options.rankBy === "live-performance",
      price: 1.8, probability: 0.6, _rank: 0.6 }].filter(leg => leg.player), alternates: [], bookGames: 1, injuredSkipped: 0 }),
    combineBestParlays: results => ({ legs: results.flatMap(result => result.legs), alternates: [] }), console
  };
  runInNewContext(slice(server, "async function buildParlayResponse(", "const easternDates"), c);
  for (const filter of ["live", "upcoming", "both"]) {
    calls.length = 0;
    const result = await c.buildParlayResponse("basketball_wnba", "fanduel", true, { rankBy: "live-performance", gameFilter: filter });
    assert.equal(result.gameFilter, filter);
    assert.deepEqual(calls, filter === "both" ? ["live", "future"] : filter === "live" ? ["live"] : ["future"]);
    assert.equal(result.legs.length, filter === "both" ? 2 : 1);
    if (filter === "both") assert.equal(result.scope, "mixed");
  }
  for (const sport of ["basketball_nba", "americanfootball_nfl"]) {
    for (const filter of ["live", "both", "upcoming", ""]) {
      calls.length = 0;
      const result = await c.buildParlayResponse(sport, "fanduel", true, { rankBy: "live-performance", gameFilter: filter });
      assert.deepEqual(calls, filter === "upcoming" ? ["future"] : filter === "live" ? ["live"] : ["live", "future"]);
      assert.equal(result.legs.length, filter === "both" ? 2 : 1);
      if (filter === "upcoming") {
        assert.equal(result.rankBy, "pregame-probability");
        assert.equal(result.contextSports, undefined);
      } else assert.deepEqual(Array.from(result.contextSports), [sport]);
    }
  }
});

test("totals-only weekly requests price only eligible games and total markets", async () => {
  const { selectSlate, filterParlayPeriod } = await import("./best-parlay.mjs");
  const at = Date.parse("2026-03-08T06:30:00Z");
  const events = [
    { id: "sunday", commence_time: "2026-03-08T07:30:00Z" },
    { id: "sunday2", commence_time: "2026-03-08T08:30:00Z" },
    { id: "monday", commence_time: "2026-03-09T15:00:00Z" },
    { id: "next-week", commence_time: "2026-03-15T04:00:00Z" }
  ];
  const priced = [], built = [];
  const c = {
    Date: class extends Date { static now() { return at; } },
    contextParlaySport: () => false, parlayRules: { maxGames: 8, minLiveLegs: 2 },
    bestParlayMarkets: { basketball_wnba: ["player_points", "totals", "team_totals"] },
    gameTotalMarkets: new Set(["totals", "team_totals"]), filterParlayPeriod, selectSlate,
    cached: async (key, ttl, fn) => fn(), fetchPlayerInjuries: async () => [], injuredPlayers: () => new Set(),
    fetchOddsApi: async () => events, parlayEventOdds: async (sport, event, book, premium, now, rank, markets) => {
      priced.push([event.id, ...markets]); return {};
    },
    buildBestParlay: options => {
      built.push(options);
      return { legs: [], alternates: [], bookGames: 0, injuredSkipped: 0 };
    }, console
  };
  runInNewContext(slice(server, "async function buildParlayResponse(", "const easternDates"), c);
  const result = await c.buildParlayResponse("basketball_wnba", "fanduel", true, {
    gameFilter: "upcoming", totals: "only", period: "week", timeZone: "America/New_York", maxGames: 2
  });
  assert.deepEqual(priced.map(row => row[0]), ["sunday", "monday"]);
  assert.deepEqual(priced.map(row => row.slice(1)), [["totals", "team_totals"], ["totals", "team_totals"]]);
  assert.deepEqual(Array.from(built[0].markets), ["totals", "team_totals"]);
  assert.deepEqual(Array.from(result.markets), ["totals", "team_totals"]);
});

test("moneyline modes isolate requested markets while leaving the default unchanged", async () => {
  const { selectSlate } = await import("./best-parlay.mjs");
  const event = { id: "game", commence_time: new Date(Date.now() + 3600000).toISOString() };
  const priced = [];
  const c = {
    contextParlaySport: () => false, parlayRules: { maxGames: 8, minLiveLegs: 2 },
    bestParlayMarkets: { basketball_wnba: ["player_points", "totals"] },
    gameTotalMarkets: new Set(["totals"]), selectSlate,
    cached: async (key, ttl, fn) => fn(), fetchPlayerInjuries: async () => [], injuredPlayers: () => new Set(),
    fetchOddsApi: async () => [event],
    parlayEventOdds: async (sport, event, book, premium, now, rank, markets) => { priced.push(Array.from(markets)); return {}; },
    buildBestParlay: () => ({ legs: [], alternates: [], bookGames: 0, injuredSkipped: 0 }), console
  };
  runInNewContext(slice(server, "async function buildParlayResponse(", "const easternDates"), c);
  for (const [mode, expected] of [[undefined, ["player_points", "totals"]], ["on", ["player_points", "totals", "moneyline"]], ["only", ["moneyline"]]]) {
    priced.length = 0;
    const result = await c.buildParlayResponse("basketball_wnba", "fanduel", true, { gameFilter: "upcoming", moneyline: mode });
    assert.deepEqual(priced, [expected]);
    assert.deepEqual(Array.from(result.markets), expected);
  }
});

test("selected stat limits pricing and legs without unlocking guest-only markets", async () => {
  const { selectSlate } = await import("./best-parlay.mjs");
  const event = { id: "game", commence_time: new Date(Date.now() + 3600000).toISOString() };
  const priced = [], built = [];
  const c = {
    contextParlaySport: () => false, parlayRules: { maxGames: 8, minLiveLegs: 2 },
    bestParlayMarkets: { basketball_nba: ["player_points", "player_rebounds", "player_assists", "totals"],
      icehockey_nhl: ["player_points", "player_shots_on_goal", "player_assists", "totals"] },
    gameTotalMarkets: new Set(["totals", "team_totals"]), selectSlate,
    cached: async (key, ttl, fn) => fn(), fetchPlayerInjuries: async () => [], injuredPlayers: () => new Set(),
    fetchOddsApi: async () => [event], parlayEventOdds: async (sport, game, book, premium, now, rank, markets) => {
      priced.push([sport, Array.from(markets)]); return {};
    },
    buildBestParlay: options => {
      built.push(Array.from(options.markets));
      return { legs: [], alternates: [], bookGames: 0, injuredSkipped: 0 };
    }, console
  };
  runInNewContext(slice(server, "async function buildParlayResponse(", "const easternDates"), c);
  for (const sport of ["basketball_nba", "icehockey_nhl"]) {
    const result = await c.buildParlayResponse(sport, "fanduel", true, { gameFilter: "upcoming", stat: "player_assists" });
    assert.deepEqual(Array.from(result.markets), ["player_assists"]);
  }
  assert.deepEqual(priced.map(row => row[1]), [["player_assists"], ["player_assists"]]);
  assert.deepEqual(built, [["player_assists"], ["player_assists"]]);
  const guest = await c.buildParlayResponse("basketball_nba", "fanduel", false, { gameFilter: "upcoming", stat: "player_assists" });
  assert.equal(guest.legs.length, 0);
  assert.equal(guest.markets.length, 0);
  const unsupported = await c.buildParlayResponse("icehockey_nhl", "fanduel", true, { gameFilter: "upcoming", stat: "player_rebounds" });
  assert.equal(unsupported.markets.length, 0);
  assert.equal(priced.length, 2, "no odds are fetched for unavailable or locked stats");
});

test("upcoming NBA and NFL use real market-based selection with existing safeguards", async () => {
  const { buildBestParlay, combineBestParlays, contextParlaySport, parlayRules, selectSlate } = await import("./best-parlay.mjs");
  const at = Date.now(), marketBySport = { basketball_nba: "player_points", americanfootball_nfl: "player_pass_yds" };
  const events = [{ id: "future", home_team: "Home", away_team: "Away", commence_time: new Date(at + 3600000).toISOString() }];
  const data = (market, updated) => ({
    bookmakers: ["draftkings", "fanduel"].map(key => ({
      key, last_update: new Date(updated).toISOString(), markets: [{ key: market, last_update: new Date(updated).toISOString(),
        outcomes: [
          ...[["Alpha", 1.5], ["Bravo", 1.2], ["Short", 1.1999], ["Injured", 1.5]].flatMap(([description, price]) => [
            { name: "Over", description, point: 20.5, price },
            { name: "Under", description, point: 20.5, price: 4 }
          ])
        ] }]
    }))
  });
  let updated = at;
  const c = { contextParlaySport, parlayRules, bestParlayMarkets: Object.fromEntries(Object.entries(marketBySport).map(([s, m]) => [s, [m]])),
    cached: async (key, ttl, fn) => fn(), fetchPlayerInjuries: async () => ({}), injuredPlayers: () => new Set(["injured"]),
    fetchOddsApi: async () => events, selectSlate, parlayEventOdds: async sport => ({ data: data(marketBySport[sport], updated), fetchedAt: at }),
    buildBestParlay, combineBestParlays, console };
  runInNewContext(slice(server, "async function buildParlayResponse(", "const easternDates"), c);
  for (const sport of Object.keys(marketBySport)) {
    for (const filter of ["upcoming", "both"]) {
      const result = await c.buildParlayResponse(sport, "draftkings", true, { rankBy: "live-performance", gameFilter: filter, sideFilter: "over" });
      assert.equal(result.rankBy, filter === "upcoming" ? "pregame-probability" : "mixed-performance");
      assert.deepEqual(Array.from(result.legs, leg => leg.player).sort(), ["Alpha", "Bravo"]);
      assert.ok(result.legs.every(leg => !leg.live && leg.price >= 1.2 && leg.probability >= 0.55));
      const selected = parlayAlerts.selectLegs(result, 8);
      assert.equal(selected.legs.length, 2);
    }
    const live = await c.buildParlayResponse(sport, "draftkings", true, { rankBy: "live-performance", gameFilter: "live" });
    assert.equal(live.legs.length, 0);
    updated = at - 30 * 60_000;
    const stale = await c.buildParlayResponse(sport, "draftkings", true, { rankBy: "live-performance", gameFilter: "upcoming" });
    assert.equal(stale.legs.length, 0);
    updated = at;
  }
});

test("Smart pair applies its existing two-book and two-game checks to upcoming NBA and NFL", async () => {
  const { buildBestParlay, combineBestParlays, contextParlaySport, parlayRules, selectSlate, smartTicket } = await import("./best-parlay.mjs");
  const at = Date.now(), marketBySport = { basketball_nba: "player_points", americanfootball_nfl: "player_pass_yds" };
  const events = ["a", "b"].map(id => ({ id, home_team: `Home ${id}`, away_team: `Away ${id}`,
    commence_time: new Date(at + 3600000).toISOString() }));
  let bookCount = 2;
  const c = { contextParlaySport, parlayRules, bestParlayMarkets: Object.fromEntries(Object.entries(marketBySport).map(([s, m]) => [s, [m]])),
    cached: async (key, ttl, fn) => fn(), fetchPlayerInjuries: async () => ({}), injuredPlayers: () => new Set(),
    fetchOddsApi: async () => events, selectSlate, parlayEventOdds: async (sport, event) => ({
      fetchedAt: at, data: { bookmakers: ["draftkings", "fanduel"].slice(0, bookCount).map(key => ({
        key, last_update: new Date(at).toISOString(), markets: [{ key: marketBySport[sport], last_update: new Date(at).toISOString(),
          outcomes: [{ name: "Over", description: `Player ${event.id}`, point: 20.5, price: 2 },
            { name: "Under", description: `Player ${event.id}`, point: 20.5, price: 12 }] }]
      })) }
    }), buildBestParlay, combineBestParlays, console };
  runInNewContext(slice(server, "async function buildParlayResponse(", "const easternDates"), c);
  for (const sport of Object.keys(marketBySport)) {
    bookCount = 2;
    const result = await c.buildParlayResponse(sport, "draftkings", true, { rankBy: "live-performance", gameFilter: "upcoming", smart: true });
    const ticket = smartTicket(result);
    assert.equal(ticket.legs.length, 2);
    assert.equal(new Set(ticket.legs.map(leg => leg.eventId)).size, 2);
    assert.ok(ticket.legs.every(leg => leg.price >= 2 && leg.books >= 2));
    bookCount = 1;
    const missingBook = await c.buildParlayResponse(sport, "draftkings", true, { rankBy: "live-performance", gameFilter: "upcoming", smart: true });
    assert.equal(smartTicket(missingBook).legs.length, 0);
  }
});

test("game preference defaults to Live and changes the request while invalidating old data", async () => {
  const c = { settings: {}, parlayAlerts: unpausedAlerts, rememberBestParlay() {}, announceBestParlaySuggestions: async () => {} };
  runInNewContext(slice(html, "    function bestParlayGames(", "    function bestParlayBook("), c);
  assert.equal(c.bestParlayGames(), "live");
  c.settings.parlayGames = "both";
  assert.equal(c.bestParlayGames(), "both");
  const paths = [];
  Object.assign(c, { bestParlayElement: {}, embedMode: false, bestParlayState: { games: "live", request: 0, data: { legs: [] } },
    bestParlaySport: () => "basketball_nba", bestParlaySide: () => "all", bestParlayBook: () => "fanduel",
    renderBestParlay() {}, getJson: async path => { paths.push(path); assert.equal(c.bestParlayState.data, null); return { legs: [], gameFilter: "both" }; } });
  runInNewContext(slice(html, "    async function loadBestParlay(", "    function refreshBestParlayIfOld("), c);
  await c.loadBestParlay();
  assert.equal(new URL(paths[0], "https://example.com").searchParams.get("games"), "both");
  assert.equal(new URL(paths[0], "https://example.com").searchParams.get("strategy"), "standard");
  assert.equal(c.bestParlayState.games, "both");
  c.settings.parlayStrategy = "smart";
  await c.loadBestParlay();
  assert.equal(new URL(paths[1], "https://example.com").searchParams.get("strategy"), "smart");
});

test("saved settings open on Standard unless Smart pair was picked from the menu", () => {
  const read = stored => {
    const c = { localStorage: { getItem: () => JSON.stringify(stored) } };
    runInNewContext(slice(html, "    const settingsKey = ", "    let settings = readSettings();") + "this.result = readSettings();", c);
    return c.result;
  };
  assert.equal(read({}).parlayStrategy, "standard");
  const legacy = read({ parlayStrategy: "smart", theme: "light", parlayBook: "fanduel", alerts: { foul: false } });
  assert.deepEqual([legacy.parlayStrategy, legacy.theme, legacy.parlayBook, legacy.alerts.foul, legacy.alerts.suggestion],
    ["standard", "light", "fanduel", false, true]);
  assert.equal(read({ parlayStrategy: "smart", parlayStrategyChosen: true }).parlayStrategy, "smart");
  assert.equal(read({ parlayStrategy: "bogus", parlayStrategyChosen: true }).parlayStrategy, "standard");
});

test("live alert pick count is selectable, saved, and restored in settings", () => {
  const $ = require("cheerio").load(html);
  assert.deepEqual($("#set-livepick-legs option").map((_, option) => $(option).val()).get(), ["1", "2", "3"]);
  const controls = new Map(), storage = new Map();
  const c = {
    localStorage: { getItem: key => storage.get(key) || null, setItem: (key, value) => storage.set(key, value) },
    document: { querySelector(selector) {
      if (!controls.has(selector)) controls.set(selector, { addEventListener(type, handler) { this[type] = handler; } });
      return controls.get(selector);
    } },
    showBanner: message => { c.message = message; }, applyVolume() {}, pollLivePickAlerts() {},
    changeSetting(update) { update(); storage.set("courtside.settings.v1", JSON.stringify(c.settings)); }
  };
  runInNewContext(slice(html, "    const settingsKey = ", "    let settings = readSettings();") +
    "this.settings = readSettings(); this.readSettings = readSettings;", c);
  runInNewContext(slice(html, "    function syncSettingsForm(", "    function applyVolume()") +
    slice(html, "      document.querySelector(\"#set-livepick-legs\").addEventListener(", "      document.querySelector(\"#set-odds\")") +
    slice(html, "    function livePickLegCount()", "    function livePickStat("), c);
  c.syncSettingsForm();
  assert.equal(controls.get("#set-livepick-legs").value, "1");
  controls.get("#set-livepick-legs").change({ target: { value: "3" } });
  assert.equal(c.readSettings().livePickLegs, 3);
  c.settings = c.readSettings();
  c.syncSettingsForm();
  assert.equal(controls.get("#set-livepick-legs").value, "3");
  controls.get("#set-livepick-legs").change({ target: { value: "4" } });
  assert.equal(c.readSettings().livePickLegs, 3);
  assert.match(c.message, /choose one, two, or three/i);
  c.settings.livePickLegs = 99;
  c.syncSettingsForm();
  assert.equal(controls.get("#set-livepick-legs").value, "1");
});

test("client selected game mode gates all legs and replacements and pauses below two", () => {
  const c = { parlayAlerts, parlayLegTarget: () => 8, bestParlayPool: data => [...data.legs, ...(data.alternates || [])],
    isBestParlayRemoved: () => false, liveLegRead: leg => leg.read };
  runInNewContext(pickEstimateCode + slice(html, "    function bestParlayLegsFor(", "    function bestParlayOutcomeText("), c);
  const legs = [{ live: true, price: 2, probability: 0.6, read: { clock: "Q2" } }, { live: false, price: 2.1, probability: 0.6 }, { live: true, price: 2, probability: 0.6 }];
  assert.equal(c.bestParlayLegsFor({ gameFilter: "both", rankBy: "mixed-performance", legs }).legs.length, 2);
  assert.equal(c.bestParlayLegsFor({ gameFilter: "live", rankBy: "live-performance", legs }).legs.length, 0);
  assert.equal(c.bestParlayLegsFor({ gameFilter: "upcoming", rankBy: "pregame-probability", legs, alternates: [{ live: false, price: 2, probability: 0.55 }] }).legs.length, 2);
});

test("phase-specific single and cross-sport caches cannot reuse another mode", async () => {
  const keys = [];
  const c = {
    parlayRules: { maxGames: 8 }, bestParlayMarkets: { basketball_nba: [], icehockey_nhl: [] },
    parlayLastGood: new Map(), cachedValue: key => { keys.push(key); return null; },
    cached: async (key, ttl, fn) => fn(),
    buildParlayResponse: async (sport, book, premium, options) => ({ sport, gameFilter: options.gameFilter,
      legs: [{ player: sport, live: options.gameFilter === "live", probability: 0.6 }], alternates: [] }),
    combineBestParlays: results => ({ legs: results.flatMap(result => result.legs), alternates: [] }), console
  };
  runInNewContext(slice(server, "async function bestParlayFor(", "const rateWindowMs"), c);
  for (const filter of ["live", "upcoming", "both"]) {
    const single = await c.bestParlayFor("basketball_nba", "fanduel", true, { rankBy: "live-performance", gameFilter: filter });
    assert.equal(single.gameFilter, filter);
    const all = await c.bestParlayForAllSports("fanduel", true, "all", "live-performance", ["basketball_nba", "icehockey_nhl"], filter);
    assert.equal(all.gameFilter, filter);
    assert.equal(all.legs.length, 2);
  }
  assert.equal(new Set(keys).size, 12);
  assert.ok(keys.every(key => /\|games:(live|upcoming|both)$/.test(key)));
  keys.length = 0;
  for (const [totals, period, timeZone] of [[true, "slate", "UTC"], ["only", "today", "America/New_York"],
    ["only", "week", "America/New_York"], ["only", "week", "America/Los_Angeles"]]) {
    await c.bestParlayFor("basketball_nba", "fanduel", true, { gameFilter: "upcoming", totals, period, timeZone });
    await c.bestParlayForAllSports("fanduel", true, "all", "live-performance", ["basketball_nba", "icehockey_nhl"],
      "upcoming", false, totals, period, timeZone);
  }
  assert.equal(new Set(keys).size, 16, "market, period and time zone isolate each cache");
  keys.length = 0;
  for (const stat of ["player_points", "player_assists"]) {
    await c.bestParlayFor("basketball_nba", "fanduel", true, { gameFilter: "upcoming", stat });
    await c.bestParlayForAllSports("fanduel", true, "all", "live-performance", ["basketball_nba", "icehockey_nhl"],
      "upcoming", false, true, "slate", "UTC", stat);
  }
  assert.equal(new Set(keys).size, 8, "stat selections cannot share single- or cross-sport caches");
});
function setup(settings = {}) {
  const toggle = { textContent: "", attributes: {}, setAttribute(key, value) { this.attributes[key] = value; } };
  const options = { children: [], append(node) { this.children.push(node); },
    querySelectorAll() { return this.children.map(label => label.children[0]); } };
  const context = {
    settings, supportedSports, soccerSupport, parlayAlerts: unpausedAlerts, isSoccer: soccerSupport.isSoccer, bestParlayGames: () => "live",
    bestParlayTotals: () => true, bestParlayPeriod: () => "slate", bestParlayStat: () => "",
    parlayLegTarget: () => 2, bestParlayLegsFor: data => parlayAlerts.selectLegs(data, 2),
    playerPropSports: {}, bpSportSelect: { querySelector: () => options },
    document: { createElement: () => ({ dataset: {} }), createTextNode: value => value,
      getElementById: () => toggle },
    element: () => ({ children: [], append(...nodes) { this.children.push(...nodes); } }),
    saves: 0, loads: 0, saveSettings() { this.saves++; }, loadBestParlay() { this.loads++; }
  };
  // VM calls have no receiver, so count through closures.
  context.saveSettings = () => context.saves++;
  context.loadBestParlay = () => context.loads++;
  runInNewContext(slice(html, "    function bestParlaySport(", "    function bestParlaySide(") +
    slice(html, "    function fillBestParlaySportCheckboxes(", "    async function loadBestParlay("), context);
  return { context, options, toggle };
}

test("compact dropdown summarizes selection while retaining native outside-click and Escape dismissal", () => {
  const { context: c, toggle } = setup();
  c.fillBestParlaySportCheckboxes();
  assert.equal(toggle.textContent, "All sports");
  c.settings.parlaySports = ["basketball_nba", "icehockey_nhl"];
  c.fillBestParlaySportCheckboxes();
  assert.equal(toggle.textContent, "2 sports");
  c.settings.parlaySports = [];
  c.fillBestParlaySportCheckboxes();
  assert.equal(toggle.textContent, "Select sports");
  assert.ok(html.includes('popovertarget="bp-sport-select"'));
  assert.ok(html.includes('class="bp-sport-select" popover'));
});

test("stat options reflect supported markets for selected sports and share common stats", () => {
  const { context: c } = setup({ parlaySports: ["basketball_nba", "icehockey_nhl"] });
  c.playerPropSports.basketball_nba = { title: "NBA player prop odds", markets: [
    ["player_points", "Points"], ["player_rebounds", "Rebounds"], ["player_assists", "Assists"] ] };
  c.playerPropSports.icehockey_nhl = { title: "NHL player prop odds", markets: [
    ["player_points", "Points"], ["player_assists", "Assists"], ["player_shots_on_goal", "Shots on goal"],
    ["player_total_saves", "Goalie saves"], ["player_goals", "Goals"] ] };
  const choices = c.bestParlayStatOptions();
  assert.deepEqual(Array.from(choices, item => item.value), ["player_points", "player_rebounds", "player_assists", "player_shots_on_goal", "player_total_saves"]);
  assert.match(choices.find(item => item.value === "player_assists").label, /NBA.*NHL/);
  assert.ok(!choices.some(item => item.value === "player_goals" || item.value === "totals"));
});

test("totals-only temporarily suppresses the saved stat filter", () => {
  const c = { settings: { parlayStat: "player_assists", parlayTotals: "only" } };
  runInNewContext(slice(html, "    function bestParlayTotals(", "    function bestParlayBook("), c);
  assert.equal(c.bestParlayStat(), "");
  c.settings.parlayTotals = true;
  assert.equal(c.bestParlayStat(), "player_assists");
});

test("cross-sport Both results retain mixed mode when all selected sports have live context", async () => {
  const c = {
    parlayRules: { minLiveLegs: 2 }, bestParlayMarkets: { basketball_nba: [], americanfootball_nfl: [] },
    parlayLastGood: new Map(), cachedValue: () => null, cached: async (key, ttl, fn) => fn(),
    bestParlayFor: async sport => ({ sport, rankBy: "mixed-performance", gameFilter: "both", scope: "mixed",
      contextSports: [sport], games: 2, legs: [{ player: sport, live: false, price: 1.5, probability: 0.6 }], alternates: [] }),
    combineBestParlays: results => ({ legs: results.flatMap(result => result.legs), alternates: [] }), console
  };
  runInNewContext(slice(server, "async function bestParlayForAllSports(", "const rateWindowMs"), c);
  const result = await c.bestParlayForAllSports("fanduel", true, "all", "live-performance",
    ["basketball_nba", "americanfootball_nfl"], "both");
  assert.equal(result.rankBy, "mixed-performance");
  assert.equal(result.scope, "soon");
  assert.equal(parlayAlerts.selectLegs(result, 8).legs.length, 2);
});

test("legacy sport preferences migrate without overriding an explicit empty selection", () => {
  assert.equal(setup({ parlaySport: "basketball_nba" }).context.bestParlaySport(), "basketball_nba");
  assert.equal(setup({ parlaySport: "all" }).context.bestParlaySport(), "all");
  assert.equal(setup({ parlaySports: [] }).context.bestParlaySport(), "");
  assert.equal(setup({ parlaySports: ["icehockey_nhl", "basketball_nba", "invalid"] }).context.bestParlaySport(), "basketball_nba,icehockey_nhl");
  assert.ok(!setup().context.bestParlaySports().includes("soccer_uefa_champs_league"));
});

test("tennis preference survives unavailable and changing tournaments and expands to active keys", () => {
  const { context: c, options } = setup({ parlaySports: ["tennis"] });
  c.supportedSports = [...supportedSports];
  c.fillBestParlaySportCheckboxes();
  const tennis = options.querySelectorAll().find(box => box.dataset.sport === "tennis");
  assert.equal(tennis.checked, true);
  assert.equal(tennis.disabled, false);
  assert.equal(c.bestParlaySport(), "", "no nonexistent tournament reaches the API");
  c.supportedSports.push("tennis_atp_open", "tennis_wta_open");
  assert.equal(c.bestParlaySport(), "tennis_atp_open,tennis_wta_open");
  c.settings.parlaySports = ["basketball_nba", "tennis"];
  assert.equal(c.bestParlaySport(), "basketball_nba,tennis_atp_open,tennis_wta_open");
  c.supportedSports = [...supportedSports, "tennis_wta_new"];
  c.settings.parlaySports = ["tennis_atp_old"];
  assert.deepEqual(Array.from(c.bestParlaySports()), ["tennis"]);
  assert.equal(c.bestParlaySport(), "tennis_wta_new");
});

test("college football and tennis can be selected without including unselected tournaments", () => {
  const { context: c, options } = setup({ parlaySports: ["americanfootball_ncaaf", "tennis"] });
  c.supportedSports = [...supportedSports, "tennis_atp_open", "tennis_wta_open"];
  c.playerPropSports.americanfootball_ncaaf = { title: "College football player prop odds", markets: [] };
  c.fillBestParlaySportCheckboxes();
  assert.equal(options.querySelectorAll().find(box => box.dataset.sport === "americanfootball_ncaaf").checked, true);
  assert.equal(options.querySelectorAll().find(box => box.dataset.sport === "tennis").checked, true);
  assert.equal(c.bestParlaySport(), "americanfootball_ncaaf,tennis_atp_open,tennis_wta_open");
  assert.ok(c.bestParlayStatOptions().some(choice => choice.value === "match_winner"));

  c.supportedSports = [...supportedSports];
  c.settings.parlaySports = c.availableParlaySports().filter(sport => sport !== "tennis");
  assert.notEqual(c.bestParlaySport(), "all", "excluding tennis must stay explicit even before tournaments are loaded");
  assert.ok(c.bestParlaySport().includes("americanfootball_ncaaf"));
});

test("all-sports requests discover tennis without expanding explicitly selected other sports", async () => {
  const start = server.indexOf('      if (url.searchParams.get("sport") === "all" && !url.searchParams.has("sports")');
  const end = server.indexOf("      const strategy =", start);
  assert.ok(start >= 0 && end > start);
  const code = `(async () => { ${server.slice(start, end)} })()`;
  for (const [query, expected] of [
    ["sport=all", true], ["sport=tennis_atp_open", true],
    ["sport=all&sports=americanfootball_ncaaf,tennis_wta_open", true],
    ["sport=americanfootball_ncaaf", false], ["sport=all&sports=americanfootball_ncaaf", false]
  ]) {
    let fetched = 0, registered = 0;
    await runInNewContext(code, {
      url: new URL(`https://example.test/?${query}`),
      fetchOddsApi: async endpoint => { assert.equal(endpoint, "sports/"); fetched++; return []; },
      registerTennisSports: () => { registered++; }
    });
    assert.equal(fetched, Number(expected), query);
    assert.equal(registered, Number(expected), query);
  }
});

test("checkboxes enable any combination, all toggles every sport, and partial selection is indeterminate", () => {
  const { context: c, options } = setup();
  c.fillBestParlaySportCheckboxes();
  const boxes = options.querySelectorAll();
  const all = boxes.find(box => box.dataset.sport === "all");
  assert.equal(all.checked, true);
  const nba = boxes.find(box => box.dataset.sport === "basketball_nba");
  nba.checked = false;
  c.changeBestParlaySports(nba);
  assert.equal(all.checked, false);
  assert.equal(all.indeterminate, true);
  assert.ok(!c.bestParlaySports().includes("basketball_nba"));
  assert.equal(c.saves, 1);
  assert.equal(c.loads, 1);
  all.checked = false;
  c.changeBestParlaySports(all);
  assert.equal(c.bestParlaySport(), "");
  assert.equal(all.indeterminate, false);
  all.checked = true;
  c.changeBestParlaySports(all);
  assert.equal(c.bestParlaySport(), "all");
  const unavailable = boxes.find(box => box.dataset.sport === "soccer_uefa_champs_league");
  assert.equal(unavailable.disabled, true);
  assert.equal(unavailable.checked, false);
  const original = options.children[0];
  c.fillBestParlaySportCheckboxes();
  assert.equal(options.children[0], original, "refresh preserves focused checkbox DOM");
});

test("empty selection pauses network requests and invalidates in-flight results", async () => {
  const { context: c } = setup({ parlaySports: [] });
  Object.assign(c, { bestParlayElement: {}, embedMode: false, bestParlayState: { sport: "all", request: 1, data: { legs: [] } },
    bestParlaySide: () => "all", bestParlayBook: () => "fanduel", renderBestParlay() {}, getJson() { throw new Error("Should not fetch"); } });
  runInNewContext(slice(html, "    async function loadBestParlay(", "    function refreshBestParlayIfOld("), c);
  await c.loadBestParlay();
  assert.equal(c.bestParlayState.loading, false);
  assert.equal(c.bestParlayState.request, 2);
  assert.equal(c.bestParlayState.data, null);
  assert.ok(html.includes('bestParlayMessage("Select at least one sport"'));
});

test("multiple checked sports reach the API as the exact selected subset", async () => {
  const { context: c } = setup({ parlaySports: ["icehockey_nhl", "basketball_nba"] });
  const paths = [];
  Object.assign(c, { bestParlayElement: {}, embedMode: false, bestParlayState: { request: 0 },
    bestParlaySide: () => "under", bestParlayBook: () => "fanduel", renderBestParlay() {}, announceBestParlaySuggestions: async () => {},
    getJson: async path => { paths.push(path); return { legs: [], sport: "basketball_nba,icehockey_nhl" }; } });
  runInNewContext(slice(html, "    async function loadBestParlay(", "    function refreshBestParlayIfOld("), c);
  await c.loadBestParlay();
  const url = new URL(paths[0], "https://example.com");
  assert.equal(url.searchParams.get("sport"), "all");
  assert.equal(url.searchParams.get("sports"), "basketball_nba,icehockey_nhl");
  assert.equal(url.searchParams.get("side"), "under");
  assert.equal(c.bestParlayState.data.sport, c.bestParlaySport());
  c.bestParlayTotals = () => "only";
  c.bestParlayPeriod = () => "week";
  await c.loadBestParlay();
  const filtered = new URL(paths[1], "https://example.com");
  assert.equal(filtered.searchParams.get("totals"), "only");
  assert.equal(filtered.searchParams.get("period"), "week");
  assert.ok(filtered.searchParams.get("tz"));
  c.bestParlayTotals = () => true;
  c.bestParlayStat = () => "player_assists";
  await c.loadBestParlay();
  assert.equal(new URL(paths[2], "https://example.com").searchParams.get("stat"), "player_assists");
});

test("subset requests use canonical selected-sport signatures and only the selected providers", async () => {
  const calls = [], cache = new Map();
  const c = { bestParlayMarkets: { icehockey_nhl: [], basketball_nba: [], baseball_mlb: [] },
    parlayLastGood: new Map(), parlayStaleMs: 1000, cachedValue: key => cache.get(key),
    cached: async (key, ttl, fn) => { const value = await fn(); cache.set(key, value); return value; },
    bestParlayFor: async sport => { calls.push(sport); return { sport, legs: [], alternates: [], injuryCheck: true }; },
    combineBestParlays: () => ({ legs: [], alternates: [] }), console };
  runInNewContext(slice(server, "async function bestParlayForAllSports(", "const rateWindowMs"), c);
  const selected = ["basketball_nba", "icehockey_nhl"];
  const result = await c.bestParlayForAllSports("fanduel", true, "all", "lowest-line", selected);
  assert.deepEqual(calls.sort(), selected);
  assert.equal(result.sport, "basketball_nba,icehockey_nhl");
  await c.bestParlayForAllSports("fanduel", true, "all", "lowest-line", [...selected].reverse());
  assert.equal(calls.length, 2, "selection order shares canonical cache");
  await c.bestParlayForAllSports("fanduel", true, "all", "lowest-line", ["baseball_mlb"]);
  assert.equal(calls[2], "baseball_mlb");
});

test("live-performance keeps a live parlay off upcoming prices and swaps short live picks only for a full pre-game parlay", async () => {
  const now = Date.now();
  const calls = [];
  const events = [{ id: "live", live: true }, { id: "upcoming", commence_time: new Date(now + 3600_000).toISOString() }];
  let liveCount = 2, pregameCount = 2, pricesDown = false;
  const legs = (count, live) => Array.from({ length: count }, (_, index) => ({ player: `${live ? "Live" : "Pre"} ${index}`, live, price: 1.8 }));
  const c = {
    contextParlaySport: (await import("./best-parlay.mjs")).contextParlaySport,
    parlayRules: { maxGames: 8, minLiveLegs: 2 }, bestParlayMarkets: { basketball_wnba: ["player_points"] },
    cached: async (key, ttl, fn) => fn(), fetchPlayerInjuries: async () => [], injuredPlayers: () => new Set(),
    fetchOddsApi: async () => events, selectSlate: list => ({ scope: "soon", events: list }),
    parlayLiveGame: async () => ({ state: "in" }),
    parlayEventOdds: async (sport, event) => {
      calls.push(event.id);
      if (pricesDown && event.id === "upcoming") throw new Error("odds feed down");
      return {};
    },
    buildBestParlay: options => ({ legs: options.rankBy === "live-performance" ? legs(liveCount, true) : legs(pregameCount, false), alternates: [], bookGames: 1 }),
    console
  };
  runInNewContext(slice(server, "async function buildParlayResponse(", "const easternDates"), c);
  const run = () => c.buildParlayResponse("basketball_wnba", "fanduel", true, { rankBy: "live-performance" });

  const live = await run();
  assert.equal(live.rankBy, "live-performance");
  assert.equal(live.scope, "live");
  assert.equal(live.legs.length, 2);
  assert.deepEqual(calls, ["live"], "a live parlay never prices the upcoming games");

  liveCount = 1;
  calls.length = 0;
  const pregame = await run();
  assert.equal(pregame.rankBy, "pregame-probability");
  assert.equal(pregame.scope, "soon");
  assert.deepEqual(Array.from(pregame.legs, leg => leg.player), ["Pre 0", "Pre 1"]);
  assert.equal(pregame.live.games, 1);
  assert.equal(pregame.live.legs, 1);
  assert.deepEqual(Array.from(pregame.liveLegs, leg => leg.player), ["Live 0"], "the lone live pick stays available to a cross-sport parlay");
  assert.deepEqual(calls, ["live", "upcoming"]);

  liveCount = 0;
  pregameCount = 1;
  const short = await run();
  assert.equal(short.rankBy, "live-performance", "pre-game picks that can't fill a parlay leave the live answer");
  assert.equal(short.legs.length, 0);
  assert.equal(short.liveLegs, undefined);

  liveCount = 1;
  pregameCount = 2;
  pricesDown = true;
  const down = await run();
  assert.equal(down.rankBy, "live-performance", "a failed pre-game fallback keeps the live answer");
  assert.equal(down.legs.length, 1, "cross-sport aggregation can combine single qualifying legs");
});

test("with no game live, live-performance falls back to the upcoming slate ranked by pre-game probability", async () => {
  const now = Date.now();
  const calls = [], builds = [];
  const events = [
    { id: "started", commence_time: new Date(now - 3 * 3600_000).toISOString() },
    { id: "tonight", commence_time: new Date(now + 3600_000).toISOString() }
  ];
  let state = "post";
  const c = {
    contextParlaySport: (await import("./best-parlay.mjs")).contextParlaySport,
    parlayRules: { maxGames: 8, minLiveLegs: 2 }, bestParlayMarkets: { basketball_wnba: ["player_points"], basketball_nba: ["player_points"], americanfootball_nfl: ["player_pass_yds"] },
    cached: async (key, ttl, fn) => fn(), fetchPlayerInjuries: async () => [], injuredPlayers: () => new Set(),
    fetchOddsApi: async () => events,
    selectSlate: (list, at) => ({ scope: "soon", events: list.map(event => ({ ...event, live: Date.parse(event.commence_time) <= at })) }),
    parlayLiveGame: async () => ({ state }),
    parlayEventOdds: async (sport, event, book, premium, at, rankBy) => { calls.push([event.id, rankBy]); return {}; },
    buildBestParlay: options => { builds.push(options.rankBy); return { legs: [{ player: "Sample", live: false, price: 1.5 }], alternates: [], bookGames: 1 }; },
    console
  };
  runInNewContext(slice(server, "async function buildParlayResponse(", "const easternDates"), c);
  for (const sport of ["basketball_nba", "americanfootball_nfl"]) {
    const upcoming = await c.buildParlayResponse(sport, "fanduel", true, { rankBy: "live-performance", gameFilter: "upcoming" });
    assert.equal(upcoming.legs.length, 1);
    assert.equal(upcoming.rankBy, "pregame-probability");
    assert.deepEqual(calls, [["tonight", "pregame-probability"]]);
    assert.deepEqual(builds, ["pregame-probability"]);
    calls.length = 0;
    builds.length = 0;
  }
  const pregame = await c.buildParlayResponse("basketball_wnba", "fanduel", true, { rankBy: "live-performance" });
  assert.equal(pregame.rankBy, "pregame-probability");
  assert.equal(pregame.scope, "soon");
  assert.equal(pregame.legs.length, 1);
  assert.deepEqual(calls, [["tonight", "pregame-probability"]]);
  assert.deepEqual(builds, ["pregame-probability"]);

  state = "in";
  calls.length = 0;
  builds.length = 0;
  c.buildBestParlay = options => { builds.push(options.rankBy); return { legs: [], alternates: [], bookGames: 1 }; };
  const live = await c.buildParlayResponse("basketball_wnba", "fanduel", true, { rankBy: "live-performance" });
  assert.equal(live.rankBy, "live-performance", "with a game on and no pre-game parlay either, the live answer stands");
  assert.equal(live.scope, "live");
  assert.equal(live.legs.length, 0);
  assert.deepEqual(calls, [["started", "live-performance"], ["tonight", "pregame-probability"]]);
  assert.deepEqual(builds, ["live-performance", "pregame-probability"]);
});

test("cross-sport pre-game picks fill in whenever the selected sports' live picks can't form a parlay", async () => {
  const picks = (prefix, sport, count, live) => Array.from({ length: count }, (_, index) => ({ player: `${prefix} ${sport} ${index}`, price: live ? 2 : 1.4, live }));
  const pre = (sport, count = 1, extra = {}) => ({ sport, rankBy: "pregame-probability", scope: "soon", games: 2, legs: picks("Pre", sport, count, false), alternates: [], ...extra });
  const on = (sport, count) => ({ sport, rankBy: "live-performance", scope: "live", games: 1, live: { games: 1, bookGames: 1 }, legs: picks("Live", sport, count, true), alternates: [] });
  const answers = { basketball_nba: pre("basketball_nba"), icehockey_nhl: pre("icehockey_nhl") };
  const c = {
    parlayRules: { minLiveLegs: 2 }, bestParlayMarkets: { basketball_nba: [], icehockey_nhl: [] },
    parlayLastGood: new Map(), cachedValue: () => null, cached: async (key, ttl, fn) => fn(),
    bestParlayFor: async sport => answers[sport],
    combineBestParlays: results => ({ legs: results.flatMap(result => result.legs), alternates: [] }),
    console
  };
  runInNewContext(slice(server, "async function bestParlayForAllSports(", "const rateWindowMs"), c);
  const run = () => c.bestParlayForAllSports("fanduel", true, "all", "live-performance", ["basketball_nba", "icehockey_nhl"]);
  const players = result => Array.from(result.legs, leg => leg.player);

  let result = await run();
  assert.equal(result.rankBy, "pregame-probability");
  assert.equal(result.scope, "soon");
  assert.deepEqual(players(result), ["Pre basketball_nba 0", "Pre icehockey_nhl 0"]);

  answers.basketball_nba = on("basketball_nba", 2);
  result = await run();
  assert.equal(result.rankBy, "live-performance");
  assert.equal(result.scope, "live");
  assert.deepEqual(players(result), ["Live basketball_nba 0", "Live basketball_nba 1"], "a live parlay keeps pre-game picks out");
  assert.equal(result.games, 1);

  answers.basketball_nba = on("basketball_nba", 1);
  answers.icehockey_nhl = pre("icehockey_nhl", 2);
  result = await run();
  assert.equal(result.rankBy, "pregame-probability", "one live pick can't form a parlay, so pre-game picks fill in");
  assert.deepEqual(players(result), ["Pre icehockey_nhl 0", "Pre icehockey_nhl 1"]);
  assert.equal(result.live.games, 1);

  answers.icehockey_nhl = pre("icehockey_nhl", 2, { live: { games: 2, bookGames: 1 }, liveLegs: picks("Live", "icehockey_nhl", 1, true) });
  result = await run();
  assert.equal(result.rankBy, "live-performance", "a sport's lone live pick still pairs with another sport's");
  assert.deepEqual(players(result), ["Live basketball_nba 0", "Live icehockey_nhl 0"]);
  assert.equal(result.games, 3);

  answers.basketball_nba = on("basketball_nba", 0);
  answers.icehockey_nhl = pre("icehockey_nhl", 1);
  result = await run();
  assert.equal(result.rankBy, "live-performance", "with games on and no full pre-game parlay, the live answer stands");
  assert.equal(result.legs.length, 0);
});

test("client shows pre-game fallback legs without a live read and explains an empty fallback", () => {
  const c = { parlayAlerts, parlayLegTarget: () => 8, bestParlayPool: data => data.legs, isBestParlayRemoved: leg => leg.removed,
    liveLegRead: leg => leg.read };
  runInNewContext(pickEstimateCode + slice(html, "    function bestParlayLegsFor(", "    function bestParlayOutcomeText("), c);
  const leg = { live: false, price: 2, probability: 0.7 };
  assert.equal(c.bestParlayLegsFor({ rankBy: "pregame-probability", legs: [leg, { ...leg, price: 2.1 }] }).legs.length, 2);
  assert.equal(c.bestParlayLegsFor({ rankBy: "live-performance", legs: [leg, { ...leg, price: 2.1 }] }).legs.length, 0);
  const e = { sportsbookTitle: () => "FanDuel", bestParlayMessage: (title, text) => ({ title, text }), bestParlayState: {},
    countText: (count, word) => `${count} ${word}`, liveSkipText: () => "" };
  runInNewContext(slice(html, "    function bestParlayEmptySlide(", "    function bestParlayAllRemovedSlide("), e);
  const empty = e.bestParlayEmptySlide({ rankBy: "pregame-probability", sport: "basketball_nba", legs: [], games: 3, bookGames: 3 }, "fanduel");
  assert.match(empty.title, /pre-game/i);
  assert.match(empty.text, /No game is live/);
  assert.match(empty.text, /55% estimated hit chance and a price of -500 or better at FanDuel/);
  assert.doesNotMatch(empty.text, /\+100/);
});

test("missing and unavailable stat suggestions show distinct messages", () => {
  const c = { sportsbookTitle: () => "FanDuel", bestParlayMessage: (title, text) => ({ title, text }),
    bestParlayState: { error: "Feed unavailable" }, bestParlayStat: () => "player_assists" };
  runInNewContext(slice(html, "    function bestParlayEmptySlide(", "    function bestParlayAllRemovedSlide("), c);
  assert.match(c.bestParlayEmptySlide(null, "fanduel").text, /Feed unavailable/);
  assert.match(c.bestParlayEmptySlide({ markets: [], legs: [] }, "fanduel").title, /No selected stat/);
});

test("client pauses a live-positive parlay below two eligible legs, including after a player is removed", () => {
  const c = { parlayAlerts, parlayLegTarget: () => 8, bestParlayPool: data => data.legs, isBestParlayRemoved: leg => leg.removed,
    liveLegRead: leg => leg.read };
  runInNewContext(pickEstimateCode + slice(html, "    function bestParlayLegsFor(", "    function bestParlayOutcomeText("), c);
  const leg = { live: true, price: 2, probability: 0.55, read: { clock: "Q2" } };
  const data = { rankBy: "live-positive", legs: [leg, { ...leg, price: 2.1 }, { ...leg, price: 1.9 }, { ...leg, live: false }] };
  assert.equal(c.bestParlayLegsFor(data).legs.length, 2);
  data.legs[1].removed = true;
  assert.equal(c.bestParlayLegsFor(data).legs.length, 0);
});

test("low reported odds credits do not block single-sport or cross-sport suggestions", async () => {
  for (const [remaining, used] of [[249, 251], [999, 9001], [0, 500]]) {
    for (const gameFilter of ["live", "upcoming", "both"]) {
      let requests = 0;
      const sports = ["basketball_nba", "icehockey_nhl"];
      const c = {
        URL, AbortSignal, apiKey: "test-key",
        fetch: async () => {
          requests++;
          return new Response("[]", { headers: {
            "x-requests-remaining": String(remaining), "x-requests-used": String(used)
          } });
        },
        parlayRules: { maxGames: 8, minLiveLegs: 2 },
        bestParlayMarkets: Object.fromEntries(sports.map(sport => [sport, ["player_points"]])),
        buildParlayResponse: async (sport, book, premium, options) => {
          await c.requestOddsApi(`sports/${sport}/events`, {});
          return { sport, book, gameFilter: options.gameFilter, scope: gameFilter === "live" ? "live" : "soon",
            rankBy: gameFilter === "upcoming" ? "pregame-probability" : "live-performance", stale: false,
            legs: [0, 1].map(index => ({ player: `${sport} ${index}`, live: gameFilter === "live", price: 1.8, probability: 0.6 })),
            alternates: [] };
        },
        combineBestParlays: results => ({ legs: results.flatMap(result => result.legs), alternates: [] }),
        console
      };
      runInNewContext(slice(server, "async function requestOddsApi(", "async function fetchEspnJson(") +
        slice(server, "const apiCache = new Map();", "async function parlayEventOdds(") +
        slice(server, "async function bestParlayFor(", "const rateWindowMs"), c);
      await c.requestOddsApi("sports/", {});
      const single = () => c.bestParlayFor(sports[0], "fanduel", true, { rankBy: "live-performance", gameFilter });
      const crossSport = () => c.bestParlayForAllSports("fanduel", true, "all", "live-performance", sports, gameFilter);
      const result = await single();
      assert.equal(result.legs.length, 2);
      assert.equal(result.gameFilter, gameFilter);
      assert.equal(result.stale, false);
      const merged = await crossSport();
      assert.equal(merged.legs.length, 4);
      assert.equal(merged.gameFilter, gameFilter);
      assert.equal(requests, 4, "low usage headers must not prevent fresh requests");
      assert.equal(await single(), result);
      assert.equal(await crossSport(), merged);
      assert.equal(requests, 4, "fresh cached suggestions still avoid extra provider requests");
    }
  }
});

test("live-performance requests never return last-good fallback on provider failure", async () => {
  const c = {
    parlayRules: { maxGames: 8 }, bestParlayMarkets: { basketball_nba: [], icehockey_nhl: [] },
    parlayLastGood: new Map(), parlayStaleMs: 30 * 60_000, cachedValue: () => null,
    cached: async () => { throw new Error("Provider offline"); },
    console: { error() {} }
  };
  runInNewContext(slice(server, "async function bestParlayFor(", "const rateWindowMs"), c);
  for (const gameFilter of ["", "live", "upcoming", "both"]) {
    const suffix = gameFilter ? `|games:${gameFilter}` : "";
    const keys = ["basketball_nba|fanduel|full|8|plain|all|live-performance", "all|fanduel|full|all|live-performance"];
    for (const key of keys) {
      c.parlayLastGood.set(`best-parlay:${key}${suffix}`, { generatedAt: new Date().toISOString(), scope: "live", legs: [{ price: 2 }] });
    }
    await assert.rejects(c.bestParlayFor("basketball_nba", "fanduel", true, { rankBy: "live-performance", gameFilter }), error => error.status === 503);
    await assert.rejects(c.bestParlayForAllSports("fanduel", true, "all", "live-performance", undefined, gameFilter), error => error.status === 503);
  }
});

test("one qualifying live leg from each selected sport forms a cross-sport parlay", async () => {
  const seen = [];
  const c = {
    bestParlayMarkets: { basketball_nba: [], icehockey_nhl: [], baseball_mlb: [] },
    parlayLastGood: new Map(), cachedValue: () => null, cached: async (key, ttl, fn) => fn(),
    bestParlayFor: async (sport, book, premium, options) => {
      seen.push({ sport, rankBy: options.rankBy });
      return { sport, scope: "live", legs: [{ player: sport, price: 2, live: true, probability: 0.48 }], alternates: [] };
    },
    combineBestParlays: results => ({ legs: results.flatMap(result => result.legs), alternates: [] }),
    console
  };
  runInNewContext(slice(server, "async function bestParlayForAllSports(", "const rateWindowMs"), c);
  const result = await c.bestParlayForAllSports("fanduel", true, "all", "live-performance", ["basketball_nba", "icehockey_nhl"]);
  assert.equal(result.legs.length, 2);
  assert.equal(result.scope, "live");
  assert.deepEqual(seen, [{ sport: "basketball_nba", rankBy: "live-performance" }, { sport: "icehockey_nhl", rankBy: "live-performance" }]);
});

test("a failed refresh clears unverified current suggestions", async () => {
  const c = {
    bestParlayElement: {}, embedMode: false, settings: {}, parlayAlerts: unpausedAlerts,
    bestParlayState: { sport: "basketball_nba", side: "all", book: "fanduel", request: 0, data: { legs: [{ price: 2 }] } },
    bestParlaySport: () => "basketball_nba", bestParlaySide: () => "all", bestParlayBook: () => "fanduel", bestParlayGames: () => "live",
    bestParlayTotals: () => true, bestParlayPeriod: () => "slate", bestParlayStat: () => "",
    renderBestParlay() {}, getJson: async () => { throw new Error("Feed unavailable"); }
  };
  runInNewContext(slice(html, "    async function loadBestParlay(", "    function refreshBestParlayIfOld("), c);
  await c.loadBestParlay();
  assert.equal(c.bestParlayState.data, null);
  assert.equal(c.bestParlayState.error, "Feed unavailable");
});

test("pause clears in-flight and saved suggestions and renders the reason without showing old legs", async () => {
  let resolve;
  const alerts = { ...parlayAlerts, suggestionsPaused: false };
  const state = { request: 0 };
  const c = {
    parlayAlerts: alerts, bestParlayElement: { classList: { add() {}, remove() {} } }, embedMode: false, bestParlayState: state,
    bestParlaySport: () => "basketball_nba", bestParlaySide: () => "all", bestParlayBook: () => "fanduel",
    bestParlayGames: () => "live", bestParlayTotals: () => true, bestParlayPeriod: () => "slate", bestParlayStat: () => "", settings: {},
    renderBestParlay() {}, getJson: () => new Promise(done => { resolve = done; })
  };
  runInNewContext(slice(html, "    async function loadBestParlay(", "    function refreshBestParlayIfOld("), c);
  const pending = c.loadBestParlay();
  alerts.suggestionsPaused = true;
  await c.loadBestParlay();
  resolve({ legs: [{ player: "Old pick" }, { player: "Other pick" }] });
  await pending;
  assert.equal(state.data, null);
  assert.equal(state.loading, false);

  let displayed;
  Object.assign(c, {
    bpSportLabel: {}, bpScopeLabel: {}, bpSubText: {}, bpPreviousNote: {}, bpStats: { replaceChildren() {} },
    bpViewport: { replaceChildren(value) { displayed = value; } },
    bpCounter: {}, bpProgressBar: { classList: { remove() {} } },
    document: { getElementById: () => ({ replaceChildren() {} }) },
    bestParlayMessage: (title, text) => ({ title, text }), setBestParlayExpanded() {},
    previousBestParlay() { throw new Error("Saved suggestions must not be shown during the pause"); }
  });
  state.shown = { legs: [{ player: "Old pick" }] };
  runInNewContext(slice(html, "    function drawBestParlay(", "    function renderBestParlayStats("), c);
  c.drawBestParlay();
  assert.equal(state.shown, null);
  assert.match(displayed.title, /paused/i);
  assert.match(displayed.text, /validated/i);
});

test("expert suggestions are hidden without fetching the published feed during the pause", () => {
  const status = {}, list = { replaceChildren() { this.cleared = true; } }, view = {}, rule = {}, label = {};
  const nodes = { "expert-status": status, "expert-cards": list, "expert-view": view, "expert-rule": rule };
  const c = { parlayAlerts, document: { getElementById: id => nodes[id], querySelector: () => label },
    fetch() { throw new Error("Paused expert picks must not be fetched"); } };
  const script = "(() => {\n" + slice(html, '  const status = document.getElementById("expert-status")', "</script>");
  runInNewContext(script, c);
  assert.match(status.textContent, /paused/i);
  assert.equal(list.cleared, true);
  assert.equal(view.hidden, true);
  assert.equal(rule.hidden, true);
  assert.equal(label.hidden, true);
});

test("previous suggestions remain hidden while automated suggestions resume", () => {
  const c = { parlayAlerts, localStorage: { getItem() { throw new Error("Historical picks must remain hidden"); } } };
  runInNewContext(slice(html, '    const bestParlayPreviousKey =', '    const bestParlayAlertStorageKey ='), c);
  assert.equal(c.previousBestParlay(), null);
});

test("the latest qualifying parlay survives empty and failed refreshes without becoming current data", async () => {
  const storage = new Map();
  let book = "fanduel", removed = false;
  const leg = player => ({ player, eventId: player, price: 2, probability: 0.55, market: "player_points",
    line: 20.5, side: "over", live: true, read: { clock: "Q2" } });
  const data = legs => ({ sport: "basketball_nba", side: "all", book: "fanduel", gameFilter: "live",
    rankBy: "live-performance", legs, alternates: [] });
  let result = data([leg("Alpha"), leg("Bravo")]);
  const alerts = [];
  const c = {
    settings: { parlayStrategy: "standard" }, parlayAlerts: unpausedAlerts, bestParlayElement: {}, embedMode: false, bestParlayState: { request: 0 },
    bestParlaySport: () => "basketball_nba", bestParlayBook: () => book, bestParlaySide: () => "all", bestParlayGames: () => "live",
    bestParlayTotals: () => true, bestParlayPeriod: () => "slate", bestParlayStat: () => "",
    parlayLegTarget: () => 2, bestParlayLegsFor: value => parlayAlerts.selectLegs(value, 2, () => removed),
    localStorage: { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value) },
    renderBestParlay() {}, announceBestParlaySuggestions: async value => alerts.push(value),
    getJson: async () => { if (result instanceof Error) throw result; return result; }, console
  };
  const helpers = slice(html, '    const bestParlayPreviousKey =', '    const bestParlayAlertStorageKey =');
  runInNewContext(helpers + slice(html, "    async function loadBestParlay(", "    function refreshBestParlayIfOld("), c);
  await c.loadBestParlay();
  result = data([]);
  await c.loadBestParlay();
  assert.equal(c.bestParlayState.data.legs.length, 0);
  assert.deepEqual(Array.from(c.previousBestParlay().legs, leg => leg.player), ["Alpha", "Bravo"]);
  assert.equal(c.previousBestParlay().previous, true);
  assert.equal(c.previousBestParlay().stale, true);
  assert.ok(alerts.every(value => !value.previous), "historical data never enters the alert pipeline");
  result = new Error("Feed unavailable");
  await c.loadBestParlay();
  assert.equal(c.bestParlayState.data, null);
  assert.equal(c.bestParlayState.error, "Feed unavailable");
  assert.equal(c.previousBestParlay().legs.length, 2);
  const reloaded = { ...c };
  runInNewContext(helpers, reloaded);
  assert.equal(reloaded.previousBestParlay().legs[0].player, "Alpha", "history survives reloading the page");
  book = "draftkings";
  assert.equal(c.previousBestParlay(), null, "saved picks cannot cross sportsbook/filter selections");
  book = "fanduel";
  removed = true;
  assert.equal(c.previousBestParlay(), null, "removed players are not restored by the fallback");
  removed = false;
  result = data([leg("Charlie"), leg("Delta")]);
  await c.loadBestParlay();
  assert.equal(c.bestParlayState.data.legs[0].player, "Charlie");
  assert.equal(c.previousBestParlay().legs[0].player, "Charlie");
  c.rememberBestParlay({ ...data([leg("Old"), leg("Older")]), stale: true });
  c.rememberBestParlay(data([leg("Only one")]));
  assert.equal(c.previousBestParlay().legs[0].player, "Charlie", "nonqualifying or stale data cannot replace history");
});

test("historical leg cards omit live badges, current forecasts and pick actions", () => {
  const node = (tag, cls, text = "") => ({ tag, cls, text, children: [], setAttribute() {}, append(...items) { this.children.push(...items); } });
  const content = el => typeof el === "string" ? el : [el.text, ...el.children.map(content)].join(" ");
  const c = { element: node, createPickVisual: () => node("span", "pick-visual"), bestParlayOutcomeText: () => "Over 20.5 points",
    teamNickname: name => name, sportsbookTitle: () => "FanDuel", formatAmericanOdds: () => "+100", formatSlateTime: () => "Yesterday",
    liveLegRead() { throw new Error("Do not treat a saved read as live"); },
    createParlayEvidence: (leg, read, book, previous) => { assert.equal(read, null); assert.equal(previous, true); return node("dl", "", "Saved estimate"); }
  };
  runInNewContext(slice(html, "    function createBestParlayLeg(", "    // A leg's percentage counts up"), c);
  const row = c.createBestParlayLeg({ player: "Alpha", away: "Away", home: "Home", live: true, read: { clock: "Q2" } }, 1, "basketball_nba", "fanduel", true, true);
  assert.match(content(row), /Saved pick/);
  assert.match(content(row), /Saved estimate/);
  assert.doesNotMatch(content(row), /LIVE|Q2/);
  assert.equal(row.children.some(item => item.tag === "button"), false);
});

test("live-performance client takes any odds at the displayed 55% estimate, while Smart pair still needs +100", () => {
  const c = { parlayAlerts, parlayLegTarget: () => 2, bestParlayPool: data => [...data.legs, ...(data.alternates || [])], isBestParlayRemoved: leg => leg.removed,
    liveLegRead: leg => leg.read };
  runInNewContext(pickEstimateCode + slice(html, "    function bestParlayLegsFor(", "    function bestParlayOutcomeText("), c);
  const leg = { live: true, price: 2, probability: 0.5, estimatedHitProbability: 0.55, read: { clock: "Q2" } };
  const data = { rankBy: "live-performance", legs: [
    { ...leg, price: 1.25, estimatedHitProbability: 0.9 }, { ...leg, estimatedHitProbability: 0.54999 },
    leg, { ...leg, price: 1 }, { ...leg, live: false }, { ...leg, estimatedHitProbability: Infinity },
    { ...leg, estimatedHitProbability: 1.1 }, { ...leg, price: Infinity }
  ], alternates: [{ ...leg, price: 1.5 }, { ...leg, price: 2.2 }] };
  assert.deepEqual(Array.from(c.bestParlayLegsFor(data).legs, item => item.price), [1.25, 2]);
  assert.deepEqual(Array.from(c.bestParlayLegsFor({ ...data, smart: true }).legs, item => item.price), [2, 2.2]);
  leg.removed = true;
  assert.deepEqual(Array.from(c.bestParlayLegsFor(data).legs, item => item.price), [1.25, 1.5]);
  data.legs[0].removed = true;
  data.alternates[0].removed = true;
  assert.equal(c.bestParlayLegsFor(data).legs.length, 0);
  assert.ok(server.includes('bestParlayForAllSports(book, premium, sideFilter, "live-performance", selectedSports, gameFilter, smart, totals, period, timeZone, stat, moneyline)'));
  assert.ok(server.includes('bestParlayFor(sport, book, premium, { sideFilter, rankBy: "live-performance", gameFilter, smart, totals, period, timeZone, stat, moneyline })'));
});
