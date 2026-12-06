import { test } from "node:test";
import assert from "node:assert/strict";
import { createBallDontLieOdds } from "./balldontlie-odds.mjs";
import { createBallDontLieLimiter } from "./balldontlie-limit.mjs";
import { createPlayerPerformance } from "./player-performance.mjs";

const now = Date.parse("2026-12-05T00:00:00Z");
const updated = "2026-12-04T23:59:00Z";
const game = { id: 123, datetime: "2026-12-05T01:00:00Z", date: "2026-12-05T01:00:00Z",
  status_state: "in_progress", home_team: { full_name: "Home Team" }, visitor_team: { full_name: "Away Team" } };
const prop = (line, over, under, extra = {}) => ({ game_id: 123, player_id: 9, vendor: "draftkings",
  prop_type: "points", line_value: String(line), market: { type: "over_under", over_odds: over, under_odds: under },
  updated_at: updated, ...extra });

function setup({ sport = "nba", odds = [], props = [], players = [{ id: 9, first_name: "Test", last_name: "Player" }] } = {}) {
  const calls = [];
  const fetcher = async (url, options) => {
    calls.push({ url, options });
    const path = url.pathname;
    const data = path.endsWith("/games") ? [game] : path.endsWith("/odds/player_props") ? props
      : path.endsWith("/players") ? players : path.endsWith("/odds") ? odds : null;
    assert.ok(data, `Unexpected request ${path}`);
    return { ok: true, json: async () => ({ data, meta: { per_page: 100 } }) };
  };
  return { provider: createBallDontLieOdds({ apiKey: "test-key", fetcher, now: () => now }), calls,
    sport: sport === "nba" ? "basketball_nba" : "americanfootball_nfl" };
}

test("NBA games and live props map into tracker-compatible books and lines", async () => {
  const { provider, calls, sport } = setup({ props: [
    prop(24.5, -110, -110, { deeplinks: { selections: { over: { url: "https://sportsbook.example/selection" } } } }),
    prop(19.5, -220, 180), prop(18, -180, null, { market: { type: "milestone", odds: -180 } }),
    prop(25.5, -110, -110, { prop_type: "points_1q" })
  ] });
  const events = await provider.events(sport);
  assert.equal(events[0].home_team, "Home Team");
  assert.equal(events[0].id, "123");
  const result = await provider.eventOdds(sport, "123", { markets: "player_points,player_points_alternate" });
  const book = result.bookmakers[0];
  assert.equal(book.key, "draftkings");
  assert.deepEqual(book.markets.map(item => item.key), ["player_points", "player_points_alternate"]);
  assert.equal(book.markets[0].last_update, updated);
  assert.equal(result.oddsExpiresAt, "2026-12-05T00:05:00.000Z");
  assert.equal(book.markets[0].outcomes[0].description, "Test Player");
  assert.equal(book.markets[0].outcomes[0].point, 24.5);
  assert.equal(book.markets[0].outcomes[0].price, 1 + 100 / 110);
  assert.equal(book.markets[0].outcomes[0].link, "https://sportsbook.example/selection");
  assert.equal(book.markets[1].outcomes[0].point, 19.5);
  assert.equal(calls.filter(call => call.url.pathname.endsWith("/games")).length, 1);
  assert.equal(calls.find(call => call.url.pathname.endsWith("/player_props")).url.searchParams.get("game_id"), "123");
  assert.ok(calls.every(call => call.options.headers.Authorization === "test-key"));
});

test("NFL game odds and props preserve sides, prices and source timestamps", async () => {
  const { provider, sport, calls } = setup({ sport: "nfl", odds: [{
    game_id: 123, vendor: "caesars", moneyline_home_odds: -200, moneyline_away_odds: 170,
    total_value: "45.5", total_over_odds: -110, total_under_odds: 100, updated_at: updated
  }], props: [prop(85.5, -115, -110, { prop_type: "rushing_yards", vendor: "fanduel" })] });
  const result = await provider.eventOdds(sport, "123", { markets: "h2h,totals,player_rush_yds" });
  const caesars = result.bookmakers.find(book => book.key === "williamhill_us");
  assert.equal(caesars.markets.find(market => market.key === "h2h").outcomes[0].name, "Home Team");
  assert.equal(caesars.markets.find(market => market.key === "totals").outcomes[1].price, 2);
  const player = result.bookmakers.find(book => book.key === "fanduel").markets[0];
  assert.equal(player.key, "player_rush_yds");
  assert.equal(player.outcomes[0].point, 85.5);
  assert.equal(calls.find(call => call.url.pathname.endsWith("/odds")).url.searchParams.get("game_ids[]"), "123");
});

test("unsupported markets and missing credentials fail explicitly", async () => {
  const { provider, sport } = setup();
  await assert.rejects(() => provider.eventOdds(sport, "123", { markets: "team_totals" }), /not available/);
  const noKey = createBallDontLieOdds({ now: () => now });
  await assert.rejects(() => noKey.events(sport), /not configured/);
});

test("provider access, invalid responses and unmatched players do not invent odds", async () => {
  const denied = createBallDontLieOdds({ apiKey: "key", now: () => now,
    fetcher: async () => ({ ok: false, status: 401 }) });
  await assert.rejects(() => denied.events("basketball_nba"), /GOAT/);
  const broken = createBallDontLieOdds({ apiKey: "key", now: () => now,
    fetcher: async () => ({ ok: true, json: async () => ({ data: [], meta: { next_cursor: 0 } }) }) });
  await assert.rejects(() => broken.events("basketball_nba"), /pagination/);
  const missing = setup({ props: [prop(24.5, -110, -110)], players: [] });
  await assert.rejects(() => missing.provider.eventOdds(missing.sport, "123", { markets: "player_points" }), /names/);
});

test("expired live quotes and incomplete or wrong-game prices are not shown", async () => {
  const { provider, sport } = setup({ props: [
    prop(20.5, -110, -110, { updated_at: "2026-12-04T23:40:00Z" }),
    prop(21.5, -110, -110, { game_id: 999 }),
    prop(22.5, -110, null)
  ] });
  const result = await provider.eventOdds(sport, "123", { markets: "player_points" });
  assert.deepEqual(result.bookmakers, []);
});

test("odds and statistics share the same rolling request budget", async () => {
  let time = now;
  const reserve = createBallDontLieLimiter(() => time);
  const calls = [];
  const fetcher = async url => {
    calls.push(url.pathname);
    const data = url.pathname.endsWith("/games") ? [game]
      : url.pathname.endsWith("/players/active") ? [{ id: 9, first_name: "Test", last_name: "Player", team: { full_name: "Home Team" } }]
        : [];
    return { ok: true, json: async () => ({ data, meta: {} }) };
  };
  const odds = createBallDontLieOdds({ apiKey: "test", now: () => time, reserve, fetcher });
  const performance = createPlayerPerformance({ apiKey: "test", now: () => time, reserve, fetcher });
  await odds.events("basketball_nba");
  await performance({ sport: "basketball_nba", player: "Test Player", home: "Home Team", away: "Away Team",
    start: "2026-12-05T01:00:00Z" });
  await odds.events("americanfootball_nfl");
  await assert.rejects(() => odds.eventOdds("basketball_nba", "123", { markets: "h2h" }), error => error.status === 429);
  assert.equal(calls.length, 4);
  time += 60_000;
  await odds.eventOdds("basketball_nba", "123", { markets: "h2h" });
  assert.equal(calls.length, 6);
});
