import { test } from "node:test";
import assert from "node:assert/strict";
import { createSportsGameOdds, sportsGameOddsSports } from "./sportsgameodds-odds.mjs";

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
        deeplink: "https://sportsbook.draftkings.com/?outcomes=main",
        altLines: [{ available: true, odds: "+120", overUnder: "24.5", lastUpdatedAt: updated },
          { available: true, odds: "+130", overUnder: "25.5", lastUpdatedAt: updated,
            deeplink: "https://sportsbook.draftkings.com/?outcomes=alt" },
          { available: true, odds: "+140", overUnder: "26.5", lastUpdatedAt: updated,
            deeplink: "https://sportsbook.draftkings.com/?outcomes=main" }] } } },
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
  assert.equal(main.outcomes[0].link, "https://sportsbook.draftkings.com/?outcomes=main");
  assert.equal(alternate.key, "player_points_alternate");
  assert.equal(alternate.outcomes[0].point, 24.5);
  assert.equal(alternate.outcomes[0].link, undefined);
  assert.equal(alternate.outcomes[1].link, "https://sportsbook.draftkings.com/?outcomes=alt");
  assert.equal(alternate.outcomes[2].link, undefined);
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

test("NHL player goals and hockey points use distinct full-game stats", async () => {
  const hockey = { ...structuredClone(event), leagueID: "NHL", odds: {} };
  const mappings = {
    points: "player_goals", "goals+assists": "player_points", assists: "player_assists",
    shots_onGoal: "player_shots_on_goal", blocks: "player_blocked_shots",
    "powerPlay_goals+assists": "player_power_play_points", goalie_saves: "player_total_saves"
  };
  for (const statID of Object.keys(mappings)) {
    hockey.odds[statID] = { periodID: "game", playerID: "JAYLEN", statEntityID: "home", statID, betTypeID: "ou",
      sideID: "over", byBookmaker: { draftkings: { available: true, odds: "-110", overUnder: "0.5", lastUpdatedAt: updated } } };
  }
  hockey.odds.period = { ...hockey.odds.points, periodID: "1p" };
  hockey.odds.total = { ...hockey.odds.points, playerID: undefined, statEntityID: "all", overUnder: "5.5" };
  const result = await setup(hockey).odds.eventOdds("icehockey_nhl", "ABC123", {
    markets: [...Object.values(mappings), "totals"].join(",")
  });
  const actual = Object.fromEntries(result.bookmakers[0].markets.map(market => [market.key, market.outcomes]));
  for (const market of Object.values(mappings)) {
    assert.equal(actual[market].length, 1);
    assert.equal(actual[market][0].description, "Jaylen Brown");
  }
  assert.equal(actual.totals.length, 1);
});

test("soccer uses only regulation and complete three-way moneylines", async () => {
  const soccer = { ...structuredClone(event), leagueID: "EPL", odds: {} };
  const quote = { available: true, odds: "-110", lastUpdatedAt: updated };
  for (const sideID of ["home", "away", "draw"]) {
    soccer.odds[sideID] = { periodID: "reg", statID: "points", betTypeID: "ml3way", sideID,
      byBookmaker: { draftkings: quote, ...(sideID !== "draw" ? { fanduel: quote } : {}) } };
  }
  soccer.odds.inverse = { ...soccer.odds.home, sideID: "not_draw" };
  soccer.odds.twoWay = { ...soccer.odds.home, betTypeID: "ml" };
  soccer.odds.fullGame = { ...soccer.odds.home, periodID: "game" };
  soccer.odds.total = { periodID: "reg", statID: "points", statEntityID: "all", betTypeID: "ou", sideID: "over",
    byBookmaker: { draftkings: { ...quote, overUnder: "2.5" } } };
  soccer.odds.fullGameTotal = { ...soccer.odds.total, periodID: "game",
    byBookmaker: { draftkings: { ...quote, overUnder: "3.5" } } };
  soccer.odds.player = { periodID: "game", playerID: "JAYLEN", statID: "shots", betTypeID: "ou", sideID: "over",
    byBookmaker: { draftkings: { ...quote, overUnder: "1.5" } } };
  const result = await setup(structuredClone(soccer)).odds.eventOdds("soccer_epl", "ABC123", { markets: "h2h,totals,player_shots" });
  assert.equal(result.bookmakers.length, 1);
  const actual = Object.fromEntries(result.bookmakers[0].markets.map(market => [market.key, market.outcomes]));
  assert.deepEqual(actual.h2h.map(outcome => outcome.name), ["Boston Celtics", "New York Knicks", "Draw"]);
  assert.deepEqual(actual.totals.map(outcome => outcome.point), [2.5]);
  assert.equal(actual.player_shots, undefined);
  soccer.odds.player.periodID = "reg";
  const regulation = await setup(soccer).odds.eventOdds("soccer_epl", "ABC123", { markets: "player_shots" });
  assert.equal(regulation.bookmakers[0].markets[0].outcomes[0].description, "Jaylen Brown");
});

test("each selected sport uses its SportsGameOdds league and rejects mismatched events", async () => {
  const leagues = {
    basketball_nba: "NBA", basketball_wnba: "WNBA", baseball_mlb: "MLB",
    americanfootball_nfl: "NFL", americanfootball_ncaaf: "NCAAF", icehockey_nhl: "NHL",
    tennis_atp_tour: "ATP", tennis_wta_tour: "WTA",
    soccer_epl: "EPL", soccer_spain_la_liga: "LA_LIGA", soccer_uefa_champs_league: "UEFA_CHAMPIONS_LEAGUE",
    soccer_usa_mls: "MLS", soccer_italy_serie_a: "IT_SERIE_A", soccer_germany_bundesliga: "BUNDESLIGA",
    soccer_france_ligue_one: "FR_LIGUE_1"
  };
  assert.deepEqual([...sportsGameOddsSports].sort(), Object.keys(leagues).sort());
  for (const [sport, league] of Object.entries(leagues)) {
    let requestedLeague;
    const row = { ...structuredClone(event), leagueID: league };
    const client = {
      cached: async (key, ttl, load) => load(),
      pages: async (path, params) => { requestedLeague = params.leagueID; return [row]; },
      request: async () => ({ data: [row] })
    };
    const odds = createSportsGameOdds({ client, now: () => now });
    assert.equal((await odds.events(sport))[0].id, row.eventID);
    assert.equal(requestedLeague, league);
    row.leagueID = "WRONG";
    await assert.rejects(odds.eventOdds(sport, row.eventID, { markets: "h2h" }), error => error.status === 404);
  }
});

test("sport discovery uses enabled SportsGameOdds leagues", async () => {
  const client = {
    cached: async (key, ttl, load) => load(),
    request: async path => {
      assert.equal(path, "leagues");
      return { data: [{ leagueID: "MLB", enabled: true }, { leagueID: "ATP", enabled: true },
        { leagueID: "WTA", enabled: false }] };
    }
  };
  const result = await createSportsGameOdds({ client }).sports();
  assert.deepEqual(result.map(sport => sport.key), ["baseball_mlb", "tennis_atp_tour"]);
});

test("baseball player runs and pitcher outs use their correct full-game statistics", async () => {
  const baseball = { ...structuredClone(event), leagueID: "MLB", odds: {} };
  for (const statID of ["points", "pitching_outs", "batting_hits+runs+rbi"]) {
    baseball.odds[statID] = { periodID: "game", playerID: "JAYLEN", statID, betTypeID: "ou", sideID: "over",
      byBookmaker: { draftkings: { available: true, odds: "-110", overUnder: "0.5", lastUpdatedAt: updated } } };
  }
  const result = await setup(baseball).odds.eventOdds("baseball_mlb", "ABC123", {
    markets: "batter_runs_scored,pitcher_outs,batter_hits_runs_rbis"
  });
  assert.deepEqual(result.bookmakers[0].markets.map(item => item.key),
    ["batter_runs_scored", "pitcher_outs", "batter_hits_runs_rbis"]);
});

test("tennis match totals count games, not sets", async () => {
  const tennis = { ...structuredClone(event), leagueID: "ATP", odds: {} };
  for (const statID of ["points", "games"]) {
    tennis.odds[statID] = { periodID: "game", statID, statEntityID: "all", betTypeID: "ou", sideID: "over",
      byBookmaker: { draftkings: { available: true, odds: "-110", overUnder: statID === "games" ? "21.5" : "2.5", lastUpdatedAt: updated } } };
  }
  const result = await setup(tennis).odds.eventOdds("tennis_atp_tour", "ABC123", { markets: "totals" });
  assert.deepEqual(result.bookmakers[0].markets[0].outcomes.map(item => item.point), [21.5]);
});
