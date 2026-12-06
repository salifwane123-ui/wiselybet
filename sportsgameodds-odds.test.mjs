import { test } from "node:test";
import assert from "node:assert/strict";
import { createSportsGameOdds } from "./sportsgameodds-odds.mjs";

const now = Date.parse("2026-12-06T12:00:00Z");
const updated = new Date(now - 60_000).toISOString();
const home = { teamID: "BOSTON", names: { long: "Boston Celtics" } };
const away = { teamID: "NEW_YORK", names: { long: "New York Knicks" } };
const event = {
  eventID: "ABC123", leagueID: "NBA", teams: { home, away },
  status: { startsAt: "2026-12-06T13:00:00Z", cancelled: false, ended: false, live: false },
  players: { JAYLEN: { name: "Jaylen Brown" } },
  odds: {
    over: { periodID: "game", playerID: "JAYLEN", statID: "points", betTypeID: "ou", sideID: "over",
      byBookmaker: { draftkings: { available: true, odds: "-110", overUnder: "22.5", lastUpdatedAt: updated,
        altLines: [{ available: true, odds: "+120", overUnder: "24.5", lastUpdatedAt: updated }] } } },
    under: { periodID: "game", playerID: "JAYLEN", statID: "points", betTypeID: "ou", sideID: "under",
      byBookmaker: { draftkings: { available: true, odds: "-105", overUnder: "22.5", lastUpdatedAt: updated },
        fanduel: { available: false, odds: "+110", overUnder: "22.5", lastUpdatedAt: updated } } }
  }
};

function setup(row = event) {
  let fetches = 0;
  const cache = new Map();
  const client = {
    cached: async (key, ttl, load) => {
      if (!cache.has(key)) cache.set(key, await load());
      return cache.get(key);
    },
    request: async () => { fetches++; return { data: row ? [row] : [] }; },
    pages: async () => [row]
  };
  return { odds: createSportsGameOdds({ client, now: () => now }), fetches: () => fetches };
}

test("normalizes sportsbook lines, filters unavailable quotes and shares event fetches", async () => {
  const { odds, fetches } = setup();
  const params = { markets: "player_points,player_points_alternate" };
  const result = await odds.eventOdds("basketball_nba", "ABC123", params);
  assert.equal(result.home_team, "Boston Celtics");
  assert.equal(result.bookmakers.length, 1);
  const [main, alternate] = result.bookmakers[0].markets;
  assert.equal(main.key, "player_points");
  assert.equal(main.outcomes.length, 2);
  assert.deepEqual(main.outcomes.map(({ name, point }) => [name, point]), [["Over", 22.5], ["Under", 22.5]]);
  assert.equal(alternate.key, "player_points_alternate");
  assert.equal(alternate.outcomes[0].point, 24.5);
  assert.equal(result.providerFetchedAt, new Date(now).toISOString());
  await odds.eventOdds("basketball_nba", "ABC123", { markets: "player_points", bookmakers: "fanduel" });
  assert.equal(fetches(), 1);
});

test("missing and stale events fail safely without fabricating quotes", async () => {
  await assert.rejects(setup(null).odds.eventOdds("basketball_nba", "ABC123", { markets: "player_points" }),
    error => error.status === 404);
  const old = structuredClone(event);
  old.odds.over.byBookmaker.draftkings.lastUpdatedAt = "2026-12-06T11:00:00Z";
  old.odds.under.byBookmaker.draftkings.available = false;
  const result = await setup(old).odds.eventOdds("basketball_nba", "ABC123", { markets: "player_points" });
  assert.deepEqual(result.bookmakers, []);
});

test("NFL touchdown yes/no and team totals retain the correct player, team, line and side", async () => {
  const nfl = { ...structuredClone(event), leagueID: "NFL", odds: {
    yes: { periodID: "game", playerID: "JAYLEN", statID: "touchdowns", betTypeID: "yn", sideID: "yes",
      byBookmaker: { draftkings: { available: true, odds: "+115", lastUpdatedAt: updated } } },
    no: { periodID: "game", playerID: "JAYLEN", statID: "touchdowns", betTypeID: "yn", sideID: "no",
      byBookmaker: { draftkings: { available: true, odds: "-160", lastUpdatedAt: updated } } },
    total: { periodID: "game", statID: "points", statEntityID: "home", betTypeID: "ou", sideID: "over",
      byBookmaker: { draftkings: { available: true, odds: "-110", overUnder: "24.5", lastUpdatedAt: updated } } }
  } };
  const { odds } = setup(nfl);
  const result = await odds.eventOdds("americanfootball_nfl", "ABC123", { markets: "player_anytime_td,team_totals" });
  const markets = Object.fromEntries(result.bookmakers[0].markets.map(market => [market.key, market.outcomes]));
  assert.deepEqual(markets.player_anytime_td.map(({ name, point, description }) => [name, point, description]),
    [["Over", 0.5, "Jaylen Brown"], ["Under", 0.5, "Jaylen Brown"]]);
  assert.equal(markets.team_totals[0].description, "Boston Celtics");
  assert.equal(markets.team_totals[0].point, 24.5);
});
