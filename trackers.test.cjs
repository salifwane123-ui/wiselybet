const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { pathToFileURL } = require("node:url");
const { runInNewContext } = require("node:vm");
const tennisSupport = require("./tennis.js");
const basketballTracking = require("./basketball-tracking.js");

const html = readFileSync(join(__dirname, "index.html"), "utf8");
function slice(start, end) {
  const from = html.indexOf(start);
  const to = html.indexOf(end, from);
  assert.ok(from >= 0 && to > from, `Couldn't find the code starting at ${JSON.stringify(start)}`);
  return html.slice(from, to);
}
const code = [
  slice("    function normalizeTeamName(", "    function teamNamesMatch("),
  slice("    // True once a pick's stat reached its target", "    function burstBellSparks("),
  slice("    const baseballPitcherStats = new Set(", "    function sportEmoji(tracker) {"),
  slice("    // Over and Under picks share one stored threshold", "    const trackerSnapshots = new Map();"),
  slice("    function createParlay(", "    function renameParlay("),
  slice("    // Default names (\"Parlay 2\") follow", "    // Asks what to do with the picks before a parlay is deleted."),
  slice("    function restoreRequestedTargets(", "    function setParlaySportsbook("),
  slice("    function chooseBookLine(", "    const bookPropsCache"),
  slice("    const suggestionId = suggest =>", "    // Unanswered suggestions expire"),
  slice("    // A parlay wins only if every leg hits", "    // Applause:"),
  slice("    function replacementFactor(snapshot) {", "    function trackerInsight(tracker, snapshot) {"),
  slice("    function trackerInsight(tracker, snapshot) {", "    // Always-on performance read"),
  slice("    function pickMessage(tracker, snapshot, points) {", "    let audioContext = null;"),
  slice("    function assessTracker(tracker, snapshot) {", "    // End-of-game recap:"),
  slice("    // Over keys keep their original shape", "    function syncTrackButtons"),
  slice("    // Adds a pick to a parlay, or as a single pick", "    const historyKey = "),
  slice("    const historyKey = ", "    function historyRecord()"),
  slice("    function paceModel(tracker) {", "    function baseballRead("),
  slice("    // Copies of a pick in several parlays pop for the same play", "    // Sparks and confetti flying out"),
  slice("    // Add to tracker puts the whole parlay in the tracker", "    // A short note that the picks are in the tracker, with Undo."),
  slice("    function normalizeName(", "    function normalizeSignalName("),
  slice("    // Players the user took out of the best parlay", "    function bestParlayLegText("),
  slice("    function bestParlayOutcomeText(", "    // The book and state lists are declared"),
  slice("    function parlayPickEstimate(", "    function createParlayEvidence("),
  slice("    const trackerHeaderAnimationStart =", "    function setupTrackerHeaders("),
  slice("    // Expert review: right after a suggested parlay", "    function createParlayBookTools(")
].join("\n");
const trackerSnapshots = new Map();
const storage = new Map();
let selectedParlayLegCount = 2;
let clock = Date.parse("2025-01-15T00:00:00Z");
class FakeDate extends Date {
  static now() { return clock; }
}
const noop = () => {};
const timers = [];
const sounds = [];
// The page's own state; functions that reassign `trackers` or `parlays` update these properties.
const context = {
  tennisSupport,
  parlayAlerts: require("./parlay-alerts.js"),
  soccerSupport: require("./soccer.js"),
  isSoccer: require("./soccer.js").isSoccer,
  trackerSnapshots,
  trackers: [],
  parlays: [],
  parlayBookState: new Map(),
  suggestionSeenAt: new Map(),
  parlayLegTarget: () => selectedParlayLegCount,
  currentEvents: [{ id: "e1", home_team: "Boston Celtics", away_team: "New York Knicks", commence_time: "2025-01-15T00:30:00Z" }],
  localStorage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, String(value)) },
  Date: FakeDate,
  window: { setTimeout: callback => timers.push(callback) },
  saveTrackers: noop,
  saveParlays: noop,
  syncTrackButtons: noop,
  setTrackerPanelOpen: noop,
  renderTrackers: noop,
  renderHistory: noop,
  forgetSuggestions: noop,
  queueSound: sound => sounds.push(sound.name),
  playCashSound: function cash() {},
  playScoreSound: function score() {},
  pollTrackers: async () => {},
  trackerStats: { PTS: { label: "Points", short: "PTS" }, REB: { label: "Rebounds", short: "REB" }, AST: { label: "Assists", short: "AST" }, H: { label: "Hits", short: "H" } },
  isFootballSport: sport => sport === "americanfootball_nfl" || sport === "americanfootball_ncaaf",
  marketToTrackerStatBySport: { basketball_nba: { player_points: "PTS", player_rebounds: "REB", player_assists: "AST" } },
  sportsbookTitle: key => ({ draftkings: "DraftKings", fanduel: "FanDuel" })[key] || key,
  propMarketPhrase: (sport, market) => market === "player_rebounds" ? "rebounds" : "points",
  element: (tag, className, text = "") => ({
    tag, className, textContent: text, children: [],
    append(...children) { this.children.push(...children); }
  }),
  setParlaySportsbook: (parlay, book) => { parlay.sportsbook = book; },
  bpReview: { dataset: {}, hidden: true, title: "", classList: { toggle: noop }, replaceChildren: noop }
};
const page = runInNewContext(`${code}
({ trackerSide, isUnderPick, pickGoal, pickScore, pickOutcome, trackerReview, pickMessage, assessTracker, chooseBookLine, parlayStatus, trackerKey, underProjection, underChance, underRead,
   trackerInsight, trackerMonitorCounts,
   pickIdentity, pickSlot, pickCopyIn, addTracker, placeTrackedPick, deleteParlay, recordHistory, readHistory, goalReachedNames, firstAnnouncement,
   playOnce, bestParlayPicks, trackBestParlayPicks, addBestParlayToTracker, parlayWinOdds, bestParlayLegsFor, bestParlayPlayerKey, rememberBestParlayRemoved,
   forgetBestParlayRemoved, syncBestParlayRemoved, trackerClock, suggestionsSettled, bookSuggestionPending,
  disableParlaySuggestions, bestParlayOutcomeText, bestParlayLegText, createLiveNow, measureTrackerHeader });`, context);
// Objects made inside the vm have their own prototypes; compare plain copies.
const plain = value => JSON.parse(JSON.stringify(value));

test("NBA and NFL board markets select their matching tracker stat and line", () => {
  const c = { soccerSupport: { leagues: {} }, Object };
  const config = runInNewContext(`${slice("    const trackerStats = {", "    const baseballPitcherStats = new Set(")}
    ({ trackerStats, trackerStatsBySport, marketToTrackerStatBySport })`, c);
  const node = tag => ({ tag, value: "", children: [], listeners: {}, dataset: {},
    classList: { toggle() {}, remove() {} }, setAttribute() {},
    append(...items) { this.children.push(...items); },
    addEventListener(name, fn) { this.listeners[name] = fn; } });
  Object.assign(c, config, { element: node, document: { createElement: node },
    syncTrackButtons() {}, isScoreStat: stat => ["GPTS", "TPTS"].includes(stat) });
  runInNewContext(slice("    function createTrackControls(", "    // Adds a pick to a parlay"), c);
  const markets = {
    basketball_nba: { player_threes: "3PM", player_blocks: "BLK", player_steals: "STL",
      player_turnovers: "TO", player_points_rebounds_assists: "PRA" },
    americanfootball_nfl: { player_pass_yds: "PYD", player_pass_tds: "PTD", player_pass_completions: "PCMP",
      player_pass_attempts: "PATT", player_pass_interceptions: "PINT", player_rush_yds: "RYD",
      player_rush_tds: "RTD", player_rush_attempts: "RATT", player_receptions: "REC",
      player_reception_yds: "RECYD", player_reception_tds: "RECTD", player_pass_rush_yds: "PRYD",
      player_rush_reception_yds: "RRYD", player_anytime_td: "TD" }
  };
  for (const [sport, entries] of Object.entries(markets)) {
    for (const [market, stat] of Object.entries(entries)) {
      const { form } = c.createTrackControls({ player: "Player", lines: [{ point: 2.5 }] }, sport, "e1", market);
      assert.equal(form.children.find(item => item.tag === "select").value, stat, market);
      assert.equal(form.children.find(item => item.tag === "input").value, stat === "TD" ? "1" : "3", market);
    }
  }
});

test("basketball tracker reads additional ESPN stats and waits for missing final data", () => {
  const snapshots = new Map();
  const c = { tennisSupport, basketballTracking, trackerSnapshots: snapshots, trackers: [], parlays: [],
    isSoccer: () => false, isFootballSport: () => false, isUnderPick: () => false,
    isScoreStat: () => false, normalizeTeamName: value => value, scoreTrackerStats: {},
    gameMinutesRemaining: () => 20, saveTrackers() {} };
  runInNewContext(slice("    function trackerReview(", "    const trackerSnapshots ="), c);
  runInNewContext(slice("    function trackerUpdatesEnabled(", "    // Packs the tracking windows"), c);
  const stats = { "3PT": "3-8", BLK: "2", STL: "1", TO: "4", PTS: "22", REB: "7", AST: "5" };
  const game = values => ({ state: "in", teams: [{ players: [{ name: "Player", onCourt: true,
    stats: Object.entries(values).map(([label, value]) => ({ label, value })) }] }] });
  for (const [stat, expected] of [["3PM", 3], ["BLK", 2], ["STL", 1], ["TO", 4], ["PRA", 34]]) {
    const tracker = { key: stat, sport: "basketball_nba", name: "Player", stat, target: expected + 1 };
    c.updateTracker(tracker, game(stats), "", { silent: true });
    assert.equal(snapshots.get(stat).current, expected);
    assert.equal(c.trackerStartValue(tracker, game(stats), snapshots.get(stat), stats, null), expected);
    const missing = { ...stats };
    delete missing[stat === "3PM" ? "3PT" : stat === "PRA" ? "REB" : stat];
    c.updateTracker(tracker, { ...game(missing), state: "post" }, "", { silent: true });
    assert.match(snapshots.get(stat).error, /unavailable/);
    assert.equal(c.pickOutcome(tracker, snapshots.get(stat)), "live");
  }
  assert.equal(basketballTracking.value("3PM", { "3PT": "3-2" }), null);
});

test("individual tracker remove controls are hidden only when the game is final", () => {
  const code = slice('        const top = element("div", "tracker-top");', '        const score = tracker.stat === "ML"');
  const removed = [];
  function node(tag, className, textContent = "") {
    return {
      tag, className, textContent, children: [], listeners: {}, attributes: {},
      append(...children) { this.children.push(...children); },
      setAttribute(name, value) { this.attributes[name] = value; },
      addEventListener(name, callback) { this.listeners[name] = callback; }
    };
  }
  for (const [state, error, expected] of [["post", "", false], ["post", "Final result unavailable", false],
    ["in", "", true], ["pre", "", true], ["", "Game unavailable", true]]) {
    const tracker = { key: state, name: "Player", stat: "PTS", target: 20 };
    const c = { tracker, snapshot: { state, error }, trackerStats: { PTS: { short: "PTS", label: "Points" } },
      scoreTrackerStats: {}, element: node, createPickVisual: () => node("span", "visual"),
      isUnderPick: () => false, pickLine: value => value - .5, removeTracker: key => removed.push(key) };
    const top = runInNewContext(`${code}\ntop`, c);
    const remove = top.children.find(child => child.className === "tracker-remove");
    assert.equal(Boolean(remove), expected, `${state || "unknown"} with ${error || "no error"}`);
    if (remove) {
      assert.equal(remove.attributes["aria-label"], "Stop tracking Player Points");
      remove.listeners.click();
      assert.equal(removed.at(-1), state);
    }
  }
});

test("shared reports use only manually entered results and require explicit confirmation", async () => {
  const tracker = { key: "copy", eventId: "game1", name: "Player", sport: "basketball_nba", stat: "PTS",
    target: 20, side: "over", date: "2026-12-01T00:00:00Z" };
  const responses = ["miss", "19", "Possible limited minutes"];
  const requests = [];
  let approved = false;
  const context = {
    window: { prompt: () => responses.shift(), confirm: () => approved },
    trackerSide: () => "over", pickIdentity: () => "game1-player-pts",
    postJson: async (path, body) => requests.push({ path, body }), showBanner: noop
  };
  runInNewContext(slice("    async function sharePickReport(", "    const historyKey = "), context);
  await context.sharePickReport(tracker);
  assert.equal(requests.length, 0);
  responses.push("miss", "19", "Possible limited minutes");
  approved = true;
  await context.sharePickReport(tracker);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].path, "/api/pick-reports");
  assert.equal(requests[0].body.observedValue, 19);
  assert.equal(requests[0].body.explanation, "Possible limited minutes");
  assert.equal(requests[0].body.consent, true);
  assert.equal(requests[0].body.pickKey, JSON.stringify(["game1-player-pts", 20]));
});

test("a sportsbook line with the same threshold but a different point requires acceptance", () => {
  const tracker = { key: "rounding", parlay: "rounding-parlay", target: 2 };
  const suggest = { book: "draftkings", target: 2, point: 1, kind: "lower" };
  context.parlays.push({ id: "rounding-parlay" });
  assert.equal(page.bookSuggestionPending(tracker, { suggest }), true);
  tracker.bookLine = { book: "draftkings", point: 1 };
  assert.equal(page.bookSuggestionPending(tracker, { suggest }), false);
  context.parlays.pop();
});

test("historical suggested parlays cannot enter the tracker as current picks", () => {
  assert.throws(() => page.trackBestParlayPicks([], { previous: true }, true), /Previous suggestions are read-only/);
});

test("failed parlay legs keep stats and history but stop score animations and notifications", () => {
  const loser = { key: "loser", name: "Lost Player", parlay: "failed", target: 20, side: "under", sport: "basketball_nba", stat: "PTS", eventId: "e1" };
  const remaining = { ...loser, key: "remaining", name: "Remaining Player", side: "over" };
  const activeCopy = { ...remaining, key: "active", parlay: "active" };
  const singleCopy = { ...remaining, key: "single", parlay: "" };
  const snapshots = new Map([
    ["loser", { current: 20, state: "in" }],
    ["remaining", { current: 10, state: "in", stats: {}, fouls: 0, onCourt: true, pendingDelta: 2 }]
  ]);
  const animations = [], alerts = [], history = [], characters = [];
  const c = {
    tennisSupport,
    trackers: [loser, remaining, activeCopy, singleCopy], parlays: [{ id: "failed" }, { id: "active" }],
    trackerSnapshots: snapshots, pickOutcome: page.pickOutcome, isUnderPick: page.isUnderPick,
    normalizeTeamName: value => value, isSoccer: () => false, isFootballSport: () => false,
    gameMinutesRemaining: () => 20, followedPlayers: [], pickReached: () => false, scoreTrackerStats: {},
    trackerStats: { PTS: { label: "Points" } }, pickLine: target => target - 0.5,
    pickMessage: () => ({ short: "On track", text: "Good", tone: "hype" }),
    pushNotification: (...args) => alerts.push(args),
    showScorePop: (...args) => animations.push(args), recordHistory: (...args) => history.push(args),
    firstAnnouncement: () => true, playCashSound: noop, pickIdentity: item => item.key,
    window: { wiselyCharacter: { celebrate: kind => characters.push(kind) } }
  };
  runInNewContext(slice("    function trackerUpdatesEnabled(", "    // Packs the tracking windows"), c);
  assert.equal(c.trackerUpdatesEnabled(remaining), false);
  assert.equal(c.trackerUpdatesEnabled(activeCopy), true);
  assert.equal(c.trackerUpdatesEnabled(singleCopy), true);
  const game = { state: "in", teams: [{ players: [{ name: remaining.name, onCourt: true, stats: [
    { label: "PTS", value: "22" }, { label: "MIN", value: "24" }, { label: "PF", value: "0" }
  ] }] }] };
  c.updateTracker(remaining, game, "");
  assert.equal(snapshots.get(remaining.key).current, 22);
  assert.equal(snapshots.get(remaining.key).pendingDelta, 0);
  assert.equal(animations.length, 0);
  assert.equal(alerts.length, 0);
  assert.equal(history.length, 1);
  assert.deepEqual(characters, ["pick"], "a winning leg is still recognized even after its parlay lost");
  snapshots.set(activeCopy.key, { current: 10, state: "in", stats: {}, fouls: 0, onCourt: true, pendingDelta: 0 });
  c.updateTracker(activeCopy, game, "");
  assert.equal(animations.length, 1);
  assert.equal(alerts.length, 1);
  snapshots.set(loser.key, { current: 10, state: "post", found: false });
  assert.equal(c.trackerUpdatesEnabled(remaining), true, "void leg does not fail a parlay");
});

test("the character reacts once to new Over and Under wins, not losses, old results or silent updates", () => {
  const snapshots = new Map(), celebrations = [], announcements = new Set();
  const c = {
    tennisSupport,
    trackers: [], parlays: [], trackerSnapshots: snapshots, pickOutcome: page.pickOutcome, isUnderPick: page.isUnderPick,
    normalizeTeamName: value => value, isSoccer: () => false, isFootballSport: () => false,
    gameMinutesRemaining: () => 20, followedPlayers: [], pickReached: () => false, scoreTrackerStats: {},
    trackerStats: { PTS: { label: "Points" } }, pickLine: target => target - 0.5,
    pickMessage: () => ({ short: "On track", text: "Good", tone: "hype" }),
    pushNotification: noop, showScorePop: noop, recordHistory: noop,
    firstAnnouncement: id => { if (announcements.has(id)) return false; announcements.add(id); return true; }, playCashSound: noop,
    pickIdentity: item => item.identity || item.key,
    window: { wiselyCharacter: { celebrate: kind => celebrations.push(kind) } }
  };
  runInNewContext(slice("    function trackerUpdatesEnabled(", "    // Packs the tracking windows"), c);
  const game = (state, points) => ({ state, teams: [{ players: [{ name: "Player", onCourt: true, stats: [
    { label: "PTS", value: String(points) }, { label: "MIN", value: "24" }, { label: "PF", value: "0" }
  ] }] }] });
  const tracker = (key, side = "over", demo = false) => ({ key, name: "Player", side, demo, target: 8,
    sport: "basketball_nba", stat: "PTS", eventId: "game" });
  const prior = (current = 4) => ({ current, state: "in", stats: {}, fouls: 0, onCourt: true, found: true });
  const over = tracker("over");
  c.trackers.push(over);
  snapshots.set(over.key, prior());
  c.updateTracker(over, game("in", 8), "");
  c.updateTracker(over, game("in", 9), "");
  const duplicate = { ...tracker("duplicate"), identity: over.key };
  snapshots.set(duplicate.key, prior());
  c.updateTracker(duplicate, game("in", 8), "");
  const differentLine = { ...tracker("different-line"), identity: over.key, target: 9 };
  snapshots.set(differentLine.key, prior());
  c.updateTracker(differentLine, game("in", 9), "");
  const under = tracker("under", "under");
  c.trackers.push(under);
  snapshots.set(under.key, prior());
  c.updateTracker(under, game("post", 4), "");
  c.updateTracker(under, game("post", 4), "");
  const lost = tracker("lost", "under");
  snapshots.set(lost.key, prior());
  c.updateTracker(lost, game("in", 8), "");
  const demo = tracker("demo", "over", true);
  snapshots.set(demo.key, prior());
  c.updateTracker(demo, game("in", 8), "");
  const existing = tracker("existing");
  c.updateTracker(existing, game("post", 9), "");
  const unavailable = tracker("unavailable");
  snapshots.set(unavailable.key, { current: 0, stats: {}, error: "unavailable" });
  c.updateTracker(unavailable, game("in", 8), "");
  const recovered = tracker("recovered");
  snapshots.set(recovered.key, { ...prior(), error: "unavailable" });
  c.updateTracker(recovered, game("in", 8), "");
  const silent = tracker("silent");
  snapshots.set(silent.key, prior());
  c.updateTracker(silent, game("in", 8), "", { silent: true });
  assert.deepEqual(celebrations, ["pick", "pick", "pick", "pick"], "duplicate picks do not replay, distinct lines still count, and a prior verified score survives a temporary feed error");
});

test("only a confirmed, visible parlay celebration requests the character's bow", () => {
  const events = [], listeners = [];
  const c = { celebrationOpen: false, celebrationQueue: [], document: { hidden: false,
    addEventListener: (name, fn) => listeners.push(fn) },
    window: { wiselyCharacter: { celebrate: kind => events.push(kind) } },
    showParlayCelebration: item => events.push(item.id) };
  runInNewContext(slice("    function showNextCelebration()", "    function showParlayCelebration("), c);
  c.showNextCelebration();
  assert.deepEqual(events, []);
  c.document.hidden = true;
  c.celebrationQueue.push({ id: "confirmed" });
  c.showNextCelebration();
  assert.deepEqual(events, []);
  c.document.hidden = false;
  listeners[0]();
  c.showNextCelebration();
  assert.deepEqual(events, ["parlay", "confirmed"]);
});

test("tracker poll settles all legs before emitting updates, regardless of response order", async () => {
  const first = { key: "first" }, second = { key: "second" };
  const calls = [];
  const c = {
    trackers: [first, second], trackerSnapshots: new Map(), trackerPollRunning: false, trackerPollQueued: false,
    fetchLiveGame: async tracker => ({ key: tracker.key }),
    updateTracker: (tracker, game, error, options) => calls.push([tracker.key, Boolean(options.silent)]),
    renderTrackers: noop
  };
  runInNewContext(slice("    async function pollTrackers(", '    trackerToggle.addEventListener("click"'), c);
  await c.pollTrackers();
  assert.deepEqual(calls, [["first", true], ["second", true], ["first", false], ["second", false]]);
});

test("tracker polls baseline existing outcomes without replaying alerts and still notify new events", async () => {
  const pick = (key, extra = {}) => ({ key, name: key, eventId: "game", sport: "basketball_nba", stat: "PTS",
    target: 10, home: "Home", away: "Away", ...extra });
  const reached = pick("Reached");
  const team = pick("Home", { key: "team", stat: "TPTS", target: 28 });
  const fresh = pick("Fresh");
  const underWon = pick("Under Won", { side: "under" });
  const underLost = pick("Under Lost", { side: "under" });
  const moneyline = pick("Home", { key: "moneyline", stat: "ML", target: 1 });
  const late = pick("Late");
  const recovering = pick("Recovering");
  const trackers = [reached, team, fresh, underWon, underLost, moneyline, late, recovering];
  const alerts = [], history = [], snapshots = new Map();
  let stage = 0;
  const c = {
    tennisSupport, trackers, parlays: [], trackerSnapshots: snapshots, trackerPollRunning: false, trackerPollQueued: false,
    pickOutcome: page.pickOutcome, isUnderPick: page.isUnderPick, normalizeTeamName: value => value.toLowerCase(),
    isSoccer: () => false, isFootballSport: () => false, gameMinutesRemaining: () => 20,
    followedPlayers: [], pickReached: () => false, scoreTrackerStats: { TPTS: "team" },
    trackerStats: { PTS: { label: "Points" }, TPTS: { label: "Team total points" } },
    moneylineSupport: { result: (tracker, game) => game.outcome },
    pickLine: target => target - 0.5, pickMessage: () => ({ short: "On track", text: "Good", tone: "hype" }),
    pushNotification: (type, message) => alerts.push(message), showScorePop: noop,
    recordHistory: (tracker, current, result) => history.push([tracker.key, result]),
    firstAnnouncement: () => true, playCashSound: noop, pickIdentity: item => item.key,
    window: {}, renderTrackers: noop,
    fetchLiveGame: async tracker => {
      if ((tracker === late && stage === 0) || (tracker === recovering && stage === 1)) throw new Error("Feed unavailable");
      const current = tracker === reached || tracker === underLost || tracker === late ||
        (tracker === fresh && stage >= 1) || (tracker === recovering && stage >= 2) ? 12 : 4;
      return { state: tracker === underWon || tracker === moneyline ? "post" : "in",
        outcome: tracker === moneyline ? "won" : null,
        teams: [{ name: "Home", homeAway: "home", score: "30", scoreConfirmed: true, players: [
          { name: tracker.name, onCourt: true, stats: [{ label: "PTS", value: String(current) }, { label: "MIN", value: "24" }, { label: "PF", value: "0" }] }
        ] }, { name: "Away", homeAway: "away", score: "20", scoreConfirmed: true, players: [] }] };
    }
  };
  runInNewContext([
    slice("    function trackerUpdatesEnabled(", "    // Packs the tracking windows"),
    slice("    async function pollTrackers(", '    trackerToggle.addEventListener("click"')
  ].join("\n"), c);
  await c.pollTrackers();
  assert.deepEqual(alerts, [], "existing reached and settled picks are a baseline, not new alerts");
  assert.ok(history.some(([key, result]) => key === "moneyline" && result === "win"));
  stage = 1;
  await c.pollTrackers();
  assert.deepEqual(alerts, ["Fresh reached 10 points! 🎉"], "a new crossing still alerts");
  stage = 2;
  await c.pollTrackers();
  assert.deepEqual(alerts, ["Fresh reached 10 points! 🎉", "Recovering reached 10 points! 🎉"],
    "a verified prior score survives a temporary error, but a first successful observation does not replay");
  snapshots.clear();
  await c.pollTrackers();
  await c.pollTrackers();
  assert.equal(alerts.length, 2, "reload and later polls do not repeat reached or settled alerts");
});

test("live parlay starts save the first verified reading, not a later or missing value", () => {
  let now = 100000;
  const saved = [];
  const snapshots = new Map();
  const c = {
    Date: { now: () => now }, tennisSupport, trackerSnapshots: snapshots,
    trackers: [], parlays: [], normalizeTeamName: value => String(value).toLowerCase(),
    isSoccer: () => false, isFootballSport: () => false, gameMinutesRemaining: () => 20,
    scoreTrackerStats: { TPTS: "team", GPTS: "game" }, baseballPitcherStats: new Set(),
    saveTrackers: () => saved.push(JSON.stringify(c.trackers))
  };
  runInNewContext(slice("    function trackerStartValue(", "    // Packs the tracking windows"), c);
  const pick = (key, extra = {}) => ({ key, parlay: "p1", name: "Player", sport: "basketball_nba", stat: "PTS",
    target: 20, home: "Home", away: "Away", liveStartPendingAt: now, ...extra });
  const game = (state, stat = "5", scoreConfirmed = true) => ({ state, teams: [
    { name: "Home", homeAway: "home", score: "20", scoreConfirmed, players: [
      { name: "Player", onCourt: true, stats: stat === null ? [] : [{ label: "PTS", value: stat }] }
    ] },
    { name: "Away", homeAway: "away", score: "15", scoreConfirmed: true, players: [] }
  ] });
  const player = pick("player");
  c.trackers.push(player);
  c.updateTracker(player, game("in", "0"), "", { silent: true });
  assert.equal(player.liveStart, 0, "a verified zero is valid");
  assert.equal(player.liveStartPendingAt, undefined);
  assert.equal(JSON.parse(saved.at(-1))[0].liveStart, 0, "the baseline is persisted");
  c.updateTracker(player, game("in", "9"), "", { silent: true });
  assert.equal(player.liveStart, 0, "later live readings do not overwrite the baseline");

  const team = pick("team", { name: "Home", stat: "TPTS" });
  c.trackers.push(team);
  c.updateTracker(team, game("in", "5", false), "", { silent: true });
  assert.equal(team.liveStart, undefined, "unconfirmed scores cannot become a baseline");
  c.updateTracker(team, game("in"), "", { silent: true });
  assert.equal(team.liveStart, 20);
  const unavailable = pick("missing");
  c.trackers.push(unavailable);
  c.updateTracker(unavailable, game("in", null), "", { silent: true });
  assert.equal(unavailable.liveStart, undefined, "missing player stats are not treated as zero");
  now += 31000;
  c.updateTracker(unavailable, game("in", "12"), "", { silent: true });
  assert.equal(unavailable.liveStart, undefined, "late readings are not represented as a starting point");
  assert.equal(unavailable.liveStartUnavailable, true);

  const failed = pick("failed");
  c.trackers.push(failed);
  c.updateTracker(failed, null, "Feed unavailable", { silent: true });
  now += 31000;
  c.updateTracker(failed, null, "Feed unavailable", { silent: true });
  assert.equal(failed.liveStartUnavailable, true, "an unavailable feed is shown without inventing a value");
  c.updateTracker(failed, game("in", "12"), "", { silent: true });
  assert.equal(failed.liveStart, undefined);

  const scheduled = pick("scheduled");
  c.trackers.push(scheduled);
  c.updateTracker(scheduled, game("pre"), "", { silent: true });
  c.updateTracker(scheduled, game("in", "10"), "", { silent: true });
  assert.equal(scheduled.liveStart, undefined, "a pre-game pick does not acquire a misleading live start");
  assert.equal(scheduled.liveStartPendingAt, undefined);

  const combined = pick("combined", { sport: "americanfootball_nfl", stat: "PRYD" });
  const snapshot = { found: true, current: 124 };
  assert.equal(c.trackerStartValue(combined, game("in"), snapshot, { "passing YDS": "120" }, null), null);
  assert.equal(c.trackerStartValue(combined, game("in"), snapshot, { "passing YDS": "120", "rushing YDS": "4" }, null), 124);
});

test("parlay start markers show the saved score and clamp to the progress rail", () => {
  const source = slice("        let startLabel = null;", "        if (bumped) {");
  const render = (tracker) => {
    const attributes = { "aria-valuetext": "24/31 PTS" };
    const bar = { children: [], append(child) { this.children.push(child); },
      getAttribute: name => attributes[name], setAttribute: (name, value) => { attributes[name] = value; } };
    const c = { tracker, bar, trackerStats: { PTS: { short: "PTS" } },
      document: { createElement: () => ({ style: {}, setAttribute: noop }) },
      element: (tag, className, text) => ({ tag, className, text }) };
    const label = runInNewContext(`${source}\nstartLabel`, c);
    return { bar, label, attributes };
  };
  const marked = render({ parlay: "p1", stat: "PTS", target: 31, liveStart: 20 });
  assert.equal(marked.bar.children[0].className, "tracker-start-marker");
  assert.equal(marked.bar.children[0].style.left, `${20 / 31 * 100}%`);
  assert.equal(marked.label.text, "First live check: 20 PTS");
  assert.match(marked.attributes["aria-valuetext"], /First live check: 20 PTS/);
  assert.equal(render({ parlay: "p1", stat: "PTS", target: 10, liveStart: 15 }).bar.children[0].style.left, "100%");
  assert.equal(render({ parlay: "p1", stat: "PTS", target: 10, liveStart: -2 }).bar.children[0].style.left, "0%");
  assert.equal(render({ parlay: "p1", stat: "PTS", target: 10 }).label, null, "older picks have no fabricated start");
  assert.equal(render({ parlay: "p1", stat: "PTS", target: 10, liveStartUnavailable: true }).label.text, "First live check unavailable");
});

test("parlays start collapsed after refresh, including synced parlays, without closing manually expanded windows", () => {
  const app = {
    parlays: [{ id: "p1" }, { id: "p2" }],
    initializedTrackerParlays: new Set(), collapsedTrackerWindows: new Set()
  };
  runInNewContext(slice("    function initializeCollapsedParlays(", "    function renderTrackers("), app);
  app.initializeCollapsedParlays();
  assert.deepEqual([...app.collapsedTrackerWindows], ["parlay:p1", "parlay:p2"]);
  app.collapsedTrackerWindows.delete("parlay:p1");
  app.initializeCollapsedParlays();
  assert.equal(app.collapsedTrackerWindows.has("parlay:p1"), false);
  app.parlays.push({ id: "synced" });
  app.initializeCollapsedParlays();
  assert.equal(app.collapsedTrackerWindows.has("parlay:synced"), true);
  assert.equal(app.collapsedTrackerWindows.has("singles:game"), false);
  app.initializedTrackerParlays.clear();
  app.collapsedTrackerWindows.clear();
  app.initializeCollapsedParlays();
  assert.equal(app.collapsedTrackerWindows.has("parlay:p1"), true, "refresh resets expansion");
  assert.match(html, /function renderTrackers\(\) \{\s+initializeCollapsedParlays\(\);/);
});

test("parlay sportsbook dropdown resets on open or 60-second expiry without erasing the recorded book", () => {
  let now = 1000;
  class Clock extends Date { static now() { return now; } }
  const seen = new Map();
  const first = { id: "p1", name: "First", sportsbook: "draftkings" };
  const second = { id: "p2", name: "Second", sportsbook: "fanduel" };
  const leg = { key: "leg", parlay: "p1", target: 20, odds: { book: "draftkings", price: 2, target: 20 } };
  const c = {
    Date: Clock, parlays: [first, second], trackers: [leg], trackerPanelOpen: true,
    suggestionSeenAt: seen, shownSuggestionKeys: new Set(),
    suggestionExpiryTimer: 0,
    parlayBookState: new Map(), saveTrackers: noop, saveParlays: noop, renderTrackers: noop,
    window: { clearTimeout: noop, setTimeout: noop }, settleSuggestions: noop, suggestionsSettled: () => true
  };
  runInNewContext(slice("    function resetParlaySportsbookSelection(", "    function bookSuggestionPending(") +
    slice("    function suggestionShownAt(", "    function forgetSuggestions("), c);
  // The timer registry is defined outside this extracted source.
  c.suggestionTimeoutMs = 60_000;
  c.finishParlaySportsbookOpen(first);
  assert.equal(first.sportsbookSelectionReset, true);
  assert.equal(first.sportsbook, "draftkings");
  assert.equal(first.suggestionsOff, true);
  assert.equal(second.sportsbookSelectionReset, undefined);
  assert.equal(leg.odds.book, "draftkings");
  const partial = { id: "partial", sportsbook: "draftkings" };
  c.finishParlaySportsbookOpen(partial, false);
  assert.equal(partial.sportsbookSelectionReset, true);
  assert.equal(partial.suggestionsOff, undefined);
  c.suggestionShownAt({ key: "parlay:p2" }, "selection");
  c.shownSuggestionKeys.add("parlay:p2|selection");
  c.trackerPanelOpen = false;
  c.scheduleSuggestionExpiry();
  assert.equal(seen.has("parlay:p2|selection"), true, "closing does not discard the running timer");
  now += 59_999;
  c.expireSuggestions();
  assert.equal(second.sportsbookSelectionReset, undefined);
  now++;
  c.expireSuggestions();
  assert.equal(second.sportsbookSelectionReset, true);
  assert.equal(second.sportsbook, "fanduel");
  assert.equal(second.suggestionsOff, undefined, "timeout does not pretend the parlay was opened");
  const controls = {
    ...c, element: () => ({ append: noop, setAttribute: noop, addEventListener: noop }),
    Option: function Option(text, value) { this.text = text; this.value = value; },
    sportsbooks: [], sportsbookTitles: new Map([["draftkings", "DraftKings"]]),
    parlayReviewRunning: () => false
  };
  runInNewContext(slice("    function createParlayBookTools(", "    function dismissBookInfo("), controls);
  const result = controls.createParlayBookTools(first, [leg]);
  assert.equal(result.controls[0].value, "");
  assert.equal(result.status, null);
  assert.equal(result.controls.length, 1);
  c.restoreRequestedTargets = () => false;
  runInNewContext(slice("    function setParlaySportsbook(", "    // Matches each leg"), c);
  c.setParlaySportsbook(first, "fanduel");
  assert.equal(first.sportsbookSelectionReset, undefined);
  assert.equal(first.sportsbook, "fanduel");
  assert.equal(first.bookInfoDismissed, undefined);
  c.suggestionShownAt({ key: "parlay:p1" }, "selection");
  assert.equal(seen.get("parlay:p1|selection"), now, "reselection starts a fresh timer");
  const unseen = { key: "hidden-leg", parlay: "p1", target: 12 };
  c.trackers.push(unseen);
  c.suggestionShownAt(unseen, "fanduel:10.5:11");
  now += 60_000;
  c.expireSuggestions();
  assert.equal(first.sportsbookSelectionReset, true, "a fresh selection expires while the panel remains closed");
  assert.equal(unseen.dismissedLine, "fanduel:10.5:11", "unanswered card suggestions also expire while closed");
  assert.doesNotMatch(slice("    function setTrackerPanelOpen(", "    function clockMinutes("), /suggestionSeenAt\.clear/);
  assert.match(slice("    function setTrackerPanelOpen(", "    function clockMinutes("), /expireSuggestions\(\)/,
    "reopening checks elapsed time even if the browser delayed a background timeout");
  assert.ok(html.includes('finishParlaySportsbookOpen(parlay, carried > 0 && carried === legs.length)'));
});

test("closing and reopening the tracking panel keeps the original sportsbook deadline", () => {
  let now = 1000;
  class Clock extends Date { static now() { return now; } }
  const parlay = { id: "p1", sportsbook: "fanduel" };
  const seen = new Map();
  const c = {
    Date: Clock, parlays: [parlay], trackers: [], trackerPanelOpen: true,
    suggestionSeenAt: seen, shownSuggestionKeys: new Set(), suggestionTimeoutMs: 60_000, suggestionExpiryTimer: 0,
    saveParlays: noop, saveTrackers: noop, settleSuggestions: noop,
    window: { clearTimeout: noop, setTimeout: noop, matchMedia: () => ({ matches: true }) },
    trackerCloseTimer: 0, trackerPanel: { hidden: false, classList: { remove: noop }, querySelectorAll: () => [] },
    trackerToggle: { setAttribute: noop }, trackerArrow: {}, syncParlayFilter: noop, measureTrackerHeader: noop
  };
  runInNewContext(slice("    function resetParlaySportsbookSelection(", "    function bookSuggestionPending(") +
    slice("    function suggestionShownAt(", "    function forgetSuggestions(") +
    slice("    function setTrackerPanelOpen(", "    function clockMinutes("), c);
  c.renderTrackers = () => {
    c.shownSuggestionKeys.clear();
    if (!parlay.sportsbookSelectionReset) c.suggestionShownAt({ key: "parlay:p1" }, "selection");
    c.scheduleSuggestionExpiry();
  };
  c.renderTrackers();
  c.setTrackerPanelOpen(false);
  now += 30_000;
  c.renderTrackers();
  c.setTrackerPanelOpen(true);
  assert.equal(seen.get("parlay:p1|selection"), 1000, "hidden rerenders and reopening do not restart the clock");
  c.setTrackerPanelOpen(false);
  now += 30_000;
  // No timeout callback runs: reopening must catch a timer delayed by a backgrounded browser.
  c.setTrackerPanelOpen(true);
  assert.equal(parlay.sportsbookSelectionReset, true);
  assert.equal(parlay.sportsbook, "fanduel");
  assert.equal(seen.size, 0);
});

test("shared picks show one score animation above all tracking windows for each new score", () => {
  function node(tag, className, textContent = "") {
    return {
      tag, className, textContent, children: [], parent: null, listeners: {},
      style: { setProperty() {} }, classList: { add() {}, remove() {} },
      append(...children) {
        for (const child of children) {
          if (child && typeof child === "object") {
            child.remove();
            child.parent = this;
          }
          this.children.push(child);
        }
      },
      remove() {
        if (this.parent) this.parent.children = this.parent.children.filter(child => child !== this);
        this.parent = null;
      },
      addEventListener(event, listener) { this.listeners[event] = listener; }
    };
  }
  const announcements = new Set();
  const scheduled = [];
  const stack = node("div");
  const events = node("div");
  const groups = [{ dataset: { windowKey: "parlay:p1" }, open: true, querySelector: () => events }];
  const first = { key: "a", name: "Player One", eventId: "game", stat: "PTS", side: "over", target: 20, parlay: "p1" };
  const second = { ...first, key: "b", parlay: "p2" };
  const single = { ...first, key: "c", parlay: "" };
  const sounds = [];
  const app = {
    trackers: [first, second, single], parlays: [{ id: "p1", name: "Parlay 1" }, { id: "p2", name: "Parlay 2" }],
    trackerScorePops: new Map(), trackerSnapshots: new Map(), trackerPanelOpen: true,
    trackerPanel: { querySelectorAll: () => groups }, scoreStackElement: stack,
    element: node, isUnderPick: page.isUnderPick, pickIdentity: page.pickIdentity,
    firstAnnouncement(id) {
      if (announcements.has(id)) return false;
      announcements.add(id);
      return true;
    },
    playOnce: (id, cashed) => sounds.push({ id, cashed }), trackerUpdatesEnabled: () => true,
    queueSound: noop, playCashSound: noop, playScoreSound: noop, burstSparks: noop,
    sportEmoji: () => "", pickLine: value => value - 0.5,
    window: { setTimeout: (fn, delay) => scheduled.push({ fn, delay }), requestAnimationFrame: noop }
  };
  runInNewContext(slice("    function showScorePop(", "    // Over keys keep their original shape"), app);
  const show = (tracker, current, message = null) => app.showScorePop(tracker.name, 2, tracker.stat, message, tracker, current);
  show(first, 12);
  show(second, 12);
  show(single, 12);
  assert.equal(stack.children.length, 1);
  assert.equal(events.children.length, 0);
  assert.match(stack.children[0].children[0].textContent, /Shared pick.*Parlay 1, Parlay 2/);
  assert.equal(app.trackerScorePops.size, 1);
  // A redraw can only move window-specific pops, never this shared animation.
  assert.equal(app.trackerScorePops.has("parlay:p1"), false);
  assert.equal(app.trackerScorePops.has("parlay:p2"), false);
  show(second, 14);
  show(first, 14);
  assert.equal(stack.children.length, 2);
  show(first, 20);
  show(second, 20, { text: "🔥 Hit", tone: "hype" });
  assert.equal(stack.children.length, 3);
  assert.equal(sounds.at(-1).cashed, true, "duplicate visual must not suppress cash-sound escalation");
  stack.children[0].listeners.click();
  assert.equal(stack.children.length, 2);
  show(second, 12);
  assert.equal(stack.children.length, 2, "dismissed score must not replay for another copy");
  for (const timer of scheduled.filter(timer => timer.delay === 10000)) timer.fn();
  assert.equal(stack.children.length, 0);
  assert.equal(app.trackerScorePops.size, 0);
  const differentGame = { ...first, key: "d", eventId: "other-game" };
  app.trackers.push(differentGame);
  show(differentGame, 12);
  assert.equal(events.children.length, 1, "non-shared picks keep their window animation");
  const rebound1 = { ...first, stat: "REB" }, rebound2 = { ...second, stat: "REB" };
  app.trackers.push(rebound1, rebound2);
  show(rebound1, 12);
  show(rebound2, 12);
  assert.equal(stack.children.length, 1, "a different tracked stat is a separate scoring event");
});

test("tracking window LIVE badge counts verified in-progress picks and disappears when none are live", () => {
  const source = slice("    function appendTrackerWindowLiveBadge(", "    function renderTrackers(");
  const snapshots = new Map([
    ["live1", { state: "in" }], ["live2", { state: "in" }],
    ["final", { state: "post" }], ["pre", { state: "pre" }],
    ["failed", { state: "in", error: "Feed unavailable" }]
  ]);
  const app = {
    trackerSnapshots: snapshots,
    element: (tag, className, textContent) => ({
      tag, className, textContent, attributes: {},
      setAttribute(key, value) { this.attributes[key] = value; }
    })
  };
  runInNewContext(source, app);
  const summary = () => ({ children: [], append(node) { this.children.push(node); } });
  for (const [picks, count] of [
    [[{ key: "live1" }, { key: "final" }], 1],
    [[{ key: "live1" }, { key: "live2" }], 2],
    [[{ key: "final" }, { key: "pre" }, { key: "missing" }, { key: "failed" }, { key: "live1", demo: true }], 0],
    [[], 0]
  ]) {
    const header = summary();
    app.appendTrackerWindowLiveBadge(header, picks);
    assert.equal(header.children.length, count ? 1 : 0);
    if (count) {
      assert.equal(header.children[0].textContent, "LIVE");
      assert.match(header.children[0].attributes["aria-label"], new RegExp(`^${count} `));
    }
  }
  const header = summary();
  snapshots.set("live1", { state: "post" });
  app.appendTrackerWindowLiveBadge(header, [{ key: "live1" }]);
  assert.equal(header.children.length, 0);
  assert.ok(html.includes("appendTrackerWindowLiveBadge(head, legs);"));
  assert.ok(html.includes("appendTrackerWindowLiveBadge(summary, singles.filter(item => item.eventId === tracker.eventId));"));
});

test("parlay cards sort live unresolved picks, upcoming picks, other results, then hits without changing saved order", () => {
  const snapshots = new Map([
    ["hit-live", { state: "in", current: 25 }],
    ["upcoming", { state: "pre", current: 0 }],
    ["live-over", { state: "in", current: 10 }],
    ["hit-final", { state: "post", current: 22 }],
    ["live-under", { state: "in", current: 10 }],
    ["lost", { state: "post", current: 5 }],
    ["under-lost", { state: "in", current: 25 }],
    ["under-won", { state: "post", current: 10 }],
    ["void", { state: "post", current: 0, found: false }],
    ["error", { state: "in", current: 10, error: "Unavailable" }]
  ]);
  const app = { trackerSnapshots: snapshots, pickOutcome: page.pickOutcome };
  runInNewContext(slice("    function orderedParlayTrackers(", "    function renderTrackers("), app);
  const keys = ["hit-live", "upcoming", "live-over", "hit-final", "live-under", "lost",
    "under-lost", "under-won", "void", "unknown", "error"];
  const legs = keys.map(key => ({ key, target: 20, sport: "basketball_nba",
    side: key.includes("under") || key === "void" ? "under" : "over" }));
  assert.deepEqual(Array.from(app.orderedParlayTrackers(legs), leg => leg.key), [
    "live-over", "live-under", "upcoming", "unknown", "lost", "under-lost", "void", "error",
    "hit-live", "hit-final", "under-won"
  ]);
  assert.deepEqual(legs.map(leg => leg.key), keys);
  snapshots.set("live-over", { state: "in", current: 20 });
  assert.equal(app.orderedParlayTrackers(legs).at(-1).key, "under-won");
  assert.ok(app.orderedParlayTrackers(legs).findIndex(leg => leg.key === "live-over") >
    app.orderedParlayTrackers(legs).findIndex(leg => leg.key === "upcoming"));
  assert.ok(slice("    function renderTrackers(", "      const singles = ").includes("for (const tracker of orderedParlayTrackers(legs))"));
});

test("active indicator sits next to the player headshot for all live sports", () => {
  const source = slice('        if (snapshot.state === "in" && snapshot.found && snapshot.onCourt && tracker.stat !== "ML") {', "        head.append(gameRow, top);");
  for (const [sport, snapshot, visible] of [
    ["basketball_nba", { state: "in", found: true, onCourt: true }, true],
    ["basketball_wnba", { state: "in", found: true, onCourt: true }, true],
    ["basketball_nba", { state: "in", found: true, onCourt: false }, false],
    ["basketball_nba", { state: "post", found: true, onCourt: true }, false],
    ["basketball_nba", { state: "pre", found: true, onCourt: true }, false],
    ["basketball_nba", { state: "in", found: false, onCourt: true }, false],
    ["soccer_epl", { state: "in", found: true, onCourt: true }, true],
    ["americanfootball_nfl", { state: "in", found: true, onCourt: true }, true],
    ["icehockey_nhl", { state: "in", found: true, onCourt: true }, true],
    ["baseball_mlb", { state: "in", found: true, onCourt: true }, true]
  ]) {
    const identity = { children: [], append(node) { this.children.push(node); } };
    const name = { textContent: "Test Player" };
    const top = { children: [identity, name], querySelector() { return identity; } };
    runInNewContext(source, {
      snapshot, tracker: { name: "Test Player", sport, stat: "PTS" }, top,
      tennisSupport,
      isSoccer: context.isSoccer, isFootballSport: context.isFootballSport,
      element: (tag, className) => ({ tag, className, attributes: {}, setAttribute(key, value) { this.attributes[key] = value; } })
    });
    assert.equal(identity.children.length, visible ? 1 : 0);
    if (visible) assert.equal(identity.children[0].className, "tracker-court-dot");
  }
  assert.ok(html.includes(".tracker-identity > .tracker-court-dot"));
  assert.ok(html.includes("width: 12px; height: 12px"));
  assert.ok(!html.includes(".tracker-game-row .tracker-court-dot"));
});

test("desktop tracker panel has an explicit viewport-safe height in the dashboard and embed", () => {
  assert.match(html, /@media \(min-width: 561px\) \{\s*#tracker-panel, html\.embed #tracker-panel \{\s*height: min\(72dvh, 780px, max\(0px, calc\(100dvh - 150px\)\)\);\s*max-height: none;/);
  assert.ok(html.includes("html.embed #tracker-panel .tracker-window { max-height: 68dvh; }"));
});

test("tracker shows a verified jersey number even without a player photo", () => {
  const node = (tag, className, text) => ({
    tag, className, text, children: [], attrs: {},
    append(child) { this.children.push(child); },
    setAttribute(name, value) { this.attrs[name] = value; }
  });
  let options;
  const title = node("h3", "", "Player");
  const c = {
    title, element: node, tracker: { name: "Player", sport: "americanfootball_nfl", stat: "REC" },
    trackerStats: { REC: { short: "REC" } }, scoreTrackerStats: {},
    createPickVisual(value) { options = value; return node("span", "pick-visual"); }
  };
  const identity = runInNewContext(`${slice('        const identity = element("span", "tracker-identity");', "        top.append(identity, title);")}\nidentity`, c);
  assert.equal(identity.children.length, 1, "an unknown number has no badge");
  options.onJersey("85");
  assert.equal(identity.children[1].text, "#85");
  assert.equal(identity.children[1].attrs["aria-hidden"], "true");
  assert.equal(title.attrs["aria-label"], "Player, jersey number 85, REC");
  assert.equal(options.onPhotoJersey, undefined, "loading a photo cannot duplicate the badge");
});

test("live alert rechecks the exact offer and opens a new tracker without expert review", async () => {
  const at = Date.parse("2026-12-19T20:00:00Z");
  class Clock extends Date { static now() { return at; } }
  const pick = { sport: "basketball_nba", eventId: "game1", player: "Test Player", market: "player_points",
    home: "Home", away: "Away", start: new Date(at - 60_000).toISOString(), side: "over", line: 18.5,
    price: 1.8, current: 18, quotedAt: new Date(at).toISOString(), boxFetchedAt: new Date(at).toISOString(),
    link: "https://sportsbook.example/selection" };
  const ticket = { book: "draftkings", pick, createdAt: at };
  const created = [], trackers = [{ key: "existing", name: "Existing Pick" }], parlays = [], states = new Map(), shown = [], banners = [];
  let response = { alerts: [pick], unavailable: false }, failPlayer = "";
  const requests = [];
  const c = {
    Date: Clock, URLSearchParams, Map, Object, Number, JSON, tennisSupport,
    document: { hidden: false, documentElement: { classList: { contains: () => false } },
      querySelector: selector => selector === "#age-gate" ? { hidden: true } : null },
    window: { wiselyPremium: true, setTimeout() {} },
    navigator: {}, console, playerSearch: require("./player-search.js"), sportsbookTitles: new Map([["draftkings", "DraftKings"]]),
    marketToTrackerStatBySport: { basketball_nba: { player_points: "PTS" } }, trackerStats: { PTS: {} },
    getJson: async url => { requests.push(url); return response; },
    localStorage: { getItem: key => key === "courtside.ageOk.v1" ? "1" : null }, trackerStorageKey: "trackers", parlayStorageKey: "parlays",
    trackers, parlays, parlayBookState: states, sportsbookTitle: () => "DraftKings",
    parlayReviewRunning: () => false,
    createParlay(name) { const parlay = { id: `p${created.length + 1}`, name }; parlays.push(parlay); created.push(parlay); return parlay; },
    addTracker(name, sport, eventId, stat, target, parlayId, side) {
      if (name === failPlayer) return null;
      const tracker = { key: `t${trackers.length}`, name, sport, eventId, stat, target, parlay: parlayId, side };
      trackers.push(tracker); return tracker;
    },
    setParlaySportsbook(parlay, book) { parlay.sportsbook = book; },
    saveTrackers() {}, saveParlays() {}, deleteParlay(parlay, { removePicks } = {}) {
      if (removePicks) for (let i = trackers.length - 1; i >= 0; i--) {
        if (trackers[i].parlay === parlay.id) trackers.splice(i, 1);
      }
      const index = parlays.indexOf(parlay);
      if (index >= 0) parlays.splice(index, 1);
    }, renderTrackers() {},
    parlayBookSignature: () => "signature", safeLink: value => value || "",
    resolveBookLink: value => value, sportsbookSelectionIdentity: () => "selection",
    revealTrackerParlay: parlay => shown.push(parlay), showActionToast() {},
    showBanner: message => banners.push(message)
  };
  c.validStoredTracker = runInNewContext(`${slice("    function validStoredTracker(", "    function readTrackers()")}\nvalidStoredTracker`, c);
  const alert = runInNewContext(`${slice("    const livePickSeenKey =", "    async function pollLivePickAlerts()")}\n({ openLivePickNotification, validLivePick, livePickAlreadyTracked })`, c);
  await alert.openLivePickNotification(ticket);
  assert.equal(created.length, 1);
  assert.equal(trackers[0].name, "Existing Pick");
  assert.equal(trackers[1].target, 19);
  assert.equal(trackers[1].odds.price, 1.8);
  assert.equal(states.get("p1").legs.get("t1").suggest.point, 18.5);
  assert.equal(parlays[0].livePickAlert, true);
  assert.equal(shown.length, 1);
  await alert.openLivePickNotification(ticket);
  assert.equal(created.length, 1, "reopening the same alert does not duplicate its tracker");
  assert.equal(trackers.length, 2);
  response = { alerts: [], unavailable: false };
  await alert.openLivePickNotification(ticket);
  assert.equal(created.length, 1);
  assert.match(banners[0], /no longer available/i);
  response = { alerts: [], unavailable: true, quotaExceeded: true };
  await alert.openLivePickNotification(ticket);
  assert.match(banners[1], /quota is exhausted/i);
  const tennisPick = { ...pick, sport: "tennis_atp_sample", market: "totals", player: "Home vs Away" };
  c.trackerStats.TGAMES = {};
  assert.equal(alert.validLivePick(tennisPick), true);
  assert.equal(alert.livePickAlreadyTracked(tennisPick, [{ ...tennisPick, name: tennisPick.player, stat: "TGAMES" }]), true);
  response = { alerts: [tennisPick], unavailable: false };
  await alert.openLivePickNotification({ book: "draftkings", pick: tennisPick, createdAt: at });
  assert.equal(created.length, 2, "tennis alerts work without dashboard sport discovery");
  assert.equal(trackers[2].stat, "TGAMES");
  assert.equal(c.marketToTrackerStatBySport.tennis_atp_sample.totals, "TGAMES");
  const second = { ...pick, player: "Second Player" };
  const third = { ...pick, player: "Third Player", eventId: "game2" };
  const parlayTicket = { book: "draftkings", picks: [pick, second, third], createdAt: at };
  response = { alerts: [pick, second], unavailable: false };
  await alert.openLivePickNotification(parlayTicket);
  assert.equal(created.length, 2, "a missing leg prevents the entire parlay from being added");
  response = { alerts: [pick, second, third], unavailable: false };
  requests.length = 0;
  await alert.openLivePickNotification(parlayTicket);
  assert.equal(created.length, 3);
  assert.equal(requests.length, 2, "legs in the same game share one offer check");
  const legs = trackers.filter(item => item.parlay === created[2].id);
  assert.equal(legs.length, 3);
  assert.equal(states.get(created[2].id).legs.size, 3);
  assert.ok(legs.every(leg => leg.odds.book === "draftkings"));
  await alert.openLivePickNotification(parlayTicket);
  assert.equal(created.length, 3, "reopening the same three-leg ticket reuses the parlay");
  assert.equal(trackers.filter(item => item.parlay === created[2].id).length, 3);
  await alert.openLivePickNotification({ ...parlayTicket, picks: [pick, pick, third] });
  assert.equal(created.length, 3, "duplicate subjects cannot make a three-leg ticket");
  failPlayer = third.player;
  const otherTicket = { ...parlayTicket, picks: [{ ...pick, player: "New Player" }, second, third] };
  response = { alerts: otherTicket.picks, unavailable: false };
  await alert.openLivePickNotification(otherTicket);
  assert.equal(trackers.filter(item => item.parlay === created[3].id).length, 0, "partial tracker additions are rolled back");
  assert.ok(!parlays.includes(created[3]));
  failPlayer = "";
  const pair = { ...parlayTicket, picks: [pick, third] };
  response = { alerts: [pick, third], unavailable: false };
  await alert.openLivePickNotification(pair);
  assert.equal(trackers.filter(item => item.parlay === created[4].id).length, 2, "both legs open together");
  assert.equal(states.get(created[4].id).legs.size, 2);
  await alert.openLivePickNotification(pair);
  assert.equal(created.length, 5, "reopening the pair reuses its tracker");
  await alert.openLivePickNotification({ ...parlayTicket, picks: [pick, second, third, { ...third, player: "Fourth" }] });
  assert.equal(created.length, 5, "more than three legs are invalid");
  const savedPick = { key: "valid", name: "Saved Player", stat: "PTS", target: 10, home: "Home", away: "Away", date: pick.start };
  c.localStorage.getItem = key => key === "courtside.ageOk.v1" ? "1" : key === "trackers"
    ? JSON.stringify([savedPick, { key: "screenshot_old", name: "Old screenshot", stat: "screenshot", target: 10 }]) : null;
  response = { alerts: [pick], unavailable: false };
  await alert.openLivePickNotification(ticket);
  assert.equal(c.trackers.length, 1, "unsupported old screenshot entries are not reloaded into the live tracker");
  assert.equal(c.trackers[0].key, "valid", "valid saved picks remain available");
});

test("expired live alert links do not open even if the page timer was delayed", () => {
  const handlers = {}, messages = [];
  let redrawn = false;
  const c = { Date, showBanner: message => messages.push(message), renderTrackers: () => { redrawn = true; } };
  runInNewContext(slice("    function guardLiveAlertLink(", "    function createParlayBookTools("), c);
  c.guardLiveAlertLink({ addEventListener: (name, handler) => { handlers[name] = handler; } },
    { liveAlertExpiresAt: Date.now() - 1 });
  let prevented = false, stopped = false;
  handlers.click({ preventDefault: () => { prevented = true; }, stopImmediatePropagation: () => { stopped = true; } });
  assert.ok(prevented && stopped && redrawn);
  assert.match(messages[0], /expired/i);
});

test("live alert polling respects age confirmation and a break started during a scan", async () => {
  const saved = new Map(), messages = [];
  let onBreak = false, finish, requests = 0;
  const status = {}, coverage = {};
  const c = {
    Date, JSON, Number, Object, Array, URLSearchParams, tennisSupport,
    document: { hidden: false, documentElement: { classList: { contains: () => onBreak } },
      querySelector: selector => selector === "#age-gate" ? { hidden: true }
        : selector === "#livepick-status" ? status : selector === "#livepick-coverage" ? coverage : null },
    window: { wiselyPremium: true, setInterval() {} }, navigator: {}, console,
    localStorage: { getItem: key => saved.get(key) || null, setItem: (key, value) => saved.set(key, value) },
    settings: { alerts: { livepick: false }, parlayBook: "draftkings" },
    playerSearch: require("./player-search.js"), trackerStorageKey: "trackers", trackers: [],
    sportsbookTitles: new Map([["draftkings", "DraftKings"]]), trackerStats: { PTS: { short: "PTS" } },
    marketToTrackerStatBySport: { basketball_nba: { player_points: "PTS" } },
    getJson: () => { requests++; return new Promise(resolve => { finish = resolve; }); },
    pushNotification: (...args) => messages.push(args)
  };
  const alerts = runInNewContext(`${slice("    const livePickSeenKey =", "    // Keep other tabs")}\n({ pollLivePickAlerts })`, c);
  c.settings.alerts.livepick = true;
  await alerts.pollLivePickAlerts();
  assert.equal(requests, 0, "embedded pages must not scan without age confirmation");
  saved.set("courtside.ageOk.v1", "1");
  const pending = alerts.pollLivePickAlerts();
  assert.equal(requests, 1);
  onBreak = true;
  const now = new Date().toISOString();
  finish({ alerts: [{ sport: "basketball_nba", eventId: "game1", player: "Player", market: "player_points",
    home: "Home", away: "Away", start: now, side: "over", line: 18.5, price: 1.8, current: 18, near: true,
    quotedAt: now, boxFetchedAt: now }], unavailable: [], coverage: {} });
  await pending;
  assert.equal(messages.length, 0);
  assert.equal(status.textContent, undefined, "a completed scan must not post while the user is on a break");
  onBreak = false;
  const pendingChange = alerts.pollLivePickAlerts();
  c.settings.livePickLegs = 2;
  const fresh = new Date().toISOString();
  const pick = { sport: "basketball_nba", eventId: "game1", player: "Player", market: "player_points",
    home: "Home", away: "Away", start: fresh, side: "over", line: 18.5, price: 1.8, current: 18, near: true,
    quotedAt: fresh, boxFetchedAt: fresh };
  finish({ alerts: [pick], unavailable: [], coverage: {} });
  await pendingChange;
  assert.equal(messages.length, 0, "a changed preference applies to a scan already in flight");
  assert.match(status.textContent, /waiting for 1 more eligible pick/i);
  const pendingPair = alerts.pollLivePickAlerts();
  finish({ alerts: [pick, { ...pick, player: "Second Player" }], unavailable: [], coverage: {} });
  await pendingPair;
  assert.equal(messages.length, 1);
  assert.equal(messages[0][2].ticket.picks.length, 2);
});

test("live alert status explains provider quota exhaustion and clears after recovery", async () => {
  const status = {}, coverage = {}, saved = new Map([["courtside.ageOk.v1", "1"]]);
  let quotaExceeded = true;
  const c = {
    Date, JSON, Number, Object, Array, URLSearchParams, console, tennisSupport,
    document: { hidden: false, documentElement: { classList: { contains: () => false } },
      querySelector: selector => selector === "#age-gate" ? { hidden: true }
        : selector === "#livepick-status" ? status : selector === "#livepick-coverage" ? coverage : null },
    window: { wiselyPremium: true, setInterval() {} }, navigator: {},
    localStorage: { getItem: key => saved.get(key) || null, setItem: (key, value) => saved.set(key, value) },
    settings: { alerts: { livepick: false }, parlayBook: "draftkings" }, trackerStorageKey: "trackers", trackers: [],
    sportsbookTitles: new Map([["draftkings", "DraftKings"]]), trackerStats: {}, marketToTrackerStatBySport: {},
    getJson: async () => ({ alerts: [], unavailable: quotaExceeded ? ["basketball_nba"] : [], coverage: {}, quotaExceeded }),
    pushNotification() { assert.fail("An empty scan must not notify"); }
  };
  const alerts = runInNewContext(`${slice("    const livePickSeenKey =", "    // Keep other tabs")}\n({ pollLivePickAlerts })`, c);
  c.settings.alerts.livepick = true;
  await alerts.pollLivePickAlerts();
  assert.match(status.textContent, /quota is exhausted/i);
  quotaExceeded = false;
  await alerts.pollLivePickAlerts();
  assert.match(status.textContent, /checking supported markets/i);
});

test("live alerts send one pick and share a cooldown between tabs", async () => {
  let now = Date.parse("2026-12-19T20:00:00Z");
  class Clock extends Date { static now() { return now; } }
  const saved = new Map([
    ["courtside.ageOk.v1", "1"],
    ["trackers", JSON.stringify([{ name: "Test Player Jr.", sport: "basketball_nba", eventId: "game1", stat: "PTS", side: "over", target: 20 }])]
  ]);
  const messages = [];
  let phase = -2;
  const pick = (eventId, market = "player_points", player = "Test Player") => ({
    sport: "basketball_nba", eventId, player, market, home: "Home", away: "Away",
    start: new Date(now - 60_000).toISOString(), side: "under", line: 22.5, price: 1.8, current: 18,
    near: true, quotedAt: new Date(now).toISOString(), boxFetchedAt: new Date(now).toISOString()
  });
  const makeTab = () => {
    const c = {
      Date: Clock, JSON, Number, Object, Array, URLSearchParams, console, tennisSupport,
      document: { hidden: false, documentElement: { classList: { contains: () => false } },
        querySelector: selector => selector === "#age-gate" ? { hidden: true }
          : selector === "#livepick-status" || selector === "#livepick-coverage" ? {} : null },
      window: { wiselyPremium: true, setInterval() {} },
      navigator: { locks: { request: async (name, options, callback) => callback({ name }) } },
      localStorage: { getItem: key => saved.get(key) || null, setItem: (key, value) => saved.set(key, value) },
      settings: { alerts: { livepick: false }, parlayBook: "draftkings" }, trackerStorageKey: "trackers", trackers: [],
      playerSearch: require("./player-search.js"), sportsbookTitles: new Map([["draftkings", "DraftKings"]]),
      trackerStats: { PTS: { short: "PTS" }, REB: { short: "REB" } },
      marketToTrackerStatBySport: { basketball_nba: { player_points: "PTS", player_rebounds: "REB" } },
      getJson: async () => {
        const duplicate = { ...pick("game2"), line: 23.5 };
        const alerts = phase < -1 ? [pick("game1")] : [pick("game1"), pick("game2"), duplicate,
          ...(phase >= 1 ? [pick("game1", "player_points", "Second Player")] : []),
          ...(phase >= 2 ? [pick("game1", "player_rebounds")] : []),
          ...(phase >= 3 ? [pick("game1", "player_points", "Third Player"),
            pick("game1", "player_points", "Fourth Player"), pick("game1", "player_points", "Fifth Player")] : [])];
        return { alerts, unavailable: [], coverage: {} };
      },
      pushNotification: (...args) => messages.push(args)
    };
    const alert = runInNewContext(`${slice("    const livePickSeenKey =", "    // Keep other tabs")}\n({ pollLivePickAlerts })`, c);
    c.settings.alerts.livepick = true;
    return { ...alert, settings: c.settings };
  };
  const first = makeTab(), second = makeTab();
  await first.pollLivePickAlerts();
  assert.equal(messages.length, 0, "a tracked subject alone does not trigger an alert");
  phase = -1;
  saved.set("courtside.livePickSeen.v1", JSON.stringify({ _nextAlertAt: now + 120_000 }));
  await first.pollLivePickAlerts();
  assert.equal(messages.length, 0, "the older two-minute deadline blocks the first 90 seconds");
  now += 89_999;
  await second.pollLivePickAlerts();
  assert.equal(messages.length, 0);
  now += 1;
  saved.set("courtside.livePickSeen.v1", JSON.stringify({ _nextAlertAt30s: now + 30_000 }));
  now += 30_000;
  await first.pollLivePickAlerts();
  assert.equal(messages.length, 0, "an expired 30-second deadline is converted before cleanup");
  now += 59_999;
  await second.pollLivePickAlerts();
  assert.equal(messages.length, 0);
  now += 1;
  await first.pollLivePickAlerts();
  assert.equal(messages.length, 1, "one eligible subject generates one notification");
  assert.equal(JSON.parse(saved.get("courtside.livePickSeen.v1"))._nextAlertAt30s, now + 90_000,
    "tabs running the previous version observe the new deadline");
  assert.equal(messages[0][2].ticket.pick.eventId, "game2", "tracked subjects are suppressed");
  assert.equal(messages[0][2].ticket.picks, undefined);
  assert.match(messages[0][1], /Live signal/);
  phase = 3;
  now += 89_999;
  await second.pollLivePickAlerts();
  assert.equal(messages.length, 1, "another tab observes the same cooldown");
  now += 1;
  await first.pollLivePickAlerts();
  assert.equal(messages.length, 2, "a new alert can appear after 90 seconds");
  assert.equal(messages[1][2].ticket.pick.line, 23.5);
  assert.equal(messages[1][2].ticket.picks, undefined, "only one pick is included when more are available");
  first.settings.livePickLegs = 2;
  phase = -1;
  now += 90_000;
  await first.pollLivePickAlerts();
  assert.equal(messages.length, 2, "a two-pick alert waits for two distinct eligible subjects");
  phase = 2;
  await first.pollLivePickAlerts();
  assert.equal(messages.length, 3);
  assert.equal(messages[2][2].ticket.picks.length, 2);
  assert.equal(messages[2][2].ticket.picks[0].player, "Second Player");
  assert.equal(messages[2][2].ticket.picks[1].market, "player_rebounds");
  first.settings.livePickLegs = 3;
  phase = 2;
  now += 90_000;
  await first.pollLivePickAlerts();
  assert.equal(messages.length, 3, "a three-pick alert waits when too few subjects are eligible");
  phase = 3;
  await first.pollLivePickAlerts();
  assert.equal(messages.length, 4);
  assert.equal(messages[3][2].ticket.picks.length, 3);
  assert.equal(messages[3][2].ticket.picks[0].player, "Third Player");
  assert.match(messages[3][1], /Live parlay/);
});

const over = { key: "over", name: "Test Player", sport: "basketball_nba", stat: "PTS", target: 25 };
const under = { ...over, key: "under", side: "under" };
const live = (extra = {}) => ({ state: "in", current: 12, found: true, minutes: 20, remaining: 20, fouls: 2, injury: null, replacements: [], ...extra });

test("tracker headers slide only when overflowing and resize without resetting unchanged slides", () => {
  const values = new Map();
  const classes = new Set();
  let writes = 0;
  const header = {
    isConnected: true, clientWidth: 200, firstElementChild: { scrollWidth: 320 },
    style: {
      getPropertyValue: key => values.get(key) || "",
      setProperty: (key, value) => { values.set(key, value); writes++; }
    },
    classList: { toggle: (name, enabled) => enabled ? classes.add(name) : classes.delete(name) }
  };
  page.measureTrackerHeader(header);
  assert.ok(classes.has("is-overflowing"));
  assert.equal(values.get("--header-shift"), "-120px");
  assert.equal(values.get("--header-duration"), `${120 / 24 / 0.35}s`);
  const written = writes;
  page.measureTrackerHeader(header);
  assert.equal(writes, written);
  header.clientWidth = 400;
  page.measureTrackerHeader(header);
  assert.ok(!classes.has("is-overflowing"));
  header.clientWidth = 319;
  page.measureTrackerHeader(header);
  assert.ok(!classes.has("is-overflowing"));
  header.clientWidth = 318;
  page.measureTrackerHeader(header);
  assert.ok(classes.has("is-overflowing"));
  header.clientWidth = 0;
  page.measureTrackerHeader(header);
  assert.ok(!classes.has("is-overflowing"));
  header.isConnected = false;
  const disconnectedWrites = writes;
  page.measureTrackerHeader(header);
  assert.equal(writes, disconnectedWrites);
});

test("each pick-dot viewport reuses overflow measurement and observes its own row", () => {
  const measured = [], observed = [];
  const viewports = [{ firstElementChild: { scrollWidth: 160 } }, { firstElementChild: { scrollWidth: 24 } }];
  const app = {
    trackerDots: { querySelectorAll: selector => { assert.equal(selector, ".tracker-dot-viewport"); return viewports; } },
    measureTrackerHeader: node => measured.push(node),
    trackerHeaderObserver: { observe: node => observed.push(node) }
  };
  runInNewContext(slice("    function setupTrackerDotSlides(", "    function appendTrackerWindowLiveBadge("), app);
  app.setupTrackerDotSlides();
  assert.deepEqual(measured, viewports);
  assert.deepEqual(observed, [viewports[0], viewports[0].firstElementChild, viewports[1], viewports[1].firstElementChild]);
  assert.ok(html.includes('row.classList.add("tracker-header-text")'));
  assert.ok(html.includes('tracker-dot-viewport tracker-header-slide'));
  assert.ok(html.includes('      setupTrackerDotSlides();'));
  assert.ok(html.includes('.tracker-dot-row .tracker-dot { flex: 0 0 auto; }'));
  assert.ok(html.includes('.tracker-dot-viewport .tracker-dot-row { width: 100%; max-width: 100%; flex-wrap: wrap; }'));
});

test("picks saved before Unders existed stay Overs", () => {
  assert.equal(page.trackerSide({ target: 25 }), "over");
  assert.equal(page.trackerSide({ target: 25, side: "sideways" }), "over");
  assert.equal(page.isUnderPick(under), true);
  assert.equal(page.trackerKey("Test Player", "e1", "PTS"), JSON.stringify(["e1", "Test Player", "PTS"]));
  assert.equal(page.trackerKey("Test Player", "e1", "PTS", "over"), page.trackerKey("Test Player", "e1", "PTS"));
  assert.equal(page.trackerKey("Test Player", "e1", "PTS", "under"), JSON.stringify(["e1", "Test Player", "PTS", "under"]));
});

test("an Over wins at the target and loses when the game ends short", () => {
  assert.equal(page.pickOutcome(over, live({ current: 25 })), "won");
  assert.equal(page.pickOutcome(over, live({ current: 24 })), "live");
  assert.equal(page.pickOutcome(over, live({ current: 24, state: "post" })), "lost");
  assert.equal(page.pickOutcome(over, live({ current: 10, fouls: 6 })), "lost");
  assert.equal(page.pickOutcome(over, { state: "post", current: 0, found: false }), "review");
});

test("an Under loses at the target, wins below it and reviews missing participation", () => {
  assert.equal(page.pickOutcome(under, live({ current: 25 })), "lost");
  assert.equal(page.pickOutcome(under, live({ current: 24 })), "live");
  assert.equal(page.pickOutcome(under, { state: "pre", current: 0 }), "live");
  assert.equal(page.pickOutcome(under, live({ current: 24, state: "post" })), "won");
  assert.equal(page.pickOutcome(under, live({ current: 12, fouls: 6 })), "won");
  assert.equal(page.pickOutcome(under, { state: "post", current: 0, found: false }), "review");
  assert.equal(page.pickOutcome(under, { state: "post", current: 25, found: true }), "lost");
});

test("injury review is neutral until a sportsbook decision, including after the report disappears", () => {
  for (const pick of [over, under, { ...over, stat: "TD", sport: "americanfootball_nfl" }]) {
    const injured = live({ state: "post", current: 0, injury: { status: "Out" } });
    assert.equal(page.pickOutcome(pick, injured), "review");
    assert.equal(page.assessTracker(pick, injured).level, "pending");
    assert.match(page.pickMessage(pick, injured).text, /not automatically void/);
    assert.equal(page.pickOutcome({ ...pick, injuryReview: { status: "Out" } }, live({ state: "post", current: 0 })), "review");
    assert.equal(page.pickOutcome({ ...pick, settlement: "void" }, { state: "pre" }), "void");
    assert.equal(page.assessTracker({ ...pick, settlement: "void" }, injured).level, "void");
    assert.notEqual(page.pickOutcome({ ...pick, settlement: "regular" }, injured), "review");
    assert.equal(page.pickOutcome({ ...pick, settlement: "regular" }, { state: "post", found: false }), "review");
  }
  assert.equal(page.pickOutcome({ ...over, stat: "GPTS" }, live({ state: "post", current: 0, found: false })), "lost");
});

test("settlement controls require confirmation and save an undoable per-copy decision", () => {
  const pick = { ...over, parlay: "p", injuryReview: { status: "Out" } };
  const parlay = { id: "p", report: { key: "old" } };
  let approved = false, saves = 0;
  const c = {
    parlays: [parlay], pickOutcome: page.pickOutcome, trackerReview: page.trackerReview, saveTrackers: () => saves++, saveParlays: noop,
    renderTrackers: noop, pollTrackers: async () => {}, window: { confirm: () => approved },
    element: (tag, cls, text) => ({
      textContent: text, children: [], append(...items) { this.children.push(...items); },
      setAttribute: noop, addEventListener(event, callback) { this.click = callback; }
    })
  };
  runInNewContext(slice("    function createTrackerSettlementControls(", "    async function sharePickReport("), c);
  const snapshot = live({ injury: { status: "Out" } });
  let controls = c.createTrackerSettlementControls(pick, snapshot);
  controls.children[0].click();
  assert.equal(pick.settlement, undefined);
  approved = true;
  controls.children[0].click();
  assert.equal(pick.settlement, "void");
  assert.equal(parlay.report, undefined);
  controls = c.createTrackerSettlementControls(pick, snapshot);
  controls.children[0].click();
  assert.equal(pick.settlement, undefined);
  controls = c.createTrackerSettlementControls(pick, snapshot);
  controls.children[1].click();
  assert.equal(pick.settlement, "regular");
  controls = c.createTrackerSettlementControls(pick, snapshot);
  controls.children[1].click();
  assert.equal(pick.settlement, undefined);
  assert.equal(saves, 4);
});

test("injury and confirmed void suppress tracker losses and announcements", () => {
  const pick = { ...over, key: "injured", eventId: "e1", parlay: "" };
  const snapshots = new Map([[pick.key, live({ current: 8, stats: {}, onCourt: true })]]);
  const history = [], alerts = [];
  const c = {
    tennisSupport, trackers: [pick], parlays: [], trackerSnapshots: snapshots,
    pickOutcome: page.pickOutcome, isUnderPick: page.isUnderPick,
    normalizeTeamName: value => value, isSoccer: () => false, isFootballSport: () => false,
    gameMinutesRemaining: () => 0, followedPlayers: [], pickReached: () => false, scoreTrackerStats: {},
    trackerStats: { PTS: { label: "Points" } }, pickLine: target => target - 0.5,
    pickMessage: page.pickMessage, pushNotification: (...args) => alerts.push(args),
    showScorePop: noop, recordHistory: (...args) => history.push(args), saveTrackers: noop,
    firstAnnouncement: () => true, playCashSound: noop, pickIdentity: item => item.key,
    window: { wiselyCharacter: { celebrate: noop } }
  };
  runInNewContext(slice("    function trackerUpdatesEnabled(", "    // Packs the tracking windows"), c);
  const game = { state: "post", injuries: [{ name: pick.name, status: "Out" }], teams: [{ players: [
    { name: pick.name, stats: [{ label: "PTS", value: "8" }, { label: "PF", value: "0" }] }
  ] }] };
  c.updateTracker(pick, game, "");
  assert.equal(page.pickOutcome(pick, snapshots.get(pick.key)), "review");
  assert.equal(pick.injuryReview.status, "Out");
  assert.equal(history.length, 0);
  assert.deepEqual(alerts.map(item => item[0]), ["injury"]);
  alerts.length = 0;
  pick.settlement = "void";
  c.updateTracker(pick, { ...game, injuries: [] }, "");
  assert.equal(history.length, 0);
  assert.equal(alerts.length, 0);
});

test("each pick shows its game clock, the final or when the game starts", () => {
  const now = Date.parse("2025-01-15T00:00:00Z");
  const at = minutes => ({ ...over, date: new Date(now + minutes * 60_000).toISOString() });
  const time = minutes => new Date(now + minutes * 60_000).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const clockFor = (tracker, snapshot) => plain(page.trackerClock(tracker, snapshot, now));
  assert.deepEqual(clockFor(at(-30), { state: "in", periodLabel: "1:29 - 2nd" }), { tone: "live", text: "1:29 - 2nd" });
  assert.deepEqual(clockFor(at(-30), { state: "in", periodLabel: "" }), { tone: "live", text: "Live" });
  assert.deepEqual(clockFor(at(-180), { state: "post", periodLabel: "Final/OT" }), { tone: "final", text: "Final/OT" });
  assert.deepEqual(clockFor(at(-180), { state: "post", periodLabel: "" }), { tone: "final", text: "Final" });
  assert.deepEqual(clockFor(at(60), { state: "pre", periodLabel: "Postponed" }), { tone: "alert", text: "Postponed" });
  assert.deepEqual(clockFor({ ...over }, { state: "" }), { tone: "pre", text: "Start time TBD" });
  assert.deepEqual(clockFor(at(-2), { state: "pre", periodLabel: "" }), { tone: "pre", text: `Starting soon · ${time(-2)}` });
  const soon = clockFor(at(90), { state: "pre" });
  assert.equal(soon.tone, "soon");
  assert.ok(soon.text.endsWith(`${time(90)} · in 1h 30m`), soon.text);
  assert.ok(clockFor(at(45), {}).text.endsWith(`${time(45)} · in 45m`));
  const later = clockFor(at(3 * 24 * 60), { state: "pre" });
  assert.equal(later.tone, "pre");
  assert.ok(later.text.endsWith(` · ${time(3 * 24 * 60)}`) && !later.text.includes(" in "), later.text);
});

test("live tracker context is specific to the pick and the current game signals", () => {
  const snapshot = live({ current: 12, remaining: 20, minutes: 20 });
  const overNote = page.trackerInsight(over, snapshot);
  const underNote = page.trackerInsight(under, snapshot);

  assert.notEqual(overNote.text, underNote.text);
  assert.match(overNote.text, /13 more PTS needed to reach 25\. 20:00 of game time left/);
  assert.match(underNote.text, /Room for 12 more PTS; reaching 25 would cross the Under 24\.5 line/);
  assert.equal(page.trackerInsight(under, live({ current: 24 })).text.includes("Room for 0 more PTS"), true);
  assert.equal(page.trackerInsight(under, live({ current: 25 })).title, "Threshold missed");
  assert.match(page.trackerInsight({ ...over, stat: "REB" }, snapshot).watch, /rebound|boards/);
  assert.match(page.trackerInsight({ ...over, stat: "AST" }, snapshot).watch, /assists|playmaking/);
  assert.deepEqual(plain(page.trackerInsight(over, snapshot)), plain(overNote), "unchanged data should not rotate the note");
  const firstPlayer = { ...over, name: "Player A" };
  const secondPlayer = { ...over, name: "Player B" };
  assert.notEqual(page.trackerInsight(firstPlayer, snapshot).watch, page.trackerInsight(secondPlayer, snapshot).watch);
  assert.deepEqual(plain(page.trackerInsight({ ...firstPlayer, key: "copy", parlay: "another" }, snapshot)), plain(page.trackerInsight(firstPlayer, snapshot)));

  const contextNote = page.trackerInsight(
    { ...over, target: 30 },
    live({
      current: 12,
      remaining: 8,
      onCourt: false,
      fouls: 4,
      injury: { status: "Questionable" },
      replacements: ["Bench Guard"]
    })
  );
  assert.equal(contextNote.title, "Injury — check sportsbook");
  assert.match(contextNote.text, /Questionable/);
  assert.equal(page.trackerInsight(over, live({ fouls: 4 })).title, "Foul pressure");
  const bench = page.trackerInsight(over, live({ onCourt: false, replacements: ["Bench Guard"] }));
  assert.equal(bench.title, "Rotation watch");
  assert.match(bench.watch, /Bench Guard/);
});

test("analysis notes distinguish missing data, sport context and final results", () => {
  assert.equal(page.trackerInsight(over, live({ error: "Feed timed out" })).title, "Feed interrupted");
  assert.match(page.trackerInsight(over, live({ error: "Feed timed out" })).text, /Feed timed out/);
  assert.equal(page.trackerInsight(over, { state: "" }).title, "Awaiting a box score");
  assert.equal(page.trackerInsight(over, { state: "pre" }).title, "Before the start");
  assert.equal(page.trackerInsight(over, live({ current: null })).title, "Stat unavailable");
  assert.equal(page.trackerInsight(under, live({ state: "post", found: false })).title, "Participation unconfirmed");
  assert.match(page.trackerInsight(over, live({ state: "post", current: 28 })).text, /at the final/);
  assert.match(page.trackerInsight(over, live({ remaining: undefined })).text, /needed to reach \d+\. Remaining game time is unconfirmed\./);
  const baseball = page.trackerInsight({ ...over, sport: "baseball_mlb", stat: "H", target: 3 }, live({ current: 1, remaining: 4 }));
  assert.match(baseball.text, /4 innings left/);
  assert.match(baseball.watch, /plate appearances/);
  const football = page.trackerInsight({ ...over, sport: "americanfootball_nfl" }, live({ fouls: 4, onCourt: false }));
  assert.notEqual(football.title, "Foul pressure");
  assert.notEqual(football.title, "Rotation watch");
  const soccer = page.trackerInsight({ ...over, sport: "soccer_epl" }, live());
  assert.match(soccer.watch, /regulation-time events/);
});

test("monitor counts follow the visible picks and separate outcomes from pending feeds", () => {
  const picks = ["live", "waiting", "won", "lost", "void", "stale"].map(key => ({ ...under, key }));
  picks.find(item => item.key === "void").settlement = "void";
  trackerSnapshots.clear();
  trackerSnapshots.set("live", live());
  trackerSnapshots.set("waiting", { state: "pre", current: 0 });
  trackerSnapshots.set("won", live({ state: "post", current: 20 }));
  trackerSnapshots.set("lost", live({ current: 25 }));
  trackerSnapshots.set("void", live({ state: "post", found: false, current: 0 }));
  trackerSnapshots.set("stale", live({ state: "post", current: 20, error: "Feed timed out" }));
  assert.deepEqual(plain(page.trackerMonitorCounts(picks)), { live: 1, waiting: 2, won: 1, lost: 1, void: 1 });
  assert.deepEqual(plain(page.trackerMonitorCounts(picks.slice(0, 2))), { live: 1, waiting: 1, won: 0, lost: 0, void: 0 });
  assert.deepEqual(plain(page.trackerMonitorCounts([])), { live: 0, waiting: 0, won: 0, lost: 0, void: 0 });
  trackerSnapshots.clear();
});

test("goals and scores read as Over or Under", () => {
  assert.equal(page.pickGoal(over), "25+");
  assert.equal(page.pickGoal(under), "Under 24.5");
  assert.equal(page.pickGoal(under, 30), "Under 29.5");
  assert.equal(page.pickScore(over, 26), "26/25 PTS");
  assert.equal(page.pickScore(under, 21), "21 PTS (Under 24.5)");
});

test("book lines move to the easier side for each pick", () => {
  const offers = points => points.map(([point, price]) => ({ point, price, direct: false }));
  const pick = (list, side) => {
    const choice = page.chooseBookLine(offers(list), 25, side);
    return [choice.offer?.point ?? null, choice.kind];
  };
  assert.deepEqual(pick([[23.5, 1.8], [24.5, 1.9], [25.5, 2.1]], "over"), [24.5, "exact"]);
  assert.deepEqual(pick([[23.5, 1.8], [24.5, 1.9], [25.5, 2.1]], "under"), [24.5, "exact"]);
  assert.deepEqual(pick([[23.5, 1.8], [25.5, 2.1]], "over"), [23.5, "lower"]);
  assert.deepEqual(pick([[23.5, 1.8], [25.5, 2.1]], "under"), [25.5, "higher"]);
  assert.deepEqual(pick([[23.5, 1.8]], "under"), [23.5, "lower"]);
  assert.deepEqual(pick([[23.5, 2.4]], "under"), [23.5, "remove"]);
  assert.deepEqual(pick([[25.5, 1.8]], "over"), [25.5, "higher"]);
  assert.deepEqual(pick([[24, 1.8]], "over"), [null, "remove"]);
  assert.deepEqual(pick([[24.25, 1.8]], "under"), [null, "remove"]);
});

test("parlays exclude a user-confirmed void and do not settle an unconfirmed leg", () => {
  const legs = [
    { ...over, key: "a", target: 20 },
    { ...under, key: "b" },
    { ...under, key: "c", target: 10 }
  ];
  trackerSnapshots.clear();
  trackerSnapshots.set("a", { state: "post", current: 22, found: true });
  trackerSnapshots.set("b", { state: "post", current: 0, found: false });
  trackerSnapshots.set("c", { state: "post", current: 4, found: true });
  assert.deepEqual(plain(page.parlayStatus(legs)), { tone: "idle", label: "Check sportsbook", hits: 2, total: 3 });
  legs[1].settlement = "void";
  assert.deepEqual(plain(page.parlayStatus(legs)), { tone: "hype", label: "Won 🎉", hits: 2, total: 2 });
  assert.deepEqual(plain(page.parlayStatus([legs[1]])), { tone: "idle", label: "Void", hits: 0, total: 0 });
  trackerSnapshots.set("c", { state: "in", current: 10, found: true });
  assert.equal(page.parlayStatus(legs).label, "Lost ❌");
  trackerSnapshots.set("c", { state: "in", current: 4, found: true });
  assert.deepEqual(plain(page.parlayStatus(legs)), { tone: "idle", label: "Live", hits: 1, total: 2 });
  trackerSnapshots.clear();
});

test("a hit parlay pays out at each counted leg's price at its sportsbook", () => {
  const legs = [
    { ...over, key: "a", target: 20, odds: { book: "draftkings", target: 20, price: 1.9 } },
    // The line accepted for the book is what's tracked now, not the one opened earlier.
    { ...over, key: "b", target: 8, bookLine: { book: "draftkings", point: 7.5, price: 1.8, kind: "lower" }, odds: { book: "draftkings", target: 9, price: 2.1 } },
    { ...under, key: "c", target: 10, settlement: "void" }
  ];
  trackerSnapshots.clear();
  trackerSnapshots.set("a", { state: "post", current: 22, found: true });
  trackerSnapshots.set("b", { state: "post", current: 9, found: true });
  // The user-confirmed void drops out of the estimated payout.
  trackerSnapshots.set("c", { state: "post", current: 0, found: false });
  const parlay = { id: "p1", sportsbook: "draftkings" };
  assert.ok(Math.abs(page.parlayWinOdds(parlay, legs) - 1.9 * 1.8) < 1e-9);
  // Every counted leg needs a price at the parlay's own sportsbook for the line it tracks.
  assert.equal(page.parlayWinOdds({ id: "p1" }, legs), null);
  assert.equal(page.parlayWinOdds({ ...parlay, sportsbook: "fanduel" }, legs), null);
  assert.equal(page.parlayWinOdds(parlay, [{ ...legs[0], target: 21 }]), null);
  assert.equal(page.parlayWinOdds(parlay, [legs[0], { ...over, key: "d", target: 5 }]), null);
  assert.equal(page.parlayWinOdds(parlay, [legs[2]]), null);
  trackerSnapshots.clear();
});

test("the Under chance follows the score, the clock and his availability", () => {
  assert.equal(page.underChance(under, live({ current: 25 })), 0);
  assert.equal(page.underChance(under, live({ current: 20, fouls: 6 })), 1);
  assert.equal(page.underChance(under, live({ current: 20, injury: { status: "Out" } })), 1);
  assert.ok(page.underChance(under, live({ remaining: 30, minutes: 12 })) < page.underChance(under, live({ remaining: 10, minutes: 28 })));
  assert.ok(page.underChance(under, live({ current: 20 })) < page.underChance(under, live({ current: 10 })));
  const base = page.underProjection(under, live());
  assert.ok(base > 0);
  assert.ok(Math.abs(page.underProjection(under, live({ fouls: 5 })) - base * 0.5) < 1e-9);
  assert.ok(Math.abs(page.underProjection(under, live({ injury: { status: "Questionable" } })) - base * 0.8) < 1e-9);
  assert.ok(Math.abs(page.underProjection(under, live({ replacements: [1, 2, 3] })) - base * 0.8) < 1e-9);
});

test("the live Under read only suggests cashing out late", () => {
  const hotLate = page.underRead(under, live({ current: 23, minutes: 30, remaining: 6 }));
  assert.equal(hotLate.short, "Consider cashing out");
  assert.equal(hotLate.level, "far");
  assert.equal(page.underRead(under, live({ current: 18, minutes: 14, remaining: 30 })).short, "Running hot — still early");
  assert.equal(page.underRead(under, live({ current: 2, minutes: 30, remaining: 3 })).short, "Cruising under");
  const fouledOut = page.underRead(under, live({ current: 20, fouls: 6 }));
  assert.equal(fouledOut.short, "Cruising under");
  assert.match(fouledOut.text, /Working for the Under: 6 fouls/);
});

test("a live Under on a player who hasn't checked in warns about the void", () => {
  const benched = page.underRead(under, live({ current: 0, minutes: 0, found: false }));
  assert.equal(benched.short, "Hasn't played yet");
  assert.equal(benched.level, "close");
  assert.match(benched.text, /void the Under/);
  assert.doesNotMatch(benched.text, /estimated chance/);
});

test("phone alerts cover Over and Under picks", async () => {
  const { trackerAlerts } = await import(pathToFileURL(join(__dirname, "push.mjs")).href);
  const game = (state, stats, extra = {}) => ({
    state,
    injuries: [],
    teams: [{ players: stats ? [{ name: "Test Player", onCourt: true, stats: Object.entries(stats).map(([label, value]) => ({ label, value: String(value) })) }] : [] }],
    ...extra
  });
  const before = (current, extra = {}) => ({ current, fouls: 1, onCourt: true, injuryKey: "", hit: false, close: false, done: false, ...extra });
  const titles = result => result.messages.map(item => item.title);

  let result = trackerAlerts(over, before(20), game("in", { PTS: 25, PF: 1 }));
  assert.deepEqual(result.messages, [{ title: "🎉 Target hit", body: "Test Player reached 25 points!", tag: "hit-over" }]);
  assert.equal(result.next.hit, true);
  assert.equal("locked" in result.next, false);
  result = trackerAlerts(over, before(21), game("in", { PTS: 23, PF: 1 }));
  assert.deepEqual(result.messages, [{ title: "🔥 Close to target", body: "Test Player has 23/25 points.", tag: "close-over" }]);
  result = trackerAlerts(over, before(20), game("post", { PTS: 22, PF: 1 }));
  assert.deepEqual(result.messages, [{ title: "❌ Final — pick missed", body: "Test Player finished with 22 points (target 25).", tag: "final-over" }]);
  assert.equal(result.next.done, true);

  result = trackerAlerts(under, before(23), game("in", { PTS: 26, PF: 1 }));
  assert.deepEqual(result.messages, [{ title: "❌ Under busted", body: "Test Player went over 24.5 points (26).", tag: "hit-under" }]);
  result = trackerAlerts(under, before(21), game("in", { PTS: 23, PF: 1 }));
  assert.deepEqual(result.messages, [{ title: "⚠️ Close to the line", body: "Test Player has 23 points — 1 to spare on Under 24.5.", tag: "close-under" }]);

  result = trackerAlerts(under, before(10, { fouls: 5, locked: false }), game("in", { PTS: 10, PF: 6 }));
  assert.deepEqual(titles(result), ["Foul", "✅ Under locked"]);
  assert.equal(result.next.locked, true);
  assert.deepEqual(titles(trackerAlerts(under, result.next, game("in", { PTS: 10, PF: 6 }))), []);

  result = trackerAlerts(under, before(20), game("post", { PTS: 22, PF: 1 }));
  assert.deepEqual(result.messages, [{ title: "✅ Final — pick hit", body: "Test Player finished with 22 points (Under 24.5).", tag: "final-under" }]);
  assert.deepEqual(titles(trackerAlerts(under, before(26, { hit: true }), game("post", { PTS: 27, PF: 2 }))), ["❌ Final — pick missed"]);
  assert.deepEqual(titles(trackerAlerts(under, before(0), game("post", null))), ["Final — check participation"]);

  result = trackerAlerts(under, before(23), game("in", { PTS: 26, PF: 2 }), kind => kind !== "score");
  assert.deepEqual(titles(result), ["Foul"]);
  assert.equal(result.next.hit, true);
});

const track = (name, stat, target, parlay, side) => page.addTracker(name, "basketball_nba", "e1", stat, target, parlay, side);
const twoParlays = () => {
  context.parlays = [{ id: "p1", name: "Parlay 1" }, { id: "p2", name: "Parlay 2" }];
  context.trackers = [];
  trackerSnapshots.clear();
};

test("the same pick can be in several parlays and once as a single pick", () => {
  twoParlays();
  const plainKey = page.trackerKey("Test Player", "e1", "PTS");
  const first = track("Test Player", "PTS", 25, "p1");
  const second = track("Test Player", "PTS", 25, "p2");
  const single = track("Test Player", "PTS", 22, "");
  assert.deepEqual(plain(context.trackers.map(item => [item.parlay, item.target])), [["p1", 25], ["p2", 25], ["", 22]]);
  assert.equal(new Set(context.trackers.map(item => item.key)).size, 3);
  assert.ok(context.trackers.every(item => page.pickIdentity(item) === plainKey && item.key !== plainKey));
  assert.deepEqual(plain(JSON.parse(first.key).slice(0, 3)), JSON.parse(plainKey));
  assert.equal(page.pickCopyIn(plainKey, "p2"), second);
  assert.equal(page.pickCopyIn(plainKey, ""), single);

  // A parlay that already has the pick only gets the new line; the other copies keep theirs.
  assert.equal(track("Test Player", "PTS", 28, "p1"), first);
  assert.equal(context.trackers.length, 3);
  assert.deepEqual(plain(context.trackers.map(item => item.target)), [28, 25, 22]);

  // The Under on the same stat is a different pick.
  const underPick = track("Test Player", "PTS", 25, "p1", "under");
  assert.equal(context.trackers.length, 4);
  assert.equal(page.pickIdentity(underPick), page.trackerKey("Test Player", "e1", "PTS", "under"));
  assert.equal(page.addTracker("Test Player", "basketball_nba", "unknown-game", "PTS", 25, "p1"), null);
});

test("a new line starts the pick over under a fresh key", () => {
  twoParlays();
  const pick = track("Test Player", "PTS", 25, "p1");
  const firstKey = pick.key;
  trackerSnapshots.set(firstKey, { current: 26, hitNotified: true, recorded: true });
  assert.equal(track("Test Player", "PTS", 25, "p1").key, firstKey);
  assert.equal(trackerSnapshots.has(firstKey), true);
  assert.equal(track("Test Player", "PTS", 30, "p1"), pick);
  assert.notEqual(pick.key, firstKey);
  assert.equal(trackerSnapshots.has(firstKey), false);

  // Picks saved with the plain key keep it, and a removed pick's key isn't handed to the next copy.
  const plainKey = page.trackerKey("Test Player", "e1", "PTS");
  context.trackers = [{ ...plain(pick), key: plainKey, parlay: "p2" }];
  assert.equal(track("Test Player", "PTS", 30, "p2").key, plainKey);
  const removedKey = pick.key;
  assert.notEqual(track("Test Player", "PTS", 30, "p1").key, removedKey);
  assert.equal(new Set(context.trackers.map(item => item.key)).size, 2);
});

test("parlay starts reset for a new line or placement, not repeat tracking", () => {
  twoParlays();
  const pick = track("Test Player", "PTS", 25, "p1");
  assert.equal(pick.liveStartPendingAt, clock);
  pick.liveStart = 10;
  delete pick.liveStartPendingAt;
  track("Test Player", "PTS", 25, "p1");
  assert.equal(pick.liveStart, 10);
  track("Test Player", "PTS", 26, "p1");
  assert.equal(pick.liveStart, undefined);
  assert.equal(pick.liveStartPendingAt, clock);
  pick.liveStart = 12;
  delete pick.liveStartPendingAt;
  page.placeTrackedPick(pick.key, "p2", "move");
  assert.equal(pick.liveStart, undefined);
  assert.equal(pick.liveStartPendingAt, clock);
  page.placeTrackedPick(pick.key, "", "move");
  assert.equal(pick.liveStartPendingAt, undefined);
});

test("a pick whose parlay is gone counts as a single pick", () => {
  twoParlays();
  const leftover = track("Test Player", "PTS", 25, "p1");
  leftover.parlay = "deleted-parlay";
  assert.equal(page.pickSlot("deleted-parlay"), "");
  assert.equal(track("Test Player", "PTS", 27, ""), leftover);
  assert.equal(leftover.parlay, "");
  assert.equal(leftover.target, 27);
  assert.equal(context.trackers.length, 1);
});

test("moving a single pick into a parlay keeps its key, side, line and live progress", () => {
  twoParlays();
  const source = track("Test Player", "PTS", 25, "", "under");
  const other = track("Test Player", "PTS", 30, "p2", "under");
  const key = source.key;
  const snapshot = { current: 12, state: "in", hitNotified: false };
  trackerSnapshots.set(key, snapshot);
  assert.equal(page.placeTrackedPick(key, "p1", "move"), source);
  assert.equal(source.key, key);
  assert.equal(source.side, "under");
  assert.equal(source.target, 25);
  assert.equal(source.parlay, "p1");
  assert.equal(trackerSnapshots.get(key), snapshot);
  assert.equal(context.trackers.length, 2);
  assert.equal(other.target, 30);
  assert.equal(other.parlay, "p2");
});

test("copying a pick works outside the current slate without sharing sportsbook or snapshot state", () => {
  twoParlays();
  const source = track("Test Player", "PTS", 24, "p1", "under");
  Object.assign(source, { requestedTarget: 25, bookLine: { book: "fanduel", price: 1.8, point: 23.5 },
    dismissedLine: "old-offer", suggestionsSettled: "p1" });
  const before = plain(source);
  trackerSnapshots.set(source.key, { current: 10, state: "in" });
  const events = context.currentEvents;
  context.currentEvents = [];
  try {
    const copy = page.placeTrackedPick(source.key, "p2", "copy");
    assert.deepEqual(plain(source), before);
    assert.equal(context.trackers.length, 2);
    assert.notEqual(copy.key, source.key);
    assert.equal(copy.parlay, "p2");
    assert.equal(copy.target, 24);
    assert.equal(copy.side, "under");
    assert.equal(copy.home, source.home);
    assert.equal(copy.away, source.away);
    assert.equal(copy.date, source.date);
    for (const field of ["requestedTarget", "bookLine", "dismissedLine", "suggestionsSettled"]) assert.equal(copy[field], undefined);
    assert.equal(trackerSnapshots.has(copy.key), false);
    assert.equal(trackerSnapshots.get(source.key).current, 10);
  } finally {
    context.currentEvents = events;
  }
});

test("moving between groups keeps the displayed line but clears the previous book's decisions", () => {
  twoParlays();
  const source = track("Test Player", "PTS", 24, "p1");
  Object.assign(source, { requestedTarget: 25, bookLine: { book: "fanduel" },
    dismissedLine: "old-offer", suggestionsSettled: "p1" });
  context.parlayBookState.set("p1", {});
  context.parlayBookState.set("p2", {});
  const moved = page.placeTrackedPick(source.key, "p2", "move");
  assert.equal(moved, source);
  assert.equal(moved.parlay, "p2");
  assert.equal(moved.target, 24);
  for (const field of ["requestedTarget", "bookLine", "dismissedLine", "suggestionsSettled"]) assert.equal(moved[field], undefined);
  assert.equal(context.parlayBookState.has("p1"), false);
  assert.equal(context.parlayBookState.has("p2"), false);
});

test("move and copy update a destination duplicate without doubling it or changing other copies", () => {
  for (const mode of ["move", "copy"]) {
    twoParlays();
    const source = track("Test Player", "PTS", 25, "");
    const existing = track("Test Player", "PTS", 20, "p1");
    const other = track("Test Player", "PTS", 30, "p2");
    const oldKey = existing.key;
    existing.suggestionsSettled = "p1";
    existing.dismissedLine = "old-offer";
    trackerSnapshots.set(oldKey, { current: 21, hitNotified: true });
    trackerSnapshots.set(source.key, { current: 21 });
    const placed = page.placeTrackedPick(source.key, "p1", mode);
    assert.equal(placed, existing);
    assert.equal(placed.target, 25);
    assert.notEqual(placed.key, oldKey);
    assert.equal(placed.suggestionsSettled, undefined);
    assert.equal(placed.dismissedLine, undefined);
    assert.equal(trackerSnapshots.has(oldKey), false);
    assert.equal(context.trackers.filter(item => item.parlay === "p1").length, 1);
    assert.equal(context.trackers.includes(source), mode === "copy");
    assert.equal(trackerSnapshots.has(source.key), mode === "copy");
    assert.equal(other.target, 30);
    assert.equal(context.trackers.length, mode === "copy" ? 3 : 2);
  }
});

test("grouped picks can move or copy back to singles and invalid placements change nothing", () => {
  for (const mode of ["move", "copy"]) {
    twoParlays();
    const source = track("Test Player", "PTS", 25, "p1");
    const placed = page.placeTrackedPick(source.key, "", mode);
    assert.equal(placed.parlay, "");
    assert.equal(placed.target, 25);
    assert.equal(context.trackers.length, mode === "copy" ? 2 : 1);
    const before = plain(context.trackers);
    assert.throws(() => page.placeTrackedPick(placed.key, "", mode), /already in that group/);
    assert.throws(() => page.placeTrackedPick(placed.key, "deleted", mode), /no longer exists/);
    assert.throws(() => page.placeTrackedPick("removed-pick", "p2", mode), /no longer available/);
    assert.throws(() => page.placeTrackedPick(placed.key, "p2", "invalid"), /Choose Move or Copy/);
    assert.deepEqual(plain(context.trackers), before);
  }
});

test("tracker placement buttons expose both actions with accessible pick labels", () => {
  const calls = [];
  const tracker = { name: "Test Player", stat: "PTS", target: 25, side: "under" };
  const c = {
    trackerStats: context.trackerStats, pickGoal: () => "Under 24.5",
    chooseTrackedPickPlacement: (...args) => calls.push(args),
    element: (tag, className, text) => ({ tag, className, text, children: [], attributes: {}, listeners: {},
      append(child) { this.children.push(child); },
      setAttribute(key, value) { this.attributes[key] = value; },
      addEventListener(event, callback) { this.listeners[event] = callback; } })
  };
  runInNewContext(slice("    function createTrackerPlacementControls(", "    const historyKey = "), c);
  const controls = c.createTrackerPlacementControls(tracker);
  assert.deepEqual(controls.children.map(button => button.text), ["Move to parlay", "Copy to parlay"]);
  for (const button of controls.children) {
    assert.match(button.attributes["aria-label"], /Test Player Under 24.5 Points to a parlay/);
    button.listeners.click();
  }
  assert.deepEqual(calls, [[tracker, "move"], [tracker, "copy"]]);
  assert.ok(html.includes("if (!tracker.demo) head.append(createTrackerPlacementControls(tracker));"));
});

test("opening a parlay at the sportsbook turns its suggestions off for good", () => {
  twoParlays();
  const leg = track("Test Player", "PTS", 25, "p1");
  const otherParlay = track("Test Player", "PTS", 25, "p2");
  const single = track("Test Player", "PTS", 22, "");
  const lineChange = { suggest: { book: "draftkings", target: 24, point: 23.5, price: 1.9, kind: "lower" } };
  assert.equal(page.bookSuggestionPending(leg, lineChange), true);

  page.disableParlaySuggestions("p1");
  assert.equal(context.parlays[0].suggestionsOff, true);
  assert.equal(page.suggestionsSettled(leg), true);
  assert.equal(page.bookSuggestionPending(leg, lineChange), false);
  // A pick added to that parlay later gets none either; other parlays and single picks are unaffected.
  const later = track("Other Player", "REB", 8, "p1");
  assert.equal(page.bookSuggestionPending(later, lineChange), false);
  assert.equal(page.bookSuggestionPending(otherParlay, lineChange), true);
  assert.equal(page.suggestionsSettled(single), false);
  page.disableParlaySuggestions("missing-parlay");
  assert.equal(context.parlays[1].suggestionsOff, undefined);
});

test("deleting a parlay keeps its picks as singles without doubling one", () => {
  twoParlays();
  track("Test Player", "PTS", 22, "");
  const leg = track("Test Player", "PTS", 25, "p1");
  track("Other Player", "REB", 8, "p1");
  const otherParlay = track("Test Player", "PTS", 25, "p2");
  trackerSnapshots.set(leg.key, { current: 3 });
  page.deleteParlay(context.parlays[0]);
  assert.deepEqual(plain(context.trackers.map(item => [item.name, item.parlay, item.target])),
    [["Test Player", "", 22], ["Other Player", "", 8], ["Test Player", "p2", 25]]);
  assert.equal(trackerSnapshots.has(leg.key), false);
  assert.equal(otherParlay.parlay, "p2");

  page.deleteParlay(context.parlays[0], { removePicks: true });
  assert.deepEqual(plain(context.trackers.map(item => item.name)), ["Test Player", "Other Player"]);
});

test("a player's alerts stay on while one of his picks in the game is open", () => {
  twoParlays();
  const low = track("Test Player", "PTS", 20, "p1");
  const high = track("Test Player", "PTS", 30, "p2");
  trackerSnapshots.set(low.key, { current: 22 });
  trackerSnapshots.set(high.key, { current: 22 });
  assert.deepEqual(plain(page.goalReachedNames()), []);
  trackerSnapshots.set(high.key, { current: 31 });
  assert.deepEqual(plain(page.goalReachedNames()), ["testplayer"]);
  trackerSnapshots.clear();
});

test("copies of a pick announce each alert once", () => {
  assert.equal(page.firstAnnouncement("alert|foul|Test Player committed a foul (3 PF)."), true);
  assert.equal(page.firstAnnouncement("alert|foul|Test Player committed a foul (3 PF)."), false);
  assert.equal(page.firstAnnouncement("alert|foul|Test Player committed a foul (4 PF)."), true);
  clock += 6000;
  assert.equal(page.firstAnnouncement("alert|foul|Test Player committed a foul (3 PF)."), true);
});

test("a pick in several parlays is recorded once in the history", () => {
  storage.clear();
  const pick = { name: "Test Player", sport: "basketball_nba", eventId: "e1", stat: "PTS", target: 25, home: "Boston Celtics", away: "New York Knicks" };
  page.recordHistory({ ...pick, key: "a", parlay: "p1" }, 27, "win");
  page.recordHistory({ ...pick, key: "b", parlay: "p2" }, 27, "win");
  assert.equal(page.readHistory().length, 1);
  page.recordHistory({ ...pick, key: "c", target: 30 }, 27, "loss");
  page.recordHistory({ ...pick, key: "d", side: "under" }, 27, "loss");
  page.recordHistory({ ...pick, key: "e", eventId: "e2" }, 27, "win");
  const history = page.readHistory();
  assert.equal(history.length, 4);
  assert.deepEqual(plain(history.map(item => [item.eventId, item.target, item.side || "over", item.result])),
    [["e2", 25, "over", "win"], ["e1", 25, "under", "loss"], ["e1", 30, "over", "loss"], ["e1", 25, "over", "win"]]);
});

test("results saved before history kept the game id still count once", () => {
  const pick = { name: "Test Player", sport: "basketball_nba", eventId: "e1", stat: "PTS", target: 25, home: "Boston Celtics", away: "New York Knicks", date: "2025-01-15T00:30:00Z" };
  const saved = at => JSON.stringify([{ name: "Test Player", stat: "PTS", target: 25, final: 27, result: "win", game: "New York Knicks @ Boston Celtics", at }]);
  storage.set("courtside.history.v1", saved("2025-01-15T02:45:00Z"));
  page.recordHistory(pick, 27, "win");
  assert.equal(page.readHistory().length, 1);
  // The same teams met on another day.
  storage.set("courtside.history.v1", saved("2025-01-10T02:45:00Z"));
  page.recordHistory(pick, 27, "win");
  assert.equal(page.readHistory().length, 2);
});

test("a play sounds once when several copies of the pick pop for it", () => {
  timers.length = 0;
  sounds.length = 0;
  page.playOnce("pop|e1|Test Player|PTS|22", false);
  page.playOnce("pop|e1|Test Player|PTS|22", true);
  page.playOnce("pop|e1|Test Player|PTS|22", false);
  assert.equal(timers.length, 1);
  timers.splice(0).forEach(run => run());
  assert.deepEqual(sounds, ["cash"]);
  // The next poll seeing the same play stays quiet; a new play sounds again.
  page.playOnce("pop|e1|Test Player|PTS|22", false);
  assert.equal(timers.length, 0);
  page.playOnce("pop|e1|Test Player|PTS|24", false);
  timers.splice(0).forEach(run => run());
  assert.deepEqual(sounds, ["cash", "score"]);
});

test("phone alerts from copies of a pick are sent once", async () => {
  const { uniqueMessages } = await import(pathToFileURL(join(__dirname, "push.mjs")).href);
  const foul = { title: "Foul", body: "Test Player committed a foul (3 PF).", tag: "foul-a" };
  const lowHit = { title: "🎉 Target hit", body: "Test Player reached 20 points!", tag: "hit-a" };
  const highHit = { title: "🎉 Target hit", body: "Test Player reached 30 points!", tag: "hit-b" };
  assert.deepEqual(uniqueMessages([foul, { ...foul, tag: "foul-b" }, lowHit, { ...lowHit, tag: "hit-c" }, highHit]), [foul, lowHit, highHit]);
});

test("the server forgets a pick's alert state once its game window has passed", async () => {
  const { forgetFinishedPicks } = await import(pathToFileURL(join(__dirname, "push.mjs")).href);
  const now = Date.parse("2025-01-15T12:00:00Z");
  const userState = new Map([
    ["t:finished", { hit: true, until: now - 1 }],
    ["t:live", { hit: false, until: now + 60_000 }],
    ["f:followed", { found: true }]
  ]);
  forgetFinishedPicks(userState, now);
  assert.deepEqual([...userState.keys()], ["t:live", "f:followed"]);
});

const bestLeg = (player, market, line) =>
  ({ player, market, line, eventId: "e1", home: "Boston Celtics", away: "New York Knicks", start: "2025-01-15T00:30:00Z" });
const brunson = bestLeg("Jalen Brunson", "player_points", 24.5);
const tatum = bestLeg("Jayson Tatum", "player_rebounds", 8.5);
const hart = bestLeg("Josh Hart", "player_assists", 6.5);
const draftkings = { sport: "basketball_nba", book: "draftkings" };
const openAtBook = (legs, whole, data = draftkings) => page.trackBestParlayPicks(legs, data, whole);
const ticketLegs = parlay => plain(context.trackers.filter(item => item.parlay === parlay.id).map(item => [item.name, item.stat, item.target]));
const clockTime = () => new Date(clock).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
const noParlays = () => {
  context.parlays = [];
  context.trackers = [];
  trackerSnapshots.clear();
};
// Lends the page extra globals for one test, then puts the originals back.
function withGlobals(globals, run) {
  const saved = Object.keys(globals).map(key => [key, Object.hasOwn(context, key), context[key]]);
  Object.assign(context, globals);
  try {
    run();
  } finally {
    for (const [key, had, value] of saved) {
      if (had) context[key] = value;
      else delete context[key];
    }
  }
}

test("Add to tracker tracks the parlay once, set to that sportsbook", () => {
  noParlays();
  const first = openAtBook([brunson, tatum], true);
  assert.equal(first.created, true);
  assert.equal(first.added.length, 2);
  assert.deepEqual(plain(first.parlay), { id: first.parlay.id, name: "Best parlay · DraftKings", sportsbook: "draftkings", ticketAt: clock });
  assert.deepEqual(ticketLegs(first.parlay), [["Jalen Brunson", "PTS", 25], ["Jayson Tatum", "REB", 9]]);

  // Adding it again changes nothing, even after a line moved.
  const again = openAtBook([{ ...brunson, line: 25.5 }, tatum], true);
  assert.equal(again.parlay, first.parlay);
  assert.equal(again.created, false);
  assert.equal(again.added.length, 0);
  assert.equal(context.parlays.length, 1);
  assert.deepEqual(ticketLegs(first.parlay), [["Jalen Brunson", "PTS", 25], ["Jayson Tatum", "REB", 9]]);

  // Legs the tracker can't follow are skipped, so a parlay of only those isn't tracked.
  assert.equal(openAtBook([bestLeg("Jalen Brunson", "player_threes", 2.5)], true), null);
  assert.equal(openAtBook([brunson], true, { sport: "soccer_epl", book: "draftkings" }), null);
  assert.equal(openAtBook([brunson], true, { sport: "basketball_nba", book: "" }), null);
  assert.equal(context.parlays.length, 1);
});

test("tennis parlay winner and total legs are saved with their actual match details and prices", () => {
  noParlays();
  const marketMap = { ...context.marketToTrackerStatBySport,
    tennis_atp_open: { match_winner: "TWIN", totals: "TGAMES" } };
  const legs = [
    { sport: "tennis_atp_open", eventId: "tennis-a", player: "Player A", market: "match_winner",
      line: 0.5, side: "over", price: 1.8, home: "Player A", away: "Player B", start: "2025-01-15T03:00:00Z" },
    { sport: "tennis_atp_open", eventId: "tennis-b", player: "Player C vs Player D", market: "totals",
      line: 22.5, side: "under", price: 1.9, home: "Player C", away: "Player D", start: "2025-01-15T04:00:00Z" }
  ];
  withGlobals({ marketToTrackerStatBySport: marketMap }, () => {
    const result = openAtBook(legs, true, { sport: "tennis_atp_open", book: "draftkings" });
    assert.equal(result.added.length, 2);
    const saved = context.trackers.filter(item => item.parlay === result.parlay.id);
    assert.deepEqual(plain(saved.map(item => [item.stat, item.target, item.side || "over", item.home, item.away, item.odds.price])), [
      ["TWIN", 1, "over", "Player A", "Player B", 1.8],
      ["TGAMES", 23, "under", "Player C", "Player D", 1.9]
    ]);
  });
  noParlays();
});

test("Add to tracker puts the whole parlay in the tracker and opens the tracker on it, never the sportsbook", () => {
  noParlays();
  const calls = [];
  const initialized = new Set();
  const collapsed = new Set(["parlay:other"]);
  const account = { ...context.window, wiselyPremium: true, wiselyUser: { uid: "u1" }, location: { assign: url => calls.push(["go", url]) } };
  withGlobals({
    window: account,
    bestParlayState: { shown: { legs: [brunson, tatum], data: draftkings } },
    trackerPanelOpen: false,
    parlayView: "singles",
    collapsedTrackerWindows: collapsed,
    initializeCollapsedParlays: () => context.parlays.forEach(parlay => {
      if (!initialized.has(parlay.id)) collapsed.add(`parlay:${parlay.id}`);
      initialized.add(parlay.id);
    }),
    saveParlayView: () => calls.push(["save view", context.parlayView]),
    setTrackerPanelOpen: open => {
      context.trackerPanelOpen = open;
      calls.push(["panel", open]);
    },
    renderTrackers: () => calls.push(["render"]),
    startParlayReview: (parlay, keys) => calls.push(["review", parlay.id, keys.length]),
    showTrackedToast: ({ created, added }, whole, opened) => calls.push(["toast", created, added.length, whole, opened]),
    trackerPanel: { querySelector: selector => ({ scrollIntoView: ({ block }) => calls.push(["scroll", selector, block]) }) }
  }, () => {
    page.addBestParlayToTracker();
    assert.equal(context.parlays.length, 1);
    const [parlay] = context.parlays;
    const key = `parlay:${parlay.id}`;
    const scroll = ["scroll", `[data-window-key="${key}"]`, "nearest"];
    assert.equal(parlay.sportsbook, "draftkings");
    assert.deepEqual(ticketLegs(parlay), [["Jalen Brunson", "PTS", 25], ["Jayson Tatum", "REB", 9]]);
    // The tracker opens on the new parlay, expanded, switched from "Single picks only" to it. Undo would close it again.
    assert.equal(context.trackerPanelOpen, true);
    assert.equal(collapsed.has(key), false);
    assert.equal(collapsed.has("parlay:other"), true);
    assert.equal(context.parlayView, parlay.id);
    assert.deepEqual(calls.filter(([kind]) => kind === "save view"), [["save view", parlay.id]]);
    // Both new picks go to the expert review before the tracker opens on them.
    assert.deepEqual(calls.filter(([kind]) => kind === "review"), [["review", parlay.id, 2]]);
    assert.deepEqual(calls.slice(-2), [scroll, ["toast", true, 2, true, true]]);
    assert.equal(calls.some(([kind]) => kind === "go"), false);

    // Pressing it again only shows the parlay; nothing is added twice.
    calls.length = 0;
    collapsed.add(key);
    page.addBestParlayToTracker();
    assert.equal(context.parlays.length, 1);
    assert.equal(context.trackers.length, 2);
    assert.equal(collapsed.has(key), false);
    assert.deepEqual(calls, [["render"], scroll, ["toast", false, 0, true, false]]);

    // "Show everything" already includes it, and a closed tracker opens.
    calls.length = 0;
    context.parlayView = "all";
    context.trackerPanelOpen = false;
    page.addBestParlayToTracker();
    assert.equal(context.parlayView, "all");
    assert.deepEqual(calls, [["panel", true], scroll, ["toast", false, 0, true, true]]);

    // Lapsed members are sent to subscribe and guests to sign up; nothing is tracked.
    noParlays();
    calls.length = 0;
    account.wiselyPremium = false;
    page.addBestParlayToTracker();
    account.wiselyUser = undefined;
    page.addBestParlayToTracker();
    assert.deepEqual(calls, [["go", "/subscribe"], ["go", "/login#signup"]]);
    assert.equal(context.parlays.length, 0);

    calls.length = 0;
    account.wiselyPremium = true;
    context.bestParlayState.shown = null;
    page.addBestParlayToTracker();
    assert.deepEqual(calls, []);
  });
  const button = html.match(/<button type="button" id="bp-track" class="bp-track">[\s\S]*?<\/button>/)?.[0] || "";
  assert.match(button, /Add to tracker/);
  assert.doesNotMatch(button, /href|target=/);
  assert.doesNotMatch(html, /id="bp-open"/);
  assert.ok(html.includes('bpTrackButton.addEventListener("click", addBestParlayToTracker);'));
  assert.doesNotMatch(slice("    function addBestParlayToTracker(", "    const pendingParlayAlertKey ="), /window\.open|\.href\b/);
});

test("the Add to tracker button shows when the parlay is tracked, locked or only partly trackable", () => {
  noParlays();
  runInNewContext(slice("    // Marks the Add to tracker button", "    async function copyBestParlay("), context);
  const classes = new Set();
  const button = { disabled: false, title: "", classList: { toggle: (name, on) => on ? classes.add(name) : classes.delete(name) } };
  const label = { textContent: "Add to tracker" };
  const account = { ...context.window, wiselyPremium: true, wiselyUser: { uid: "u1" } };
  const state = { shown: { legs: [brunson, tatum], data: draftkings } };
  const threes = bestLeg("Jalen Brunson", "player_threes", 2.5);
  const read = () => [label.textContent, [...classes].join(" "), button.disabled, button.title];
  withGlobals({ window: account, bestParlayState: state, bpDetails: { querySelectorAll: () => [] }, bpTrackButton: button, bpTrackLabel: label }, () => {
    context.syncBestParlayTracked();
    assert.deepEqual(read(), ["Add to tracker", "", false, "Adds all 2 picks to your Live tracker as one DraftKings parlay, so you can follow them live"]);
    openAtBook([brunson, tatum], true);
    context.syncBestParlayTracked();
    assert.deepEqual(read(), ["In your tracker", "is-tracked", false, "This parlay is in your Live tracker, set to DraftKings. Click to show it."]);

    state.shown = { legs: [hart, threes], data: draftkings };
    context.syncBestParlayTracked();
    assert.deepEqual(read(), ["Add 1 of 2 to tracker", "", false, "Adds 1 of 2 picks to your Live tracker as one DraftKings parlay, so you can follow it live"]);
    state.shown = { legs: [threes], data: draftkings };
    context.syncBestParlayTracked();
    assert.deepEqual(read(), ["Add to tracker", "", true, "The tracker can't follow these picks yet"]);

    // Tracking is for members. Others see a lock, never a tracked parlay, and can press it to subscribe or sign up.
    state.shown = { legs: [brunson, tatum], data: draftkings };
    account.wiselyPremium = false;
    context.syncBestParlayTracked();
    assert.deepEqual(read(), ["🔒 Add to tracker", "is-locked", false, "Subscribe to follow this parlay live in your tracker"]);
    account.wiselyUser = undefined;
    context.syncBestParlayTracked();
    assert.equal(button.title, "Create a free account to follow this parlay live in your tracker");
  });
});

function fakeLegLink(dataset) {
  const attributes = new Map([["href", dataset.href]]);
  const classes = new Set();
  return {
    dataset, textContent: "", title: "", classes,
    classList: { toggle: (name, on) => on ? classes.add(name) : classes.delete(name) },
    getAttribute: name => attributes.get(name) ?? null,
    setAttribute: (name, value) => attributes.set(name, String(value)),
    removeAttribute: name => attributes.delete(name),
    get href() { return attributes.get("href") ?? ""; },
    set href(value) { attributes.set("href", value); }
  };
}

test("while the expert review runs the suggestion's sportsbook links stay off, then open the reviewed lines", () => {
  noParlays();
  runInNewContext(slice("    // Marks the Add to tracker button", "    async function copyBestParlay("), context);
  const classes = new Set();
  const button = { disabled: false, title: "", classList: { toggle: (name, on) => on ? classes.add(name) : classes.delete(name) } };
  const label = { textContent: "" };
  const banner = { dataset: {}, hidden: true, title: "", children: [], classList: { toggle: noop }, replaceChildren(...kids) { this.children = kids; } };
  const [first, second] = page.bestParlayPicks([brunson, tatum], "basketball_nba");
  const links = [
    fakeLegLink({ player: "Jalen Brunson", identity: first.identity, href: "https://sportsbook.draftkings.com/event/1", direct: "" }),
    fakeLegLink({ player: "Jayson Tatum", identity: second.identity, href: "https://sportsbook.draftkings.com/slip/2", direct: "true" })
  ];
  const account = { ...context.window, wiselyPremium: true, wiselyUser: { uid: "u1" } };
  const sportsbookSelectionIdentity = runInNewContext(
    slice("    function sportsbookSelectionIdentity(", "    // Sportsbooks only hand out a betslip link per pick.") +
      "; sportsbookSelectionIdentity", { URL });
  const node = (tag, className = "", text = "") => ({ tag, className, textContent: text, dataset: {}, children: [], setAttribute: noop,
    append(...items) { this.children.push(...items); } });
  withGlobals({
    window: account, bestParlayState: { shown: { legs: [brunson, tatum], data: draftkings } }, bpDetails: { querySelectorAll: () => links },
    bpTrackButton: button, bpTrackLabel: label, bpReview: banner, element: node, resolveBookLink: link => link, sportsbookSelectionIdentity
  }, () => {
    // Not tracked yet: the links open the sportsbook as usual.
    context.syncBestParlayTracked();
    assert.equal(label.textContent, "Add to tracker");
    assert.deepEqual(links.map(link => [link.getAttribute("href"), link.getAttribute("aria-disabled"), link.textContent]), [
      ["https://sportsbook.draftkings.com/event/1", null, "Find ↗"], ["https://sportsbook.draftkings.com/slip/2", null, "Add ↗"]
    ]);
    assert.equal(banner.hidden, true);

    const { parlay } = openAtBook([brunson, tatum], true);
    parlay.review = { status: "running", startedAt: clock, book: "draftkings", from: {} };
    context.syncBestParlayTracked();
    assert.equal(label.textContent, "Expert review…");
    assert.deepEqual([...classes], ["is-reviewing"]);
    assert.match(button.title, /DraftKings links turn on when it's done/);
    assert.deepEqual(links.map(link => [link.getAttribute("href"), link.getAttribute("aria-disabled"), link.textContent]), [
      [null, "true", "Reviewing…"], [null, "true", "Reviewing…"]
    ]);
    assert.equal(banner.hidden, false);
    assert.equal(banner.children[1].textContent, "Expert review in progress");

    // Done: Brunson moved from 25+ to 23+ and links straight to that line; Tatum kept his pick and link.
    const moved = context.trackers.find(item => item.name === "Jalen Brunson");
    moved.target = 23;
    moved.review = { parlay: parlay.id, status: "updated", from: 25, to: 23, link: "https://sportsbook.draftkings.com/?outcomes=23",
      estimate: 0.79, fromEstimate: 0.62, current: 18, projected: 25.7,
      basis: { source: "live-blend", books: 2 }, notes: [{ text: "Close game with 6 minutes left." }] };
    parlay.review = { status: "done", at: clock, book: "draftkings", changed: 1, out: 0, unread: 0, reviewed: 2 };
    context.syncBestParlayTracked();
    assert.equal(label.textContent, "Reviewed · in your tracker");
    assert.deepEqual([...classes], ["is-tracked"]);
    assert.deepEqual(links.map(link => [link.getAttribute("href"), link.getAttribute("aria-disabled"), link.textContent]), [
      ["https://sportsbook.draftkings.com/?outcomes=23", null, "✓ Added"], ["https://sportsbook.draftkings.com/slip/2", null, "✓ Added"]
    ]);
    assert.match(links[0].title, /moved Jalen Brunson to Over 22\.5/);
    assert.equal(banner.children[0].textContent, "✓ Expert review done: 1 target updated. The DraftKings links use the reviewed lines.");
    assert.match(banner.children[1].children[0].children[0].textContent, /Jalen Brunson PTS: 25\+ → 23\+ · estimated 79% \(was 62%\)/);
    const reasons = banner.children[1].children[0].children[1].children.map(item => item.textContent);
    assert.ok(reasons.includes("Estimate blends a live box-score model with prices from 2 sportsbooks."));
    assert.ok(reasons.includes("18 PTS recorded; model projects about 25.7 total."));
    assert.ok(reasons.includes("The final target needs 5 more PTS."));
    assert.ok(reasons.includes("Close game with 6 minutes left."));
    assert.match(banner.children[2].textContent, /Original suggestion shown above/);

    // Without a direct link for the new line, the leg finds the game again.
    moved.review.link = "";
    banner.dataset.key = "";
    context.syncBestParlayTracked();
    assert.deepEqual([links[0].getAttribute("href"), links[0].textContent], ["https://sportsbook.draftkings.com/event/1", "✓ Tracking"]);
    links[0].dataset.direct = "true";
    links[0].dataset.href = "https://sportsbook.draftkings.com/?outcomes=old";
    context.syncBestParlayTracked();
    assert.equal(links[0].getAttribute("href"), null);
    moved.target = 21;
    context.syncBestParlayTracked();
    assert.match(banner.children[1].textContent, /Details are unavailable/);
  });
});

test("the expert review moves the new picks to likelier targets, then turns the sportsbook back on", async () => {
  let now = Date.parse("2025-01-15T01:00:00Z");
  class Clock extends Date { static now() { return now; } }
  const settle = () => new Promise(resolve => setImmediate(resolve));
  let answer;
  const posts = [], toasts = [], forgotten = [], timers = [];
  const node = (tag, className = "", text = "") => ({
    tag, className, textContent: text, children: [], attributes: {}, dataset: {}, listeners: {}, disabled: false, value: "",
    append(...kids) { this.children.push(...kids); },
    setAttribute(name, value) { this.attributes[name] = String(value); },
    addEventListener(type, listener) { this.listeners[type] = listener; },
    get firstChild() { return this.children[0]; },
    get lastChild() { return this.children[this.children.length - 1]; }
  });
  const parlay = { id: "p1", name: "Best parlay · DraftKings", sportsbook: "draftkings" };
  const earlier = { key: "k0", name: "Josh Hart", parlay: "p1", sport: "basketball_nba", eventId: "e1", stat: "AST", target: 5, side: "over" };
  const scorer = { key: "k1", name: "Jalen Brunson", parlay: "p1", sport: "basketball_nba", eventId: "e1", stat: "PTS", target: 26, side: "over",
    requestedTarget: 26, bookLine: { book: "draftkings", line: 25.5 }, odds: { book: "draftkings", target: 26, price: 2.1 } };
  const rebounder = { key: "k2", name: "Jayson Tatum", parlay: "p1", sport: "basketball_nba", eventId: "e1", stat: "REB", target: 9, side: "under" };
  const c = {
    Date: Clock, parlays: [parlay], trackers: [earlier, scorer, rebounder],
    trackerSnapshots: new Map(), suggestionSeenAt: new Map(), settings: { parlayBook: "" },
    trackerStats: context.trackerStats, marketToTrackerStatBySport: context.marketToTrackerStatBySport,
    trackerSide: page.trackerSide, isUnderPick: page.isUnderPick, pickLine: target => target - 0.5, pickGoal: page.pickGoal,
    countText: (count, one, many = `${one}s`) => `${count} ${count === 1 ? one : many}`,
    sportsbookTitle: context.sportsbookTitle, sportsbooks: [], sportsbookTitles: new Map([["draftkings", "DraftKings"]]),
    Option: function Option(text, value) { this.text = text; this.value = value; },
    element: node, setParlaySportsbook: noop, resolveParlayBook: () => assert.fail("the sportsbook isn't read during the review"),
    saveTrackers: noop, saveParlays: noop, renderTrackers: noop, removeTracker: noop,
    forgetSuggestions: tracker => forgotten.push(tracker.key),
    safeLink: value => /^https:\/\//.test(value) ? value : "",
    showActionToast: (text, kind) => toasts.push([text, kind]),
    postJson: (path, payload, timeout) => {
      posts.push(plain([path, payload, timeout]));
      return new Promise(resolve => { answer = resolve; });
    },
    window: { wiselyPremium: true, setTimeout: (callback, ms) => timers.push([callback, ms]), clearTimeout: noop },
    document: { querySelectorAll: () => [] }
  };
  runInNewContext(slice("    function trackerMarket(", '    // "Over X.5" wins') +
    slice("    // Expert review: right after a suggested parlay", "    function createParlayBookTools(") +
    slice("    function createParlayBookTools(", "    function dismissBookInfo("), c);

  assert.equal(c.startParlayReview(parlay, ["k1", "k2"]), true);
  assert.deepEqual(plain(parlay.review), { status: "running", startedAt: now, book: "draftkings", from: { k1: 26, k2: 9 } });
  // Until it's done the sportsbook can't be opened or changed, and the review box takes the sportsbook box's place.
  const tools = c.createParlayBookTools(parlay, c.trackers);
  const [select, open] = tools.controls;
  assert.deepEqual([select.disabled, select.value, open.attributes["aria-disabled"], open.href], [true, "draftkings", "true", undefined]);
  assert.equal(tools.status.children[0].children[1], "Expert review in progress");
  await settle();
  assert.deepEqual(posts, [["/api/parlay-review", { book: "draftkings", legs: [
    { sport: "basketball_nba", eventId: "e1", player: "Jalen Brunson", market: "player_points", side: "over", line: 25.5 },
    { sport: "basketball_nba", eventId: "e1", player: "Jayson Tatum", market: "player_rebounds", side: "under", line: 8.5 }
  ] }, 25_000]]);

  now += 5000;
  answer({ book: "draftkings", legs: [
    { eventId: "e1", status: "updated", side: "over", line: 23.5, target: 24, price: 1.45, link: "https://sportsbook.draftkings.com/slip/24",
      from: { line: 25.5, estimate: 0.62 }, estimate: 0.79, current: 18, projected: 25.7, basis: { source: "live-blend", books: 2 },
      notes: [{ tone: "good", text: "Moved to Over 23.5: about 79% to hit" }, { tone: "good", text: "Close game: starters stay on the floor" }, { tone: "loud", text: "x".repeat(300) }] },
    { eventId: "e1", status: "kept", side: "under", line: 8.5, target: 9, price: 1.8, link: "javascript:alert(1)", estimate: 0.81,
      notes: [{ tone: "good", text: "Under 8.5 already rates about 81% — kept" }] }
  ] });
  await c.runParlayReview("p1");
  assert.deepEqual([scorer.target, scorer.requestedTarget, scorer.bookLine], [24, undefined, undefined]);
  assert.deepEqual(plain(scorer.odds), { book: "draftkings", target: 24, price: 1.45 });
  const { competition, competitionRun, ...scorerReview } = scorer.review;
  assert.deepEqual(plain(competition), { status: "unavailable", text: "Competition information is unavailable." });
  assert.equal(competitionRun, parlay.review.competitionRun);
  assert.deepEqual(plain(scorerReview), { parlay: "p1", status: "updated", from: 26, to: 24, fromEstimate: 0.62, estimate: 0.79,
    link: "https://sportsbook.draftkings.com/slip/24", current: 18, projected: 25.7, basis: { source: "live-blend", books: 2 }, notes: [
      { tone: "good", text: "Moved to Over 23.5: about 79% to hit" }, { tone: "good", text: "Close game: starters stay on the floor" },
      { tone: "neutral", text: "x".repeat(200) }] });
  assert.deepEqual([rebounder.target, rebounder.review.link], [9, ""]);
  assert.deepEqual(plain(rebounder.odds), { book: "draftkings", target: 9, price: 1.8 });
  assert.equal(earlier.review, undefined, "picks already in the parlay are left alone");
  assert.deepEqual(forgotten, ["k1"]);
  const { competitionRun: run, competitionStartedAt, ...parlayReview } = parlay.review;
  assert.equal(run, competitionRun);
  assert.equal(competitionStartedAt, now - 5000);
  assert.deepEqual(plain(parlayReview), { status: "done", at: now, book: "draftkings", changed: 1, out: 0, unread: 0, reviewed: 2 });
  assert.equal(c.parlayReviewRunning(parlay), false);
  assert.deepEqual(toasts, [["Expert review done for Best parlay · DraftKings: 1 target updated. DraftKings is ready.", "kind-tracked"]]);

  const summary = c.createParlayReviewSummary(parlay, c.trackers);
  assert.equal(summary.children[1].textContent, "✓ Expert review done · 1 target updated");
  const [movedRow, keptRow] = summary.children[2].children;
  assert.equal(movedRow.children[0].children[0].textContent, "↻ Jalen Brunson PTS: 26+ → 24+ · about 79%, up from 62%");
  assert.deepEqual(movedRow.children[1].children.map(item => item.textContent),
    ["Estimate blends a live box-score model with prices from 2 sportsbooks.", "18 PTS recorded; model projects about 25.7 total.", "The final target needs 6 more PTS.",
      "Close game: starters stay on the floor", "x".repeat(200), "Workload competition — unavailable: Competition information is unavailable."]);
  assert.equal(keptRow.children[0].children[0].textContent, "✓ Jayson Tatum Under 8.5 REB: kept · about 81%");
  assert.equal(keptRow.children[1].children[0].textContent, "Workload competition — unavailable: Competition information is unavailable.");
  assert.equal(c.parlayReviewNote(scorer).textContent, "Expert review: 26+ → 24+ · about 79% to hit, up from 62%");
  assert.equal(c.parlayReviewNote(rebounder), null);
  rebounder.review.current = 5;
  assert.ok(c.parlayReviewReasons(rebounder).includes("The final Under must stay below 9 REB."));

  // A pick the user changed meanwhile is left alone, and after a switch to another sportsbook no line moves.
  c.startParlayReview(parlay, ["k1", "k2"]);
  await settle();
  scorer.target = 22;
  parlay.sportsbook = "fanduel";
  now += 5000;
  answer({ legs: [
    { eventId: "e1", status: "updated", target: 20, price: 1.3, notes: [] },
    { eventId: "e1", status: "updated", target: 10, price: 1.5, link: "https://sportsbook.draftkings.com/slip/10", notes: [] }
  ] });
  await c.runParlayReview("p1");
  assert.deepEqual([scorer.target, scorer.review.from, rebounder.target, rebounder.review.link], [22, 26, 9, ""]);
  assert.deepEqual(plain(rebounder.odds), { book: "draftkings", target: 9, price: 1.8 });
  assert.deepEqual(forgotten, ["k1"]);
  assert.deepEqual([parlay.review.changed, parlay.review.reviewed], [0, 1]);

  // A failed review changes nothing, says so, and offers to run it again; the sportsbook turns on either way.
  const releaseWait = () => {
    const index = timers.findIndex(([, ms]) => ms > 4000);
    assert.ok(index >= 0, "the review stays up for its minimum time");
    timers.splice(index, 1)[0][0]();
  };
  parlay.sportsbook = "draftkings";
  c.postJson = async () => { throw new Error("Sportsbook prices are unavailable right now."); };
  c.startParlayReview(parlay, ["k2"]);
  await settle();
  releaseWait();
  await c.runParlayReview("p1");
  assert.deepEqual(plain(parlay.review), { status: "failed", at: now, book: "draftkings", error: "Sportsbook prices are unavailable right now." });
  assert.deepEqual(toasts.at(-1), ["Expert review didn't finish for Best parlay · DraftKings: Sportsbook prices are unavailable right now. Your picks are unchanged and DraftKings is ready.", "kind-removed"]);
  const failed = c.createParlayReviewSummary(parlay, c.trackers);
  assert.equal(failed.children[1].textContent, "Expert review didn't finish");
  const retry = failed.children[3];
  assert.equal(retry.textContent, "Review again");
  retry.listeners.click();
  assert.deepEqual(Object.keys(parlay.review.from), ["k0", "k1", "k2"]);
  await settle();
  releaseWait();
  await c.runParlayReview("p1");
  assert.equal(parlay.review.status, "failed");

  // A review left running when the page closed is picked up on the next render, or closed when it's too old.
  parlay.review = { status: "running", startedAt: now - 11 * 60_000, book: "draftkings", from: { k2: 9 } };
  posts.length = 0;
  c.createParlayBookTools(parlay, c.trackers);
  await c.runParlayReview("p1");
  assert.deepEqual(posts, []);
  assert.deepEqual([parlay.review.status, parlay.review.error], ["failed", "The review was interrupted."]);
});

function competitionReviewHarness() {
  let now = Date.parse("2025-01-15T01:00:00Z");
  class Clock extends Date { static now() { return now; } }
  const node = (tag, className = "", text = "") => ({
    tag, className, textContent: text, children: [], attributes: {}, listeners: {},
    append(...children) { this.children.push(...children); },
    setAttribute(name, value) { this.attributes[name] = String(value); },
    addEventListener(type, listener) { this.listeners[type] = listener; }
  });
  const parlay = { id: "p", name: "Test parlay", sportsbook: "draftkings" };
  const leg = { key: "k", name: "Player", parlay: "p", eventId: "e", stat: "PTS",
    target: 20, odds: { book: "draftkings", target: 20, price: 2 } };
  const removed = [];
  const c = {
    Date: Clock, parlays: [parlay], trackers: [leg], trackerStats: context.trackerStats,
    element: node, trackerSnapshots: new Map(),
    pickGoal: tracker => `${tracker.target}+`,
    countText: (count, one) => `${count} ${one}${count === 1 ? "" : "s"}`,
    sportsbookTitle: context.sportsbookTitle, safeLink: () => "", forgetSuggestions: noop,
    saveTrackers: noop, saveParlays: noop, renderTrackers: noop, showActionToast: noop,
    removeTracker: key => { removed.push(key); c.trackers = c.trackers.filter(item => item.key !== key); }
  };
  runInNewContext(slice("    // Expert review: right after a suggested parlay", "    function createParlayBookTools("), c);
  const start = () => {
    parlay.review = { status: "running", startedAt: now, book: parlay.sportsbook, from: { k: leg.target } };
    return now;
  };
  const finish = (started, competition, overrides = {}) => c.finishParlayReview("p", started, ["k"], {
    legs: [{ eventId: "e", status: "kept", target: 20, notes: [], competition, ...overrides }]
  }, "");
  const row = () => c.createParlayReviewSummary(parlay, c.trackers).children[2].children[0];
  return { c, parlay, leg, removed, start, finish, row, advance: ms => { now += ms; } };
}

test("competition risk adds a warning and a user-controlled Remove without changing the pick", () => {
  const h = competitionReviewHarness();
  const started = h.start();
  h.finish(started, { status: "risk", text: "Teammate workload rose recently." });
  assert.equal(h.leg.target, 20);
  assert.deepEqual(h.leg.odds, { book: "draftkings", target: 20, price: 2 });
  assert.deepEqual(h.removed, []);
  const item = h.row();
  assert.equal(item.children[1].children[0].textContent, "⚠ Workload competition: Teammate workload rose recently.");
  assert.equal(item.children[1].children[0].className, "is-warn");
  const remove = item.children[0].children[1];
  assert.equal(remove.textContent, "Remove");
  assert.equal(remove.attributes["aria-label"], "Remove Player PTS from Test parlay");
  remove.listeners.click();
  assert.deepEqual(h.removed, ["k"]);
  assert.equal(h.c.trackers.length, 0);
});

test("competition text is rendered as text and does not duplicate an existing Remove button", () => {
  const h = competitionReviewHarness();
  h.finish(h.start(), { status: "risk", text: "<img src=x onerror=alert(1)>" }, { status: "out" });
  const item = h.row();
  assert.equal(item.children[0].children.length, 2);
  assert.equal(item.children[1].children[0].textContent, "⚠ Workload competition: <img src=x onerror=alert(1)>");
});

test("partial workload history is shown without a safety or removal claim", () => {
  const h = competitionReviewHarness();
  h.finish(h.start(), { status: "limited", text: "Historical only: five paired games; availability is unverified." });
  const item = h.row();
  assert.equal(item.children[1].children[0].textContent,
    "Workload competition — partial: Historical only: five paired games; availability is unverified.");
  assert.equal(item.children[0].children.length, 1);
  assert.deepEqual(h.removed, []);
});

test("clear is explicit; missing, blank, malformed and unknown competition is unavailable", () => {
  for (const value of [undefined, null, {}, [], "clear", { status: "clear", text: "" },
    { status: "clear", text: 10 }, { status: "maybe", text: "clear" }, { status: "risk", text: "  " }]) {
    const h = competitionReviewHarness();
    h.finish(h.start(), value);
    const item = h.row();
    assert.match(item.children[1].children[0].textContent, /competition — unavailable/i);
    assert.doesNotMatch(item.children[1].children[0].textContent, /\bclear\b/i);
    assert.equal(item.children[0].children.length, 1);
    assert.equal(h.leg.review.competition.status, "unavailable");
  }
  for (const [status, text] of [["clear", "No observed shift."], ["unavailable", "Not enough data."]]) {
    const h = competitionReviewHarness();
    h.finish(h.start(), { status, text });
    const item = h.row();
    assert.equal(item.children[1].children[0].textContent, `Workload competition — ${status}: ${text}`);
    assert.equal(item.children[0].children.length, 1);
  }
});

test("stale, moved or replaced reviews cannot apply or reuse a competition warning", () => {
  const risk = { status: "risk", text: "Observed shift." };
  for (const mutation of ["changed", "moved", "removed", "event", "superseded"]) {
    const h = competitionReviewHarness();
    const started = h.start();
    if (mutation === "changed") h.leg.target = 21;
    if (mutation === "moved") h.leg.parlay = "other";
    if (mutation === "removed") h.c.trackers = [];
    if (mutation === "event") h.leg.eventId = "different";
    if (mutation === "superseded") h.parlay.review.startedAt++;
    h.finish(started, risk);
    assert.equal(h.leg.review, undefined, mutation);
    assert.equal(h.removed.length, 0, mutation);
  }
  const h = competitionReviewHarness();
  h.finish(h.start(), risk);
  const staleButton = h.row().children[0].children[1];
  h.leg.target = 21;
  staleButton.listeners.click();
  assert.deepEqual(h.removed, []);
  assert.match(h.row().children[1].children[0].textContent, /unavailable/i);
  h.leg.target = 20;
  h.advance(10 * 60_000);
  assert.match(h.row().children[1].children[0].textContent, /unavailable/i);
  staleButton.listeners.click();
  assert.deepEqual(h.removed, []);

  const dismissed = competitionReviewHarness();
  dismissed.finish(dismissed.start(), risk);
  const hiddenButton = dismissed.row().children[0].children[1];
  dismissed.parlay.review.dismissed = true;
  hiddenButton.listeners.click();
  assert.deepEqual(dismissed.removed, []);

  const partial = competitionReviewHarness();
  partial.finish(partial.start(), risk);
  const old = partial.leg.review;
  const next = { ...partial.leg, key: "k2", name: "Other", review: undefined };
  partial.c.trackers.push(next);
  partial.parlay.review = { status: "running", startedAt: Date.parse("2025-01-15T01:00:00Z"), book: "draftkings", from: { k2: 20 } };
  partial.c.finishParlayReview("p", partial.parlay.review.startedAt, ["k2"],
    { legs: [{ eventId: "e", status: "kept", target: 20, competition: { status: "clear", text: "No shift." } }] }, "");
  assert.equal(partial.leg.review, old);
  assert.match(partial.row().children[1].children[0].textContent, /unavailable/i);
  assert.match(partial.c.createParlayReviewSummary(partial.parlay, partial.c.trackers).children[2].children[1].children[1].children[0].textContent, /clear/i);
});

test("a sportsbook change or an overlong review cannot present competition as current", () => {
  const risk = { status: "risk", text: "Observed shift." };
  const changedBook = competitionReviewHarness();
  const started = changedBook.start();
  changedBook.parlay.sportsbook = "fanduel";
  changedBook.finish(started, risk);
  assert.match(changedBook.row().children[1].children[0].textContent, /unavailable/i);
  assert.equal(changedBook.row().children[0].children.length, 1);
  const slow = competitionReviewHarness();
  const start = slow.start();
  slow.advance(10 * 60_000 + 1);
  slow.finish(start, risk);
  assert.match(slow.row().children[1].children[0].textContent, /unavailable/i);
});

test("the Expert review button reviews a parlay built by hand at its sportsbook, the one it last had, or the Best parlay one", async () => {
  let now = Date.parse("2025-01-15T01:00:00Z");
  class Clock extends Date { static now() { return now; } }
  const settle = () => new Promise(resolve => setImmediate(resolve));
  let answer;
  let renders = 0;
  let focused = 0;
  const posts = [], toasts = [], books = [], visits = [];
  const node = (tag, className = "", text = "") => ({
    tag, className, textContent: text, children: [], attributes: {}, dataset: {}, listeners: {}, disabled: false, title: "",
    append(...kids) { this.children.push(...kids); },
    setAttribute(name, value) { this.attributes[name] = String(value); },
    addEventListener(type, listener) { this.listeners[type] = listener; }
  });
  const parlay = { id: "p2", name: "Parlay 2" };
  const scorer = { key: "k1", name: "Jalen Brunson", parlay: "p2", sport: "basketball_nba", eventId: "e1", stat: "PTS", target: 26, side: "over" };
  const finished = { key: "k2", name: "Josh Hart", parlay: "p2", sport: "basketball_nba", eventId: "e0", stat: "REB", target: 8, side: "over" };
  const unpriced = { key: "k3", name: "Aaron Judge", parlay: "p2", sport: "baseball_mlb", eventId: "e9", stat: "H", target: 2, side: "over" };
  const passer = { key: "k4", name: "Jayson Tatum", parlay: "p2", sport: "basketball_nba", eventId: "e1", stat: "AST", target: 6, side: "under" };
  const c = {
    Date: Clock, parlays: [parlay], trackers: [scorer, finished, unpriced, passer],
    trackerSnapshots: new Map([["k1", { state: "in" }], ["k2", { state: "post" }]]),
    suggestionSeenAt: new Map(), settings: { parlayBook: "" },
    trackerStats: context.trackerStats, marketToTrackerStatBySport: context.marketToTrackerStatBySport,
    trackerSide: page.trackerSide, pickLine: target => target - 0.5, pickGoal: page.pickGoal,
    countText: (count, one, many = `${one}s`) => `${count} ${count === 1 ? one : many}`,
    sportsbookTitle: context.sportsbookTitle, sportsbookTitles: new Map([["draftkings", "DraftKings"], ["fanduel", "FanDuel"]]),
    element: node,
    setParlaySportsbook: (item, book, render) => {
      books.push([item.id, book, render]);
      delete item.sportsbookSelectionReset;
      item.sportsbook = book;
    },
    saveTrackers: noop, saveParlays: noop, renderTrackers: () => { renders += 1; }, forgetSuggestions: noop,
    safeLink: value => value, showActionToast: (text, kind) => toasts.push([text, kind]),
    postJson: (path, payload) => {
      posts.push(plain([path, payload]));
      return new Promise(resolve => { answer = resolve; });
    },
    window: { wiselyPremium: true, setTimeout: noop, clearTimeout: noop, location: { assign: url => visits.push(url) } },
    document: { querySelectorAll: () => [] }
  };
  runInNewContext(slice("    function trackerMarket(", '    // "Over X.5" wins') +
    slice("    // Expert review: right after a suggested parlay", "    function createParlayBookTools("), c);
  const picker = { focus: () => { focused += 1; } };
  const button = () => c.createParlayReviewButton(parlay, c.trackers, picker);

  // No sportsbook on the parlay or in Best parlay: it asks for one and changes nothing.
  let shown = button();
  assert.deepEqual([shown.textContent, shown.disabled, shown.className, shown.attributes["aria-label"]],
    ["Expert review", false, "tracker-parlay-btn tracker-review-btn", "Expert review for Parlay 2"]);
  shown.listeners.click();
  assert.deepEqual([parlay.review, posts.length, focused, books.length], [undefined, 0, 1, 0]);
  assert.deepEqual(toasts, [["Choose a sportsbook for Parlay 2 first. The expert review checks that sportsbook's lines.", "kind-removed"]]);
  // Lapsed members go to subscribe, like Add to tracker.
  Object.assign(c.window, { wiselyPremium: false, wiselyUser: { email: "fan@example.com" } });
  shown.listeners.click();
  assert.deepEqual([visits, parlay.review], [["/subscribe"], undefined]);
  c.window.wiselyPremium = true;

  // After the 60-second reset it uses the sportsbook the parlay last had, and skips finished and unpriced picks.
  Object.assign(parlay, { sportsbook: "fanduel", sportsbookSelectionReset: true });
  c.suggestionSeenAt.set("parlay:p2|selection", now - 50_000);
  button().listeners.click();
  assert.deepEqual(books, [["p2", "fanduel", false]]);
  assert.deepEqual(plain(parlay.review), { status: "running", startedAt: now, book: "fanduel", from: { k1: 26, k4: 6 } });
  assert.equal(parlay.sportsbookSelectionReset, undefined);
  assert.equal(c.suggestionSeenAt.has("parlay:p2|selection"), false, "the sportsbook countdown starts over after the review");
  assert.equal(renders, 1);
  shown = button();
  assert.deepEqual([shown.textContent, shown.disabled, shown.className, shown.attributes["aria-label"]],
    ["Reviewing…", true, "tracker-parlay-btn tracker-review-btn is-reviewing", "Expert review running for Parlay 2"]);
  await settle();
  assert.deepEqual(posts, [["/api/parlay-review", { book: "fanduel", legs: [
    { sport: "basketball_nba", eventId: "e1", player: "Jalen Brunson", market: "player_points", side: "over", line: 25.5 },
    { sport: "basketball_nba", eventId: "e1", player: "Jayson Tatum", market: "player_assists", side: "under", line: 5.5 }
  ] }]]);
  now += 5000;
  answer({ legs: [
    { eventId: "e1", status: "updated", target: 24, price: 1.5, estimate: 0.8, from: { estimate: 0.6 }, notes: [] },
    { eventId: "e1", status: "kept", target: 6, price: 1.7, estimate: 0.78, notes: [] }
  ] });
  await c.runParlayReview("p2");
  assert.deepEqual([scorer.target, passer.target, finished.target, parlay.review.status, parlay.review.changed], [24, 6, 8, "done", 1]);
  assert.deepEqual(toasts.at(-1), ["Expert review done for Parlay 2: 1 target updated. FanDuel is ready.", "kind-tracked"]);
  shown = button();
  assert.deepEqual([shown.textContent, shown.disabled, shown.attributes["aria-label"]], ["Review again", false, "Review Parlay 2 again"]);

  // A parlay that never had a sportsbook uses the Best parlay one.
  const third = { id: "p3", name: "Parlay 3" };
  const rebounder = { key: "k5", name: "Josh Hart", parlay: "p3", sport: "basketball_nba", eventId: "e1", stat: "REB", target: 8, side: "over" };
  c.parlays.push(third);
  c.trackers.push(rebounder);
  c.settings.parlayBook = "draftkings";
  c.createParlayReviewButton(third, [rebounder], picker).listeners.click();
  assert.deepEqual(books.at(-1), ["p3", "draftkings", false]);
  assert.deepEqual([third.review.book, plain(third.review.from)], ["draftkings", { k5: 8 }]);

  // With nothing left to review the button stays off and says why.
  const over = c.createParlayReviewButton({ id: "p4", name: "Parlay 4", sportsbook: "draftkings" }, [finished, unpriced], picker);
  assert.deepEqual([over.disabled, over.title], [true, "Nothing left to review: these games are over or their stats aren't priced at sportsbooks"]);
  assert.equal(c.createParlayReviewButton({ id: "p5", name: "Parlay 5" }, [], picker).title, "Add picks to review this parlay");
});

test("legs opened one by one build one ticket, and Add to tracker completes it", () => {
  noParlays();
  const ticket = openAtBook([brunson], false).parlay;
  clock += 10 * 60_000;
  const joined = openAtBook([tatum], false);
  assert.equal(joined.parlay, ticket);
  assert.equal(joined.created, false);
  assert.equal(joined.added.length, 1);
  assert.equal(ticket.ticketAt, clock);
  assert.equal(openAtBook([tatum], false).added.length, 0);

  clock += 10 * 60_000;
  const whole = openAtBook([brunson, tatum, hart], true);
  assert.equal(whole.parlay, ticket);
  assert.deepEqual(plain(whole.added), [context.trackers[2].key]);
  assert.deepEqual(ticketLegs(ticket).map(([name]) => name), ["Jalen Brunson", "Jayson Tatum", "Josh Hart"]);
  assert.equal(context.parlays.length, 1);
});

test("another parlay, a later leg or another sportsbook starts a new ticket", () => {
  noParlays();
  const first = openAtBook([brunson, tatum], true).parlay;
  // The open ticket has a leg this parlay leaves out, so it's another bet.
  const second = openAtBook([tatum, hart], true).parlay;
  assert.notEqual(second, first);
  assert.equal(second.name, `Best parlay · DraftKings · ${clockTime()}`);
  const third = openAtBook([brunson, hart], true).parlay;
  assert.equal(third.name, "Best parlay · DraftKings #2");

  // Within half an hour a single leg joins the newest ticket.
  clock += 29 * 60_000;
  assert.equal(openAtBook([tatum], false).parlay, third);
  assert.equal(ticketLegs(third).length, 3);

  // After that, a leg already in a parlay at this book stays put, and a new leg starts a ticket.
  clock += 30 * 60_000;
  const kept = openAtBook([hart], false);
  assert.equal(kept.parlay, third);
  assert.equal(kept.added.length, 0);
  const fresh = openAtBook([bestLeg("Mikal Bridges", "player_points", 15.5)], false);
  assert.equal(fresh.created, true);
  assert.equal(fresh.parlay.name, `Best parlay · DraftKings · ${clockTime()}`);

  const fanduel = openAtBook([brunson, tatum], true, { sport: "basketball_nba", book: "fanduel" });
  assert.equal(fanduel.created, true);
  assert.deepEqual([fanduel.parlay.name, fanduel.parlay.sportsbook], ["Best parlay · FanDuel", "fanduel"]);
  assert.equal(context.parlays.length, 5);
  assert.equal(page.bestParlayPicks([brunson, hart], "basketball_nba").map(pick => pick.stat).join(","), "PTS,AST");
});

test("picks opened at the sportsbook keep their price there for the payout", () => {
  noParlays();
  const { parlay } = openAtBook([{ ...brunson, price: 1.87 }, tatum], true);
  const [priced, unpriced] = context.trackers;
  assert.deepEqual(plain(priced.odds), { book: "draftkings", target: 25, price: 1.87 });
  assert.equal(unpriced.odds, undefined);
  assert.equal(page.parlayWinOdds(parlay, [priced]), 1.87);
  // A leg without a price means no payout figure, rather than a wrong one.
  assert.equal(page.parlayWinOdds(parlay, [priced, unpriced]), null);
});

test("a notified ticket keeps its exact lines and odds and does not duplicate on repeat clicks", () => {
  noParlays();
  const existing = openAtBook([brunson, tatum], true).parlay;
  const legs = [{ ...brunson, line: 26.5, price: 1.8 }, { ...tatum, side: "under", price: 1.9 }];
  const data = { ...draftkings, notificationId: "notification-1" };
  const added = openAtBook(legs, true, data);
  assert.notEqual(added.parlay.id, existing.id);
  assert.deepEqual(ticketLegs(added.parlay), [["Jalen Brunson", "PTS", 27], ["Jayson Tatum", "REB", 9]]);
  const tracked = context.trackers.filter(item => item.parlay === added.parlay.id);
  assert.deepEqual(tracked.map(item => item.odds.price), [1.8, 1.9]);
  assert.equal(tracked[1].side, "under");
  assert.equal(openAtBook(legs, true, data).parlay.id, added.parlay.id);
  assert.equal(openAtBook(legs, true, { ...data, notificationId: "same-push-ticket" }).parlay.id, added.parlay.id);
  assert.equal(context.parlays.length, 2);
});

test("best-parlay Under picks keep their side, price and distinct tracker identity", () => {
  noParlays();
  const under = { ...brunson, side: "under", price: 1.91 };
  const picks = page.bestParlayPicks([brunson, under], "basketball_nba");
  assert.notEqual(picks[0].identity, picks[1].identity);
  const { parlay } = openAtBook([under, tatum], true);
  const tracked = context.trackers.find(tracker => tracker.name === brunson.player);
  assert.equal(tracked.side, "under");
  assert.equal(tracked.target, 25);
  assert.equal(tracked.odds.price, 1.91);
  assert.equal(openAtBook([under, tatum], true).parlay, parlay);
  assert.equal(context.trackers.length, 2);
  assert.equal(page.bestParlayLegText(under, "basketball_nba"), "Jalen Brunson Under 24.5 points");
  assert.equal(page.bestParlayLegText(brunson, "basketball_nba"), "Jalen Brunson Over 24.5 points");
  const alternateOver = { player: "Ace Bailey", market: "player_rebounds", line: 3.5, side: "over", alternate: true };
  assert.equal(page.bestParlayOutcomeText(alternateOver, "basketball_nba"), "4+ rebounds");
  assert.equal(page.bestParlayLegText(alternateOver, "basketball_nba"), "Ace Bailey 4+ rebounds");
  assert.equal(page.bestParlayLegText({ ...alternateOver, alternate: false }, "basketball_nba"), "Ace Bailey Over 3.5 rebounds");
  const now = page.createLiveNow({ current: 12, stat: "PTS", need: 13 }, under);
  assert.match(now.children[0].title, /must finish below 24.5/);
  assert.equal(now.children[1].textContent, "below 24.5");
});

test("a player taken out of the best parlay stays out for his game, and an alternate fills his spot", () => {
  const removedKey = "courtside.bpRemoved.v1";
  const hours = count => count * 60 * 60_000;
  const names = ({ legs, removed }) => plain([legs.map(leg => leg.player), removed.map(leg => leg.player)]);
  const pricedBrunson = { ...brunson, price: 2, probability: 0.55 };
  const pricedTatum = { ...tatum, price: 2.1, probability: 0.6 };
  const pricedHart = { ...hart, price: 2.2, probability: 0.56 };
  const data = { legs: [pricedTatum, pricedBrunson], alternates: [pricedHart] };
  assert.deepEqual(names(page.bestParlayLegsFor(data)), [["Jayson Tatum", "Jalen Brunson"], []]);
  selectedParlayLegCount = 1;
  assert.deepEqual(names(page.bestParlayLegsFor(data)), [["Jayson Tatum"], []]);
  selectedParlayLegCount = 2;
  assert.deepEqual(names(page.bestParlayLegsFor({ legs: [pricedBrunson] })), [["Jalen Brunson"], []]);

  // His game already started, so he stays out for 12 hours from now. Every market of his goes, in every tab.
  assert.ok(clock > Date.parse(brunson.start));
  page.rememberBestParlayRemoved(brunson);
  assert.equal(page.bestParlayPlayerKey(brunson), "e1|jalenbrunson");
  assert.deepEqual(JSON.parse(storage.get(removedKey)), { "e1|jalenbrunson": clock + hours(12) });
  assert.deepEqual(names(page.bestParlayLegsFor(data)), [["Jayson Tatum", "Josh Hart"], ["Jalen Brunson"]]);
  const assists = { ...pricedBrunson, market: "player_assists", line: 6.5 };
  assert.deepEqual(names(page.bestParlayLegsFor({ legs: [assists], alternates: [] })), [[], ["Jalen Brunson"]]);
  // The same name in another game is still in.
  assert.deepEqual(names(page.bestParlayLegsFor({ legs: [{ ...pricedBrunson, eventId: "e2" }] })), [["Jalen Brunson"], []]);

  // Before tip-off, the 12 hours count from the start.
  const later = { ...pricedHart, eventId: "e3", start: new Date(clock + hours(2)).toISOString() };
  page.rememberBestParlayRemoved(later);
  assert.equal(JSON.parse(storage.get(removedKey))["e3|joshhart"], clock + hours(14));

  // Another tab reads the same list; it's forgotten once the time is up.
  page.syncBestParlayRemoved();
  assert.deepEqual(names(page.bestParlayLegsFor(data)), [["Jayson Tatum", "Josh Hart"], ["Jalen Brunson"]]);
  clock += hours(13);
  page.syncBestParlayRemoved();
  assert.deepEqual(names(page.bestParlayLegsFor(data)), [["Jayson Tatum", "Jalen Brunson"], []]);
  assert.deepEqual(names(page.bestParlayLegsFor({ legs: [later] })), [[], ["Josh Hart"]]);

  // Restoring brings him back and returns how many came back.
  assert.equal(page.forgetBestParlayRemoved(["e3|joshhart", "e1|nobody"]), 1);
  assert.equal(page.forgetBestParlayRemoved(["e3|joshhart"]), 0);
  assert.deepEqual(names(page.bestParlayLegsFor({ legs: [later] })), [["Josh Hart"], []]);
  assert.deepEqual(JSON.parse(storage.get(removedKey)), {});
});

test("All legs folds open and shut, and a press midway turns it around from where it is", () => {
  const animations = [];
  // Like the browser, a finished animation that fills forwards still holds its last frame until it is cancelled.
  const relevant = animation => !animation.cancelled && (!animation.finished || animation.fill === "forwards");
  const finish = animation => {
    animation.finished = true;
    animation.onfinish?.();
  };
  const part = (extra = {}) => {
    const classes = new Set();
    return {
      classes,
      classList: {
        add: name => classes.add(name),
        remove: (...names) => names.forEach(name => classes.delete(name)),
        toggle: (name, on) => on ? classes.add(name) : classes.delete(name)
      },
      animate(keyframes, options) {
        const animation = { target: this, keyframes: plain(keyframes), ...options, onfinish: null, cancel() { this.cancelled = true; } };
        animations.push(animation);
        return animation;
      },
      ...extra
    };
  };
  const chips = ["a", "b", "c"].map(name => ({ name }));
  const rows = chips.map(chip => part({ querySelector: selector => selector === ".bp-chance" ? chip : null }));
  const tools = part();
  const notes = part();
  const natural = { height: 240, paddingTop: "2px", paddingBottom: "12px", borderTopWidth: "1px", opacity: "1" };
  let midway = natural;
  const details = part({
    hidden: true,
    inert: false,
    querySelectorAll: selector => selector === ".bp-leg-list > li" ? rows : selector === "#bp-legs-content > :not(.bp-leg-list)" ? [tools, notes] : [],
    getAnimations: () => animations.filter(relevant)
  });
  const size = () => animations.some(animation => animation.target === details && animation.id === "bp-fold" && relevant(animation)) ? midway : natural;
  details.getBoundingClientRect = () => ({ height: details.hidden ? 0 : size().height });
  const more = {
    attributes: { "aria-expanded": "false" },
    firstChild: { textContent: "All legs " },
    setAttribute(name, value) { this.attributes[name] = value; },
    getAttribute(name) { return this.attributes[name] ?? null; }
  };
  const bar = part();
  const counted = [];
  let reduce = false;
  const sandbox = {
    bpDetails: details,
    bpMoreButton: more,
    bestParlayElement: bar,
    countBestParlayChances: runs => counted.push(Array.from(runs, ({ chip, delay }) => ({ chip: chip.name, delay }))),
    document: { hidden: false },
    window: {
      matchMedia: () => ({ matches: reduce }),
      getComputedStyle: () => {
        const { paddingTop, paddingBottom, borderTopWidth, opacity } = size();
        return { paddingTop, paddingBottom, borderTopWidth, opacity };
      }
    }
  };
  runInNewContext(slice('    // "All legs" folds open:', "    if (bestParlayElement) {"), sandbox);
  const state = () => [details.hidden, details.inert, more.attributes["aria-expanded"], more.firstChild.textContent, bar.classes.has("is-expanded"), details.classes.has("is-folding")];
  const shut = { height: "0px", paddingTop: "0px", paddingBottom: "0px", borderTopWidth: "0px", opacity: 0 };
  const full = { height: "240px", paddingTop: "2px", paddingBottom: "12px", borderTopWidth: "1px", opacity: "1" };

  // Opening shows the panel at once and grows it from nothing to its height while the legs rise in one after
  // another, then the tools and notes; each percentage counts up just after its leg arrives.
  sandbox.setBestParlayExpanded(true, true);
  assert.deepEqual(state(), [false, false, "true", "Hide legs ", true, true]);
  const unfold = animations[0];
  assert.equal(unfold.target, details);
  assert.deepEqual([unfold.id, unfold.fill, unfold.keyframes], ["bp-fold", undefined, [shut, full]]);
  assert.ok(unfold.duration >= 240 && unfold.duration <= 480);
  const rises = animations.filter(animation => animation.id === "bp-rise");
  assert.deepEqual(rises.map(animation => [[...rows, tools, notes].indexOf(animation.target), animation.delay, animation.fill]), [[0, 50, "backwards"], [1, 95, "backwards"], [2, 140, "backwards"], [3, 185, "backwards"], [4, 230, "backwards"]]);
  assert.deepEqual(rises[0].keyframes, [{ opacity: 0, transform: "translateY(10px)" }, { opacity: 1, transform: "none" }]);
  assert.deepEqual(counted, [[{ chip: "a", delay: 170 }, { chip: "b", delay: 215 }, { chip: "c", delay: 260 }]]);
  finish(unfold);
  rises.forEach(finish);
  assert.equal(details.classes.has("is-folding"), false);

  // Closing keeps the panel on screen, out of reach, while it folds to nothing, then hides it.
  sandbox.setBestParlayExpanded(false, true);
  assert.deepEqual(state(), [false, true, "false", "All legs ", false, true]);
  const close = animations.at(-1);
  assert.deepEqual([close.target === details, close.id, close.fill, close.keyframes], [true, "bp-fold", "forwards", [full, shut]]);

  // Pressed again midway, it turns around from its current size without hiding or replaying the legs.
  midway = { height: 120, paddingTop: "1px", paddingBottom: "6px", borderTopWidth: "1px", opacity: "0.5" };
  const before = animations.length;
  sandbox.setBestParlayExpanded(true, true);
  assert.equal(close.cancelled, true);
  assert.deepEqual(state(), [false, false, "true", "Hide legs ", true, true]);
  assert.equal(animations.length, before + 1);
  const reopen = animations.at(-1);
  assert.deepEqual(reopen.keyframes, [{ height: "120px", paddingTop: "1px", paddingBottom: "6px", borderTopWidth: "1px", opacity: "0.5" }, full]);
  assert.equal(counted.length, 1);
  // A late finish from the reversed fold changes nothing.
  close.onfinish();
  assert.equal(details.hidden, false);
  finish(reopen);
  assert.equal(details.classes.has("is-folding"), false);

  // Once folded shut it hides and lets go of the last frame.
  midway = natural;
  sandbox.setBestParlayExpanded(false, true);
  const last = animations.at(-1);
  finish(last);
  assert.deepEqual(state(), [true, true, "false", "All legs ", false, false]);
  assert.equal(last.cancelled, true);

  // When the bar empties, the panel closes at once, even mid-fold.
  sandbox.setBestParlayExpanded(true, true);
  const opening = animations.filter(relevant);
  assert.equal(opening.length, 6);
  sandbox.setBestParlayExpanded(false);
  assert.deepEqual(state(), [true, true, "false", "All legs ", false, false]);
  assert.ok(opening.every(animation => animation.cancelled));

  // With reduced motion it opens and closes at once.
  reduce = true;
  const count = animations.length;
  sandbox.setBestParlayExpanded(true, true);
  assert.deepEqual(state(), [false, false, "true", "Hide legs ", true, false]);
  assert.deepEqual(counted.at(-1), [{ chip: "a", delay: 0 }, { chip: "b", delay: 70 }, { chip: "c", delay: 140 }]);
  sandbox.setBestParlayExpanded(false, true);
  assert.deepEqual(state(), [true, true, "false", "All legs ", false, false]);
  assert.equal(animations.length, count);

  // The button animates and follows what it shows; emptying the bar doesn't animate.
  assert.match(html, /bpMoreButton\.addEventListener\("click", \(\) => setBestParlayExpanded\(bpMoreButton\.getAttribute\("aria-expanded"\) !== "true", true\)\)/);
  assert.match(html, /getElementById\("bp-legs-content"\)\.replaceChildren\(\);\s+setBestParlayExpanded\(false\);/);
});

test("moneyline tracker displays the score but only records a verified final", () => {
  const snapshots = new Map(), history = [], alerts = [];
  const c = { tennisSupport, moneylineSupport: require("./moneyline.js"), trackerSnapshots: snapshots,
    trackerUpdatesEnabled: () => true, recordHistory: (...args) => history.push(args),
    pushNotification: (...args) => alerts.push(args) };
  runInNewContext(slice("    function trackerStartValue(", "    // Packs the tracking windows like masonry"), c);
  const tracker = { key: "ml", sport: "basketball_nba", name: "Home", home: "Home", away: "Away", stat: "ML", target: 1 };
  const game = { state: "in", resultConfirmed: false, periodLabel: "Q4", teams: [
    { homeAway: "home", score: "102", scoreConfirmed: true },
    { homeAway: "away", score: "98", scoreConfirmed: true }
  ] };
  c.updateTracker(tracker, game, "");
  assert.equal(snapshots.get("ml").moneylineScore, "Away 98 · Home 102");
  assert.deepEqual(plain(snapshots.get("ml").moneylineTeams), [
    { name: "Away", side: "Away", score: "98" }, { name: "Home", side: "Home", score: "102" }
  ]);
  c.updateTracker(tracker, null, "Score feed unavailable");
  assert.equal(snapshots.get("ml").moneylineTeams[0].score, "98");
  assert.equal(snapshots.get("ml").error, "Score feed unavailable");
  c.updateTracker(tracker, { ...game, teams: [game.teams[0], { ...game.teams[1], scoreConfirmed: false }] }, "");
  assert.equal(snapshots.get("ml").moneylineTeams, null);
  c.updateTracker(tracker, { ...game, teams: [game.teams[0], { ...game.teams[1], score: "" }] }, "");
  assert.equal(snapshots.get("ml").moneylineTeams, null);
  c.updateTracker(tracker, { ...game, state: "post" }, "");
  assert.equal(snapshots.get("ml").moneylineOutcome, null);
  assert.match(snapshots.get("ml").error, /could not be verified/);
  assert.equal(history.length, 0);
  c.updateTracker(tracker, { ...game, state: "post", resultConfirmed: true }, "");
  assert.equal(snapshots.get("ml").moneylineOutcome, "won");
  assert.equal(history.length, 1);
  assert.equal(alerts.length, 1);
  c.updateTracker(tracker, { ...game, state: "post", resultConfirmed: true }, "");
  assert.equal(history.length, 1);
});

test("moneyline scoreboard separates long names and confirmed scores without selecting a draw", () => {
  const c = { moneylineSupport: require("./moneyline.js"), element: context.element };
  runInNewContext(slice("    function createMoneylineScore(", "    function updateTracker("), c);
  const tracker = { name: "Liberty Flames", away: "Jacksonville State Gamecocks", home: "Liberty Flames" };
  const teams = [
    { name: tracker.away, side: "Away", score: "10" },
    { name: tracker.home, side: "Home", score: "10" }
  ];
  const scoreboard = c.createMoneylineScore(tracker, { moneylineTeams: teams });
  assert.equal(scoreboard.children[1].children[0].children[1].textContent, tracker.away);
  assert.equal(scoreboard.children[1].children[1].textContent, "10");
  assert.equal(scoreboard.children[2].children[1].textContent, "10");
  assert.match(scoreboard.children[2].className, /is-selected/);
  assert.equal(scoreboard.children[2].children[0].children[0].textContent, "Home · Your pick");
  const draw = c.createMoneylineScore({ ...tracker, name: "Draw" }, { moneylineTeams: teams });
  assert.doesNotMatch(draw.children[1].className + draw.children[2].className, /is-selected/);
  const waiting = c.createMoneylineScore(tracker, { moneylineTeams: null });
  assert.equal(waiting.children[1].children[1].textContent, "—");
  assert.equal(waiting.children[3].textContent, "Awaiting confirmed score");
  const stale = c.createMoneylineScore(tracker, { error: "Unavailable", moneylineScore: "old score", moneylineTeams: teams });
  assert.equal(stale.children[0].children[0].textContent, "Last confirmed score");
  const legacy = c.createMoneylineScore(tracker, { moneylineScore: "Away 10 · Home 10" });
  assert.equal(legacy.children[1].textContent, "Away 10 · Home 10");
});

test("score picks read the live game or team score instead of a player box score", () => {
  const snapshots = new Map();
  const pushes = [];
  const scoreContext = {
    trackerSnapshots: snapshots,
    normalizeTeamName: name => String(name || "").toLowerCase().replace(/[^a-z]/g, ""),
    baseballPitcherStats: new Set(),
    scoreTrackerStats: { GPTS: "game", TPTS: "team" },
    isSoccer: () => false,
    isFootballSport: () => false,
    soccerSupport: require("./soccer.js"),
    gameMinutesRemaining: () => 24,
    baseballInningsLeft: () => 4,
    trackers: [],
    followedPlayers: [],
    trackerUpdatesEnabled: () => true,
    pushNotification: (kind, text) => pushes.push(`${kind}:${text}`),
    pickReached: () => false,
    isUnderPick: tracker => tracker.side === "under",
    pickMessage: () => ({ short: "", text: "" }),
    showScorePop: () => {},
    trackerStats: { GPTS: { label: "Game total points", short: "GAME PTS" }, TPTS: { label: "Team total points", short: "TEAM PTS" } },
    pickOutcome: () => "live",
    pickLine: target => Number(target) - 0.5,
    firstAnnouncement: () => false,
    playCashSound: () => {},
    pickIdentity: tracker => tracker.key,
    recordHistory: () => {}
  };
  scoreContext.tennisSupport = tennisSupport;
  runInNewContext(slice("    function trackerStartValue(", "    // Packs the tracking windows like masonry"), scoreContext);
  const game = (home, away) => ({ state: "in", period: 3, teams: [
    { homeAway: "home", score: String(home), players: [] },
    { homeAway: "away", score: String(away), players: [] }
  ] });
  const total = { key: "g1", sport: "basketball_nba", name: "Boston Celtics vs New York Knicks",
    home: "Boston Celtics", away: "New York Knicks", stat: "GPTS", target: 220 };
  scoreContext.trackers.push(total);
  scoreContext.updateTracker(total, game(61, 55), "");
  const snapshot = snapshots.get("g1");
  assert.equal(snapshot.current, 116);
  assert.equal(snapshot.found, true, "a score pick never reads as a missing player");
  assert.equal(snapshot.minutes, 24, "elapsed game time drives the pace read");
  scoreContext.updateTracker(total, game(115, 110), "");
  assert.equal(snapshots.get("g1").current, 225);
  assert.ok(pushes.some(text => text.startsWith("score:") && text.includes("220")), "reaching the total raises the score alert");
  const team = { key: "t1", sport: "basketball_nba", name: "New York Knicks",
    home: "Boston Celtics", away: "New York Knicks", stat: "TPTS", target: 112 };
  scoreContext.trackers.push(team);
  scoreContext.updateTracker(team, game(61, 55), "");
  assert.equal(snapshots.get("t1").current, 55, "a team total follows that team side of the score");
});

test("tennis tracker waits for an unambiguous final before recording or celebrating", () => {
  const snapshots = new Map(), alerts = [], history = [], celebrations = [];
  const c = {
    tennisSupport, trackerSnapshots: snapshots, trackers: [], followedPlayers: [],
    normalizeTeamName: value => String(value || "").toLowerCase().replace(/[^a-z]/g, ""),
    scoreTrackerStats: { TGAMES: "game" }, isSoccer: () => false, isFootballSport: () => false,
    gameMinutesRemaining: () => 0, trackerUpdatesEnabled: () => true,
    pickOutcome: page.pickOutcome, isUnderPick: page.isUnderPick, pickReached: () => false,
    pickMessage: () => ({ short: "", text: "" }), pickLine: target => target - 0.5,
    trackerStats: { TGAMES: { label: "Match total games" }, TWIN: { label: "Match winner" } },
    pushNotification: (...args) => alerts.push(args), recordHistory: (...args) => history.push(args),
    showScorePop: () => { throw new Error("Tennis score should not pop"); },
    firstAnnouncement: () => true, playCashSound: () => {}, pickIdentity: item => item.key,
    window: { wiselyCharacter: { celebrate: value => celebrations.push(value) } }
  };
  runInNewContext(slice("    function trackerStartValue(", "    // Packs the tracking windows like masonry"), c);
  const tracker = { key: "t", sport: "tennis_atp_open", name: "Player A vs Player B",
    stat: "TGAMES", target: 20, side: "over", home: "Player A", away: "Player B" };
  c.trackers.push(tracker);
  const game = { state: "in", teams: [
    { name: "Player A", homeAway: "home", score: 12, winner: false, players: [] },
    { name: "Player B", homeAway: "away", score: 10, winner: false, players: [] }
  ], tennis: { scoresKnown: true, complete: false, review: false } };
  c.updateTracker(tracker, game, "");
  c.updateTracker(tracker, game, "");
  assert.equal(page.pickOutcome(tracker, snapshots.get("t")), "live");
  assert.equal(history.length, 0);
  assert.equal(alerts.length, 0);
  assert.equal(celebrations.length, 0);
  c.updateTracker(tracker, { ...game, state: "post", tennis: { ...game.tennis, review: true } }, "");
  assert.equal(page.pickOutcome(tracker, snapshots.get("t")), "live");
  assert.match(snapshots.get("t").error, /check your sportsbook/i);
  assert.equal(history.length, 0);
  c.updateTracker(tracker, { ...game, state: "post", tennis: { ...game.tennis, scoresKnown: false, complete: true } }, "");
  assert.equal(page.pickOutcome(tracker, snapshots.get("t")), "live");
  assert.equal(history.length, 0);
  c.updateTracker(tracker, { ...game, state: "post", tennis: { ...game.tennis, complete: true } }, "");
  assert.equal(page.pickOutcome(tracker, snapshots.get("t")), "won");
  assert.equal(history.length, 1);
});
