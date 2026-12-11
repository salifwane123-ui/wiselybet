import assert from "node:assert/strict";
import { test } from "node:test";
import { createSportsDataIO, describeSportsDataIOKey, normalizeSportsDataIOMarkets, parseSportsDataIOKeys, sportsDataIOApiKey } from "./sportsdataio.mjs";
import { loadSportsDataIOContext } from "./sportsdataio-context.mjs";

const now = Date.parse("2026-03-08T12:00:00Z");
const event = {
  GameID: 202,
  ScoreID: 101,
  BettingEventID: 303,
  GameStartTime: "2026-03-08T15:00:00",
  HomeTeamName: "Home",
  AwayTeamName: "Away",
  BettingEventType: "Game"
};
const competitions = [
  { CompetitionId: 99, Name: "Premier League", Key: "EPL" },
  { CompetitionId: 100, Name: "La Liga", Key: "LaLiga" },
  { CompetitionId: 101, Name: "Serie A", Key: "SerieA" },
  { CompetitionId: 102, Name: "Bundesliga", Key: "Bundesliga" },
  { CompetitionId: 103, Name: "Ligue 1", Key: "Ligue1" },
  { CompetitionId: 104, Name: "Major League Soccer", Key: "MLS" },
  { CompetitionId: 105, Name: "UEFA Champions League", Key: "UEFAChampionsLeague" }
];

function response(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function mockProvider(handler = () => []) {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url: new URL(url), options });
    return response(await handler(new URL(url), options));
  };
  return { calls, fetchImpl };
}

test("mock SportsDataIO box scores use each sport's documented route and a separate key", async () => {
  const { calls, fetchImpl } = mockProvider(url => {
    if (url.pathname.endsWith("/Competitions")) return competitions;
    return url.pathname.includes("/nfl/")
      ? { Score: { ScoreID: 101 }, PlayerGames: [] }
      : { Game: { GameID: 101 }, PlayerGames: [] };
  });
  const client = createSportsDataIO({ apiKey: "test-key", fetchImpl, now: () => now, logger: null });
  const routes = [
    ["basketball_nba", "/v3/nba/stats/json/BoxScore/101"],
    ["basketball_wnba", "/v3/wnba/scores/json/BoxScore/101"],
    ["americanfootball_nfl", "/v3/nfl/stats/json/BoxScoreByScoreIDV3/101"],
    ["americanfootball_ncaaf", "/v3/cfb/stats/json/BoxScore/101"],
    ["icehockey_nhl", "/v3/nhl/stats/json/BoxScore/101"],
    ["baseball_mlb", "/v3/mlb/stats/json/BoxScore/101"],
    ["soccer_epl", "/v4/soccer/stats/json/BoxScore/99/101"],
    ["soccer_spain_la_liga", "/v4/soccer/stats/json/BoxScore/100/101"],
    ["soccer_italy_serie_a", "/v4/soccer/stats/json/BoxScore/101/101"],
    ["soccer_germany_bundesliga", "/v4/soccer/stats/json/BoxScore/102/101"],
    ["soccer_france_ligue_one", "/v4/soccer/stats/json/BoxScore/103/101"],
    ["soccer_usa_mls", "/v4/soccer/stats/json/BoxScore/104/101"],
    ["soccer_uefa_champs_league", "/v4/soccer/stats/json/BoxScore/105/101"]
  ];
  for (const [sport, path] of routes) {
    assert.equal((await client.boxScore(sport, "101")).fetchedAt, now);
    const call = calls.find(item => item.url.pathname === path);
    assert.ok(call, sport);
    assert.equal(call.options.headers["Ocp-Apim-Subscription-Key"], "test-key");
    assert.equal(call.url.search, "");
  }
  await assert.rejects(() => client.boxScore("basketball_nba", "../101"), /valid SportsDataIO game ID/);
  const invalid = createSportsDataIO({ apiKey: "test-key", fetchImpl: mockProvider(() => ({ Game: { GameID: 999 }, PlayerGames: [] })).fetchImpl, logger: null });
  await assert.rejects(() => invalid.boxScore("basketball_nba", "101"), /mismatched box score/);
});

test("mock player context requires an unambiguous live game and player and retains missing stats as missing", async () => {
  const leg = { live: true, home: "Home", away: "Away", player: "Example Player", start: new Date(now).toISOString() };
  const game = { id: "101", home_team: "Home", away_team: "Away", commence_time: leg.start };
  const player = { PlayerID: 123, Name: "Example Player", Points: 8, Rebounds: null, Assists: 0 };
  let games = [game];
  let players = [player];
  const client = {
    async request() { return games; },
    async boxScore() { return { data: { PlayerGames: players }, fetchedAt: now }; }
  };
  assert.deepEqual(await loadSportsDataIOContext({ sport: "basketball_nba", leg, client }), {
    source: "SportsDataIO", fetchedAt: new Date(now).toISOString(),
    stats: [{ label: "Points", value: 8 }, { label: "Assists", value: 0 }]
  });
  games = [game, { ...game, id: "102" }];
  await assert.rejects(() => loadSportsDataIOContext({ sport: "basketball_nba", leg, client }), /matched uniquely/);
  games = [game];
  players = [player, { ...player, PlayerID: 456 }];
  await assert.rejects(() => loadSportsDataIOContext({ sport: "basketball_nba", leg, client }), /matched uniquely/);
  await assert.rejects(() => loadSportsDataIOContext({ sport: "basketball_nba", leg: { ...leg, live: false }, client }), /live player pick/);
});

test("mock display context maps documented game statistics across sports without changing the pick", async () => {
  const cases = [
    ["basketball_nba", "Points", "Points"],
    ["basketball_wnba", "Points", "Points"],
    ["americanfootball_nfl", "PassingYards", "Passing yards"],
    ["americanfootball_ncaaf", "PassingYards", "Passing yards"],
    ["icehockey_nhl", "ShotsOnGoal", "Shots on goal"],
    ["baseball_mlb", "PitchingStrikeouts", "Pitching strikeouts"],
    ...["soccer_epl", "soccer_spain_la_liga", "soccer_italy_serie_a", "soccer_germany_bundesliga",
      "soccer_france_ligue_one", "soccer_usa_mls", "soccer_uefa_champs_league"]
      .map(sport => [sport, "ShotsOnGoal", "Shots on goal"])
  ];
  for (const [sport, field, label] of cases) {
    const leg = { live: true, home: "Home", away: "Away", player: "Example", start: new Date(now).toISOString(), price: 2 };
    const original = { ...leg };
    const client = {
      async request() { return [{ id: "1", home_team: leg.home, away_team: leg.away, commence_time: leg.start }]; },
      async boxScore() { return { data: { PlayerGames: [{ PlayerID: 1, Name: "Example", [field]: 3 }] }, fetchedAt: now }; }
    };
    const context = await loadSportsDataIOContext({ sport, leg, client });
    assert.deepEqual(context.stats, [{ label, value: 3 }], sport);
    assert.deepEqual(leg, original, sport);
  }
});

test("mock provider resolves an odds-game matchup through to its player box score", async () => {
  const { calls, fetchImpl } = mockProvider(url => {
    if (/BettingEventsByDate/.test(url.pathname)) return [event];
    if (url.pathname.endsWith("/BoxScore/202")) {
      return { Game: { GameID: 202 }, PlayerGames: [{ PlayerID: 10, Name: "Example", Points: 8 }] };
    }
    return [];
  });
  const client = createSportsDataIO({ apiKey: "test-key", fetchImpl, now: () => now, logger: null });
  const leg = { live: true, home: "Home", away: "Away", player: "Example", start: "2026-03-08T19:00:00Z", price: 2 };
  const context = await loadSportsDataIOContext({ sport: "basketball_nba", leg, client });
  assert.deepEqual(context.stats, [{ label: "Points", value: 8 }]);
  assert.ok(calls.some(call => call.url.pathname === "/v3/nba/stats/json/BoxScore/202"));
  assert.equal(leg.price, 2);
});

test("SportsDataIO schedule routes cover every configured league and collapse soccer competition lookups", async () => {
  const { calls, fetchImpl } = mockProvider(url => {
    if (url.pathname === "/v4/soccer/scores/JSON/Competitions") return competitions;
    if (/BettingEventsByDate/.test(url.pathname)) return [event];
    return [];
  });
  const client = createSportsDataIO({ apiKey: "test-key", fetchImpl, now: () => now, logger: null });
  const sports = await client.request("sports/");
  assert.equal(sports.length, 13);

  const expectedRoutes = [
    ["americanfootball_nfl", "/v3/nfl/odds/JSON/BettingEventsByDate/"],
    ["americanfootball_ncaaf", "/v3/cfb/odds/JSON/BettingEventsByDate/"],
    ["basketball_nba", "/v3/nba/odds/JSON/BettingEventsByDate/"],
    ["basketball_wnba", "/v3/wnba/scores/JSON/BettingEventsByDate/"],
    ["baseball_mlb", "/v3/mlb/odds/JSON/BettingEventsByDate/"],
    ["icehockey_nhl", "/v3/nhl/odds/JSON/BettingEventsByDate/"],
    ["soccer_epl", "/v4/soccer/odds/JSON/BettingEventsByDate/99/"],
    ["soccer_spain_la_liga", "/v4/soccer/odds/JSON/BettingEventsByDate/100/"],
    ["soccer_italy_serie_a", "/v4/soccer/odds/JSON/BettingEventsByDate/101/"],
    ["soccer_germany_bundesliga", "/v4/soccer/odds/JSON/BettingEventsByDate/102/"],
    ["soccer_france_ligue_one", "/v4/soccer/odds/JSON/BettingEventsByDate/103/"],
    ["soccer_usa_mls", "/v4/soccer/odds/JSON/BettingEventsByDate/104/"],
    ["soccer_uefa_champs_league", "/v4/soccer/odds/JSON/BettingEventsByDate/105/"]
  ];

  for (const [sport, route] of expectedRoutes) {
    const listed = await client.request(`sports/${sport}/events/`);
    assert.equal(listed.length, 1, sport);
    assert.equal(listed[0].sport_key, sport);
    assert.ok(calls.some(call => call.url.pathname.startsWith(route)), sport);
  }
  assert.equal(calls.filter(call => call.url.pathname === "/v4/soccer/scores/JSON/Competitions").length, 1);
});

test("SportsDataIO converts Eastern wall times through both DST offsets and rejects a nonexistent time", async () => {
  const fixtures = new Map([
    ["2026-03-08T03:30:00", "2026-03-08T07:30:00.000Z"],
    ["2026-11-01T01:30:00", "2026-11-01T06:30:00.000Z"],
    ["2026-03-08T02:30:00", ""]
  ]);
  for (const [input, expected] of fixtures) {
    const { fetchImpl } = mockProvider(url => {
      if (/BettingEventsByDate/.test(url.pathname)) return [{ ...event, GameStartTime: input }];
      return [];
    });
    const client = createSportsDataIO({ apiKey: "test-key", fetchImpl, now: () => now, logger: null });
    const listed = await client.request("sports/basketball_nba/events/");
    assert.equal(listed[0]?.commence_time || "", expected);
  }
});

test("SportsDataIO normalizes main and alternate prop outcomes, decimal prices and sportsbook filters", () => {
  const markets = normalizeSportsDataIOMarkets("americanfootball_nfl", [
    {
      BettingMarketType: "Player Prop",
      BettingBetType: "Passing Yards",
      PlayerName: "Quarterback",
      Updated: "2026-03-08T14:00:00Z",
      BettingOutcomes: [
        { SportsBook: { Name: "DraftKings" }, BettingOutcomeType: "Over", Value: 249.5, PayoutAmerican: -110 },
        { SportsBook: { Name: "DraftKings" }, BettingOutcomeType: "Under", Value: 249.5, PayoutDecimal: 1.95 },
        { SportsBook: { Name: "FanDuel" }, BettingOutcomeType: "Over", Value: 249.5, PayoutDecimal: 1.9, IsAlternate: true },
        { SportsBook: { Name: "DraftKings" }, BettingOutcomeType: "Over", Value: 250.5, PayoutDecimal: 1.9, IsAvailable: false }
      ]
    }
  ], "player_pass_yds,player_pass_yds_alternate", "draftkings");

  assert.equal(markets.length, 1);
  assert.equal(markets[0].key, "draftkings");
  assert.deepEqual(markets[0].markets.map(market => market.key), ["player_pass_yds"]);
  assert.deepEqual(markets[0].markets[0].outcomes.map(outcome => outcome.name), ["Over", "Under"]);
  assert.equal(markets[0].markets[0].outcomes[0].description, "Quarterback");
  assert.ok(Math.abs(markets[0].markets[0].outcomes[0].price - 1.90909) < 0.0001);

  const alternate = normalizeSportsDataIOMarkets("americanfootball_nfl", [{
    BettingMarketType: "Player Prop",
    BettingBetType: "Passing Yards",
    PlayerName: "Quarterback",
    BettingOutcomes: [{ SportsBook: { Name: "FanDuel" }, BettingOutcomeType: "Over", Value: 200.5, PayoutDecimal: 1.8, IsAlternate: true }]
  }], "player_pass_yds_alternate", "fanduel");
  assert.equal(alternate[0].markets[0].key, "player_pass_yds_alternate");
});

test("SportsDataIO uses the subscription header and the correct NFL, CFB and WNBA player-prop routes", async () => {
  const { calls, fetchImpl } = mockProvider(url => {
    if (/BettingEventsByDate/.test(url.pathname)) return [event];
    if (/BettingPlayerPropsBy/.test(url.pathname)) return [];
    return [];
  });
  const client = createSportsDataIO({ apiKey: "test-key", fetchImpl, now: () => now, logger: null });
  const routes = [
    ["americanfootball_nfl", "101", "/v3/nfl/odds/JSON/BettingPlayerPropsByScoreID/101"],
    ["americanfootball_ncaaf", "202", "/v3/cfb/odds/JSON/BettingPlayerPropsByGameID/202"],
    ["basketball_wnba", "202", "/v3/wnba/scores/JSON/BettingPlayerPropsByGameID/202"]
  ];
  for (const [sport, id, route] of routes) {
    await client.request(`sports/${sport}/events/`);
    await client.request(`sports/${sport}/events/${id}/odds/`, { markets: "player_points" });
    assert.ok(calls.some(call => call.url.pathname === route), route);
  }
  assert.ok(calls.every(call => call.options.headers["Ocp-Apim-Subscription-Key"] === "test-key"));
  assert.ok(calls.every(call => !call.url.href.includes("test-key")));
});

test("SportsDataIO event odds retain the common event shape and use the betting-event identifier", async () => {
  const { calls, fetchImpl } = mockProvider(url => {
    if (/BettingEventsByDate/.test(url.pathname)) return [event];
    if (url.pathname.endsWith("/BettingMarkets/303")) return [{
      BettingMarketType: "Game Line",
      BettingBetType: "Moneyline",
      BettingOutcomes: [
        { SportsBook: { Name: "DraftKings" }, BettingOutcomeType: "Home", Participant: "Home", PayoutAmerican: -110 },
        { SportsBook: { Name: "DraftKings" }, BettingOutcomeType: "Away", Participant: "Away", PayoutAmerican: 100 }
      ]
    }];
    return [];
  });
  const client = createSportsDataIO({ apiKey: "test-key", fetchImpl, now: () => now, logger: null });
  const result = await client.request("sports/basketball_nba/events/202/odds/", { markets: "h2h" });
  assert.equal(result.id, "202");
  assert.equal(result.commence_time, "2026-03-08T19:00:00.000Z");
  assert.equal(result.bookmakers[0].key, "draftkings");
  assert.deepEqual(result.bookmakers[0].markets[0].outcomes.map(outcome => outcome.name), ["Home", "Away"]);
  assert.ok(calls.some(call => call.url.pathname === "/v3/nba/odds/JSON/BettingMarkets/303"));
});

test("SportsDataIO home and away moneyline outcomes use the event's canonical team names", () => {
  const markets = normalizeSportsDataIOMarkets("basketball_nba", [{
    BettingMarketType: "Game Line", BettingBetType: "Moneyline", BettingOutcomes: [
      { SportsBook: { Name: "DraftKings" }, BettingOutcomeType: "Home", Participant: "Home", PayoutAmerican: -110 },
      { SportsBook: { Name: "DraftKings" }, BettingOutcomeType: "Away", Participant: "Away", PayoutAmerican: 100 }
    ]
  }], "h2h", "", { home: "Chicago Bulls", away: "Philadelphia 76ers" });
  assert.deepEqual(markets[0].markets[0].outcomes.map(outcome => outcome.name), ["Chicago Bulls", "Philadelphia 76ers"]);
});

test("SportsDataIO preserves Yes and No for both teams to score", () => {
  const books = normalizeSportsDataIOMarkets("soccer_epl", [{
    BettingMarketType: "Game Line", BettingBetType: "Both Teams To Score", BettingOutcomes: [
      { SportsBook: { Name: "DraftKings" }, BettingOutcomeType: "Yes", PayoutAmerican: -110 },
      { SportsBook: { Name: "DraftKings" }, BettingOutcomeType: "No", PayoutAmerican: 100 }
    ]
  }], "btts");
  assert.equal(books[0].markets[0].key, "btts");
  assert.deepEqual(books[0].markets[0].outcomes.map(outcome => outcome.name), ["Yes", "No"]);
});

test("SportsDataIO key prefers SPORTSDATAIO_API_KEY and falls back to THE_ODDS_API_KEY", () => {
  assert.equal(sportsDataIOApiKey({ SPORTSDATAIO_API_KEY: " primary ", THE_ODDS_API_KEY: "legacy" }), "primary");
  assert.equal(sportsDataIOApiKey({ SPORTSDATAIO_API_KEY: "  ", THE_ODDS_API_KEY: " legacy\n" }), "legacy");
  assert.equal(sportsDataIOApiKey({ THE_ODDS_API_KEY: "legacy" }), "legacy");
  assert.equal(sportsDataIOApiKey({}), "");
});

test("SportsDataIO events use full team names from the teams feed and fall back to team keys", async () => {
  const teamEvent = { GameID: 24073, BettingEventID: 9001, GameStartTime: "2026-03-08T15:30:00", BettingEventType: "Game",
    HomeTeam: "CHI", AwayTeam: "PHI", HomeTeamID: 4, AwayTeamID: 7 };
  const { calls, fetchImpl } = mockProvider(url => {
    if (url.pathname === "/v3/nba/scores/JSON/Teams") return [
      { TeamID: 4, Key: "CHI", City: "Chicago", Name: "Bulls" },
      { TeamID: 7, Key: "PHI", City: "Philadelphia", Name: "76ers" }
    ];
    if (url.pathname === "/v3/cfb/scores/JSON/Teams") return [{ TeamID: 1, Key: "ALA", School: "Alabama", Name: "Crimson Tide" }];
    if (url.pathname === "/v3/nfl/scores/JSON/Teams") return [{ TeamID: 16, Key: "KC", City: "Kansas City", Name: "Chiefs", FullName: "Kansas City Chiefs" }];
    if (url.pathname.startsWith("/v3/cfb/odds/JSON/BettingEventsByDate/")) return [{ ...teamEvent, HomeTeam: "ALA", HomeTeamID: 1, AwayTeam: "UGA", AwayTeamID: 2 }];
    if (url.pathname.startsWith("/v3/nfl/odds/JSON/BettingEventsByDate/")) return [{ ...teamEvent, ScoreID: 55, HomeTeam: "KC", HomeTeamID: 99, AwayTeam: "BUF", AwayTeamID: 98 }];
    if (/BettingEventsByDate/.test(url.pathname)) return [teamEvent];
    return [];
  });
  const client = createSportsDataIO({ apiKey: "test-key", fetchImpl, now: () => now, logger: null });
  const [nba] = await client.request("sports/basketball_nba/events/");
  assert.deepEqual([nba.home_team, nba.away_team], ["Chicago Bulls", "Philadelphia 76ers"]);
  const [cfb] = await client.request("sports/americanfootball_ncaaf/events/");
  assert.deepEqual([cfb.home_team, cfb.away_team], ["Alabama Crimson Tide", "UGA"]);
  const [nfl] = await client.request("sports/americanfootball_nfl/events/");
  assert.equal(nfl.home_team, "Kansas City Chiefs");
  assert.equal(calls.filter(call => call.url.pathname === "/v3/nba/scores/JSON/Teams").length, 1);

  const warnings = [];
  const denied = createSportsDataIO({ apiKey: "test-key", now: () => now, logger: { warn: (...args) => warnings.push(args.join(" ")) },
    fetchImpl: async url => new URL(url).pathname.endsWith("/Teams") ? response({}, 403) : response([teamEvent]) });
  const [fallback] = await denied.request("sports/basketball_nba/events/");
  assert.deepEqual([fallback.home_team, fallback.away_team], ["CHI", "PHI"]);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /team names unavailable/);
  assert.ok(!warnings[0].includes("test-key"));
});

test("SportsDataIO explains denied feeds and logs a key-free outline of odds it cannot price", async () => {
  const deniedClient = createSportsDataIO({ apiKey: "test-key", logger: null, fetchImpl: async () => new Response("", { status: 401 }) });
  await assert.rejects(deniedClient.request("sports/soccer_epl/events/"), error =>
    error.status === 401 && /denied access/.test(error.message) && /plan includes this league/.test(error.message));

  const warnings = [];
  const { fetchImpl } = mockProvider(url => {
    if (/BettingEventsByDate/.test(url.pathname)) return [event];
    if (/BettingPlayerPropsByGameID/.test(url.pathname)) return [{
      BettingMarketType: "Player Prop", BettingBetType: "Mystery Stat", Name: "Mystery Stat", PlayerName: "A Player",
      BettingOutcomes: [{ BettingOutcomeType: "Over", Value: 1.5, PayoutAmerican: 100, SportsBook: { Name: "DraftKings" } }]
    }];
    return [];
  });
  const client = createSportsDataIO({ apiKey: "test-key", fetchImpl, now: () => now,
    logger: { warn: (...args) => warnings.push(args.join(" ")) } });
  await client.request("sports/basketball_nba/events/");
  const result = await client.request("sports/basketball_nba/events/202/odds/", { markets: "player_points" });
  await client.request("sports/basketball_nba/events/202/odds/", { markets: "player_points" });
  assert.deepEqual(result.bookmakers, []);
  const outline = warnings.filter(warning => /props odds for basketball_nba produced no prices/.test(warning));
  assert.equal(outline.length, 1);
  assert.match(outline[0], /"betTypes":\["Mystery Stat"\]/);
  assert.match(outline[0], /"sportsbooks":\["DraftKings"\]/);
  assert.ok(!outline[0].includes("test-key"));
});

test("SportsDataIO rejects scrambled free-trial odds with a subscription message", async () => {
  const { fetchImpl } = mockProvider(url => {
    if (/BettingEventsByDate/.test(url.pathname)) return [event];
    if (/BettingPlayerPropsByGameID/.test(url.pathname)) return [{
      BettingMarketType: "Scrambled", BettingBetType: "Scrambled", PlayerName: "Scrambled",
      BettingOutcomes: [{ BettingOutcomeType: "Scrambled", Value: 12.5, PayoutAmerican: -110, SportsBook: { Name: "Scrambled" } }]
    }];
    return [];
  });
  const client = createSportsDataIO({ apiKey: "test-key", fetchImpl, now: () => now, logger: null });
  await client.request("sports/basketball_nba/events/");
  await assert.rejects(client.request("sports/basketball_nba/events/202/odds/", { markets: "player_points" }), error =>
    error.status === 503 && /scrambled free-trial odds/.test(error.message) && /paid SportsDataIO production subscription/.test(error.message));
});

test("SportsDataIO reports a missing key and redacts it from provider error messages", async () => {
  const noKey = createSportsDataIO({ fetchImpl: async () => { throw new Error("must not fetch"); } });
  await assert.rejects(noKey.request("sports/basketball_nba/events/"), error =>
    error.status === 503 && /SPORTSDATAIO_API_KEY/.test(error.message));

  const client = createSportsDataIO({ apiKey: "secret-key", logger: null, fetchImpl: async () =>
    new Response(JSON.stringify({ Message: "Rate limit exceeded for secret-key" }), { status: 403 }) });
  await assert.rejects(client.request("sports/basketball_nba/events/"), error =>
    error.status === 403 && !error.message.includes("secret-key") && error.message.includes("[redacted]"));
});

test("SportsDataIO cleans pasted keys and accepts several keys", () => {
  const key = "0123456789abcdef0123456789abcdef";
  const other = "fedcba9876543210fedcba9876543210";
  assert.deepEqual(parseSportsDataIOKeys(key), [key]);
  assert.deepEqual(parseSportsDataIOKeys(` "${key}" `), [key]);
  assert.deepEqual(parseSportsDataIOKeys(`\u201c${key}\u201d`), [key]);
  assert.deepEqual(parseSportsDataIOKeys(`Ocp-Apim-Subscription-Key: ${key}`), [key]);
  assert.deepEqual(parseSportsDataIOKeys(`SPORTSDATAIO_API_KEY=${key}`), [key]);
  assert.deepEqual(parseSportsDataIOKeys(`https://api.sportsdata.io/v3/nba/scores/json/Teams?key=${key}`), [key]);
  assert.deepEqual(parseSportsDataIOKeys(`NBA: ${key}, NFL: ${other}, ${key}`), [key, other]);
  assert.deepEqual(parseSportsDataIOKeys("test-key"), ["test-key"]);
  assert.deepEqual(parseSportsDataIOKeys(" \n"), []);
});

test("SportsDataIO describes a wrong key without revealing it", async () => {
  const github = `ghp_${"xY3".repeat(12)}`;
  const outline = describeSportsDataIOKey(github);
  assert.deepEqual({ ...outline, fingerprint: undefined }, { length: 40, format: "unexpected", fingerprint: undefined,
    characters: "letters, digits and symbols", letterCase: "mixed", symbols: "_", contains32Hex: false, looksLike: "GitHub token" });
  assert.match(outline.fingerprint, /^[0-9a-f]{8}$/);
  assert.equal(describeSportsDataIOKey("0123456789abcdef0123456789abcdef").characters, undefined);
  assert.equal(describeSportsDataIOKey("0123456789abcdef0123456789abcdef01234567").contains32Hex, true);

  const client = createSportsDataIO({ apiKey: github, logger: null, fetchImpl: async () =>
    response({ statusCode: 401, message: "Access denied due to invalid subscription key." }, 401) });
  await assert.rejects(client.request("sports/basketball_nba/events/"), error =>
    /40 characters and looks like a GitHub token, but SportsDataIO keys are exactly 32 characters/.test(error.message) &&
    !error.message.includes(github));
});

test("SportsDataIO falls through rejected keys, remembers the working key per league and explains an invalid key", async () => {
  const good = "0123456789abcdef0123456789abcdef";
  const stale = "fedcba9876543210fedcba9876543210";
  const used = [];
  const fetchImpl = async (url, options) => {
    const key = options.headers["Ocp-Apim-Subscription-Key"];
    used.push(key);
    if (key !== good) return response({ statusCode: 401, message: "Access denied due to invalid subscription key. Make sure to provide a valid key for an active subscription." }, 401);
    return response(/BettingEventsByDate/.test(new URL(url).pathname) ? [event] : []);
  };
  const client = createSportsDataIO({ apiKey: `${stale},${good}`, fetchImpl, now: () => now, logger: null });
  const [first] = await client.request("sports/basketball_nba/events/");
  assert.equal(first.id, "202");
  assert.ok(used.includes(stale) && used.includes(good));
  used.length = 0;
  await client.request("sports/basketball_nba/events/202/odds/", { markets: "h2h" });
  assert.deepEqual([...new Set(used)], [good]);

  const warnings = [];
  const rejected = createSportsDataIO({ apiKey: `"${stale}"`, now: () => now, fetchImpl,
    logger: { warn: (...args) => warnings.push(args.join(" ")) } });
  await assert.rejects(rejected.request("sports/basketball_nba/events/"), error =>
    error.status === 401 && /rejected the API key/.test(error.message) && /SPORTSDATAIO_API_KEY on Render/.test(error.message) &&
    !error.message.includes(stale));
  assert.equal(used.filter(key => key.includes('"')).length, 0);
  const keyWarnings = warnings.filter(warning => /rejected every configured key/.test(warning));
  assert.equal(keyWarnings.length, 1);
  assert.match(keyWarnings[0], /"format":"32-hex"/);
  assert.ok(!warnings.some(warning => warning.includes(stale)));
});
