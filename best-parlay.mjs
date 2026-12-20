// The "Best parlay" at the top of the board: the strongest player-prop Overs and Unders at one sportsbook. While games are
// in progress it is built from them alone, using each player's live box score; otherwise from the next few hours.
// Pure functions only; server.mjs fetches and caches provider data.

import soccerSupport from "./soccer.js";
import tennisSupport from "./tennis.js";
import moneylineSupport from "./moneyline.js";
import { analyzeWorkloadCompetition } from "./workload-competition.mjs";
import parlayAlerts from "./parlay-alerts.js";
const minute = 60_000;
const hour = 60 * minute;

// Core markets per sport. Each one has a live tracker stat, and the first is the market guests can open.
export const bestParlayMarkets = parlayAlerts.supportedMarkets(soccerSupport);

// Game-level Over/Unders join the parlay flow as "players": the whole game (keyed by the matchup) or one team.
export const scoreParlayMarkets = new Set(["totals", "team_totals"]);
// The Odds API names game total ladders "alternate_{market}"; adapters may use "{market}_alternate".
const alternateKeysFor = market => (scoreParlayMarkets.has(market) ? [`${market}_alternate`, `alternate_${market}`] : [`${market}_alternate`]);
const scoreUnit = sport => (tennisSupport.isTennis(sport) ? "games" : sport === "icehockey_nhl" || soccerSupport.isSoccer(sport) ? "goals" : sport === "baseball_mlb" ? "runs" : "points");

// The sportsbooks offered in the app's sportsbook pickers.
export const parlayBooks = new Set([
  "draftkings", "fanduel", "betmgm", "williamhill_us", "fanatics", "espnbet", "betrivers",
  "hardrockbet", "ballybet", "bovada", "betonlineag", "mybookieag", "lowvig", "betus"
]);

export const parlayRules = {
  maxLegs: 8,
  // The next-best legs sent along, so a player the user removes is replaced right away.
  alternateLegs: 8,
  maxGames: 8,
  liveWindow: 5 * hour,
  upcomingWindow: 12 * hour,
  staleQuote: 20 * minute,
  // In-play lines move every minute; a book that stopped updating has suspended or frozen its props.
  liveStaleQuote: 6 * minute,
  minBooks: 2,
  // Only a few books price props in-play, often at different lines, so a live leg may rest on the book alone.
  minLiveBooks: 1,
  minLiveLegs: 2,
  minProbability: 0.5,
  minSuggestionProbability: 0.55,
  // Standard suggestions require -500 or better; Smart pair and live-positive picks need +100 or higher.
  smartMinPrice: 2,
  smartMinProbability: 0.75,
  minPrice: 1.25,
  maxPrice: 3.5,
  minEdge: -0.08
};

// Games in progress (latest start first, so games nearly over drop off first), then starts within 12 hours.
// With nothing that close, the next slate: the first upcoming game and everything within 12 hours of it.
// `pending` holds games past their listed start that haven't begun; they count as starting now.
export function selectSlate(events, now = Date.now(), limit = parlayRules.maxGames, pending = new Set(), fullPeriod = false, timeZone = "UTC") {
  const games = [];
  for (const event of Array.isArray(events) ? events : []) {
    const start = Date.parse(event?.commence_time);
    if (!event?.id || !Number.isFinite(start)) continue;
    const waiting = start <= now && now - start < parlayRules.liveWindow && pending.has(event.id);
    games.push({ event, start, waiting, order: waiting ? now : start });
  }
  const live = games
    .filter(game => !game.waiting && game.start <= now && now - game.start < parlayRules.liveWindow)
    .sort((a, b) => b.start - a.start);
  const future = games.filter(game => game.waiting || game.start > now).sort((a, b) => a.order - b.order);
  let upcoming = fullPeriod ? future : future.filter(game => game.order - now <= parlayRules.upcomingWindow);
  if (fullPeriod) {
    const days = new Map();
    for (const game of upcoming) {
      const day = parlayDateKey(game.order, timeZone);
      if (!days.has(day)) days.set(day, []);
      days.get(day).push(game);
    }
    upcoming = [];
    while ([...days.values()].some(day => day.length)) {
      for (const day of days.values()) if (day.length) upcoming.push(day.shift());
    }
  }
  let scope = live.length ? "live" : "soon";
  if (!live.length && !upcoming.length) {
    if (!future.length) return { scope: "none", events: [] };
    upcoming = future.filter(game => game.order - future[0].order <= parlayRules.upcomingWindow);
    scope = "next";
  }
  return {
    scope,
    events: [...live, ...upcoming].slice(0, limit).map(game => ({ ...game.event, live: !game.waiting && game.start <= now }))
  };
}

function parlayDateKey(value, timeZone) {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(value);
  const part = type => parts.find(item => item.type === type).value;
  return `${part("year")}-${part("month")}-${part("day")}`;
}

export function filterParlayPeriod(events, now, period, timeZone) {
  const today = parlayDateKey(now, timeZone);
  const current = new Date(`${today}T00:00:00Z`);
  const start = new Date(current);
  start.setUTCDate(start.getUTCDate() - start.getUTCDay());
  const end = new Date(start);
  end.setUTCDate(end.getUTCDate() + 6);
  const first = period === "today" ? today : start.toISOString().slice(0, 10);
  const last = period === "today" ? today : end.toISOString().slice(0, 10);
  return events.filter(event => {
    const time = Date.parse(event?.commence_time);
    if (!Number.isFinite(time)) return false;
    const day = parlayDateKey(time, timeZone);
    return day >= first && day <= last;
  });
}

// Prices for games in progress or about to start move fastest; games hours away refresh less often to save quota.
export function propsTtlMs(start, now = Date.now()) {
  const until = Number(start) - now;
  if (!Number.isFinite(until) || until <= 0) return 5 * minute;
  if (until <= hour) return 8 * minute;
  if (until <= 6 * hour) return 15 * minute;
  return 30 * minute;
}

function nameWords(name) {
  const words = String(name || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/['’`.]/g, "")
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  while (words.length > 2 && /^(jr|sr|ii|iii|iv|v)$/.test(words[words.length - 1])) words.pop();
  return words;
}

// "Jaren Jackson Jr." and "Jaren Jackson" match, as do accented and unaccented spellings.
export function normalizePlayerName(name) {
  return nameWords(name).join("");
}

// Everyone on the injury report except players listed as probable (or active again).
export function injuredPlayers(report) {
  const names = new Set();
  for (const injury of report?.injuries || []) {
    if (/^(probable|active)$/i.test(String(injury?.status || "").trim())) continue;
    const name = normalizePlayerName(injury?.name);
    if (name) names.add(name);
  }
  return names;
}

// ---- Live reads: what a player's box score says about his pick while the game is on ----

const liveClockShapes = {
  basketball_nba: { periods: 4, length: 12, prefix: "Q" },
  basketball_wnba: { periods: 4, length: 10, prefix: "Q" },
  icehockey_nhl: { periods: 3, length: 20, prefix: "P" },
  americanfootball_nfl: { periods: 4, length: 15, prefix: "Q" },
  americanfootball_ncaaf: { periods: 4, length: 15, prefix: "Q" }
};

// Usual share of the game a starter / bench player spends on the floor, and the foul-out count.
const hoopsShapes = {
  basketball_nba: { starter: 0.7, bench: 0.4, foulOut: 6 },
  basketball_wnba: { starter: 0.72, bench: 0.4, foulOut: 6 }
};

const liveStatNames = {
  player_points: "PTS", player_rebounds: "REB", player_assists: "AST", player_shots_on_goal: "SOG",
  player_total_saves: "saves", batter_hits: "H", batter_hits_runs_rbis: "H+R+RBI", pitcher_strikeouts: "K",
  player_pass_yds: "pass yds", player_rush_yds: "rush yds", player_reception_yds: "rec yds"
};

const positionNames = { G: ["guard", "guards"], F: ["forward", "forwards"], C: ["center", "centers"] };

const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
const round1 = value => Math.round(value * 10) / 10;
const round2 = value => Math.round(value * 100) / 100;

function clockMinutes(clock) {
  const text = String(clock ?? "").trim();
  if (text.includes(":")) {
    const [minutes, seconds] = text.split(":").map(Number);
    return (Number.isFinite(minutes) ? minutes : 0) + (Number.isFinite(seconds) ? seconds : 0) / 60;
  }
  const seconds = Number.parseFloat(text);
  return Number.isFinite(seconds) ? seconds / 60 : 0;
}

// Where a game in progress stands: a short clock label, the regulation minutes (innings in baseball) left, the
// share played, and whether it is too late for a new leg (overtime, extra innings or the final minutes).
export function liveClock(sport, game) {
  if (game?.state !== "in") return null;
  if (soccerSupport.isSoccer(sport)) {
    const matchClock = soccerSupport.clock(game);
    if (matchClock.remaining === null) return null;
    return { label: matchClock.label, left: matchClock.remaining, unit: "min",
      progress: Math.min(1, matchClock.elapsed / 90), late: matchClock.elapsed >= 85 || Number(game.period) > 2 };
  }
  const period = Math.max(1, Math.floor(Number(game.period)) || 1);
  const detail = String(game.periodLabel || "").trim();
  if (sport === "baseball_mlb") {
    let left = 10 - period;
    if (/^(mid|bot)/i.test(detail)) left = 9.5 - period;
    else if (/^end/i.test(detail)) left = 9 - period;
    left = Math.max(0, left);
    return { label: detail || `Inning ${period}`, left, unit: "inn", progress: round2(Math.min(1, (9 - left) / 9)), late: left < 1.5 };
  }
  const shape = liveClockShapes[sport];
  if (!shape) return null;
  const total = shape.periods * shape.length;
  const overtime = period > shape.periods;
  const left = overtime ? 0 : (shape.periods - period) * shape.length + Math.min(shape.length, clockMinutes(game.clock));
  const extra = period - shape.periods;
  const name = overtime ? `${extra > 1 ? extra : ""}OT` : `${shape.prefix}${period}`;
  let label = `${name} ${String(game.clock || "").trim()}`.trim();
  if (/half/i.test(detail)) label = "Halftime";
  else if (/^end|intermission/i.test(detail)) label = `End of ${name}`;
  return { label, left: round1(left), unit: "min", progress: round2(Math.min(1, (total - left) / total)), late: overtime || left < total * 0.08 };
}

function statReader(stats) {
  const values = new Map();
  for (const stat of Array.isArray(stats) ? stats : []) {
    const label = String(stat?.label || "").trim().toLowerCase();
    if (label && !values.has(label)) values.set(label, String(stat.value ?? ""));
  }
  const text = label => values.get(label.toLowerCase()) ?? "";
  const number = label => {
    const value = Number.parseFloat(text(label));
    return Number.isFinite(value) ? value : null;
  };
  return { text, number };
}

// The box-score number a market settles on (ESPN labels, as /api/live-game returns them).
function liveStatValue(sport, market, stats) {
  if (soccerSupport.isSoccer(sport)) return stats.number(soccerSupport.marketStats[market] || "");
  const sum = (...labels) => {
    let total = 0;
    for (const label of labels) {
      const value = stats.number(label);
      if (value === null) return null;
      total += value;
    }
    return total;
  };
  switch (market) {
    case "player_points": return sport === "icehockey_nhl" ? sum("G", "A") : stats.number("PTS");
    case "player_rebounds": return stats.number("REB");
    case "player_assists": return stats.number(sport === "icehockey_nhl" ? "A" : "AST");
    case "player_shots_on_goal": return stats.number("S");
    case "player_total_saves": return stats.number("SV");
    case "batter_hits": return stats.number("Batting H");
    case "batter_hits_runs_rbis": return sum("Batting H", "Batting R", "Batting RBI");
    case "pitcher_strikeouts": return stats.number("Pitching K");
    case "player_pass_yds": return stats.number("passing YDS");
    case "player_rush_yds": return stats.number("rushing YDS");
    case "player_reception_yds": return stats.number("receiving YDS");
    default: return null;
  }
}

// The player's box-score entry, matched by full name or, when the feeds spell a first name differently
// ("Nic" / "Nicolas"), by surname and first initial if only one player in the game fits.
function findLivePlayer(game, player) {
  const teams = Array.isArray(game?.teams) ? game.teams : [];
  const wanted = nameWords(player);
  if (!wanted.length) return null;
  const entries = teams.flatMap(team => (Array.isArray(team?.players) ? team.players : [])
    .map(athlete => ({ team, athlete, words: nameWords(athlete?.name) })));
  let match = entries.filter(entry => entry.words.join("") === wanted.join(""));
  if (!match.length && wanted.length > 1) {
    const last = wanted[wanted.length - 1];
    match = entries.filter(entry => entry.words.length > 1 && entry.words[entry.words.length - 1] === last &&
      entry.words[0][0] === wanted[0][0]);
  }
  if (match.length !== 1) return null;
  const { team, athlete } = match[0];
  return { team, athlete, opponent: teams.find(other => other !== team) || null };
}

function positionGroup(position) {
  const text = String(position || "").toUpperCase();
  return text.includes("G") ? "G" : text.includes("C") ? "C" : "F";
}

function observedResponsibility(sport, market, team, current) {
  const total = (Array.isArray(team.players) ? team.players : []).reduce((sum, other) =>
    sum + (liveStatValue(sport, market, statReader(other?.stats)) || 0), 0);
  return total > 0 ? current / total : null;
}

function timeLeftText(read) {
  if (read.unit !== "inn") return `${Math.max(1, Math.round(read.left))} min`;
  const whole = Math.floor(read.left);
  const half = read.left - whole >= 0.25;
  if (!whole) return "½ inning";
  return `${whole}${half ? "½" : ""} inning${whole === 1 && !half ? "" : "s"}`;
}

function paceNote(read, line, pace, so, side = "over") {
  const done = `${read.current} ${read.stat} ${so}`;
  if (side === "under") return {
    tone: pace === "on" || pace === "hot" ? "good" : "neutral",
    text: `${done} — ${pace === "early" ? "early, his pace is still settling" : pace === "open"
      ? `must stay below ${line} with ${timeLeftText(read)} left`
      : `on pace to stay below ${line}, heading for about ${Math.round(read.projected)}`}`
  };
  if (pace === "hot") return { tone: "good", text: `${done} — ahead of pace, heading for about ${Math.round(read.projected)} (line ${line})` };
  if (pace === "on") return { tone: "good", text: `${done} — on pace for about ${Math.round(read.projected)} (line ${line})` };
  if (pace === "early") return { tone: "neutral", text: `${done} — early, his pace is still settling` };
  return { tone: "neutral", text: `${done} — needs ${read.need} more with ${timeLeftText(read)} left` };
}

function scoreNote(read, hoops) {
  const margin = read.teamScore - read.opponentScore;
  const gap = Math.abs(margin);
  const side = margin === 0 ? "tied" : `${read.team || "his team"} ${margin > 0 ? "up" : "down"} ${gap}`;
  if (gap <= 8) return { tone: "good", text: `Close game, ${side}${hoops ? " — starters stay on the floor" : ""}` };
  const text = side.charAt(0).toUpperCase() + side.slice(1);
  if (gap >= 15) return { tone: "warn", text: `${text}${hoops ? " — the rotation could shorten" : ""}` };
  return { tone: "neutral", text };
}

// Keep the whole substitution history, not just the last 25 display plays.
export function nbaRotationEvents(plays) {
  return (Array.isArray(plays) ? plays : []).flatMap(play => {
    const match = /^(.+?) enters the game for (.+)$/.exec(String(play.text || ""));
    const period = Number(play.period?.number);
    const clock = String(play.clock?.displayValue || "");
    if (play.type?.text !== "Substitution" || !match || !Number.isInteger(period) || period < 1 || period > 4 ||
        !/^\d{1,2}:[0-5]\d$/.test(clock) || clockMinutes(clock) > 12) return [];
    return [{ teamId: String(play.team?.id || ""), period, clock, entered: match[1], exited: match[2] }];
  });
}

function shotPair(stats, label) {
  const match = /^(\d+)-(\d+)$/.exec(stats.text(label).trim());
  if (!match || Number(match[1]) > Number(match[2])) return null;
  return { made: Number(match[1]), attempts: Number(match[2]) };
}

function nbaTeamVolume(team) {
  const players = Array.isArray(team?.players) ? team.players : [];
  if (players.length < 5) return null;
  let attempts = 0, misses = 0, possessions = 0;
  for (const player of players) {
    const stats = statReader(player.stats);
    const fg = shotPair(stats, "FG"), ft = shotPair(stats, "FT");
    const offensive = stats.number("OREB"), turnovers = stats.number("TO");
    if (!fg || !ft || offensive === null || turnovers === null || offensive < 0 || turnovers < 0) return null;
    attempts += fg.attempts;
    misses += fg.attempts - fg.made;
    possessions += fg.attempts + 0.44 * ft.attempts - offensive + turnovers;
  }
  return possessions > 0 ? { attempts, misses, possessions } : null;
}

function nbaPerformanceRead({ market, line, game, clock, found, stats, read, side }) {
  const { athlete, team, opponent } = found;
  const under = side === "under";
  const elapsed = 48 - clock.left;
  const minuteText = stats.text("MIN").trim();
  const minutes = /^\d+:[0-5]\d$/.test(minuteText)
    ? Number(minuteText.split(":")[0]) + Number(minuteText.split(":")[1]) / 60
    : /^\d+(?:\.\d+)?$/.test(minuteText) ? Number(minuteText) : null;
  const fouls = stats.number("PF");
  const period = Number(game.period);
  const scoresKnown = [team.score, opponent?.score].every(score =>
    score !== null && score !== undefined && String(score).trim() !== "" && Number.isInteger(Number(score)) && Number(score) >= 0);
  if (minutes === null || minutes < 0 || minutes > elapsed + 1 || !Number.isInteger(fouls) || fouls < 0 || fouls > 6 ||
      !scoresKnown || !Number.isInteger(period) || period < 1 ||
      !/^(?:\d{1,2}:[0-5]\d(?:\.\d+)?|\d+(?:\.\d+)?)$/.test(String(game.clock)) ||
      clockMinutes(game.clock) > 12 || typeof athlete.starter !== "boolean" || athlete.starterConfirmed === false ||
      !Number.isInteger(read.current) || read.current < 0) return { skip: "unverified" };

  const unavailable = (player, playerTeam) => {
    if (player.ejected === true || (statReader(player.stats).number("PF") ?? 0) >= 6) return true;
    if (player.onCourt !== false || player.onCourtConfirmed === false) return false;
    return (game.injuries || []).some(injury => injury.teamId === playerTeam.id &&
      normalizePlayerName(injury.name) === normalizePlayerName(player.name) && /^out$/i.test(injury.status) &&
      Date.parse(injury.reportedAt) >= Date.parse(game.date) && Date.parse(injury.reportedAt) <= Date.parse(game.updatedAt));
  };
  if (unavailable(athlete, team)) return { skip: "removed" };
  const quarter = clockMinutes(game.clock) === 0 ? Math.min(4, period + 1) : period;
  const foulLimit = quarter + 1;
  if (!under && fouls >= foulLimit) return { skip: "fouls" };
  if (period === 1) return { skip: "settling" };
  if (minutes < 6) return { skip: "minutes" };
  const gap = Math.abs(read.teamScore - read.opponentScore);
  if (period === 4 && clockMinutes(game.clock) <= 6 && gap <= 8) return { skip: "volatile" };
  const starter = athlete.starter === true;
  const onCourt = athlete.onCourtConfirmed === false ? null : athlete.onCourt;
  const blowout = (gap >= 20 && clock.left <= 18) || (gap >= 15 && clock.left <= 12);
  if (starter && blowout && !under) return { skip: "blowout" };
  const oneAway = fouls >= 3 && fouls === foulLimit - 1;
  const foulFactor = fouls >= foulLimit ? 0.7 : oneAway ? 0.88 : 1;
  let share = clamp((minutes + (starter ? 0.7 : 0.4) * 12) / (elapsed + 12), 0, 1);
  if (share < 0.35) return { skip: "minutes" };
  const substitutions = (game.rotation || []).filter(event => event.teamId && event.teamId === team.id &&
    (normalizePlayerName(event.entered) === normalizePlayerName(athlete.name) ||
      normalizePlayerName(event.exited) === normalizePlayerName(athlete.name)))
    .map(event => ({ ...event, elapsed: (event.period - 1) * 12 + 12 - clockMinutes(event.clock) }))
    .filter(event => event.elapsed <= elapsed)
    .sort((a, b) => a.elapsed - b.elapsed);
  const lastSub = substitutions.at(-1);
  const entered = lastSub && normalizePlayerName(lastSub.entered) === normalizePlayerName(athlete.name);
  const quarterEntry = onCourt === true && entered && lastSub.period === period &&
    [2, 4].includes(period) && clockMinutes(lastSub.clock) >= 10;
  const extendedRest = onCourt === false && lastSub && !entered && elapsed - lastSub.elapsed >= 4;
  share = clamp(share + (quarterEntry ? 0.05 : extendedRest ? -0.08 : 0), 0, 1);
  const remainingMinutes = Math.min(clock.left, clock.left * share * foulFactor *
    (starter && blowout ? 0.65 : starter && gap <= 8 ? 1.04 : 1));
  const baselineRate = line / Math.max(12, share * 48);
  let rate = (read.current + baselineRate * 10) / (minutes + 10);
  const fg = shotPair(stats, "FG"), threes = shotPair(stats, "3PT"), ft = shotPair(stats, "FT");
  let volumeFit = 0;
  let opportunityPoints = null;
  // Conservative conversion anchors damp hot/cold shooting; they are not player-specific forecasts.
  if (market === "player_points" && fg && threes && ft && threes.attempts <= fg.attempts) {
    opportunityPoints = (fg.attempts - threes.attempts) * 0.45 * 2 + threes.attempts * 0.35 * 3 + ft.attempts * 0.75;
    const volumeRate = (opportunityPoints + baselineRate * 10) / (minutes + 10);
    rate = (rate + volumeRate) / 2;
    volumeFit = clamp((volumeRate / baselineRate - 1) * 0.045, -0.03, 0.035);
  }
  const projected = read.current + rate * remainingMinutes;
  const ratio = projected / line;
  if (under ? ratio >= 1 : ratio < 1) return { skip: under ? "ahead" : "behind" };
  const responsibility = observedResponsibility("basketball_nba", market, team, read.current);
  const teamVolume = nbaTeamVolume(team), opponentVolume = nbaTeamVolume(opponent);
  const possessions = teamVolume && opponentVolume ? (teamVolume.possessions + opponentVolume.possessions) / 2 : null;
  const pacePer48 = possessions === null ? null : possessions / elapsed * 48;
  const shotShare = fg && teamVolume?.attempts > 0 ? fg.attempts / teamVolume.attempts : null;
  const departures = (team.players || []).filter(player => player !== athlete &&
    (statReader(player.stats).number("MIN") ?? 0) > 0 && unavailable(player, team));
  const leadingDepartures = departures.filter(player => player.starter === true ||
    (shotPair(statReader(player.stats), "FG")?.attempts ?? 0) >= 4 || (statReader(player.stats).number("AST") ?? 0) >= 2);
  const bench = (team.players || []).filter(player => player !== athlete && player.starter === false &&
    positionGroup(player.position) === positionGroup(athlete.position) &&
    (statReader(player.stats).number("MIN") ?? 0) > 0 && !unavailable(player, team)).length;
  const assistsKnown = (team.players || []).length >= 5 &&
    team.players.every(player => statReader(player.stats).number("AST") !== null);
  const roleOpportunity = onCourt === true && leadingDepartures.length > 0 &&
    (market === "player_points" ? shotShare >= 0.2 : market === "player_assists" && assistsKnown && responsibility >= 0.25);
  const exposure = clamp((remainingMinutes / clock.left - 0.55) * 0.1, -0.04, 0.035) - Math.min(bench, 3) * 0.003;
  const paceFit = clamp((under ? 1 - ratio : ratio - 1) * 0.2, -0.04, 0.05);
  const paceAdjustment = pacePer48 === null ? 0 : clamp((pacePer48 / 100 - 1) * 0.03, -0.008, 0.008);
  let bonus = clamp(paceFit + (under ? -1 : 1) * (exposure + volumeFit + paceAdjustment + (roleOpportunity ? 0.008 : 0)), -0.12, 0.12);
  if (period === 4) bonus *= 0.5;
  const pace = under ? ratio <= 0.88 ? "hot" : "on" : ratio >= 1.12 ? "hot" : "on";
  const result = {
    ...read, model: "nba-context", side, minutes: round1(minutes), elapsed: round1(elapsed), fouls, foulLimit,
    starter, onCourt, bench, remainingMinutes: round1(remainingMinutes), projected: round1(projected), pace,
    responsibility: responsibility === null ? null : round4(responsibility),
    shotShare: shotShare === null ? null : round4(shotShare), pacePer48: pacePer48 === null ? null : round1(pacePer48),
    rotation: quarterEntry ? "quarter-entry" : extendedRest ? "extended-rest" : "unconfirmed",
    unavailableTeammates: departures.map(player => player.name)
  };
  const notes = [
    paceNote(result, line, pace, `in ${round1(minutes)} min`, side),
    { tone: "neutral", text: `Minutes: about ${Math.round(remainingMinutes)} more estimated from observed playing time, score and foul risk; not a confirmed rotation.` },
    { tone: fouls >= foulLimit || oneAway ? "warn" : "neutral", text: `Fouls: ${fouls}; ${fouls >= foulLimit ? "elevated bench risk reduces expected minutes" : oneAway ? "one more reaches this quarter's caution threshold" : "below this quarter's caution threshold"}.` },
    { tone: blowout ? "warn" : "neutral", text: blowout
      ? `Score: ${gap}-point gap. ${starter ? "Starter minutes are discounted; this supports an Under, not a guaranteed early exit" : "Bench minutes can rise in a blowout, but no automatic extra minutes are assumed"}.`
      : gap <= 8 ? `Score: ${gap}-point game; competitive minutes may continue, but the closing lineup is not confirmed.`
        : `Score: ${gap}-point gap; monitor whether the game stays competitive.` },
    { tone: extendedRest ? "warn" : "neutral", text: quarterEntry
      ? `Rotation: entered at Q${lastSub.period} ${lastSub.clock} and is on court now; a modest minutes adjustment, not a predicted stagger.`
      : extendedRest ? "Rotation: a recorded substitution and at least four minutes on the bench reduce the minutes estimate."
        : "Rotation: no confirmed current quarter-start stint. Substitute readiness and future check-ins are not available." }
  ];
  notes.push({ tone: "neutral", text: `Bench competition: ${bench} other same-position substitutes have played. This is observed participation, not a forecast of who checks in next.` });
  if (market === "player_points") notes.push({ tone: "neutral", text: fg
    ? `Shot volume: ${fg.attempts} field-goal attempts, ${fg.made} made${ft ? `, ${ft.attempts} free-throw attempts` : ""}${shotShare === null ? "" : `; ${Math.round(shotShare * 100)}% of team FGA`}. ${opportunityPoints === null ? "Incomplete shot detail; no shooting-efficiency adjustment." : "Hot/cold conversion is damped; misses do not guarantee a rebound in scoring."}`
    : "Shot volume unavailable; no shooting-efficiency adjustment." });
  if (market === "player_assists") notes.push({ tone: "neutral", text: `${read.current} recorded assists${responsibility === null ? "" : ` (${Math.round(responsibility * 100)}% of team assists)`}. Potential assists, touches and teammates' missed assisted shots are not available; no extra assists are assumed.` });
  if (market === "player_rebounds") notes.push({ tone: "neutral", text: `${read.current} recorded rebounds${teamVolume && opponentVolume ? `; ${teamVolume.misses + opponentVolume.misses} missed field goals across both teams` : ""}. Rebound chances and player positioning are not available; missed shots are not individual chances.` });
  notes.push({ tone: "neutral", text: pacePer48 === null
    ? "Possession pace unavailable: incomplete team shot, free-throw, offensive-rebound or turnover data. Score alone is not used as pace."
    : `Possession pace: about ${Math.round(pacePer48)} per team per 48 minutes, estimated from FGA + 0.44 x FTA - OREB + TO, not the score. This is a box-score proxy.` });
  if (departures.length) notes.push({ tone: "warn", text: `Availability: ${departures.map(player => player.name).join(", ")} unavailable after participating. ${roleOpportunity ? "This player has an observed workload that may absorb some opportunity; redistribution is not confirmed." : "No automatic usage increase without supporting workload."}` });
  const opponentDepartures = (opponent?.players || []).filter(player => unavailable(player, opponent));
  notes.push({ tone: "neutral", text: `${opponentDepartures.length ? `Matchup: ${opponentDepartures.map(player => player.name).join(", ")} unavailable. ` : "Matchup: "}Defensive assignments, switches and coverage changes are not verified; no matchup boost is assumed.` });
  notes.push({ tone: period === 4 ? "warn" : "neutral", text: period === 4
    ? "Fourth-quarter volatility: fouling, free throws and closing lineups can change quickly. The live adjustment is halved; close games inside six minutes are excluded."
    : "Timing: first-quarter picks are withheld. Second/third-quarter observations are steadier, not certainty." });
  return { read: { ...result, notes }, bonus: round4(bonus) };
}

// Basketball: his scoring rate blended with the line's, over the minutes he is likely to get. Players in foul
// trouble, on limited minutes, in a blowout or behind the pace the line needs are left out.
function basketballRead({ sport, market, line, game, clock, found, stats, read, side = "over", performance = false }) {
  const shape = hoopsShapes[sport];
  const clockShape = liveClockShapes[sport];
  const total = clockShape.periods * clockShape.length;
  const under = side === "under";
  const { athlete, team } = found;
  if (performance && (stats.number("MIN") === null || stats.number("PF") === null)) return { skip: "unverified" };
  const minutes = Math.max(0, stats.number("MIN") ?? 0);
  const fouls = Math.max(0, stats.number("PF") ?? 0);
  const starter = athlete.starter === true;
  const onCourt = athlete.onCourt === true;
  const period = Math.max(1, Math.floor(Number(game.period)) || 1);
  // Coaches sit players with 2 fouls in the 1st quarter, 3 in the 2nd, 4 in the 3rd and 5 in the 4th; at a
  // break the next quarter's limit applies.
  const quarter = clockMinutes(game.clock) <= 0 ? period + 1 : period;
  const foulLimit = Math.min(quarter, clockShape.periods) + 1;
  if (!under && (fouls >= shape.foulOut || fouls >= foulLimit)) return { skip: "fouls" };
  const gap = Math.abs(read.teamScore - read.opponentScore);
  if ((gap >= 20 && clock.left <= total * 0.25) || (gap >= 25 && clock.left <= total * 0.5)) return { skip: "blowout" };
  const elapsed = Math.max(0, total - clock.left);
  const share = clamp((minutes + (starter ? shape.starter : shape.bench) * 12) / (elapsed + 12), 0, 1);
  const early = elapsed < total * 0.125 || (minutes < 3 && elapsed < total * 0.25);
  if (!early && share < 0.35) return { skip: "minutes" };
  // Already playing most of the minutes, he is not losing them to the bench.
  const heavy = !early && minutes >= elapsed * 0.65;
  const group = positionGroup(athlete.position);
  // Bench players at his position who have played: the ones who can take his minutes.
  const bench = (Array.isArray(team.players) ? team.players : []).filter(other => other !== athlete &&
    other?.starter !== true && positionGroup(other?.position) === group && (statReader(other?.stats).number("MIN") ?? 0) > 0).length;
  const oneAway = fouls >= 3 && fouls === foulLimit - 1;
  const rate = (read.current + (line / Math.max(total * 0.25, share * total)) * 10) / (minutes + 10);
  // One foul from trouble, he is likely to sit for part of what is left.
  const reducedMinutes = oneAway || (performance && fouls >= foulLimit);
  const foulMinutesFactor = performance && fouls >= shape.foulOut ? 0 : reducedMinutes ? 0.85 : 1;
  const projected = read.current + rate * clock.left * share * foulMinutesFactor;
  const ratio = projected / line;
  if (under ? (early ? ratio > 1.2 : ratio >= 1) : (early ? ratio < 0.8 : ratio < 1)) return { skip: under ? "ahead" : "behind" };
  const pace = early ? "early" : under ? ratio <= 0.88 ? "hot" : "on" : ratio >= 1.12 ? "hot" : "on";
  let bonus = early ? 0 : clamp((ratio - 1) * 0.2, -0.04, 0.05);
  bonus += fouls === 0 ? 0.012 : fouls === 1 ? 0.008 : fouls === 2 ? 0.003 : -0.006;
  bonus += clamp((share - 0.55) * 0.06, -0.012, 0.015);
  if (starter) bonus += 0.004;
  bonus += bench === 0 ? 0.008 : bench === 1 ? 0.003 : heavy ? 0 : -0.005 * Math.min(3, bench - 1);
  bonus += gap <= 8 ? 0.004 : gap >= 15 ? -0.008 : 0;
  if (under) bonus *= -1;
  const responsibility = observedResponsibility(sport, market, team, read.current);
  const [made, tried] = stats.text("FG").split("-").map(Number);
  const shooting = market === "player_points" && tried >= 4 && made >= 0 && made <= tried
    ? made / tried : null;
  const remainingMinutes = clock.left * share * foulMinutesFactor;
  if (performance) {
    const paceFit = early ? 0 : clamp((under ? 1 - ratio : ratio - 1) * 0.2, -0.04, 0.05);
    const exposure = clamp((share - 0.55) * 0.08, -0.025, 0.025) +
      (fouls === 0 ? 0.015 : fouls === 1 ? 0.01 : oneAway ? -0.025 : fouls >= foulLimit ? -0.04 : 0) +
      (starter ? 0.005 : 0) + (onCourt ? 0.005 : 0) +
      (bench === 0 ? 0.012 : bench === 1 ? 0.004 : heavy ? 0 : -0.008 * Math.min(3, bench - 1)) +
      (gap <= 8 ? 0.005 : gap >= 15 ? -0.01 : 0);
    const production = (responsibility === null || early ? 0 : clamp((responsibility - 0.2) * 0.06, -0.012, 0.02)) +
      (shooting === null ? 0 : clamp((shooting - 0.45) * 0.04, -0.015, 0.015));
    bonus = clamp(paceFit + (under ? -1 : 1) * (exposure + production), -0.12, 0.12);
  }
  const result = {
    ...read, side, minutes, elapsed: round1(elapsed), fouls, foulLimit, starter, onCourt, bench, position: group,
    projected: round1(projected), pace,
    ...(performance ? { remainingMinutes: round1(remainingMinutes), responsibility: responsibility === null ? null : round4(responsibility) } : {})
  };
  const notes = [paceNote(result, line, pace, `in ${Math.round(minutes)} min`, side)];
  if (market === "player_points") {
    const [made, tried] = stats.text("FG").split("-").map(Number);
    if (Number.isFinite(made) && Number.isFinite(tried) && tried >= 4 && made <= tried) {
      const percent = Math.round((made / tried) * 100);
      notes.push({ tone: percent >= 50 ? "good" : "neutral", text: `Shooting ${made} of ${tried} from the field (${percent}%)` });
    }
  }
  if (fouls === 0) notes.push({ tone: "good", text: "No personal fouls" });
  else if (oneAway) notes.push({ tone: "warn", text: `${fouls} personal fouls — one more puts him in foul trouble` });
  else if (fouls === 1) notes.push({ tone: "good", text: "Only 1 personal foul" });
  else if (performance && fouls >= foulLimit) notes.push({ tone: "warn", text: `${fouls} personal fouls — elevated risk of reduced minutes` });
  else notes.push({ tone: "neutral", text: `${fouls} personal fouls — not in foul trouble` });
  const role = starter ? "Starter" : "Off the bench";
  const where = onCourt ? "on the floor now" : "resting now";
  notes.push(early
    ? { tone: "neutral", text: `${role}, ${where}` }
    : { tone: heavy ? "good" : "neutral", text: `${role}: ${Math.round(minutes)} of ${Math.round(elapsed)} minutes so far, ${where}` });
  const [one, many] = positionNames[group];
  const other = starter ? "" : "other ";
  if (bench === 0) notes.push({ tone: "good", text: `No ${other}bench ${one} has played — little competition for his minutes` });
  else if (bench === 1) notes.push({ tone: "neutral", text: `1 ${other}bench ${one} has played` });
  else if (heavy) notes.push({ tone: "neutral", text: `${bench} ${other}bench ${many} have played, but he is getting most of the minutes` });
  else notes.push({ tone: "warn", text: `${bench} ${other}bench ${many} have played — more competition for minutes` });
  const gameNote = scoreNote(read, true);
  if (performance) gameNote.text = gameNote.text.replace("starters stay on the floor", "starters may stay on the floor");
  notes.push(gameNote);
  if (performance) {
    notes.push({ tone: "neutral", text: `Estimated ${Math.round(remainingMinutes)} more court minutes from his current rotation; coaching decisions can change this.` });
    if (responsibility !== null) notes.push({ tone: "neutral", text: `${Math.round(responsibility * 100)}% of his team's recorded ${read.stat} so far — observed game role, not a guarantee of future usage.` });
    notes.push({ tone: "neutral", text: "Bench competition uses players who have already played at his position. Substitute readiness is not available in the feed." });
  }
  return {
    read: { ...result, notes: under ? notes.map((note, index) => index ? { ...note, tone: "neutral" } : note) : notes },
    bonus: round4(bonus)
  };
}

function footballPlayPlayer(team, text) {
  const matches = (team.players || []).filter(player => {
    const words = nameWords(player.name);
    const parts = String(player.name || "").split(/\s+/);
    const aliases = [player.name, player.shortName, parts.length > 1 ? `${parts[0][0]}.${parts.slice(1).join(" ")}` : "",
      words.length > 1 ? `${words[0][0]}.${words.at(-1)}` : ""].filter(Boolean);
    return aliases.some(alias => {
      const pattern = alias.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s*").replace(/\\\./g, "\\.\\s*");
      return new RegExp(`^${pattern}(?=\\s|\\(|$)`, "i").test(text);
    });
  });
  return matches.length === 1 ? String(matches[0].id || "") : "";
}

// Normalize full drive history before the display feed is trimmed; start.team is the offense, even on turnovers.
export function nflGameContext(rawPlays, teams, period, clock, situation = {}) {
  const elapsed = (Number(period) - 1) * 15 + 15 - clockMinutes(clock);
  const half = Number(period) <= 2 ? 1 : 2;
  const timeouts = Object.fromEntries(teams.map(team => {
    const reported = situation?.[`${team.homeAway}Timeouts`];
    return [team.id, { remaining: Number.isInteger(reported) && reported >= 0 && reported <= 3 ? reported : null,
      source: Number.isInteger(reported) && reported >= 0 && reported <= 3 ? "reported" : "unavailable" }];
  }));
  const unique = new Map();
  for (const play of Array.isArray(rawPlays) ? rawPlays : []) {
    const id = String(play.id || "");
    if (id) unique.set(id, play);
  }
  const plays = [];
  for (const play of [...unique.values()].sort((a, b) => Number(a.sequenceNumber) - Number(b.sequenceNumber))) {
    const quarter = Number(play.period?.number), time = String(play.clock?.displayValue || "");
    if (!Number.isInteger(quarter) || quarter < 1 || quarter > 4 || !/^\d{1,2}:[0-5]\d$/.test(time) ||
        clockMinutes(time) > 15) continue;
    const at = (quarter - 1) * 15 + 15 - clockMinutes(time);
    if (at > elapsed) continue;
    const text = String(play.text || "").replace(/^(?:\([^)]*\)\s*)+/, "").trim();
    const timeout = /^Timeout #([1-3]) by (.+?) at\b/i.exec(text);
    if (timeout && (quarter <= 2 ? 1 : 2) === half) {
      const owners = teams.filter(team => [team.abbreviation, team.name].some(name =>
        name && name.toLowerCase() === timeout[2].toLowerCase()));
      if (owners.length === 1 && timeouts[owners[0].id].source !== "reported") {
        timeouts[owners[0].id] = { remaining: 3 - Number(timeout[1]), source: "numbered timeout log" };
      }
    }
    if (play.isPenalty || /\bno play\b|overturned|reversed|two.point|extra point attempt/i.test(text)) continue;
    const type = String(play.type?.text || "");
    const kind = /^Sack/i.test(type) ? "sack" : /^Pass/i.test(type) ? "pass"
      : /^Rush/i.test(type) ? /\bscrambles?\b/i.test(text) ? "scramble" : "run" : "";
    if (!kind || /\bkneels?\b|\bspik(?:e[sd]?|ing)\b/i.test(text)) continue;
    const teamId = String(play.start?.team?.id ||
      play.teamParticipants?.find(entry => entry.type === "offense")?.id || play.team?.id || "");
    const team = teams.find(team => team.id === teamId);
    if (!team) continue;
    const actor = footballPlayPlayer(team, text);
    const targetText = kind === "pass" ? /\bto\s+(.+)/i.exec(text)?.[1] || "" : "";
    plays.push({
      id: String(play.id), teamId, period: quarter, elapsed: at, kind, actor,
      target: targetText ? footballPlayPlayer(team, targetText) : "",
      short: kind === "pass" && /\bpass(?:es)?(?: incomplete)? short\b/i.test(text)
    });
  }
  return { plays, timeouts };
}

function footballWorkload(plays, playerId) {
  const count = predicate => plays.filter(predicate).length;
  return {
    plays: plays.length, passes: count(play => play.kind === "pass"),
    runs: count(play => play.kind === "run"),
    rushes: count(play => ["run", "scramble"].includes(play.kind)),
    identifiedRushes: count(play => ["run", "scramble"].includes(play.kind) && play.actor),
    dropbacks: count(play => play.kind !== "run"), sacks: count(play => play.kind === "sack"),
    targets: count(play => play.target === playerId),
    identifiedTargets: count(play => play.kind === "pass" && play.target),
    shortTargets: count(play => play.target === playerId && play.short),
    carries: count(play => play.actor === playerId && ["run", "scramble"].includes(play.kind)),
    ownDropbacks: count(play => play.actor === playerId && play.kind !== "run"),
    scrambles: count(play => play.actor === playerId && play.kind === "scramble")
  };
}

function nflPerformanceRead({ market, line, game, found, stats, read, side }) {
  const { athlete, team, opponent } = found;
  const period = Number(game.period), clock = String(game.clock || "");
  if (!String(athlete.id || "").trim() || !String(team.id || "").trim() ||
      team.scoreConfirmed === false || opponent?.scoreConfirmed === false ||
      !Number.isInteger(period) || period < 1 || !/^(?:\d{1,2}:[0-5]\d(?:\.\d+)?|\d+(?:\.\d+)?)$/.test(clock) ||
      clockMinutes(clock) > 15 || ![team.score, opponent?.score].every(value =>
        value !== null && value !== undefined && String(value).trim() !== "" && Number.isInteger(Number(value)) && Number(value) >= 0)) return { skip: "unverified" };
  if (period > 4 || period === 4 && clockMinutes(clock) <= 2) return { skip: "late" };
  if (athlete.ejected === true) return { skip: "removed" };
  const elapsed = (period - 1) * 15 + 15 - clockMinutes(clock), left = 60 - elapsed;
  const passing = market === "player_pass_yds", receiving = market === "player_reception_yds";
  if (!passing && !receiving && market !== "player_rush_yds") return { skip: "unverified" };
  const count = label => /^\d+$/.test(stats.text(label)) ? Number(stats.text(label)) : null;
  const passPair = /^(\d+)\/(\d+)$/.exec(stats.text("passing C/ATT"));
  const attempts = passPair && Number(passPair[1]) <= Number(passPair[2]) ? Number(passPair[2]) : null;
  const quarterback = attempts !== null && attempts >= 6;
  const targets = count("receiving TGTS"), receptions = count("receiving REC"), carries = count("rushing CAR");
  const workload = passing ? attempts : receiving ? targets : carries;
  if (workload === null || receiving && (receptions === null || receptions > targets) || !Number.isInteger(read.current)) return { skip: "unverified" };
  if (elapsed < 7.5 || workload < (passing ? 6 : 3)) return { skip: "workload" };
  const playerId = String(athlete.id || "");
  const plays = (game.nflContext?.plays || []).filter(play => play.teamId === team.id && play.elapsed <= elapsed);
  const first = footballWorkload(plays.filter(play => play.period <= 2), playerId);
  const second = footballWorkload(plays.filter(play => play.period >= 3), playerId);
  const recent = footballWorkload(plays.filter(play => play.elapsed >= elapsed - 12).slice(-12), playerId);
  const observed = passing ? recent.ownDropbacks : receiving ? recent.targets : recent.carries;
  const margin = read.teamScore - read.opponentScore;
  const blowout = period === 4 && Math.abs(margin) >= 17;
  // No-target stretches do not prove a benching. Withhold new blowout picks when participation is uncertain.
  if (recent.plays >= 10 && observed === 0 && (passing || blowout)) return { skip: "role" };
  if (blowout && (recent.plays < 8 || observed < (passing ? 3 : 2))) return { skip: "role" };
  let usage = 0;
  if (receiving && first.passes >= 8 && second.passes >= 6 &&
      first.identifiedTargets >= first.passes * 0.7 && second.identifiedTargets >= second.passes * 0.7) {
    usage = clamp(second.targets / second.passes - first.targets / first.passes, -0.25, 0.25);
  } else if (!passing && !receiving && first.rushes >= 4 && second.rushes >= 4 &&
      first.identifiedRushes >= first.rushes * 0.7 && second.identifiedRushes >= second.rushes * 0.7) {
    usage = clamp(second.carries / second.rushes - first.carries / first.rushes, -0.25, 0.25);
  } else if (passing && first.plays >= 10 && second.plays >= 8 && recent.ownDropbacks >= 3) {
    usage = clamp(second.passes / second.plays - first.passes / first.plays, -0.25, 0.25);
  }
  const sackRate = recent.dropbacks >= 6 ? recent.sacks / recent.dropbacks : null;
  const pressure = sackRate === null ? 0 : passing ? -Math.min(0.025, sackRate * 0.08)
    : receiving && recent.shortTargets >= 2 && sackRate >= 0.1 ? 0.015
      : !receiving && quarterback && recent.scrambles >= 2 ? Math.min(0.025, recent.scrambles / recent.dropbacks * 0.06) : 0;
  let script = 0;
  if (period >= 3 && recent.plays >= 8) {
    const passHeavy = recent.passes / recent.plays >= 0.6;
    if (margin <= -9 && passHeavy) script = passing || receiving && recent.targets >= 2 ? 0.015 : !receiving && !quarterback ? -0.02 : 0;
    else if (margin >= 9 && recent.runs / recent.plays >= 0.5) script = !passing && !receiving && recent.carries >= 2 ? 0.015 : -0.015;
  }
  const timeout = game.nflContext?.timeouts?.[team.id];
  const remainingTimeouts = Number.isInteger(timeout?.remaining) && timeout.remaining >= 0 && timeout.remaining <= 3 ? timeout.remaining : null;
  const lateHalf = [2, 4].includes(period) && clockMinutes(clock) <= 5;
  const clockAdjustment = lateHalf && margin <= 0 && team.possession === true && remainingTimeouts === 0
    ? passing || receiving ? 0.012 : !quarterback ? -0.025 : 0 : 0;
  const environment = usage * 0.08 + pressure + script + clockAdjustment;
  const progress = elapsed / 60;
  const rate = (read.current + line * 0.25) / (progress + 0.25);
  const projected = read.current + Math.max(0, rate) * (left / 60) * clamp(1 + environment * 3, 0.75, 1.25);
  const ratio = projected / line, under = side === "under";
  if (under ? ratio >= 1 : ratio < 1) return { skip: under ? "ahead" : "behind" };
  const pace = under ? ratio <= 0.88 ? "hot" : "on" : ratio >= 1.12 ? "hot" : "on";
  let bonus = clamp(clamp((under ? 1 - ratio : ratio - 1) * 0.2, -0.04, 0.05) + (under ? -1 : 1) * environment, -0.12, 0.12);
  if (blowout || lateHalf) bonus *= 0.5;
  const result = { ...read, model: "nfl-context", projected: round1(projected), pace, workload,
    firstHalf: first, secondHalf: second, recent, usageShift: round4(usage),
    sackRate: sackRate === null ? null : round4(sackRate), timeouts: remainingTimeouts };
  const notes = [
    paceNote(result, line, pace, "so far", side),
    { tone: "neutral", text: passing ? `Workload: ${attempts} passing attempts; recent classified plays include ${recent.ownDropbacks} dropbacks by this quarterback.`
      : receiving ? `Workload: ${targets} targets, ${receptions} receptions. A target is an opportunity, not a promised catch.`
        : `Workload: ${carries} carries; ${recent.scrambles} recent plays explicitly labeled scrambles. Designed runs and kneels are not counted as scrambles.` },
    { tone: "neutral", text: usage !== 0
      ? `Halftime workload shift: ${usage > 0 ? "increased" : "decreased"} ${receiving ? "target share" : passing ? "team pass share" : "carry share"} in classified second-half plays. This changes the estimate, but does not establish double coverage or a stacked box.`
      : "Coverage: no supported halftime workload shift yet. Double teams, stacked boxes, coverage assignments and routes are not supplied; no coverage boost is assumed." },
    { tone: sackRate !== null && sackRate >= 0.1 ? "warn" : "neutral", text: sackRate === null
      ? "Pressure: too few classified dropbacks to compare sacks or scrambles. Pressure rate and time-to-throw are unavailable."
      : `Pressure proxy: ${recent.sacks} sacks in ${recent.dropbacks} recent classified dropbacks; ${recent.shortTargets} short targets to this player. Sacks are not all pressures, and short passes do not prove checkdown intent.` },
    { tone: blowout ? "warn" : "neutral", text: `Game script: ${margin === 0 ? "tied" : `${margin > 0 ? "leading" : "trailing"} by ${Math.abs(margin)}`}. ${blowout
      ? "Recent workload is required and the adjustment is halved; starters may be pulled. Prevent coverage and easy yards are not assumed."
      : "Pass/run lean changes only with supporting recent play volume, not the score alone."}` },
    { tone: lateHalf ? "warn" : "neutral", text: remainingTimeouts === null
      ? "Clock management: timeouts unavailable; missing data is not treated as zero. No timeout-based adjustment."
      : `Clock management: ${remainingTimeouts} timeouts remaining (${timeout.source}). ${clockAdjustment
        ? "Trailing/tied offense has possession late in the half with no timeouts: passing opportunity rises and designed-run opportunity falls; sideline routes are not verified."
        : "Possession, score and remaining half time do not establish a no-timeout hurry-up adjustment."}` },
    { tone: "neutral", text: `Participation: ${recent.plays} recent classified offensive plays. Snap counts, planned starter rest and future substitutions are not available. Overtime and the final two minutes are excluded.` }
  ];
  return { read: { ...result, notes }, bonus: round4(bonus) };
}

// Other sports: his total so far blended with the line over the share of the game left (for a pitcher, over the
// innings a starter usually has left in a six-inning outing).
function gameRead({ sport, market, line, clock, found, stats, read, side = "over", performance = false }) {
  const responsibility = performance ? observedResponsibility(sport, market, found.team, read.current) : null;
  const roleBonus = responsibility === null || clock.progress < 0.125 ? 0
    : (side === "under" ? -1 : 1) * clamp((responsibility - 0.2) * 0.04, -0.008, 0.02);
  const roleNotes = responsibility === null ? [] : [{
    tone: "neutral",
    text: `${Math.round(responsibility * 100)}% of his team's recorded ${read.stat} so far; observed production, not a verified tactical assignment.`
  }];
  if (soccerSupport.isSoccer(sport)) {
    if (!found.athlete.appeared) return { skip: "unverified" };
    if ((stats.number("RC") || 0) > 0 || (stats.number("SUBOUT") || 0) > 0) return { skip: "removed" };
    const yellow = stats.number("YC");
    return { read: { ...read, pace: "open", ...(performance ? { responsibility } : {}), notes: [
      { tone: "neutral", text: `${read.current} ${read.stat || soccerSupport.marketStats[market]} so far; ${read.leftText}.` },
      { tone: "neutral", text: "Regulation time including stoppage time. No NBA pace or rotation forecast." },
      ...(performance ? [
        ...roleNotes,
        ...(yellow === null ? [] : [{ tone: yellow > 0 ? "warn" : "neutral", text: `${yellow} yellow cards recorded; red cards and confirmed substitutions exclude this player.` }]),
        { tone: "neutral", text: "Live participation and recorded stats verified. Remaining playing time, substitute readiness and tactical responsibility are not available." }
      ] : [])
    ] }, bonus: round4(roleBonus) };
  }
  const under = side === "under";
  const gap = Math.abs(read.teamScore - read.opponentScore);
  if (sport.startsWith("americanfootball") && gap >= 24 && clock.progress >= 0.75) return { skip: "blowout" };
  let early = clock.progress < 0.125;
  let rate = (read.current + line * 0.25) / (clock.progress + 0.25);
  let rest = 1 - clock.progress;
  if (market === "pitcher_strikeouts") {
    // ESPN lists a team's pitchers in the order they appeared, so a starter no longer listed last has been pulled.
    const pitchers = (Array.isArray(found.team.players) ? found.team.players : [])
      .filter(other => statReader(other?.stats).text("Pitching IP") !== "");
    if (pitchers[pitchers.length - 1] !== found.athlete) return { skip: "removed" };
    const pitched = stats.number("Pitching IP") ?? 0;
    const innings = Math.floor(pitched) + Math.round((pitched % 1) * 10) / 3;
    rate = (read.current + (line / 6) * 1.5) / (innings + 1.5);
    rest = Math.min(clock.left, Math.max(0.5, 6 - innings));
    early = innings < 1.5;
  }
  // Low lines (one hit, one point) hang on a single play rather than a pace; the price already carries that.
  const counting = line < 2;
  const projected = read.current + rate * rest;
  const ratio = projected / line;
  if (!under && !counting && (early ? ratio < 0.8 : ratio < 1)) return { skip: "behind" };
  if (under && !counting && (early ? ratio > 1.2 : ratio >= 1)) return { skip: "ahead" };
  const pace = counting ? "open" : early ? "early" : under ? ratio <= 0.88 ? "hot" : "on" : ratio >= 1.12 ? "hot" : "on";
  const result = { ...read, side, projected: round1(projected), pace };
  const notes = [paceNote(result, line, pace, "so far", side)];
  const toi = stats.text("TOI");
  if (/^\d+:\d{2}$/.test(toi)) notes.push({ tone: "neutral", text: `${toi} time on ice` });
  if (market === "pitcher_strikeouts") notes.push({ tone: "good", text: `Still on the mound after ${stats.text("Pitching IP") || "0"} innings` });
  notes.push(scoreNote(read, false));
  if (performance) notes.push(...roleNotes, { tone: "neutral", text: "Ranking uses recorded performance and available participation data. Future substitutions and tactical responsibility are not verified." });
  return {
    read: { ...result, notes: under ? notes.map((note, index) => index ? { ...note, tone: "neutral" } : note) : notes },
    bonus: round4((pace === "hot" || pace === "on" ? clamp((under ? 1 - ratio : ratio - 1) * 0.2, -0.04, 0.05) : 0) + roleBonus)
  };
}

// Game and team totals read the scoreboard instead of a box score: the score so far blended with the line
// over the share of the game left.
function totalsRead({ sport, market, line, player, game, clock, side }) {
  const teams = Array.isArray(game?.teams) ? game.teams : [];
  if (teams.length < 2) return { skip: "unverified" };
  const score = team => Number.parseInt(team?.score, 10) || 0;
  let team = null;
  if (market === "team_totals") {
    const wanted = normalizePlayerName(player);
    team = teams.find(item => normalizePlayerName(item?.name) === wanted) ||
      teams.find(item => nameWords(item?.name).pop() === nameWords(player).pop());
    if (!team) return { skip: "unverified" };
  }
  const current = team ? score(team) : teams.reduce((sum, item) => sum + score(item), 0);
  const need = Math.floor(line) + 1 - current;
  const under = side === "under";
  if (under ? current >= line : need <= 0) return { skip: "decided" };
  if (clock.late) return { skip: "late" };
  const opponent = team ? teams.find(item => item !== team) : null;
  const read = {
    clock: clock.label, left: clock.left, unit: clock.unit, leftText: "", progress: clock.progress,
    team: String((team || teams[0])?.abbreviation || ""),
    opponent: String((opponent || teams[1])?.abbreviation || ""),
    teamScore: score(team || teams[0]),
    opponentScore: score(opponent || teams[1]),
    stat: `${market === "team_totals" ? "team" : "game"} ${scoreUnit(sport)}`,
    side, current, need
  };
  read.leftText = `${timeLeftText(read)} left`;
  const early = clock.progress < 0.125;
  const rate = (current + line * 0.25) / (clock.progress + 0.25);
  const projected = current + Math.max(0, rate) * (1 - clock.progress);
  const ratio = projected / line;
  if (!under && (early ? ratio < 0.8 : ratio < 1)) return { skip: "behind" };
  if (under && (early ? ratio > 1.2 : ratio >= 1)) return { skip: "ahead" };
  const pace = early ? "early" : (under ? ratio <= 0.88 : ratio >= 1.12) ? "hot" : "on";
  const result = { ...read, projected: round1(projected), pace };
  const notes = [
    paceNote(result, line, pace, "so far", side),
    { tone: "neutral", text: "Scoreboard pace only: the score so far blended with the line over the time left. No possession, pace-of-play or lineup forecast is applied." }
  ];
  return {
    read: { ...result, notes },
    bonus: round4(pace === "hot" || pace === "on" ? clamp((under ? 1 - ratio : ratio - 1) * 0.2, -0.04, 0.05) : 0)
  };
}

// A live read for one pick: his numbers so far, the clock, the score, what stands in his way, and a small
// ranking bonus for players in form. Returns { skip: reason } when the leg should be left out.
export function liveRead({ sport, market, line, player, game, side = "over", performance = false }) {
  const clock = liveClock(sport, game);
  if (!clock || !Number.isFinite(line) || line <= 0 || !["over", "under"].includes(side)) return { skip: "unverified" };
  if (scoreParlayMarkets.has(market)) return totalsRead({ sport, market, line, player, game, clock, side });
  const found = findLivePlayer(game, player);
  if (!found) return { skip: "unverified" };
  const stats = statReader(found.athlete.stats);
  const current = liveStatValue(sport, market, stats);
  if (current === null) return { skip: "unverified" };
  const need = Math.floor(line) + 1 - current;
  if (side === "under" ? current >= line : need <= 0) return { skip: "decided" };
  if (clock.late && !(sport === "americanfootball_nfl" && performance)) return { skip: "late" };
  const read = {
    clock: clock.label,
    left: clock.left,
    unit: clock.unit,
    leftText: "",
    progress: clock.progress,
    team: String(found.team.abbreviation || ""),
    opponent: String(found.opponent?.abbreviation || ""),
    teamScore: Number.parseInt(found.team.score, 10) || 0,
    opponentScore: Number.parseInt(found.opponent?.score, 10) || 0,
    stat: soccerSupport.isSoccer(sport) ? soccerSupport.marketStats[market] || "" : liveStatNames[market] || "",
    side,
    current,
    need
  };
  read.leftText = `${timeLeftText(read)} left`;
  const context = { sport, market, line, game, clock, found, stats, read, side, performance };
  if (sport === "basketball_nba" && performance) return nbaPerformanceRead(context);
  if (sport === "americanfootball_nfl" && performance) return nflPerformanceRead(context);
  return hoopsShapes[sport] ? basketballRead(context) : gameRead(context);
}

function httpsLink(value) {
  return typeof value === "string" && /^https:\/\//i.test(value) && value.length <= 2000 ? value : "";
}

function quoteIsFresh(market, bookmaker, fetchedAt, limit = parlayRules.staleQuote) {
  const updated = Date.parse(market?.last_update || bookmaker?.last_update || "");
  return !Number.isFinite(updated) || !Number.isFinite(fetchedAt) || fetchedAt - updated <= limit;
}

function suggestionQuoteIsFresh(market, bookmaker, fetchedAt, now, limit) {
  const updated = Date.parse(market?.last_update || bookmaker?.last_update || "");
  return Number.isFinite(updated) && Number.isFinite(fetchedAt) && Number.isFinite(now) &&
    updated <= fetchedAt && fetchedAt <= now && now - updated <= limit;
}

// player key -> { player, lines: point -> { over, under } } for one book's market. Whole-game totals carry no
// outcome description, so they group under the supplied game subject (the matchup name).
function playerLines(market, gameSubject = "") {
  const players = new Map();
  const marketKeyName = String(market?.key || "");
  const alternate = marketKeyName.endsWith("_alternate") || marketKeyName.startsWith("alternate_");
  const wholeGame = marketKeyName.replace(/^alternate_/, "").replace(/_alternate$/, "") === "totals";
  for (const outcome of market?.outcomes || []) {
    const side = String(outcome?.name || "").toLowerCase();
    const player = String(outcome?.description || "").trim() || (wholeGame ? gameSubject : "");
    if ((side !== "over" && side !== "under") || !player) continue;
    if (typeof outcome.point !== "number" || !Number.isFinite(outcome.point)) continue;
    if (typeof outcome.price !== "number" || !(outcome.price > 1)) continue;
    const key = normalizePlayerName(player);
    if (!key) continue;
    if (!players.has(key)) players.set(key, { player, lines: new Map() });
    const lines = players.get(key).lines;
    if (!lines.has(outcome.point)) lines.set(outcome.point, {});
    lines.get(outcome.point)[side] = { ...outcome, alternate, marketUpdatedAt: market.last_update };
  }
  return players;
}

function playerLinesAcrossMarkets(markets, gameSubject = "") {
  const players = new Map();
  for (const market of markets || []) {
    for (const [key, entry] of playerLines(market, gameSubject)) {
      if (!players.has(key)) players.set(key, { player: entry.player, lines: new Map() });
      const mergedLines = players.get(key).lines;
      for (const [point, pair] of entry.lines) {
        if (!mergedLines.has(point)) mergedLines.set(point, {});
        const mergedPair = mergedLines.get(point);
        for (const side of ["over", "under"]) {
          if (!mergedPair[side] && pair[side]) mergedPair[side] = pair[side];
        }
      }
    }
  }
  return players;
}

const overChance = (over, under) => (1 / over) / (1 / over + 1 / under);

// One player's Player Props percentages: each point some books price both ways in their main lines, from the best
// Over and best Under across books, normalized.
function playerPropsPercentages(quotes, key) {
  const points = new Map();
  for (const bookLines of quotes) {
    for (const [point, pair] of bookLines.get(key)?.lines || []) {
      const entry = points.get(point) || { over: 0, under: 0, books: 0 };
      entry.over = Math.max(entry.over, pair.over?.price || 0);
      entry.under = Math.max(entry.under, pair.under?.price || 0);
      if (pair.over || pair.under) entry.books += 1;
      points.set(point, entry);
    }
  }
  return [...points].filter(([, entry]) => entry.over > 1 && entry.under > 1)
    .map(([point, entry]) => ({ point, over: overChance(entry.over, entry.under), books: entry.books }));
}

// An Over at or below a Player Props line (an Under at or above it) is at least as likely to hit, so a line the book
// offers takes the strongest percentage it is at least as safe as.
function percentageFor(percentages, point, side) {
  let support = null;
  for (const line of percentages) {
    if (side === "over" ? point > line.point : point < line.point) continue;
    const chance = side === "over" ? line.over : 1 - line.over;
    if (!support || chance > support.chance || (chance === support.chance && line.books > support.books)) {
      support = { chance, books: line.books, point: line.point };
    }
  }
  return support;
}

// Select the book's most balanced line, or the lowest offered point when requested.
function mainLine(lines, sideFilter = "all", rankBy = "strength") {
  let best = null;
  for (const [point, pair] of lines) {
    if (!pair.over || !pair.under) continue;
    const balance = Math.abs(overChance(pair.over.price, pair.under.price) - 0.5);
    if (rankBy === "lowest-line") {
      const offeredSides = sideFilter === "all" ? [pair.over, pair.under] : [pair[sideFilter]];
      if (!offeredSides.some(Boolean)) continue;
      if (!best || point < best.point - 1e-9) best = { point, ...pair, balance };
      continue;
    }
    if (!best || balance < best.balance - 1e-9 || (Math.abs(balance - best.balance) <= 1e-9 && point < best.point)) {
      best = { point, over: pair.over, under: pair.under, balance };
    }
  }
  return best;
}

const quoteRank = leg => leg.marketCheck?.medianPrice > 1 ? leg.price / leg.marketCheck.medianPrice : 1;
const byStrength = (a, b) => b.score - a.score || quoteRank(b) - quoteRank(a) ||
  (b.books || 0) - (a.books || 0) || a.player.localeCompare(b.player);
const round4 = value => Math.round(value * 10_000) / 10_000;

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

// Only compare the same player, market, side and line. Quotes and reference lines are already freshness-checked.
function marketCheck(bookQuotes, player, point, side) {
  const prices = [], mainPoints = [], chances = [];
  for (const book of bookQuotes) {
    const pair = book.lines.get(player)?.lines.get(point);
    if (pair?.[side]) prices.push({ key: book.key, title: book.title, price: pair[side].price });
    const main = mainLine(book.mainLines.get(player)?.lines || new Map());
    if (main) mainPoints.push(main.point);
    if (point % 1 === 0.5 && pair?.over && pair?.under) {
      const over = overChance(pair.over.price, pair.under.price);
      chances.push(side === "over" ? over : 1 - over);
    }
  }
  if (prices.length < 2) return null;
  const best = prices.reduce((a, b) => b.price > a.price ? b : a);
  return {
    books: prices.length, bestBook: best.key, bestBookTitle: best.title, bestPrice: best.price,
    medianPrice: median(prices.map(item => item.price)),
    ...(mainPoints.length >= 2 ? { medianLine: median(mainPoints), lineBooks: mainPoints.length } : {}),
    ...(chances.length >= 2 ? { marketProbability: round4(chances.reduce((sum, p) => sum + p, 0) / chances.length),
      probabilityBooks: chances.length } : {})
  };
}

function reportedAvailability(report, event) {
  if (!Array.isArray(report?.injuries)) return [];
  const teams = new Set([event.home_team, event.away_team].map(normalizePlayerName).filter(Boolean));
  return report.injuries.filter(item => teams.has(normalizePlayerName(item.team)) &&
    typeof item.name === "string" && item.name.trim() && typeof item.status === "string" && item.status.trim())
    .slice(0, 6).map(item => ({ name: item.name, team: item.team, status: item.status }));
}

export const contextParlaySport = sport => sport === "basketball_nba" || sport === "americanfootball_nfl";

// Exact event/player keys prevent a same-name player in another event from inheriting evidence.
export const competitionEvidenceKey = (sport, eventId, player) => JSON.stringify([sport, String(eventId), player]);

const competitionUnavailable = (text = "Recent workload competition evidence is unavailable.") => ({ status: "unavailable", text });
const exactName = value => typeof value === "string" ? value.trim().toLowerCase().replace(/\s+/g, " ") : "";
const evidenceId = value => (typeof value === "string" || typeof value === "number") && String(value).trim()
  ? String(value).trim() : "";

// Optional competitionByPlayer Map, keyed by competitionEvidenceKey(sport, event.id, player):
// { status: "risk", athleteId, teamId, scheduleComplete: true,
//   currentGame: { eventId, verifiedAt, teams: [{ id, name, players:
//     [{ id, name, position, available: true }] }] },
//   games: [{ date, teams: [{ id, name, players: [{ id, name, position,
//     stats: [{ label, value }] }] }] }] }.
// The provider must independently match ESPN identities to this odds event, verify current
// availability, and attest that the completed team schedule is complete. verifiedAt must
// be within 30 minutes; live evidence must be within 3 hours ahead/6 hours behind now.
// Pregame basketball roster matches cover up to seven days and are historical only.
// Same-day history is not used. Recompute the trend; a bare risk label is never evidence.
// Only NBA/WNBA points, NHL points, RB rushing yards and WR/TE receiving yards have an
// appropriate workload/production pairing. This is observational, not a verified edge.
export function competitionFor({ source, sport, event, player, market, now, injured }) {
  const unavailable = competitionUnavailable();
  if (!event?.id || !player || !Number.isFinite(now)) return unavailable;
  const supportedMarket = (["basketball_nba", "basketball_wnba"].includes(sport) && market === "player_points") ||
    (sport === "icehockey_nhl" && market === "player_points") ||
    (["americanfootball_nfl", "americanfootball_ncaaf"].includes(sport) &&
      ["player_rush_yds", "player_reception_yds"].includes(market));
  if (!supportedMarket) return competitionUnavailable("This sport and market do not have a supported workload comparison.");
  const start = Date.parse(event.commence_time);
  if (!(source instanceof Map)) return unavailable;
  const data = source.get(competitionEvidenceKey(sport, event.id, player));
  const athleteId = evidenceId(data?.athleteId), teamId = evidenceId(data?.teamId);
  const current = data?.currentGame, verifiedAt = Date.parse(current?.verifiedAt);
  const pregame = current?.phase === "pre" && Number.isFinite(start) && start > now &&
    ["basketball_nba", "basketball_wnba"].includes(sport);
  if (!pregame && injured?.has(normalizePlayerName(player))) {
    return competitionUnavailable("The player is on the injury report; current availability is not verified for this check.");
  }
  if (!data) return competitionUnavailable(Number.isFinite(start) && start > now
    ? "The check needs a verified live game and is not available before the game starts."
    : "A verified live roster, fresh injury report, or six recent team box scores could not be obtained.");
  if (data?.status !== "risk" || data?.scheduleComplete !== true || !athleteId || !teamId ||
      !Array.isArray(data?.games) || !Number.isFinite(start) || !Number.isFinite(verifiedAt) ||
      start - now > (pregame ? 7 * 24 * hour : 3 * hour) || now - start > 6 * hour ||
      verifiedAt > now || now - verifiedAt > 30 * minute || String(current?.eventId || "") !== String(event.id) ||
      !Array.isArray(current?.teams) || !exactName(player) ||
      !exactName(event.home_team) || !exactName(event.away_team) ||
      exactName(event.home_team) === exactName(event.away_team)) return unavailable;
  const teams = current.teams.filter(team => evidenceId(team?.id) === teamId);
  if (teams.length !== 1 || !Array.isArray(teams[0].players) ||
      ![exactName(event.home_team), exactName(event.away_team)].includes(exactName(teams[0].name))) return unavailable;
  const currentPlayers = current.teams.flatMap(team => Array.isArray(team?.players) ? team.players : []);
  const athletes = currentPlayers.filter(item => evidenceId(item?.id) === athleteId);
  const athlete = athletes[0];
  if (athletes.length !== 1 || !teams[0].players?.includes(athlete) || (!pregame && athlete.available !== true) ||
      exactName(athlete.name) !== exactName(player) ||
      currentPlayers.filter(item => exactName(item?.name) === exactName(player)).length !== 1 ||
      (!pregame && injured?.has(normalizePlayerName(player)))) return unavailable;
  const asOf = new Date(Math.min(now, start) - 24 * hour).toISOString().slice(0, 10);
  for (const game of data.games) {
    if (!Array.isArray(game?.teams) || typeof game?.date !== "string" ||
        !/^\d{4}-\d{2}-\d{2}(?:T.*)?$/.test(game.date) || !Number.isFinite(Date.parse(game.date))) return unavailable;
    const teamIds = game.teams.map(team => evidenceId(team?.id));
    if (teamIds.some(id => !id) || new Set(teamIds).size !== teamIds.length) return unavailable;
    const day = game.date.slice(0, 10);
    const parsed = Date.parse(`${day}T00:00:00Z`);
    if (!Number.isFinite(parsed) || new Date(parsed).toISOString().slice(0, 10) !== day ||
        (teamIds.includes(teamId) && day > asOf)) return unavailable;
  }
  const analysis = analyzeWorkloadCompetition({ sport, athleteId, games: data.games, asOf });
  let observed = null;
  for (const comparison of analysis.comparisons) {
    const trend = comparison.recentTrend;
    const partial = pregame && trend?.status === "unavailable" && trend.reason === "incomplete_recent_sample";
    if (comparison.teamId !== teamId || (!partial && !["warning", "no_warning"].includes(trend?.status)) ||
        String(athlete.position || "").trim().toUpperCase() !== comparison.position) continue;
    if (sport.startsWith("americanfootball") &&
        ((market === "player_rush_yds" && comparison.position !== "RB") ||
         (market === "player_reception_yds" && !["WR", "TE"].includes(comparison.position)))) continue;
    const teammates = currentPlayers.filter(item => evidenceId(item?.id) === comparison.teammateId);
    const teammate = teammates[0];
    if (teammates.length !== 1 || !teams[0].players?.includes(teammate) || (!pregame && teammate.available !== true) ||
        String(teammate.position || "").trim().toUpperCase() !== comparison.position ||
        !exactName(teammate.name) || currentPlayers.filter(item => exactName(item?.name) === exactName(teammate.name)).length !== 1 ||
        (!pregame && injured?.has(normalizePlayerName(teammate.name)))) continue;
    const allSamples = [...trend.previous.samples, ...trend.recent.samples];
    const samples = partial ? allSamples.filter(sample => sample.comparable &&
      Number.isFinite(sample.athleteWorkload) && sample.athleteWorkload > 0 &&
      Number.isFinite(sample.teammateWorkload) && sample.teammateWorkload > 0) : allSamples;
    if (partial && samples.length < 3) continue;
    const identitiesMatch = samples.every(sample => {
      const entries = data.games.filter(game => typeof game?.date === "string" && game.date.slice(0, 10) === sample.date)
        .flatMap(game => Array.isArray(game.teams) ? game.teams : [])
        .filter(team => evidenceId(team?.id) === teamId);
      if (entries.length !== 1 || !Array.isArray(entries[0].players)) return false;
      const historicalAthlete = entries[0].players.filter(item => evidenceId(item?.id) === athleteId);
      const historicalTeammate = entries[0].players.filter(item => evidenceId(item?.id) === comparison.teammateId);
      return historicalAthlete.length === 1 && historicalTeammate.length === 1 &&
        exactName(historicalAthlete[0].name) === exactName(player) &&
        exactName(historicalTeammate[0].name) === exactName(teammate.name);
    });
    if (!identitiesMatch) continue;
    if (trend.status === "warning") {
      if (pregame) return { status: "limited", text: `Historical only: ${teammate.name}'s workload and production rose while this player's workload fell across six games. Current roles and availability are unverified; this is not a current risk finding.` };
      return { status: "risk", text: `Recent comparable games show ${teammate.name}'s workload and production rising while this player's workload fell. Association only; cause and betting impact are unknown.` };
    }
    if (!observed || (observed.partial && (!partial || samples.length > observed.samples.length))) {
      observed = { teammate, comparison, partial, samples };
    }
  }
  if (observed) {
    const { teammate, comparison, partial, samples } = observed;
    if (partial) {
      const average = key => Math.round(samples.reduce((sum, sample) => sum + sample[key], 0) / samples.length * 10) / 10;
      return { status: "limited", text: `Historical only: in ${samples.length} of the last six games where both played, this player averaged ${average("athleteWorkload")} ${comparison.unit} and ${teammate.name} averaged ${average("teammateWorkload")}. Current availability is unverified.` };
    }
    const { previous, recent } = comparison.recentTrend;
    const text = `Against ${teammate.name}, this player's average ${comparison.unit} changed from ${previous.athleteWorkloadAverage} to ${recent.athleteWorkloadAverage} over two sets of three games. No qualifying shift in this comparison; other teammates may be unassessed.`;
    return { status: "limited", text: pregame ? `Historical only; availability unverified. ${text}` : text };
  }
  return unavailable;
}

// Break ties between a player's lines by projected distance from the target, never price or feed order.
const contextCushion = leg => Math.abs(leg.read.projected / leg.line - 1);
const byContextLine = (a, b) => b.score - a.score || contextCushion(b) - contextCushion(a) ||
  Number(a.alternate) - Number(b.alternate) || a.market.localeCompare(b.market) || a.line - b.line || a.side.localeCompare(b.side);

function offeredLeg(event, target, marketLinkMarket, player, market, main, side) {
  const outcome = main[side];
  const quotedAt = Date.parse(outcome.marketUpdatedAt || target.last_update || "");
  return {
    player, market, line: main.point, side, alternate: Boolean(outcome.alternate), price: outcome.price,
    ...(Number.isFinite(quotedAt) ? { quotedAt: new Date(quotedAt).toISOString() } : {}),
    // Unique people on this book's exact outcome, never ticket or book volume.
    ...(Number.isSafeInteger(outcome.bettorCount) && outcome.bettorCount >= 0 ? { bettorCount: outcome.bettorCount } : {}),
    eventId: event.id, home: event.home_team || "", away: event.away_team || "", start: event.commence_time || "",
    live: Boolean(event.live), link: httpsLink(outcome.link), marketLink: httpsLink(marketLinkMarket.link), eventLink: httpsLink(target.link)
  };
}

// Unlike the parlay ranking, an alert may report proximity even when the pace model skips the pick.
export function livePickAlerts({ sport, event, game, odds, book, markets, now = Date.now() }) {
  const generated = Date.parse(game?.updatedAt || "");
  const started = Date.parse(event?.commence_time || "");
  const tennis = tennisSupport.isTennis(sport);
  const clock = tennis && game?.state === "in" && game.tennis?.scoresKnown === true && game.tennis?.review === false
    ? { label: game.periodLabel || "Live match" } : liveClock(sport, game);
  if (!clock || !event?.id || !Number.isFinite(started) || started > now ||
      !Number.isFinite(generated) || generated > now || now - generated > 30_000) return [];
  if (soccerSupport.isSoccer(sport) && Number(game.period) > 2) return [];
  const target = (odds?.data?.bookmakers || []).find(item => item.key === book);
  if (!target || !Number.isFinite(odds.fetchedAt)) return [];
  const gameSubject = [event.home_team, event.away_team].filter(Boolean).join(" vs ") || "Game total";
  const injured = injuredPlayers(game);
  const alerts = [];
  for (const market of markets) {
    if (tennis && market !== "totals") continue;
    const keys = [market, ...alternateKeysFor(market)];
    const quotes = (target.markets || []).filter(item => keys.includes(item.key) &&
      suggestionQuoteIsFresh(item, target, odds.fetchedAt, now, 60_000) &&
      Date.parse(item.last_update || target.last_update || "") >= started);
    if (!quotes.length) continue;
    for (const { player, lines } of playerLinesAcrossMarkets(quotes, gameSubject).values()) {
      let current = null;
      if (scoreParlayMarkets.has(market)) {
        const teams = Array.isArray(game.teams) ? game.teams : [];
        const matches = market === "team_totals"
          ? teams.filter(team => normalizePlayerName(team.name) === normalizePlayerName(player))
          : teams;
        if (matches.length !== (market === "team_totals" ? 1 : 2)) continue;
        if (matches.some(team => team.score == null || String(team.score).trim() === "")) continue;
        const scores = matches.map(team => Number(team.score));
        if (scores.some(score => !Number.isFinite(score) || score < 0 || tennis && !Number.isSafeInteger(score))) continue;
        current = scores.reduce((sum, score) => sum + score, 0);
      } else {
        if (injured.has(normalizePlayerName(player))) continue;
        const found = findLivePlayer(game, player);
        if (!found || found.athlete.onCourtConfirmed && !found.athlete.onCourt) continue;
        const stats = statReader(found.athlete.stats);
        if (soccerSupport.isSoccer(sport) &&
            (!found.athlete.appeared || (stats.number("RC") || 0) > 0 || (stats.number("SUBOUT") || 0) > 0)) continue;
        current = liveStatValue(sport, market, stats);
      }
      if (!Number.isFinite(current) || current < 0) continue;
      for (const [line, pair] of lines) {
        // The tracker represents half-point lines exactly; whole-number pushes need separate settlement support.
        if (line % 1 !== 0.5) continue;
        for (const side of ["over", "under"]) {
          if (!pair[side]) continue;
          const need = Math.floor(line) + 1 - current;
          if (side === "over" ? need <= 0 : current >= line) continue;
          const signal = tennis ? { skip: "unsupported" } : liveRead({ sport, market, line, player, game, side, performance: true });
          if (["removed", "fouls"].includes(signal.skip)) continue;
          const near = side === "over" && need === 1;
          const positive = !signal.skip && signal.bonus > 0;
          if (!near && !positive) continue;
          const leg = offeredLeg(event, target, quotes[0], player, market, { point: line, ...pair }, side);
          alerts.push({ ...leg, sport, current, clock: clock.label, near, positive, boxFetchedAt: game.updatedAt });
        }
      }
    }
  }
  return alerts;
}

// Live NBA/NFL performance picks use only the selected book's offered lines and the directional game read.
// For standard market-based selection, the hit chance is the average
// no-vig chance for that side of every book quoting that same line (at least two), and the book's price must not be far
// below fair. Injured players are left out, a player appears once, and legs are spread across games: every game's
// best leg first, strongest first, then every game's second-best leg, and so on. The order carries on past
// `maxLegs` into `alternates`, the next-best legs that stand in for any the user removes.
// With `liveGames` (event id -> /api/live-game data), games in progress are read live: quotes must be minutes old,
// the book's own line can stand alone, each leg carries the player's live read, and players in form rank higher.
// "pregame-probability" (used while no game is live) ranks every line the book offers, main or alternate, by the
// percentages the Player Props page shows (the best Over and best Under main-line price across books at a point,
// normalized): its own line's, or that of a harder line it beats. Suggestions require an estimated chance of at
// least 55% per pick at -500 or better (Smart pair and live-positive also need +100 or higher), highest first across all games.
export function buildBestParlay({
  events = [], oddsByEvent = new Map(), book, markets = [], injured = new Set(), maxLegs = parlayRules.maxLegs,
  alternateLegs = parlayRules.alternateLegs, sport = "", liveGames = null, includeScore = false, sideFilter = "all", rankBy = "strength",
  smart = false, now = Date.now(), competitionByPlayer = null, injuryReport = null
}) {
  const games = [];
  const contextOnly = contextParlaySport(sport) && rankBy === "live-performance";
  const liveOnly = ["live-positive", "live-performance"].includes(rankBy);
  const pregame = rankBy === "pregame-probability";
  // A player's pre-game lines sharing one percentage: the closest to that line pays the most.
  const better = pregame ? (a, b) => b.score - a.score || b.price - a.price : byStrength;
  const skipped = new Set();
  const liveChecked = new Set();
  const livePassed = new Set();
  const liveReasons = new Map();
  const competitionCache = new Map();
  const sides = sideFilter === "over" || sideFilter === "under" ? [sideFilter] : ["over", "under"];
  let bookGames = 0;
  let pricesAt = Infinity;
  for (const event of events) {
    const entry = oddsByEvent.get(event.id);
    const bookmakers = entry?.data?.bookmakers || [];
    const target = bookmakers.find(item => item?.key === book);
    if (!target) continue;
    const fetchedAt = Number(entry.fetchedAt);
    const inPlay = Boolean(liveGames && event.live);
    if (tennisSupport.isTennis(sport) && event.live) continue;
    const liveGame = inPlay ? liveGames.get(event.id) || null : null;
    if (liveOnly && (!inPlay || liveGame?.state !== "in")) continue;
    const staleLimit = inPlay ? parlayRules.liveStaleQuote : parlayRules.staleQuote;
    const minBooks = inPlay || rankBy === "lowest-line" ? parlayRules.minLiveBooks : parlayRules.minBooks;
    const eligibleQuote = (quotedMarket, bookmaker) => {
      if (!suggestionQuoteIsFresh(quotedMarket, bookmaker, fetchedAt, now, staleLimit)) return false;
      if (!liveOnly) return true;
      const updated = Date.parse(quotedMarket?.last_update || bookmaker?.last_update || "");
      return Number.isFinite(fetchedAt) && Number.isFinite(updated) &&
        updated >= Date.parse(event.commence_time) && updated <= fetchedAt;
    };
    const best = new Map();
    let offered = false;
    const gameSubject = [event.home_team, event.away_team].filter(Boolean).join(" vs ") || "Game total";
    for (const market of markets) {
      if (market === "moneyline") {
        const targetMarket = (target.markets || []).find(item => item?.key === "h2h");
        if (!targetMarket) continue;
        offered = true;
        if (!eligibleQuote(targetMarket, target) || (event.live && (!inPlay || liveGame?.state !== "in"))) continue;
        const threeWay = soccerSupport.isSoccer(sport);
        const selected = moneylineSupport.outcomes(event, targetMarket, threeWay);
        if (!selected.length) continue;
        const references = [];
        const seenBooks = new Set();
        for (const bookmaker of bookmakers) {
          if (!bookmaker?.key || seenBooks.has(bookmaker.key)) continue;
          const reference = (bookmaker.markets || []).find(item => item?.key === "h2h" && eligibleQuote(item, bookmaker));
          const outcomes = moneylineSupport.outcomes(event, reference, threeWay);
          if (!outcomes.length) continue;
          seenBooks.add(bookmaker.key);
          references.push(outcomes);
        }
        if (references.length < parlayRules.minBooks) continue;
        const candidates = [];
        for (const selection of selected) {
          const chances = references.map(items => items.find(item => item.key === selection.key)?.probability);
          if (chances.some(value => !Number.isFinite(value))) continue;
          const probability = chances.reduce((sum, value) => sum + value, 0) / chances.length;
          const price = selection.outcome.price;
          if (!parlayAlerts.suggestionPriceAllowed(price) || probability < parlayRules.minSuggestionProbability ||
              (smart && (price < parlayRules.smartMinPrice || chances.some(value => value < parlayRules.smartMinProbability)))) continue;
          const clock = liveGame?.periodLabel || liveGame?.clock || "";
          if (inPlay && !clock) continue;
          candidates.push({
            player: selection.key === "draw" ? "Draw" : selection.key === moneylineSupport.nameKey(event.home_team) ? event.home_team : event.away_team,
            market, line: 0.5, side: "over", price, probability: round4(probability), books: references.length,
            edge: round4(price * probability - 1), score: probability,
            eventId: event.id, home: event.home_team || "", away: event.away_team || "", start: event.commence_time || "",
            live: Boolean(event.live), quotedAt: new Date(Date.parse(targetMarket.last_update || target.last_update)).toISOString(),
            link: httpsLink(selection.outcome.link), marketLink: httpsLink(targetMarket.link), eventLink: httpsLink(target.link),
            ...(inPlay ? { read: { clock, stat: "moneyline", notes: [] }, boxFetchedAt: liveGame.updatedAt } : {})
          });
        }
        candidates.sort(byStrength);
        if (candidates.length) best.set(`moneyline:${event.id}`, candidates[0]);
        continue;
      }
      const marketKeys = rankBy === "lowest-line" || liveOnly || pregame ? [market, ...alternateKeysFor(market)] : [market];
      const targetMarkets = (target.markets || []).filter(item => marketKeys.includes(item?.key));
      if (!targetMarkets.length) continue;
      offered = true;
      const freshTargetMarkets = targetMarkets.filter(item => eligibleQuote(item, target));
      if (!freshTargetMarkets.length) continue;
      const marketLinkMarket = freshTargetMarkets.find(item => item.key === market) || freshTargetMarkets[0];
      const bookQuotes = [];
      const comparisonBooks = new Set();
      for (const bookmaker of bookmakers) {
        if (!bookmaker?.key || comparisonBooks.has(bookmaker.key)) continue;
        const fresh = (bookmaker.markets || []).filter(item => marketKeys.includes(item?.key) && eligibleQuote(item, bookmaker));
        if (!fresh.length) continue;
        comparisonBooks.add(bookmaker.key);
        bookQuotes.push({ key: bookmaker.key, title: String(bookmaker.title || bookmaker.key),
          lines: playerLinesAcrossMarkets(fresh, gameSubject),
          mainLines: playerLinesAcrossMarkets(fresh.filter(item => item.key === market), gameSubject) });
      }
      const availability = reportedAvailability(injuryReport, event);
      const quotes = [];
      const seenBooks = new Set();
      for (const bookmaker of contextOnly ? [] : bookmakers) {
        // Pre-game percentages come from every book's main lines alone, as on the Player Props page.
        const bookMarkets = (bookmaker?.markets || []).filter(item => (pregame && !smart ? item?.key === market : marketKeys.includes(item?.key)) &&
          eligibleQuote(item, bookmaker));
        if (bookMarkets.length && (!smart || bookmaker.key && !seenBooks.has(bookmaker.key))) {
          quotes.push(playerLinesAcrossMarkets(bookMarkets, gameSubject));
          seenBooks.add(bookmaker.key);
        }
      }
      for (const [key, { player, lines }] of playerLinesAcrossMarkets(freshTargetMarkets, gameSubject)) {
        const competitionKey = JSON.stringify([sport, event.id, player, market]);
        if (competitionByPlayer && !competitionCache.has(competitionKey)) competitionCache.set(competitionKey,
          competitionFor({ source: competitionByPlayer, sport, event, player, market, now, injured }));
        const competitionRisk = competitionCache.get(competitionKey)?.status === "risk";
        const selectedLines = liveOnly || pregame
          ? [...lines].filter(([, pair]) => contextOnly || pregame || (pair.over && pair.under)).map(([point, pair]) => ({ point, ...pair }))
          : [mainLine(lines, sideFilter, rankBy)];
        // This player's Player Props percentages, for pre-game picks.
        const percentages = pregame && !smart ? playerPropsPercentages(quotes, key) : [];
        for (const main of selectedLines) {
          // At an integer line, two-way prices can be conditional on there being no push.
          if (!main || smart && (main.point % 1 !== 0.5 || !contextOnly && (!main.over || !main.under))) continue;
          if (injured.has(key)) {
            skipped.add(key);
            continue;
          }
          if (contextOnly) {
            for (const side of sides) {
              if (market === "match_winner" && side !== "over") continue;
              if (side === "over" && competitionRisk) continue;
              if (!main[side] || !parlayAlerts.suggestionPriceAllowed(main[side].price)) continue;
              liveChecked.add(key);
              const signal = liveRead({ sport, market, line: main.point, player, game: liveGame, side, performance: true });
              if (signal.skip || !(signal.bonus > 0)) {
                if (!liveReasons.has(key)) liveReasons.set(key, signal.skip || "unsupported");
                continue;
              }
              livePassed.add(key);
              const leg = { ...offeredLeg(event, target, marketLinkMarket, player, market, main, side),
                read: signal.read, boxFetchedAt: liveGame.updatedAt, selectionBasis: "live-context", contextScore: signal.bonus, score: signal.bonus,
                marketCheck: marketCheck(bookQuotes, key, main.point, side), ...(availability.length ? { availability } : {}) };
              const prior = best.get(key);
              if (!prior || byContextLine(leg, prior) < 0) best.set(key, leg);
            }
            continue;
          }
          let overProbability = 0;
          let lineBooks = 0;
          const chances = [];
          if (!pregame || smart) {
            for (const bookLines of quotes) {
              const pair = bookLines.get(key)?.lines.get(main.point);
              if (pair?.over && pair?.under && (!smart || Number.isFinite(pair.over.price) && Number.isFinite(pair.under.price))) {
                chances.push(overChance(pair.over.price, pair.under.price));
              }
            }
            if (chances.length < (smart ? parlayRules.minBooks : minBooks)) continue;
            overProbability = chances.reduce((sum, value) => sum + value, 0) / chances.length;
            lineBooks = chances.length;
          }
          for (const side of sides) {
            if (market === "match_winner" && side !== "over") continue;
            if (side === "over" && competitionRisk) continue;
            const outcome = main[side];
            if (!outcome || !parlayAlerts.suggestionPriceAllowed(outcome.price)) continue;
            const support = pregame && !smart ? percentageFor(percentages, main.point, side) : null;
            if (pregame && !smart && !support) continue;
            if (smart && chances.some(p => (side === "over" ? p : 1 - p) < parlayRules.smartMinProbability)) continue;
            const probability = support ? support.chance : side === "over" ? overProbability : 1 - overProbability;
            const books = support ? support.books : lineBooks;
            const price = outcome.price;
            const edge = price * probability - 1;
            const priceOk = smart || rankBy === "live-positive" ? price >= parlayRules.smartMinPrice : price > 1;
            if ((liveOnly || pregame) && (!Number.isFinite(price) || !priceOk || !Number.isFinite(probability))) continue;
            if (!liveOnly && !pregame && rankBy !== "lowest-line" && (probability < parlayRules.minProbability || price < parlayRules.minPrice ||
              price > parlayRules.maxPrice || edge < parlayRules.minEdge)) continue;
            let live = null;
            if (inPlay) {
              liveChecked.add(key);
              live = liveRead({ sport, market, line: main.point, player, game: liveGame, side, performance: rankBy === "live-performance" });
              if (live.skip) {
                if (!liveReasons.has(key)) liveReasons.set(key, live.skip);
                continue;
              }
              livePassed.add(key);
            }
            // Apply the full live signal at even odds and taper it toward either extreme.
            // The bounded bonus (at most 0.12) cannot turn an undecided pick into a certainty.
            const estimatedHitProbability = rankBy === "live-performance"
              ? probability + 4 * probability * (1 - probability) * live.bonus : null;
            const pickEstimate = estimatedHitProbability ?? probability;
            if ((liveOnly || pregame) && (!Number.isFinite(pickEstimate) ||
              pickEstimate < parlayRules.minSuggestionProbability - 1e-9 || pickEstimate > 1)) continue;
            if (smart && estimatedHitProbability !== null && !(estimatedHitProbability >= parlayRules.smartMinProbability)) continue;
            const score = estimatedHitProbability ??
              (rankBy === "live-positive" || pregame ? probability : probability + 0.5 * Math.max(-0.08, Math.min(0.08, edge)) + (live ? live.bonus : 0));
            const leg = {
              ...offeredLeg(event, target, marketLinkMarket, player, market, main, side),
              marketCheck: marketCheck(bookQuotes, key, main.point, side), ...(availability.length ? { availability } : {}),
              probability: round4(probability),
              books,
              edge: round4(edge),
              ...(support ? { probabilitySupportLine: support.point } : {}),
              ...(live ? { read: live.read, boxFetchedAt: liveGame.updatedAt } : {}),
              ...(estimatedHitProbability !== null ? {
                estimatedHitProbability, performanceAdjustment: round4(estimatedHitProbability - probability), rankingScore: round4(score)
              } : {}),
              score
            };
            const seen = best.get(key);
            if (!seen || better(leg, seen) < 0) best.set(key, leg);
          }
        }
      }
    }
    if (offered) bookGames += 1;
    if (best.size) {
      const sorted = [...best.values()].sort(byStrength);
      games.push(smart ? sorted.slice(0, 1) : sorted);
      if (Number.isFinite(fetchedAt)) pricesAt = Math.min(pricesAt, fetchedAt);
    }

  }
  const ranked = [];
  const used = new Set();
  const wanted = maxLegs + Math.max(0, alternateLegs);
  const rankedGames = liveOnly || pregame ? [games.flat().sort(byStrength)] : games;
  for (let round = 0; ranked.length < wanted; round += 1) {
    const picks = rankedGames.map(list => list[round]).filter(Boolean);
    if (!picks.length) break;
    for (const leg of picks.sort(byStrength)) {
      const key = leg.market === "moneyline" ? `moneyline:${leg.eventId}` : normalizePlayerName(leg.player);
      if (used.has(key) || ranked.length >= wanted) continue;
      used.add(key);
      const { score, ...shown } = leg;
      if (includeScore) shown._rank = score;
      ranked.push(shown);
    }
  }
  const result = {
    legs: ranked.slice(0, maxLegs),
    alternates: ranked.slice(maxLegs),
    bookGames,
    injuredSkipped: skipped.size,
    pricesAt: Number.isFinite(pricesAt) ? new Date(pricesAt).toISOString() : ""
  };
  if (!liveGames) return result;
  // Players the live read left out (counted once, by the first reason), unless another of their lines made it.
  const liveSkipped = {};
  for (const [key, reason] of liveReasons) {
    if (!livePassed.has(key)) liveSkipped[reason] = (liveSkipped[reason] || 0) + 1;
  }
  return { ...result, liveChecked: liveChecked.size, liveSkipped };
}

export function combineBestParlays(results, { maxLegs = parlayRules.maxLegs, alternateLegs = parlayRules.alternateLegs } = {}) {
  const candidates = [];
  for (const result of results || []) {
    const sport = String(result?.sport || "");
    for (const leg of [...(result?.legs || []), ...(result?.alternates || [])]) {
      const rank = leg.selectionBasis === "live-context" ? leg.contextScore : Number.isFinite(leg._rank) ? leg._rank : Number(leg.probability) || 0;
      candidates.push({ ...leg, sport, _rank: rank });
    }
  }
  // A context score is not a probability. Keep these picks first rather than comparing unlike scales.
  candidates.sort((a, b) => Number(b.selectionBasis === "live-context") - Number(a.selectionBasis === "live-context") ||
    b._rank - a._rank || quoteRank(b) - quoteRank(a) || (b.books || 0) - (a.books || 0) || a.player.localeCompare(b.player));
  const selected = [];
  const used = new Set();
  for (const candidate of candidates) {
    const key = candidate.market === "moneyline" ? `${candidate.sport}|moneyline:${candidate.eventId}` : `${candidate.sport}|${normalizePlayerName(candidate.player)}`;
    if (!candidate.player || used.has(key)) continue;
    used.add(key);
    selected.push(candidate);
    if (selected.length >= maxLegs + Math.max(0, alternateLegs)) break;
  }
  const clean = selected.map(({ _rank, ...leg }) => leg);
  return { legs: clean.slice(0, maxLegs), alternates: clean.slice(maxLegs) };
}

// Keep singleton candidates for internal cross-sport merges, but never present one as a ticket.
export function smartTicket(data) {
  const seen = new Set();
  const pool = [...data.legs, ...data.alternates].filter(leg => {
    const key = `${leg.sport || data.sport}|${leg.eventId}`;
    if (!leg.eventId || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return { ...data, smart: true, legs: pool.length >= 2 ? pool.slice(0, 2) : [], alternates: pool.slice(2) };
}

// ---- Expert review: once a suggested parlay is tracked, move each leg to the line it is most likely to hit ----
// An automated, strategy-based estimate (time left, fouls, score, minutes, form, teammates), never a guarantee.

export const reviewRules = {
  // A leg already this likely stays; otherwise the best-paying line at the book that reaches it is taken.
  safeChance: 0.75,
  // Without such a line, a safer one is only worth its lower price when it gains at least this much.
  minGain: 0.03,
  minPrice: 1.2,
  // Live: the box-score model's share of the expected stat still to come; the books' prices carry the rest.
  modelWeight: 0.6,
  maxNotes: 6
};

// How widely a stat varies around its expected value: a count's variance is phi x mean, yards use a normal curve,
// and `spread` is the uncertainty in the expected value itself (larger in-game, where the minutes are uncertain).
function reviewShape(sport, market, live) {
  const spread = live ? 0.18 : 0.08;
  const yards = { player_pass_yds: 14, player_rush_yds: 15, player_reception_yds: 18 }[market];
  if (yards) return { yards: true, phi: yards, spread };
  let phi = 1.5;
  if (soccerSupport.isSoccer(sport)) phi = 1.2;
  else if (hoopsShapes[sport]) phi = market === "player_points" ? 2.2 : 1.3;
  else if (sport === "icehockey_nhl") phi = market === "player_points" ? 1.1 : 1.15;
  else if (sport === "baseball_mlb") phi = market === "batter_hits" ? 1 : market === "batter_hits_runs_rbis" ? 1.6 : 1.2;
  return { yards: false, phi, spread };
}

function normalCdf(z) {
  const t = 1 / (1 + 0.3275911 * Math.abs(z) / Math.SQRT2);
  const tail = ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-z * z / 2);
  return z >= 0 ? 1 - tail / 2 : tail / 2;
}

// The chance of adding at least `need` more when `mean` more is expected.
function reachChance(shape, mean, need) {
  if (need <= 0) return 1;
  if (!(mean > 0)) return 0;
  const variance = shape.phi * mean + (shape.spread * mean) ** 2;
  if (shape.yards) return clamp(1 - normalCdf((need - 0.5 - mean) / Math.sqrt(Math.max(1, variance))), 0, 1);
  let below = 0;
  const count = Math.min(need, 500);
  if (variance <= mean * 1.000001) {
    let p = Math.exp(-mean);
    for (let x = 0; x < count; x += 1) { below += p; p *= mean / (x + 1); }
  } else {
    const r = mean * mean / (variance - mean);
    const q = r / (r + mean);
    let p = Math.pow(q, r);
    for (let x = 0; x < count; x += 1) { below += p; p *= (x + r) / (x + 1) * (1 - q); }
  }
  return clamp(1 - below, 0, 1);
}

// The expected amount still to come that a no-vig Over chance at a line implies.
function impliedMean(shape, chance, need) {
  if (!(need > 0) || !(chance >= 0.03 && chance <= 0.97)) return null;
  let low = 0;
  let high = Math.max(4, need * 3);
  while (reachChance(shape, high, need) < chance && high < 20_000) high *= 2;
  for (let step = 0; step < 50; step += 1) {
    const middle = (low + high) / 2;
    if (reachChance(shape, middle, need) < chance) low = middle;
    else high = middle;
  }
  return (low + high) / 2;
}

function reviewQuoteFresh(item, bookmaker, fetchedAt, live, start) {
  if (!quoteIsFresh(item, bookmaker, fetchedAt, live ? parlayRules.liveStaleQuote : parlayRules.staleQuote)) return false;
  if (!live) return true;
  // An in-game line must have moved since the start; one that hasn't is still the pre-game price.
  const updated = Date.parse(item?.last_update || bookmaker?.last_update || "");
  const began = Date.parse(start);
  return Number.isFinite(updated) && (!Number.isFinite(began) || updated >= began);
}

// The books' consensus on what he adds from here: each book's main two-way half-point lines, weighted toward the
// most balanced ones (they say the most about the middle).
function marketRemaining(shape, odds, market, key, current, live, start) {
  let total = 0, weight = 0;
  const books = new Set();
  const fetchedAt = Number(odds?.fetchedAt);
  for (const bookmaker of odds?.data?.bookmakers || []) {
    const markets = (bookmaker?.markets || []).filter(item => item?.key === market &&
      reviewQuoteFresh(item, bookmaker, fetchedAt, live, start));
    for (const [point, pair] of playerLinesAcrossMarkets(markets).get(key)?.lines || []) {
      if (!pair.over || !pair.under || Math.abs((point % 1) - 0.5) > 1e-9) continue;
      const chance = overChance(pair.over.price, pair.under.price);
      const mean = impliedMean(shape, chance, Math.floor(point) + 1 - current);
      if (mean === null) continue;
      const share = chance * (1 - chance);
      total += mean * share;
      weight += share;
      books.add(bookmaker.key);
    }
  }
  return weight ? { mean: total / weight, books: books.size } : null;
}

function hoopsMinutes(stats) {
  const text = stats.text("MIN").trim();
  if (/^\d+:[0-5]\d$/.test(text)) return Number(text.split(":")[0]) + Number(text.split(":")[1]) / 60;
  return /^\d+(?:\.\d+)?$/.test(text) ? Number(text) : null;
}

// Ejected, fouled out, or ruled out (on the bench, after the game began).
function hoopsOut(game, player, team, foulOut) {
  if (player?.ejected === true || (statReader(player?.stats).number("PF") ?? 0) >= foulOut) return true;
  if (player?.onCourt !== false || player?.onCourtConfirmed === false) return false;
  return (game.injuries || []).some(injury => injury.teamId === team.id &&
    normalizePlayerName(injury.name) === normalizePlayerName(player.name) && /^out$/i.test(injury.status) &&
    Date.parse(injury.reportedAt) >= Date.parse(game.date) && Date.parse(injury.reportedAt) <= Date.parse(game.updatedAt));
}

// Basketball: the minutes he is likely to get from here (his rotation so far, starter or bench, the score with the
// time left, foul trouble, and his +/-) times his scoring rate (blended with the line's, with shot volume for points).
function hoopsRemaining({ sport, market, line, game, found, stats, current, statName }) {
  const shape = hoopsShapes[sport];
  const clockShape = liveClockShapes[sport];
  const length = clockShape.length;
  const total = clockShape.periods * length;
  const { athlete, team, opponent } = found;
  const fouls = Math.max(0, stats.number("PF") ?? 0);
  if (hoopsOut(game, athlete, team, shape.foulOut)) {
    return { out: true, notes: [{ tone: "warn", text: athlete.ejected === true ? "Ejected — he can't add to his total"
      : fouls >= shape.foulOut ? `Fouled out with ${fouls} personal fouls — he can't add to his total` : "Ruled out during the game" }] };
  }
  const period = Math.max(1, Math.floor(Number(game.period)) || 1);
  const clockLeft = Math.min(length, clockMinutes(game.clock));
  const overtime = period > clockShape.periods;
  const left = overtime ? Math.min(5, clockLeft) : (clockShape.periods - period) * length + clockLeft;
  const elapsed = overtime ? total + (period - clockShape.periods) * 5 - left : total - left;
  const minutes = clamp(hoopsMinutes(stats) ?? 0, 0, Math.max(0, elapsed));
  const starter = athlete.starter === true;
  const usual = starter ? shape.starter : shape.bench;
  const share = clamp((minutes + usual * length) / (elapsed + length), 0.05, 1);
  const teamScore = Number.parseInt(team.score, 10) || 0;
  const opponentScore = Number.parseInt(opponent?.score, 10) || 0;
  const gap = Math.abs(teamScore - opponentScore);
  const leftShare = overtime ? 0 : left / total;
  const role = starter ? "starter" : "bench player";
  const notes = [];
  let script = 1;
  if ((gap >= 20 && leftShare <= 0.375) || (gap >= 15 && leftShare <= 0.25)) {
    script = starter ? 0.6 : 1.4;
    notes.push(starter
      ? { tone: "warn", text: `Blowout (${gap}-point gap): starters usually sit late — his minutes are cut` }
      : { tone: "good", text: `Blowout (${gap}-point gap): bench players usually get the late minutes — his minutes are raised` });
  } else if (gap >= 12 && leftShare <= 0.5) {
    script = starter ? 0.88 : 1.15;
    notes.push({ tone: starter ? "warn" : "good", text: `Lopsided game (${gap}-point gap): ${starter ? "starters may rest early" : "bench minutes may grow"}` });
  } else if (gap <= 8 && (leftShare <= 0.5 || overtime)) {
    script = starter ? 1.07 : 0.9;
    notes.push({ tone: starter ? "good" : "warn", text: `Close game (${gap === 0 ? "tied" : `${gap}-point gap`}): ${starter ? "starters stay on the floor late" : "the coach usually shortens the bench"}` });
  } else {
    notes.push({ tone: "neutral", text: `Score: ${gap === 0 ? "tied" : `${gap}-point gap`} with ${Math.round(left)} min left` });
  }
  const quarter = clockMinutes(game.clock) <= 0 ? period + 1 : period;
  const foulLimit = Math.min(quarter, clockShape.periods) + 1;
  const oneAway = fouls >= 2 && fouls === foulLimit - 1;
  const foulFactor = fouls >= foulLimit ? 0.75 : oneAway ? 0.9 : 1;
  notes.push(fouls >= foulLimit
    ? { tone: "warn", text: `Foul trouble: ${fouls} personal fouls — he will likely sit for stretches` }
    : oneAway ? { tone: "warn", text: `${fouls} personal fouls — one more puts him in foul trouble` }
      : { tone: "good", text: fouls ? `Only ${fouls} personal foul${fouls === 1 ? "" : "s"} — no foul trouble` : "No personal fouls" });
  const plusMinus = stats.number("+/-");
  const chemistry = minutes >= 12 && plusMinus !== null ? clamp(1 + plusMinus * 0.003, 0.96, 1.04) : 1;
  if (chemistry !== 1 && Math.abs(plusMinus) >= 5) {
    notes.push(plusMinus > 0
      ? { tone: "good", text: `+${plusMinus} while on the floor — his lineups are working, so his minutes are safer` }
      : { tone: "warn", text: `${plusMinus} while on the floor — his lineups are struggling` });
  }
  const remainingMinutes = Math.min(left, left * share * script * foulFactor * chemistry);
  const teamVolume = nbaTeamVolume(team), opponentVolume = nbaTeamVolume(opponent);
  const league = sport === "basketball_wnba" ? 80 : 100;
  const possessions = teamVolume && opponentVolume && elapsed >= 6
    ? (teamVolume.possessions + opponentVolume.possessions) / 2 / elapsed * total : null;
  const pace = possessions === null ? 1 : clamp(possessions / league, 0.92, 1.08);
  if (Math.abs(pace - 1) >= 0.03) {
    notes.push({ tone: pace > 1 ? "good" : "warn", text: `${pace > 1 ? "Fast" : "Slow"} game: about ${Math.round(possessions)} possessions per team on this pace` });
  }
  const priorRate = line / Math.max(total * 0.25, share * total) * pace;
  let rate = (current + priorRate * 10) / (minutes + 10);
  let form = `${current} ${statName} in ${Math.round(minutes)} min`;
  if (market === "player_points") {
    const fg = shotPair(stats, "FG"), threes = shotPair(stats, "3PT"), ft = shotPair(stats, "FT");
    if (fg && threes && ft && threes.attempts <= fg.attempts) {
      const opportunity = (fg.attempts - threes.attempts) * 0.9 + threes.attempts * 1.05 + ft.attempts * 0.75;
      rate = (rate + (opportunity + priorRate * 10) / (minutes + 10)) / 2;
      form += `, ${fg.made} of ${fg.attempts} shooting, ${ft.attempts} free throws`;
    }
  }
  let assisted = 1;
  if (market === "player_assists") {
    let assists = 0, made = 0;
    for (const player of team.players || []) {
      const box = statReader(player.stats);
      assists += box.number("AST") ?? 0;
      made += shotPair(box, "FG")?.made ?? 0;
    }
    if (made >= 8) {
      assisted = clamp(1 + (assists / made - 0.6) * 0.3, 0.95, 1.05);
      if (Math.abs(assisted - 1) >= 0.02) notes.push({ tone: assisted > 1 ? "good" : "warn", text: `Team chemistry: ${Math.round(assists / made * 100)}% of his team's baskets are assisted` });
    }
  }
  const outs = (team.players || []).filter(player => player !== athlete &&
    (hoopsMinutes(statReader(player.stats)) ?? 0) > 0 && hoopsOut(game, player, team, shape.foulOut) &&
    (player.starter === true || (shotPair(statReader(player.stats), "FG")?.attempts ?? 0) >= 4 ||
      (statReader(player.stats).number("AST") ?? 0) >= 2));
  const usage = 1 + Math.min(2, outs.length) * (market === "player_rebounds" ? 0.025 : 0.04);
  if (outs.length) notes.push({ tone: "good", text: `${outs.map(player => player.name).join(", ")} out — more of the ${statName} for him` });
  notes.unshift(
    { tone: "neutral", text: `About ${Math.round(left)} min left; as a ${role} with ${Math.round(minutes)} played, he projects to about ${Math.round(remainingMinutes)} more` },
    { tone: "neutral", text: `Form: ${form}` }
  );
  return { out: false, mean: Math.max(0, rate * remainingMinutes * assisted * usage), notes };
}

// Hockey, baseball, football and soccer: his rate so far (blended with the line's) over the share of the game left,
// shifted by what the score does to his role.
function gameRemaining({ sport, market, line, clock, found, stats, current, statName, margin }) {
  const notes = [];
  if (found.athlete.ejected === true) return { out: true, notes: [{ tone: "warn", text: "Ejected — he can't add to his total" }] };
  let rate = (current + line * 0.25) / (clock.progress + 0.25);
  let rest = Math.max(0, 1 - clock.progress);
  let factor = 1;
  const late = clock.progress >= 2 / 3;
  const trailing = margin < 0, leading = margin > 0;
  if (soccerSupport.isSoccer(sport)) {
    if ((stats.number("RC") || 0) > 0) return { out: true, notes: [{ tone: "warn", text: "Sent off — he can't add to his total" }] };
    if ((stats.number("SUBOUT") || 0) > 0) return { out: true, notes: [{ tone: "warn", text: "Substituted off — he can't add to his total" }] };
    if (!found.athlete.appeared) return { out: false, mean: null, notes: [{ tone: "neutral", text: "Hasn't come on yet — the sportsbooks' prices decide" }] };
    if (late && market !== "player_assists" && (trailing || leading)) {
      factor = trailing ? 1.1 : 0.92;
      notes.push({ tone: trailing ? "good" : "warn", text: trailing ? "His team is chasing the game — more shots late" : "His team is protecting a lead — fewer shots late" });
    }
  } else if (market === "pitcher_strikeouts") {
    const pitchers = (found.team.players || []).filter(other => statReader(other?.stats).text("Pitching IP") !== "");
    if (pitchers[pitchers.length - 1] !== found.athlete) return { out: true, notes: [{ tone: "warn", text: "Out of the game — his strikeouts are final" }] };
    const pitched = stats.number("Pitching IP") ?? 0;
    const innings = Math.floor(pitched) + Math.round((pitched % 1) * 10) / 3;
    rate = (current + (line / 6) * 1.5) / (innings + 1.5);
    rest = Math.min(clock.left, Math.max(0.5, 6 - innings));
    notes.push({ tone: "neutral", text: `Still pitching after ${stats.text("Pitching IP") || "0"} innings; about ${round1(rest)} more expected` });
  } else if (sport.startsWith("americanfootball")) {
    const passing = market === "player_pass_yds", rushing = market === "player_rush_yds";
    if (clock.progress >= 0.5 && trailing) {
      factor = passing ? 1.12 : rushing ? 0.85 : 1.08;
      notes.push({ tone: rushing ? "warn" : "good", text: `Trailing by ${-margin} in the second half: ${rushing ? "fewer runs" : "more passing"} expected` });
    } else if (clock.progress >= 0.5 && margin >= 10) {
      factor = rushing ? 1.12 : passing ? 0.88 : 0.92;
      notes.push({ tone: rushing ? "good" : "warn", text: `Leading by ${margin} in the second half: ${rushing ? "more runs to run out the clock" : "fewer passes"} expected` });
    }
    if (Math.abs(margin) >= 21 && clock.progress >= 0.75) {
      factor *= 0.7;
      notes.push({ tone: "warn", text: `Blowout (${Math.abs(margin)} points): starters may come out` });
    }
  } else if (sport === "icehockey_nhl" && late && (trailing || leading)) {
    if (market === "player_total_saves") {
      factor = leading ? 1.1 : 0.92;
      notes.push({ tone: leading ? "good" : "warn", text: leading ? "His team leads in the 3rd — the other side will push for shots" : "His team trails in the 3rd — fewer shots against" });
    } else {
      factor = trailing ? (market === "player_points" ? 1.05 : 1.12) : (market === "player_points" ? 0.95 : 0.9);
      notes.push({ tone: trailing ? "good" : "warn", text: trailing ? "His team trails in the 3rd — more pressure and an extra attacker late" : "His team leads in the 3rd — it will sit back" });
    }
  }
  notes.unshift(
    { tone: "neutral", text: `${clock.label}: ${timeLeftText(clock)} left` },
    { tone: "neutral", text: `Form: ${current} ${statName} so far` }
  );
  return { out: false, mean: Math.max(0, rate * rest * factor), notes };
}

const percentText = value => `${Math.round(value * 100)}%`;

// Reviews one tracked pick against the book's current lines. Returns the line to take at the book (the same one
// when nothing is clearly safer) with the estimated chance, and notes on what the review weighed.
// status: updated | kept | won | lost | out | final | unavailable.
export function reviewParlayLeg({ sport, market, player, side, line, book, odds, game = null, start = "", injured = new Set(),
  now = Date.now(), event = null, eventId = "", competitionByPlayer = null }) {
  const sideName = side === "under" ? "Under" : "Over";
  const competition = competitionByPlayer
    ? eventId && String(event?.id) === String(eventId) && Date.parse(start) === Date.parse(event?.commence_time)
      ? competitionFor({ source: competitionByPlayer, sport, event, player, market, now, injured })
      : competitionUnavailable() : null;
  const base = { side, line, target: Math.floor(line) + 1, price: null, link: "", alternate: false,
    from: { line, estimate: null }, estimate: null, projected: null, current: null };
  const finish = (status, extra = {}) => {
    const result = { ...base, ...extra, status };
    if (competition) result.competition = ["won", "lost", "out", "final", "unavailable"].includes(status)
      ? competitionUnavailable() : competition;
    result.target = Math.floor(result.line) + 1;
    result.notes = (extra.notes || []).slice(0, reviewRules.maxNotes);
    return result;
  };
  if (!bestParlayMarkets[sport]?.includes(market) || !["over", "under"].includes(side) || !Number.isFinite(line) || line <= 0) {
    return finish("unavailable", { notes: [{ tone: "warn", text: "This pick can't be reviewed" }] });
  }
  if (tennisSupport.isTennis(sport)) {
    if (game?.tennis?.review || game?.state === "post" && !game?.tennis?.complete) {
      return finish("unavailable", { notes: [{ tone: "warn", text: "The tennis result is uncertain; check your sportsbook." }] });
    }
    if (game?.state === "post") return finish("final", { notes: [{ tone: "neutral", text: "The match is over; confirm settlement with your sportsbook." }] });
    return finish("kept", { notes: [{ tone: "neutral", text: "Tennis picks are not re-lined or settled by this review; the tracker waits for a verified final." }] });
  }
  if (game?.state === "post") return finish("final", { notes: [{ tone: "neutral", text: "The game is over" }] });
  // Game and team totals settle on the scoreboard; the review only reports hits, it does not re-line them.
  if (scoreParlayMarkets.has(market)) {
    if (game?.state === "in") {
      const teams = Array.isArray(game?.teams) ? game.teams : [];
      const teamScore = team => Number.parseInt(team?.score, 10) || 0;
      const wanted = normalizePlayerName(player);
      const team = market === "team_totals"
        ? teams.find(item => normalizePlayerName(item?.name) === wanted) ||
          teams.find(item => nameWords(item?.name).pop() === nameWords(player).pop())
        : null;
      const current = market === "team_totals"
        ? (team ? teamScore(team) : null)
        : (teams.length ? teams.reduce((sum, item) => sum + teamScore(item), 0) : null);
      if (current !== null) {
        base.current = current;
        if (current >= Math.floor(line) + 1) {
          return side === "under"
            ? finish("lost", { estimate: 0, from: { line, estimate: 0 }, notes: [{ tone: "warn", text: `Already at ${current}, over the ${line} line` }] })
            : finish("won", { estimate: 1, from: { line, estimate: 1 }, notes: [{ tone: "good", text: `Already at ${current} — this leg has hit` }] });
        }
      }
    }
    return finish("kept", { notes: [{ tone: "neutral", text: "Game and team totals follow the scoreboard; this review does not re-line them." }] });
  }
  const key = normalizePlayerName(player);
  const live = game?.state === "in";
  const statName = soccerSupport.isSoccer(sport) ? soccerSupport.marketStats[market] || "" : liveStatNames[market] || "";
  let current = 0;
  let model = null;
  const notes = [];
  if (live) {
    const clock = liveClock(sport, game);
    const found = findLivePlayer(game, player);
    const stats = found ? statReader(found.athlete.stats) : null;
    const value = stats ? liveStatValue(sport, market, stats) : null;
    if (!clock || value === null) {
      return finish("kept", { notes: [{ tone: "neutral", text: "His live box score isn't available yet — the pick is unchanged" }] });
    }
    current = value;
    base.current = value;
    const reached = current >= Math.floor(line) + 1;
    if (side === "over" && reached) return finish("won", { estimate: 1, from: { line, estimate: 1 }, notes: [{ tone: "good", text: `Already has ${current} ${statName} — this leg has hit` }] });
    if (side === "under" && reached) return finish("lost", { estimate: 0, from: { line, estimate: 0 }, notes: [{ tone: "warn", text: `Already has ${current} ${statName}, over the line` }] });
    const context = { sport, market, line, game, clock, found, stats, current, statName,
      margin: (Number.parseInt(found.team.score, 10) || 0) - (Number.parseInt(found.opponent?.score, 10) || 0) };
    model = hoopsShapes[sport] ? hoopsRemaining(context) : gameRemaining(context);
    if (model.out) {
      return side === "under"
        ? finish("won", { estimate: 1, from: { line, estimate: 1 }, notes: [...model.notes, { tone: "good", text: `${current} ${statName} stays under ${line}` }] })
        : finish("out", { estimate: 0, from: { line, estimate: 0 }, notes: model.notes });
    }
    notes.push(...model.notes);
  } else if (injured.has(key)) {
    return finish("kept", { notes: [{ tone: "warn", text: "He is on the injury report — check his status before betting" }] });
  } else if (Number.isFinite(Date.parse(start)) && Date.parse(start) <= now && game?.state !== "pre") {
    return finish("kept", { notes: [{ tone: "neutral", text: "The live box score isn't available yet — the pick is unchanged" }] });
  }
  const shape = reviewShape(sport, market, live);
  const consensus = marketRemaining(shape, odds, market, key, current, live, start);
  const modelMean = Number.isFinite(model?.mean) ? model.mean : null;
  const mean = modelMean !== null && consensus ? reviewRules.modelWeight * modelMean + (1 - reviewRules.modelWeight) * consensus.mean
    : modelMean ?? consensus?.mean ?? null;
  if (mean === null) {
    return finish("kept", { notes: [...notes, { tone: "neutral", text: "Not enough sportsbook prices to compare his lines — the pick is unchanged" }] });
  }
  if (!live) notes.push({ tone: "neutral", text: `Before the game: ${consensus.books} sportsbook${consensus.books === 1 ? "'s" : "s'"} prices put him near ${round1(mean)} ${statName}` });
  else if (consensus) notes.push({ tone: "neutral", text: `Live prices at ${consensus.books} sportsbook${consensus.books === 1 ? "" : "s"} were blended in` });
  const projected = round1(current + mean);
  const chanceAt = point => {
    const reach = reachChance(shape, mean, Math.floor(point) + 1 - current);
    return round4(side === "over" ? reach : 1 - reach);
  };
  const fromEstimate = chanceAt(line);
  const target = (odds?.data?.bookmakers || []).find(item => item?.key === book);
  const fetchedAt = Number(odds?.fetchedAt);
  const offered = (target?.markets || []).filter(item => [market, `${market}_alternate`].includes(item?.key) &&
    reviewQuoteFresh(item, target, fetchedAt, live, start));
  const candidates = [];
  for (const [point, pair] of playerLinesAcrossMarkets(offered).get(key)?.lines || []) {
    const outcome = pair[side];
    if (!outcome || Math.abs((point % 1) - 0.5) > 1e-9 || !(outcome.price >= reviewRules.minPrice)) continue;
    if (side === "over" ? point > line + 1e-9 : point < line - 1e-9) continue;
    if (side === "over" ? Math.floor(point) + 1 <= current : current > point) continue;
    candidates.push({ point, price: outcome.price, link: httpsLink(outcome.link), alternate: Boolean(outcome.alternate), estimate: chanceAt(point) });
  }
  const own = candidates.find(candidate => Math.abs(candidate.point - line) < 1e-9) || null;
  let pick = own;
  const riskOver = side === "over" && competition?.status === "risk";
  if (!own || own.estimate < reviewRules.safeChance || riskOver) {
    const choices = riskOver && own?.estimate >= reviewRules.safeChance
      ? candidates.filter(candidate => candidate.point < line && candidate.estimate >= own.estimate + reviewRules.minGain)
      : candidates;
    const safe = choices.filter(candidate => candidate.estimate >= reviewRules.safeChance)
      .sort((a, b) => b.price - a.price || b.estimate - a.estimate)[0];
    const strongest = [...choices].sort((a, b) => b.estimate - a.estimate || b.price - a.price)[0];
    if (safe) pick = safe;
    else if (strongest && (!own || strongest.estimate >= own.estimate + reviewRules.minGain)) pick = strongest;
  }
  const shared = { from: { line, estimate: fromEstimate }, projected, basis: {
    source: modelMean !== null ? (consensus ? "live-blend" : "live-model") : live ? "live-market" : "pregame-market",
    books: consensus?.books ?? 0
  } };
  if (!pick) {
    return finish("kept", { ...shared, estimate: fromEstimate, notes: [
      { tone: "neutral", text: `The sportsbook isn't offering a safer ${sideName} for him right now — kept ${sideName} ${line} (about ${percentText(fromEstimate)})` },
      ...notes] });
  }
  const moved = Math.abs(pick.point - line) > 1e-9;
  const decision = moved
    ? { tone: "good", text: `Moved to ${sideName} ${pick.point}: about ${percentText(pick.estimate)} to hit, up from ${percentText(fromEstimate)} at ${line}` }
    : pick.estimate >= reviewRules.safeChance
      ? { tone: "good", text: `${sideName} ${line} already rates about ${percentText(pick.estimate)} — kept` }
      : { tone: "neutral", text: `No clearly safer ${sideName} at a fair price — kept ${line} (about ${percentText(pick.estimate)})` };
  return finish(moved ? "updated" : "kept", { ...shared, line: pick.point, price: pick.price, link: pick.link, alternate: pick.alternate,
    estimate: pick.estimate, notes: [decision, ...notes] });
}
