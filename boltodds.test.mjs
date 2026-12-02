import { test } from "node:test";
import assert from "node:assert/strict";
import { americanToDecimal, boltSports, createBoltFeed, easternTime, eventId } from "./boltodds.mjs";

const now = Date.parse("2026-11-01T18:00:00Z");
const outcome = (player, side, line, odds, name = "Points") => [`${player} ${side} ${line} ${name}`, {
  odds, link: `https://sportsbook.example/${encodeURIComponent(player)}/${side}/${line}`,
  outcome_name: name, outcome_line: line, outcome_over_under: side, outcome_target: player
}];
const game = (sportsbook, outcomes, extra = {}) => ({
  timestamp: "2026-11-01T17:59:00Z",
  action: "initial_state",
  data: {
    sport: "NBA", sportsbook, game: "Los Angeles Lakers vs Toronto Raptors, 2026-11-01, 9a1b256ccd67",
    home_team: "Los Angeles Lakers", away_team: "Toronto Raptors",
    info: { when: "2026-11-01, 09:12 PM", link: `https://${sportsbook}.example/event` },
    outcomes: Object.fromEntries(outcomes), ...extra
  }
});

class FakeSocket {
  static last = null;
  constructor(url) {
    this.url = url;
    this.sent = [];
    this.listeners = {};
    FakeSocket.last = this;
  }
  addEventListener(type, listener) { this.listeners[type] = listener; }
  send(text) { this.sent.push(JSON.parse(text)); }
  close() {}
  emit(payload) { this.listeners.message({ data: new TextEncoder().encode(JSON.stringify(payload)).buffer }); }
}

function feed(snapshot, options = {}) {
  const calls = [];
  const fetchImpl = async url => {
    calls.push(String(url));
    const path = new URL(url).pathname;
    const body = path.endsWith("get_games")
      ? { a: { sport: "NBA" }, b: { sport: "NFL" }, c: { sport: "UFC" } }
      : snapshot;
    return { ok: true, status: 200, json: async () => body };
  };
  return { calls, bolt: createBoltFeed({ key: "test-key", fetchImpl, WebSocketImpl: FakeSocket, now: () => now, sleep: async () => {}, log: { error() {} }, ...options }) };
}

test("prices convert from American odds and start times from US Eastern", () => {
  assert.equal(americanToDecimal("-180"), 1.5556);
  assert.equal(americanToDecimal("+245"), 3.45);
  assert.equal(americanToDecimal("EVEN"), null);
  assert.equal(americanToDecimal(""), null);
  assert.equal(easternTime("2026-11-01, 09:12 PM"), "2026-11-02T02:12:00.000Z");
  assert.equal(easternTime("2026-07-04, 01:05 PM"), "2026-07-04T17:05:00.000Z");
  assert.equal(easternTime("2026-11-02, 12:30 AM"), "2026-11-02T05:30:00.000Z");
  assert.equal(easternTime("soon"), "");
  assert.match(eventId("basketball_nba", "A vs B"), /^[a-f0-9]{40}$/);
});

test("sports default to the three the Trial plan streams, and can be configured", () => {
  assert.deepEqual(boltSports(""), ["basketball_nba", "americanfootball_nfl", "icehockey_nhl"]);
  assert.deepEqual(boltSports("NBA, soccer_epl, nope, NBA"), ["basketball_nba", "soccer_epl"]);
});

test("snapshots answer in The Odds API's shape with main and one-sided alternate lines", async () => {
  const { bolt, calls } = feed([
    game("draftkings", [
      outcome("Luka Doncic", "Over", 39.5, "-120"), outcome("Luka Doncic", "Under", 39.5, "-110"),
      outcome("Luka Doncic", "Over", 29.5, "-900"), outcome("Luka Doncic", "Over", 9.5, ""),
      outcome("Los Angeles Lakers", "Over", 110.5, "-110"), outcome("Austin Reaves", "Over", 6.5, "-115", "Rebounds")
    ]),
    game("caesars", [outcome("Luka Doncic", "Over", 39.5, "-125"), outcome("Luka Doncic", "Under", 39.5, "-105")]),
    game("circa", [outcome("Luka Doncic", "Over", 39.5, "-120"), outcome("Luka Doncic", "Under", 39.5, "-110")])
  ]);
  const sports = await bolt.request("sports/");
  assert.deepEqual(sports.map(sport => [sport.key, sport.active]), [["basketball_nba", true], ["americanfootball_nfl", false], ["icehockey_nhl", false]]);
  const snapshotUrl = new URL(calls.find(url => url.includes("/snapshot")));
  assert.deepEqual(snapshotUrl.searchParams.getAll("sports"), ["NBA", "NFL"], "only scheduled sports are loaded");

  const [event] = await bolt.request("sports/basketball_nba/events");
  assert.deepEqual(event, {
    id: eventId("basketball_nba", "Los Angeles Lakers vs Toronto Raptors, 2026-11-01, 9a1b256ccd67"), sport_key: "basketball_nba", sport_title: "NBA",
    commence_time: "2026-11-02T02:12:00.000Z", home_team: "Los Angeles Lakers", away_team: "Toronto Raptors"
  });
  assert.match(event.id, /^[a-f0-9-]{20,}$/, "fits the server's event id check");

  const odds = await bolt.request(`sports/basketball_nba/events/${event.id}/odds/`, { markets: "player_points,player_points_alternate" });
  assert.deepEqual(odds.bookmakers.map(book => book.key), ["draftkings", "williamhill_us"], "unknown books are left out");
  const [main, alternate] = odds.bookmakers[0].markets;
  assert.equal(main.key, "player_points");
  assert.deepEqual(main.outcomes.map(item => [item.name, item.description, item.point, item.price]),
    [["Over", "Luka Doncic", 39.5, 1.8333], ["Under", "Luka Doncic", 39.5, 1.9091]]);
  assert.equal(main.outcomes[0].link, "https://sportsbook.example/Luka%20Doncic/Over/39.5");
  assert.deepEqual(alternate.outcomes.map(item => [item.description, item.point]), [["Luka Doncic", 29.5]], "suspended lines and team totals are dropped");
  assert.equal(odds.bookmakers[0].link, "https://draftkings.example/event");

  const onlyMain = await bolt.request(`sports/basketball_nba/events/${event.id}/odds/`, { markets: "player_points", bookmakers: "draftkings" });
  assert.deepEqual(onlyMain.bookmakers.map(book => [book.key, book.markets.map(market => market.key)]), [["draftkings", ["player_points"]]]);
  await assert.rejects(bolt.request("sports/basketball_nba/events/nope/odds/"), { status: 404 });
});

test("the stream subscribes, applies line updates, suspensions and removals", async () => {
  const { bolt } = feed([game("draftkings", [outcome("Luka Doncic", "Over", 39.5, "-120"), outcome("Luka Doncic", "Under", 39.5, "-110")])]);
  await bolt.start();
  const socket = FakeSocket.last;
  assert.equal(socket.binaryType, "arraybuffer");
  socket.emit({ action: "socket_connected" });
  assert.equal(socket.sent[0].action, "subscribe");
  assert.deepEqual(socket.sent[0].filters.sports, ["NBA", "NFL", "NHL"]);

  const [event] = await bolt.request("sports/basketball_nba/events");
  const prices = async () => (await bolt.request(`sports/basketball_nba/events/${event.id}/odds/`, { markets: "player_points" }))
    .bookmakers.flatMap(book => book.markets.flatMap(market => market.outcomes.map(item => `${item.name} ${item.price}`)));
  socket.emit([{ ...game("draftkings", [outcome("Luka Doncic", "Over", 39.5, "+100")]), action: "line_update" }]);
  assert.deepEqual(await prices(), ["Over 2", "Under 1.9091"]);
  socket.emit({ ...game("draftkings", [outcome("Luka Doncic", "Under", 39.5, null)]), action: "line_update" });
  assert.deepEqual(await prices(), [], "a suspended side leaves no two-sided main line");
  socket.emit({ ...game("draftkings", []), action: "game_removed" });
  assert.deepEqual(await bolt.request("sports/basketball_nba/events"), []);
});

test("a failed load is not retried for a minute, so requests can't burn snapshot tokens", async () => {
  let clock = now;
  let calls = 0;
  const bolt = createBoltFeed({
    key: "bad", now: () => clock, log: { error() {} }, WebSocketImpl: FakeSocket,
    fetchImpl: async () => { calls += 1; return { ok: false, status: 401, json: async () => ({}) }; }
  });
  await assert.rejects(bolt.request("sports/"), { status: 503 });
  await assert.rejects(bolt.request("sports/"), /reconnecting/);
  assert.equal(calls, 1);
  clock += 61_000;
  await assert.rejects(bolt.request("sports/"), { status: 503 });
  assert.equal(calls, 2);
});
