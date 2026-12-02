// BoltOdds feed: one snapshot on start, then live WebSocket updates kept in memory. Requests are answered in
// The Odds API's shape so the rest of the server works unchanged.
import { createHash } from "node:crypto";
import soccerSupport from "./soccer.js";

const base = "https://spro.agency/api";
const socketUrl = "wss://spro.agency/api";

const sportNames = {
  basketball_nba: "NBA",
  basketball_wnba: "WNBA",
  icehockey_nhl: "NHL",
  baseball_mlb: "MLB",
  americanfootball_nfl: "NFL",
  americanfootball_ncaaf: "NCAAF",
  soccer_epl: "EPL",
  soccer_spain_la_liga: "La Liga",
  soccer_germany_bundesliga: "Bundesliga",
  soccer_italy_serie_a: "Serie A",
  soccer_france_ligue_one: "Ligue 1",
  soccer_usa_mls: "MLS",
  soccer_uefa_champs_league: "Champions League"
};
const sportKeys = new Map(Object.entries(sportNames).map(([key, name]) => [name, key]));
// The Trial plan streams three sports; paid plans can list more in BOLTODDS_SPORTS.
export const defaultSports = ["basketball_nba", "americanfootball_nfl", "icehockey_nhl"];
export function boltSports(value) {
  const listed = String(value || "").split(",").map(item => item.trim()).filter(Boolean)
    .map(item => Object.hasOwn(sportNames, item) ? item : sportKeys.get(item)).filter(Boolean);
  return listed.length ? [...new Set(listed)] : defaultSports;
}

// App sportsbook key -> BoltOdds sportsbook key.
const bookNames = {
  draftkings: "draftkings", fanduel: "fanduel", betmgm: "betmgm", williamhill_us: "caesars", fanatics: "fanatics",
  espnbet: "thescore", betrivers: "betrivers", hardrockbet: "hardrock", ballybet: "ballybet", bovada: "bovada",
  betonlineag: "betonline"
};
const bookKeys = new Map(Object.entries(bookNames).map(([key, name]) => [name, key]));
const bookTitles = {
  draftkings: "DraftKings", fanduel: "FanDuel", betmgm: "BetMGM", williamhill_us: "Caesars", fanatics: "Fanatics",
  espnbet: "theScore Bet", betrivers: "BetRivers", hardrockbet: "Hard Rock Bet", ballybet: "Bally Bet", bovada: "Bovada",
  betonlineag: "BetOnline.ag"
};

const hoops = {
  Points: "player_points", Rebounds: "player_rebounds", Assists: "player_assists", Threes: "player_threes",
  Blocks: "player_blocks", Steals: "player_steals", Turnovers: "player_turnovers",
  "Points + Assists + Rebounds": "player_points_rebounds_assists", "Points + Rebounds + Assists": "player_points_rebounds_assists"
};
const football = {
  "Passing Yards": "player_pass_yds", "Passing Touchdowns": "player_pass_tds", "Pass Completions": "player_pass_completions",
  "Passing Attempts": "player_pass_attempts", "Interceptions Thrown": "player_pass_interceptions", "Rushing Yards": "player_rush_yds",
  "Rushing Touchdowns": "player_rush_tds", "Rushing Attempts": "player_rush_attempts", Receptions: "player_receptions",
  "Receiving Yards": "player_reception_yds", "Receiving Touchdowns": "player_reception_tds"
};
const soccerMarkets = { Shots: "player_shots", "Shots On Target": "player_shots_on_target", Assists: "player_assists" };
// BoltOdds market name -> app market key, per sport. MLB names follow BoltOdds' naming but are unconfirmed off-season.
const marketNames = {
  NBA: hoops,
  WNBA: hoops,
  NHL: {
    Points: "player_points", Goals: "player_goals", Assists: "player_assists", "Shots On Goal": "player_shots_on_goal",
    "Blocked Shots": "player_blocked_shots", "Power Play Points": "player_power_play_points", Saves: "player_total_saves"
  },
  MLB: {
    Hits: "batter_hits", "Total Bases": "batter_total_bases", "Home Runs": "batter_home_runs", RBIs: "batter_rbis",
    Runs: "batter_runs_scored", "Hits + Runs + RBIs": "batter_hits_runs_rbis", Walks: "batter_walks",
    "Stolen Bases": "batter_stolen_bases", Strikeouts: "pitcher_strikeouts", "Hits Allowed": "pitcher_hits_allowed",
    "Earned Runs": "pitcher_earned_runs", Outs: "pitcher_outs"
  },
  NFL: football,
  NCAAF: football
};
for (const [key, name] of Object.entries(sportNames)) if (soccerSupport.isSoccer(key)) marketNames[name] = soccerMarkets;

function httpError(status, message) {
  return Object.assign(new Error(message), { status });
}

export function americanToDecimal(odds) {
  const value = Number.parseFloat(String(odds ?? "").replace("+", ""));
  if (!Number.isFinite(value) || value === 0 || Math.abs(value) < 100) return null;
  return Math.round((value > 0 ? 1 + value / 100 : 1 + 100 / -value) * 10_000) / 10_000;
}

// BoltOdds lists start times as US Eastern wall-clock time: "2026-11-01, 09:12 PM".
export function easternTime(when) {
  const match = /^(\d{4})-(\d{2})-(\d{2}),\s*(\d{1,2}):(\d{2})\s*([AP]M)$/i.exec(String(when || "").trim());
  if (!match) return "";
  const [, year, month, day, hourText, minute, half] = match;
  const hour = Number(hourText) % 12 + (half.toUpperCase() === "PM" ? 12 : 0);
  const wall = Date.UTC(Number(year), Number(month) - 1, Number(day), hour, Number(minute));
  const offsetAt = time => {
    const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", {
      timeZone: "America/New_York", hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit"
    }).formatToParts(new Date(time)).map(part => [part.type, part.value]));
    return Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute)) - time;
  };
  let utc = wall - offsetAt(wall);
  utc = wall - offsetAt(utc);
  return new Date(utc).toISOString();
}

export function eventId(sport, game) {
  return createHash("sha1").update(`${sport}|${game}`).digest("hex");
}

export function createBoltFeed({
  key, sports: chosen = defaultSports, fetchImpl = globalThis.fetch, WebSocketImpl = globalThis.WebSocket, now = Date.now, log = console,
  sleep = ms => new Promise(resolve => setTimeout(resolve, ms)), snapshotSports = 4, snapshotGapMs = 11_000
} = {}) {
  const covered = new Set(chosen.filter(sport => Object.hasOwn(sportNames, sport)));
  const games = new Map();
  let ready = null;
  let socket = null;
  let healthyAt = 0;
  let retryMs = 5_000;
  let lastSnapshot = 0;
  let failedAt = -Infinity;
  let stopped = false;
  const filters = {
    sports: [...covered].map(sport => sportNames[sport]),
    sportsbooks: Object.values(bookNames),
    markets: [...new Set([...covered].flatMap(sport => Object.keys(marketNames[sportNames[sport]] || {})))]
  };

  function apply(message) {
    const data = message?.data;
    const action = message?.action;
    if (action === "ping") {
      healthyAt = now();
      return;
    }
    if (action === "book_clear" || action === "sport_clear") {
      for (const [id, entry] of games) {
        if (action === "sport_clear" && entry.boltSport !== data?.sport) continue;
        entry.books.delete(data?.sportsbook);
        if (!entry.books.size) games.delete(id);
      }
      return;
    }
    if (!["initial_state", "game_update", "game_added", "line_update", "game_removed"].includes(action)) return;
    const sport = sportKeys.get(data?.sport);
    if (!covered.has(sport) || !data.game || !data.sportsbook) return;
    const id = eventId(sport, data.game);
    let entry = games.get(id);
    if (action === "game_removed") {
      entry?.books.delete(data.sportsbook);
      if (entry && !entry.books.size) games.delete(id);
      return;
    }
    const start = easternTime(data.info?.when);
    if (!entry) {
      if (!start) return;
      entry = { id, sport, boltSport: data.sport, game: data.game, home: data.home_team || "", away: data.away_team || "", start, books: new Map() };
      games.set(id, entry);
    }
    let book = entry.books.get(data.sportsbook);
    if (!book || action !== "line_update") {
      book = { link: data.info?.link || "", outcomes: new Map() };
      entry.books.set(data.sportsbook, book);
    }
    for (const [name, outcome] of Object.entries(data.outcomes || {})) {
      if (outcome?.odds === null || outcome?.odds === undefined || outcome.odds === "") book.outcomes.delete(name);
      else book.outcomes.set(name, outcome);
    }
    book.updatedAt = Date.parse(message.timestamp) || now();
    healthyAt = now();
  }

  function applyAll(payload) {
    for (const message of Array.isArray(payload) ? payload : [payload]) apply(message);
  }

  function query(extra = {}) {
    const params = new URLSearchParams({ key });
    for (const [name, values] of Object.entries({ ...filters, ...extra })) for (const value of values) params.append(name, value);
    return params;
  }

  async function getJson(path, params) {
    const reply = await fetchImpl(`${base}/${path}?${params}`, { signal: AbortSignal.timeout(30_000) });
    if (!reply.ok) throw httpError(reply.status === 401 || reply.status === 403 ? 503 : 502, `BoltOdds ${path} failed (HTTP ${reply.status}).`);
    return reply.json();
  }

  async function snapshot() {
    lastSnapshot = now();
    const listed = Object.values(await getJson("get_games", new URLSearchParams({ key })) || {});
    const scheduled = filters.sports.filter(sport => listed.some(game => game?.sport === sport));
    games.clear();
    // The snapshot only honours the first few sports in a filter, so they are loaded in small batches.
    for (let index = 0; index < scheduled.length; index += snapshotSports) {
      if (index) await sleep(snapshotGapMs);
      applyAll(await getJson("snapshot", query({ sports: scheduled.slice(index, index + snapshotSports) })));
    }
    healthyAt = now();
  }

  function connect() {
    if (stopped || !WebSocketImpl) return;
    socket = new WebSocketImpl(`${socketUrl}?key=${encodeURIComponent(key)}`);
    // BoltOdds sends binary frames.
    socket.binaryType = "arraybuffer";
    socket.addEventListener("message", event => {
      let payload;
      try {
        payload = JSON.parse(typeof event.data === "string" ? event.data : new TextDecoder().decode(event.data));
      } catch {
        return;
      }
      const first = Array.isArray(payload) ? payload[0] : payload;
      if (first?.action === "socket_connected") {
        retryMs = 5_000;
        healthyAt = now();
        socket.send(JSON.stringify({ action: "subscribe", filters }));
        return;
      }
      if (first?.action === "error") log.error("BoltOdds:", first.message);
      applyAll(payload);
    });
    socket.addEventListener("close", () => {
      socket = null;
      if (stopped) return;
      const wait = retryMs;
      retryMs = Math.min(retryMs * 2, 120_000);
      setTimeout(() => {
        // A long gap may have missed updates, so the full state is reloaded (at most every 15 minutes, to save tokens).
        const refresh = now() - lastSnapshot > 15 * 60_000 ? snapshot().catch(error => log.error("BoltOdds:", error.message)) : Promise.resolve();
        refresh.finally(connect);
      }, wait).unref?.();
    });
    socket.addEventListener("error", () => {});
  }

  function start() {
    // After a failed load, wait a minute before trying again so requests can't burn snapshot tokens.
    if (!ready && now() - failedAt < 60_000) return Promise.reject(httpError(503, "Live odds are reconnecting. Please try again in a minute."));
    ready ||= snapshot().then(connect, error => {
      ready = null;
      failedAt = now();
      throw error;
    });
    return ready;
  }

  function sports() {
    const active = new Set([...games.values()].map(entry => entry.sport));
    return [...covered].map(sport => ({
      key: sport,
      group: sport.split("_")[0],
      title: soccerSupport.leagues[sport]?.title || sportNames[sport],
      description: sportNames[sport],
      active: active.has(sport),
      has_outrights: false
    }));
  }

  function summary(entry) {
    return { id: entry.id, sport_key: entry.sport, sport_title: sportNames[entry.sport], commence_time: entry.start, home_team: entry.home, away_team: entry.away };
  }

  function odds(entry, params) {
    const wanted = new Set(String(params.markets || "").split(",").map(item => item.trim()).filter(Boolean));
    const onlyBooks = String(params.bookmakers || "").split(",").map(item => item.trim()).filter(Boolean);
    const names = marketNames[entry.boltSport] || {};
    const teams = new Set([entry.home, entry.away]);
    const bookmakers = [];
    for (const [boltBook, book] of entry.books) {
      const bookKey = bookKeys.get(boltBook);
      if (!bookKey || (onlyBooks.length && !onlyBooks.includes(bookKey))) continue;
      // A quiet market is still current while the stream is healthy.
      const lastUpdate = new Date(Math.max(book.updatedAt || 0, healthyAt)).toISOString();
      const markets = new Map();
      for (const outcome of book.outcomes.values()) {
        const market = names[outcome.outcome_name];
        const side = String(outcome.outcome_over_under || "");
        const point = Number(outcome.outcome_line);
        const price = americanToDecimal(outcome.odds);
        if (!market || !/^(over|under)$/i.test(side) || !Number.isFinite(point) || !price) continue;
        if (!outcome.outcome_target || teams.has(outcome.outcome_target)) continue;
        if (!markets.has(market)) markets.set(market, new Map());
        const lines = markets.get(market);
        const lineKey = `${outcome.outcome_target}|${point}`;
        if (!lines.has(lineKey)) lines.set(lineKey, []);
        lines.get(lineKey).push({
          name: side.charAt(0).toUpperCase() + side.slice(1).toLowerCase(),
          description: outcome.outcome_target,
          point,
          price,
          ...(typeof outcome.link === "string" && /^https:\/\//i.test(outcome.link) ? { link: outcome.link } : {})
        });
      }
      const listed = [];
      for (const [market, lines] of markets) {
        // Lines priced on both sides read as the main market; one-sided ladder rungs as the alternate market.
        const main = [...lines.values()].filter(pair => pair.length > 1).flat();
        const alternate = [...lines.values()].filter(pair => pair.length === 1).flat();
        if (wanted.has(market) && main.length) listed.push({ key: market, last_update: lastUpdate, outcomes: main });
        if (wanted.has(`${market}_alternate`) && alternate.length) listed.push({ key: `${market}_alternate`, last_update: lastUpdate, outcomes: alternate });
      }
      if (!listed.length) continue;
      bookmakers.push({
        key: bookKey,
        title: bookTitles[bookKey] || bookKey,
        last_update: lastUpdate,
        ...(/^https:\/\//i.test(book.link) ? { link: book.link } : {}),
        markets: listed
      });
    }
    return { ...summary(entry), bookmakers };
  }

  // Answers The Odds API v4 paths the server uses: sports/, sports/{sport}/events and sports/{sport}/events/{id}/odds.
  async function request(endpoint, params = {}) {
    await start();
    if (endpoint === "sports/") return sports();
    const match = /^sports\/([^/]+)\/events\/?(?:([^/]+)\/odds\/?)?$/.exec(endpoint);
    if (!match) throw httpError(404, "This odds request is not available from BoltOdds.");
    const sport = decodeURIComponent(match[1]);
    if (!match[2]) {
      return [...games.values()].filter(entry => entry.sport === sport)
        .sort((a, b) => Date.parse(a.start) - Date.parse(b.start)).map(summary);
    }
    const entry = games.get(decodeURIComponent(match[2]));
    if (!entry || entry.sport !== sport) throw httpError(404, "This game is no longer on the board.");
    return odds(entry, params);
  }

  function stop() {
    stopped = true;
    socket?.close();
  }

  return { request, start, stop, apply: applyAll, covers: sport => covered.has(sport), sports: [...covered] };
}
