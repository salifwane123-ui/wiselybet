const leagues = {
  basketball_nba: "NBA", basketball_wnba: "WNBA", baseball_mlb: "MLB",
  americanfootball_nfl: "NFL", americanfootball_ncaaf: "NCAAF", icehockey_nhl: "NHL",
  tennis_atp_tour: "ATP", tennis_wta_tour: "WTA",
  soccer_epl: "EPL", soccer_spain_la_liga: "LA_LIGA", soccer_uefa_champs_league: "UEFA_CHAMPIONS_LEAGUE",
  soccer_usa_mls: "MLS", soccer_italy_serie_a: "IT_SERIE_A", soccer_germany_bundesliga: "BUNDESLIGA",
  soccer_france_ligue_one: "FR_LIGUE_1"
};
export const sportsGameOddsSports = new Set(Object.keys(leagues));
const markets = {
  basketball_nba: {
    points: "player_points", rebounds: "player_rebounds", assists: "player_assists",
    threePointersMade: "player_threes", blocks: "player_blocks", steals: "player_steals",
    turnovers: "player_turnovers", "points+rebounds+assists": "player_points_rebounds_assists"
  },
  icehockey_nhl: {
    "goals+assists": "player_points", points: "player_goals", assists: "player_assists",
    shots_onGoal: "player_shots_on_goal", blocks: "player_blocked_shots",
    "powerPlay_goals+assists": "player_power_play_points", goalie_saves: "player_total_saves"
  },
  baseball_mlb: {
    batting_hits: "batter_hits", batting_totalBases: "batter_total_bases",
    batting_homeRuns: "batter_home_runs", batting_RBI: "batter_rbis",
    points: "batter_runs_scored", "batting_hits+runs+rbi": "batter_hits_runs_rbis",
    batting_basesOnBalls: "batter_walks", batting_stolenBases: "batter_stolen_bases",
    pitching_strikeouts: "pitcher_strikeouts", pitching_hits: "pitcher_hits_allowed",
    pitching_earnedRuns: "pitcher_earned_runs", pitching_outs: "pitcher_outs"
  },
  americanfootball_nfl: {
    passing_yards: "player_pass_yds", passing_touchdowns: "player_pass_tds",
    passing_completions: "player_pass_completions", passing_attempts: "player_pass_attempts",
    passing_interceptions: "player_pass_interceptions", rushing_yards: "player_rush_yds",
    rushing_touchdowns: "player_rush_tds", rushing_attempts: "player_rush_attempts",
    receiving_receptions: "player_receptions", receiving_yards: "player_reception_yds",
    receiving_touchdowns: "player_reception_tds", "passing+rushing_yards": "player_pass_rush_yds",
    "rushing+receiving_yards": "player_rush_reception_yds"
  }
};
markets.basketball_wnba = markets.basketball_nba;
markets.americanfootball_ncaaf = markets.americanfootball_nfl;
markets.tennis_atp_tour = {};
markets.tennis_wta_tour = {};
const soccerMarkets = { shots: "player_shots", shots_onGoal: "player_shots_on_target", assists: "player_assists" };
for (const sport of sportsGameOddsSports) {
  if (sport.startsWith("soccer_")) markets[sport] = soccerMarkets;
}
const bookNames = {
  draftkings: ["draftkings", "DraftKings"], fanduel: ["fanduel", "FanDuel"],
  caesars: ["williamhill_us", "Caesars"], betmgm: ["betmgm", "BetMGM"],
  fanatics: ["fanatics", "Fanatics"], betrivers: ["betrivers", "BetRivers"],
  ballybet: ["ballybet", "Bally Bet"], espnbet: ["espnbet", "ESPN BET"],
  hardrockbet: ["hardrockbet", "Hard Rock Bet"], bovada: ["bovada", "Bovada"],
  betonline: ["betonlineag", "BetOnline.ag"], mybookie: ["mybookieag", "MyBookie.ag"],
  lowvig: ["lowvig", "LowVig"], betus: ["betus", "BetUS"]
};
const fail = (status, message) => Object.assign(new Error(message), { status });
const num = value => value !== null && value !== undefined && String(value).trim() !== "" &&
  Number.isFinite(Number(value)) ? Number(value) : null;
const decimal = value => {
  const price = num(value);
  return price !== null && Math.abs(price) >= 100 ? price > 0 ? 1 + price / 100 : 1 + 100 / -price : null;
};
const cleanLink = value => {
  if (typeof value !== "string") return undefined;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password ? url.href : undefined;
  } catch {
    return undefined;
  }
};
const teamName = team => team?.names?.long || team?.names?.medium || "";
const validId = id => typeof id === "string" && /^[a-z0-9]{1,100}$/i.test(id);

function eventSummary(event, sport) {
  const home = teamName(event?.teams?.home), away = teamName(event?.teams?.away);
  const start = event?.status?.startsAt;
  if (!validId(event?.eventID) || event.leagueID !== leagues[sport] || !home || !away ||
      typeof start !== "string" || !Number.isFinite(Date.parse(start)) ||
      event.status?.cancelled !== false || event.status?.ended !== false) return null;
  return { id: event.eventID, sport_key: sport, commence_time: start,
    status_state: event.status.live ? "in_progress" : "scheduled", home_team: home, away_team: away };
}

export function createSportsGameOdds({ client, now = Date.now } = {}) {
  async function sports() {
    return client.cached("sports", 2 * 60 * 60_000, async () => {
      const { data } = await client.request("leagues");
      const enabled = new Set(data.filter(league => league.enabled === true).map(league => league.leagueID));
      const titles = {
        basketball_nba: "NBA", basketball_wnba: "WNBA", baseball_mlb: "MLB",
        americanfootball_nfl: "NFL", americanfootball_ncaaf: "College football", icehockey_nhl: "NHL",
        tennis_atp_tour: "ATP Tour", tennis_wta_tour: "WTA Tour",
        soccer_epl: "Premier League", soccer_spain_la_liga: "La Liga",
        soccer_uefa_champs_league: "Champions League", soccer_usa_mls: "MLS",
        soccer_italy_serie_a: "Serie A", soccer_germany_bundesliga: "Bundesliga",
        soccer_france_ligue_one: "Ligue 1"
      };
      return Object.entries(leagues).filter(([, league]) => enabled.has(league))
        .map(([key]) => ({ key, title: titles[key], active: true, has_outrights: false }));
    });
  }

  async function events(sport) {
    const league = leagues[sport];
    if (!league) throw fail(400, "This sport is not configured for SportsGameOdds.");
    return client.cached(`schedule:${sport}`, 2 * 60 * 60_000, async () => {
      const start = new Date(now() - 24 * 60 * 60_000).toISOString();
      const end = new Date(now() + 9 * 24 * 60 * 60_000).toISOString();
      const rows = await client.pages("events", { leagueID: league, finalized: false, startsAfter: start, startsBefore: end });
      return rows.map(row => eventSummary(row, sport)).filter(Boolean)
        .sort((a, b) => Date.parse(a.commence_time) - Date.parse(b.commence_time));
    });
  }

  async function event(sport, id) {
    if (!leagues[sport] || !validId(id)) throw fail(400, "Invalid SportsGameOdds game.");
    return client.cached(`event:${sport}:${id}`, 3 * 60_000, async () => {
      const body = await client.request("events", { eventID: id, includeAltLines: true,
        bookmakerID: Object.keys(bookNames).filter(book => book !== "fanatics").join(",") });
      const row = body.data[0];
      if (body.data.length !== 1 || !eventSummary(row, sport) ||
          (row.eventID !== id && !row.aliases?.includes(id))) {
        throw fail(404, "SportsGameOdds game is unavailable. Refresh the game list.");
      }
      const stats = new Set(["points", ...Object.keys(markets[sport]), ...(sport.startsWith("tennis_") ? ["games"] : []),
        ...(sport === "americanfootball_nfl" ? ["touchdowns"] : [])]);
      const period = sport.startsWith("soccer_") ? "reg" : "game";
      row.odds = Object.fromEntries(Object.entries(row.odds || {}).filter(([, odd]) =>
        odd.periodID === period && stats.has(odd.statID) && ["ml", "ml3way", "sp", "ou", "yn"].includes(odd.betTypeID)));
      return { row, fetchedAt: now() };
    });
  }

  async function eventOdds(sport, id, parameters) {
    const { row, fetchedAt } = await event(sport, id);
    const summary = eventSummary(row, sport);
    const soccer = sport.startsWith("soccer_");
    const tennis = sport.startsWith("tennis_");
    const requested = new Set(String(parameters.markets || "").split(",").filter(Boolean));
    const baseMarket = key => key.replace(/^alternate_/, "").replace(/_alternate$/, "");
    const allowed = new Set(["h2h", "spreads", "totals", "team_totals", ...Object.values(markets[sport]),
      ...(sport === "americanfootball_nfl" ? ["player_anytime_td"] : [])]);
    if (requested.size && ![...requested].some(key => allowed.has(baseMarket(key)))) {
      throw fail(501, "This market is not available from SportsGameOdds.");
    }
    const selectedBooks = new Set(String(parameters.bookmakers || "").split(",").filter(Boolean));
    const live = row.status.live || now() >= Date.parse(summary.commence_time);
    const maxAge = (live ? 6 : 20) * 60_000;
    const fresh = time => Number.isFinite(Date.parse(time)) && Date.parse(time) <= now() + 60_000 &&
      now() - Date.parse(time) < maxAge;
    const grouped = new Map();
    for (const odd of Object.values(row.odds || {})) {
      if (odd.periodID !== (soccer ? "reg" : "game") || odd.cancelled || odd.ended) continue;
      let market, name, description, pointField, fixedPoint;
      if (!odd.playerID && odd.statID === "points" && odd.betTypeID === (soccer ? "ml3way" : "ml") &&
          (soccer ? ["home", "away", "draw"] : ["home", "away"]).includes(odd.sideID)) {
        market = "h2h"; name = odd.sideID === "draw" ? "Draw" : odd.sideID === "home" ? summary.home_team : summary.away_team;
      } else if (!odd.playerID && odd.statID === "points" && odd.betTypeID === "sp" && ["home", "away"].includes(odd.sideID)) {
        market = "spreads"; name = odd.sideID === "home" ? summary.home_team : summary.away_team; pointField = "spread";
      } else if (!odd.playerID && odd.statID === (tennis ? "games" : "points") && odd.betTypeID === "ou" && ["over", "under"].includes(odd.sideID) &&
          ["all", "home", "away"].includes(odd.statEntityID)) {
        market = odd.statEntityID === "all" ? "totals" : "team_totals";
        name = odd.sideID === "over" ? "Over" : "Under"; pointField = "overUnder";
        if (market === "team_totals") description = odd.statEntityID === "home" ? summary.home_team : summary.away_team;
      } else if (odd.playerID && odd.betTypeID === "ou" && ["over", "under"].includes(odd.sideID)) {
        market = markets[sport][odd.statID]; name = odd.sideID === "over" ? "Over" : "Under";
        description = row.players?.[odd.playerID]?.name; pointField = "overUnder";
        if (!description) continue;
      } else if (sport === "americanfootball_nfl" && odd.playerID && odd.statID === "touchdowns" &&
          odd.betTypeID === "yn" && ["yes", "no"].includes(odd.sideID)) {
        market = "player_anytime_td"; name = odd.sideID === "yes" ? "Over" : "Under";
        description = row.players?.[odd.playerID]?.name; fixedPoint = 0.5;
        if (!description) continue;
      }
      if (!market || ![...requested].some(key => baseMarket(key) === market)) continue;
      for (const [vendor, book] of Object.entries(odd.byBookmaker || {})) {
        const label = bookNames[vendor];
        if (!label || (selectedBooks.size && !selectedBooks.has(label[0]))) continue;
        const offers = [{ quote: book, alternate: false }, ...(book.altLines || []).map(quote => ({ quote, alternate: true }))];
        for (const { quote, alternate } of offers) {
          if (quote.available !== true || !fresh(quote.lastUpdatedAt)) continue;
          const price = decimal(quote.odds), point = pointField ? num(quote[pointField]) : fixedPoint ?? null;
          if (price === null || (pointField && point === null)) continue;
          const alternateKey = (market === "totals" || market === "team_totals") && requested.has(`alternate_${market}`)
            ? `alternate_${market}` : `${market}_alternate`;
          const key = alternate ? alternateKey : market;
          if (!requested.has(key)) continue;
          const outcome = { name, price, ...(point !== null ? { point } : {}), ...(description ? { description } : {}) };
          const url = cleanLink(quote.deeplink);
          const mainUrl = alternate ? cleanLink(book.deeplink) : "";
          // A shared main-line deeplink can select a different line in the sportsbook.
          if (url && (!alternate || url !== mainUrl)) outcome.link = url;
          const groupId = JSON.stringify([label[0], key]);
          let group = grouped.get(groupId);
          if (!group) {
            group = { label, key, outcomes: [], lastUpdate: quote.lastUpdatedAt, link: cleanLink(row.links?.bookmakers?.[vendor]) };
            grouped.set(groupId, group);
          }
          group.outcomes.push(outcome);
          if (Date.parse(quote.lastUpdatedAt) < Date.parse(group.lastUpdate)) group.lastUpdate = quote.lastUpdatedAt;
        }
      }
    }
    const books = new Map();
    for (const group of grouped.values()) {
      if (soccer && group.key === "h2h" &&
          (group.outcomes.length !== 3 || new Set(group.outcomes.map(outcome => outcome.name)).size !== 3)) continue;
      if (!books.has(group.label[0])) books.set(group.label[0], { key: group.label[0], title: group.label[1],
        ...(group.link ? { link: group.link } : {}), markets: [] });
      books.get(group.label[0]).markets.push({ key: group.key, last_update: group.lastUpdate, outcomes: group.outcomes });
    }
    const bookmakers = [...books.values()];
    const expiries = [...grouped.values()].map(group => Date.parse(group.lastUpdate) + maxAge);
    if (!live) expiries.push(Date.parse(summary.commence_time));
    return { ...summary, bookmakers, providerFetchedAt: new Date(fetchedAt).toISOString(),
      ...(expiries.length && bookmakers.length ? { oddsExpiresAt: new Date(Math.min(...expiries)).toISOString() } : {}) };
  }
  return { sports, events, eventOdds, event };
}
