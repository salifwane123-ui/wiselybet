import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import "./workload-competition.test.mjs";
import tennisSupport from "./tennis.js";
import moneylineSupport from "./moneyline.js";
import {
  bestParlayMarkets, buildBestParlay, combineBestParlays, injuredPlayers, liveClock, livePickAlerts, liveRead, normalizePlayerName, parlayBooks,
  propsTtlMs, selectSlate, filterParlayPeriod, smartTicket, nbaRotationEvents, nflGameContext, reviewParlayLeg, reviewRules, competitionEvidenceKey, competitionFor
} from "./best-parlay.mjs";

const now = Date.parse("2025-01-15T20:00:00Z");
const minute = 60_000;
const hour = 60 * minute;
const iso = time => new Date(time).toISOString();

test("today and calendar-week slates use local dates and cover later days without crossing the boundary", () => {
  const at = Date.parse("2026-03-08T06:30:00Z");
  const events = [
    { id: "saturday", commence_time: "2026-03-08T04:30:00Z" },
    { id: "sunday", commence_time: "2026-03-08T07:30:00Z" },
    { id: "sunday-later", commence_time: "2026-03-08T08:30:00Z" },
    { id: "monday", commence_time: "2026-03-09T15:00:00Z" },
    { id: "next-sunday", commence_time: "2026-03-15T04:00:00Z" },
    { id: "invalid", commence_time: "invalid" }
  ];
  const today = filterParlayPeriod(events, at, "today", "America/New_York");
  assert.deepEqual(today.map(event => event.id), ["sunday", "sunday-later"]);
  const week = filterParlayPeriod(events, at, "week", "America/New_York");
  assert.deepEqual(week.map(event => event.id), ["sunday", "sunday-later", "monday"]);
  assert.deepEqual(selectSlate(week, at, 2, new Set(), true, "America/New_York").events.map(event => event.id), ["sunday", "monday"]);
  assert.deepEqual(selectSlate(today, at, 8, new Set(), true, "America/New_York").events.map(event => event.id), ["sunday", "sunday-later"]);
});

// Over/Under prices with a 4.5% margin whose no-vig Over chance is exactly `chance`.
function prices(chance, margin = 0.045) {
  return [1 / (chance * (1 + margin)), 1 / ((1 - chance) * (1 + margin))];
}
function pair(player, point, over, under, link = `https://book.example/slip/${encodeURIComponent(player)}/${point}`) {
  return [
    { name: "Over", description: player, point, price: over, link },
    { name: "Under", description: player, point, price: under, link }
  ];
}
// books: { bookKey: { market: [[player, point, over, under, link?], ...] } }
function eventOdds(books, updated = now) {
  return {
    bookmakers: Object.entries(books).map(([key, markets]) => ({
      key,
      title: key,
      last_update: iso(updated),
      link: `https://${key}.example/event`,
      markets: Object.entries(markets).map(([market, rows]) => ({
        key: market,
        last_update: iso(updated),
        outcomes: rows.flatMap(row => pair(...row))
      }))
    }))
  };
}
function game(id, start, live = false) {
  return { id, home_team: `${id} Home`, away_team: `${id} Away`, commence_time: iso(start), live };
}
const nba = bestParlayMarkets.basketball_nba;

test("moneyline probabilities use every valid outcome and reject incomplete or duplicate markets", () => {
  const event = { home_team: "Home", away_team: "Away" };
  const market = { outcomes: [{ name: "Home", price: 2 }, { name: "Away", price: 3 }, { name: "Draw", price: 4 }] };
  const offered = moneylineSupport.outcomes(event, market, true);
  assert.equal(offered.length, 3);
  assert.ok(Math.abs(offered.reduce((sum, item) => sum + item.probability, 0) - 1) < 1e-10);
  assert.ok(Math.abs(offered[0].probability - (0.5 / (0.5 + 1 / 3 + 0.25))) < 1e-10);
  assert.deepEqual(moneylineSupport.outcomes(event, { outcomes: market.outcomes.slice(0, 2) }, true), []);
  assert.deepEqual(moneylineSupport.outcomes(event, { outcomes: [market.outcomes[0], market.outcomes[0]] }, false), []);
});

test("moneyline suggestions use fresh complete sportsbook quotes in upcoming and live games", () => {
  const event = game("money", now + hour);
  const bookmaker = key => ({ key, last_update: iso(now), markets: [{ key: "h2h", last_update: iso(now),
    outcomes: [{ name: event.home_team, price: 1.5, link: "https://book.example/home" }, { name: event.away_team, price: 3.2 }] }] });
  const data = { bookmakers: [bookmaker("draftkings"), bookmaker("fanduel")] };
  const run = (overrides = {}) => buildBestParlay({ events: [event], oddsByEvent: new Map([[event.id, { data, fetchedAt: now }]]),
    book: "draftkings", markets: ["moneyline"], sport: "basketball_nba", rankBy: "pregame-probability", now, ...overrides });
  const leg = run().legs[0];
  assert.equal(leg.market, "moneyline");
  assert.equal(leg.player, event.home_team);
  assert.equal(leg.price, 1.5);
  assert.equal(leg.link, "https://book.example/home");
  assert.ok(Math.abs(leg.probability - 0.6809) < 0.0002);
  assert.equal(run({ oddsByEvent: new Map([[event.id, { data: { bookmakers: [data.bookmakers[0]] }, fetchedAt: now }]]) }).legs.length, 0);
  const stale = { ...data.bookmakers[1], markets: [{ ...data.bookmakers[1].markets[0], last_update: iso(now - 24 * hour) }] };
  assert.equal(run({ oddsByEvent: new Map([[event.id, { data: { bookmakers: [data.bookmakers[0], stale] }, fetchedAt: now }]]) }).legs.length, 0);
  const liveEvent = { ...event, live: true, commence_time: iso(now - hour) };
  assert.equal(run({ events: [liveEvent] }).legs.length, 0);
  const liveGames = new Map([[event.id, { state: "in", periodLabel: "Q2 4:00", updatedAt: iso(now) }]]);
  const live = run({ events: [liveEvent], liveGames, rankBy: "live-performance" }).legs[0];
  assert.equal(live.player, event.home_team);
  assert.equal(live.read.clock, "Q2 4:00");
  assert.equal(run({ events: [liveEvent], liveGames: new Map([[event.id, { state: "post" }]]), rankBy: "live-performance" }).legs.length, 0);
  assert.equal(run({ smart: true }).legs.length, 0);
});

test("soccer moneyline selection can choose a three-way draw", () => {
  const event = game("soccer", now + hour);
  const bookmaker = key => ({ key, last_update: iso(now), markets: [{ key: "h2h", last_update: iso(now),
    outcomes: [{ name: event.home_team, price: 4 }, { name: event.away_team, price: 5 }, { name: "Draw", price: 1.3 }] }] });
  const data = { bookmakers: [bookmaker("draftkings"), bookmaker("fanduel")] };
  const result = buildBestParlay({ events: [event], oddsByEvent: new Map([[event.id, { data, fetchedAt: now }]]),
    book: "draftkings", markets: ["moneyline"], sport: "soccer_epl", rankBy: "pregame-probability", now });
  assert.equal(result.legs[0].player, "Draw");
  assert.equal(result.legs[0].market, "moneyline");
  assert.equal(result.legs[0].price, 1.3);
});

test("moneylines settle only from verified finals, with soccer draws and football ties handled", () => {
  const tracker = { name: "Home", home: "Home", away: "Away", sport: "basketball_nba" };
  const game = { state: "post", resultConfirmed: true, period: 4, teams: [
    { homeAway: "home", score: "102", scoreConfirmed: true },
    { homeAway: "away", score: "98", scoreConfirmed: true }
  ] };
  assert.equal(moneylineSupport.result(tracker, game), "won");
  assert.equal(moneylineSupport.result({ ...tracker, name: "Away" }, game), "lost");
  assert.equal(moneylineSupport.result(tracker, { ...game, state: "in" }), null);
  assert.equal(moneylineSupport.result(tracker, { ...game, resultConfirmed: false }), null);
  assert.equal(moneylineSupport.result(tracker, { ...game, teams: [game.teams[0], { ...game.teams[1], scoreConfirmed: false }] }), null);
  const tie = { ...game, period: 2, teams: game.teams.map(team => ({ ...team, score: "1" })) };
  assert.equal(moneylineSupport.result({ ...tracker, sport: "soccer_epl", name: "Draw" }, tie), "won");
  assert.equal(moneylineSupport.result({ ...tracker, sport: "soccer_epl" }, tie), "lost");
  assert.equal(moneylineSupport.result({ ...tracker, sport: "soccer_epl" }, { ...tie, period: 3 }), null);
  assert.equal(moneylineSupport.result({ ...tracker, sport: "americanfootball_nfl" }, tie), "void");
  assert.equal(moneylineSupport.result(tracker, tie), null);
});

test("tennis quotes keep each player's win price and require both sides", () => {
  const event = { home_team: "Player A", away_team: "Player B", bookmakers: [{ key: "book", markets: [
    { key: "h2h", outcomes: [{ name: "Player A", price: 1.8 }, { name: "Player B", price: 2.1 }] }
  ] }] };
  const outcomes = tennisSupport.winnerOdds(event).bookmakers[0].markets[0].outcomes;
  assert.deepEqual(outcomes.map(item => [item.description, item.name, item.point, item.price]), [
    ["Player A", "Over", 0.5, 1.8], ["Player A", "Under", 0.5, 2.1],
    ["Player B", "Over", 0.5, 2.1], ["Player B", "Under", 0.5, 1.8]
  ]);
  event.bookmakers[0].markets[0].outcomes.pop();
  assert.deepEqual(tennisSupport.winnerOdds(event).bookmakers[0].markets[0].outcomes, []);
});

test("tennis pregame suggestions only offer actual winner sides and half-game totals", () => {
  const event = { id: "tennis", home_team: "Player A", away_team: "Player B", commence_time: iso(now + hour) };
  const book = key => ({ key, last_update: iso(now), markets: [
    { key: "h2h", last_update: iso(now), outcomes: [{ name: "Player A", price: 1.5 }, { name: "Player B", price: 2.8 }] },
    { key: "totals", last_update: iso(now), outcomes: [
      { name: "Over", point: 20, price: 1.7 }, { name: "Under", point: 20, price: 2.2 },
      { name: "Over", point: 20.5, price: 1.7 }, { name: "Under", point: 20.5, price: 2.2 }
    ] }
  ] });
  const data = tennisSupport.odds({ ...event, bookmakers: [book("draftkings"), book("fanduel")] });
  assert.ok(data.bookmakers[0].markets[1].outcomes.every(item => item.point === 20.5));
  const run = (sideFilter, eventOverride = event) => buildBestParlay({ events: [eventOverride],
    oddsByEvent: new Map([[event.id, { data, fetchedAt: now }]]), book: "draftkings",
    sport: "tennis_atp_open", markets: ["match_winner", "totals"], now, sideFilter, rankBy: "pregame-probability" });
  const winner = run("all").legs.find(leg => leg.market === "match_winner");
  assert.equal(winner?.player, "Player A");
  assert.equal(winner.side, "over");
  assert.ok(run("under").legs.every(leg => leg.market !== "match_winner"));
  assert.equal(run("all", { ...event, live: true }).legs.length, 0);
});

test("college football offers qualifying pregame player props", () => {
  const sport = "americanfootball_ncaaf";
  const event = game("college", now + hour);
  const market = { player_pass_yds: [["Quarterback", 225.5, ...prices(0.7)]] };
  const data = eventOdds({ draftkings: market, fanduel: market });
  const result = buildBestParlay({
    events: [event], oddsByEvent: new Map([[event.id, { data, fetchedAt: now }]]),
    book: "draftkings", sport, markets: bestParlayMarkets[sport], now, rankBy: "pregame-probability"
  });
  assert.equal(result.legs[0]?.player, "Quarterback");
  assert.equal(result.legs[0]?.market, "player_pass_yds");
  assert.equal(result.legs[0]?.side, "over");
});

test("tennis parlay reviews never settle live totals or model match-winner lines", () => {
  const sport = "tennis_atp_open";
  bestParlayMarkets[sport] = ["match_winner", "totals"];
  try {
    const review = (market, game) => reviewParlayLeg({ sport, market, player: "Player A", side: "over",
      line: market === "totals" ? 20.5 : 0.5, book: "draftkings", now, game });
    const live = { state: "in", teams: [{ score: 12 }, { score: 11 }], tennis: { complete: false, review: false } };
    for (const market of ["match_winner", "totals"]) {
      const result = review(market, live);
      assert.equal(result.status, "kept");
      assert.equal(result.estimate, null);
      assert.match(result.notes[0].text, /verified final/);
      const interrupted = review(market, { ...live, state: "post", tennis: { complete: false, review: true } });
      assert.equal(interrupted.status, "unavailable");
      assert.match(interrupted.notes[0].text, /check your sportsbook/i);
      assert.equal(review(market, { ...live, state: "post", tennis: { complete: true, review: false } }).status, "final");
    }
  } finally {
    delete bestParlayMarkets[sport];
  }
});

test("tennis scoreboard matches both players and does not settle retirements or ambiguous scores", () => {
  const a = { id: "1", athlete: { displayName: "José Player" }, winner: true, linescores: [{ value: 6 }, { value: 7 }] };
  const b = { id: "2", athlete: { displayName: "Other Player" }, winner: false, linescores: [{ value: 4 }, { value: 6 }] };
  const match = { id: "m", status: { type: { state: "post", description: "Final" } }, competitors: [a, b] };
  const feed = { events: [{ groupings: [{ competitions: [match] }] }] };
  const result = () => tennisSupport.matchGame(feed, "tennis_atp_open", "Other Player", "Jose Player");
  assert.equal(result().tennis.complete, true);
  assert.equal(result().teams[0].score, 10);
  assert.equal(result().teams[1].score, 13);
  match.status.type.description = "Retired";
  assert.equal(result().tennis.review, true);
  assert.equal(result().tennis.complete, false);
  match.status.type.description = "Final";
  a.linescores[1].value = 5;
  assert.equal(result().tennis.complete, false, "an unfinished set cannot settle even if the feed says Final");
  a.linescores[1].value = 10;
  assert.equal(result().tennis.scoresKnown, false);
  feed.events[0].groupings[0].competitions.push(match);
  assert.equal(result(), null);
});

function build(events, odds, options = {}) {
  const oddsByEvent = new Map(Object.entries(odds).map(([id, data]) => [id, { data, fetchedAt: now }]));
  return buildBestParlay({ events, oddsByEvent, book: "draftkings", markets: nba, now, ...options });
}

test("smart pair uses exact fresh two-sided lines in distinct games; neither a weak leg nor a singleton fills a ticket", () => {
  const market = (...rows) => ({ player_points_alternate: rows });
  const a = ["Alpha", 12.5, ...prices(.82, -0.5)], b = ["Bravo", 14.5, ...prices(.90, -0.5)], c = ["Charlie", 10.5, ...prices(.2, -0.5)];
  const strong = eventOdds({ draftkings: market(a, b), fanduel: market(a, b) });
  const quote = (second, stamp = now) => eventOdds({ draftkings: market(c), fanduel: market(second) }, stamp);
  const go = (other, at = now) => smartTicket(build([game("a", now + hour), game("b", now + hour)], { a: strong, b: other },
    { rankBy: "pregame-probability", smart: true, now: at }));
  assert.deepEqual(go(quote(c)).legs.map(p => [p.player, p.side, p.books]), [["Bravo", "over", 2], ["Charlie", "under", 2]]);
  for (const other of [quote(["Charlie", 10.5, ...prices(.251)]), quote(["Charlie", 11.5, ...prices(.2)]),
    quote(c, now + minute), eventOdds({ draftkings: market(c) })]) assert.deepEqual(go(other).legs, []);
  const oneSided = quote(c);
  oneSided.bookmakers[1].markets[0].outcomes.pop();
  assert.deepEqual(go(oneSided).legs, []);
  assert.deepEqual(go(quote(c), now + 21 * minute).legs, []);
  const fair = eventOdds({ draftkings: market(["Alpha", 12.5, ...prices(.82)]), fanduel: market(["Alpha", 12.5, ...prices(.82)]) });
  const fairOther = eventOdds({ draftkings: market(["Charlie", 10.5, ...prices(.2)]), fanduel: market(["Charlie", 10.5, ...prices(.2)]) });
  assert.deepEqual(smartTicket(build([game("a", now + hour), game("b", now + hour)], { a: fair, b: fairOther },
    { rankBy: "pregame-probability", smart: true, now })).legs, [], "the same 75%+ legs at normal short prices: Smart pair still needs +100");
});

test("each sport's first core market is the one guests can open", () => {
  assert.deepEqual(Object.keys(bestParlayMarkets).sort(), [
    "americanfootball_ncaaf", "americanfootball_nfl", "baseball_mlb", "basketball_nba", "basketball_wnba", "icehockey_nhl",
    "soccer_epl", "soccer_france_ligue_one", "soccer_germany_bundesliga", "soccer_italy_serie_a", "soccer_spain_la_liga", "soccer_usa_mls"
  ]);
  assert.equal(bestParlayMarkets.basketball_nba[0], "player_points");
  assert.equal(bestParlayMarkets.icehockey_nhl[0], "player_points");
  assert.equal(bestParlayMarkets.baseball_mlb[0], "batter_hits");
  assert.equal(bestParlayMarkets.americanfootball_nfl[0], "player_pass_yds");
  assert.equal(parlayBooks.size, 14);
  assert.ok(parlayBooks.has("williamhill_us") && !parlayBooks.has("pinnacle"));
});

test("the slate is games in progress (latest start first), then starts within 12 hours", () => {
  const slate = selectSlate([
    game("old", now - 6 * hour),
    game("early", now - 4 * hour),
    game("late", now - hour),
    game("soon", now + hour),
    game("tonight", now + 11 * hour),
    game("tomorrow", now + 13 * hour),
    { id: "", commence_time: iso(now) },
    { id: "bad", commence_time: "not a date" }
  ], now);
  assert.equal(slate.scope, "live");
  assert.deepEqual(slate.events.map(event => event.id), ["late", "early", "soon", "tonight"]);
  assert.deepEqual(slate.events.map(event => event.live), [true, true, false, false]);
});

test("with nothing within 12 hours the next slate is used, and the slate is capped", () => {
  const next = selectSlate([game("c", now + 33 * hour), game("a", now + 20 * hour), game("b", now + 25 * hour)], now);
  assert.equal(next.scope, "next");
  assert.deepEqual(next.events.map(event => event.id), ["a", "b"]);
  assert.deepEqual(selectSlate([game("done", now - 7 * hour)], now), { scope: "none", events: [] });
  assert.deepEqual(selectSlate(null, now), { scope: "none", events: [] });
  const busy = selectSlate(Array.from({ length: 12 }, (_, index) => game(`g${index}`, now + (index + 1) * 10 * minute)), now);
  assert.equal(busy.scope, "soon");
  assert.equal(busy.events.length, 8);
  assert.equal(busy.events[0].id, "g0");
});

test("prices for games closer to tip-off are cached for less time", () => {
  assert.equal(propsTtlMs(now - hour, now), 5 * minute);
  assert.equal(propsTtlMs(now + 30 * minute, now), 8 * minute);
  assert.equal(propsTtlMs(now + 3 * hour, now), 15 * minute);
  assert.equal(propsTtlMs(now + 8 * hour, now), 30 * minute);
  assert.equal(propsTtlMs(Number.NaN, now), 5 * minute);
});

test("player names match across accents, punctuation and suffixes", () => {
  assert.equal(normalizePlayerName("Nikola Jokić"), normalizePlayerName("Nikola Jokic"));
  assert.equal(normalizePlayerName("Jaren Jackson Jr."), normalizePlayerName("Jaren Jackson"));
  assert.equal(normalizePlayerName("Gary Payton II"), normalizePlayerName("Gary Payton"));
  assert.equal(normalizePlayerName("D'Angelo Russell"), normalizePlayerName("DAngelo Russell"));
  assert.equal(normalizePlayerName("Shai Gilgeous-Alexander"), normalizePlayerName("Shai Gilgeous Alexander"));
  assert.notEqual(normalizePlayerName("Jalen Williams"), normalizePlayerName("Jaylin Williams"));
  assert.equal(normalizePlayerName(null), "");
});

test("everyone on the injury report is excluded except probable players", () => {
  const injured = injuredPlayers({
    injuries: [
      { name: "LeBron James", status: "Out" },
      { name: "Luka Dončić", status: "Day-To-Day" },
      { name: "Austin Reaves", status: "Probable" },
      { name: "Rui Hachimura", status: "Questionable" }
    ]
  });
  assert.deepEqual([...injured].sort(), ["lebronjames", "lukadoncic", "ruihachimura"]);
  assert.equal(injuredPlayers(null).size, 0);
});

test("legs use the chosen book's main line and the consensus for their Over or Under side", () => {
  const result = build([game("g1", now + hour)], {
    g1: eventOdds({
      draftkings: {
        player_points: [["LeBron James", 24.5, 1.8, 2.0], ["LeBron James", 22.5, 1.45, 2.7], ["Austin Reaves", 15.5, 1.9, 1.9]],
        player_rebounds: [["Anthony Davis", 11.5, 1.95, 1.87]]
      },
      fanduel: {
        player_points: [["LeBron James", 24.5, 1.83, 1.95], ["LeBron James", 23.5, 1.7, 2.1]],
        player_rebounds: [["Anthony Davis", 11.5, 1.9, 1.9]]
      }
    })
  });
  // Reaves has a single quote; LeBron qualifies Over and Davis qualifies Under.
  assert.equal(result.legs.length, 2);
  const leg = result.legs.find(leg => leg.player === "LeBron James");
  const under = result.legs.find(leg => leg.player === "Anthony Davis");
  assert.equal(leg.side, "over");
  assert.equal(under.side, "under");
  assert.equal(under.price, 1.87);
  assert.ok(Math.abs(under.probability - (1 - ((1 / 1.95) / (1 / 1.95 + 1 / 1.87) + 0.5) / 2)) < 1e-4);
  assert.equal(under.link, "https://book.example/slip/Anthony%20Davis/11.5");
  const chance = ((1 / 1.8) / (1 / 1.8 + 1 / 2.0) + (1 / 1.83) / (1 / 1.83 + 1 / 1.95)) / 2;
  assert.equal(leg.player, "LeBron James");
  assert.equal(leg.side, "over");
  assert.equal(leg.market, "player_points");
  assert.equal(leg.line, 24.5);
  assert.equal(leg.price, 1.8);
  assert.equal(leg.books, 2);
  assert.ok(Math.abs(leg.probability - chance) < 1e-4);
  assert.ok(Math.abs(leg.edge - (1.8 * chance - 1)) < 1e-4);
  assert.equal(leg.link, "https://book.example/slip/LeBron%20James/24.5");
  assert.equal(leg.eventLink, "https://draftkings.example/event");
  assert.deepEqual([leg.eventId, leg.home, leg.away, leg.live], ["g1", "g1 Home", "g1 Away", false]);
  assert.equal(result.bookGames, 1);
  assert.equal(result.pricesAt, iso(now));
  assert.ok(!("score" in leg));
});

test("suggestions compare only fresh exact-line quotes, surface reports and use price as a strength tie-breaker", () => {
  const event = game("g1", now + hour);
  const fresh = eventOdds({
    draftkings: { player_points: [["Alpha", 20.5, 1.6, 2.4], ["Bravo", 20.5, 1.8, 2.4]] },
    fanduel: { player_points: [["Alpha", 20.5, 1.8, 2.4], ["Bravo", 20.5, 1.6, 2.4]] },
    betmgm: { player_points: [["Alpha", 21.5, 5, 2], ["Bravo", 21.5, 5, 2]] }
  });
  const stale = eventOdds({ old: { player_points: [["Alpha", 20.5, 10, 2.4]] } }, now - 30 * minute);
  fresh.bookmakers.push(...stale.bookmakers);
  const report = { injuries: [
    { name: "Teammate", team: "g1 Home", status: "Out" },
    { name: "Opponent", team: "g1 Away", status: "Questionable" },
    { name: "Other", team: "Another Team", status: "Out" }
  ] };
  const result = build([event], { g1: fresh }, { rankBy: "pregame-probability", sideFilter: "over", injuryReport: report });
  assert.deepEqual(result.legs.map(leg => leg.player), ["Bravo", "Alpha"]);
  const alpha = result.legs.find(leg => leg.player === "Alpha");
  assert.equal(alpha.marketCheck.books, 2);
  assert.equal(alpha.marketCheck.bestBook, "fanduel");
  assert.equal(alpha.marketCheck.bestPrice, 1.8);
  assert.ok(Math.abs(alpha.marketCheck.medianPrice - 1.7) < 1e-9);
  assert.equal(alpha.marketCheck.medianLine, 20.5);
  assert.equal(alpha.marketCheck.lineBooks, 3);
  assert.equal(alpha.marketCheck.probabilityBooks, 2);
  assert.deepEqual(alpha.availability.map(item => item.name), ["Teammate", "Opponent"]);
});

test("missing comparisons do not invent a fair probability and push-prone lines are excluded", () => {
  const event = game("g1", now + hour);
  const single = eventOdds({ draftkings: { player_points: [["Example", 20.5, 1.7, 2.8]] } });
  const [leg] = build([event], { g1: single }, { rankBy: "pregame-probability", sideFilter: "over" }).legs;
  assert.ok(leg);
  assert.equal(leg.marketCheck, null);
  assert.equal(leg.availability, undefined);
  const integer = eventOdds({
    draftkings: { player_points: [["Example", 20, 1.7, 2.8]] },
    fanduel: { player_points: [["Example", 20, 1.8, 2.6]] }
  });
  assert.equal(build([event], { g1: integer }, { rankBy: "pregame-probability", sideFilter: "over" }).legs.length, 0);
});

test("whole and quarter lines cannot create suggestions or support a half-point estimate", () => {
  const event = game("g1", now + hour);
  const odds = eventOdds({
    draftkings: { player_points: [
      ["Integer", 20, 1.5, 3.5], ["Quarter", 20.25, 1.5, 3.5],
      ["Reference", 21, 1.5, 3.5], ["Reference", 20.5, 2, 1.9],
      ["Valid", 20.5, 1.5, 3.5]
    ] }
  });
  const result = build([event], { g1: odds }, { rankBy: "pregame-probability", sideFilter: "over" });
  assert.deepEqual(result.legs.map(leg => leg.player), ["Valid"]);
});

test("long shots, heavy favourites and prices far below fair are left out", () => {
  const [fav, favUnder] = prices(0.8);
  const [dog, dogUnder] = prices(0.27);
  const result = build([game("g1", now + hour)], {
    g1: eventOdds({
      draftkings: {
        player_points: [["Favourite", 8.5, 1.2, 4.5], ["Long Shot", 30.5, 3.8, 1.25], ["Short Price", 10.5, 1.6, 2.3]],
        player_rebounds: [["Fair Leg", 9.5, ...prices(0.56)]]
      },
      fanduel: {
        player_points: [["Favourite", 8.5, fav, favUnder], ["Long Shot", 30.5, dog, dogUnder], ["Short Price", 10.5, 2.0, 1.8]],
        player_rebounds: [["Fair Leg", 9.5, ...prices(0.56)]]
      }
    })
  });
  assert.deepEqual(result.legs.map(leg => [leg.player, leg.side]), [["Long Shot", "under"], ["Fair Leg", "over"]]);
});

test("Under picks use their own betslip link and never duplicate the player's Over", () => {
  const rows = [["Under Player", 22.5, ...prices(0.4)]];
  const odds = eventOdds({ draftkings: { player_points: rows }, fanduel: { player_points: rows } });
  odds.bookmakers[0].markets[0].outcomes[1].link = "https://book.example/under-pick";
  const { legs } = build([game("g1", now + hour)], { g1: odds });
  assert.equal(legs.length, 1);
  assert.equal(legs[0].side, "under");
  assert.equal(legs[0].link, "https://book.example/under-pick");
  assert.equal(legs[0].probability, 0.6);
  assert.equal(legs[0].price, rows[0][3]);
});

test("stale quotes don't count towards the consensus or the chosen book's price", () => {
  const fresh = eventOdds({ draftkings: { player_points: [["Fresh Book", 20.5, ...prices(0.58)]] } });
  const stale = eventOdds({ fanduel: { player_points: [["Fresh Book", 20.5, ...prices(0.58)]] } }, now - 30 * minute);
  const odds = { bookmakers: [...fresh.bookmakers, ...stale.bookmakers] };
  assert.equal(build([game("g1", now + hour)], { g1: odds }).legs.length, 0);

  const staleTarget = eventOdds({ draftkings: { player_points: [["Old Price", 20.5, ...prices(0.58)]] } }, now - 30 * minute);
  const others = eventOdds({
    fanduel: { player_points: [["Old Price", 20.5, ...prices(0.58)]] },
    betmgm: { player_points: [["Old Price", 20.5, ...prices(0.58)]] }
  });
  const result = build([game("g1", now + hour)], { g1: { bookmakers: [...staleTarget.bookmakers, ...others.bookmakers] } });
  assert.equal(result.legs.length, 0);
  assert.equal(result.bookGames, 1);
});

test("suggestions require verifiable current quote and fetch timestamps", () => {
  const rows = [["Example", 20.5, ...prices(.6)]];
  const valid = () => eventOdds({ draftkings: { player_points: rows }, fanduel: { player_points: rows } });
  const event = game("g1", now + hour);
  const run = (odds, fetchedAt = now, at = now) => buildBestParlay({
    events: [event], oddsByEvent: new Map([["g1", { data: odds, fetchedAt }]]),
    book: "draftkings", markets: nba, rankBy: "pregame-probability", now: at
  });
  assert.equal(run(valid()).legs.length, 1);
  for (const index of [0, 1]) {
    const missing = valid();
    delete missing.bookmakers[index].last_update;
    delete missing.bookmakers[index].markets[0].last_update;
    const legs = run(missing).legs;
    assert.equal(legs.length, index === 0 ? 0 : 1);
    if (legs.length) assert.equal(legs[0].books, 1);
  }
  const fallback = valid();
  delete fallback.bookmakers[0].markets[0].last_update;
  assert.equal(run(fallback).legs.length, 1);
  assert.equal(run(valid(), NaN).legs.length, 0);
  assert.equal(run(valid(), now + 1).legs.length, 0);
  assert.equal(run(eventOdds({ draftkings: { player_points: rows }, fanduel: { player_points: rows } }, now + minute)).legs.length, 0);
  assert.equal(run(valid(), now, now + 21 * minute).legs.length, 0);
});

test("injured players are skipped and counted", () => {
  const rows = [["LeBron James", 24.5, ...prices(0.6)], ["Austin Reaves", 15.5, ...prices(0.55)]];
  const result = build([game("g1", now + hour)], {
    g1: eventOdds({ draftkings: { player_points: rows }, fanduel: { player_points: rows } })
  }, { injured: injuredPlayers({ injuries: [{ name: "LeBron James", status: "Out" }, { name: "Austin Reaves", status: "Probable" }] }) });
  assert.deepEqual(result.legs.map(leg => leg.player), ["Austin Reaves"]);
  assert.equal(result.injuredSkipped, 1);
});

test("one leg per player, spread across games strongest first", () => {
  const both = markets => eventOdds({ draftkings: markets, fanduel: markets });
  const odds = {
    g1: both({
      player_points: [["A One", 20.5, ...prices(0.6)], ["A Two", 12.5, ...prices(0.58)]],
      player_rebounds: [["A One", 7.5, ...prices(0.62)]]
    }),
    g2: both({ player_points: [["B One", 18.5, ...prices(0.55)], ["B Two", 9.5, ...prices(0.53)]] }),
    g3: both({ player_assists: [["C One", 6.5, ...prices(0.57)]] })
  };
  const events = [game("g1", now + hour), game("g2", now + 2 * hour), game("g3", now + 3 * hour)];
  const result = build(events, odds);
  assert.deepEqual(result.legs.map(leg => leg.player), ["A One", "C One", "B One", "A Two", "B Two"]);
  assert.equal(result.legs[0].market, "player_rebounds");
  assert.deepEqual(build(events, odds, { maxLegs: 4 }).legs.map(leg => leg.player), ["A One", "C One", "B One", "A Two"]);
  assert.deepEqual(result.alternates, []);
  // The order carries on into the alternates that stand in for legs the user removes.
  const short = build(events, odds, { maxLegs: 2 });
  assert.deepEqual(short.legs.map(leg => leg.player), ["A One", "C One"]);
  assert.deepEqual(short.alternates.map(leg => leg.player), ["B One", "A Two", "B Two"]);
  assert.ok(short.alternates.every(leg => leg.eventId && !("score" in leg)));
  assert.deepEqual(build(events, odds, { maxLegs: 2, alternateLegs: 1 }).alternates.map(leg => leg.player), ["B One"]);
  // Guests only get the first market, so the assists-only game drops out.
  const guest = build(events, odds, { markets: [nba[0]] });
  assert.deepEqual(guest.legs.map(leg => leg.player), ["A One", "B One", "A Two", "B Two"]);
  assert.equal(guest.legs[0].market, "player_points");
  assert.equal(guest.bookGames, 2);
});

test("side filters return only Over or only Under legs", () => {
  const rows = [
    ["Over Lean", 20.5, ...prices(0.6)],
    ["Under Lean", 16.5, ...prices(0.4)]
  ];
  const odds = {
    g1: eventOdds({ draftkings: { player_points: rows }, fanduel: { player_points: rows } })
  };

  const overs = build([game("g1", now + hour)], odds, { sideFilter: "over" });
  const unders = build([game("g1", now + hour)], odds, { sideFilter: "under" });

  assert.deepEqual(overs.legs.map(leg => [leg.player, leg.side]), [["Over Lean", "over"]]);
  assert.deepEqual(unders.legs.map(leg => [leg.player, leg.side]), [["Under Lean", "under"]]);
});

test("alternate sportsbook ladders supply an eligible lower rebound line", () => {
  const result = build([game("g1", now + hour)], {
    g1: eventOdds({
      draftkings: {
        player_rebounds: [["Ace Bailey", 5.5, ...prices(0.55)]],
        player_rebounds_alternate: [["Ace Bailey", 3.5, 1.2, 6.0]]
      },
      fanduel: {
        player_rebounds: [["Ace Bailey", 5.5, ...prices(0.55)]],
        player_rebounds_alternate: [["Ace Bailey", 3.5, 1.2, 6.0]]
      }
    })
  }, { markets: ["player_rebounds"], rankBy: "lowest-line", sideFilter: "over" });

  assert.deepEqual(result.legs.map(leg => [leg.player, leg.line, leg.side, leg.price]), [["Ace Bailey", 3.5, "over", 1.2]]);
  assert.equal(result.legs[0].books, 2);
});

test("suggestions admit -500 or better but exclude shorter prices on either side", () => {
  for (const side of ["over", "under"]) {
    for (const [price, allowed] of [[1.1999, false], [1.2, true], [1.25, true], [2, true]]) {
      const row = side === "over" ? ["Example", 20.5, price, 6] : ["Example", 20.5, 6, price];
      const odds = eventOdds({ draftkings: { player_points: [row] }, fanduel: { player_points: [row] } });
      const result = build([game("g1", now + hour)], { g1: odds }, { rankBy: "pregame-probability", sideFilter: side });
      assert.equal(result.legs.length, allowed ? 1 : 0, `${side} at ${price}`);
      if (allowed) assert.equal(result.legs[0].price, price);
    }
  }
});

test("live NBA context applies the same price boundary before choosing a line", () => {
  const event = game("live", now - hour, true);
  for (const [price, allowed] of [[1.1999, false], [1.2, true], [1.25, true], [2, true]]) {
    const odds = eventOdds({ draftkings: { player_points: [["Role Player", 25.5, price, 12]] } });
    const result = build([event], { live: odds }, { sport: "basketball_nba", rankBy: "live-performance", sideFilter: "over",
      liveGames: new Map([["live", contextGame()]]) });
    assert.equal(result.legs.length, allowed ? 1 : 0, `NBA at ${price}`);
    if (allowed) assert.equal(result.legs[0].price, price);
  }
});

test("live market-based suggestions apply the same price boundary", () => {
  const event = game("live", now - hour, true);
  const box = hoopsGame(2, "0.0", [side("HOME", 50, [hooper("Example", { MIN: 20, PTS: 18 })]),
    side("AWAY", 48, [])], "Halftime");
  for (const [price, allowed] of [[1.1999, false], [1.2, true], [1.25, true], [2, true]]) {
    const odds = eventOdds({ draftkings: { player_points: [["Example", 25.5, price, 6]] } });
    const result = build([event], { live: odds }, { sport: "basketball_wnba", rankBy: "live-performance", sideFilter: "over",
      liveGames: new Map([["live", box]]) });
    assert.equal(result.legs.length, allowed ? 1 : 0, `WNBA at ${price}`);
    if (allowed) assert.equal(result.legs[0].price, price);
  }
});

test("pre-game probability ranks the book's lines by the average of complete two-sided book references", () => {
  const chance = (over, under) => (1 / over) / (1 / over + 1 / under);
  const rounded = value => Math.round(value * 10_000) / 10_000;
  const events = [game("g1", now + hour), game("g2", now + 2 * hour)];
  const odds = {
    g1: eventOdds({
      draftkings: {
        player_points: [["Alpha Player", 20.5, 2, 3], ["Bravo Player", 18.5, 3, 2]],
        player_rebounds: [["Alpha Player", 8.5, 2, 4]],
        player_points_alternate: [["Bravo Player", 10.5, 1.05, 9]]
      },
      fanduel: { player_points: [["Alpha Player", 20.5, 2.1, 3], ["Bravo Player", 18.5, 3.2, 2], ["Foxtrot Player", 12.5, 1.3, 3.5]] }
    }),
    g2: eventOdds({
      draftkings: {
        player_points: [["Hotel Player", 10.5, 2, 5]],
        player_assists: [["Charlie Player", 6.5, 4, 2], ["Delta Player", 4.5, 2, 3], ["Echo Player", 3.5, 2, 2 * 0.55 / 0.45]]
      }
    })
  };
  const options = { rankBy: "pregame-probability", maxLegs: 4, includeScore: true };
  const result = build(events, odds, options);
  const all = [...result.legs, ...result.alternates];
  // Global order (not game by game), one pick per player, positive prices only; lines the book doesn't offer, and its
  // alternate lines no book prices both ways in a main market, are left out.
  assert.deepEqual(all.map(leg => [leg.player, leg.market, leg.line, leg.side, leg.price]), [
    ["Hotel Player", "player_points", 10.5, "over", 2],
    ["Charlie Player", "player_assists", 6.5, "under", 2],
    ["Alpha Player", "player_rebounds", 8.5, "over", 2],
    ["Bravo Player", "player_points", 18.5, "under", 2],
    ["Delta Player", "player_assists", 4.5, "over", 2],
    ["Echo Player", "player_assists", 3.5, "over", 2]
  ]);
  assert.equal(result.legs.length, 4);
  assert.equal(all[0].probability, rounded(chance(2, 5)));
  assert.equal(all[0].books, 1, "a line only the chosen book quotes still counts, as in Player Props");
  assert.equal(all[3].probability, rounded(((1 - chance(3, 2)) + (1 - chance(3.2, 2))) / 2));
  assert.equal(all[3].books, 2);
  assert.ok(all.every(leg => !leg.alternate && leg.price >= 2 && leg.probability >= 0.55));
  assert.deepEqual(all.map(leg => leg._rank), [...all.map(leg => leg._rank)].sort((a, b) => b - a));

  const overs = build(events, odds, { ...options, sideFilter: "over" });
  assert.deepEqual([...overs.legs, ...overs.alternates].map(leg => leg.player), ["Hotel Player", "Alpha Player", "Delta Player", "Echo Player"]);
  const unders = build(events, odds, { ...options, sideFilter: "under" });
  assert.deepEqual(unders.legs.map(leg => leg.player), ["Charlie Player", "Bravo Player"]);
  const healthy = build(events, odds, { ...options, injured: new Set([normalizePlayerName("Alpha Player")]) });
  assert.ok([...healthy.legs, ...healthy.alternates].every(leg => leg.player !== "Alpha Player"));
  assert.equal(healthy.injuredSkipped, 1);
});

test("pregame references never combine one-sided prices from different books or count a duplicate book", () => {
  const event = game("g1", now + hour);
  const oneSided = eventOdds({
    draftkings: { player_points: [["Player", 20.5, 2, undefined]] },
    fanduel: { player_points: [["Player", 20.5, undefined, 3]] }
  });
  assert.equal(build([event], { g1: oneSided }, { rankBy: "pregame-probability", sideFilter: "over" }).legs.length, 0);
  const paired = eventOdds({ draftkings: { player_points: [["Player", 20.5, 2, 3]] } });
  paired.bookmakers.push({ ...paired.bookmakers[0] });
  const [leg] = build([event], { g1: paired }, { rankBy: "pregame-probability", sideFilter: "over" }).legs;
  assert.equal(leg.books, 1);
  assert.equal(leg.probability, 0.6);
});

test("pre-game probability takes the book's alternate lines at another book's two-way main-line percentage", () => {
  const chance = (over, under) => (1 / over) / (1 / over + 1 / under);
  const rounded = value => Math.round(value * 10_000) / 10_000;
  const result = build([game("g1", now + hour)], {
    g1: eventOdds({
      draftkings: {
        player_points: [["Alpha Player", 14.5, 1.9, 1.9], ["Bravo Player", 20.5, 1.85, 1.95], ["Charlie Player", 249.5, 1.88, 1.92]],
        player_points_alternate: [
          ["Alpha Player", 10.5, 2, 6], ["Bravo Player", 15.5, 1.2, 4.6],
          ["Charlie Player", 224.5, 2.1, 3.5], ["Charlie Player", 199.5, 2, 4.6]
        ]
      },
      bovada: {
        player_points: [["Alpha Player", 14.5, 1.87, 1.93], ["Alpha Player", 10.5, 2.1, 5.8], ["Charlie Player", 229.5, 1.4, 2.9]],
        // Alternate ladders never set a percentage, as they don't on Player Props.
        player_points_alternate: [["Bravo Player", 15.5, 1.25, 4]]
      }
    })
  }, { rankBy: "pregame-probability", includeScore: true });

  // The book has no Over 229.5 for Charlie, so its nearest easier line, Over 224.5, takes that line's percentage;
  // the even easier Over 199.5 shares it but pays less.
  assert.deepEqual(result.legs.map(leg => [leg.player, leg.line, leg.side, leg.price, leg.alternate]), [
    ["Alpha Player", 10.5, "over", 2, true],
    ["Charlie Player", 224.5, "over", 2.1, true]
  ]);
  assert.equal(result.legs[0].probability, rounded(chance(2.1, 5.8)));
  assert.equal(result.legs[0].books, 1);
  assert.equal(result.legs[1].probability, rounded(chance(1.4, 2.9)));
  assert.equal(result.legs[0].probabilitySupportLine, 10.5);
  assert.equal(result.legs[1].probabilitySupportLine, 229.5);
});

test("suggested picks and replacements clear 55% at any odds before rounding without hiding eligible alternate lines", () => {
  const odds = eventOdds({ draftkings: {
    player_points: [
      ["Boundary Pick", 20.5, 2, 2 * 0.55 / 0.45],
      ["Below Threshold", 20.5, 2, 2 * 0.54999 / (1 - 0.54999)],
      ["Short Price", 20.5, 1.25, 9],
      ["Alternate Pick", 20.5, 1.8, 2.8]
    ],
    player_points_alternate: [["Alternate Pick", 19.5, 2.1, 3]]
  } });
  const options = { rankBy: "pregame-probability", sideFilter: "over", maxLegs: 1 };
  const result = build([game("next", now + hour)], { next: odds }, options);
  assert.deepEqual(result.legs.map(leg => [leg.player, leg.line, leg.price]), [["Short Price", 20.5, 1.25]], "a favorite at minus odds qualifies");
  assert.deepEqual(result.alternates.map(leg => [leg.player, leg.line, leg.price]), [["Alternate Pick", 19.5, 2.1], ["Boundary Pick", 20.5, 2]]);
  assert.equal(result.alternates[1].probability, 0.55);
  const excluded = build([game("next", now + hour)], { next: odds }, {
    ...options, injured: new Set(["boundarypick", "alternatepick", "shortprice"])
  });
  assert.deepEqual([excluded.legs, excluded.alternates], [[], []]);
});

test("cross-sport aggregation ranks sides together and keeps sport identity", () => {
  const result = combineBestParlays([
    {
      sport: "basketball_nba",
      legs: [
        { player: "Same Player", side: "under", probability: 0.6, books: 3, _rank: 0.61 },
        { player: "NBA Player", side: "over", probability: 0.57, books: 2, _rank: 0.58 }
      ],
      alternates: [{ player: "NBA Alternate", side: "over", probability: 0.55, books: 2, _rank: 0.56 }]
    },
    {
      sport: "americanfootball_nfl",
      legs: [{ player: "Same Player", side: "over", probability: 0.62, books: 3, _rank: 0.63 }],
      alternates: []
    }
  ], { maxLegs: 2, alternateLegs: 1 });

  assert.deepEqual(result.legs.map(leg => [leg.sport, leg.player, leg.side]), [
    ["americanfootball_nfl", "Same Player", "over"],
    ["basketball_nba", "Same Player", "under"]
  ]);
  assert.deepEqual(result.alternates.map(leg => leg.player), ["NBA Player"]);
  assert.ok([...result.legs, ...result.alternates].every(leg => !("_rank" in leg)));
});

test("mixed tickets rank context picks and replacements separately from market-based estimates", () => {
  const context = (player, eventId, contextScore) => ({ player, eventId, contextScore, selectionBasis: "live-context" });
  const parts = [
    { sport: "basketball_nba", legs: [context("A", "1", .04)], alternates: [context("B", "1", .03)] },
    { sport: "americanfootball_nfl", legs: [context("C", "2", .06)] },
    { sport: "icehockey_nhl", legs: [{ player: "D", eventId: "3", probability: .98 }] }
  ];
  const ticket = smartTicket(combineBestParlays(parts));
  assert.deepEqual(ticket.legs.map(leg => leg.player), ["C", "A"]);
  assert.deepEqual(ticket.alternates.map(leg => leg.player), ["D"]);
  assert.equal(ticket.legs[0].contextScore, .06);
  assert.equal(smartTicket(combineBestParlays(parts.slice(0, 1))).legs.length, 0);
});

test("games the book hasn't priced are skipped and unsafe links are dropped", () => {
  const rows = [["Safe Link", 20.5, ...prices(0.6), "javascript:alert(1)"]];
  const result = build([game("g1", now + hour), game("g2", now + hour)], {
    g1: eventOdds({ draftkings: { player_points: rows }, fanduel: { player_points: rows } }),
    g2: eventOdds({ fanduel: { player_points: [["Other Book", 20.5, ...prices(0.6)]] } })
  });
  assert.equal(result.bookGames, 1);
  assert.equal(result.legs.length, 1);
  assert.equal(result.legs[0].link, "");
  assert.equal(result.legs[0].eventLink, "https://draftkings.example/event");
  assert.deepEqual(build([game("g1", now)], {}).legs, []);
  assert.equal(build([game("g1", now)], {}).pricesAt, "");
});

test("games past their listed start that haven't begun wait with the upcoming games", () => {
  const slate = selectSlate([game("late-tip", now - 10 * minute), game("on", now - hour), game("soon", now + hour)], now, 8,
    new Set(["late-tip"]));
  assert.equal(slate.scope, "live");
  assert.deepEqual(slate.events.map(event => [event.id, event.live]), [["on", true], ["late-tip", false], ["soon", false]]);
  const waiting = selectSlate([game("late-tip", now - 10 * minute), game("tonight", now + 3 * hour)], now, 8, new Set(["late-tip"]));
  assert.equal(waiting.scope, "soon");
  assert.deepEqual(waiting.events.map(event => [event.id, event.live]), [["late-tip", false], ["tonight", false]]);
});

// ---- Live reads ----

const hoopsLabels = ["MIN", "PTS", "FG", "3PT", "FT", "REB", "AST", "TO", "STL", "BLK", "OREB", "DREB", "PF", "+/-"];
// A box-score entry as /api/live-game returns it.
function hooper(name, numbers = {}, details = {}) {
  const values = { MIN: 0, PTS: 0, FG: "0-0", REB: 0, AST: 0, PF: 0, ...numbers };
  return {
    id: name, name, position: "G", starter: true, starterConfirmed: true, onCourt: true, ...details,
    stats: hoopsLabels.map(label => ({ label, value: String(values[label] ?? "0") }))
  };
}
const side = (abbreviation, score, players) => ({ abbreviation, score: String(score), players });
const hoopsGame = (period, clock, teams, periodLabel = `${clock} - ${period}`) => ({ state: "in", period, clock, periodLabel, teams });
const nbaRead = (game, player, line = 25.5, market = "player_points") =>
  liveRead({ sport: "basketball_nba", market, line, player, game });

const contextRead = (box, { player = "Role Player", side: pickSide = "over", line = 25.5, market = "player_points" } = {}) =>
  liveRead({ sport: "basketball_nba", market, line, player, game: box, side: pickSide, performance: true });
const contextGame = (period = 2, clock = "0:00", numbers = {}, details = {}, gap = 2) =>
  hoopsGame(period, clock, [
    { ...side("HOME", 60, [hooper("Role Player", { MIN: 20, PTS: 18, FG: "6-14", "3PT": "2-6", FT: "4-4", ...numbers }, details)]), id: "home" },
    { ...side("AWAY", 60 - gap, []), id: "away" }
  ]);

test("live pick alerts include independent proximity and context signals for offered lines", () => {
  const event = game("alert", now - hour, true);
  const box = { ...contextGame(), updatedAt: iso(now) };
  const odds = { data: eventOdds({ draftkings: { player_points: [
    ["Role Player", 18.5, 1.8, 1.8], ["Role Player", 25.5, 1.8, 1.8]
  ] } }), fetchedAt: now };
  const alerts = livePickAlerts({ sport: "basketball_nba", event, game: box, odds, book: "draftkings", markets: ["player_points"], now });
  assert.ok(alerts.some(alert => alert.line === 18.5 && alert.side === "over" && alert.near));
  assert.ok(alerts.some(alert => alert.line === 25.5 && alert.side === "over" && alert.positive && !alert.near));
  assert.ok(alerts.every(alert => alert.quotedAt === iso(now) && alert.boxFetchedAt === iso(now)));
});

test("live pick alerts reject stale, final, already decided, unsupported and integer-line data", () => {
  const event = game("alert", now - hour, true);
  const box = { ...contextGame(), updatedAt: iso(now) };
  const makeOdds = (updated = now) => ({ data: eventOdds({ draftkings: { player_points: [
    ["Role Player", 17.5, 1.8, 1.8], ["Role Player", 18, 1.8, 1.8], ["Role Player", 18.5, 1.8, 1.8]
  ] } }, updated), fetchedAt: now });
  const run = (overrides = {}) => livePickAlerts({ sport: "basketball_nba", event, game: box, odds: makeOdds(),
    book: "draftkings", markets: ["player_points"], now, ...overrides });
  assert.ok(run().some(alert => alert.line === 18.5 && alert.side === "over"));
  assert.ok(run().every(alert => alert.line !== 18 && !(alert.line === 17.5 && alert.side === "over")));
  assert.deepEqual(run({ game: { ...box, state: "post" } }), []);
  assert.deepEqual(run({ game: { ...box, updatedAt: iso(now - 31_000) } }), []);
  assert.deepEqual(run({ odds: makeOdds(now - 61_000) }), []);
  assert.deepEqual(run({ book: "fanduel" }), []);
  assert.deepEqual(run({ markets: ["player_threes"] }), []);
});

test("live pick signals require actual scores and player stats across game and hockey markets", () => {
  const event = game("alert", now - hour, true);
  const totalOdds = { data: eventOdds({ draftkings: { totals: [
    [`${event.home_team} vs ${event.away_team}`, 118.5, 1.8, 1.8]
  ] } }), fetchedAt: now };
  const box = { ...contextGame(), updatedAt: iso(now) };
  const total = gameBox => livePickAlerts({ sport: "basketball_nba", event, game: gameBox, odds: totalOdds,
    book: "draftkings", markets: ["totals"], now });
  assert.ok(total(box).some(alert => alert.near && alert.current === 118));
  assert.deepEqual(total({ ...box, teams: [box.teams[0], { ...box.teams[1], score: "" }] }), []);
  const goalie = { name: "Goalie", stats: [{ label: "SV", value: "24" }] };
  const hockey = { state: "in", period: 2, clock: "10:00", updatedAt: iso(now),
    teams: [side("HOME", 1, [goalie]), side("AWAY", 2, [])] };
  const savesOdds = { data: eventOdds({ draftkings: { player_total_saves: [["Goalie", 24.5, 1.8, 1.8]] } }), fetchedAt: now };
  const saves = gameBox => livePickAlerts({ sport: "icehockey_nhl", event, game: gameBox, odds: savesOdds,
    book: "draftkings", markets: ["player_total_saves"], now });
  assert.ok(saves(hockey).some(alert => alert.near && alert.current === 24));
  assert.deepEqual(saves({ ...hockey, teams: [side("HOME", 1, [{ ...goalie, stats: [] }]), hockey.teams[1]] }), []);
});

test("tennis live signals only use verified match game totals one game away", () => {
  const event = game("tennis-alert", now - hour, true);
  const odds = { data: eventOdds({ draftkings: { totals: [
    [`${event.home_team} vs ${event.away_team}`, 18.5, 1.8, 1.8],
    [`${event.home_team} vs ${event.away_team}`, 20.5, 1.8, 1.8]
  ] } }), fetchedAt: now };
  const box = { state: "in", updatedAt: iso(now), periodLabel: "Set 2",
    tennis: { scoresKnown: true, review: false },
    teams: [side("HOME", 10, []), side("AWAY", 8, [])] };
  const run = gameBox => livePickAlerts({ sport: "tennis_atp_sample", event, game: gameBox, odds,
    book: "draftkings", markets: ["totals"], now });
  assert.deepEqual(run(box).map(alert => [alert.line, alert.side, alert.current]), [[18.5, "over", 18]]);
  assert.deepEqual(run({ ...box, tennis: { scoresKnown: true, review: true } }), []);
  assert.deepEqual(run({ ...box, tennis: { scoresKnown: false, review: false } }), []);
  assert.deepEqual(run({ ...box, state: "post" }), []);
  assert.deepEqual(run({ ...box, teams: [side("HOME", 10.5, []), side("AWAY", 8, [])] }), []);
});

test("soccer live totals do not use extra-time scores for regulation markets", () => {
  const event = game("soccer-alert", now - hour, true);
  const odds = { data: eventOdds({ draftkings: { totals: [
    [`${event.home_team} vs ${event.away_team}`, 2.5, 1.8, 1.8]
  ] } }), fetchedAt: now };
  const box = { state: "in", period: 2, clock: "80:00", updatedAt: iso(now),
    teams: [side("HOME", 1, []), side("AWAY", 1, [])] };
  const run = gameBox => livePickAlerts({ sport: "soccer_uefa_champs_league", event, game: gameBox, odds,
    book: "draftkings", markets: ["totals"], now });
  assert.ok(run(box).some(alert => alert.near));
  assert.deepEqual(run({ ...box, period: 3, clock: "100:00" }), []);
});

test("NBA context waits for Q2, applies quarter foul thresholds and withholds volatile closing games", () => {
  const first = contextGame(1, "4:00", { MIN: 8, PTS: 9 });
  assert.equal(contextRead(first).skip, "settling");
  assert.equal(contextRead(first, { side: "under" }).skip, "settling");
  for (const [period, clock, minutes, fouls] of [[1, "4:00", 8, 2], [2, "6:00", 14, 3], [3, "6:00", 24, 4]]) {
    const box = contextGame(period, clock, { MIN: minutes, PF: fouls });
    assert.equal(contextRead(box).skip, "fouls");
  }
  assert.equal(contextRead(contextGame(2, "12:00", { MIN: 10, PTS: 12 })).read.model, "nba-context");
  assert.equal(contextRead(contextGame(4, "6:00", { MIN: 30 }), { side: "under", line: 40.5 }).skip, "volatile");
  assert.ok(contextRead(contextGame(4, "6:01", { MIN: 30 }), { side: "under", line: 40.5 }).read);
  const late = contextRead(contextGame(4, "8:00", { MIN: 30 }), { side: "under", line: 30.5 });
  assert.ok(late.read.notes.some(note => /adjustment is halved/.test(note.text)));
  assert.ok(Math.abs(late.bonus) <= 0.06);
});

test("NBA blowouts reduce starter Under minutes without inventing bench minutes", () => {
  const read = (starter, gap, side = "under") =>
    contextRead(contextGame(3, "5:00", { MIN: 24, PTS: 12 }, { starter }, gap), { side, line: 30.5 });
  assert.equal(read(true, 20, "over").skip, "blowout");
  assert.ok(read(true, 20).read.remainingMinutes < read(true, 10).read.remainingMinutes);
  assert.ok(read(true, 20).bonus > read(true, 10).bonus);
  assert.equal(read(false, 20).read.remainingMinutes, read(false, 10).read.remainingMinutes);
  assert.ok(read(false, 20).read.notes.some(note => /no automatic extra minutes/.test(note.text)));
  assert.ok(contextRead(contextGame(3, "5:00", { MIN: 24, PF: 4, PTS: 8 }), { side: "under" }).read.remainingMinutes <
    contextRead(contextGame(3, "5:00", { MIN: 24, PF: 1, PTS: 8 }), { side: "under" }).read.remainingMinutes);
});

test("NBA shot volume changes ranking at equal odds without rewarding hot shooting alone", () => {
  const cold = hooper("Cold Volume", { MIN: 20, PTS: 12, FG: "4-18", "3PT": "2-8", FT: "2-2" });
  const hot = hooper("Hot Low Volume", { MIN: 20, PTS: 12, FG: "4-5", "3PT": "2-2", FT: "2-2" });
  const box = hoopsGame(2, "0:00", [side("HOME", 60, [cold, hot]), side("AWAY", 58, [])]);
  const rows = [cold, hot].map(player => [player.name, 19.5, ...prices(0.65, -0.5)]);
  const result = build([game("live", now - hour, true)], { live: eventOdds({ draftkings: { player_points: rows } }) },
    { sport: "basketball_nba", rankBy: "live-performance", sideFilter: "over", liveGames: new Map([["live", box]]) });
  assert.equal(result.legs.length, 2);
  assert.deepEqual(result.legs.map(leg => leg.player), ["Cold Volume", "Hot Low Volume"]);
  assert.ok(result.legs[0].contextScore > result.legs[1].contextScore);
  assert.ok(result.legs[0].read.projected > result.legs[1].read.projected);
  assert.ok(result.legs[0].read.notes.some(note => /18 field-goal attempts/.test(note.text)));
  assert.ok(result.legs[0].read.notes.some(note => /misses do not guarantee/.test(note.text)));
});

test("NBA full substitution history adjusts confirmed quarter entries and extended rests only", () => {
  const substitution = (entered, exited, period = 2, clock = "11:30") => ({
    type: { text: "Substitution" }, team: { id: "home" }, period: { number: period }, clock: { displayValue: clock },
    text: `${entered} enters the game for ${exited}`
  });

  test("the same NBA offer can switch from Over to Under as minutes, fouls and workload change", () => {
    const event = game("live", now - hour, true);
    const offered = eventOdds({ draftkings: { player_points: [["Role Player", 25.5, 1.2, 12]] } });
    const run = box => build([event], { live: offered }, { sport: "basketball_nba", rankBy: "live-performance", liveGames: new Map([["live", box]]) });
    assert.equal(run(contextGame()).legs[0].side, "over");
    assert.equal(run(contextGame(2, "0:00", { MIN: 14, PF: 3, PTS: 7, FG: "3-7", "3PT": "1-3", FT: "0-0" })).legs[0].side, "under");
    assert.equal(run(contextGame(1, "4:00", { MIN: 8, PTS: 6 })).legs.length, 0);
  });
  const plays = [substitution("Role Player", "Other Player"), ...Array.from({ length: 30 }, () => ({ text: "misses shot" }))];
  const rotation = nbaRotationEvents(plays);
  assert.equal(rotation.length, 1, "an entry older than the display play window is retained");
  const box = contextGame(2, "8:00", { MIN: 12, PTS: 14 });
  const normal = contextRead(box);
  const entered = contextRead({ ...box, rotation });
  assert.equal(entered.read.rotation, "quarter-entry");
  assert.ok(entered.read.remainingMinutes > normal.read.remainingMinutes);
  assert.equal(contextRead({ ...box, rotation: rotation.map(event => ({ ...event, teamId: "away" })) }).read.rotation, "unconfirmed");
  box.teams[0].players[0].onCourt = false;
  box.clock = "6:00";
  const resting = contextRead({ ...box, rotation: nbaRotationEvents([substitution("Other Player", "Role Player")]) });
  assert.equal(resting.read.rotation, "extended-rest");
  assert.ok(resting.read.remainingMinutes < contextRead(box).read.remainingMinutes);
  box.teams[0].players[0].onCourtConfirmed = false;
  assert.equal(contextRead({ ...box, rotation }).read.rotation, "unconfirmed");
  assert.deepEqual(nbaRotationEvents([substitution("A", "B", 5), substitution("A", "B", 2, "99:00"), { text: "Timeout" }]), []);
});

test("NBA departures require confirmed availability and supporting workload for role adjustments", () => {
  const box = contextGame(2, "0:00");
  box.date = iso(now - hour);
  box.updatedAt = iso(now);
  const helpers = Array.from({ length: 4 }, (_, i) =>
    hooper(`Teammate ${i}`, { MIN: 12, FG: "2-5", "3PT": "0-0", FT: "0-0", TO: 1 }));
  box.teams[0].players.push(...helpers);
  const baseline = contextRead(box);
  helpers[0].ejected = true;
  const pivot = contextRead(box);
  assert.deepEqual(pivot.read.unavailableTeammates, ["Teammate 0"]);
  assert.ok(pivot.bonus > baseline.bonus);
  assert.ok(pivot.read.notes.some(note => /redistribution is not confirmed/.test(note.text)));
  assert.equal(contextRead(box, { player: "Teammate 0", side: "under" }).skip, "removed");
  box.teams[0].players[0].onCourt = false;
  const restingPivot = contextRead(box);
  helpers[0].ejected = false;
  assert.equal(restingPivot.bonus, contextRead(box).bonus, "an unavailable teammate cannot boost a resting player");
  box.teams[0].players[0].onCourt = true;
  box.teams[0].players[0].stats.find(stat => stat.label === "AST").value = "3";
  helpers[3].stats = helpers[3].stats.filter(stat => stat.label !== "AST");
  const assistBaseline = contextRead(box, { market: "player_assists", line: 4.5 }).bonus;
  helpers[0].ejected = true;
  assert.equal(contextRead(box, { market: "player_assists", line: 4.5 }).bonus, assistBaseline,
    "incomplete team assists cannot support an injury-pivot boost");
  helpers[0].ejected = false;
  helpers[0].onCourt = false;
  box.injuries = [{ teamId: "home", name: helpers[0].name, status: "Out", reportedAt: iso(now - minute) }];
  assert.deepEqual(contextRead(box).read.unavailableTeammates, ["Teammate 0"]);
  box.injuries[0].reportedAt = iso(now - 2 * hour);
  assert.deepEqual(contextRead(box).read.unavailableTeammates, [], "old reports cannot establish an in-game exit");
  box.injuries[0].reportedAt = iso(now - minute);
  box.injuries[0].teamId = "away";
  assert.deepEqual(contextRead(box).read.unavailableTeammates, [], "another team's report must not match");
  box.teams[0].players[0].stats.find(stat => stat.label === "PF").value = "6";
  assert.equal(contextRead(box, { side: "under" }).skip, "removed");
});

test("NBA possession pace uses full team volume, not score; missing opportunity data stays explicit", () => {
  const box = contextGame(2, "0:00", { FT: "4-4", TO: 2, OREB: 1 });
  const teammate = name => hooper(name, { MIN: 12, FG: "3-8", "3PT": "1-3", FT: "1-2", OREB: 1, TO: 2 });
  box.teams[0].players.push(...Array.from({ length: 4 }, (_, i) => teammate(`Home ${i}`)));
  box.teams[1].players = Array.from({ length: 5 }, (_, i) => teammate(`Away ${i}`));
  const original = contextRead(box);
  // Home: 46 FGA + .44*12 FTA - 5 OREB + 10 TO = 56.28; away = 49.4; pace = 105.68.
  assert.equal(original.read.pacePer48, 105.7);
  box.teams[0].score = "100"; box.teams[1].score = "98";
  assert.equal(contextRead(box).read.pacePer48, original.read.pacePer48);
  box.teams[1].players[0].stats = box.teams[1].players[0].stats.filter(stat => stat.label !== "TO");
  assert.equal(contextRead(box).read.pacePer48, null);
  assert.ok(contextRead(box).read.notes.some(note => /Possession pace unavailable/.test(note.text)));
  for (const [market, pattern] of [["player_assists", /Potential assists.*not available/], ["player_rebounds", /Rebound chances.*not available/]]) {
    const read = contextRead(box, { market, side: "under", line: 8.5 });
    assert.ok(read.read.notes.some(note => pattern.test(note.text)));
  }
});

test("NBA missing minutes, clock, score or confirmed starter data never becomes positive evidence", () => {
  for (const field of ["MIN", "PF"]) {
    const box = contextGame();
    box.teams[0].players[0].stats = box.teams[0].players[0].stats.filter(stat => stat.label !== field);
    assert.equal(contextRead(box).skip, "unverified");
  }
  for (const value of ["", "unknown"]) {
    const box = contextGame(); box.clock = value;
    assert.equal(contextRead(box).skip, "unverified");
  }
  const box = contextGame();
  delete box.teams[1].score;
  assert.equal(contextRead(box).skip, "unverified");
  box.teams[1].score = "58";
  box.teams[0].players[0].starterConfirmed = false;
  assert.equal(contextRead(box).skip, "unverified");
});

test("NBA live-game adapter retains ejections, report times and substitutions older than display plays", async () => {
  const competition = {
    date: iso(now - hour), status: { type: { state: "in" }, period: 2, displayClock: "8:00" },
    competitors: [
      { team: { id: "home", displayName: "Home" }, homeAway: "home", score: "40" },
      { team: { id: "away", displayName: "Away" }, homeAway: "away", score: "38" }
    ]
  };
  const summary = {
    header: { competitions: [competition] },
    boxscore: { players: [{ team: { id: "home" }, statistics: [{
      labels: ["MIN", "PTS", "PF"], athletes: [
        { athlete: { id: "p1", displayName: "Role Player" }, starter: true, active: true, ejected: false, stats: ["12", "14", "1"] },
        { athlete: { id: "p2", displayName: "Other Player" }, starter: true, ejected: true, stats: ["8", "6", "2"] }
      ]
    }] }] },
    plays: [
      { id: "sub", sequenceNumber: 1, type: { text: "Substitution" }, team: { id: "home" },
        period: { number: 2 }, clock: { displayValue: "11:30" }, text: "Role Player enters the game for Other Player" },
      ...Array.from({ length: 30 }, (_, i) => ({ id: `play${i}`, sequenceNumber: i + 2, text: "Missed shot" }))
    ],
    injuries: [{ team: { id: "home" }, injuries: [{ athlete: { displayName: "Other Player" }, status: "Out", date: iso(now - minute) }] }]
  };
  const source = readFileSync(new URL("./server.mjs", import.meta.url), "utf8");
  const from = source.indexOf("async function fetchLiveGame("), to = source.indexOf("\nconst apiCache", from);
  assert.ok(from >= 0 && to > from);
  const context = {
    URL, Date, tennisSupport, nbaRotationEvents, espnScoreboardSports: { basketball_nba: "basketball/nba" },
    soccerSupport: { isSoccer: () => false }, normalizeTeamName: name => name,
    teamsMatch: (team, name) => team.displayName === name,
    fetchEspnJson: async url => url.pathname.endsWith("scoreboard")
      ? { events: [{ id: "g1", competitions: [competition] }] } : summary
  };
  runInNewContext(source.slice(from, to), context);
  const box = await context.fetchLiveGame("basketball_nba", "2025-01-15", "Home", "Away");
  assert.equal(box.plays.length, 25);
  assert.equal(box.rotation.length, 1);
  assert.equal(box.rotation[0].entered, "Role Player");
  assert.equal(box.teams[0].players[1].ejected, true);
  assert.equal(box.teams[0].players[1].onCourtConfirmed, false);
  assert.equal(box.injuries[0].reportedAt, iso(now - minute));
  const read = contextRead(box);
  assert.equal(read.read.rotation, "quarter-entry");
  assert.deepEqual(Array.from(read.read.unavailableTeammates), ["Other Player"]);
});

const nflPlayer = (id, name, values) => ({ id, name, stats: Object.entries(values).map(([label, value]) => ({ label, value: String(value) })) });
const nflBox = (period = 3, clock = "8:00", score = [17, 14]) => ({
  state: "in", period, clock,
  teams: [
    { id: "home", name: "Home Team", abbreviation: "HOME", homeAway: "home", score: String(score[0]), possession: true, players: [
      nflPlayer("qb", "Casey Quarterback", { "passing C/ATT": "18/25", "passing YDS": 180, "rushing CAR": 6, "rushing YDS": 20 }),
      nflPlayer("primary", "Sam Receiver", { "receiving REC": 5, "receiving TGTS": 8, "receiving YDS": 30 }),
      nflPlayer("secondary", "Taylor Receiver", { "receiving REC": 5, "receiving TGTS": 8, "receiving YDS": 30 }),
      nflPlayer("runner", "Robin Runner", { "rushing CAR": 10, "rushing YDS": 45, "receiving REC": 4, "receiving TGTS": 5, "receiving YDS": 30 })
    ] },
    { id: "away", name: "Away Team", abbreviation: "AWAY", homeAway: "away", score: String(score[1]), players: [] }
  ]
});
const nflPlay = (id, type, text, period = 3, clock = "10:00", extra = {}) =>
  ({ id: String(id), sequenceNumber: Number(id), type: { text: type }, text, period: { number: period }, clock: { displayValue: clock }, start: { team: { id: "home" } }, ...extra });
const nflRead = (box, player = "Sam Receiver", market = "player_reception_yds", line = 45.5, side = "over") =>
  liveRead({ sport: "americanfootball_nfl", market, line, side, player, game: box, performance: true });
const withNflContext = (box, plays, situation) => ({ ...box, nflContext: nflGameContext(plays, box.teams, box.period, box.clock, situation) });

test("NFL play context attributes offense, ignores invalid/duplicate plays, and preserves unknown timeout counts", () => {
  const box = nflBox();
  const sack = nflPlay(1, "Sack Opp Fumble Recovery", "(Shotgun) C.Quarterback sacked for -8 yards.", 3, "12:00", { team: { id: "away" } });
  const plays = [sack, sack, nflPlay(2, "Rush", "C.Quarterback scrambles for 8 yards."),
    nflPlay(3, "Rush", "C.Quarterback right end for 8 yards."),
    nflPlay(4, "Rush", "C.Quarterback kneels for -1 yards."),
    nflPlay(5, "Pass Incompletion", "C.Quarterback spiked the ball to stop the clock."),
    nflPlay(6, "Pass Reception", "C.Quarterback pass short middle to S.Receiver for 8 yards."),
    nflPlay(7, "Pass Reception", "C.Quarterback pass to S.Receiver. No Play."),
    nflPlay(8, "Pass Reception", "C.Quarterback pass to S.Receiver.", 3, "10:00", { isPenalty: true }),
    nflPlay(9, "Pass Reception", "C.Quarterback pass to S.Receiver.", 4, "10:00"),
    nflPlay(10, "Timeout", "Timeout #3 by HOME at 00:20.", 2, "0:20"),
    nflPlay(11, "Timeout", "Timeout #1 by AWAY at 10:00.")];
  const context = nflGameContext(plays, box.teams, box.period, box.clock);
  assert.deepEqual(context.plays.map(play => play.kind), ["sack", "scramble", "run", "pass"]);
  assert.equal(context.plays[0].teamId, "home", "a sack-fumble return still belongs to the original offense");
  assert.equal(context.plays[0].actor, "qb");
  assert.equal(context.plays[3].target, "primary");
  assert.equal(context.plays[3].short, true);
  assert.equal(context.timeouts.home.remaining, null, "first-half timeouts do not carry into Q3");
  assert.equal(context.timeouts.away.remaining, 2);
  const reported = nflGameContext(plays, box.teams, 3, "8:00", { awayTimeouts: 0, homeTimeouts: "0" });
  assert.equal(reported.timeouts.away.remaining, 0);
  assert.equal(reported.timeouts.away.source, "reported");
  assert.equal(reported.timeouts.home.remaining, null, "invalid reports must not become zero");
  box.teams[0].players.push(nflPlayer("ambiguous", "Sean Receiver", {}));
  assert.equal(nflGameContext(plays, box.teams, 3, "8:00", null).plays[3].target, "");
  box.teams[0].players.push(nflPlayer("compound", "Amon-Ra St. Brown", {}));
  assert.equal(nflGameContext([nflPlay(12, "Pass Reception", "C.Quarterback pass to A.St.Brown for 12 yards.")],
    box.teams, 3, "8:00").plays[0].target, "compound");
});

test("NFL second-half target shifts select a receiver independently of prices without claiming a coverage change", () => {
  const plays = [
    ...Array.from({ length: 10 }, (_, i) => nflPlay(i + 1, "Pass Reception",
      `C.Quarterback pass to ${i < 6 ? "S.Receiver" : "T.Receiver"} for 5 yards.`, 2, "8:00")),
    ...Array.from({ length: 8 }, (_, i) => nflPlay(i + 20, "Pass Reception",
      `C.Quarterback pass short right to ${i < 2 ? "S.Receiver" : "T.Receiver"} for 5 yards.`))
  ];
  const box = withNflContext(nflBox(), plays);
  const run = (box, price, smart = false) => {
    const market = { player_reception_yds: [["Sam Receiver", 45.5, price, 2], ["Taylor Receiver", 45.5, 2, price]] };
    return build([game("live", now - hour, true)], { live: eventOdds({ draftkings: market }) },
      { sport: "americanfootball_nfl", markets: ["player_reception_yds"], rankBy: "live-performance", smart, liveGames: new Map([["live", box]]) });
  };
  const result = run(box, 2);
  assert.deepEqual(result.legs.map(leg => [leg.player, leg.side]), [["Taylor Receiver", "over"]]);
  assert.ok(result.legs[0].read.usageShift > 0);
  assert.ok(nflRead(box).read.usageShift < 0);
  assert.ok(result.legs[0].read.notes.some(note => /does not establish double coverage/.test(note.text)));
  const picks = result => result.legs.map(leg => [leg.player, leg.side, leg.line, leg.contextScore]);
  for (const smart of [false, true]) {
    assert.deepEqual(picks(run(box, 1.01, smart)), picks(run(box, 30, smart)));
  }
  const swapped = withNflContext(nflBox(), plays.map(play => ({ ...play, text: play.text.replace(/[ST](?=\.Receiver)/g, initial => initial === "S" ? "T" : "S") })));
  assert.equal(run(swapped, 2).legs[0].player, "Sam Receiver");
  const unassigned = withNflContext(nflBox(), plays.map(play => play.period.number < 3 ? play :
    { ...play, text: play.text.replace(/[ST]\.Receiver/g, "Unknown Receiver") }));
  assert.equal(nflRead(unassigned).read.usageShift, 0, "unmatched target names must not manufacture a lost role");
});

test("NFL pressure proxies penalize passing but reward observed short targets and explicit QB scrambles", () => {
  const history = sacks => [
    ...Array.from({ length: 4 }, (_, i) => nflPlay(i + 1, "Pass Reception", "C.Quarterback pass short right to R.Runner for 6 yards.")),
    ...Array.from({ length: 3 }, (_, i) => nflPlay(i + 10, "Rush", "C.Quarterback scrambles for 5 yards.")),
    ...Array.from({ length: 3 }, (_, i) => nflPlay(i + 20, sacks ? "Sack" : "Pass Incompletion",
      sacks ? "C.Quarterback sacked for -4 yards." : "C.Quarterback pass incomplete deep right.")),
    nflPlay(30, "Rush", "R.Runner right end for 2 yards.")
  ];
  const clean = withNflContext(nflBox(), history(false)), pressured = withNflContext(nflBox(), history(true));
  const pass = box => nflRead(box, "Casey Quarterback", "player_pass_yds", 260.5);
  const receive = box => nflRead(box, "Robin Runner");
  assert.ok(pass(pressured).bonus < pass(clean).bonus);
  assert.ok(receive(pressured).bonus > receive(clean).bonus);
  assert.equal(receive(pressured).read.recent.shortTargets, 4);
  const designed = withNflContext(nflBox(), history(true).map(play =>
    ({ ...play, text: play.text.replace("scrambles", "right end") })));
  const rush = box => nflRead(box, "Casey Quarterback", "player_rush_yds", 29.5);
  assert.ok(rush(pressured).bonus > rush(designed).bonus);
  assert.equal(rush(designed).read.recent.scrambles, 0);
  assert.ok(receive(pressured).read.notes.some(note => /Sacks are not all pressures/.test(note.text)));
});

test("NFL blowouts require ongoing workload instead of assuming prevent-defense yards or starter benching", () => {
  const plays = Array.from({ length: 12 }, (_, i) => nflPlay(i + 1, "Pass Reception",
    `C.Quarterback pass short left to ${i % 2 ? "S.Receiver" : "T.Receiver"} for 5 yards.`, 4, "11:00"));
  const trailing = withNflContext(nflBox(4, "9:00", [10, 34]), plays);
  const leading = withNflContext(nflBox(4, "9:00", [34, 10]), plays);
  const read = box => nflRead(box, "Sam Receiver", "player_reception_yds", 34.5);
  assert.ok(read(trailing).read && read(leading).read, "neither side of a blowout is automatically dropped");
  assert.ok(read(trailing).bonus > read(leading).bonus);
  assert.ok(Math.abs(read(trailing).bonus) <= 0.06);
  assert.ok(read(trailing).read.notes.some(note => /Prevent coverage and easy yards are not assumed/.test(note.text)));
  const noRole = withNflContext(nflBox(4, "9:00", [10, 34]), plays.map(play => ({ ...play, text: play.text.replace("S.Receiver", "T.Receiver") })));
  assert.equal(read(noRole).skip, "role");
  assert.equal(nflRead(noRole, "Sam Receiver", "player_reception_yds", 70.5, "under").skip, "role");
  assert.equal(read(nflBox(4, "9:00", [10, 34])).skip, "role", "missing drive data cannot assure starter participation");
  const stale = withNflContext(nflBox(4, "9:00", [10, 34]), plays.map(play => ({ ...play, period: { number: 2 } })));
  assert.equal(read(stale).skip, "role", "first-half work is not recent fourth-quarter participation");
  const replacement = nflBox(4, "9:00", [20, 17]);
  replacement.teams[0].players.push(nflPlayer("backup", "Blair Backup", { "passing C/ATT": "5/8", "passing YDS": 40 }));
  const backupWork = withNflContext(replacement, plays.map(play => ({ ...play, text: play.text.replace("C.Quarterback", "B.Backup") })));
  assert.equal(nflRead(backupWork, "Casey Quarterback", "player_pass_yds", 300.5, "under").skip, "role",
    "new picks wait when the original quarterback no longer has verified recent passing work");
});

test("NFL clock management distinguishes zero, unknown and available timeouts and respects exact late cutoff", () => {
  const read = (timeouts, possession = true, side = "under") => {
    const box = nflBox(4, "3:00", [17, 20]); box.teams[0].possession = possession;
    return nflRead(withNflContext(box, [], { homeTimeouts: timeouts }), "Robin Runner", "player_rush_yds", 70.5, side);
  };
  assert.ok(read(0).bonus > read(3).bonus, "zero timeouts reduce late designed-run opportunity for a trailing offense");
  assert.equal(read(undefined).bonus, read(3).bonus, "unknown is not zero");
  assert.equal(read(0, false).bonus, read(3).bonus, "without possession no hurry-up opportunity is assumed");
  assert.equal(read(undefined).read.timeouts, null);
  for (const [clock, allowed] of [["2:01", true], ["2:00", false], ["1:59", false]]) {
    const result = nflRead(withNflContext(nflBox(4, clock), []), "Robin Runner", "player_rush_yds", 70.5, "under");
    assert.equal(Boolean(result.read), allowed);
    if (!allowed) assert.equal(result.skip, "late");
  }
  assert.equal(nflRead(nflBox(5, "10:00")).skip, "late");
});

test("NFL context requires real workload and valid game data without an odds-only fallback", () => {
  const missing = nflBox();
  missing.teams[0].players[1].stats = missing.teams[0].players[1].stats.filter(stat => stat.label !== "receiving TGTS");
  assert.equal(nflRead(missing).skip, "unverified");
  const oneCatch = nflBox(); oneCatch.teams[0].players[1].stats = [
    { label: "receiving REC", value: "1" }, { label: "receiving TGTS", value: "1" }, { label: "receiving YDS", value: "80" }
  ];
  assert.equal(nflRead(oneCatch, "Sam Receiver", "player_reception_yds", 90.5).skip, "workload");
  assert.equal(nflRead(nflBox(1, "10:00")).skip, "workload");
  for (const value of ["", "unknown", "19:00"]) {
    const box = nflBox(); box.clock = value;
    assert.equal(nflRead(box).skip, "unverified");
  }
  const box = nflBox(); delete box.teams[1].score;
  assert.equal(nflRead(box).skip, "unverified");
  const noId = nflBox(); delete noId.teams[0].players[1].id;
  assert.equal(nflRead(noId).skip, "unverified", "an empty id cannot match unattributed plays");
  const plain = nflRead(nflBox());
  assert.equal(plain.read.timeouts, null);
  assert.equal(plain.read.sackRate, null);
  assert.ok(plain.read.notes.some(note => /Pressure rate and time-to-throw are unavailable/.test(note.text)));
});

test("NFL live-game adapter preserves full drive signals, possession and current-half timeouts", async () => {
  const box = nflBox(3, "8:00");
  const competition = { date: iso(now - hour), status: { type: { state: "in" }, period: 3, displayClock: "8:00" },
    competitors: box.teams.map(team => ({ team: { id: team.id, displayName: team.name, abbreviation: team.abbreviation },
      homeAway: team.homeAway, score: team.score, possession: team.possession })) };
  const useful = [
    nflPlay(1, "Pass Reception", "C.Quarterback pass short middle to S.Receiver for 8 yards."),
    nflPlay(2, "Timeout", "Timeout #3 by HOME at 10:00.")
  ];
  const summary = {
    header: { competitions: [competition] },
    boxscore: { players: [{ team: { id: "home" }, statistics: ["passing", "rushing", "receiving"].map(group => ({
      name: group, labels: group === "passing" ? ["C/ATT", "YDS"] : group === "rushing" ? ["CAR", "YDS"] : ["REC", "TGTS", "YDS"],
      athletes: box.teams[0].players.filter(player => player.stats.some(stat => stat.label.startsWith(group))).map(player => ({
        athlete: { id: player.id, displayName: player.name }, stats: player.stats.filter(stat => stat.label.startsWith(group)).map(stat => stat.value)
      }))
    })) }] },
    drives: { previous: [{ team: { id: "home" }, plays: useful }], current: { team: { id: "home" }, plays:
      Array.from({ length: 30 }, (_, i) => nflPlay(i + 10, "Official Timeout", "Official Timeout.")) } },
    plays: [useful[0]]
  };
  const source = readFileSync(new URL("./server.mjs", import.meta.url), "utf8");
  const from = source.indexOf("async function fetchLiveGame("), to = source.indexOf("\nconst apiCache", from);
  assert.ok(from >= 0 && to > from);
  const context = { URL, Date, tennisSupport, nflGameContext, espnScoreboardSports: { americanfootball_nfl: "football/nfl" },
    soccerSupport: { isSoccer: () => false }, normalizeTeamName: name => name,
    teamsMatch: (team, name) => team.displayName === name,
    fetchEspnJson: async url => url.pathname.endsWith("scoreboard")
      ? { events: [{ id: "g1", competitions: [competition] }] } : summary };
  runInNewContext(source.slice(from, to), context);
  const result = await context.fetchLiveGame("americanfootball_nfl", "2025-01-15", "Home Team", "Away Team");
  assert.equal(result.plays.length, 25);
  assert.equal(result.nflContext.plays.length, 1, "duplicate plays collapse and old drives survive display trimming");
  assert.equal(result.nflContext.plays[0].target, "primary");
  assert.equal(result.nflContext.timeouts.home.remaining, 0);
  assert.equal(result.nflContext.timeouts.away.remaining, null);
  assert.equal(result.teams[0].possession, true);
  assert.equal(nflRead(result).read.model, "nfl-context");
  delete competition.competitors[1].score;
  const unscored = await context.fetchLiveGame("americanfootball_nfl", "2025-01-15", "Home Team", "Away Team");
  assert.equal(unscored.teams[1].scoreConfirmed, false);
  assert.equal(nflRead(unscored).skip, "unverified", "the display's zero fallback is not verified game-script data");
});

test("live-positive suggestions require verified live games and selected-book +100 odds including alternate lines", () => {
  const players = ["Alpha Player", "Bravo Player", "Charlie Player", "Delta Player"];
  const box = hoopsGame(2, "0.0", [side("HOME", 50, players.map(name => hooper(name, { MIN: 20, PTS: 15 }))), side("AWAY", 45, [])], "Halftime");
  const quotes = eventOdds({
    draftkings: {
      player_points: [[players[0], 25.5, 1.99, 1.85], [players[1], 25.5, 2, 3],
        [players[2], 25.5, 2.2, 3], [players[3], 25.5, 3, 4]],
      player_points_alternate: [[players[0], 26.5, 2.05, 3], [players[2], 26.5, 2.5, 3.5]]
    },
    fanduel: { player_points: [[players[0], 25.5, 2.2, 1.8]] }
  });
  const options = { sport: "basketball_nba", rankBy: "live-positive", sideFilter: "over", includeScore: true, maxLegs: 2,
    liveGames: new Map([["live", box], ["final", { ...box, state: "post" }], ["future", box]]) };
  const result = build([game("live", now - hour, true), game("final", now - hour, true),
    game("future", now + hour, false), game("unknown", now - hour, true)],
    { live: quotes, final: quotes, future: quotes, unknown: quotes }, options);
  const all = [...result.legs, ...result.alternates];
  assert.equal(all.length, 4);
  assert.ok(all.every(leg => leg.eventId === "live" && leg.live && leg.read && leg.price >= 2));
  assert.equal(all.find(leg => leg.player === players[0]).line, 26.5);
  assert.equal(all.find(leg => leg.player === players[0]).alternate, true);
  assert.equal(all.find(leg => leg.player === players[1]).price, 2, "+100 qualifies");
  assert.deepEqual(all.map(leg => leg.probability), [...all.map(leg => leg.probability)].sort((a, b) => b - a));
  assert.equal(new Set(all.map(leg => leg.player)).size, 4);
});

test("live-positive ranking is global rather than spreading weaker picks across games, and supports Unders", () => {
  const box = names => hoopsGame(2, "0.0", [side("HOME", 50, names.map(name => hooper(name, { MIN: 20, PTS: 4 }))), side("AWAY", 45, [])], "Halftime");
  const events = [game("a", now - hour, true), game("b", now - hour, true)];
  const odds = {
    a: eventOdds({ draftkings: { player_points: [["Alpha Player", 25.5, 3, 2], ["Bravo Player", 25.5, 2.8, 2.05]] } }),
    b: eventOdds({ draftkings: { player_points: [["Charlie Player", 25.5, 1.2, 5]] } })
  };
  const result = build(events, odds, { sport: "basketball_nba", rankBy: "live-positive", sideFilter: "under", maxLegs: 2,
    liveGames: new Map([["a", box(["Alpha Player", "Bravo Player"])], ["b", box(["Charlie Player"])]]) });
  assert.deepEqual(result.legs.map(leg => leg.eventId), ["a", "a"]);
  assert.ok(result.legs.every(leg => leg.side === "under" && leg.price >= 2));
  assert.deepEqual(result.alternates, [], "the weak longshot cannot fill a replacement slot");
});

test("live-positive rejects stale, pregame and unverified quote timestamps", () => {
  const event = game("live", now - 3 * minute, true);
  const liveGames = new Map([["live", hoopsGame(1, "9:00", [side("HOME", 8, [
    hooper("Alpha Player", { MIN: 3, PTS: 4 })
  ]), side("AWAY", 6, [])])]]);
  const options = { sport: "basketball_nba", rankBy: "live-positive", liveGames, sideFilter: "over" };
  const odds = updated => eventOdds({ draftkings: { player_points: [["Alpha Player", 25.5, 2, 3]] } }, updated);
  assert.equal(build([event], { live: odds(now) }, options).legs.length, 1);
  for (const updated of [now - 7 * minute, now - 4 * minute, now + minute]) {
    assert.equal(build([event], { live: odds(updated) }, options).legs.length, 0);
  }
  const missing = odds(now);
  delete missing.bookmakers[0].last_update;
  delete missing.bookmakers[0].markets[0].last_update;
  assert.equal(build([event], { live: missing }, options).legs.length, 0);
});

test("NBA picks and replacements survive inverted prices and one-sided, single-book offerings in either strategy", () => {
  const events = ["A", "B", "C"].map(id => game(id, now - hour, true));
  const boxes = new Map(events.map(({ id }) => [id, hoopsGame(2, "0.0", [side("HOME", 50,
    [hooper(id, { MIN: 22, PTS: 18, PF: 0, FG: "7-11" })]), side("AWAY", 48, [])], "Halftime")]));
  const run = (smart, flip, oneSided = false, stamp = now, at = now) => {
    const odds = Object.fromEntries(events.map(({ id }, index) => {
      const over = (index === 0) !== flip ? 1.21 : 35;
      const under = over === 35 ? 1.21 : 35;
      const lines = [[id, 25.5, over, under], [id, 29.5, under, over]];
      const market = { player_points_alternate: flip ? lines.reverse() : lines };
      const data = eventOdds(oneSided ? { draftkings: market } : { draftkings: market, fanduel: market }, stamp);
      const offer = data.bookmakers[0].markets[0];
      if (oneSided) offer.outcomes = offer.outcomes.filter(outcome => outcome.name === "Over");
      return [id, data];
    }));
    const result = build(events, odds, { sport: "basketball_nba", rankBy: "live-performance", liveGames: boxes, smart, now: at, maxLegs: 2 });
    return smart ? smartTicket(result) : result;
  };
  const picks = legs => legs.map(leg => [leg.player, leg.side, leg.line, leg.contextScore]);
  for (const smart of [false, true]) {
    const base = run(smart, false);
    assert.equal(base.legs.length, 2);
    assert.equal(base.alternates.length, 1);
    for (const leg of [...base.legs, ...base.alternates]) {
      assert.equal(leg.selectionBasis, "live-context");
      assert.equal(leg.side, "over");
      assert.equal(leg.line, 25.5);
      assert.equal(leg.probability, undefined);
      assert.equal(leg.estimatedHitProbability, undefined);
    }
    for (const oneSided of [false, true]) {
      const changed = run(smart, true, oneSided);
      assert.notEqual(changed.legs[0].price, base.legs[0].price);
      assert.deepEqual(picks(changed.legs), picks(base.legs));
      assert.deepEqual(picks(changed.alternates), picks(base.alternates));
    }
    assert.equal(run(smart, false, false, now - hour).legs.length, 0);
    assert.equal(run(smart, false, false, now, now + hour).legs.length, 0);
  }
});

test("source times follow the selected alternate quote and box fetch, not the ticket generation time", () => {
  const box = { ...contextGame(), updatedAt: iso(now - 12_000) };
  const odds = eventOdds({ draftkings: { player_points: [["Other Player", 28.5, 2, 2]], player_points_alternate: [["Role Player", 25.5, 2, 2]] } });
  odds.bookmakers[0].markets[1].last_update = iso(now - 45_000);
  const result = build([game("x", now - hour, true)], { x: odds }, { sport: "basketball_nba", rankBy: "live-performance", liveGames: new Map([["x", box]]) });
  assert.equal(result.legs[0].quotedAt, iso(now - 45_000));
  assert.equal(result.legs[0].boxFetchedAt, box.updatedAt);
});

test("NBA live-performance ranks court context even at long odds", () => {
  const strong = hooper("Strong Player", { MIN: 22, PTS: 18, PF: 0, FG: "7-11" });
  const weak = hooper("Weak Player", { MIN: 18, PTS: 16, PF: 3, FG: "5-15" }, { onCourt: false });
  const bench = [hooper("Bench One", { MIN: 8 }, { starter: false }), hooper("Bench Two", { MIN: 6 }, { starter: false })];
  const box = hoopsGame(2, "0.0", [side("HOME", 50, [strong, weak, ...bench]), side("AWAY", 48, [])], "Halftime");
  const options = { sport: "basketball_nba", rankBy: "live-performance", sideFilter: "over",
    liveGames: new Map([["live", box]]) };
  const result = build([game("live", now - hour, true)], { live: eventOdds({
    draftkings: { player_points: [["Strong Player", 25.5, 2, 2.8], ["Weak Player", 25.5, 2, 3]] }
  }) }, options);
  assert.equal(result.legs.length, 2);
  assert.deepEqual(result.legs.map(leg => leg.player), ["Strong Player", "Weak Player"]);
  assert.ok(result.legs[0].contextScore > result.legs[1].contextScore);
  assert.ok(result.legs[0].read.remainingMinutes > result.legs[1].read.remainingMinutes);
  assert.ok(result.legs.every(leg => leg.read.notes.some(note => /Substitute readiness/.test(note.text))));
  assert.ok(result.legs[0].read.responsibility > 0);
  const longshot = build([game("live", now - hour, true)], { live: eventOdds({
    draftkings: { player_points_alternate: [["Strong Player", 25.5, 10, 1.9]] }
  }) }, options);
  assert.equal(longshot.legs[0].price, 10);
  for (const state of ["pre", "post", ""]) {
    assert.equal(build([game("live", now - hour, true)], { live: eventOdds({
      draftkings: { player_points: [["Strong Player", 25.5, 1.9, 2]] }
    }) }, { ...options, liveGames: new Map([["live", { ...box, state }]]) }).legs.length, 0);
  }
});

test("an extreme favorite below -500 and a weak longshot are excluded", () => {
  const players = ["Short Price", "Long Price"];
  const quotes = eventOdds({ draftkings: { player_points_alternate: [
    [players[0], 25.5, 1.01, 250], [players[1], 25.5, 500, 1.01]
  ] } });
  const box = hoopsGame(2, "0.0", [side("HOME", 50, players.map(name => hooper(name, { MIN: 20, PTS: 18 }))), side("AWAY", 48, [])], "Halftime");
  const result = build([game("live", now - hour, true)], { live: quotes }, { sport: "basketball_wnba", rankBy: "live-performance",
    sideFilter: "over", liveGames: new Map([["live", box]]), maxLegs: 1 });
  assert.deepEqual(result.legs, []);
  assert.deepEqual(result.alternates, []);
});

test("bettor counts belong only to the selected book's exact outcome and never affect the estimate", () => {
  const quotes = eventOdds({
    draftkings: { player_points_alternate: [["Role Player", 22.5, 2, 2.4]] },
    fanduel: { player_points: [["Role Player", 25.5, 1.5, 2.4]] }
  });
  const [over, under] = quotes.bookmakers[0].markets[0].outcomes;
  under.bettorCount = 110;
  quotes.bookmakers[1].markets[0].outcomes[0].bettorCount = 300;
  Object.assign(over, { tickets: 1200, publicPickCount: 9, betPercentage: 75 });
  const get = () => build([game("next", now + hour)], { next: quotes }, { rankBy: "pregame-probability", sideFilter: "over" }).legs[0];
  const original = get();
  assert.equal(original.line, 22.5);
  assert.equal(original.bettorCount, undefined);
  assert.equal(original.estimatedHitProbability, undefined, "no live adjustment for an upcoming pick");
  for (const count of [null, "8", -1, 1.5, 0, 12345]) {
    over.bettorCount = count;
    const leg = get();
    assert.equal(leg.bettorCount, count === 0 || count === 12345 ? count : undefined);
    assert.equal(leg.probability, original.probability);
  }
});

test("performance read rewards clean fouls and less bench competition, reverses exposure for Unders", () => {
  const read = (fouls, benchCount, sideFilter = "over") => liveRead({
    sport: "basketball_nba", market: "player_points", line: 25.5, player: "Role Player", side: sideFilter, performance: true,
    game: hoopsGame(2, "0.0", [side("HOME", 50, [
      hooper("Role Player", { MIN: 20, PTS: sideFilter === "under" ? 6 : 18, PF: fouls }),
      ...Array.from({ length: benchCount }, (_, index) => hooper(`Bench ${index}`, { MIN: 10 }, { starter: false }))
    ]), side("AWAY", 48, [])], "Halftime")
  });

  test("soccer performance uses observed involvement without inventing a court or substitution forecast", () => {
    const player = (name, shots, extra = []) => ({ name, appeared: true, stats: [
      { label: "SH", value: String(shots) }, { label: "YC", value: "1" }, ...extra
    ] });
    const box = { state: "in", period: 2, clock: "65'", teams: [
      side("HOME", 1, [player("Role Player", 2), player("Other Player", 1)]), side("AWAY", 1, [])
    ] };
    const options = { sport: "soccer_epl", market: "player_shots", line: 3.5, player: "Role Player", game: box, performance: true };
    const result = liveRead(options);
    assert.ok(result.bonus > 0);
    assert.equal(result.read.projected, undefined);
    assert.ok(result.read.notes.some(note => /yellow cards/.test(note.text)));
    assert.ok(result.read.notes.some(note => /substitute readiness.*not available/.test(note.text)));
    box.teams[0].players[0].stats.push({ label: "SUBOUT", value: "1" });
    assert.equal(liveRead(options).skip, "removed");
  });
  assert.ok(read(0, 0).bonus > read(3, 0).bonus);
  assert.ok(read(0, 0).bonus > read(0, 2).bonus);
  assert.ok(read(3, 0, "under").bonus > read(0, 0, "under").bonus);
  assert.ok(read(4, 0, "under").read.remainingMinutes <= read(3, 0, "under").read.remainingMinutes);
  assert.equal(read(4, 0).skip, "fouls");
  const incomplete = hoopsGame(2, "0.0", [side("HOME", 50, [{
    name: "Role Player", stats: [{ label: "PTS", value: "18" }, { label: "MIN", value: "20" }]
  }]), side("AWAY", 48, [])], "Halftime");
  assert.equal(liveRead({ sport: "basketball_nba", market: "player_points", line: 25.5, player: "Role Player",
    game: incomplete, performance: true }).skip, "unverified", "missing foul data must not mean zero fouls");
});

test("live Unders favor below-line pace and reject crossed lines, pushes and above-line pace", () => {
  const read = (points, line = 25.5) => liveRead({
    sport: "basketball_nba", market: "player_points", side: "under", line, player: "Jalen Brunson",
    game: hoopsGame(2, "0.0", [side("NYK", 50, [hooper("Jalen Brunson", { MIN: 20, PTS: points })]), side("PHI", 48, [])], "Halftime")
  });
  const slow = read(6);
  assert.equal(slow.read.side, "under");
  assert.equal(slow.read.pace, "hot");
  assert.ok(slow.read.projected < 25.5);
  assert.match(slow.read.notes[0].text, /on pace to stay below 25.5/);
  assert.deepEqual(read(26), { skip: "decided" });
  assert.deepEqual(read(25, 25), { skip: "decided" });
  assert.deepEqual(read(18), { skip: "ahead" });
  const rows = [["Jalen Brunson", 25.5, ...prices(0.4)]];
  const result = build([game("g1", now - hour, true)], { g1: eventOdds({ draftkings: { player_points: rows } }) }, {
    sport: "basketball_nba", liveGames: new Map([["g1", hoopsGame(2, "0.0", [
      side("NYK", 50, [hooper("Jalen Brunson", { MIN: 20, PTS: 6 })]), side("PHI", 48, [])
    ], "Halftime")]])
  });
  assert.equal(result.legs[0].side, "under");
  assert.equal(result.legs[0].read.side, "under");
});

test("the live clock reads quarters, periods, innings and breaks", () => {
  const nbaClock = (period, clock, periodLabel = "") => liveClock("basketball_nba", { state: "in", period, clock, periodLabel });
  assert.deepEqual(nbaClock(3, "5:42", "5:42 - 3rd"), { label: "Q3 5:42", left: 17.7, unit: "min", progress: 0.63, late: false });
  assert.deepEqual([nbaClock(2, "0.0", "Halftime").label, nbaClock(2, "0.0", "Halftime").left], ["Halftime", 24]);
  assert.equal(nbaClock(1, "0.0", "End of 1st").label, "End of Q1");
  assert.deepEqual([nbaClock(4, "45.3").left, nbaClock(4, "45.3").late, nbaClock(4, "4:00").late], [0.8, true, false]);
  assert.deepEqual(nbaClock(6, "1:05"), { label: "2OT 1:05", left: 0, unit: "min", progress: 1, late: true });
  assert.equal(nbaClock(5, "3:00").label, "OT 3:00");
  assert.equal(liveClock("basketball_wnba", { state: "in", period: 1, clock: "10:00" }).left, 40);
  assert.deepEqual(liveClock("icehockey_nhl", { state: "in", period: 2, clock: "12:34" }),
    { label: "P2 12:34", left: 32.6, unit: "min", progress: 0.46, late: false });
  assert.equal(liveClock("americanfootball_nfl", { state: "in", period: 2, clock: "0:00", periodLabel: "Halftime" }).left, 30);
  const mlbClock = (period, periodLabel) => liveClock("baseball_mlb", { state: "in", period, periodLabel });
  assert.deepEqual(mlbClock(5, "Top 5th"), { label: "Top 5th", left: 5, unit: "inn", progress: 0.44, late: false });
  assert.deepEqual([mlbClock(3, "Mid 3rd").left, mlbClock(8, "End 8th").late, mlbClock(11, "Top 11th").left], [6.5, true, 0]);
  assert.equal(liveClock("basketball_nba", { state: "pre", period: 0, clock: "0.0" }), null);
  assert.equal(liveClock("soccer_epl", { state: "in", period: 1, clock: "10:00" }).left, 80);
});

test("a live read shows his numbers, pace, fouls, minutes, bench competition and the score", () => {
  const game = hoopsGame(2, "0.0", [
    side("NYK", 58, [
      hooper("Jalen Brunson", { MIN: 20, PTS: 18, FG: "7-12", PF: 1 }, { onCourt: false }),
      hooper("Miles McBride", { MIN: 8, PTS: 4 }, { starter: false }),
      hooper("Mitchell Robinson", { MIN: 14, REB: 6 }, { position: "C" })
    ]),
    side("PHI", 55, [hooper("Tyrese Maxey", { MIN: 21, PTS: 15, PF: 2 })])
  ], "Halftime");
  const { read, bonus } = nbaRead(game, "Jalen Brunson");
  assert.deepEqual([read.clock, read.leftText, read.unit, read.progress], ["Halftime", "24 min left", "min", 0.5]);
  assert.deepEqual([read.team, read.teamScore, read.opponent, read.opponentScore], ["NYK", 58, "PHI", 55]);
  assert.deepEqual([read.stat, read.current, read.need], ["PTS", 18, 8]);
  assert.deepEqual([read.minutes, read.fouls, read.starter, read.onCourt, read.bench, read.position], [20, 1, true, false, 1, "G"]);
  assert.equal(read.pace, "hot");
  assert.ok(read.projected > 30 && read.projected < 36);
  assert.deepEqual(read.notes.map(note => note.text), [
    `18 PTS in 20 min — ahead of pace, heading for about ${Math.round(read.projected)} (line 25.5)`,
    "Shooting 7 of 12 from the field (58%)",
    "Only 1 personal foul",
    "Starter: 20 of 24 minutes so far, resting now",
    "1 bench guard has played",
    "Close game, NYK up 3 — starters stay on the floor"
  ]);
  assert.ok(bonus > 0.05);

  const maxey = nbaRead(game, "Tyrese Maxey", 22.5).read;
  assert.deepEqual(maxey.notes.slice(1).map(note => note.text), [
    "2 personal fouls — not in foul trouble",
    "Starter: 21 of 24 minutes so far, on the floor now",
    "No bench guard has played — little competition for his minutes",
    "Close game, PHI down 3 — starters stay on the floor"
  ]);

  const early = nbaRead(hoopsGame(1, "9:00", [side("DEN", 8, [hooper("Nikola Jokic", { MIN: 3, REB: 2 }, { position: "C" })]), side("PHX", 6, [])]),
    "Nikola Jokic", 11.5, "player_rebounds");
  assert.equal(early.read.pace, "early");
  assert.deepEqual(early.read.notes.slice(0, 3).map(note => note.text),
    ["2 REB in 3 min — early, his pace is still settling", "No personal fouls", "Starter, on the floor now"]);

  // Bench guards who have played only count against him while he isn't getting most of the minutes.
  const rotation = minutes => nbaRead(hoopsGame(2, "0.0", [
    side("NYK", 58, [
      hooper("Jalen Brunson", { MIN: minutes, PTS: 18 }),
      ...["Miles McBride", "Tyler Kolek", "Landry Shamet"].map(name => hooper(name, { MIN: 6 }, { starter: false }))
    ]),
    side("PHI", 55, [])
  ], "Halftime"), "Jalen Brunson");
  const busy = rotation(20);
  const sharing = rotation(14);
  assert.deepEqual([busy.read.bench, busy.read.notes[3]],
    [3, { tone: "neutral", text: "3 bench guards have played, but he is getting most of the minutes" }]);
  assert.deepEqual(sharing.read.notes[3], { tone: "warn", text: "3 bench guards have played — more competition for minutes" });
  assert.ok(busy.bonus > sharing.bonus);
});

test("players in foul trouble, on short minutes, in a blowout, behind the pace or out of time are left out", () => {
  const at = (period, clock, player, scores = [50, 48], label) =>
    hoopsGame(period, clock, [side("BOS", scores[0], [player]), side("MIA", scores[1], [])], label);
  const tatum = numbers => hooper("Jayson Tatum", numbers, { position: "F" });
  // Two fouls in the 1st quarter, three in the 2nd; at the end of a quarter the next quarter's limit applies.
  assert.deepEqual(nbaRead(at(1, "4:00", tatum({ MIN: 8, PTS: 6, PF: 2 })), "Jayson Tatum"), { skip: "fouls" });
  assert.deepEqual(nbaRead(at(2, "6:00", tatum({ MIN: 14, PTS: 12, PF: 3 })), "Jayson Tatum"), { skip: "fouls" });
  assert.equal(nbaRead(at(1, "0.0", tatum({ MIN: 10, PTS: 9, PF: 2 }), undefined, "End of 1st"), "Jayson Tatum").read.fouls, 2);
  const oneAway = nbaRead(at(3, "6:00", tatum({ MIN: 24, PTS: 22, PF: 3 })), "Jayson Tatum").read;
  assert.deepEqual(oneAway.notes[1], { tone: "warn", text: "3 personal fouls — one more puts him in foul trouble" });
  // Short minutes: a bench player who has barely played, or a starter who has sat most of the game.
  assert.deepEqual(nbaRead(at(2, "0.0", hooper("Payton Pritchard", { MIN: 4, PTS: 2 }, { starter: false }), undefined, "Halftime"),
    "Payton Pritchard", 8.5), { skip: "minutes" });
  assert.deepEqual(nbaRead(at(3, "6:00", tatum({ MIN: 2, PTS: 2 })), "Jayson Tatum"), { skip: "minutes" });
  assert.deepEqual(nbaRead(at(4, "8:00", tatum({ MIN: 30, PTS: 24 }), [110, 88]), "Jayson Tatum"), { skip: "blowout" });
  assert.deepEqual(nbaRead(at(3, "6:00", tatum({ MIN: 26, PTS: 22 }), [90, 64]), "Jayson Tatum"), { skip: "blowout" });
  assert.deepEqual(nbaRead(at(2, "0.0", tatum({ MIN: 20, PTS: 6 }), undefined, "Halftime"), "Jayson Tatum"), { skip: "behind" });
  assert.deepEqual(nbaRead(at(3, "6:00", tatum({ MIN: 26, PTS: 26 })), "Jayson Tatum"), { skip: "decided" });
  assert.deepEqual(nbaRead(at(4, "2:00", tatum({ MIN: 34, PTS: 22 })), "Jayson Tatum"), { skip: "late" });
  assert.deepEqual(nbaRead(at(2, "6:00", tatum({ MIN: 14, PTS: 10 })), "Jaylen Brown"), { skip: "unverified" });
  assert.deepEqual(nbaRead(at(2, "6:00", { ...tatum(), stats: [{ label: "MIN", value: "14" }] }), "Jayson Tatum"), { skip: "unverified" });
  assert.deepEqual(nbaRead({ ...at(2, "6:00", tatum({ MIN: 14 })), state: "pre" }, "Jayson Tatum"), { skip: "unverified" });
});

test("live Under reads favor low pace and foul risk, and reject an over-pace projection", () => {
  const game = hoopsGame(2, "0.0", [
    side("BOS", 58, [hooper("Under Candidate", { MIN: 20, PTS: 5, PF: 4 })]),
    side("MIA", 55, [])
  ], "Halftime");
  const under = liveRead({ sport: "basketball_nba", market: "player_points", line: 15.5, player: "Under Candidate", game, side: "under" });
  assert.equal(under.read.side, "under");
  assert.equal(under.read.fouls, 4);
  assert.ok(under.read.projected < 16);
  assert.ok(under.bonus > 0);

  const overPace = hoopsGame(2, "0.0", [
    side("BOS", 58, [hooper("Over Pace", { MIN: 20, PTS: 20 })]),
    side("MIA", 55, [])
  ], "Halftime");
  assert.deepEqual(liveRead({ sport: "basketball_nba", market: "player_points", line: 25.5, player: "Over Pace", game: overPace, side: "under" }),
    { skip: "ahead" });
});

test("box-score names match the odds feed by surname and first initial when only one player fits", () => {
  const game = hoopsGame(2, "6:00", [
    side("OKC", 40, [
      hooper("Nicolas Claxton", { MIN: 12, REB: 6 }, { position: "C" }),
      hooper("Jalen Williams", { MIN: 14, PTS: 12 }),
      hooper("Jaylin Williams", { MIN: 9, PTS: 5 }, { starter: false, position: "F" })
    ]),
    side("DET", 38, [])
  ]);
  assert.equal(nbaRead(game, "Nic Claxton", 8.5, "player_rebounds").read.current, 6);
  assert.equal(nbaRead(game, "Jalen Williams", 18.5).read.current, 12);
  assert.deepEqual(nbaRead(game, "Jay Williams", 18.5), { skip: "unverified" });
});

test("hockey, baseball and football reads pace the line over what is left of the game", () => {
  const skater = (name, values) => ({
    id: name, name, position: "C", starter: true, onCourt: true,
    stats: ["G", "A", "S", "TOI"].map((label, index) => ({ label, value: String(values[index]) }))
  });
  const hockey = { state: "in", period: 2, clock: "10:00", periodLabel: "10:00 - 2nd", teams: [
    side("TOR", 2, [skater("Auston Matthews", [1, 0, 3, "12:41"])]),
    side("MTL", 1, [skater("Nick Suzuki", [0, 1, 1, "13:02"])])
  ] };
  const shots = liveRead({ sport: "icehockey_nhl", market: "player_shots_on_goal", line: 3.5, player: "Auston Matthews", game: hockey });
  assert.deepEqual([shots.read.clock, shots.read.leftText, shots.read.pace], ["P2 10:00", "30 min left", "hot"]);
  assert.deepEqual(shots.read.notes.map(note => note.text), [
    `3 SOG so far — ahead of pace, heading for about ${Math.round(shots.read.projected)} (line 3.5)`,
    "12:41 time on ice",
    "Close game, TOR up 1"
  ]);
  assert.ok(shots.bonus > 0);
  // A low line hangs on a single play, so it gets no pace verdict.
  const points = liveRead({ sport: "icehockey_nhl", market: "player_points", line: 1.5, player: "Nick Suzuki", game: hockey });
  assert.deepEqual([points.read.current, points.read.pace, points.bonus], [1, "open", 0]);
  const assists = liveRead({ sport: "icehockey_nhl", market: "player_assists", line: 1.5, player: "Nick Suzuki", game: hockey });
  assert.equal(assists.read.current, 1, "NHL assists use the hockey A box-score field");
  assert.equal(points.read.notes[0].text, "1 PTS so far — needs 1 more with 30 min left");
  const underPoints = liveRead({ sport: "icehockey_nhl", market: "player_points", line: 1.5, side: "under", player: "Nick Suzuki", game: hockey });
  assert.equal(underPoints.read.pace, "open");
  assert.match(underPoints.read.notes[0].text, /must stay below 1.5/);
  assert.deepEqual(liveRead({ sport: "icehockey_nhl", market: "player_shots_on_goal", line: 3.5, side: "under", player: "Auston Matthews", game: hockey }),
    { skip: "ahead" });

  const mlbPlayer = (name, group, labels, values) => ({
    id: name, name, position: "", starter: true, onCourt: false,
    stats: labels.map((label, index) => ({ label: `${group} ${label}`, value: String(values[index]) }))
  });
  const batter = (name, values) => mlbPlayer(name, "Batting", ["H", "R", "RBI"], values);
  const pitcher = (name, values) => mlbPlayer(name, "Pitching", ["IP", "K"], values);
  const baseball = { state: "in", period: 5, clock: "", periodLabel: "Mid 5th", teams: [
    side("LAD", 3, [batter("Mookie Betts", [0, 0, 0]), pitcher("Tyler Glasnow", ["5.0", 6])]),
    side("NYY", 1, [batter("Aaron Judge", [1, 1, 1]), pitcher("Gerrit Cole", ["4.1", 5]), pitcher("Luke Weaver", ["0.2", 1])])
  ] };
  const mlbRead = (market, line, player) => liveRead({ sport: "baseball_mlb", market, line, player, game: baseball });
  const hits = mlbRead("batter_hits", 0.5, "Mookie Betts");
  assert.deepEqual([hits.read.clock, hits.read.pace, hits.read.notes[0].text], ["Mid 5th", "open", "0 H so far — needs 1 more with 4½ innings left"]);
  assert.equal(mlbRead("batter_hits_runs_rbis", 3.5, "Aaron Judge").read.current, 3);
  assert.deepEqual(mlbRead("batter_hits_runs_rbis", 2.5, "Aaron Judge"), { skip: "decided" });
  // A starter no longer listed last among his team's pitchers has been pulled.
  assert.deepEqual(mlbRead("pitcher_strikeouts", 5.5, "Gerrit Cole"), { skip: "removed" });
  const strikeouts = mlbRead("pitcher_strikeouts", 6.5, "Tyler Glasnow");
  assert.deepEqual([strikeouts.read.pace, strikeouts.read.notes[1].text], ["on", "Still on the mound after 5.0 innings"]);

  const football = { state: "in", period: 4, clock: "9:00", periodLabel: "9:00 - 4th", teams: [
    side("KC", 38, [{ id: "15", name: "Patrick Mahomes", position: "QB", starter: true, stats: [{ label: "passing YDS", value: "268" }] }]),
    side("LV", 10, [])
  ] };
  assert.deepEqual(liveRead({ sport: "americanfootball_nfl", market: "player_pass_yds", line: 285.5, player: "Patrick Mahomes", game: football }),
    { skip: "blowout" });
});

test("live games are read live: in-play lines, one book can stand alone, and players in form rank first", () => {
  const liveGames = new Map([["g1", hoopsGame(2, "0.0", [
    side("NYK", 58, [
      hooper("Jalen Brunson", { MIN: 20, PTS: 18, FG: "7-12" }),
      hooper("Josh Hart", { MIN: 19, REB: 7, PF: 2 }, { position: "F" }),
      hooper("Karl-Anthony Towns", { MIN: 18, PTS: 6, REB: 4, PF: 1 }, { position: "C" })
    ]),
    side("PHI", 55, [hooper("Joel Embiid", { MIN: 17, PTS: 14, PF: 4 }, { position: "C" })])
  ], "Halftime")]]);
  const markets = {
    player_points: [["Jalen Brunson", 25.5, ...prices(0.55)], ["Karl-Anthony Towns", 22.5, ...prices(0.56)], ["Joel Embiid", 28.5, ...prices(0.57)]],
    player_rebounds: [["Josh Hart", 11.5, ...prices(0.56)], ["Karl-Anthony Towns", 9.5, ...prices(0.54)]]
  };
  const options = { sport: "basketball_nba", liveGames };
  const liveOdds = updated => ({ g1: eventOdds({ draftkings: markets }, updated) });
  const result = build([game("g1", now - hour, true)], liveOdds(now - 3 * minute), options);
  // Hart's market chance is a little higher, but Brunson has more in hand, no fouls and bigger minutes.
  assert.deepEqual(result.legs.map(leg => leg.player), ["Jalen Brunson", "Josh Hart"]);
  assert.ok(result.legs.every(leg => leg.live && leg.books === 1 && leg.read));
  assert.deepEqual([result.legs[0].read.current, result.legs[0].read.fouls, result.legs[0].read.pace], [18, 0, "hot"]);
  assert.equal(result.liveChecked, 4);
  assert.deepEqual(result.liveSkipped, { behind: 1, fouls: 1 });
  // In-play lines more than a few minutes old are frozen or suspended.
  assert.equal(build([game("g1", now - hour, true)], liveOdds(now - 8 * minute), options).legs.length, 0);
  // Without a box score a leg can't be checked.
  const unchecked = build([game("g1", now - hour, true)], liveOdds(now - minute), { ...options, liveGames: new Map() });
  assert.deepEqual([unchecked.legs.length, unchecked.liveSkipped.unverified], [0, 4]);
  // Pre-game builds are unchanged: two books, no live read.
  const pregame = build([game("g1", now + hour)], { g1: eventOdds({ draftkings: markets, fanduel: markets }) });
  assert.ok(pregame.legs.length > 0 && pregame.legs.every(leg => !("read" in leg)));
  assert.ok(!("liveChecked" in pregame));
});

// ---- Expert review ----

const reviewStart = iso(now - 90 * minute);
// Role Player in the 3rd with 6:00 left: 18 points in 26 minutes, one foul, in a 4-point game unless `gap` says otherwise.
const reviewBox = ({ period = 3, clock = "6:00", numbers = {}, details = {}, gap = 4 } = {}) => hoopsGame(period, clock, [
  { ...side("HOME", 80, [hooper("Role Player", { MIN: 26, PTS: 18, FG: "7-14", "3PT": "2-5", FT: "2-2", PF: 1, ...numbers }, details)]), id: "home" },
  { ...side("AWAY", 80 - gap, []), id: "away" }
]);
// DraftKings' main line and its alternate ladder; 19.5 pays under the 1.2 floor.
const reviewLadder = { data: eventOdds({ draftkings: {
  player_points: [["Role Player", 25.5, ...prices(.5)]],
  player_points_alternate: [["Role Player", 19.5, 1.15, 5], ["Role Player", 21.5, 1.3, 3.2], ["Role Player", 22.5, 1.45, 2.6],
    ["Role Player", 23.5, 1.7, 2.1], ["Role Player", 24.5, 1.85, 1.9]]
} }), fetchedAt: now };
const review = (game, pick = {}) => reviewParlayLeg({ sport: "basketball_nba", market: "player_points", player: "Role Player", side: "over",
  line: 25.5, book: "draftkings", odds: reviewLadder, game, start: reviewStart, now, ...pick });

test("expert review takes the best-paying line likely to hit, and keeps a leg that already rates safe", () => {
  const moved = review(reviewBox());
  assert.deepEqual([moved.status, moved.line, moved.target, moved.price, moved.link], ["updated", 23.5, 24, 1.7, "https://book.example/slip/Role%20Player/23.5"]);
  assert.ok(moved.estimate >= reviewRules.safeChance && moved.from.estimate < moved.estimate, JSON.stringify(moved));
  assert.deepEqual([moved.from.line, moved.current], [25.5, 18]);
  assert.deepEqual(moved.basis, { source: "live-blend", books: 1 });
  // 23.5 is the highest price that still rates safe; the safer 21.5 and 22.5 pay less.
  assert.ok(review(reviewBox(), { line: 24.5 }).from.estimate < reviewRules.safeChance);
  assert.match(moved.notes[0].text, /^Moved to Over 23\.5: about 77% to hit, up from 60% at 25\.5$/);
  assert.ok(moved.notes.length <= reviewRules.maxNotes);
  assert.ok(moved.notes.some(note => /Close game \(4-point gap\): starters stay on the floor late/.test(note.text)));
  assert.ok(moved.notes.some(note => /^Only 1 personal foul/.test(note.text)));

  const safe = review(reviewBox({ numbers: { PTS: 24 } }));
  assert.deepEqual([safe.status, safe.line], ["kept", 25.5]);
  assert.match(safe.notes[0].text, /^Over 25\.5 already rates about 96% — kept$/);

  // An Under moves up the ladder instead.
  const under = review(reviewBox(), { side: "under", line: 21.5 });
  assert.deepEqual([under.status, under.side, under.line], ["updated", "under", 25.5]);
  assert.ok(under.estimate > under.from.estimate);
});

test("expert review keeps starters in close games and bench players in blowouts, and reads foul trouble", () => {
  const projected = options => review(reviewBox(options)).projected;
  const late = { period: 4, clock: "9:00" };
  const bench = { starter: false };
  // Close game: starters stay on, the bench shortens. Blowout: the other way round.
  assert.ok(projected(late) > projected({ ...late, gap: 24 }));
  assert.ok(projected({ ...late, details: bench }) < projected({ ...late, gap: 24, details: bench }));
  const benchBlowout = review(reviewBox({ ...late, gap: 24, details: bench }));
  assert.ok(benchBlowout.notes.some(note => note.tone === "good" && /^Blowout \(24-point gap\): bench players usually get the late minutes/.test(note.text)));
  const starterBlowout = review(reviewBox({ ...late, gap: 24 }));
  assert.ok(starterBlowout.notes.some(note => note.tone === "warn" && /starters usually sit late/.test(note.text)));
  assert.ok(benchBlowout.estimate > starterBlowout.estimate);

  const trouble = review(reviewBox({ numbers: { PF: 4 } }));
  assert.ok(trouble.projected < review(reviewBox()).projected);
  assert.ok(trouble.notes.some(note => note.tone === "warn" && /^Foul trouble: 4 personal fouls/.test(note.text)));
  const fouledOut = review(reviewBox({ numbers: { PF: 6 } }));
  assert.deepEqual([fouledOut.status, fouledOut.estimate, fouledOut.price], ["out", 0, null]);
  assert.match(fouledOut.notes[0].text, /^Fouled out with 6 personal fouls/);
  assert.deepEqual([review(reviewBox({ numbers: { PF: 6 } }), { side: "under" }).status], ["won"]);
});

test("expert review settles legs already decided and leaves alone what it can't read", () => {
  assert.equal(review(reviewBox({ numbers: { PTS: 26 } })).status, "won");
  assert.equal(review(reviewBox({ numbers: { PTS: 26 } }), { side: "under" }).status, "lost");
  assert.equal(review({ state: "post" }).status, "final");
  assert.equal(review(reviewBox(), { market: "player_threes" }).status, "unavailable");
  const started = review(null);
  assert.deepEqual([started.status, started.line, started.estimate], ["kept", 25.5, null]);
  const upcoming = iso(now + hour);
  const injured = review(null, { start: upcoming, injured: new Set([normalizePlayerName("Role Player")]) });
  assert.deepEqual([injured.status, injured.line], ["kept", 25.5]);
  assert.match(injured.notes[0].text, /injury report/);
  // Before the game only the sportsbooks' prices decide; lines priced under 1.2 never count, however safe.
  const pregame = review({ state: "pre" }, { start: upcoming, odds: { data: eventOdds({
    draftkings: { player_points: [["Role Player", 25.5, ...prices(.5)]],
      player_points_alternate: [["Role Player", 19.5, ...prices(.88)], ["Role Player", 21.5, ...prices(.78)], ["Role Player", 22.5, ...prices(.7)]] },
    fanduel: { player_points: [["Role Player", 25.5, ...prices(.52)]] }
  }), fetchedAt: now } });
  assert.deepEqual([pregame.status, pregame.line, pregame.current], ["updated", 21.5, null]);
  assert.deepEqual(pregame.basis, { source: "pregame-market", books: 2 });
  assert.ok(pregame.price >= reviewRules.minPrice);
  assert.equal(pregame.notes[1].text, "Before the game: 2 sportsbooks' prices put him near 26.3 PTS");
  // Without a safer line at the book, the pick stays.
  const alone = review(reviewBox(), { odds: { data: eventOdds({ draftkings: { player_points: [["Role Player", 25.5, ...prices(.5)]] } }), fetchedAt: now } });
  assert.deepEqual([alone.status, alone.line], ["kept", 25.5]);
});

function competitionFixture(event, { sport = "basketball_nba", player = "Role Player",
  position = "G", workload = "MIN", production = ["PTS"], athleteWorkloads = [30, 30, 30, 20, 20, 20],
  teammateWorkloads = [10, 10, 10, 16, 16, 16], athleteProduction = [12, 12, 12, 12, 12, 12],
  teammateProduction = [8, 8, 8, 14, 14, 14] } = {}) {
  const makePlayer = (id, name, value, score) => ({
    id, name, position, stats: [{ label: workload, value }, ...production.map((label, index) => ({ label, value: index ? 0 : score }))]
  });
  return {
    status: "risk", athleteId: "a", teamId: "t", scheduleComplete: true,
    currentGame: { eventId: event.id, verifiedAt: iso(now), teams: [
      { id: "t", name: event.home_team, players: [
        { id: "a", name: player, position, available: true },
        { id: "b", name: "Teammate", position, available: true }
      ] }, { id: "other", name: event.away_team, players: [] }
    ] },
    games: athleteWorkloads.map((value, i) => ({
      date: `2025-01-${String(i + 4).padStart(2, "0")}`,
      teams: [{ id: "t", name: event.home_team, players: [
        makePlayer("a", player, value, athleteProduction[i]), makePlayer("b", "Teammate", teammateWorkloads[i], teammateProduction[i])
      ] }]
    }))
  };
}
const competitionMap = (event, data, sport = "basketball_nba", player = "Role Player") =>
  new Map([[competitionEvidenceKey(sport, event.id, player), data]]);

test("workload comparisons distinguish partial evidence from an unassessed or flagged pick", () => {
  const event = game("g1", now - hour);
  const data = competitionFixture(event, { athleteWorkloads: [30, 30, 30, 29, 29, 29] });
  const check = (source = competitionMap(event, data), overrides = {}) => competitionFor({
    source, event, sport: "basketball_nba", player: "Role Player", market: "player_points", now, ...overrides
  });
  assert.equal(check().status, "limited");
  assert.match(check().text, /30 to 29.*other teammates may be unassessed/i);
  assert.equal(check(competitionMap(event, competitionFixture(event))).status, "risk");
  data.games[5].teams[0].players[1].stats.pop();
  assert.equal(check().status, "unavailable", "incomplete comparisons cannot establish even a partial result");
  assert.match(check(new Map(), { injured: new Set([normalizePlayerName("Role Player")]) }).text, /injury report/);
  assert.match(check(new Map()).text, /live roster.*box scores/);
  assert.match(check(new Map(), { market: "player_assists" }).text, /not have a supported workload comparison/);
});

test("only verified recent competition removes Over suggestions, not Under picks or other events", () => {
  const event = game("g1", now + hour), other = game("g2", now + hour);
  const odds = eventOdds({ draftkings: { player_points: [["Role Player", 25.5, ...prices(.7)]] },
    fanduel: { player_points: [["Role Player", 25.5, ...prices(.7)]] } });
  const data = competitionFixture(event);
  const competitionByPlayer = competitionMap(event, data);
  const options = { sport: "basketball_nba", sideFilter: "over", competitionByPlayer };
  assert.equal(build([event], { g1: odds }, { sport: "basketball_nba", sideFilter: "over" }).legs.length, 1);
  assert.equal(build([event], { g1: odds }, options).legs.length, 0);
  assert.deepEqual(build([event, other], { g1: odds, g2: odds }, options).legs.map(leg => leg.eventId), ["g2"]);
  const underOdds = eventOdds({ draftkings: { player_points: [["Role Player", 25.5, ...prices(.3)]] },
    fanduel: { player_points: [["Role Player", 25.5, ...prices(.3)]] } });
  assert.deepEqual(build([event], { g1: underOdds }, { ...options, sideFilter: "under" }).legs.map(leg => leg.side), ["under"]);
  assert.equal(build([event], { g1: odds }, { ...options, rankBy: "pregame-probability" }).legs.length, 0);
  const historical = structuredClone(data);
  historical.currentGame.phase = "pre";
  assert.equal(competitionFor({ source: competitionMap(event, historical), sport: "basketball_nba", event,
    player: "Role Player", market: "player_points", now }).status, "limited");
  assert.equal(build([event], { g1: odds }, { ...options, competitionByPlayer: competitionMap(event, historical),
    rankBy: "pregame-probability" }).legs.length, 1, "historical-only evidence must not filter suggestions");
});

test("risk labels alone, missing identities, stale availability and incomplete samples never exclude", () => {
  const event = game("g1", now + hour);
  const odds = eventOdds({ draftkings: { player_points: [["Role Player", 25.5, ...prices(.7)]] },
    fanduel: { player_points: [["Role Player", 25.5, ...prices(.7)]] } });
  for (const change of [
    data => { data.status = "unavailable"; },
    data => { data.status = "clear"; },
    data => { data.games = []; },
    data => { data.scheduleComplete = false; },
    data => { data.currentGame.verifiedAt = iso(now - 31 * minute); },
    data => { data.currentGame.verifiedAt = iso(now + minute); },
    data => { data.currentGame.eventId = "wrong"; },
    data => { data.currentGame.teams[0].name = "Wrong team"; },
    data => { data.currentGame.teams[0].players[1].available = false; },
    data => { data.currentGame.teams[0].players[1].position = "F"; },
    data => { data.currentGame.teams[0].players[0].name = "Another Player"; },
    data => { data.currentGame.teams[0].players.push({ id: "c", name: "Role Player", position: "G", available: true }); },
    data => { data.games[5].teams[0].players[1].stats.pop(); },
    data => { data.games[5].teams[0].players[0].name = "Another Player"; },
    data => { data.games[5].teams[0].players.pop(); },
    data => { data.games.push({ ...structuredClone(data.games[5]), date: "2025-01-15" }); },
    data => { data.games[0].date = "bad date"; },
    data => { data.games[5].teams[0].players[1].stats[1].value = 8; data.games[4].teams[0].players[1].stats[1].value = 8; }
  ]) {
    const data = competitionFixture(event);
    change(data);
    assert.equal(build([event], { g1: odds }, { sport: "basketball_nba", sideFilter: "over",
      competitionByPlayer: competitionMap(event, data) }).legs.length, 1);
  }
  const data = competitionFixture(event);
  assert.equal(build([event], { g1: odds }, { sport: "basketball_nba", sideFilter: "over",
    competitionByPlayer: competitionMap(event, data), injured: new Set([normalizePlayerName("Teammate")]) }).legs.length, 1);
  assert.equal(build([event], { g1: odds }, { sport: "basketball_nba", sideFilter: "over",
    competitionByPlayer: new Map([[competitionEvidenceKey("basketball_nba", event.id, "Role Player"), { status: "risk" }]]) }).legs.length, 1);
  const later = game("g3", now + 4 * hour);
  assert.equal(build([later], { g3: odds }, { sport: "basketball_nba", sideFilter: "over",
    competitionByPlayer: competitionMap(later, competitionFixture(later)) }).legs.length, 1);
});

test("competition applies only to sport-appropriate production and workload markets", () => {
  const cases = [
    ["icehockey_nhl", "player_points", { position: "C", workload: "TOI", production: ["G", "A"],
      athleteWorkloads: ["20:00", "20:00", "20:00", "16:00", "16:00", "16:00"],
      teammateWorkloads: ["10:00", "10:00", "10:00", "14:00", "14:00", "14:00"],
      athleteProduction: [0, 0, 0, 0, 0, 0], teammateProduction: [0, 0, 0, 1, 1, 1] }],
    ["americanfootball_nfl", "player_rush_yds", { position: "RB", workload: "rushing CAR", production: ["rushing YDS"],
      athleteWorkloads: [20, 20, 20, 14, 14, 14], teammateWorkloads: [10, 10, 10, 14, 14, 14],
      teammateProduction: [0, 0, 0, 20, 20, 20] }],
    ["americanfootball_ncaaf", "player_reception_yds", { position: "WR", workload: "receiving TGTS", production: ["receiving YDS"],
      athleteWorkloads: [10, 10, 10, 6, 6, 6], teammateWorkloads: [4, 4, 4, 8, 8, 8],
      teammateProduction: [5, 5, 5, 25, 25, 25] }]
  ];
  for (const [sport, market, settings] of cases) {
    const event = game("g1", now + hour);
    const odds = eventOdds({ draftkings: { [market]: [["Role Player", 25.5, ...prices(.7)]] },
      fanduel: { [market]: [["Role Player", 25.5, ...prices(.7)]] } });
    const data = competitionFixture(event, { ...settings, sport });
    const options = { sport, markets: [market], sideFilter: "over" };
    assert.equal(build([event], { g1: odds }, options).legs.length, 1, sport);
    assert.equal(build([event], { g1: odds }, {
      ...options, competitionByPlayer: competitionMap(event, data, sport)
    }).legs.length, 0, sport);
  }
  const event = game("g1", now + hour);
  const odds = eventOdds({ draftkings: { player_rebounds: [["Role Player", 10.5, ...prices(.7)]] },
    fanduel: { player_rebounds: [["Role Player", 10.5, ...prices(.7)]] } });
  assert.equal(build([event], { g1: odds }, { sport: "basketball_nba", markets: ["player_rebounds"], sideFilter: "over",
    competitionByPlayer: competitionMap(event, competitionFixture(event)) }).legs.length, 1);
});

test("verified competition filters Over in NBA live-context mode without changing the model", () => {
  const event = game("live", now - hour, true);
  const odds = eventOdds({ draftkings: { player_points: [["Role Player", 19.5, ...prices(.65, -0.5)]] } });
  const options = { sport: "basketball_nba", rankBy: "live-performance", sideFilter: "over",
    liveGames: new Map([["live", contextGame()]]) };
  assert.equal(build([event], { live: odds }, options).legs.length, 1);
  assert.equal(build([event], { live: odds }, {
    ...options, competitionByPlayer: competitionMap(event, competitionFixture(event))
  }).legs.length, 0);
});

test("review surfaces verified association, uses existing safer lines, and never changes Under behavior", () => {
  const event = game("g1", now - 90 * minute, true);
  const data = competitionFixture(event);
  const originalData = structuredClone(data);
  const competitionByPlayer = competitionMap(event, data);
  const input = { line: 23.5, event, eventId: event.id, competitionByPlayer };
  const original = review(reviewBox(), { line: 23.5 });
  assert.equal(original.status, "kept");
  const result = review(reviewBox(), input);
  assert.equal(result.competition.status, "risk");
  assert.match(result.competition.text, /Association only; cause and betting impact are unknown/);
  assert.equal(result.status, "updated");
  assert.ok(result.line < original.line && result.price >= reviewRules.minPrice);
  assert.equal(result.projected, original.projected);
  assert.equal(result.from.estimate, original.from.estimate);
  assert.deepEqual(data, originalData, "the input and tracked leg data are not mutated");
  const underOriginal = review(reviewBox(), { side: "under", line: 21.5 });
  const { competition, ...under } = review(reviewBox(), { ...input, side: "under", line: 21.5 });
  assert.equal(competition.status, "risk");
  assert.deepEqual(under, underOriginal);
  assert.equal(review(reviewBox(), { ...input, eventId: "wrong" }).competition.status, "unavailable");
  const { competition: missing, ...withoutEvidence } = review(reviewBox(), { ...input, competitionByPlayer: new Map() });
  assert.equal(missing.status, "unavailable");
  assert.deepEqual(withoutEvidence, original);
  const alone = review(reviewBox(), { ...input, odds: { data: eventOdds({
    draftkings: { player_points: [["Role Player", 23.5, ...prices(.5)]] }
  }), fetchedAt: now } });
  assert.equal(alone.status, "kept");
  assert.equal(alone.line, 23.5);
  assert.equal(alone.competition.status, "risk");
  assert.equal(review(reviewBox({ numbers: { PTS: 26 } }), input).competition.status, "unavailable", "settled legs aren't flagged for removal");
});

test("game and team totals become parlay legs named by the matchup or team", () => {
  const overUnder = (point, over, under, description) => ([
    { name: "Over", point, price: over, ...(description ? { description } : {}) },
    { name: "Under", point, price: under, ...(description ? { description } : {}) }
  ]);
  const totalsBook = key => ({
    key, title: key, last_update: iso(now), link: `https://${key}.example/event`,
    markets: [
      { key: "totals", last_update: iso(now), outcomes: overUnder(221.5, ...prices(0.6)) },
      { key: "team_totals", last_update: iso(now), outcomes: overUnder(112.5, ...prices(0.58), "Boston Celtics") }
    ]
  });
  const event = { id: "e1", home_team: "Boston Celtics", away_team: "New York Knicks", commence_time: iso(now + hour) };
  const result = buildBestParlay({
    events: [event],
    oddsByEvent: new Map([["e1", { data: { bookmakers: [totalsBook("draftkings"), totalsBook("fanduel")] }, fetchedAt: now }]]),
    book: "draftkings", markets: ["totals", "team_totals"], sport: "basketball_nba", now
  });
  const names = result.legs.map(leg => leg.player).sort();
  assert.deepEqual(names, ["Boston Celtics", "Boston Celtics vs New York Knicks"]);
  const gameLeg = result.legs.find(leg => leg.market === "totals");
  assert.equal(gameLeg.line, 221.5);
  assert.equal(gameLeg.eventId, "e1");
  const teamLeg = result.legs.find(leg => leg.market === "team_totals");
  assert.equal(teamLeg.player, "Boston Celtics");
});

test("live totals legs are read from the scoreboard instead of a box score", () => {
  const game = { state: "in", period: 3, clock: "6:00", teams: [
    { homeAway: "home", name: "Boston Celtics", abbreviation: "BOS", score: "61", players: [] },
    { homeAway: "away", name: "New York Knicks", abbreviation: "NYK", score: "55", players: [] }
  ] };
  const matchup = "Boston Celtics vs New York Knicks";
  const behind = liveRead({ sport: "basketball_nba", market: "totals", line: 219.5, player: matchup, game, side: "over" });
  assert.equal(behind.skip, "behind");
  const under = liveRead({ sport: "basketball_nba", market: "totals", line: 219.5, player: matchup, game, side: "under" });
  assert.equal(under.skip, undefined);
  assert.equal(under.read.current, 116);
  assert.equal(under.read.stat, "game points");
  assert.ok(under.bonus > 0, "an under on pace earns a form bonus");
  const team = liveRead({ sport: "basketball_nba", market: "team_totals", line: 120.5, player: "New York Knicks", game, side: "under" });
  assert.equal(team.read.current, 55);
  assert.equal(team.read.team, "NYK");
  assert.equal(team.read.stat, "team points");
  assert.equal(liveRead({ sport: "basketball_nba", market: "team_totals", line: 120.5, player: "Chicago Bulls", game, side: "under" }).skip,
    "unverified");
});
