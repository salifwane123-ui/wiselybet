import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { adminEnabled, configureStripeBilling, deleteAccount, displayName, firebaseEnabled, firebaseServices, firebaseSignIn, firebaseWebConfig, getAdminSession, getSessionUser, getSubscription, getUserData, hasComplimentaryAdminAccess, invalidateAccountCaches, logIn, logOut, parlayAlertDataKey, parlayAlertTicketsKey, pushDataKey, queueEmail, reportActive, signUp, subscribe, updateUserData } from "./auth.mjs";
import { randomBytes } from "node:crypto";
import { addSubscription, removeSubscription, sendTest, startPushChecker, trackerDisplayStatus, vapidPublicKey, pushEnabled } from "./push.mjs";
import { bestParlayMarkets, buildBestParlay, combineBestParlays, competitionFor, contextParlaySport, filterParlayPeriod, injuredPlayers, livePickAlerts, nbaRotationEvents, nflGameContext, parlayBooks, parlayRules, propsTtlMs, reviewParlayLeg, selectSlate, smartTicket } from "./best-parlay.mjs";
import { createSportsDataIO, sportsDataIOApiKey } from "./sportsdataio.mjs";
import { createSportsGameOddsClient } from "./sportsgameodds-client.mjs";
import { createSportsGameOdds, sportsGameOddsSports } from "./sportsgameodds-odds.mjs";
import { createSportsGameOddsPerformance } from "./sportsgameodds-performance.mjs";
import { createFeedReader } from "./expert-feed.mjs";
import { loadCompetitionEvidence } from "./competition-history.mjs";
import { createAdminService } from "./admin.mjs";
import { createPickReports } from "./pick-reports.mjs";
import { createParlayArchive } from "./parlay-archive.mjs";
import { createPropOddsHistory } from "./prop-odds-history.mjs";
import { createTrafficService } from "./traffic.mjs";
import { sandboxCheckout, sandboxDelete, sandboxPortal, sandboxWebhook, validateSandboxConfig } from "./stripe-sandbox.mjs";
import { createStripeBilling } from "./stripe-billing.mjs";
import Stripe from "stripe";
import soccerSupport from "./soccer.js";
import tennisSupport from "./tennis.js";
import moneylineSupport from "./moneyline.js";
import playerSearch from "./player-search.js";
import parlayAlerts from "./parlay-alerts.js";

const directory = dirname(fileURLToPath(import.meta.url));
const readExpertFeed = createFeedReader();
async function adminService() {
  if (!adminEnabled()) throw httpError(503, "Administrator tools are not enabled.");
  return createAdminService({ ...(await firebaseServices()), invalidateAccountCaches, isComplimentary: hasComplimentaryAdminAccess,
    prepareStripePlanChange: stripeBilling ? async uid => (await stripeBilling()).prepareAdminPlanChange(uid) : undefined,
    fetchGame: (sport, date, home, away) => {
      if ((!liveGameSports.has(sport) && !tennisSupport.isTennis(sport)) || home.length > 100 || away.length > 100) {
        throw httpError(400, "Game is not supported.");
      }
      return fetchLiveGame(sport, date, home, away);
    }, summarizeTracker: trackerDisplayStatus });
}
const port = Number(process.env.PORT || 3000);
const stripeSandbox = process.env.STRIPE_SANDBOX === "1";
if (stripeSandbox) validateSandboxConfig({ firebaseEnabled, host: process.env.HOST || "127.0.0.1" });
const stripeBillingMode = process.env.STRIPE_BILLING_MODE || "";
let stripeBilling;
if (stripeBillingMode) {
  const live = stripeBillingMode === "live";
  const test = stripeBillingMode === "test";
  const key = String(process.env.STRIPE_SECRET_KEY || "");
  const secret = String(process.env.STRIPE_WEBHOOK_SECRET || "");
  const trialCutoff = Date.parse(process.env.STRIPE_TRIAL_CUTOFF || "");
  const baseUrl = String(process.env.PUBLIC_BASE_URL || "");
  const monthly = String(process.env.STRIPE_MONTHLY_PRICE_ID || "");
  const yearly = String(process.env.STRIPE_YEARLY_PRICE_ID || "");
  const configErrors = [];
  if (!live && !test) configErrors.push("STRIPE_BILLING_MODE");
  if (stripeSandbox) configErrors.push("STRIPE_SANDBOX");
  if (!firebaseEnabled) configErrors.push("Firebase configuration");
  if (live && process.env.NODE_ENV !== "production") configErrors.push("NODE_ENV");
  if (live && (process.env.FIRESTORE_EMULATOR_HOST || process.env.FIREBASE_AUTH_EMULATOR_HOST)) {
    configErrors.push("Firebase emulator settings");
  }
  if (test && (process.env.NODE_ENV === "production" || process.env.HOST !== "127.0.0.1" ||
      process.env.FIRESTORE_EMULATOR_HOST !== "127.0.0.1:8187" ||
      process.env.FIREBASE_AUTH_EMULATOR_HOST !== "127.0.0.1:9197")) {
    configErrors.push("test isolation settings");
  }
  if (!(live ? /^(sk|rk)_live_/ : /^(sk|rk)_test_/).test(key)) configErrors.push("STRIPE_SECRET_KEY");
  if (!secret.startsWith("whsec_")) configErrors.push("STRIPE_WEBHOOK_SECRET");
  if (!monthly.startsWith("price_")) configErrors.push("STRIPE_MONTHLY_PRICE_ID");
  if (!yearly.startsWith("price_")) configErrors.push("STRIPE_YEARLY_PRICE_ID");
  if (!Number.isFinite(trialCutoff) || trialCutoff > Date.now()) configErrors.push("STRIPE_TRIAL_CUTOFF");
  if (!baseUrl) configErrors.push("PUBLIC_BASE_URL");
  if (configErrors.length) {
    throw new Error(`Stripe billing configuration is invalid or not isolated: ${configErrors.join(", ")}.`);
  }
  const client = new Stripe(key, { maxNetworkRetries: 2 });
  let pending;
  stripeBilling = () => pending ||= firebaseServices().then(({ db }) => createStripeBilling({
    db, stripe: client, prices: { monthly, yearly }, webhookSecret: secret, baseUrl, liveMode: live
  }));
  configureStripeBilling(stripeBilling, trialCutoff);
}
const apiKey = process.env.THE_ODDS_API_KEY;
const oddsProvider = (process.env.ODDS_PROVIDER || "sportsgameodds").trim().toLowerCase();
if (!["sportsgameodds", "the-odds-api", "sportsdataio"].includes(oddsProvider)) {
  throw new Error("ODDS_PROVIDER must be sportsgameodds, the-odds-api, or sportsdataio.");
}
const sportsDataIO = createSportsDataIO({ apiKey: oddsProvider === "sportsdataio" ? sportsDataIOApiKey(process.env) : "" });
const sportsGameOddsClient = createSportsGameOddsClient({ apiKey: process.env.SPORTSGAMEODDS_API_KEY });
const sportsGameOdds = createSportsGameOdds({ client: sportsGameOddsClient });
const playerPerformance = createSportsGameOddsPerformance({ client: sportsGameOddsClient, verifySeason: verifyPerformanceSeason });
let propOddsHistoryPromise;
function propOddsHistory() {
  propOddsHistoryPromise ||= firebaseServices().then(({ db }) => createPropOddsHistory(db));
  return propOddsHistoryPromise;
}
if (firebaseEnabled) {
  const cleanup = () => {
    propOddsHistory().then(history => history.prune())
      .catch(error => console.error("Odds history cleanup failed:", error.message));
  };
  setTimeout(cleanup, 30_000).unref();
  setInterval(cleanup, 60 * 60_000).unref();
}
let trafficServicePromise;
function trafficService() {
  trafficServicePromise ||= firebaseServices().then(({ db }) => createTrafficService(db)).catch(error => {
    trafficServicePromise = null;
    throw error;
  });
  return trafficServicePromise;
}
if (firebaseEnabled) {
  const cleanup = () => {
    trafficService().then(service => service.prune()).catch(error => console.error("Traffic cleanup failed:", error.message));
  };
  setTimeout(cleanup, 30_000).unref();
  setInterval(cleanup, 60 * 60_000).unref();
}
const regions = process.env.ODDS_REGIONS || "us";
const espnScoreboardSports = {
  basketball_nba: "basketball/nba",
  icehockey_nhl: "hockey/nhl",
  americanfootball_nfl: "football/nfl",
  americanfootball_ncaaf: "football/college-football",
  baseball_mlb: "baseball/mlb",
  basketball_wnba: "basketball/wnba"
};
for (const [key, league] of Object.entries(soccerSupport.leagues)) espnScoreboardSports[key] = league.espn;
const liveGameSports = new Set([
  "basketball_nba",
  "basketball_wnba",
  "icehockey_nhl",
  "baseball_mlb",
  "americanfootball_nfl",
  "americanfootball_ncaaf"
]);
for (const key of Object.keys(soccerSupport.leagues)) liveGameSports.add(key);
const playerPropMarkets = {
  basketball_nba: new Set([
    "player_points",
    "player_rebounds",
    "player_assists",
    "player_threes",
    "player_blocks",
    "player_steals",
    "player_turnovers",
    "player_points_rebounds_assists",
    "totals",
    "team_totals"
  ]),
  icehockey_nhl: new Set([
    "player_points",
    "player_goals",
    "player_assists",
    "player_shots_on_goal",
    "player_blocked_shots",
    "player_power_play_points",
    "player_total_saves",
    "totals",
    "team_totals"
  ]),
  baseball_mlb: new Set([
    "batter_hits",
    "batter_total_bases",
    "batter_home_runs",
    "batter_rbis",
    "batter_runs_scored",
    "batter_hits_runs_rbis",
    "batter_walks",
    "batter_stolen_bases",
    "pitcher_strikeouts",
    "pitcher_hits_allowed",
    "pitcher_earned_runs",
    "pitcher_outs",
    "totals",
    "team_totals"
  ]),
  americanfootball_nfl: new Set([
    "player_pass_yds",
    "player_pass_tds",
    "player_pass_completions",
    "player_pass_attempts",
    "player_pass_interceptions",
    "player_rush_yds",
    "player_rush_tds",
    "player_rush_attempts",
    "player_receptions",
    "player_reception_yds",
    "player_reception_tds",
    "totals",
    "team_totals"
  ])
};
playerPropMarkets.basketball_wnba = playerPropMarkets.basketball_nba;
playerPropMarkets.americanfootball_ncaaf = playerPropMarkets.americanfootball_nfl;
playerPropMarkets.americanfootball_nfl = new Set([...playerPropMarkets.americanfootball_nfl,
  "player_pass_rush_yds", "player_rush_reception_yds", "player_anytime_td"]);
for (const [key, league] of Object.entries(soccerSupport.leagues)) {
  if (league.props) playerPropMarkets[key] = new Set([...soccerSupport.markets.map(([market]) => market), "totals", "team_totals"]);
}
function registerTennisSports(sports) {
  for (const sport of sports || []) {
    if (!sport.active || !tennisSupport.isTennis(sport.key)) continue;
    bestParlayMarkets[sport.key] = [...parlayAlerts.tennisMarkets];
    playerPropMarkets[sport.key] = new Set(["match_winner", "totals"]);
  }
}
// Game-level Over/Unders (the whole game's and one team's score) ride the same event-odds path as player props.
const gameTotalMarkets = new Set(["totals", "team_totals"]);
// Every supported prop market has an "_alternate" ladder at the odds provider except these.
const marketsWithoutAlternates = new Set(["batter_stolen_bases", "player_anytime_td"]);
// Player ladders are "{market}_alternate"; The Odds API names game total ladders "alternate_{market}", while
// the SportsDataIO adapter normalizes every alternate to "{market}_alternate".
const alternateMarketKey = market => (gameTotalMarkets.has(market) && oddsProvider !== "sportsdataio" ? `alternate_${market}` : `${market}_alternate`);

async function sendJson(response, status, body) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store"
  });
  response.end(JSON.stringify(body));
}

async function fetchOddsApi(endpoint, parameters = {}) {
  const requestProvider = oddsRequestFor(endpoint);
  if (/\/events\/[^/]+\/odds\/?$/.test(endpoint)) {
    const entry = await fetchEventOdds(endpoint, parameters, requestProvider);
    return { ...entry.data, oddsFetchedAt: new Date(entry.fetchedAt).toISOString() };
  }
  const ttl = endpoint === "sports/" ? cacheTtlMs.sports : cacheTtlMs.odds;
  return cached(`odds:${endpoint}:${JSON.stringify(parameters)}`, ttl, () => requestProvider(endpoint, parameters));
}

function oddsRequestFor(endpoint) {
  if (oddsProvider === "the-odds-api") return requestOddsApi;
  if (endpoint === "sports/") return () => sportsGameOdds.sports();
  const match = /^sports\/([a-z0-9_]+)\/events(?:\/([^/]+)\/odds)?\/?$/i.exec(endpoint);
  if (match && sportsGameOddsSports.has(match[1])) {
    return match[2] ? (path, params) => sportsGameOdds.eventOdds(match[1], decodeURIComponent(match[2]), params)
      : () => sportsGameOdds.events(match[1]);
  }
  if (oddsProvider === "sportsdataio") return (path, params) => sportsDataIO.request(path, params);
  return () => { throw Object.assign(new Error("This sport is not configured for SportsGameOdds."), { status: 501 }); };
}

async function requestOddsApi(endpoint, parameters) {
  if (!apiKey) {
    const error = new Error("Set THE_ODDS_API_KEY in the server environment.");
    error.status = 503;
    throw error;
  }

  const url = new URL(`https://api.the-odds-api.com/v4/${endpoint}`);
  url.searchParams.set("apiKey", apiKey);
  for (const [name, value] of Object.entries(parameters)) {
    url.searchParams.set(name, value);
  }

  const result = await fetch(url, { signal: AbortSignal.timeout(15000) });
  const body = await result.json().catch(() => null);
  if (!result.ok) {
    const error = new Error(
      body?.message || `Odds provider returned HTTP ${result.status}.`
    );
    error.status = result.status >= 400 && result.status < 600
      ? result.status
      : 502;
    throw error;
  }
  return body;
}

async function fetchEspnJson(url) {
  return cached(`espn:${url}`, cacheTtlMs.espn, () => requestEspnJson(url));
}

async function requestEspnJson(url) {
  const result = await fetch(url, {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(15000)
  });
  const body = await result.json().catch(() => null);
  if (!result.ok || !body) {
    const error = new Error(`ESPN game data request failed (HTTP ${result.status}).`);
    error.status = result.status >= 400 && result.status < 600
      ? result.status
      : 502;
    throw error;
  }
  return body;
}

function playerInjuryReport(feed) {
  if (!Array.isArray(feed?.injuries) || feed.status !== "success") {
    throw new Error("ESPN did not return a complete injury report.");
  }
  const injuries = [];
  for (const team of feed.injuries) {
    if (!team.displayName || !Array.isArray(team.injuries)) {
      throw new Error("ESPN returned an incomplete team injury report.");
    }
    for (const injury of team.injuries) {
      if (!injury.athlete?.displayName || !injury.status) {
        throw new Error("ESPN returned an incomplete player injury report.");
      }
      injuries.push({
        name: injury.athlete.displayName,
        team: team.displayName,
        status: injury.status,
        detail: injury.shortComment || injury.longComment || "",
        reportedAt: injury.date || ""
      });
    }
  }
  return {
    source: "ESPN",
    checkedAt: new Date().toISOString(),
    sourceUpdatedAt: feed.timestamp || "",
    injuries
  };
}

async function fetchPlayerInjuries(sport) {
  const feed = await fetchEspnJson(new URL(
    `https://site.api.espn.com/apis/site/v2/sports/${espnScoreboardSports[sport]}/injuries`
  ));
  return playerInjuryReport(feed);
}

// Player search looks through every roster in the league, not just the teams with props today.
const playerDirectoryTtlMs = 6 * 60 * 60_000;
const playerDirectoryRetryMs = 10 * 60_000;
const playerDirectories = new Map();
const rosterGroupNotes = { injuredReserveOrOut: "Injured reserve/out", suspended: "Suspended", practiceSquad: "Practice squad" };

function espnTeamList(body) {
  const teams = body?.sports?.[0]?.leagues?.[0]?.teams;
  if (!Array.isArray(teams)) throw new Error("ESPN did not return the league's teams.");
  return teams.map(item => item?.team).filter(team => team?.id && team.displayName && team.isActive !== false);
}

// One entry per rostered player. A team nickname is kept only when no other team in the league shares it,
// so the page can still find "LA Clippers" games listed under "Los Angeles Clippers".
function playerDirectoryEntries(sport, teams, rosters) {
  const nicknames = new Map();
  for (const team of teams) {
    const nickname = normalizeTeamName(team.name);
    nicknames.set(nickname, (nicknames.get(nickname) || 0) + 1);
  }
  const players = [];
  const soccer = soccerSupport.isSoccer(sport);
  teams.forEach((team, index) => {
    const athletes = rosters[index]?.athletes;
    if (!Array.isArray(athletes)) return;
    // Soccer clubs' `name` is already the full club name.
    const teamNames = [...new Set([
      team.displayName, team.shortDisplayName, soccer ? "" : [team.location, team.name].filter(Boolean).join(" ")
    ].filter(Boolean))];
    const nickname = !soccer && normalizeTeamName(team.name) &&
      nicknames.get(normalizeTeamName(team.name)) === 1 ? team.name : "";
    const seen = new Set();
    // Football, hockey and baseball rosters come grouped by unit; the others are a flat list.
    for (const group of athletes) {
      const grouped = Array.isArray(group?.items);
      for (const athlete of grouped ? group.items : [group]) {
        const name = String(athlete?.displayName || athlete?.fullName || "").trim();
        const key = athlete?.id || name;
        if (!name || seen.has(key)) continue;
        seen.add(key);
        players.push({
          name,
          team: team.displayName,
          teamNames,
          nickname,
          teamColor: String(team.color || ""),
          teamLogo: String(team.logos?.find(logo => logo.rel?.includes("default"))?.href || team.logos?.[0]?.href || ""),
          position: String(athlete.position?.abbreviation || ""),
          jersey: String(athlete.jersey || ""),
          headshot: String(athlete.headshot?.href || ""),
          note: grouped ? rosterGroupNotes[group.position] || "" : "",
          search: playerSearch.prepare(name)
        });
      }
    }
  });
  return players;
}

async function playerDirectoryTeams(sport) {
  const site = `https://site.api.espn.com/apis/site/v2/sports/${espnScoreboardSports[sport]}/teams`;
  if (sport !== "americanfootball_ncaaf") return espnTeamList(await requestEspnJson(new URL(site)));
  // ESPN lists every college division; the odds feed covers FBS (group 80).
  const core = "https://sports.core.api.espn.com/v2/sports/football/leagues/college-football";
  const [season, teams] = await Promise.all([
    requestEspnJson(new URL(`${core}/season`)).catch(() => null),
    requestEspnJson(new URL(`${site}?limit=1000`))
  ]);
  const year = Number.isInteger(season?.year) ? season.year : new Date().getUTCFullYear();
  const fbs = await requestEspnJson(new URL(`${core}/seasons/${year}/types/2/groups/80/teams?limit=500`));
  const ids = new Set((fbs.items || []).map(item => /\/teams\/(\d+)/.exec(item?.$ref || "")?.[1]).filter(Boolean));
  if (!ids.size) throw new Error("ESPN did not return the FBS teams.");
  return espnTeamList(teams).filter(team => ids.has(String(team.id)));
}

async function buildPlayerDirectory(sport) {
  const teams = await playerDirectoryTeams(sport).catch(error => {
    console.error(`Player search teams failed for ${sport}:`, error.message);
    throw Object.assign(new Error("Player search can't load the league's teams right now. Please try again shortly."), { status: 502 });
  });
  const base = `https://site.api.espn.com/apis/site/v2/sports/${espnScoreboardSports[sport]}/teams`;
  const rosters = new Array(teams.length).fill(null);
  let next = 0;
  // A few rosters at a time. ESPN sometimes answers a burst with a 404, so each roster gets one retry.
  const worker = async () => {
    while (next < teams.length) {
      const index = next++;
      for (let attempt = 0; attempt < 2 && !rosters[index]; attempt += 1) {
        if (attempt) await new Promise(resolve => setTimeout(resolve, 400));
        const body = await requestEspnJson(new URL(`${base}/${encodeURIComponent(teams[index].id)}/roster`)).catch(() => null);
        if (Array.isArray(body?.athletes)) rosters[index] = body;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(8, teams.length) }, worker));
  const loaded = rosters.filter(Boolean).length;
  if (!loaded) throw Object.assign(new Error("Player rosters are unavailable right now. Please try again shortly."), { status: 502 });
  return { players: playerDirectoryEntries(sport, teams, rosters), teams: loaded, teamsTotal: teams.length };
}

// Rosters change slowly: keep each league for hours, answer from the old copy while a new one loads,
// and rebuild sooner when some teams were missing.
function playerDirectory(sport) {
  let entry = playerDirectories.get(sport);
  if (!entry) playerDirectories.set(sport, entry = {});
  const now = Date.now();
  if (entry.value && entry.expires > now) return Promise.resolve(entry.value);
  if (!entry.value && entry.error && entry.retryAt > now) return Promise.reject(entry.error);
  if (!entry.pending) {
    entry.pending = buildPlayerDirectory(sport).then(value => {
      const ttl = value.teams < value.teamsTotal ? playerDirectoryRetryMs : playerDirectoryTtlMs;
      Object.assign(entry, { value, pending: null, error: null, expires: Date.now() + ttl });
      return value;
    }, error => {
      Object.assign(entry, { pending: null, error, retryAt: Date.now() + 30_000 });
      if (entry.value) entry.expires = Date.now() + playerDirectoryRetryMs;
      throw error;
    });
    entry.pending.catch(error => console.error(`Player search directory failed for ${sport}:`, error.message));
  }
  return entry.value ? Promise.resolve(entry.value) : entry.pending;
}

function playerSearchReply(directory, query) {
  const { results, approximate, total } = playerSearch.rank(directory.players, query, 20);
  return {
    teams: directory.teams,
    teamsTotal: directory.teamsTotal,
    approximate,
    total,
    results: results.map(({ search, ...player }) => player)
  };
}

function normalizeTeamName(name) {
  return String(name || "").toLowerCase().replace(/[^a-z]/g, "");
}

function teamsMatch(eventTeam, requestedTeam, sport = "") {
  if (eventTeam && typeof eventTeam === "object") {
    if (sport === "americanfootball_ncaaf" && normalizeTeamName(eventTeam.location) &&
        normalizeTeamName(eventTeam.location) === normalizeTeamName(requestedTeam)) return true;
    return [eventTeam.displayName, eventTeam.shortDisplayName, eventTeam.name]
      .some(name => teamsMatch(name, requestedTeam, sport));
  }
  if (soccerSupport.isSoccer(sport)) return Boolean(soccerSupport.teamName(eventTeam)) &&
    soccerSupport.teamName(eventTeam) === soccerSupport.teamName(requestedTeam);
  const eventName = normalizeTeamName(eventTeam);
  const requestedName = normalizeTeamName(requestedTeam);
  if (eventName === requestedName) return true;
  const eventNickname = normalizeTeamName(String(eventTeam || "").trim().split(/\s+/).pop());
  const requestedNickname = normalizeTeamName(String(requestedTeam || "").trim().split(/\s+/).pop());
  return Boolean(eventName && requestedName && eventNickname === requestedNickname);
}

async function verifyPerformanceSeason(sport, event, seasonYear) {
  const date = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York",
    year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(event.status.startsAt))
    .reduce((parts, part) => ({ ...parts, [part.type]: part.value }), {});
  const day = `${date.year}${date.month}${date.day}`;
  const scoreboard = await sportsGameOddsClient.cached(`season-scoreboard:${sport}:${day}`, 24 * 60 * 60_000, () => {
    const url = new URL(`https://site.api.espn.com/apis/site/v2/sports/${espnScoreboardSports[sport]}/scoreboard`);
    url.searchParams.set("dates", day);
    return requestEspnJson(url);
  });
  if (!Array.isArray(scoreboard.events)) throw httpError(503, "Game season could not be verified.");
  const matches = scoreboard.events.filter(candidate => {
    const teams = candidate.competitions?.[0]?.competitors || [];
    return teamsMatch(teams.find(team => team.homeAway === "home")?.team, event.teams?.home?.names?.long, sport) &&
      teamsMatch(teams.find(team => team.homeAway === "away")?.team, event.teams?.away?.names?.long, sport) &&
      Math.abs(Date.parse(candidate.date) - Date.parse(event.status.startsAt)) <= 3 * 60 * 60_000;
  });
  if (matches.length !== 1 || !Number.isInteger(matches[0].season?.type) ||
      !Number.isInteger(matches[0].season?.year)) throw httpError(503, "Game season could not be verified.");
  return matches[0].season.year === seasonYear + (sport === "basketball_nba" ? 1 : 0) &&
    [2, 3].includes(matches[0].season.type);
}

// The live box score and play-by-play for one game, as /api/live-game returns it. A game ESPN can't find on that
// date throws an error with status 404 and `noGame` set.
async function fetchLiveGame(sport, date, home, away) {
  if (tennisSupport.isTennis(sport)) {
    const url = new URL(`https://site.api.espn.com/apis/site/v2/sports/tennis/${tennisSupport.tour(sport)}/scoreboard`);
    url.searchParams.set("dates", date.replace(/-/g, ""));
    const game = tennisSupport.matchGame(await fetchEspnJson(url), sport, home, away);
    if (game) return game;
    const error = new Error("ESPN has no uniquely matched tennis game on this date.");
    error.status = 404;
    error.noGame = true;
    throw error;
  }
  const espnSport = espnScoreboardSports[sport];
  const espnDate = date.replace(/-/g, "");
  const scoreboardUrl = new URL(
    `https://site.api.espn.com/apis/site/v2/sports/${espnSport}/scoreboard`
  );
  scoreboardUrl.searchParams.set("dates", espnDate);
  const scoreboard = await fetchEspnJson(scoreboardUrl);
  const event = (scoreboard.events || []).find(candidate => {
    const competitors = candidate.competitions?.[0]?.competitors || [];
    const homeTeam = competitors.find(team => team.homeAway === "home");
    const awayTeam = competitors.find(team => team.homeAway === "away");
    return teamsMatch(homeTeam?.team, home, sport) &&
      teamsMatch(awayTeam?.team, away, sport);
  });

  if (!event) {
    const error = new Error("ESPN has no matching game on this date. It may not be listed in its scoreboard feed yet.");
    error.status = 404;
    error.noGame = true;
    throw error;
  }

  const summaryUrl = new URL(
    `https://site.api.espn.com/apis/site/v2/sports/${espnSport}/summary`
  );
  summaryUrl.searchParams.set("event", event.id);
  const summary = await fetchEspnJson(summaryUrl);
  const competition = summary.header?.competitions?.[0] || event.competitions?.[0];
  const boxScoreTeams = summary.boxscore?.players || [];
  const teamLeaders = summary.leaders || [];
  const status = competition?.status || event.status || {};
  const statusType = status.type || {};
  const isFootball = sport === "americanfootball_nfl" ||
    sport === "americanfootball_ncaaf";
  const isHockey = sport === "icehockey_nhl";
  const isBaseball = sport === "baseball_mlb";
  const isSoccer = soccerSupport.isSoccer(sport);
  const teams = (competition?.competitors || []).map(team => {
    const boxScore = boxScoreTeams.find(candidate =>
      candidate.team?.id === team.team?.id ||
      candidate.homeAway === team.homeAway ||
      normalizeTeamName(candidate.team?.displayName) ===
        normalizeTeamName(team.team?.displayName)
    );
    const teamLeaderGroup = teamLeaders.find(candidate =>
      candidate.team?.id === team.team?.id ||
      normalizeTeamName(candidate.team?.displayName) === normalizeTeamName(team.team?.displayName)
    );
    const playerMap = new Map();
    for (const statGroup of boxScore?.statistics || []) {
      const labels = statGroup.labels || statGroup.names || [];
      for (const player of statGroup.athletes || []) {
        if (!player.athlete || player.didNotPlay) continue;
        const playerKey = String(player.athlete.id || player.athlete.displayName);
        let playerEntry = playerMap.get(playerKey);
        if (!playerEntry) {
          playerEntry = {
            id: playerKey,
            name: player.athlete.displayName,
            position: player.athlete.position?.abbreviation || "",
            jersey: String(player.athlete.jersey || ""),
            headshot: String(player.athlete.headshot?.href || ""),
            starter: Boolean(player.starter),
            starterConfirmed: typeof player.starter === "boolean",
            onCourt: statusType.state === "in" && Boolean(player.active),
            ...(sport === "basketball_nba" ? { onCourtConfirmed: typeof player.active === "boolean", ejected: player.ejected === true } : {}),
            ...(sport === "americanfootball_nfl" ? { shortName: player.athlete.shortName || "", ejected: player.ejected === true } : {}),
            stats: []
          };
          playerMap.set(playerKey, playerEntry);
        }
        const groupName = String(statGroup.name || "").trim() ||
          (isBaseball ? labels.includes("IP") ? "Pitching" : "Batting" : "");
        for (const [index, value] of (player.stats || []).entries()) {
          const label = labels[index] || "";
          playerEntry.stats.push({
            label: (isFootball || isBaseball) && groupName ? `${groupName} ${label}` : label,
            value
          });
        }
      }
    }
    const roster = (summary.rosters || []).find(entry => String(entry.team?.id) === String(team.team?.id));
    const players = isSoccer ? soccerSupport.players(roster, statusType.state) : [...playerMap.values()];
    let leaders = (teamLeaderGroup?.leaders || []).map(category => {
      const leader = category.leaders?.[0];
      return leader ? {
        category: category.displayName || category.name || "Leader",
        player: leader.athlete?.displayName || "Player",
        value: leader.displayValue || String(leader.value ?? "")
      } : null;
    }).filter(Boolean);
    if (isBaseball && !leaders.length) {
      const statLeader = (group, label, category, lowerIsBetter = false) => {
        const candidates = players.flatMap(player => {
          const stat = player.stats.find(item => item.label === `${group} ${label}`);
          const value = Number.parseFloat(stat?.value);
          return Number.isFinite(value) ? [{ player, value, displayValue: stat.value }] : [];
        }).filter(candidate => candidate.value > 0);
        candidates.sort((a, b) =>
          (lowerIsBetter ? a.value - b.value : b.value - a.value) ||
          a.player.name.localeCompare(b.player.name)
        );
        const leader = candidates[0];
        if (leader) {
          leaders.push({
            category,
            player: leader.player.name,
            value: leader.displayValue
          });
        }
      };
      statLeader("Batting", "H", "Hits");
      statLeader("Batting", "HR", "Home runs");
      statLeader("Batting", "RBI", "Runs batted in");
      statLeader("Pitching", "K", "Pitcher strikeouts");
      statLeader("Pitching", "ERA", "Pitching ERA", true);
    }

    return {
      name: team.team?.displayName || team.team?.name || "Team",
      id: String(team.team?.id || ""),
      abbreviation: team.team?.abbreviation || "",
      homeAway: team.homeAway,
      scoreConfirmed: team.score !== null && team.score !== undefined && String(team.score).trim() !== "" && Number.isFinite(Number(team.score)),
      ...(sport === "americanfootball_nfl" ? {
        possession: typeof team.possession === "boolean" ? team.possession : null
      } : {}),
      score: team.score ?? "0",
      color: team.team?.color || "",
      logo: team.team?.logo || "",
      linescores: (team.linescores || []).map(line => line.displayValue || line.value || ""),
      players,
      ...(isSoccer ? { statistics: (summary.boxscore?.players || []).find(entry => String(entry.team?.id) === String(team.team?.id))?.statistics ||
        (summary.boxscore?.teams || []).find(entry => String(entry.team?.id) === String(team.team?.id))?.statistics || [] } : {}),
      leaders
    };
  });
  const venue = summary.gameInfo?.venue?.fullName || event.competitions?.[0]?.venue?.fullName || "";
  const statusLabel = statusType.state === "pre"
    ? "Scheduled"
    : statusType.completed
      ? statusType.description || "Final"
      : statusType.shortDetail || statusType.detail || statusType.description || "Game in progress";
  const sportTitle = isSoccer ? soccerSupport.leagues[sport].title : sport === "basketball_nba"
    ? "NBA"
    : sport === "basketball_wnba"
      ? "WNBA"
      : sport === "baseball_mlb"
        ? "MLB"
        : sport === "icehockey_nhl"
          ? "NHL"
          : sport === "americanfootball_nfl"
            ? "NFL"
            : "College Football";
  const currentDrive = summary.drives?.current;
  const drivePlays = [
    ...(summary.drives?.previous || []).flatMap(drive =>
      (drive.plays || []).map(play => ({ ...play, team: play.team || drive.team }))
    ),
    ...(currentDrive?.plays || []).map(play => ({
      ...play,
      team: play.team || currentDrive.team
    }))
  ];
  const playSource = isSoccer ? (summary.keyEvents || []).filter(play => !play.shootout).map((play, index) => ({
    ...play, sequenceNumber: index, period: { ...play.period, displayValue: `Half ${play.period?.number || 1}` }
  })) : isFootball && drivePlays.length
    ? [...(summary.plays || []), ...drivePlays]
    : summary.plays || [];
  const uniquePlays = new Map();
  for (const play of playSource) {
    const playId = String(play.id || play.sequenceNumber || "");
    if (playId) uniquePlays.set(playId, play);
  }
  const teamIdsBySide = Object.fromEntries(
    (competition?.competitors || []).map(team => [
      team.homeAway,
      String(team.team?.id || "")
    ])
  );
  let previousAwayScore = 0;
  let previousHomeScore = 0;
  const orderedPlays = [...uniquePlays.values()]
    .sort((a, b) => Number(a.sequenceNumber || 0) - Number(b.sequenceNumber || 0));
  const playsWithSides = orderedPlays.map(play => {
    const teamId = String(play.team?.id || play.teamId || "");
    const awayScore = play.awayScore === null || play.awayScore === undefined
      ? null
      : Number(play.awayScore);
    const homeScore = play.homeScore === null || play.homeScore === undefined
      ? null
      : Number(play.homeScore);
    let teamSide = teamId && teamId === teamIdsBySide.home
      ? "home"
      : teamId && teamId === teamIdsBySide.away
        ? "away"
        : "";
    if (!teamSide && (awayScore !== null || homeScore !== null)) {
      const awayDelta = awayScore === null ? 0 : awayScore - previousAwayScore;
      const homeDelta = homeScore === null ? 0 : homeScore - previousHomeScore;
      if (awayDelta > homeDelta) teamSide = "away";
      else if (homeDelta > awayDelta) teamSide = "home";
    }
    if (awayScore !== null) previousAwayScore = awayScore;
    if (homeScore !== null) previousHomeScore = homeScore;
    return { play, teamSide };
  });
  const plays = playsWithSides
    .slice(-25)
    .reverse()
    .map(({ play, teamSide }) => {
      // ESPN's basketball spot, in feet: x across the floor (0–50), y out from the attacked hoop (rim ≈ y 1).
      // Plays without a spot carry a huge negative sentinel instead.
      const x = Number(play.coordinate?.x);
      const y = Number(play.coordinate?.y);
      const located = play.coordinate && Number.isFinite(x) && Number.isFinite(y) && Math.abs(x) <= 200 && Math.abs(y) <= 200;
      const participantNames = (Array.isArray(play.participants) ? play.participants : [])
        .map(participant => String(participant?.athlete?.displayName || participant?.athlete?.fullName ||
          participant?.displayName || participant?.fullName || participant?.name || "").trim())
        .filter(Boolean);
      const text = play.text || "";
      const textMatch = text.match(/^(.{2,60}?)\s+(?:defensive rebound|offensive rebound|rebound|makes?|misses?|blocks?|steals?|turnovers?|fouls?|scores?|hits?|shoots?|sacks?|passes?|rushes?|kicks?|strikes out|goal|goalie)/i);
      const playerName = participantNames[0] || (textMatch?.[1].length <= 60 ? textMatch[1].trim() : "");
      return {
        id: String(play.id || play.sequenceNumber || ""),
        period: play.period?.displayValue || "",
        clock: play.clock?.displayValue || "",
        type: play.type?.text || "",
        text,
        playerName,
        participantNames,
        teamId: String(play.team?.id || play.teamId || ""),
        teamSide,
        awayScore: play.awayScore ?? null,
        homeScore: play.homeScore ?? null,
        scoring: Boolean(play.scoringPlay),
        shot: Boolean(play.shootingPlay),
        points: Number(play.scoreValue) || 0,
        x: located ? x : null,
        y: located ? y : null
      };
    })
    .filter(play => play.text);
  return {
    sport,
    sportTitle,
    eventId: event.id,
    date: competition?.date || event.date,
    status: statusLabel,
    state: statusType.state || "pre",
    resultConfirmed: statusType.state === "post" && statusType.completed === true &&
      /^(final|full time)\b/i.test(String(statusType.description || "").trim()),
    period: isSoccer ? Math.max(Number(status.period) || 0, ...(summary.keyEvents || []).filter(play => !play.shootout).map(play => Number(play.period?.number) || 0)) : status.period || 0,
    periodLabel: statusType.shortDetail || statusType.detail || "",
    clock: status.displayClock || "",
    drive: currentDrive ? {
      team: currentDrive.team?.displayName || "",
      description: currentDrive.description || "",
      start: currentDrive.start?.text || "",
      plays: currentDrive.offensivePlays || 0,
      yards: currentDrive.yards || 0
    } : null,
    situation: isBaseball && summary.situation ? {
      balls: summary.situation.balls ?? null,
      strikes: summary.situation.strikes ?? null,
      outs: summary.situation.outs ?? null,
      batterId: summary.situation.batter?.playerId
        ? String(summary.situation.batter.playerId)
        : "",
      pitcherId: summary.situation.pitcher?.playerId
        ? String(summary.situation.pitcher.playerId)
        : ""
    } : null,
    venue,
    teams,
    plays,
    ...(sport === "basketball_nba" ? { rotation: nbaRotationEvents(orderedPlays) } : {}),
    ...(sport === "americanfootball_nfl" ? { nflContext: nflGameContext(orderedPlays, teams, status.period, status.displayClock, summary.situation) } : {}),
    injuries: (summary.injuries || []).flatMap(group =>
      (group.injuries || []).map(injury => ({
        teamId: String(group.team?.id || ""),
        name: injury.athlete?.displayName || "",
        status: injury.status || injury.type?.description || "",
        reportedAt: injury.date || "",
        detail: injury.shortComment || injury.details?.detail || injury.details?.type || ""
      }))
    ).filter(injury => injury.name),
    updatedAt: new Date().toISOString()
  };
}

const apiCache = new Map();
const apiPending = new Map();
const cacheTtlMs = { sports: 10 * 60_000, odds: 60_000, props: 60_000, espn: 10_000 };

// Serves repeated identical upstream requests from memory to save API quota; simultaneous misses share one request.
async function cached(key, ttl, load) {
  const hit = apiCache.get(key);
  if (hit && hit.expires > Date.now()) return hit.value;
  if (apiPending.has(key)) return apiPending.get(key);
  const pending = Promise.resolve()
    .then(load)
    .then(value => {
      const now = Date.now();
      apiCache.set(key, { value, expires: now + (typeof ttl === "function" ? ttl(value, now) : ttl) });
      if (apiCache.size > 300) {
        for (const [name, entry] of apiCache) if (entry.expires < Date.now()) apiCache.delete(name);
      }
      return value;
    })
    .finally(() => {
      if (apiPending.get(key) === pending) apiPending.delete(key);
    });
  apiPending.set(key, pending);
  return pending;
}

function cachedValue(key) {
  const hit = apiCache.get(key);
  return hit && hit.expires > Date.now() ? hit.value : undefined;
}

const parlayLastGood = new Map();
const parlayStaleMs = 30 * 60_000;
// Sportsbooks only listed in the provider's second US region.
const us2Books = new Set(["espnbet", "hardrockbet", "ballybet"]);

function eventOddsTtlMs(entry, now = Date.now()) {
  const start = Date.parse(entry.data?.commence_time);
  const hasPrices = entry.data?.bookmakers?.some(book => book.markets?.some(market => market.outcomes?.length));
  // Empty markets retry promptly; pre-game caching must end when the game starts.
  const duration = hasPrices && start > entry.fetchedAt
    ? Math.min(propsTtlMs(start, entry.fetchedAt), 15 * 60_000, start - entry.fetchedAt)
    : Number.isFinite(start) && start <= entry.fetchedAt ? 30_000 : cacheTtlMs.props;
  const providerExpiry = Date.parse(entry.data?.oddsExpiresAt);
  return Math.max(0, Math.min(entry.fetchedAt + duration, Number.isFinite(providerExpiry) ? providerExpiry : Infinity) - now);
}

async function fetchEventOdds(endpoint, parameters, load) {
  load ||= oddsRequestFor(endpoint);
  endpoint = endpoint.replace(/\/+$/, "");
  const params = Object.fromEntries(Object.entries(parameters).sort(([a], [b]) => a.localeCompare(b))
    .map(([name, value]) => [name, ["markets", "regions", "bookmakers"].includes(name)
      ? [...new Set(String(value).split(",").map(part => part.trim()))].sort().join(",") : String(value)]));
  const prefix = `event-odds:${endpoint}:`;
  const key = prefix + JSON.stringify(params);
  const covers = candidate => {
    if (!candidate.startsWith(prefix)) return false;
    const source = JSON.parse(candidate.slice(prefix.length));
    if ([...new Set([...Object.keys(source), ...Object.keys(params)])]
      .some(name => name !== "markets" && source[name] !== params[name])) return false;
    return (params.markets || "").split(",").every(market => (source.markets || "").split(",").includes(market));
  };
  const select = entry => params.markets && Array.isArray(entry.data?.bookmakers) ? {
    ...entry,
    data: {
      ...entry.data,
      bookmakers: (entry.data.bookmakers || []).map(book => ({
        ...book, markets: (book.markets || []).filter(market => params.markets.split(",").includes(market.key))
      })).filter(book => book.markets.length)
    }
  } : entry;
  let fresh = null;
  const now = Date.now();
  for (const [candidate, hit] of apiCache) {
    if (hit.expires <= now || !covers(candidate)) continue;
    const entry = select(hit.value);
    if (eventOddsTtlMs(entry, now) > 0 && (!fresh || entry.fetchedAt > fresh.fetchedAt)) fresh = entry;
  }
  if (fresh) return fresh;
  // A parlay's in-flight multi-market request can also satisfy the props panel.
  for (const [candidate, pending] of apiPending) {
    if (covers(candidate)) return select(await pending);
  }
  return cached(key, eventOddsTtlMs, async () => {
    const data = await load(endpoint, params);
    const providerTime = Date.parse(data.providerFetchedAt);
    return { data, fetchedAt: Number.isFinite(providerTime) ? providerTime : Date.now() };
  });
}

async function parlayEventOdds(sport, event, book, premium, now, rankBy = "strength", sportMarkets = bestParlayMarkets[sport]) {
  const endpoint = `sports/${encodeURIComponent(sport)}/events/${encodeURIComponent(event.id)}/odds/`;
  const load = params => fetchEventOdds(endpoint, params);
  const withAlternates = markets => tennisSupport.isTennis(sport) ? markets.map(market => market === "match_winner" ? "h2h" : market)
    : ["lowest-line", "live-positive", "live-performance", "pregame-probability"].includes(rankBy)
    ? markets.flatMap(market => market === "moneyline" ? ["h2h"] : marketsWithoutAlternates.has(market) ? [market] : [market, alternateMarketKey(market)])
    : markets.map(market => market === "moneyline" ? "h2h" : market);
  const allMarkets = withAlternates(sportMarkets).join(",");
  const guestMarkets = withAlternates(sportMarkets.slice(0, 1)).join(",");
  const full = { regions, markets: allMarkets, oddsFormat: "decimal", includeLinks: "true" };
  let entry = await load(premium ? full : { ...full, markets: guestMarkets });
  if (us2Books.has(book) && !regions.split(",").map(region => region.trim()).includes("us2")) {
    const extra = await load({ bookmakers: book, markets: premium ? allMarkets : guestMarkets, oddsFormat: "decimal", includeLinks: "true" }).catch(() => null);
    const extraBooks = extra?.data?.bookmakers || [];
    if (extraBooks.length) {
      const known = new Set((entry.data?.bookmakers || []).map(item => item.key));
      entry = {
        data: { ...entry.data, bookmakers: [...(entry.data?.bookmakers || []), ...extraBooks.filter(item => !known.has(item.key))] },
        fetchedAt: Math.min(entry.fetchedAt, extra.fetchedAt)
      };
    }
  }
  return tennisSupport.isTennis(sport) ? { ...entry, data: tennisSupport.odds(entry.data) } : entry;
}

async function buildParlayResponse(sport, book, premium, { maxGames = parlayRules.maxGames, includeScore = false, sideFilter = "all", rankBy = "strength", gameFilter = "", smart = false, totals = true, period = "slate", timeZone = "UTC", stat = "", moneyline = "off" } = {}) {
  const liveOnly = ["live-positive", "live-performance"].includes(rankBy);
  const contextOnly = rankBy === "live-performance" && contextParlaySport(sport);
  const allowedMarkets = totals === "only" ? bestParlayMarkets[sport].filter(market => gameTotalMarkets.has(market))
    : totals ? bestParlayMarkets[sport] : bestParlayMarkets[sport].filter(market => !gameTotalMarkets.has(market));
  const canOfferMoneyline = !tennisSupport.isTennis(sport);
  const selectedMarkets = moneyline === "only" ? tennisSupport.isTennis(sport) ? ["match_winner"] : [] : allowedMarkets;
  const sportMarkets = stat ? (premium ? selectedMarkets : selectedMarkets.slice(0, 1)).filter(market => market === stat)
    : canOfferMoneyline && moneyline !== "off" ? [...selectedMarkets, "moneyline"] : selectedMarkets;
  const markets = premium ? sportMarkets : sportMarkets.slice(0, 1);
  if (!markets.length) return {
    sport, book, side: sideFilter, rankBy, ...(gameFilter ? { gameFilter } : {}), scope: "none", markets: [],
    games: 0, bookGames: 0, legs: [], alternates: [], injuryCheck: false, injuredSkipped: 0,
    pricesAt: "", generatedAt: new Date().toISOString(), limited: !premium, stale: false, live: null
  };
  const injuriesTask = tennisSupport.isTennis(sport) ? Promise.resolve(null)
    : cached(`parlay-injuries:${sport}`, 10 * 60_000, () => fetchPlayerInjuries(sport)).catch(() => null);
  const now = Date.now();
  const fetchedEvents = await fetchOddsApi(`sports/${encodeURIComponent(sport)}/events`, {});
  const events = period === "slate" ? fetchedEvents : filterParlayPeriod(fetchedEvents, now, period, timeZone);
  const price = async (list, mode = rankBy) => {
    const settled = await Promise.allSettled(list.map(event => parlayEventOdds(sport, event, book, premium, now, mode, sportMarkets)));
    const oddsByEvent = new Map();
    settled.forEach((outcome, index) => {
      if (outcome.status === "fulfilled" && outcome.value) oddsByEvent.set(list[index].id, outcome.value);
    });
    if (settled.length && !oddsByEvent.size) throw settled[0].reason;
    return oddsByEvent;
  };

  // Games past their listed start: ESPN says which are in progress, which haven't tipped off yet and which are over.
  const started = selectSlate(events, now, liveOnly ? events.length : maxGames).events.filter(event => event.live);
  const boxScores = await Promise.all(started.map(event =>
    cached(`parlay-live:${sport}:${event.id}`, 30_000, () => parlayLiveGame(sport, event)).catch(() => null)));
  const liveGames = new Map();
  const waiting = new Set();
  let unknown = 0;
  started.forEach((event, index) => {
    const game = boxScores[index];
    if (game?.state === "in") liveGames.set(event.id, game);
    else if (game?.state === "pre") waiting.add(event.id);
    else if (!game) unknown += 1;
  });
  const injuryReport = await injuriesTask;
  const injured = injuryReport ? injuredPlayers(injuryReport) : null;
  const respond = (scope, slateEvents, result, live, mode = rankBy) => ({
    sport,
    book,
    side: sideFilter,
    rankBy: mode,
    ...(contextOnly && mode !== "pregame-probability" ? { contextSports: [sport] } : {}),
    ...(gameFilter ? { gameFilter } : {}),
    scope,
    markets: sportMarkets,
    games: slateEvents.length,
    bookGames: result.bookGames,
    legs: result.legs,
    alternates: result.alternates || [],
    injuryCheck: Boolean(injured),
    injuredSkipped: result.injuredSkipped,
    pricesAt: result.pricesAt,
    generatedAt: new Date(now).toISOString(),
    limited: !premium,
    stale: false,
    live
  });

  // While games are on, the parlay comes from them alone, read against each player's live box score.
  let live = unknown ? { games: 0, bookGames: 0, legs: 0, checked: 0, skipped: {}, unknown } : null;
  let liveResult = null;
  const liveEvents = started.filter(event => liveGames.has(event.id));
  if (liveEvents.length && gameFilter !== "upcoming") {
    try {
      const liveOdds = await price(liveEvents);
      const competitionByPlayer = new Map();
      await Promise.all(liveEvents.map(async event => {
        const names = (liveGames.get(event.id)?.teams || []).flatMap(team => team.players || [])
          .map(player => player.name).filter(Boolean).slice(0, 100);
        if (!names.length) return;
        const evidence = await reviewCompetitionEvidence(sport, event, names, injuryReport, now);
        for (const [key, value] of evidence) competitionByPlayer.set(key, value);
      }));
      liveResult = buildBestParlay({
        events: liveEvents, oddsByEvent: liveOdds, book, markets, injured: injured || new Set(), injuryReport, sport, liveGames, competitionByPlayer,
        includeScore: includeScore || (!contextOnly && gameFilter === "both"), sideFilter, rankBy, smart
      });
    } catch (error) {
      console.error("Live best parlay failed:", error.message);
      if (liveOnly) throw error;
    }
    live = {
      games: liveEvents.length,
      bookGames: liveResult?.bookGames || 0,
      legs: liveResult?.legs.length || 0,
      checked: liveResult?.liveChecked || 0,
      skipped: liveResult?.liveSkipped || {},
      unknown
    };
    if (gameFilter !== "both" && gameFilter !== "upcoming" && liveResult && liveResult.legs.length >= parlayRules.minLiveLegs) return respond("live", liveEvents, liveResult, live);
  }
  const empty = { legs: [], alternates: [], bookGames: 0, injuredSkipped: 0, pricesAt: "" };
  if (gameFilter) {
    if (gameFilter === "live") return respond("live", liveEvents, liveResult || empty, live);
    const upcoming = events.filter(event => Date.parse(event?.commence_time) > now || waiting.has(event?.id));
    const slate = selectSlate(upcoming, now, maxGames, waiting, period !== "slate", timeZone);
    const upcomingResult = buildBestParlay({
      events: slate.events, oddsByEvent: await price(slate.events, "pregame-probability"), book, markets,
      injured: injured || new Set(), injuryReport, sport, includeScore: includeScore || gameFilter === "both", sideFilter, rankBy: "pregame-probability", smart
    });
    if (gameFilter === "upcoming") return respond(slate.scope, slate.events, upcomingResult, live, "pregame-probability");
    const combined = combineBestParlays([{ sport, ...(liveResult || empty) }, { sport, ...upcomingResult }]);
    const merged = { ...combined, bookGames: (liveResult?.bookGames || 0) + upcomingResult.bookGames,
      injuredSkipped: (liveResult?.injuredSkipped || 0) + upcomingResult.injuredSkipped,
      pricesAt: [liveResult?.pricesAt, upcomingResult.pricesAt].filter(Boolean).sort()[0] || "" };
    // Keep scores for the outer cross-sport merge; these are ranking heuristics, not probabilities.
    if (includeScore) for (const leg of [...merged.legs, ...merged.alternates]) leg._rank = leg.rankingScore ?? leg.probability;
    const hasLive = merged.legs.some(leg => leg.live);
    const hasUpcoming = merged.legs.some(leg => !leg.live);
    return respond(hasLive && hasUpcoming ? "mixed" : hasLive ? "live" : slate.scope,
      [...liveEvents, ...slate.events], merged, live, "mixed-performance");
  }
  // When no game is live, or the games on now can't fill a parlay, live-performance falls back to the upcoming player
  // props with the highest Player Props percentages.
  const mode = rankBy === "live-performance" ? "pregame-probability" : rankBy;
  const liveAnswer = () => respond("live", liveEvents, liveResult || { legs: [], alternates: [], bookGames: 0, injuredSkipped: 0, pricesAt: "" }, live);
  if (liveOnly && mode === rankBy) return liveAnswer();

  // Otherwise the upcoming games, including any running late, priced before tip-off.
  const upcoming = events.filter(event => Date.parse(event?.commence_time) > now || waiting.has(event?.id));
  const slate = selectSlate(upcoming, now, maxGames, waiting, period !== "slate", timeZone);
  // Pre-game picks only stand in for games that are on when they can fill a parlay themselves.
  const gamesOn = liveOnly && liveEvents.length > 0;
  let result = null;
  try {
    result = buildBestParlay({
      events: slate.events, oddsByEvent: await price(slate.events, mode), book, markets, injured: injured || new Set(), injuryReport, sport, includeScore, sideFilter, rankBy: mode
    });
  } catch (error) {
    if (gamesOn) return liveAnswer();
    if (!liveResult?.legs.length) throw error;
  }
  if (gamesOn && !(result?.legs.length >= parlayRules.minLiveLegs)) return liveAnswer();
  if (!result?.legs.length && liveResult?.legs.length) return respond("live", liveEvents, liveResult, live);
  const response = respond(slate.scope, slate.events, result, live, mode);
  // A cross-sport parlay can still pair this sport's lone live pick with another sport's.
  return gamesOn && liveResult?.legs.length ? { ...response, liveLegs: liveResult.legs } : response;
}

const easternDates = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" });

// ESPN files games under their US Eastern date; a late start can also sit under its UTC date.
async function parlayLiveGame(sport, event) {
  const start = new Date(event.commence_time);
  for (const date of new Set([easternDates.format(start), start.toISOString().slice(0, 10)])) {
    try {
      return await fetchLiveGame(sport, date, event.home_team, event.away_team);
    } catch (error) {
      if (!error.noGame) throw error;
    }
  }
  return null;
}

let competitionRequests = 0;
async function reviewCompetitionEvidence(sport, event, players, injuryReport, now) {
  const updated = Date.parse(injuryReport?.sourceUpdatedAt);
  const pregame = Date.parse(event?.commence_time) > now;
  if (!espnScoreboardSports[sport] || (!pregame &&
      (!Number.isFinite(updated) || updated > now + 60_000 || now - updated > 30 * 60_000))) return new Map();
  if (competitionRequests >= 4) {
    console.warn("Competition history unavailable: request limit reached.");
    return new Map();
  }
  competitionRequests += 1;
  const pending = loadCompetitionEvidence({
    sport, league: espnScoreboardSports[sport], event, players, now,
    fetchJson: (url, kind) => cached(`competition:${url}`,
      kind === "live" ? 30_000 : 10 * 60_000,
      () => requestEspnJson(new URL(url)))
  }).catch(error => {
    console.error("Competition history unavailable:", error.message);
    return new Map();
  }).finally(() => { competitionRequests -= 1; });
  let timer;
  try {
    return await Promise.race([pending, new Promise(resolve => {
      timer = setTimeout(() => {
        console.warn("Competition history unavailable: request timed out.");
        resolve(new Map());
      }, 8_000);
    })]);
  } finally {
    clearTimeout(timer);
  }
}

// Expert review of a tracked parlay (members only): each pick is re-read against the game, the box score and the
// book's current lines, and moved to the line it is most likely to hit. Picks that can't be read come back
// "unavailable" without failing the others.
const reviewLimits = new Map();

async function reviewParlay(request, userKey, address) {
  const sub = await getSubscription(userKey).catch(() => null);
  if (!sub || sub.status === "expired") throw httpError(403, "The expert review is for members.");
  if (isRateLimited(address)) throw httpError(429, "Too many requests. Please slow down and try again shortly.");
  const body = await readJsonBody(request, 8000);
  const book = String(body?.book || "");
  if (!parlayBooks.has(book)) throw httpError(400, "Choose a sportsbook first.");
  const legs = Array.isArray(body?.legs) ? body.legs : [];
  if (!legs.length || legs.length > parlayRules.maxLegs) throw httpError(400, `Send 1 to ${parlayRules.maxLegs} picks.`);
  const picks = legs.map(leg => ({
    sport: String(leg?.sport || ""), eventId: String(leg?.eventId || "").slice(0, 100), player: cleanText(leg?.player, 120).trim(),
    market: String(leg?.market || ""), side: String(leg?.side || "").toLowerCase(), line: Number(leg?.line)
  }));
  if (picks.some(pick => !pick.sport || !pick.market || !pick.eventId || !pick.player ||
      !["over", "under"].includes(pick.side) || !Number.isFinite(pick.line) || pick.line <= 0 || pick.line > 2000)) {
    throw httpError(400, "One of the picks can't be reviewed.");
  }
  const reviewable = pick => Boolean(bestParlayMarkets[pick.sport]?.includes(pick.market));
  if (!picks.some(reviewable)) throw httpError(400, "The expert review doesn't cover these markets yet.");
  const now = Date.now();
  let mine = reviewLimits.get(userKey);
  if (!mine || mine.reset < now) reviewLimits.set(userKey, mine = { count: 0, reset: now + 10 * 60_000 });
  if (mine.count >= 20) throw httpError(429, "That's a lot of reviews in a few minutes. Please try again shortly.");
  mine.count += 1;
  for (const [key, entry] of reviewLimits) if (entry.reset < now) reviewLimits.delete(key);

  const sports = [...new Set(picks.filter(reviewable).map(pick => pick.sport))];
  const slates = new Map(await Promise.all(sports.map(async sport => {
    const [events, injuryReport] = await Promise.all([
      fetchOddsApi(`sports/${encodeURIComponent(sport)}/events`, {}).catch(() => null),
      cached(`parlay-injuries:${sport}`, 10 * 60_000, () => fetchPlayerInjuries(sport)).catch(() => null)
    ]);
    return [sport, { events, injuryReport, injured: injuryReport ? injuredPlayers(injuryReport) : new Set() }];
  })));
  const competitionLookups = new Map();
  function competitionForReview(pick, event, slate) {
    const key = JSON.stringify([pick.sport, event.id]);
    if (!competitionLookups.has(key)) {
      const players = picks.filter(item => item.sport === pick.sport && item.eventId === pick.eventId).map(item => item.player);
      competitionLookups.set(key, reviewCompetitionEvidence(pick.sport, event, players, slate.injuryReport, now));
    }
    return competitionLookups.get(key);
  }
  let failed = 0;
  const results = await Promise.all(picks.map(async pick => {
    const echo = { sport: pick.sport, eventId: pick.eventId, player: pick.player, market: pick.market };
    const unavailable = text => ({ ...echo, status: "unavailable", side: pick.side, line: pick.line, target: Math.floor(pick.line) + 1,
      notes: [{ tone: "warn", text }] });
    if (!reviewable(pick)) return unavailable("The expert review doesn't cover this market yet");
    const slate = slates.get(pick.sport);
    if (!Array.isArray(slate.events)) {
      failed += 1;
      return unavailable("The game list couldn't be loaded");
    }
    const event = slate.events.find(item => String(item?.id) === pick.eventId);
    if (!event) return unavailable("This game is no longer listed at the sportsbooks");
    try {
      const started = Date.parse(event.commence_time) <= now;
      const [odds, game] = await Promise.all([
        parlayEventOdds(pick.sport, event, book, true, now, "live-performance"),
        started ? cached(`parlay-live:${pick.sport}:${event.id}`, 30_000, () => parlayLiveGame(pick.sport, event)).catch(() => null) : null
      ]);
      const pregameHistory = !started && ["basketball_nba", "basketball_wnba"].includes(pick.sport) && pick.market === "player_points";
      const competitionByPlayer = game?.state === "in" || pregameHistory
        ? await competitionForReview(pick, event, slate) : new Map();
      return { ...echo, ...reviewParlayLeg({ ...pick, book, odds, game, event, competitionByPlayer,
        start: event.commence_time, injured: slate.injured, now }) };
    } catch (error) {
      console.error("Parlay review failed:", error.message);
      failed += 1;
      return unavailable("Sportsbook prices for this game couldn't be loaded");
    }
  }));
  if (failed === picks.filter(reviewable).length) throw httpError(503, "Sportsbook prices are unavailable right now. Please try again shortly.");
  return { reviewedAt: new Date(now).toISOString(), book, legs: results };
}

async function bestParlayFor(sport, book, premium, options = {}) {
  const smart = options.smart === true;
  const gameFilter = options.gameFilter || "";
  const totals = options.totals === "only" ? "only" : options.totals !== false;
  const period = options.period || "slate";
  const timeZone = options.timeZone || "UTC";
  const stat = options.stat || "";
  const moneyline = options.moneyline || "off";
  const maxGames = Number.isInteger(options.maxGames) ? options.maxGames : parlayRules.maxGames;
  const includeScore = options.includeScore === true;
  const sideFilter = options.sideFilter === "over" || options.sideFilter === "under" ? options.sideFilter : "all";
  const rankBy = ["lowest-line", "live-positive", "live-performance"].includes(options.rankBy) ? options.rankBy : "strength";
  const extraKey = maxGames === parlayRules.maxGames && !includeScore && sideFilter === "all" && rankBy === "strength" ? "" : `|${maxGames}|${includeScore ? "ranked" : "plain"}|${sideFilter}|${rankBy}`;
  const dateKey = period === "slate" ? "" : `|${period}:${timeZone}:${new Intl.DateTimeFormat("en-CA", { timeZone }).format(Date.now())}`;
  const key = `best-parlay:${sport}|${book}|${premium ? "full" : "guest"}${extraKey}${smart ? "|smart" : ""}${gameFilter ? `|games:${gameFilter}` : ""}${totals === "only" ? "|totals-only" : totals ? "" : "|props-only"}${dateKey}${stat ? `|stat:${stat}` : ""}${moneyline === "off" ? "" : `|moneyline:${moneyline}`}`;
  const lastGood = () => {
    if (gameFilter || ["live-positive", "live-performance"].includes(rankBy)) return null;
    const saved = parlayLastGood.get(key);
    // A live parlay's clock and score age quickly, so it is only reused for a few minutes.
    const maxAge = saved?.scope === "live" ? 5 * 60_000 : parlayStaleMs;
    return saved && Date.now() - Date.parse(saved.generatedAt) < maxAge ? { ...saved, stale: true } : null;
  };
  const fresh = cachedValue(key);
  if (fresh) return fresh;
  try {
    const value = await cached(key, rankBy === "live-performance" && gameFilter !== "upcoming" ? 30_000 : 60_000, () => buildParlayResponse(sport, book, premium, { maxGames, includeScore, sideFilter, rankBy, gameFilter, smart, totals, period, timeZone, stat, moneyline }));
    parlayLastGood.set(key, value);
    return value;
  } catch (error) {
    console.error("Best parlay failed:", error.message);
    const saved = lastGood();
    if (saved) return saved;
    const failure = new Error("We couldn't build a parlay right now. Please try again in a minute.");
    failure.status = 503;
    throw failure;
  }
}

async function bestParlayForAllSports(book, premium, sideFilter = "all", rankBy = "strength", selectedSports = Object.keys(bestParlayMarkets), gameFilter = "", smart = false, totals = true, period = "slate", timeZone = "UTC", stat = "", moneyline = "off") {
  const sports = Object.keys(bestParlayMarkets).filter(sport => selectedSports.includes(sport));
  const scope = sports.length === Object.keys(bestParlayMarkets).length ? "all" : [...sports].sort().join(",");
  const dateKey = period === "slate" ? "" : `|${period}:${timeZone}:${new Intl.DateTimeFormat("en-CA", { timeZone }).format(Date.now())}`;
  const key = `best-parlay:${scope}|${book}|${premium ? "full" : "guest"}|${sideFilter}|${rankBy}${smart ? "|smart" : ""}${gameFilter ? `|games:${gameFilter}` : ""}${totals === "only" ? "|totals-only" : totals ? "" : "|props-only"}${dateKey}${stat ? `|stat:${stat}` : ""}${moneyline === "off" ? "" : `|moneyline:${moneyline}`}`;
  const lastGood = () => {
    if (gameFilter || ["live-positive", "live-performance"].includes(rankBy)) return null;
    const saved = parlayLastGood.get(key);
    return saved && Date.now() - Date.parse(saved.generatedAt) < parlayStaleMs ? { ...saved, stale: true } : null;
  };
  const fresh = cachedValue(key);
  if (fresh) return fresh;
  try {
    const results = [];
    const unavailable = [];
    for (const sport of sports) {
      try {
        results.push(await bestParlayFor(sport, book, premium, { maxGames: 2, includeScore: true, sideFilter, rankBy, gameFilter, smart, totals, period, timeZone, stat, moneyline }));
      } catch (error) {
        unavailable.push(sport);
        console.error(`All-sports parlay skipped ${sport}:`, error.message);
      }
    }
    if (!results.length) throw new Error("Cross-sport player props are temporarily unavailable.");

    // Live picks lead whenever, across the selected sports, they can fill a parlay; otherwise the pre-game picks do.
    // A sport whose lone live pick fell back to pre-game picks still lends it to a cross-sport live parlay.
    const pregameParts = results.filter(result => result.rankBy === "pregame-probability");
    const mainParts = results.flatMap(result => result.rankBy !== "pregame-probability" ? [result]
      : result.liveLegs?.length ? [{ ...result, scope: "live", games: result.live?.games || 0, bookGames: result.live?.bookGames || 0, legs: result.liveLegs, alternates: [] }] : []);
    const mainMerged = combineBestParlays(mainParts);
    const pregameMerged = combineBestParlays(pregameParts);
    const pregame = pregameParts.length > 0 && (!mainParts.length ||
      mainMerged.legs.length < parlayRules.minLiveLegs && pregameMerged.legs.length >= parlayRules.minLiveLegs);
    const ranked = gameFilter ? results : pregame ? pregameParts : mainParts;
    const contextSports = results.flatMap(result => result.contextSports || []);
    const mode = gameFilter === "both" ? "mixed-performance"
      : gameFilter === "upcoming" || pregame ? "pregame-probability" : rankBy;
    const merged = gameFilter ? combineBestParlays(results) : pregame ? pregameMerged : mainMerged;
    const liveResults = results.map(result => result.live).filter(Boolean);
    const live = liveResults.length ? {
      games: liveResults.reduce((sum, item) => sum + (item.games || 0), 0),
      bookGames: liveResults.reduce((sum, item) => sum + (item.bookGames || 0), 0),
      legs: merged.legs.filter(leg => leg.live).length,
      checked: liveResults.reduce((sum, item) => sum + (item.checked || 0), 0),
      skipped: liveResults.reduce((all, item) => {
        for (const [reason, count] of Object.entries(item.skipped || {})) all[reason] = (all[reason] || 0) + count;
        return all;
      }, {}),
      unknown: liveResults.reduce((sum, item) => sum + (item.unknown || 0), 0)
    } : null;
    const liveLegs = merged.legs.filter(leg => leg.live).length;
    const value = {
      sport: scope,
      book,
      side: sideFilter,
      rankBy: mode,
      contextSports,
      ...(gameFilter ? { gameFilter } : {}),
      scope: gameFilter !== "upcoming" && ["live-positive", "live-performance"].includes(mode) ? "live" : liveLegs === merged.legs.length && liveLegs ? "live" : liveLegs ? "mixed" : ranked.some(result => result.scope === "next") ? "next" : "soon",
      markets: [...new Set(ranked.flatMap(result => result.markets || []))],
      games: ranked.reduce((sum, result) => sum + (result.games || 0), 0),
      bookGames: ranked.reduce((sum, result) => sum + (result.bookGames || 0), 0),
      legs: merged.legs,
      alternates: merged.alternates,
      injuryCheck: unavailable.length === 0 && ranked.every(result => result.injuryCheck),
      injuredSkipped: ranked.reduce((sum, result) => sum + (result.injuredSkipped || 0), 0),
      pricesAt: ranked.map(result => result.pricesAt).filter(Boolean).sort()[0] || "",
      generatedAt: new Date().toISOString(),
      limited: !premium,
      live,
      sportsIncluded: ranked.map(result => result.sport),
      sportsUnavailable: unavailable
    };
    const saved = await cached(key, rankBy === "live-performance" && gameFilter !== "upcoming" ? 30_000 : 60_000, async () => value);
    parlayLastGood.set(key, saved);
    return saved;
  } catch (error) {
    console.error("All-sports parlay failed:", error.message);
    const saved = lastGood();
    if (saved) return saved;
    const failure = new Error("We couldn't build cross-sport picks right now. Please try again in a minute.");
    failure.status = 503;
    throw failure;
  }
}

async function parlayForAlerts(settings) {
  if (parlayAlerts.suggestionAlertsPaused || parlayAlerts.suggestionsPaused) return null;
  const available = Object.keys(bestParlayMarkets);
  const sports = Array.isArray(settings.parlaySports) ? available.filter(sport => settings.parlaySports.includes(sport) ||
    settings.parlaySports.includes("tennis") && tennisSupport.isTennis(sport))
    : available.includes(settings.parlaySport) ? [settings.parlaySport] : available;
  const book = settings.parlayBook;
  if (!parlayBooks.has(book) || !sports.length) return null;
  const sideFilter = ["all", "over", "under"].includes(settings.parlaySide) ? settings.parlaySide : "all";
  const gameFilter = ["live", "upcoming", "both"].includes(settings.parlayGames) ? settings.parlayGames : "live";
  const smart = parlayAlerts.strategy(settings) === "smart";
  const totals = settings.parlayTotals === "only" ? "only" : settings.parlayTotals !== false;
  const period = ["today", "week"].includes(settings.parlayPeriod) ? settings.parlayPeriod : "slate";
  const timeZone = settings.parlayTimeZone || "UTC";
  const stat = totals === "only" ? "" : settings.parlayStat || "";
  if (stat && (gameTotalMarkets.has(stat) || !parlayAlerts.tennisMarkets.includes(stat) &&
      !Object.values(bestParlayMarkets).some(markets => markets.includes(stat)))) {
    throw new Error("Invalid saved parlay stat selection.");
  }
  const result = sports.length === 1
    ? await bestParlayFor(sports[0], book, true, { sideFilter, rankBy: "live-performance", gameFilter, smart, totals, period, timeZone, stat })
    : await bestParlayForAllSports(book, true, sideFilter, "live-performance", sports, gameFilter, smart, totals, period, timeZone, stat);
  return smart ? smartTicket(result) : result;
}

async function mapConcurrent(items, limit, callback) {
  const results = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await callback(items[index]);
    }
  }));
  return results;
}

const livePickQuotaExceeded = error => /\bquota\b|usage limit|credits? (?:have been|are|is) (?:exhausted|depleted)/i.test(String(error?.message || ""));

async function livePickAlertMarkets() {
  const markets = Object.fromEntries(Object.entries(bestParlayMarkets)
    .filter(([sport]) => !tennisSupport.isTennis(sport))
    .map(([sport, items]) => [sport, items.filter(market => market !== "match_winner")]));
  for (const [sport, league] of Object.entries(soccerSupport.leagues)) {
    if (!league.props) markets[sport] = ["totals", "team_totals"];
  }
  try {
    const sports = await fetchOddsApi("sports/");
    if (!Array.isArray(sports)) throw new Error("The odds provider returned an invalid sport list.");
    for (const sport of sports) {
      if (sport.active && tennisSupport.isTennis(sport.key)) markets[sport.key] = ["totals"];
    }
    return { markets, unavailable: [], quotaExceeded: false };
  } catch (error) {
    console.error("Live pick tennis discovery failed:", error.message);
    return { markets, unavailable: ["tennis discovery"], quotaExceeded: livePickQuotaExceeded(error) };
  }
}

async function livePickAlertsForSport(sport, book, onlyEvent = "", markets = bestParlayMarkets[sport]?.filter(market => market !== "match_winner")) {
  const key = `live-pick-alerts:${sport}:${book}:${onlyEvent}`;
  return cached(key, 15_000, async () => {
    const now = Date.now();
    const events = await fetchOddsApi(`sports/${encodeURIComponent(sport)}/events`, {});
    if (!Array.isArray(events)) throw new Error("The odds provider returned an invalid game list.");
    const started = events.filter(event => {
      const start = Date.parse(event?.commence_time);
      return event?.id && (!onlyEvent || String(event.id) === onlyEvent) &&
        Number.isFinite(start) && start <= now;
    });
    const results = await mapConcurrent(started, 4, async event => {
      try {
        if (!event.home_team || !event.away_team) throw new Error("The game has no complete team names.");
        const game = await cached(`live-alert-game:${sport}:${event.id}`, 15_000, () => parlayLiveGame(sport, event));
        if (!game || !["pre", "in", "post"].includes(game.state)) throw new Error("The game state could not be verified.");
        if (game.state !== "in") return { alerts: [] };
        const endpoint = `sports/${encodeURIComponent(sport)}/events/${encodeURIComponent(event.id)}/odds/`;
        const names = markets.flatMap(market => marketsWithoutAlternates.has(market)
          ? [market] : [market, alternateMarketKey(market)]);
        const params = { bookmakers: book, markets: names.join(","), oddsFormat: "decimal", includeLinks: "true" };
        const odds = await fetchEventOdds(endpoint, params, async (path, query) => {
          const data = await oddsRequestFor(path)(path, query);
          if (!Array.isArray(data?.bookmakers)) throw new Error("The odds provider returned an invalid quote.");
          return data;
        });
        if (!Array.isArray(odds.data?.bookmakers)) throw new Error("The odds provider returned an invalid quote.");
        return { alerts: livePickAlerts({ sport, event: { ...event, live: true }, game, odds, book, markets, now: Date.now() }) };
      } catch (error) {
        console.error(`Live pick alert data failed for ${sport} event ${event.id}:`, error.message);
        return { alerts: [], unavailable: true, quotaExceeded: livePickQuotaExceeded(error) };
      }
    });
    return {
      alerts: results.flatMap(result => result.alerts),
      unavailable: results.some(result => result.unavailable),
      quotaExceeded: results.some(result => result.quotaExceeded)
    };
  });
}

async function livePickAlertsForBook(book) {
  const { markets, unavailable, quotaExceeded } = await livePickAlertMarkets();
  const sports = Object.keys(markets);
  const results = await mapConcurrent(sports, 3, async sport => {
    try {
      return { sport, ...(await livePickAlertsForSport(sport, book, "", markets[sport])) };
    } catch (error) {
      console.error(`Live pick alert scan failed for ${sport}:`, error.message);
      return { sport, alerts: [], unavailable: true, quotaExceeded: livePickQuotaExceeded(error) };
    }
  });
  return {
    alerts: results.flatMap(result => result.alerts),
    unavailable: [...unavailable, ...results.filter(result => result.unavailable).map(result => result.sport)],
    quotaExceeded: quotaExceeded || results.some(result => result.quotaExceeded),
    coverage: markets,
    checkedAt: new Date().toISOString()
  };
}

const rateWindowMs = 60_000;
const rateLimit = 240;
const rateBuckets = new Map();
const internalToken = randomBytes(16).toString("hex");

function isRateLimited(address) {
  const now = Date.now();
  const bucket = rateBuckets.get(address);
  if (!bucket || bucket.reset < now) {
    rateBuckets.set(address, { count: 1, reset: now + rateWindowMs });
    return false;
  }
  bucket.count += 1;
  return bucket.count > rateLimit;
}

setInterval(() => {
  const now = Date.now();
  for (const [address, bucket] of rateBuckets) if (bucket.reset < now) rateBuckets.delete(address);
}, rateWindowMs).unref();

let previewCache = null;
let previewPropsCache = null;
const guestPropPlayers = 5;
const securityHeaders = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "SAMEORIGIN",
  "Referrer-Policy": "no-referrer",
  "Permissions-Policy": "geolocation=(), camera=(), microphone=()",
  "Content-Security-Policy": [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: https:",
    "connect-src 'self'",
    "media-src 'self'",
    "worker-src 'self'",
    "manifest-src 'self'",
    "frame-ancestors 'self'",
    "base-uri 'none'",
    "form-action 'self'"
  ].join("; ")
};
// The live site is served over HTTPS only; browsers ignore this header on plain-HTTP local runs.
if (process.env.NODE_ENV === "production") securityHeaders["Strict-Transport-Security"] = "max-age=31536000";

// Only the login page may load the Firebase sign-in scripts and talk to Google's auth services.
function loginPolicy() {
  const config = firebaseWebConfig();
  const frame = ["https://accounts.google.com", config?.authDomain ? `https://${config.authDomain}` : ""].filter(Boolean).join(" ");
  return securityHeaders["Content-Security-Policy"]
    .replace("script-src 'self' 'unsafe-inline'", "script-src 'self' 'unsafe-inline' https://www.gstatic.com https://apis.google.com")
    .replace("connect-src 'self'", "connect-src 'self' https://identitytoolkit.googleapis.com https://securetoken.googleapis.com https://www.googleapis.com")
    .replace("media-src 'self'", `media-src 'self'; frame-src ${frame}`);
}

const appIcon = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128"><rect width="128" height="128" fill="#0c1713"/><circle cx="64" cy="64" r="43" fill="none" stroke="#f4efdc" stroke-width="3.5"/><path d="M64 21c-12 14-17 30-15 47 1 12 7 23 16 34M30 43c18-4 36 2 50 17M98 39c-16 2-31 10-42 23" fill="none" stroke="#f4efdc" stroke-width="3" stroke-linecap="round"/><path d="M25 67h15l14 14 31-32" fill="none" stroke="#a9ec24" stroke-width="12" stroke-linecap="round" stroke-linejoin="round"/><path d="m81 36 22-6-6 22-3-10-10-3z" fill="#a9ec24"/></svg>`;
const webManifest = JSON.stringify({
  name: "WiselyBet Market Board",
  short_name: "WiselyBet",
  start_url: "/",
  display: "standalone",
  background_color: "#12150f",
  theme_color: "#12150f",
  icons: [
    { src: "/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any maskable" },
    { src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any maskable" },
    { src: "/icon.svg", sizes: "any", type: "image/svg+xml" }
  ]
});
const serviceWorker = `const shell = "courtside-shell-v5";
self.addEventListener("push", event => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch (error) { data = { body: event.data && event.data.text() }; }
  event.waitUntil(self.registration.showNotification(data.title || "WiselyBet", {
    body: data.body || "", tag: data.tag, icon: "/icon-192.png", badge: "/icon-192.png", data: { url: data.url || "/" }, renotify: Boolean(data.tag), silent: Boolean(data.silent)
  }));
});
self.addEventListener("notificationclick", event => {
  event.notification.close();
  const target = (event.notification.data && event.notification.data.url) || "/";
  event.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then(list => {
    for (const client of list) if ("focus" in client) {
      if (target === "/#best-parlay" || target.startsWith("/?parlayAlert=")) {
        if ("navigate" in client) return client.navigate(target).then(page => page ? page.focus() : self.clients.openWindow(target));
        continue;
      }
      return client.focus();
    }
    return self.clients.openWindow(target);
  }));
});
self.addEventListener("install", event => { self.skipWaiting(); });
self.addEventListener("activate", event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(key => key !== shell).map(key => caches.delete(key)))).then(() => self.clients.claim()));
});
self.addEventListener("fetch", event => {
  const url = new URL(event.request.url);
  if (event.request.method !== "GET" || url.origin !== location.origin || url.pathname.startsWith("/api/") || url.pathname === "/admin") return;
  event.respondWith(fetch(event.request).then(response => {
    if (response.ok && !response.redirected) { const copy = response.clone(); caches.open(shell).then(cache => cache.put(event.request, copy)); }
    return response;
  }).catch(() => caches.match(event.request).then(match => match || new Response("Offline", { status: 503 }))));
});`;

function sendStatic(response, type, body) {
  response.writeHead(200, { "Content-Type": type, "Cache-Control": "no-cache" });
  response.end(body);
}

// Public pages anyone can read without an account.
const publicPages = { "/terms": "terms.html", "/privacy": "privacy.html", "/responsible-gaming": "responsible-gaming.html" };
const robotsTxt = "User-agent: *\nDisallow: /api/\nDisallow: /game\nDisallow: /subscribe\n";

// Pages show a support email only when SUPPORT_EMAIL is set; otherwise they point to the in-app feedback form.
function supportContact() {
  const email = String(process.env.SUPPORT_EMAIL || "").trim();
  if (/^[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']+$/.test(email)) return `<a href="mailto:${escapeHtml(email)}">${escapeHtml(email)}</a>`;
  return "<strong>Send feedback</strong> in the app (Settings → Help &amp; legal)";
}

async function sendPage(response, status, file) {
  const liveBilling = stripeBillingMode === "live";
  const replacements = {
    "%SUPPORT_CONTACT%": supportContact(),
    "%BILLING_TERMS%": liveBilling
      ? "New accounts receive a seven-day free trial without a card. After the trial, subscriptions are $9.99 per month or $79.99 per year and renew automatically until cancelled. Stripe collects payment details and displays the price before purchase. Cancel in Manage billing to stop renewal at the end of the current billing period. Access continues during Stripe payment retries. Deleting your account cancels a subscription immediately. Existing demo access is honored until it expires."
      : "New accounts include a free trial. When it ends, a plan is needed to keep using the full board. Payments are not connected yet: choosing a plan currently activates it for the plan period without any charge, and no card details are collected. If paid plans are introduced, the price, billing period and cancellation terms will be shown before you pay, and these terms will be updated first.",
    "%BILLING_PRIVACY%": liveBilling
      ? "Stripe collects and processes payment details. WiselyBet stores billing identifiers and subscription status, but not full card details. We do not ask for or knowingly keep sensitive information such as health or religion."
      : "We do not collect payment details: payments are not connected yet. We do not ask for or knowingly keep sensitive information such as health, religion or financial account details.",
    "%BILLING_PROVIDER%": liveBilling ? "<li><strong>Stripe</strong>: checkout, payment processing, subscriptions and billing management.</li>" : "",
    "%BILLING_RETENTION%": liveBilling
      ? "Account and saved data are deleted when you delete your account. A minimal account deletion marker is retained to prevent late requests from recreating the account; Stripe may retain billing records under its own legal obligations."
      : "Account data, saved app data, plan details and phone alert subscriptions: until you delete your account. Deleting it removes them from our database straight away."
  };
  let html = await readFile(join(directory, file), "utf8");
  for (const [placeholder, value] of Object.entries(replacements)) html = html.replaceAll(placeholder, value);
  response.writeHead(status, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": status === 200 ? "no-cache" : "no-store" });
  response.end(html);
}

function httpError(status, message) {
  return Object.assign(new Error(message), { status });
}

// Parlay recap email. The recipient comes only from the server environment, never from the request.
const mailConfig = {
  host: process.env.SMTP_HOST || "smtp.gmail.com",
  port: Number(process.env.SMTP_PORT || 465),
  user: process.env.SMTP_USER || "",
  pass: process.env.SMTP_PASS || "",
  to: process.env.MAIL_TO || "salifwane1996@hotmail.com",
  dryRun: process.env.MAIL_DRY_RUN === "1"
};
const emailLimit = { count: 0, reset: 0, max: 20 };
let mailTransport = null;

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char]));
}

function cleanText(value, max) {
  return String(value ?? "").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").slice(0, max);
}

// Accepts only a small structured recap and builds both the text and HTML bodies itself.
function buildRecapEmail(payload) {
  const subject = cleanText(payload?.subject, 150).replace(/[\r\n]+/g, " ") || "WiselyBet parlay recap";
  const won = payload?.tone === "hype";
  const intro = cleanText(payload?.intro, 600);
  const sections = (Array.isArray(payload?.sections) ? payload.sections : []).slice(0, 20).map(section => ({
    heading: cleanText(section?.heading, 160),
    items: (Array.isArray(section?.items) ? section.items : []).slice(0, 20).map(item => cleanText(item, 500))
  }));
  const text = [
    subject,
    "",
    intro,
    ...sections.flatMap(section => ["", section.heading, ...section.items.map(item => `- ${item}`)]),
    "",
    "Informational only. Not betting advice. Gambling involves risk — only wager what you can afford to lose. Need help? Call 1-800-GAMBLER."
  ].join("\n");
  const accent = won ? "#2e9e5b" : "#d64545";
  const html = `<div style="font-family:Segoe UI,Arial,sans-serif;max-width:560px;margin:0 auto;color:#1b2418">
<div style="background:${accent};color:#fff;padding:16px 20px;border-radius:12px 12px 0 0"><div style="font-size:12px;letter-spacing:.08em">WISELYBET</div><h1 style="margin:4px 0 0;font-size:20px">${escapeHtml(subject)}</h1></div>
<div style="border:1px solid #dfe5d6;border-top:0;padding:16px 20px;border-radius:0 0 12px 12px">
<p style="margin:0 0 12px;line-height:1.5">${escapeHtml(intro)}</p>
${sections.map(section => `<h2 style="font-size:14px;margin:16px 0 6px;color:${accent}">${escapeHtml(section.heading)}</h2><ul style="margin:0;padding-left:18px;line-height:1.5">${section.items.map(item => `<li>${escapeHtml(item)}</li>`).join("")}</ul>`).join("")}
<p style="margin:18px 0 0;padding-top:12px;border-top:1px solid #dfe5d6;font-size:11px;color:#5b6658">Informational only. Not betting advice. Gambling involves risk — only wager what you can afford to lose. Need help? Call 1-800-GAMBLER or visit ncpgambling.org.</p>
</div></div>`;
  return { subject, text, html };
}

async function readRawBody(request, limit) {
  let size = 0;
  const chunks = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size > limit) {
      const error = new Error("Request too large.");
      error.status = 413;
      throw error;
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function readJsonBody(request, limit = 20_000) {
  const body = await readRawBody(request, limit);
  try {
    return JSON.parse(body.toString("utf8"));
  } catch {
    const error = new Error("Invalid JSON.");
    error.status = 400;
    throw error;
  }
}

async function handleSendEmail(request, response) {
  const origin = request.headers.origin;
  if (origin && origin !== `http://${request.headers.host}` && origin !== `https://${request.headers.host}`) {
    return sendJson(response, 403, { error: "Cross-origin requests are not allowed." });
  }
  if (!mailReady()) {
    return sendJson(response, 503, { error: "Email is not set up on the server (set SMTP_USER and SMTP_PASS, or enable Firebase)." });
  }
  const now = Date.now();
  if (now > emailLimit.reset) Object.assign(emailLimit, { count: 0, reset: now + 3_600_000 });
  if (emailLimit.count >= emailLimit.max) return sendJson(response, 429, { error: "Email limit reached. Try again later." });
  const message = buildRecapEmail(await readJsonBody(request));
  emailLimit.count += 1;
  if (mailConfig.dryRun) return sendJson(response, 200, { ok: true, dryRun: true, to: mailConfig.to, ...message });
  return sendJson(response, 200, await deliverMail(message));
}

function mailReady() {
  return mailConfig.dryRun || Boolean(mailConfig.user && mailConfig.pass) || firebaseEnabled;
}

// Sends an email to the site owner (MAIL_TO) by SMTP, or through the Firebase mail queue when SMTP is not set up.
async function deliverMail(message) {
  if (!(mailConfig.user && mailConfig.pass)) {
    try {
      await queueEmail(mailConfig.to, message);
    } catch (caught) {
      console.error("Email queue failed:", caught.message);
      throw httpError(502, "The email could not be queued.");
    }
    return { ok: true, queued: true };
  }
  if (!mailTransport) {
    const { default: nodemailer } = await import("nodemailer");
    mailTransport = nodemailer.createTransport({
      host: mailConfig.host,
      port: mailConfig.port,
      secure: mailConfig.port === 465,
      auth: { user: mailConfig.user, pass: mailConfig.pass }
    });
  }
  try {
    await mailTransport.sendMail({ from: `"WiselyBet" <${mailConfig.user}>`, to: mailConfig.to, ...message });
  } catch (caught) {
    console.error("Email failed:", caught.message);
    throw httpError(502, "The email could not be sent. Check the SMTP settings on the server.");
  }
  return { ok: true };
}

// Feedback from signed-in users is emailed to the site owner, with the sender as the reply-to address.
const feedbackTopics = { idea: "Idea or request", bug: "Something isn't working", data: "Odds or stats look wrong", account: "Account or plan", other: "Other" };
const feedbackLimits = new Map();
const feedbackTotal = { count: 0, reset: 0, max: 40 };
const adminActionLimits = new Map();
const reportActionLimits = new Map();
const chatLimits = new Map();
const chatTotal = { count: 0, reset: 0 };
function limitChat(uid) {
  const now = Date.now();
  for (const [key, entry] of chatLimits) if (entry.reset <= now) chatLimits.delete(key);
  if (chatTotal.reset <= now) Object.assign(chatTotal, { count: 0, reset: now + 60_000 });
  let entry = chatLimits.get(uid);
  if (!entry) chatLimits.set(uid, entry = { count: 0, reset: now + 60_000 });
  if (entry.count >= 10 || chatTotal.count >= 100) return true;
  entry.count++; chatTotal.count++;
  return false;
}
function limitReportActions(uid) {
  const now = Date.now();
  for (const [key, entry] of reportActionLimits) if (entry.reset <= now) reportActionLimits.delete(key);
  let entry = reportActionLimits.get(uid);
  if (!entry) reportActionLimits.set(uid, entry = { count: 0, reset: now + 60_000 });
  return ++entry.count > 30;
}
function limitAdminActions(uid) {
  const now = Date.now();
  for (const [key, entry] of adminActionLimits) if (entry.reset <= now) adminActionLimits.delete(key);
  let entry = adminActionLimits.get(uid);
  if (!entry) adminActionLimits.set(uid, entry = { count: 0, reset: now + 60_000 });
  entry.count += 1;
  return entry.count > 30;
}

async function handleFeedback(request, response, userKey) {
  if (!mailReady()) throw httpError(503, "Feedback can't be sent right now. Please try again later.");
  const body = await readJsonBody(request, 8000);
  const topic = Object.hasOwn(feedbackTopics, body?.topic) ? body.topic : "other";
  const text = cleanText(body?.message, 2000).trim();
  if (text.length < 10) throw httpError(400, "Please describe your feedback in a few more words.");
  const now = Date.now();
  if (now > feedbackTotal.reset) Object.assign(feedbackTotal, { count: 0, reset: now + 3_600_000 });
  let mine = feedbackLimits.get(userKey);
  if (!mine || mine.reset < now) feedbackLimits.set(userKey, mine = { count: 0, reset: now + 3_600_000 });
  if (mine.count >= 5 || feedbackTotal.count >= feedbackTotal.max) throw httpError(429, "Thanks! We've received a lot of feedback this hour. Please try again later.");
  mine.count += 1;
  feedbackTotal.count += 1;

  const name = cleanText(displayName(userKey), 200).replace(/[\r\n]+/g, " ") || "Signed-in user";
  const replyTo = /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]+$/.test(name) ? name : undefined;
  const sub = await getSubscription(userKey).catch(() => null);
  const details = body?.details && typeof body.details === "object" ? body.details : null;
  const facts = [
    ["Topic", feedbackTopics[topic]],
    ["From", name],
    ["Account", userKey],
    ["Plan", !sub ? "unknown" : sub.status === "active" ? `${sub.plan || "paid"} (active)` : sub.status === "trial" ? "Free trial" : "Expired"],
    ["App version", (process.env.RENDER_GIT_COMMIT || "local").slice(0, 7)],
    ...(details ? [
      ["Page", cleanText(details.page, 200)],
      ["Screen", cleanText(details.screen, 40)],
      ["Theme", cleanText(details.theme, 20)],
      ["Time zone", cleanText(details.timeZone, 60)],
      ["Browser", cleanText(request.headers["user-agent"], 300)]
    ] : [])
  ].filter(([, value]) => value);
  const subject = `WiselyBet feedback: ${feedbackTopics[topic]}`;
  const message = {
    subject,
    replyTo,
    text: [...facts.map(([label, value]) => `${label}: ${value}`), "", text].join("\n"),
    html: `<div style="font-family:Segoe UI,Arial,sans-serif;max-width:560px;margin:0 auto;color:#1b2418">
<h1 style="font-size:18px;margin:0 0 12px">${escapeHtml(subject)}</h1>
<table style="border-collapse:collapse;font-size:13px;margin-bottom:14px">${facts.map(([label, value]) => `<tr><td style="padding:2px 12px 2px 0;color:#5b6658">${escapeHtml(label)}</td><td style="padding:2px 0">${escapeHtml(value)}</td></tr>`).join("")}</table>
<div style="white-space:pre-wrap;line-height:1.5;border-left:3px solid #a9ec24;padding:8px 12px;background:#f6f8f2">${escapeHtml(text)}</div>
</div>`
  };
  if (adminEnabled()) await (await adminService()).saveSupport(userKey, topic, text);
  if (mailConfig.dryRun) return sendJson(response, 200, { ok: true, dryRun: true, ...message });
  try {
    return sendJson(response, 200, await deliverMail(message));
  } catch (error) {
    if (!adminEnabled()) throw error;
    console.error("Feedback was saved, but email notification failed:", error.message);
    return sendJson(response, 200, { ok: true, saved: true, emailWarning: "Your request was saved, but the email notification could not be sent." });
  }
}

// Script errors from visitors' browsers go to the server log (without personal data) so problems surface quickly.
const clientErrors = { count: 0, reset: 0, max: 60, seen: new Map() };
const trafficLimit = { count: 0, reset: 0 };
const withoutQuery = value => cleanText(value, 1500).replace(/[?#][^\s)'"]*/g, "");

async function handleClientError(request) {
  const body = await readJsonBody(request, 4000);
  const now = Date.now();
  if (now > clientErrors.reset) Object.assign(clientErrors, { count: 0, reset: now + 60_000 });
  for (const [key, at] of clientErrors.seen) if (now - at > 600_000) clientErrors.seen.delete(key);
  const report = {
    kind: body?.kind === "rejection" ? "rejection" : "error",
    message: cleanText(body?.message, 300).replace(/\s+/g, " ").trim(),
    source: withoutQuery(body?.source).slice(0, 200),
    line: Number.isInteger(body?.line) ? body.line : undefined,
    column: Number.isInteger(body?.column) ? body.column : undefined,
    page: withoutQuery(body?.page).slice(0, 120),
    stack: withoutQuery(body?.stack).slice(0, 1200) || undefined,
    version: (process.env.RENDER_GIT_COMMIT || "local").slice(0, 7)
  };
  if (!report.message) return;
  const key = `${report.message}|${report.source}|${report.line}`;
  if (clientErrors.seen.has(key) || clientErrors.count >= clientErrors.max) return;
  clientErrors.seen.set(key, now);
  clientErrors.count += 1;
  console.error("Client error:", JSON.stringify(report));
}

const server = createServer(async (request, response) => {
  for (const [name, value] of Object.entries(securityHeaders)) response.setHeader(name, value);

  const requestPath = (request.url || "").split("?")[0];
  if (request.method !== "GET") {
    const adminPostRoutes = ["/api/admin/user", "/api/admin/account-status", "/api/admin/subscription", "/api/admin/notification", "/api/admin/retract", "/api/admin/parlay-proposal", "/api/admin/support-status", "/api/admin/support-open", "/api/admin/chat"];
    const postRoutes = ["/api/traffic", "/api/stripe/webhook", "/api/stripe/portal", "/api/stripe-sandbox/webhook", "/api/stripe-sandbox/portal", "/api/auth/signup", "/api/auth/login", "/api/auth/logout", "/api/auth/firebase", "/api/send-parlay-email", "/api/subscription/subscribe", "/api/push/subscribe", "/api/push/unsubscribe", "/api/push/test", "/api/feedback", "/api/chat", "/api/client-error", "/api/account/delete", "/api/parlay-review", "/api/notifications/dismiss", "/api/notifications/claim", "/api/pick-reports", "/api/pick-reports/remove", "/api/parlay-archive/enable", "/api/parlay-archive/delete", ...adminPostRoutes];
    const allowed = (request.method === "POST" && postRoutes.includes(requestPath)) ||
      (request.method === "PUT" && requestPath === "/api/user-data");
    if (!allowed) {
      response.writeHead(405, { Allow: "GET, POST, PUT" });
      response.end("Method not allowed");
      return;
    }
    try {
      if (requestPath === "/api/stripe/webhook") {
        if (!stripeBilling) return await sendJson(response, 404, { error: "Not found." });
        await (await stripeBilling()).webhook(await readRawBody(request, 200_000), request.headers["stripe-signature"]);
        return await sendJson(response, 200, { received: true });
      }
      if (requestPath === "/api/stripe-sandbox/webhook") {
        if (!stripeSandbox) return await sendJson(response, 404, { error: "Not found." });
        await sandboxWebhook(await readRawBody(request, 200_000), request.headers["stripe-signature"]);
        return await sendJson(response, 200, { received: true });
      }
      const origin = request.headers.origin;
      if (origin && origin !== `http://${request.headers.host}` && origin !== `https://${request.headers.host}`) {
        return await sendJson(response, 403, { error: "Cross-origin requests are not allowed." });
      }
      const address = request.socket.remoteAddress || "local";
      if (requestPath === "/api/traffic") {
        if (!origin || !/^application\/json(?:\s*;|$)/i.test(request.headers["content-type"] || "")) {
          return await sendJson(response, 403, { error: "A same-origin JSON request is required." });
        }
        const now = Date.now();
        if (now >= trafficLimit.reset) Object.assign(trafficLimit, { count: 0, reset: now + 60_000 });
        if (++trafficLimit.count > 120) return await sendJson(response, 429, { error: "Traffic collection is temporarily at capacity." });
        const body = await readJsonBody(request, 300);
        if (body?.consent !== true) return await sendJson(response, 400, { error: "Consent is required." });
        if (!firebaseEnabled) return await sendJson(response, 503, { error: "Traffic analytics requires Firebase." });
        await (await trafficService()).record(body.id, request.headers["cf-ipcountry"]);
        return await sendJson(response, 200, { ok: true });
      }
      if (requestPath === "/api/client-error") {
        await handleClientError(request);
        response.writeHead(204, { "Cache-Control": "no-store" });
        response.end();
        return;
      }
      if (requestPath === "/api/auth/signup") return await sendJson(response, 200, await signUp(await readJsonBody(request, 2000), response, address));
      if (requestPath === "/api/auth/login") return await sendJson(response, 200, await logIn(await readJsonBody(request, 2000), response, address));
      if (requestPath === "/api/auth/firebase") return await sendJson(response, 200, await firebaseSignIn(await readJsonBody(request, 6000), response, address));
      if (requestPath === "/api/auth/logout") {
        await logOut(request, response);
        return await sendJson(response, 200, { ok: true });
      }
      const userKey = await getSessionUser(request);
      if (!userKey) return await sendJson(response, 401, { error: "Please sign in." });
      if (requestPath === "/api/parlay-archive/enable" || requestPath === "/api/parlay-archive/delete") {
        if (!origin || !/^application\/json(?:\s*;|$)/i.test(request.headers["content-type"] || "")) {
          return await sendJson(response, 403, { error: "A same-origin JSON request is required." });
        }
        const body = await readJsonBody(request, 1000);
        if (requestPath.endsWith("/enable") && body?.consent !== true) {
          return await sendJson(response, 400, { error: "Consent is required to enable automatic archiving." });
        }
        if (!firebaseEnabled) return await sendJson(response, 503, { error: "Automatic archiving requires Firebase." });
        if (limitReportActions(userKey)) return await sendJson(response, 429, { error: "Too many requests. Please wait a minute." });
        const archive = createParlayArchive((await firebaseServices()).db);
        if (requestPath.endsWith("/enable")) {
          await archive.enable(userKey);
        } else {
          await archive.disableAndDelete(userKey);
        }
        return await sendJson(response, 200, { ok: true });
      }
      if (requestPath === "/api/pick-reports" || requestPath === "/api/pick-reports/remove") {
        if (!origin || !/^application\/json(?:\s*;|$)/i.test(request.headers["content-type"] || "")) {
          return await sendJson(response, 403, { error: "A same-origin JSON request is required." });
        }
        if (!firebaseEnabled) return await sendJson(response, 503, { error: "Shared reports require Firebase." });
        if (limitReportActions(userKey)) return await sendJson(response, 429, { error: "Too many report requests. Please wait a minute." });
        const reports = createPickReports((await firebaseServices()).db);
        const body = await readJsonBody(request, 4000);
        if (requestPath.endsWith("/remove")) {
          await reports.remove(userKey, body?.id);
          return await sendJson(response, 200, { ok: true });
        }
        return await sendJson(response, 200, await reports.save(userKey, body));
      }
      if (adminPostRoutes.includes(requestPath)) {
        if (!origin || !/^application\/json(?:\s*;|$)/i.test(request.headers["content-type"] || "")) {
          return await sendJson(response, 403, { error: "A same-origin JSON request is required." });
        }
        const admin = await getAdminSession(request);
        if (!admin || admin !== userKey) return await sendJson(response, 403, { error: "Administrator access required." });
        if (limitAdminActions(admin)) return await sendJson(response, 429, { error: "Too many administrator actions. Please wait a minute." });
        const service = await adminService();
        const body = await readJsonBody(request, 10_000);
        if (requestPath === "/api/admin/user") return await sendJson(response, 200, await service.lookup(admin, body?.query));
        if (requestPath === "/api/admin/account-status") return await sendJson(response, 200, await service.setDisabled(admin, body?.uid, body?.disabled));
        if (requestPath === "/api/admin/subscription") return await sendJson(response, 200, await service.setSubscription(admin, body?.uid, body?.mode, body?.plan, body?.until));
        if (requestPath === "/api/admin/notification") return await sendJson(response, 200, await service.sendNotice(admin, body?.uid, body?.message));
        if (requestPath === "/api/admin/retract") return await sendJson(response, 200, await service.retractNotice(admin, body?.uid, body?.id));
        if (requestPath === "/api/admin/parlay-proposal") return await sendJson(response, 200, await service.proposeParlay(admin, body?.uid, body));
        if (requestPath === "/api/admin/support-status") return await sendJson(response, 200, await service.setSupportStatus(admin, body?.id, body?.status));
        if (requestPath === "/api/admin/support-open") return await sendJson(response, 200, await service.openSupport(admin, body?.id));
        if (requestPath === "/api/admin/chat") return await sendJson(response, 200, await service.sendChat(body?.uid, "admin", body?.message, admin));
      }
      if (requestPath === "/api/chat") {
        if (!origin || !/^application\/json(?:\s*;|$)/i.test(request.headers["content-type"] || "")) {
          return await sendJson(response, 403, { error: "A same-origin JSON request is required." });
        }
        if (limitChat(userKey)) return await sendJson(response, 429, { error: "Too many messages. Please wait a minute." });
        const body = await readJsonBody(request, 9000);
        await (await adminService()).sendChat(userKey, "user", body?.message);
        try {
          if (!mailConfig.dryRun) await deliverMail({
            subject: "New WiselyBet support chat message",
            text: "A customer sent a support chat message. Open the WiselyBet administrator dashboard to read and reply.",
            html: "<p>A customer sent a support chat message. Open the WiselyBet administrator dashboard to read and reply.</p>"
          });
        } catch (error) {
          console.error("Chat message saved, but email notification failed:", error.message);
          return await sendJson(response, 200, { ok: true, emailWarning: "Your message was saved, but the support email alert failed." });
        }
        return await sendJson(response, 200, { ok: true });
      }
      if (requestPath === "/api/notifications/dismiss" || requestPath === "/api/notifications/claim") {
        if (!origin || !/^application\/json(?:\s*;|$)/i.test(request.headers["content-type"] || "")) {
          return await sendJson(response, 403, { error: "A same-origin JSON request is required." });
        }
        const service = await adminService();
        const id = (await readJsonBody(request, 500))?.id;
        return await sendJson(response, 200, requestPath === "/api/notifications/claim"
          ? await service.claimProposal(userKey, id) : await service.dismissNotice(userKey, id));
      }
      if (requestPath === "/api/user-data") {
        await updateUserData(userKey, await readJsonBody(request, 1_100_000));
        return await sendJson(response, 200, { ok: true });
      }
      if (requestPath === "/api/subscription/subscribe") {
        const body = await readJsonBody(request, 500);
        if (stripeBilling) {
          if (!origin || !/^application\/json(?:\s*;|$)/i.test(request.headers["content-type"] || "")) {
            return await sendJson(response, 403, { error: "A same-origin JSON request is required." });
          }
          const current = await getSubscription(userKey);
          if (current.complimentary) return await sendJson(response, 409, { error: "Administrators already have complimentary access." });
          return await sendJson(response, 200, await (await stripeBilling()).checkout(userKey, String(body?.plan || ""), current));
        }
        if (stripeSandbox) {
          if (!origin || !/^application\/json(?:\s*;|$)/i.test(request.headers["content-type"] || "")) {
            return await sendJson(response, 403, { error: "A same-origin JSON request is required." });
          }
          return await sendJson(response, 200, await sandboxCheckout(userKey, String(body?.plan || ""), await getSubscription(userKey),
            async () => (await getSessionUser(request)) === userKey));
        }
        return await sendJson(response, 200, await subscribe(userKey, String(body?.plan || "")));
      }
      if (requestPath === "/api/stripe/portal") {
        if (!stripeBilling) return await sendJson(response, 404, { error: "Not found." });
        if (!origin || !/^application\/json(?:\s*;|$)/i.test(request.headers["content-type"] || "")) {
          return await sendJson(response, 403, { error: "A same-origin JSON request is required." });
        }
        return await sendJson(response, 200, await (await stripeBilling()).portal(userKey));
      }
      if (requestPath === "/api/stripe-sandbox/portal") {
        if (!stripeSandbox) return await sendJson(response, 404, { error: "Not found." });
        if (!origin || !/^application\/json(?:\s*;|$)/i.test(request.headers["content-type"] || "")) {
          return await sendJson(response, 403, { error: "A same-origin JSON request is required." });
        }
        return await sendJson(response, 200, await sandboxPortal(userKey));
      }
      if (requestPath === "/api/push/subscribe") {
        await addSubscription(userKey, await readJsonBody(request, 4000));
        return await sendJson(response, 200, { ok: true });
      }
      if (requestPath === "/api/push/unsubscribe") {
        await removeSubscription(userKey, String((await readJsonBody(request, 2000))?.endpoint || ""));
        return await sendJson(response, 200, { ok: true });
      }
      if (requestPath === "/api/push/test") return await sendJson(response, 200, await sendTest(userKey));
      if (requestPath === "/api/feedback") return await handleFeedback(request, response, userKey);
      if (requestPath === "/api/account/delete") {
        if ((await readJsonBody(request, 500))?.confirm !== "DELETE") return await sendJson(response, 400, { error: "Type DELETE to confirm." });
        if (stripeBilling) await (await stripeBilling()).deleteAccount(userKey, () => deleteAccount(userKey, response, true));
        else if (stripeSandbox) await sandboxDelete(userKey, () => deleteAccount(userKey, response));
        else await deleteAccount(userKey, response);
        return await sendJson(response, 200, { ok: true });
      }
      if (requestPath === "/api/parlay-review") return await sendJson(response, 200, await reviewParlay(request, userKey, address));
      return await handleSendEmail(request, response);
    } catch (caught) {
      if (stripeBilling && (requestPath.startsWith("/api/stripe/") ||
          requestPath === "/api/subscription/subscribe" || requestPath === "/api/account/delete") && !caught.status) {
        console.error("Stripe billing operation failed:", caught.message);
        return sendJson(response, 503, { error: "The billing operation could not be completed. Please try again." });
      }
      if ((requestPath.startsWith("/api/stripe-sandbox/") || (stripeSandbox && requestPath === "/api/subscription/subscribe") ||
          (stripeSandbox && requestPath === "/api/account/delete")) && !caught.status) {
        console.error("Stripe sandbox operation failed:", caught.message);
        return sendJson(response, 503, { error: "The Stripe sandbox operation failed. Check the local server logs." });
      }
      if ((requestPath.startsWith("/api/admin/") || requestPath.startsWith("/api/notifications/")) && !caught.status) {
        console.error("Support request failed:", caught.message);
        return sendJson(response, 503, { error: "The request could not be completed. Please try again." });
      }
      return sendJson(response, caught.status || 500, { error: caught.message || "Request failed." });
    }
  }

  const url = new URL(request.url || "/", "http://localhost");
  if (url.pathname.startsWith("/api/") && request.headers["x-wb-internal"] !== internalToken && isRateLimited(request.socket.remoteAddress || "local")) {
    response.writeHead(429, { "Retry-After": "30", "Content-Type": "application/json; charset=utf-8" });
    response.end(JSON.stringify({ error: "Too many requests. Please slow down and try again shortly." }));
    return;
  }

  try {
    if (url.pathname === "/manifest.webmanifest") return sendStatic(response, "application/manifest+json", webManifest);
    if (url.pathname === "/icon.svg") return sendStatic(response, "image/svg+xml", appIcon);
    if (/^\/(apple-touch-icon|icon-192|icon-512)\.png$/.test(url.pathname)) {
      return sendStatic(response, "image/png", await readFile(join(directory, "icons", url.pathname.slice(1))));
    }
    if (url.pathname === "/sw.js") return sendStatic(response, "text/javascript; charset=utf-8", serviceWorker);
    if (url.pathname === "/soccer.js") return sendStatic(response, "text/javascript; charset=utf-8", await readFile(join(directory, "soccer.js")));
    if (url.pathname === "/tennis.js") return sendStatic(response, "text/javascript; charset=utf-8", await readFile(join(directory, "tennis.js")));
    if (url.pathname === "/moneyline.js") return sendStatic(response, "text/javascript; charset=utf-8", await readFile(join(directory, "moneyline.js")));
    if (url.pathname === "/football.js") return sendStatic(response, "text/javascript; charset=utf-8", await readFile(join(directory, "football.js")));
    if (url.pathname === "/basketball-tracking.js") return sendStatic(response, "text/javascript; charset=utf-8", await readFile(join(directory, "basketball-tracking.js")));
    if (url.pathname === "/parlay-alerts.js") return sendStatic(response, "text/javascript; charset=utf-8", await readFile(join(directory, "parlay-alerts.js")));
    if (url.pathname === "/parlay-screenshots.js") return sendStatic(response, "text/javascript; charset=utf-8", await readFile(join(directory, "parlay-screenshots.js")));
    if (url.pathname === "/player-search.js") return sendStatic(response, "text/javascript; charset=utf-8", await readFile(join(directory, "player-search.js")));
    if (url.pathname === "/player-stats.js") return sendStatic(response, "text/javascript; charset=utf-8", await readFile(join(directory, "player-stats.js")));
    if (url.pathname === "/player-card-enhanced.js") return sendStatic(response, "text/javascript; charset=utf-8", await readFile(join(directory, "player-card-enhanced.js")));
    if (url.pathname === "/healthz") return sendStatic(response, "text/plain", "ok");
    if (url.pathname === "/api/expert-picks") return await sendJson(response, 200,
      parlayAlerts.expertSuggestionsPaused ? { status: "paused", message: parlayAlerts.expertPauseMessage, picks: [] } : await readExpertFeed());
    if (url.pathname === "/api/auth/config") return await sendJson(response, 200, { firebase: firebaseWebConfig() });
    if (Object.hasOwn(publicPages, url.pathname)) return await sendPage(response, 200, publicPages[url.pathname]);
    if (url.pathname === "/legal.css") return sendStatic(response, "text/css; charset=utf-8", await readFile(join(directory, "legal.css")));
    if (url.pathname === "/client-errors.js") return sendStatic(response, "text/javascript; charset=utf-8", await readFile(join(directory, "client-errors.js")));
    if (url.pathname === "/support-chat.js") return sendStatic(response, "text/javascript; charset=utf-8", await readFile(join(directory, "support-chat.js")));
    if (url.pathname === "/trial-duration.js") return sendStatic(response, "text/javascript; charset=utf-8", await readFile(join(directory, "trial-duration.js")));
    if (url.pathname === "/traffic.js") return sendStatic(response, "text/javascript; charset=utf-8", await readFile(join(directory, "traffic.js")));
    if (url.pathname === "/robots.txt") return sendStatic(response, "text/plain; charset=utf-8", robotsTxt);

    const userKey = await getSessionUser(request);
    if (url.pathname === "/subscribe" && userKey) {
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
      response.end(await readFile(join(directory, "subscribe.html")));
      return;
    }
    if (userKey) reportActive(userKey);
    if (url.pathname === "/api/admin/access") {
      const admin = userKey ? await getAdminSession(request) : null;
      return await sendJson(response, 200, { enabled: Boolean(admin && admin === userKey) });
    }
    if (url.pathname === "/admin" || url.pathname.startsWith("/api/admin/")) {
      if (!userKey) return await sendJson(response, 401, { error: "Please sign in." });
      const admin = await getAdminSession(request);
      if (!admin || admin !== userKey) return await sendJson(response, 403, { error: "Administrator access required." });
      if (url.pathname === "/admin") {
        response.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
        response.end(await readFile(join(directory, "admin.html")));
        return;
      }
      if (limitAdminActions(admin)) return await sendJson(response, 429, { error: "Too many administrator actions. Please wait a minute." });
      const service = await adminService();
      if (url.pathname === "/api/admin/traffic") return await sendJson(response, 200, await (await trafficService()).summary());
      if (url.pathname === "/api/admin/users") return await sendJson(response, 200, await service.listUsers(admin, url.searchParams.get("pageToken")));
      if (url.pathname === "/api/admin/parlays") return await sendJson(response, 200, { parlays: await service.parlays(admin, url.searchParams.get("uid"), url.searchParams.get("tz") || "UTC") });
      if (url.pathname === "/api/admin/notifications") return await sendJson(response, 200, { notifications: await service.sentNotices(admin, url.searchParams.get("uid")) });
      if (url.pathname === "/api/admin/chat") return await sendJson(response, 200, { messages: await service.chat(url.searchParams.get("uid")) });
      if (url.pathname === "/api/admin/support") return await sendJson(response, 200, { requests: await service.support(admin, url.searchParams.get("uid"), url.searchParams.get("include")) });
      if (url.pathname === "/api/admin/support-inbox") {
        const page = url.searchParams.get("page");
        return await sendJson(response, 200, await service.supportInbox(admin, url.searchParams.get("filter") || "all",
          page === null ? 1 : Number(page), url.searchParams.get("summary") === "1"));
      }
      if (url.pathname === "/api/admin/audit") return await sendJson(response, 200, { entries: await service.auditLog(admin) });
      return await sendJson(response, 404, { error: "Administrator endpoint not found." });
    }
    // Premium = signed in with an active trial or subscription; an expired trial falls back to the guest preview.
    const sub = userKey ? await getSubscription(userKey) : null;
    const premium = Boolean(sub && sub.status !== "expired");
    if (url.pathname === "/api/subscription" && userKey) return await sendJson(response, 200, sub);
    if (url.pathname === "/api/chat" && userKey) return await sendJson(response, 200, { messages: await (await adminService()).chat(userKey) });
    if (url.pathname === "/login") {
      if (userKey) {
        response.writeHead(302, { Location: "/" });
        response.end();
        return;
      }
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", ...(firebaseEnabled ? { "Content-Security-Policy": loginPolicy() } : {}) });
      response.end(await readFile(join(directory, "login.html")));
      return;
    }
    // Guests may open the main page and the live scores; the odds and everything else need an account.
    const guestAllowed = ["/", "/index.html", "/api/live-scores", "/api/matchup-insight", "/api/live-game", "/api/preview", "/api/preview-props", "/api/sports", "/api/events", "/api/player-props", "/api/player-performance", "/api/player-injuries", "/api/players", "/api/best-parlay", "/api/competition", "/api/news", "/game"].includes(url.pathname) ||
      /^\/sounds\/[\w-]+\.(mp3|wav|ogg|m4a)$/i.test(url.pathname) ||
      /^\/(sw|soccer|tennis|football|parlay-alerts|parlay-screenshots|player-search|player-stats|client-errors)\.js$/i.test(url.pathname);
    if (!userKey && !guestAllowed) {
      if (url.pathname.startsWith("/api/")) return await sendJson(response, 401, { error: "Sign in to see the odds." });
      // /subscribe is the only page that needs an account; any other unknown address is a missing page.
      if (url.pathname !== "/subscribe") return await sendPage(response, 404, "404.html");
      response.writeHead(302, { Location: "/login", "Cache-Control": "no-store" });
      response.end();
      return;
    }
    if (url.pathname === "/api/auth/me") return await sendJson(response, 200, { username: displayName(userKey) });
    if (url.pathname === "/api/pick-reports") {
      if (!firebaseEnabled) return await sendJson(response, 200, { reports: [] });
      return await sendJson(response, 200, { reports: await createPickReports((await firebaseServices()).db).list(userKey) });
    }
    if (url.pathname === "/api/parlay-archive") {
      if (!firebaseEnabled) return await sendJson(response, 200, { available: false, enabled: false, deleting: false, entries: [] });
      return await sendJson(response, 200, await createParlayArchive((await firebaseServices()).db).list(userKey));
    }
    if (url.pathname === "/api/account/support-data") {
      const data = firebaseEnabled
        ? await createAdminService({ ...(await firebaseServices()), invalidateAccountCaches }).exportAccountData(userKey)
        : { notifications: [], supportRequests: [], chatMessages: [], accountActions: [] };
      return await sendJson(response, 200, data);
    }
    if (url.pathname === "/api/notifications") return await sendJson(response, 200, {
      notifications: adminEnabled() ? await (await adminService()).notices(userKey) : []
    });
    if (url.pathname === "/api/push/key") return await sendJson(response, 200, { key: pushEnabled ? vapidPublicKey : "" });
    if (url.pathname === "/api/user-data") {
      let data = {};
      try {
        data = { ...(await getUserData(userKey)) };
        delete data[pushDataKey];
        delete data[parlayAlertDataKey];
        delete data[parlayAlertTicketsKey];
      } catch (caught) {
        console.error("Could not load account data:", caught.message);
        return await sendJson(response, 503, { error: "Account data is temporarily unavailable. Please try again." });
      }
      return await sendJson(response, 200, { username: displayName(userKey), data, subscription: sub });
    }

    if (url.pathname === "/api/parlay-alert") {
      if (parlayAlerts.suggestionAlertsPaused || parlayAlerts.suggestionsPaused) return await sendJson(response, 503, { error: parlayAlerts.alertPauseMessage });
      const id = url.searchParams.get("id");
      const data = await getUserData(userKey);
      const tickets = JSON.parse(data[parlayAlertTicketsKey] || "[]");
      if (!Array.isArray(tickets)) throw new Error("Saved parlay notifications could not be read.");
      const ticket = tickets.find(item => item.id === id);
      if (!ticket || Date.now() - ticket.createdAt > 24 * 60 * 60_000) {
        return await sendJson(response, 404, { error: "This parlay notification has expired or belongs to another account. No picks were added." });
      }
      return await sendJson(response, 200, parlayAlerts.validateTicket(ticket));
    }

    if (url.pathname === "/api/preview") {
      // Guest teaser: a few upcoming fixtures, cached briefly to protect the API quota.
      if (!previewCache || Date.now() - previewCache.at > 120_000) {
        let events = [];
        for (const sport of ["basketball_nba", "icehockey_nhl"]) {
          const listed = await fetchOddsApi(`sports/${sport}/events/`, {});
          events = (Array.isArray(listed) ? listed : [])
            .filter(event => Date.parse(event.commence_time) > Date.now())
            .sort((a, b) => Date.parse(a.commence_time) - Date.parse(b.commence_time))
            .slice(0, 6);
          if (events.length) break;
        }
        previewCache = { at: Date.now(), events };
      }
      return await sendJson(response, 200, previewCache.events);
    }

    if (url.pathname === "/api/preview-props") {
      // Guest teaser: the top few player points lines of the first preview game, cached briefly.
      if (!previewPropsCache || Date.now() - previewPropsCache.at > 300_000) {
        let result = { game: "", players: [] };
        try {
          for (const sport of ["basketball_nba", "icehockey_nhl"]) {
            const events = (await fetchOddsApi(`sports/${sport}/events/`, {}))
              .filter(event => Date.parse(event.commence_time) > Date.now())
              .sort((a, b) => Date.parse(a.commence_time) - Date.parse(b.commence_time))
              .slice(0, 3);
            for (const event of events) {
              const odds = await fetchOddsApi(`sports/${sport}/events/${event.id}/odds/`, {
                regions, markets: "player_points", oddsFormat: "decimal"
              });
              const best = new Map();
              for (const book of odds.bookmakers || []) {
                for (const outcome of book.markets?.[0]?.outcomes || []) {
                  if (outcome.name !== "Over" || !outcome.description) continue;
                  const current = best.get(outcome.description);
                  if (!current || outcome.price > current.price) {
                    best.set(outcome.description, { player: outcome.description, line: outcome.point, price: outcome.price, book: book.title });
                  }
                }
              }
              if (best.size) {
                result = { game: `${event.away_team} at ${event.home_team}`, market: "Points", players: [...best.values()].slice(0, 8) };
                break;
              }
            }
            if (result.players.length) break;
          }
        } catch { /* an empty preview just hides the section */ }
        previewPropsCache = { at: Date.now(), result };
      }
      return await sendJson(response, 200, previewPropsCache.result);
    }

    if (url.pathname === "/api/sports") {
      const sports = await fetchOddsApi("sports/");
      registerTennisSports(sports);
      await sendJson(response, 200, sports);
      return;
    }

    if (url.pathname === "/api/events") {
      const sport = url.searchParams.get("sport") || "";
      if (!/^[a-z0-9_]+$/i.test(sport)) {
        await sendJson(response, 400, { error: "Provide a valid sport key." });
        return;
      }

      const events = await fetchOddsApi(`sports/${encodeURIComponent(sport)}/events/`, {});
      await sendJson(response, 200, events);
      return;
    }

    if (url.pathname === "/api/live-pick-alerts") {
      if (!premium) return await sendJson(response, 403, { error: "An active subscription or trial is required for live pick alerts." });
      const book = url.searchParams.get("book") || "";
      const sport = url.searchParams.get("sport") || "";
      const eventId = url.searchParams.get("eventId") || "";
      if (!parlayBooks.has(book)) return await sendJson(response, 400, { error: "Choose a supported sportsbook." });
      if (sport || eventId) {
        if (!/^[a-z0-9-]{1,100}$/i.test(eventId)) {
          return await sendJson(response, 400, { error: "Choose a supported live game." });
        }
        const { markets, unavailable, quotaExceeded } = await livePickAlertMarkets();
        if (!Object.hasOwn(markets, sport)) {
          if (tennisSupport.isTennis(sport) && unavailable.length) {
            return await sendJson(response, 503, { error: quotaExceeded
              ? "The odds provider's quota is exhausted. Tennis offers cannot be checked until service is restored."
              : "Tennis coverage could not be verified." });
          }
          return await sendJson(response, 400, { error: "Choose a supported live game." });
        }
        return await sendJson(response, 200, await livePickAlertsForSport(sport, book, eventId, markets[sport]));
      }
      return await sendJson(response, 200, await livePickAlertsForBook(book));
    }

    if (url.pathname === "/api/best-parlay") {
      if (url.searchParams.get("sport") === "all" && !url.searchParams.has("sports") ||
          tennisSupport.isTennis(url.searchParams.get("sport")) ||
          String(url.searchParams.get("sports") || "").split(",").some(tennisSupport.isTennis)) {
        registerTennisSports(await fetchOddsApi("sports/"));
      }
      const strategy = url.searchParams.get("strategy") || "standard";
      if (!["smart", "standard"].includes(strategy)) return sendJson(response, 400, { error: "Choose Smart pair or a standard parlay." });
      const smart = strategy === "smart";
      const sport = url.searchParams.get("sport") || "";
      const book = url.searchParams.get("book") || "";
      const sideFilter = url.searchParams.get("side") || "all";
      const gameFilter = url.searchParams.get("games") || "live";
      if (!["live", "upcoming", "both"].includes(gameFilter)) {
        await sendJson(response, 400, { error: "Choose Live only, Upcoming only, or Both." });
        return;
      }
      if (!parlayBooks.has(book)) {
        await sendJson(response, 400, { error: "Choose a supported sportsbook." });
        return;
      }
      if (!["all", "over", "under"].includes(sideFilter)) {
        await sendJson(response, 400, { error: "Choose all sides, Over only, or Under only." });
        return;
      }
      const totalsChoice = url.searchParams.get("totals") || "on";
      const period = url.searchParams.get("period") || "slate";
      const timeZone = url.searchParams.get("tz") || "UTC";
      const stat = url.searchParams.get("stat") || "";
      const moneyline = url.searchParams.get("moneyline") || "off";
      if (!["on", "off", "only"].includes(totalsChoice) || !["off", "on", "only"].includes(moneyline) || !["slate", "today", "week"].includes(period) ||
          moneyline !== "off" && (totalsChoice === "only" || stat)) {
        return sendJson(response, 400, { error: "Choose a valid market and date range." });
      }
      try {
        new Intl.DateTimeFormat("en-US", { timeZone }).format(Date.now());
      } catch (error) {
        if (!(error instanceof RangeError)) throw error;
        return sendJson(response, 400, { error: "Choose a valid time zone." });
      }
      const totals = totalsChoice === "only" ? "only" : totalsChoice !== "off";
      if (stat && (totals === "only" || gameTotalMarkets.has(stat) || !parlayAlerts.tennisMarkets.includes(stat) &&
          !Object.values(bestParlayMarkets).some(markets => markets.includes(stat)))) {
        return sendJson(response, 400, { error: "Choose a supported player stat for the selected market mode." });
      }
      if (sport === "all") {
        const selectedSports = url.searchParams.has("sports") ? url.searchParams.get("sports").split(",") : Object.keys(bestParlayMarkets);
        if (!selectedSports.length || selectedSports.some(key => !Object.hasOwn(bestParlayMarkets, key))) {
          await sendJson(response, 400, { error: "Select at least one supported sport." });
          return;
        }
        if (parlayAlerts.suggestionsPaused) return await sendJson(response, 200, {
          status: "paused", message: parlayAlerts.pauseMessage, sport: "all", book, side: sideFilter, gameFilter, smart, legs: [], alternates: []
        });
        const result = await bestParlayForAllSports(book, premium, sideFilter, "live-performance", selectedSports, gameFilter, smart, totals, period, timeZone, stat, moneyline);
        await sendJson(response, 200, smart ? smartTicket(result) : result);
        return;
      }
      if (!Object.hasOwn(bestParlayMarkets, sport)) {
        await sendJson(response, 400, { error: "Best parlays are not available for this sport." });
        return;
      }
      if (parlayAlerts.suggestionsPaused) return await sendJson(response, 200, {
        status: "paused", message: parlayAlerts.pauseMessage, sport, book, side: sideFilter, gameFilter, smart, legs: [], alternates: []
      });
      const result = await bestParlayFor(sport, book, premium, { sideFilter, rankBy: "live-performance", gameFilter, smart, totals, period, timeZone, stat, moneyline });
      await sendJson(response, 200, smart ? smartTicket(result) : result);
      return;
    }

    if (url.pathname === "/api/competition") {
      const sport = url.searchParams.get("sport") || "";
      const eventId = url.searchParams.get("eventId") || "";
      const market = url.searchParams.get("market") || "";
      if (!Object.hasOwn(playerPropMarkets, sport) || !playerPropMarkets[sport].has(market) ||
          !eventId || eventId.length > 100 || !/^[a-z0-9-]+$/i.test(eventId)) {
        return sendJson(response, 400, { error: "Provide a supported sport, event and market." });
      }
      const now = Date.now();
      const events = await fetchOddsApi(`sports/${encodeURIComponent(sport)}/events`, {});
      const event = events.find(item => String(item.id) === eventId);
      if (!event) return sendJson(response, 404, { error: "Game not found." });
      if (Date.parse(event.commence_time) > now) return sendJson(response, 200, { warnings: [] });
      const [game, report] = await Promise.all([
        cached(`parlay-live:${sport}:${event.id}`, 30_000, () => parlayLiveGame(sport, event)).catch(() => null),
        cached(`parlay-injuries:${sport}`, 10 * 60_000, () => fetchPlayerInjuries(sport)).catch(() => null)
      ]);
      if (game?.state !== "in") return sendJson(response, 200, { warnings: [] });
      const players = [...new Set((game.teams || []).flatMap(team => team.players || [])
        .map(player => player.name).filter(Boolean))].slice(0, 100);
      const source = await reviewCompetitionEvidence(sport, event, players, report, now);
      const injured = report ? injuredPlayers(report) : new Set();
      const warnings = players.flatMap(player => {
        const assessment = competitionFor({ source, sport, event, player, market, now, injured });
        return assessment.status === "risk" ? [{ player, text: assessment.text }] : [];
      });
      return sendJson(response, 200, { warnings });
    }

    if (url.pathname === "/api/player-props") {
      const sport = url.searchParams.get("sport") || "";
      const eventId = url.searchParams.get("eventId") || "";
      const market = url.searchParams.get("market") || "";
      if (tennisSupport.isTennis(sport) && !Object.hasOwn(playerPropMarkets, sport)) {
        registerTennisSports(await fetchOddsApi("sports/"));
      }
      const availableMarkets = (Object.hasOwn(playerPropMarkets, sport) ? playerPropMarkets[sport] : null) ||
        (soccerSupport.isSoccer(sport) && !soccerSupport.leagues[sport].props ? gameTotalMarkets : null);
      if (!availableMarkets) {
        await sendJson(response, 400, { error: soccerSupport.isSoccer(sport)
          ? "Champions League player props are not currently covered by the odds provider. Match odds and live match data remain available."
          : "Player props are not supported for this sport." });
        return;
      }
      const validEventId = oddsProvider !== "the-odds-api" && sportsGameOddsSports.has(sport) ? /^[a-z0-9]{1,100}$/i.test(eventId) : oddsProvider === "sportsdataio"
        ? /^\d{1,20}$/.test(eventId)
        : /^[a-f0-9-]{20,}$/i.test(eventId);
      if (!validEventId) {
        await sendJson(response, 400, { error: "Provide a valid event ID." });
        return;
      }
      if (!availableMarkets.has(market) && !(market === "moneyline" && Object.hasOwn(playerPropMarkets, sport) && !tennisSupport.isTennis(sport))) {
        await sendJson(response, 400, { error: "Unsupported player prop market." });
        return;
      }

      if (!premium && market !== [...availableMarkets][0]) {
        await sendJson(response, 401, { error: sub ? "Your free trial has ended. Subscribe to unlock every prop market." : "Create a free account to unlock every prop market." });
        return;
      }

      const book = url.searchParams.get("book") || "";
      if (book && !/^[a-z0-9_]{2,40}$/.test(book)) {
        await sendJson(response, 400, { error: "Unsupported sportsbook." });
        return;
      }

      const endpoint = `sports/${encodeURIComponent(sport)}/events/${encodeURIComponent(eventId)}/odds/`;
      let props;
      if (market === "moneyline") {
        props = await fetchOddsApi(endpoint, { ...(book ? { bookmakers: book } : { regions }),
          markets: "h2h", oddsFormat: "decimal", includeLinks: "true" });
        props = { ...props, bookmakers: (props.bookmakers || []).map(bookmaker => ({
          ...bookmaker, markets: (bookmaker.markets || []).map(item => item.key !== "h2h" ? item : {
            ...item, key: "moneyline", outcomes: moneylineSupport.outcomes(props, item, soccerSupport.isSoccer(sport))
              .map(({ key, outcome }) => ({ ...outcome, description: key === "draw" ? "Draw" :
                key === moneylineSupport.nameKey(props.home_team) ? props.home_team : props.away_team, name: "Over", point: 0.5 }))
          })
        })) };
      } else if (tennisSupport.isTennis(sport)) {
        const providerMarket = market === "match_winner" ? "h2h" : market;
        props = await fetchOddsApi(endpoint, { ...(book ? { bookmakers: book } : { regions }),
          markets: providerMarket, oddsFormat: "decimal", includeLinks: "true" });
        props = tennisSupport.odds(props);
      } else if (book) {
        // One sportsbook's main and alternate lines, so lower lines can be suggested before higher ones.
        const base = { bookmakers: book, oddsFormat: "decimal", includeLinks: "true" };
        try {
          props = await fetchOddsApi(endpoint, {
            ...base,
            markets: marketsWithoutAlternates.has(market) ? market : `${market},${alternateMarketKey(market)}`
          });
        } catch {
          props = await fetchOddsApi(endpoint, { ...base, markets: market });
        }
      } else {
        props = await fetchOddsApi(endpoint, { regions, markets: market, oddsFormat: "decimal", includeLinks: "true" });
      }
      let responseProps = props;
      if (!premium) {
        // Guests and expired trials get one market and the best-rated players (same ranking the page uses).
        const best = new Map();
        for (const book of props.bookmakers || []) {
          for (const entry of book.markets || []) {
            for (const outcome of entry.outcomes || []) {
              const name = outcome.description || outcome.name;
              const side = String(outcome.name).toLowerCase();
              const key = `${name}|${outcome.point}|${side}`;
              if (!best.has(key) || outcome.price > best.get(key)) best.set(key, outcome.price);
            }
          }
        }
        const strength = new Map();
        for (const [key, price] of best) {
          const [name, point, side] = key.split("|");
          const other = best.get(`${name}|${point}|${side === "over" ? "under" : "over"}`);
          let probability = 0;
          if ((side === "over" || side === "under") && other > 1 && price > 1) probability = (1 / price) / (1 / price + 1 / other);
          strength.set(name, Math.max(strength.get(name) || 0, probability));
        }
        const ranked = [...strength.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([name]) => name);
        const keep = new Set(ranked.slice(0, guestPropPlayers));
        const all = new Set(ranked);
        responseProps = {
          ...props,
          guest: { shown: keep.size, total: all.size },
          bookmakers: (props.bookmakers || []).map(book => ({
            ...book,
            markets: (book.markets || []).map(entry => ({
              ...entry,
              outcomes: (entry.outcomes || []).filter(outcome => keep.has(outcome.description || outcome.name))
            }))
          }))
        };
      }
      if (!gameTotalMarkets.has(market) && market !== "moneyline" && !tennisSupport.isTennis(sport)) {
        if (!firebaseEnabled || oddsProvider !== "the-odds-api") {
          responseProps.oddsHistory = { available: false, error: "Odds history is not available for this data source." };
        } else {
          try {
            const history = await propOddsHistory();
            await history.record({ sport, eventId, market, book, event: props });
            const players = new Set();
            for (const bookmaker of responseProps.bookmakers || []) {
              for (const entry of bookmaker.markets || []) {
                for (const outcome of entry.outcomes || []) {
                  players.add(outcome.description || outcome.name);
                }
              }
            }
            responseProps.oddsHistory = await history.read({ sport, eventId, market, book, players });
          } catch (error) {
            console.error("Odds history unavailable:", error.message);
            responseProps.oddsHistory = { available: false, error: "Odds history is temporarily unavailable." };
          }
        }
      }
      await sendJson(response, 200, responseProps);
      return;
    }

    if (url.pathname === "/api/player-performance") {
      await sendJson(response, 200, await playerPerformance({
        sport: url.searchParams.get("sport"), player: url.searchParams.get("player"),
        home: url.searchParams.get("home"), away: url.searchParams.get("away"), start: url.searchParams.get("start")
      }));
      return;
    }

    if (url.pathname === "/api/player-injuries") {
      const sport = url.searchParams.get("sport") || "";
      if (!Object.hasOwn(espnScoreboardSports, sport)) {
        await sendJson(response, 400, { error: "Injury reports are not available for this sport." });
        return;
      }
      await sendJson(response, 200, await fetchPlayerInjuries(sport));
      return;
    }

    if (url.pathname === "/api/players") {
      const sport = url.searchParams.get("sport") || "";
      if (!Object.hasOwn(playerPropMarkets, sport)) {
        await sendJson(response, 400, { error: "Player search is not available for this sport." });
        return;
      }
      await sendJson(response, 200, playerSearchReply(await playerDirectory(sport), url.searchParams.get("q") || ""));
      return;
    }

    if (url.pathname === "/api/news") {
      const sport = url.searchParams.get("sport") || "basketball_nba";
      const espnSport = espnScoreboardSports[sport];
      if (!espnSport) {
        await sendJson(response, 400, { error: "News is not available for this sport." });
        return;
      }
      const base = `https://site.api.espn.com/apis/site/v2/sports/${espnSport}`;
      const [newsResult, injuryResult] = await Promise.allSettled([
        fetchEspnJson(new URL(`${base}/news?limit=30`)),
        fetchEspnJson(new URL(`${base}/injuries`))
      ]);
      const items = [];
      if (newsResult.status === "fulfilled") {
        for (const article of newsResult.value.articles || []) {
          const link = article.links?.web?.href || "";
          if (!/^https:\/\//.test(link) || !article.headline) continue;
          items.push({
            kind: /bet|odds|prop|fantasy|spread|parlay/i.test(`${article.headline} ${article.description || ""}`) ? "betting" : (article.type === "Recap" ? "recap" : "news"),
            title: article.headline,
            text: article.description || "",
            time: article.published || article.lastModified || "",
            link,
            image: (article.images || []).find(image => image.url && /^https:\/\//.test(image.url) && !image.url.includes("stitcher"))?.url || ""
          });
        }
      }
      if (injuryResult.status === "fulfilled") {
        for (const team of injuryResult.value.injuries || []) {
          for (const injury of team.injuries || []) {
            if (!injury.athlete?.displayName) continue;
            items.push({
              kind: "injury",
              title: `${injury.athlete.displayName} (${team.displayName}) — ${injury.status || "Update"}`,
              text: injury.shortComment || injury.longComment || "",
              time: injury.date || "",
              link: "",
              image: "",
              player: injury.athlete.displayName,
              team: team.displayName
            });
          }
        }
      }
      items.sort((a, b) => Date.parse(b.time || 0) - Date.parse(a.time || 0));
      await sendJson(response, 200, { sport, items: items.slice(0, 80) });
      return;
    }

    if (url.pathname === "/api/matchup-insight") {
      const sport = url.searchParams.get("sport") || "";
      const date = url.searchParams.get("date") || "";
      const home = url.searchParams.get("home") || "";
      const away = url.searchParams.get("away") || "";
      const espnSport = espnScoreboardSports[sport];
      if (!espnSport || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !home || !away || home.length > 100 || away.length > 100) {
        await sendJson(response, 400, { error: "Provide a supported sport, a date and both teams." });
        return;
      }
      const base = `https://site.api.espn.com/apis/site/v2/sports/${espnSport}`;
      const scoreboardUrl = new URL(`${base}/scoreboard`);
      scoreboardUrl.searchParams.set("dates", date.replace(/-/g, ""));
      const scoreboard = await fetchEspnJson(scoreboardUrl);
      const event = (scoreboard.events || []).find(candidate => {
        const competitors = candidate.competitions?.[0]?.competitors || [];
        return teamsMatch(competitors.find(team => team.homeAway === "home")?.team, home, sport) &&
          teamsMatch(competitors.find(team => team.homeAway === "away")?.team, away, sport);
      });
      if (!event) {
        await sendJson(response, 404, { error: "No matching game in the ESPN feed." });
        return;
      }
      const competitors = event.competitions[0].competitors;
      const injuryFeed = await fetchEspnJson(new URL(`${base}/injuries`)).catch(() => ({ injuries: [] }));
      const scoreOf = competitor => Number(competitor.score?.value ?? competitor.score?.displayValue ?? competitor.score);
      const teams = {};
      await Promise.all(competitors.map(async competitor => {
        const id = competitor.team?.id;
        const record = name => (competitor.records || []).find(entry => entry.name?.toLowerCase() === name)?.summary || "";
        const schedule = await fetchEspnJson(new URL(`${base}/teams/${encodeURIComponent(id)}/schedule`)).catch(() => ({ events: [] }));
        const results = [];
        for (const game of schedule.events || []) {
          const competition = game.competitions?.[0];
          if (!competition?.status?.type?.completed) continue;
          const mine = competition.competitors?.find(entry => entry.team?.id === id);
          const other = competition.competitors?.find(entry => entry.team?.id !== id);
          if (!mine || !other) continue;
          const mineScore = scoreOf(mine);
          const otherScore = scoreOf(other);
          const won = mine.winner === true || (mine.winner === undefined && mineScore > otherScore);
          results.push({ won, draw: soccerSupport.isSoccer(sport) && mineScore === otherScore,
            margin: Number.isFinite(mineScore - otherScore) ? mineScore - otherScore : 0 });
        }
        const last = results.slice(-5);
        const injuries = (injuryFeed.injuries || [])
          .find(group => String(group.id) === String(id) || teamsMatch(group.displayName, competitor.team?.displayName))
          ?.injuries?.filter(injury => /out|doubtful|questionable|day-to-day/i.test(injury.status || ""))
          .slice(0, 4)
          .map(injury => ({ player: injury.athlete?.displayName || "", status: injury.status || "" })) || [];
        teams[competitor.homeAway] = {
          name: competitor.team?.displayName || "",
          overall: record("overall") || record("total"),
          venue: competitor.homeAway === "home" ? record("home") : record("road"),
          lastFive: { wins: last.filter(game => game.won).length, draws: last.filter(game => game.draw).length, games: last.length },
          streak: (() => {
            let count = 0;
            for (let index = results.length - 1; index >= 0 &&
              results[index].won === results[results.length - 1].won &&
              results[index].draw === results[results.length - 1].draw; index -= 1) count += 1;
            return results.length ? { won: results[results.length - 1].won, draw: results[results.length - 1].draw, count } : null;
          })(),
          avgMargin: last.length ? last.reduce((sum, game) => sum + game.margin, 0) / last.length : 0,
          injuries
        };
      }));
      await sendJson(response, 200, { sport, teams, venue: event.competitions[0].venue?.fullName || "" });
      return;
    }

    if (url.pathname === "/api/live-scores") {
      const sport = url.searchParams.get("sport") || "";
      const date = url.searchParams.get("date") || "";
      const espnSport = tennisSupport.isTennis(sport) ? `tennis/${tennisSupport.tour(sport)}` : espnScoreboardSports[sport];
      if (!espnSport) {
        await sendJson(response, 400, { error: "Live scores are not supported for this sport." });
        return;
      }
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
        await sendJson(response, 400, { error: "Provide a valid scoreboard date." });
        return;
      }

      const scoreboardUrl = new URL(
        `https://site.api.espn.com/apis/site/v2/sports/${espnSport}/scoreboard`
      );
      scoreboardUrl.searchParams.set("dates", date.replace(/-/g, ""));
      const scoreboard = await fetchEspnJson(scoreboardUrl);
      if (tennisSupport.isTennis(sport)) {
        const oddsEvents = await fetchOddsApi(`sports/${encodeURIComponent(sport)}/events/`, {});
        const events = tennisSupport.matches(scoreboard).flatMap(({ match }) => {
          const names = (match.competitors || []).map(item => item.athlete?.displayName);
          if (names.length !== 2 || names.some(name => !name)) return [];
          const namesKey = names.map(tennisSupport.nameKey).sort().join("|");
          const matchingOdds = oddsEvents.filter(event => [event.home_team, event.away_team].map(tennisSupport.nameKey).sort().join("|") === namesKey);
          if (matchingOdds.length !== 1) return [];
          const game = tennisSupport.matchGame(scoreboard, sport, matchingOdds[0].home_team, matchingOdds[0].away_team);
          if (!game) return [];
          const team = item => ({ name: item.name, abbreviation: "", logo: "", score: item.score ?? "" });
          return [{ sport, id: game.id, date: game.date, state: game.state, status: game.periodLabel,
            period: game.period, clock: "", home: team(game.teams[0]), away: team(game.teams[1]) }];
        });
        return sendJson(response, 200, { sport, events });
      }
      const events = (scoreboard.events || []).map(event => {
        const competition = event.competitions?.[0];
        const competitors = competition?.competitors || [];
        const home = competitors.find(team => team.homeAway === "home");
        const away = competitors.find(team => team.homeAway === "away");
        const status = competition?.status || event.status || {};
        const statusType = status.type || {};
        const teamSummary = team => team ? {
          name: team.team?.displayName || team.team?.name || "",
          abbreviation: team.team?.abbreviation || "",
          logo: team.team?.logo || team.team?.logos?.[0]?.href || "",
          score: team.score ?? ""
        } : null;
        return {
          sport,
          id: event.id,
          date: event.date || "",
          state: statusType.state || "pre",
          status: statusType.shortDetail || statusType.detail || statusType.description || "",
          period: status.period || 0,
          clock: status.displayClock || "",
          home: teamSummary(home),
          away: teamSummary(away)
        };
      }).filter(event => event.home && event.away);
      await sendJson(response, 200, { sport, events });
      return;
    }

    if (url.pathname === "/api/live-game") {
      const sport = url.searchParams.get("sport") || "";
      const date = url.searchParams.get("date") || "";
      const home = url.searchParams.get("home") || "";
      const away = url.searchParams.get("away") || "";
      const espnSport = tennisSupport.isTennis(sport) ? `tennis/${tennisSupport.tour(sport)}` : espnScoreboardSports[sport];
      if ((!liveGameSports.has(sport) && !tennisSupport.isTennis(sport)) || !espnSport) {
        await sendJson(response, 400, {
          error: "Choose a supported basketball, hockey, baseball, football or soccer league."
        });
        return;
      }
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !home || !away || home.length > 100 || away.length > 100) {
        await sendJson(response, 400, { error: "Provide a valid game date and teams." });
        return;
      }

      try {
        await sendJson(response, 200, await fetchLiveGame(sport, date, home, away));
      } catch (error) {
        if (!error.noGame) throw error;
        await sendJson(response, 404, { error: error.message });
      }
      return;
    }

    if (url.pathname === "/game") {
      const html = await readFile(join(directory, "game.html"));
      response.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store"
      });
      response.end(html);
      return;
    }

    if (url.pathname === "/" || url.pathname === "/index.html") {
      const html = await readFile(join(directory, "index.html"));
      response.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store"
      });
      response.end(html);
      return;
    }

    const soundMatch = url.pathname.match(/^\/sounds\/([\w-]+\.(mp3|wav|ogg|m4a))$/i);
    if (soundMatch) {
      const types = { mp3: "audio/mpeg", wav: "audio/wav", ogg: "audio/ogg", m4a: "audio/mp4" };
      try {
        const audio = await readFile(join(directory, "sounds", soundMatch[1]));
        response.writeHead(200, {
          "Content-Type": types[soundMatch[2].toLowerCase()],
          "Cache-Control": "no-cache"
        });
        response.end(audio);
      } catch {
        response.writeHead(404);
        response.end("Not found");
      }
      return;
    }

    if (url.pathname.startsWith("/api/")) return await sendJson(response, 404, { error: "Not found." });
    return await sendPage(response, 404, "404.html");
  } catch (error) {
    console.error("Request failed:", error.message);
    if ((url.pathname === "/admin" || url.pathname.startsWith("/api/admin/") ||
         url.pathname === "/api/notifications" || url.pathname === "/api/account/support-data") && !error.status) {
      return await sendJson(response, 503, { error: "This data is temporarily unavailable. Please try again." });
    }
    await sendJson(response, error.status || 502, {
      error: error.message || "Unable to retrieve odds."
    });
  }
});

const host = process.env.HOST || "127.0.0.1";
server.listen(port, host, () => {
  console.log(`Odds demo running at http://${host}:${port}`);
  startPushChecker(async (sport, date, home, away) => {
    const params = new URLSearchParams({ sport, date, home, away });
    const reply = await fetch(`http://127.0.0.1:${port}/api/live-game?${params}`, { headers: { "x-wb-internal": internalToken } });
    if (!reply.ok) throw new Error(`live-game ${reply.status}`);
    return reply.json();
  }, parlayAlerts.suggestionAlertsPaused || parlayAlerts.suggestionsPaused ? null : parlayForAlerts);
});

// Render stops the old instance with SIGTERM on every deploy: finish the requests in flight, then exit.
let shuttingDown = false;
function shutDown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`${signal} received, closing the server.`);
  server.close(() => process.exit(0));
  server.closeIdleConnections();
  setTimeout(() => process.exit(0), 8000).unref();
}
process.on("SIGTERM", () => shutDown("SIGTERM"));
process.on("SIGINT", () => shutDown("SIGINT"));
// One failed background task (an odds refresh, a phone alert) must not take the whole site down.
process.on("unhandledRejection", error => console.error("Unhandled rejection:", error?.stack || error));
