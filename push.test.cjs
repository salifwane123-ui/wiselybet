const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { runInNewContext } = require("node:vm");

const html = readFileSync(join(__dirname, "index.html"), "utf8");
const clientSource = html.slice(html.indexOf("(function setupPush()"), html.indexOf("renderHistory();", html.indexOf("(function setupPush()")));
const serverSource = readFileSync(join(__dirname, "push.mjs"), "utf8");
const httpSource = readFileSync(join(__dirname, "server.mjs"), "utf8");
const parlayAlerts = require("./parlay-alerts.js");
const settle = () => new Promise(resolve => setImmediate(resolve));
const response = (data, ok = true) => ({ ok, status: ok ? 200 : 503, json: async () => data });

test("additional basketball markets use confirmed box scores for phone alerts and admin results", async () => {
  const { trackerAlerts, trackerDisplayStatus } = await import("./push.mjs");
  const stats = { "3PT": "3-8", BLK: "2", STL: "1", TO: "4", PTS: "22", REB: "7", AST: "5" };
  const game = (values, state = "in") => ({ state, teams: [{ players: [{ name: "Player",
    stats: Object.entries(values).map(([label, value]) => ({ label, value })) }] }] });
  for (const [stat, expected] of [["3PM", 3], ["BLK", 2], ["STL", 1], ["TO", 4], ["PRA", 34]]) {
    const tracker = { key: stat, name: "Player", sport: "basketball_nba", stat, target: expected + 1, side: "under" };
    const live = trackerAlerts(tracker, null, game(stats));
    assert.equal(live.next.current, expected);
    assert.equal(trackerAlerts(tracker, live.next, game(stats, "post")).next.outcome, "won");
    assert.equal(trackerDisplayStatus(tracker, game(stats, "post")).outcome, "won");
    const missing = { ...stats };
    delete missing[stat === "3PM" ? "3PT" : stat === "PRA" ? "AST" : stat];
    const result = trackerAlerts(tracker, live.next, game(missing, "post"));
    assert.equal(result.next.done, false);
    assert.equal(result.messages.length, 0);
    assert.equal(trackerDisplayStatus(tracker, game(missing, "post")).outcome, "unknown");
  }
});

test("moneyline phone and admin results wait for a verified final", async () => {
  const { trackerAlerts, trackerDisplayStatus } = await import("./push.mjs");
  const tracker = { key: "ml", name: "Home", home: "Home", away: "Away", sport: "basketball_nba", stat: "ML", target: 1 };
  const game = { state: "in", resultConfirmed: false, teams: [
    { homeAway: "home", score: "10", scoreConfirmed: true },
    { homeAway: "away", score: "8", scoreConfirmed: true }
  ] };
  const previous = trackerAlerts(tracker, null, game).next;
  assert.equal(previous.outcome, "live");
  assert.equal(trackerDisplayStatus(tracker, game).outcome, "unknown");
  const unknown = { ...game, state: "post" };
  assert.equal(trackerAlerts(tracker, previous, unknown).messages.length, 0);
  assert.equal(trackerDisplayStatus(tracker, unknown).outcome, "unknown");
  const final = { ...unknown, resultConfirmed: true };
  const result = trackerAlerts(tracker, previous, final);
  assert.equal(result.next.outcome, "won");
  assert.equal(result.messages.length, 1);
  assert.equal(trackerDisplayStatus(tracker, final).outcome, "won");
});

test("admin tracker results use verified game data and do not invent outcomes", async () => {
  const { trackerDisplayStatus } = await import("./push.mjs");
  const pick = { name: "Player A", sport: "basketball_nba", stat: "PTS", target: 20 };
  const athlete = { name: "Player A", stats: [{ label: "PTS", value: "20" }] };
  const game = { state: "in", teams: [{ homeAway: "home", score: "60", players: [athlete] }, { homeAway: "away", score: "55", players: [] }] };
  assert.deepEqual(trackerDisplayStatus(pick, { ...game, state: "pre" }), { state: "upcoming", outcome: "pending", current: null });
  assert.deepEqual(trackerDisplayStatus(pick, game), { state: "live", outcome: "won", current: 20 });
  assert.equal(trackerDisplayStatus({ ...pick, side: "under" }, game).outcome, "lost");
  assert.equal(trackerDisplayStatus({ ...pick, target: 21, side: "under" }, { ...game, state: "post" }).outcome, "won");
  assert.equal(trackerDisplayStatus({ ...pick, stat: "REB" }, { ...game, state: "post" }).outcome, "unknown");
  assert.equal(trackerDisplayStatus({ ...pick, name: "Missing" }, { ...game, state: "post" }).outcome, "unknown");
  const total = { ...pick, stat: "GPTS", target: 116 };
  assert.equal(trackerDisplayStatus(total, game).outcome, "live");
  assert.equal(trackerDisplayStatus(total, { ...game, state: "post" }).outcome, "lost");
  const missingScore = { ...game, teams: [game.teams[0], { ...game.teams[1], score: null }] };
  assert.equal(trackerDisplayStatus(total, missingScore).outcome, "unknown");
  const hockey = { ...pick, sport: "icehockey_nhl", stat: "PTS" };
  assert.equal(trackerDisplayStatus(hockey, game).outcome, "unknown");
});

test("injury, missing participation and confirmed void never send a missed-pick alert", async () => {
  const { trackerAlerts, trackerDisplayStatus } = await import("./push.mjs");
  const pick = { key: "p", name: "Player A", sport: "basketball_nba", stat: "PTS", target: 20 };
  const player = { name: pick.name, stats: [{ label: "PTS", value: "8" }], onCourt: false };
  const game = { state: "in", teams: [{ players: [player] }], injuries: [] };
  const before = trackerAlerts(pick, null, game).next;
  const injury = { ...game, injuries: [{ name: pick.name, status: "Out" }] };
  const pending = trackerAlerts(pick, before, injury);
  assert.equal(pending.next.outcome, "review");
  assert.match(pending.messages[0].title, /check sportsbook/i);
  assert.equal(trackerDisplayStatus(pick, injury).outcome, "review");
  const final = trackerAlerts(pick, pending.next, { ...game, state: "post" });
  assert.equal(final.next.outcome, "review");
  assert.equal(final.messages.length, 0);
  const voided = trackerAlerts({ ...pick, settlement: "void" }, final.next, game);
  assert.equal(voided.next.outcome, "void");
  assert.equal(voided.messages.length, 0);
  assert.equal(trackerDisplayStatus({ ...pick, settlement: "void" }, { ...game, state: "pre" }).outcome, "void");
  assert.equal(trackerAlerts({ ...pick, settlement: "regular" }, final.next, { ...game, state: "post" }).next.outcome, "lost");
  for (const side of ["over", "under"]) {
    const missing = trackerAlerts({ ...pick, side }, before, { state: "post", teams: [{ players: [] }] });
    assert.equal(missing.next.outcome, "review");
    assert.match(missing.messages[0].title, /check participation/i);
    assert.equal(trackerAlerts({ ...pick, side, settlement: "regular" }, before, { state: "post", teams: [{ players: [] }] }).next.outcome, "review");
  }
});

test("tennis phone alerts wait for a verified final and suppress interrupted or missing results", async () => {
  const { trackerAlerts } = await import("./push.mjs");
  const tracker = { key: "t", sport: "tennis_atp_open", name: "Player A", stat: "TWIN", target: 1 };
  const game = { state: "in", teams: [{ name: "Player A", score: 12, winner: false }, { name: "Player B", score: 10, winner: false }],
    tennis: { complete: false, review: false, scoresKnown: true } };
  const baseline = trackerAlerts(tracker, null, game).next;
  for (const tennis of [{ complete: false, review: true, scoresKnown: true }, { complete: false, review: false, scoresKnown: false }]) {
    const result = trackerAlerts(tracker, baseline, { ...game, state: "post", tennis });
    assert.equal(result.next.outcome, "live");
    assert.equal(result.messages.length, 0);
  }
  const final = { ...game, state: "post", teams: [{ ...game.teams[0], winner: true }, game.teams[1]],
    tennis: { complete: true, review: false, scoresKnown: true } };
  const result = trackerAlerts(tracker, baseline, final);
  assert.equal(result.next.outcome, "won");
  assert.equal(result.messages.length, 1);
  const total = { ...tracker, stat: "TGAMES", target: 21, side: "under" };
  assert.equal(trackerAlerts(total, baseline, { ...final, tennis: { ...final.tennis, scoresKnown: false } }).next.outcome, "live");
  assert.equal(trackerAlerts(total, baseline, final).next.outcome, "lost");
});

test("phone alerts suppress failed parlay copies after all legs settle but retain active copies and singles", async () => {
  const delivered = [];
  const trackers = [
    { key: "remaining", parlay: "failed", name: "Remaining", target: 20 },
    { key: "lost", parlay: "failed", name: "Lost", target: 20 },
    { key: "active-copy", parlay: "active", name: "Remaining", target: 20 },
    { key: "single", name: "Single", target: 20 }
  ].map(pick => ({ sport: "basketball_nba", stat: "PTS", home: "Home", away: "Away", date: new Date().toISOString(), ...pick }));
  const c = {
    states: new Map(), forgetFinishedPicks() {}, breakUntil: () => 0, breakDataKey: "break",
    pushDataKey: "push", getSubscription: async () => null, inWindow: () => true,
    localDate: date => date, trackerWindowAfterMs: 3600000, normalize: value => value,
    trackerAlerts: tracker => ({ next: { outcome: tracker.key === "lost" ? "lost" : "live" }, messages: [{ title: tracker.key, body: tracker.name }] }),
    uniqueMessages: messages => messages,
    deliver: async (user, subs, message) => delivered.push(message.title)
  };
  const start = serverSource.indexOf("async function checkUser(");
  const end = serverSource.indexOf("// The same pick can be in several parlays", start);
  runInNewContext(serverSource.slice(start, end), c);
  const user = { userKey: "test", data: {
    push: JSON.stringify([{ tz: "UTC" }]), "courtside.trackers.v1": JSON.stringify(trackers),
    "courtside.parlays.v1": JSON.stringify([{ id: "failed" }, { id: "active" }])
  } };
  await c.checkUser(user, async () => ({ teams: [] }));
  assert.deepEqual(delivered, ["active-copy", "single"]);
  assert.equal(c.states.get("test").get("t:remaining").outcome, "live", "muted copies still update settlement state");
});

async function client({ sub = null, reply = () => response({}), ios = false, standalone = true, getError } = {}) {
  const calls = [];
  const elements = {};
  for (const id of ["#set-push", "#push-status", "#push-test"]) {
    elements[id] = { checked: false, hidden: true, disabled: false, listeners: {}, addEventListener(name, callback) { this.listeners[name] = callback; } };
  }
  let subscription = sub;
  const fresh = { endpoint: "new", toJSON: () => ({ endpoint: "new" }) };
  const context = {
    document: { querySelector: id => elements[id] },
    navigator: {
      userAgent: ios ? "iPhone" : "Chrome",
      serviceWorker: { ready: Promise.resolve({ pushManager: {
        async getSubscription() { if (getError) throw new Error(getError); return subscription; },
        async subscribe() { calls.push("subscribe"); subscription = fresh; return fresh; }
      } }) }
    },
    Notification: { permission: "granted", requestPermission() { calls.push("permission"); return Promise.resolve("granted"); } },
    PushManager: function () {},
    matchMedia: () => ({ matches: standalone }),
    wiselyUser: "tester",
    atob: value => Buffer.from(value, "base64").toString("binary"),
    Uint8Array, Intl,
    async fetch(path, options) { calls.push(path); return reply(path, options); }
  };
  context.window = context;
  runInNewContext(clientSource, context);
  await settle();
  return { elements, calls, toggle: elements["#set-push"], status: elements["#push-status"], testButton: elements["#push-test"] };
}

test("phone permission is requested from the tap before fetching the server key", async () => {
  const app = await client({ reply: path => response(path === "/api/push/key" ? { key: "AQID" } : {}) });
  app.toggle.checked = true;
  await app.toggle.listeners.change();
  assert.deepEqual(app.calls.slice(0, 2), ["permission", "/api/push/key"]);
  assert.equal(app.toggle.checked, true);
});

test("failed key requests display the server error rather than claiming keys are missing", async () => {
  const app = await client({ reply: () => response({ error: "Please sign in." }, false) });
  app.toggle.checked = true;
  await app.toggle.listeners.change();
  assert.equal(app.status.textContent, "Please sign in.");
  assert.equal(app.toggle.checked, false);
  assert.equal(app.toggle.disabled, false);
});

test("failed server unsubscribe keeps the browser subscription and toggle on", async () => {
  let removed = false;
  const app = await client({
    sub: { endpoint: "old", unsubscribe: async () => { removed = true; return true; } },
    reply: () => response({ error: "Could not save." }, false)
  });
  app.toggle.checked = false;
  await app.toggle.listeners.change();
  assert.equal(removed, false);
  assert.equal(app.toggle.checked, true);
  assert.equal(app.status.textContent, "Could not save.");
});

test("rotated VAPID keys remove the old subscription before resubscribing", async () => {
  let removed = false;
  const app = await client({
    sub: { endpoint: "old", options: { applicationServerKey: Uint8Array.from([4, 5, 6]).buffer }, unsubscribe: async () => { removed = true; return true; } },
    reply: path => response(path === "/api/push/key" ? { key: "AQID" } : {})
  });
  app.toggle.checked = true;
  await app.toggle.listeners.change();
  assert.equal(removed, true);
  assert.deepEqual(app.calls, ["permission", "/api/push/key", "/api/push/unsubscribe", "subscribe", "/api/push/subscribe"]);
});

test("a zero-delivery test is not reported as sent", async () => {
  const app = await client({ reply: () => response({ sent: 0 }) });
  await app.testButton.listeners.click();
  assert.match(app.status.textContent, /not accepted/);
  assert.equal(app.testButton.disabled, false);
});

test("test network errors surface and restore the button", async () => {
  const app = await client({ reply: () => { throw new Error("Network unavailable"); } });
  await app.testButton.listeners.click();
  assert.equal(app.status.textContent, "Network unavailable");
  assert.equal(app.testButton.disabled, false);
});

test("iPhone users must install the Home Screen app even if PushManager exists", async () => {
  const app = await client({ ios: true, standalone: false });
  assert.equal(app.toggle.disabled, true);
  assert.match(app.status.textContent, /Add to Home Screen/);
});

test("subscription read errors are visible rather than silently showing Off", async () => {
  const app = await client({ getError: "Subscription unavailable" });
  assert.equal(app.status.textContent, "Subscription unavailable");
  assert.equal(app.testButton.hidden, true);
});

function server(context) {
  const source = serverSource.slice(serverSource.indexOf("async function readList"), serverSource.indexOf("// ---- Background checker"));
  runInNewContext(source.replace(/^export /gm, ""), context);
  return context;
}

test("test endpoint rejects disabled push and zero accepted deliveries", async () => {
  const context = server({
    pushEnabled: false, pushDataKey: "push",
    getUserData: async () => ({ push: JSON.stringify([{ endpoint: "test" }]) }),
    updateUserData: async () => {},
    webpush: { sendNotification: async () => { throw Object.assign(new Error("Rejected"), { statusCode: 403 }); } },
    console: { error() {} }
  });
  await assert.rejects(context.sendTest("tester"), error => error.status === 503);
  context.pushEnabled = true;
  await assert.rejects(context.sendTest("tester"), error => error.status === 502);
  context.webpush.sendNotification = async () => {};
  assert.equal((await context.sendTest("tester")).sent, 1);
});

test("subscription storage errors propagate instead of looking like an unsubscribed phone", async () => {
  const context = server({ pushDataKey: "push", getUserData: async () => { throw new Error("Database unavailable"); } });
  await assert.rejects(context.readList("tester"), /Database unavailable/);
  context.getUserData = async () => ({ push: "{}" });
  await assert.rejects(context.readList("tester"), /subscriptions are invalid/);
});

const alertNow = Date.parse("2026-11-29T20:00:00Z");
const alertLeg = (player, extra = {}) => ({
  player, eventId: `game-${player}`, market: "player_points", line: 20.5, side: "over",
  home: "Home Team", away: "Away Team",
  price: 2, probability: 0.55, start: new Date(alertNow + 3600000).toISOString(), ...extra
});
const alertData = (legs = [], extra = {}) => ({
  sport: "basketball_nba", book: "fanduel", side: "all", gameFilter: "upcoming", legs, alternates: [], ...extra
});

test("suggestion alerts require a new eligible ticket, not first load, odds updates, reordering or reappearance", () => {
  const a = alertLeg("Alpha"), b = alertLeg("Bravo");
  const check = (previous, data, removed = () => false) => parlayAlerts.check(previous, data, 2, removed, alertNow);
  const initial = check(null, alertData());
  assert.equal(initial.message, null);
  assert.equal(check(null, alertData([a, b])).message, null, "existing suggestions seed the first visit");
  assert.equal(check(initial.state, alertData([a, { ...b, price: 1 }])).message, null);
  const smartInitial = check(null, alertData([], { smart: true }));
  assert.equal(check(smartInitial.state, alertData([a, { ...b, price: 1.99 }], { smart: true })).message, null, "Smart pair still needs +100");
  assert.ok(check(smartInitial.state, alertData([a, b], { smart: true })).message);
  assert.ok(check(initial.state, alertData([a, { ...b, price: 1.5 }])).message, "a 55%+ pick at minus odds qualifies");
  assert.equal(check(initial.state, alertData([a, { ...b, probability: 0.54999 }])).message, null);
  const ready = check(initial.state, alertData([a, b]));
  assert.equal(ready.message.tag, "wb-parlay-suggestions");
  assert.equal(ready.message.url, `/?parlayAlert=${ready.ticket.id}#tracker-dock`);
  assert.deepEqual(ready.ticket.legs.map(leg => [leg.player, leg.line, leg.price]), [["Alpha", 20.5, 2], ["Bravo", 20.5, 2]]);
  assert.equal(check(ready.state, alertData([{ ...b, price: 2.2 }, { ...a, probability: 0.65 }])).message, null);
  const absent = check(ready.state, alertData());
  assert.equal(check(absent.state, alertData([a, b])).message, null);
  assert.ok(check(ready.state, alertData([a, { ...b, line: 21.5 }])).message);
  assert.equal(check(ready.state, alertData([a, b], { book: "draftkings" })).message, null);
  assert.equal(check(ready.state, alertData([a, b], { stale: true })), null);
  assert.equal(check(ready.state, alertData([a, b], { previous: true })), null);
  const replacement = alertData([a, b], { alternates: [alertLeg("Charlie")] });
  assert.ok(check(ready.state, replacement, leg => leg.player === "Bravo").message);
});

test("the board admits live context pairs at -500 without a probability threshold", () => {
  const make = player => alertLeg(player, { live: true, read: { clock: "Q3" }, selectionBasis: "live-context",
    contextScore: .03, probability: undefined, price: 1.2 });
  const data = alertData([make("Alpha"), make("Beta")], { gameFilter: "live", smart: true });
  const initial = parlayAlerts.check(null, { ...data, legs: [] }, 2);
  assert.equal(parlayAlerts.selectLegs(data, 2).legs.length, 2);
  assert.deepEqual(parlayAlerts.check(initial.state, data, 2).ticket.legs.map(leg => leg.price), [1.2, 1.2]);
  data.legs[0].read = null;
  assert.deepEqual(parlayAlerts.selectLegs(data, 2).legs, []);
});

test("displayed legs and replacements exclude prices shorter than -500", () => {
  const data = alertData([
    alertLeg("Too short", { price: 1.1999 }),
    alertLeg("Boundary", { price: 1.2 }),
    alertLeg("Better", { price: 1.25 })
  ], { alternates: [alertLeg("Plus", { price: 2 })] });
  assert.deepEqual(parlayAlerts.selectLegs(data, 2).legs.map(leg => leg.player), ["Boundary", "Better"]);
  assert.deepEqual(parlayAlerts.selectLegs(data, 2, leg => leg.player === "Boundary").legs.map(leg => leg.player), ["Better", "Plus"]);
});

test("new suggestions use a distinct rising sound while other alerts keep the bell", () => {
  const sounds = [];
  const node = () => ({ children: [], classList: { remove() {}, add() {} }, addEventListener() {}, append(...items) { this.children.push(...items); } });
  const c = {
    settings: { alerts: {} }, firstAnnouncement: () => true, notificationFeed: [], maxFeedItems: 10,
    playTones: tones => sounds.push(tones), prepareAudio() {}, saveFeed() {}, renderNotificationFeed() {},
    bellUnread: 0, renderBell() {}, document: { querySelector: node }, burstBellSparks() {},
    element: node, toastStackElement: node(), window: { setTimeout() {} }
  };
  const soundFrom = html.indexOf("    function playBellSound(");
  const notifyFrom = html.indexOf("    function parlayNotificationLink(");
  runInNewContext(html.slice(soundFrom, html.indexOf("    // True once a pick's stat reached", soundFrom)) +
    html.slice(notifyFrom, html.indexOf("    let bellUnread =", notifyFrom)), c);
  c.pushNotification("suggestion", "New suggestions");
  c.pushNotification("score", "Goal reached");
  assert.equal(sounds.length, 2);
  assert.notDeepEqual(sounds[0], sounds[1]);
  assert.ok(sounds[0].every((tone, index, tones) => index === 0 ||
    tone.freq > tones[index - 1].freq && tone.at > tones[index - 1].at), "suggestion tones rise in pitch over time");
  c.settings.alerts.suggestion = false;
  c.pushNotification("suggestion", "Muted category");
  assert.equal(sounds.length, 2);
});

test("in-app suggestion alerts persist seen picks, respect the toggle and use the cross-tab lock", async () => {
  const storage = new Map();
  const alerts = [];
  let locks = 0;
  const c = {
    parlayAlerts: { ...parlayAlerts, suggestionAlertsPaused: false }, settings: { alerts: { suggestion: true } }, bestParlayState: { data: alertData() },
    document: { hidden: false }, embedMode: false, parlayLegTarget: () => 2, isBestParlayRemoved: () => false,
    navigator: { locks: { async request(name, callback) { locks++; return callback(); } } },
    localStorage: { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value), removeItem: key => storage.delete(key) },
    pushNotification: (kind, text) => alerts.push({ kind, text })
  };
  const from = html.indexOf('    const bestParlayAlertStorageKey =');
  const end = html.indexOf('    async function loadBestParlay(', from);
  runInNewContext(html.slice(from, end), c);
  await c.announceBestParlaySuggestions(c.bestParlayState.data);
  c.bestParlayState.data = alertData([alertLeg("Alpha"), alertLeg("Bravo")]);
  await c.announceBestParlaySuggestions(c.bestParlayState.data);
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].kind, "suggestion");
  assert.match(alerts[0].text, /New parlay suggestions/);
  await c.announceBestParlaySuggestions(c.bestParlayState.data);
  assert.equal(alerts.length, 1);
  c.settings.alerts.suggestion = false;
  await c.announceBestParlaySuggestions(c.bestParlayState.data);
  assert.equal(storage.size, 0);
  c.settings.alerts.suggestion = true;
  await c.announceBestParlaySuggestions(c.bestParlayState.data);
  assert.equal(alerts.length, 1, "reenabling seeds current suggestions without a burst");
  assert.equal(locks, 5);
});

test("closed-app parlay checks run without tracked players, survive restarts and retry failed delivery", async () => {
  let now = alertNow;
  let result = alertData();
  let fetches = 0;
  let expired = false;
  const accepted = [];
  const errors = [];
  const user = { userKey: "test", data: {
    push: JSON.stringify([{ endpoint: "test" }]),
    "courtside.settings.v1": JSON.stringify({ parlayBook: "fanduel", parlayStrategy: "standard", parlayLegs: 2, muted: true })
  } };
  const c = {
    parlayAlerts, states: new Map(), forgetFinishedPicks() {},
    breakUntil: value => Number(value) || 0, breakDataKey: "break", pushDataKey: "push", parlayAlertDataKey: "seen", parlayAlertTicketsKey: "tickets",
    getSubscription: async () => expired ? { status: "expired" } : null,
    getUserData: async () => user.data,
    Date: class extends Date { static now() { return now; } },
    updateUserData: async (key, body, internal) => { assert.equal(internal, true); Object.assign(user.data, body.data); },
    deliver: async (key, subs, message) => {
      const stored = JSON.parse(user.data.tickets);
      assert.ok(stored.some(ticket => message.url.includes(ticket.id)), "exact ticket is saved before push delivery");
      accepted.push(message); return 1;
    },
    console: { error: (...args) => errors.push(args.join(" ")) }
  };
  const from = serverSource.indexOf("async function checkParlaySuggestions(");
  const end = serverSource.indexOf("// The same pick can be in several parlays", from);
  runInNewContext(serverSource.slice(from, end), c);
  const check = () => c.checkUser(user, null, async settings => {
    assert.equal(settings.parlayBook, "fanduel"); fetches++; return result;
  });
  await check();
  assert.ok(user.data.seen);
  result = alertData([alertLeg("Alpha"), alertLeg("Bravo")]);
  await check();
  assert.equal(fetches, 1, "unchanged selections are checked at most once a minute");
  now += 60000;
  await check();
  assert.equal(accepted.length, 1);
  assert.equal(accepted[0].silent, true);
  c.states.clear();
  await check();
  assert.equal(accepted.length, 1, "server restart uses the saved baseline");
  const beforeFailure = user.data.seen;
  result = alertData([alertLeg("Alpha"), alertLeg("Charlie")]);
  now += 60000;
  c.deliver = async () => 0;
  await check();
  assert.equal(user.data.seen, beforeFailure);
  assert.match(errors[0], /did not accept the new parlay alert/);
  now += 60000;
  c.deliver = async (key, subs, message) => { accepted.push(message); return 1; };
  await check();
  assert.equal(accepted.length, 2);
  now += 60000;
  result = alertData([alertLeg("Alpha"), alertLeg("Delta")]);
  c.getUserData = async () => ({ ...user.data, push: "[]" });
  await check();
  assert.equal(accepted.length, 2, "unsubscribing during an odds request prevents delivery");
  c.getUserData = async () => user.data;
  const count = fetches;
  expired = true;
  now += 60000;
  await check();
  expired = false;
  user.data.break = now + 60000;
  await check();
  assert.equal(fetches, count);
  user.data.break = 0;
  user.data["courtside.settings.v1"] = JSON.stringify({ parlayBook: "fanduel", alerts: { suggestion: false } });
  await check();
  assert.equal(fetches, count);
  assert.equal(user.data.seen, null);
});

test("slow parlay odds checks do not block or overlap the live-score notification loop", async () => {
  let release;
  const pending = new Promise(resolve => { release = resolve; });
  let liveChecks = 0, parlayChecks = 0;
  const c = {
    running: false, parlayRunning: false, listPushUsers: async () => [{ userKey: "test" }],
    checkUser: async (user, game, parlay) => {
      if (parlay) { parlayChecks++; await pending; }
      else liveChecks++;
    },
    console
  };
  const from = serverSource.indexOf("async function runParlayChecks(");
  runInNewContext(serverSource.slice(from, serverSource.indexOf("export function startPushChecker(", from)), c);
  await c.runChecks(() => {}, () => {});
  await c.runChecks(() => {}, () => {});
  assert.equal(liveChecks, 2);
  assert.equal(parlayChecks, 1);
  release();
  await settle();
  assert.equal(c.parlayRunning, false);
});

test("background suggestions use the saved sportsbook, sports, game mode and strategy", async () => {
  const calls = [];
  const c = {
    bestParlayMarkets: { basketball_nba: ["player_points", "player_assists"], icehockey_nhl: ["player_points", "player_assists"] },
    gameTotalMarkets: new Set(["totals", "team_totals"]), tennisSupport: require("./tennis.js"), parlayBooks: new Set(["fanduel"]), parlayAlerts: { ...parlayAlerts, suggestionsPaused: false, suggestionAlertsPaused: false },
    bestParlayFor: async (...args) => { calls.push(args); return alertData(); },
    bestParlayForAllSports: async (...args) => { calls.push(args); return alertData(); },
    smartTicket: data => ({ ...data, smart: true })
  };
  const from = httpSource.indexOf("async function parlayForAlerts(");
  runInNewContext(httpSource.slice(from, httpSource.indexOf("const rateWindowMs", from)), c);
  const settings = { parlayBook: "fanduel", parlaySports: ["icehockey_nhl"], parlaySide: "under", parlayGames: "upcoming", parlayStrategy: "standard" };
  await c.parlayForAlerts(settings);
  assert.deepEqual(JSON.parse(JSON.stringify(calls[0])), ["icehockey_nhl", "fanduel", true,
    { sideFilter: "under", rankBy: "live-performance", gameFilter: "upcoming", smart: false, totals: true, period: "slate", timeZone: "UTC", stat: "" }]);
  assert.equal((await c.parlayForAlerts({ parlayBook: "fanduel" })).smart, undefined, "Standard is the default");
  assert.equal(calls[1][5], "live");
  assert.equal(calls[1][6], false);
  assert.equal(calls[1][7], true, "totals ride along unless turned off");
  assert.deepEqual(Array.from(calls[1][4]), ["basketball_nba", "icehockey_nhl"]);
  assert.equal((await c.parlayForAlerts({ parlayBook: "fanduel", parlayStrategy: "smart" })).smart, undefined, "an old saved default is not a choice");
  assert.equal((await c.parlayForAlerts({ parlayBook: "fanduel", parlayStrategy: "smart", parlayStrategyChosen: true })).smart, true);
  assert.equal(calls[3][6], true);
  await c.parlayForAlerts({ ...settings, parlayTotals: false });
  assert.equal(calls[4][3].totals, false, "the props-only preference reaches the builder");
  await c.parlayForAlerts({ ...settings, parlayTotals: "only", parlayPeriod: "week", parlayTimeZone: "America/New_York" });
  assert.equal(calls[5][3].totals, "only");
  assert.equal(calls[5][3].period, "week");
  assert.equal(calls[5][3].timeZone, "America/New_York");
  await c.parlayForAlerts({ ...settings, parlayStat: "player_assists" });
  assert.equal(calls[6][3].stat, "player_assists");
  await c.parlayForAlerts({ ...settings, parlayStat: "player_assists", parlayTotals: "only" });
  assert.equal(calls[7][3].stat, "", "totals-only temporarily ignores the stat selection");
  assert.equal(await c.parlayForAlerts({ ...settings, parlaySports: [] }), null);
  assert.equal(await c.parlayForAlerts({ ...settings, parlayBook: "" }), null);
  assert.equal(calls.length, 8);
  assert.equal(await c.parlayForAlerts({ ...settings, parlaySports: ["tennis"] }), null);
  c.bestParlayMarkets.tennis_atp_open = [];
  await c.parlayForAlerts({ ...settings, parlaySports: ["tennis"] });
  assert.equal(calls[8][0], "tennis_atp_open");
});

test("paused suggestions do not build background tickets or open old notification snapshots", async () => {
  const messages = [];
  const c = {
    parlayAlerts, bestParlayFor() { throw new Error("Must not build suggestions"); },
    console: { error() {} }, showBanner: message => messages.push(message)
  };
  const from = httpSource.indexOf("async function parlayForAlerts(");
  runInNewContext(httpSource.slice(from, httpSource.indexOf("const rateWindowMs", from)), c);
  assert.equal(await c.parlayForAlerts({}), null);
  const open = html.indexOf("    const pendingParlayAlertKey =");
  runInNewContext(html.slice(open, html.indexOf("    // A short note that the picks are in the tracker", open)), c);
  await c.openParlayNotification("12345678-1234-1234-1234-123456789abc", {});
  assert.match(messages[0], /paused/i);
});

test("suggestion push retains the ticket ID when opening existing or closed windows", async () => {
  const events = {}, shown = [], opened = [];
  let pending, windows = [];
  const c = { self: {
    addEventListener: (kind, handler) => { events[kind] = handler; },
    registration: { showNotification: async (title, options) => { shown.push({ title, options }); } },
    clients: { matchAll: async () => windows, openWindow: async url => opened.push(url) }
  } };
  const source = /const serviceWorker = `([\s\S]*?)`;/m.exec(httpSource)[1];
  runInNewContext(source, c);
  const data = { title: "New parlay suggestions", body: "Two picks", tag: "wb-parlay-suggestions", url: "/?parlayAlert=12345678-1234-1234-1234-123456789abc#tracker-dock", silent: true };
  events.push({ data: { json: () => data }, waitUntil: work => { pending = work; } });
  await pending;
  assert.equal(shown[0].options.silent, true);
  const click = () => events.notificationclick({ notification: { close() {}, data: shown[0].options.data }, waitUntil: work => { pending = work; } });
  click();
  await pending;
  assert.deepEqual(opened, [data.url]);
  let focused = false;
  windows = [{ focus() {}, navigate: async url => { assert.equal(url, data.url); return { focus: () => { focused = true; } }; } }];
  click();
  await pending;
  assert.equal(focused, true);
});

test("notification clicks use saved picks, persist tracking, and keep the ticket through sign-in", async () => {
  const storage = new Map(), session = new Map(), added = [], redirects = [], errors = [], reviews = [];
  const id = "12345678-1234-1234-1234-123456789abc";
  const ticket = { id, createdAt: Date.now(), sport: "basketball_nba", book: "fanduel",
    legs: [alertLeg("Alpha", { sport: "basketball_nba" }), alertLeg("Bravo", { sport: "basketball_nba", side: "under", price: 1.8 })] };
  const c = {
    parlayAlerts: { ...parlayAlerts, suggestionsPaused: false, suggestionAlertsPaused: false }, URL, URLSearchParams, location: { href: `https://example.test/?parlayAlert=${id}`, search: "" },
    history: { replaceState() {} }, navigator: { locks: { request: async (key, add) => add() } },
    window: { wiselyPremium: false, location: { assign: url => redirects.push(url) } },
    sessionStorage: { getItem: key => session.get(key), setItem: (key, value) => session.set(key, value), removeItem: key => session.delete(key) },
    localStorage: { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value) },
    sportsbookTitles: new Map([["fanduel", "FanDuel"]]), bestParlayPicks: legs => legs.map(leg => ({ identity: leg.player })),
    trackerStorageKey: "trackers", parlayStorageKey: "parlays", trackers: [], parlays: [], trackerStats: { PTS: {} },
    trackerPanelOpen: false, revealTrackerParlay() {}, showTrackedToast() {},
    startParlayReview: (parlay, keys) => reviews.push([parlay.id, keys.length]),
    getJson: async path => { assert.equal(path, `/api/parlay-alert?id=${id}`); return ticket; },
    trackBestParlayPicks: (legs, data, whole) => {
      added.push({ legs, data, whole, prior: c.trackers }); c.trackers = legs; c.parlays = [{ id: "tracked" }];
      return { parlay: c.parlays[0], added: legs, created: true };
    },
    console: { error() {} }, showBanner: message => errors.push(message)
  };
  const validFrom = html.indexOf("    function validStoredTracker(");
  runInNewContext(html.slice(validFrom, html.indexOf("    function readTrackers()", validFrom)), c);
  const from = html.indexOf("    const pendingParlayAlertKey =");
  runInNewContext(html.slice(from, html.indexOf("    // A short note that the picks are in the tracker", from)), c);
  await c.openParlayNotification(id, ticket);
  assert.deepEqual(redirects, ["/login#signup"]);
  assert.equal(added.length, 0);
  assert.equal(JSON.parse(session.values().next().value).ticket.id, id);
  c.window.wiselyPremium = true;
  c.window.wiselyUser = "tester";
  c.resumeParlayNotification();
  await settle();
  assert.equal(added.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(added[0].legs)), ticket.legs, "the snapshot, not a refreshed suggestion, is tracked");
  assert.equal(added[0].data.notificationId, id);
  assert.equal(added[0].whole, true);
  assert.deepEqual(reviews, [["tracked", 2]], "the added picks go to the expert review");
  assert.equal(session.size, 0);
  assert.equal(JSON.parse(storage.get("trackers"))[1].price, 1.8);
  storage.set("trackers", JSON.stringify([
    { key: "valid", name: "Saved", stat: "PTS", target: 10, home: "Home", away: "Away", date: "2026-01-01" },
    { key: "screenshot_old", name: "Old screenshot", stat: "screenshot", target: 10 }
  ]));
  await c.openParlayNotification(id);
  assert.equal(added.length, 2, "push resolves its own saved snapshot");
  assert.equal(added[1].prior.length, 1, "unsupported old screenshot entries are not reloaded");
  assert.equal(added[1].prior[0].key, "valid");
  await c.openParlayNotification(id, { ...ticket, createdAt: Date.now() - 25 * 3600000 });
  assert.equal(added.length, 2);
  assert.match(errors.pop(), /expired/);
  c.getJson = async () => { throw new Error("Notification unavailable"); };
  await c.openParlayNotification(id);
  assert.equal(added.length, 2);
  assert.equal(errors.pop(), "Notification unavailable");
});

test("toast and bell links act on their own notification snapshot", () => {
  let click;
  const opened = [];
  const from = html.indexOf("    function parlayNotificationLink(");
  const c = {
    element: () => ({ addEventListener: (kind, action) => { click = action; } }),
    setBellOpen() {}, openParlayNotification: (...args) => opened.push(args)
  };
  runInNewContext(html.slice(from, html.indexOf("    function pushNotification(", from)), c);
  const ticket = { id: "notified-ticket" };
  const link = c.parlayNotificationLink({ kind: "suggestion", text: "Add this parlay", ticket });
  assert.equal(link.href, "#tracker-dock");
  let prevented = false;
  click({ preventDefault: () => { prevented = true; } });
  assert.equal(prevented, true);
  assert.deepEqual(opened, [["notified-ticket", ticket]]);
});

test("game and team total picks settle from the live score without a box-score player", async () => {
  const { trackerAlerts } = await import("./push.mjs");
  const game = (home, away, state = "in") => ({ state, teams: [
    { homeAway: "home", score: String(home), players: [] },
    { homeAway: "away", score: String(away), players: [] }
  ] });
  const total = { key: "g1", sport: "basketball_nba", name: "Boston Celtics vs New York Knicks",
    home: "Boston Celtics", away: "New York Knicks", stat: "GPTS", target: 221 };
  const first = trackerAlerts(total, null, game(55, 50));
  assert.equal(first.next.current, 105);
  assert.equal(first.messages.length, 0);
  const hit = trackerAlerts(total, first.next, game(112, 110));
  assert.ok(hit.messages.some(message => message.title.includes("Target hit") && message.body.includes("game total points")));
  const team = { key: "t1", sport: "basketball_nba", name: "New York Knicks",
    home: "Boston Celtics", away: "New York Knicks", stat: "TPTS", target: 111, side: "under" };
  const start = trackerAlerts(team, null, game(55, 50));
  assert.equal(start.next.current, 50, "a team total follows that team's side of the score");
  const final = trackerAlerts(team, start.next, game(120, 108, "post"));
  assert.ok(final.messages.some(message => message.title.includes("pick hit") && message.body.includes("Under 110.5")));
  assert.ok(!final.messages.some(message => message.title.includes("no action")), "score picks are never voided for a missing player");
});
