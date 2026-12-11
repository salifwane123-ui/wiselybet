(function (root) {
  const suggestionsPaused = false;
  const expertSuggestionsPaused = true;
  const suggestionAlertsPaused = true;
  const suggestionHistoryPaused = true;
  const pauseMessage = "Suggestions are paused until the evidence for each leg and the sportsbook price can be validated. No pick is guaranteed to win.";
  const expertPauseMessage = "Expert suggestions are paused because individual leg prices and evidence cannot be verified.";
  const alertPauseMessage = "Suggestion notifications and old notification tickets are paused.";
  const suggestionPriceAllowed = price => Number.isFinite(price) && price >= 1.2;

  function supportedMarkets(soccer) {
    const markets = {
      basketball_nba: ["player_points", "player_rebounds", "player_assists", "totals", "team_totals", "h2h"],
      basketball_wnba: ["player_points", "player_rebounds", "player_assists", "totals", "team_totals", "h2h"],
      icehockey_nhl: ["player_points", "player_shots_on_goal", "player_total_saves", "player_assists", "totals", "team_totals", "h2h"],
      baseball_mlb: ["batter_hits", "batter_hits_runs_rbis", "pitcher_strikeouts", "totals", "team_totals", "h2h"],
      americanfootball_nfl: ["player_pass_yds", "player_rush_yds", "player_reception_yds", "totals", "team_totals", "h2h"],
      americanfootball_ncaaf: ["player_pass_yds", "player_rush_yds", "player_reception_yds", "totals", "team_totals", "h2h"]
    };
    for (const [key, league] of Object.entries(soccer.leagues)) {
      if (league.props) markets[key] = [...soccer.markets.map(([market]) => market), "totals", "team_totals", "h2h", "btts"];
    }
    return markets;
  }
  const tennisMarkets = ["match_winner", "totals"];

  // Smart pair used to be the default, so a saved "smart" counts only once it is picked from the strategy menu.
  function strategy(settings) {
    return settings?.parlayStrategy === "smart" && settings.parlayStrategyChosen === true ? "smart" : "standard";
  }

  function legTarget(settings) {
    if (strategy(settings) === "smart") return 2;
    const count = Math.round(Number(settings.parlayLegs));
    return Number.isFinite(count) ? Math.min(8, Math.max(2, count)) : 8;
  }

  function selectLegs(data, target, isRemoved = () => false) {
    const pool = data ? [...data.legs, ...(Array.isArray(data.alternates) ? data.alternates : [])] : [];
    const removed = pool.filter(isRemoved);
    const liveOnly = ["live-positive", "live-performance"].includes(data?.rankBy);
    const filtered = Boolean(data?.gameFilter);
    const plusMoney = Boolean(data?.smart) || data?.rankBy === "live-positive";
    const hasLiveRead = leg => leg.live === true && typeof leg.read?.clock === "string";
    const candidates = pool.filter(leg => {
      const chance = Number.isFinite(leg.estimatedHitProbability) ? leg.estimatedHitProbability : leg.probability;
      const context = leg.selectionBasis === "live-context";
      const sport = leg.sport || data.sport;
      return !isRemoved(leg) && suggestionPriceAllowed(leg.price) &&
        (context ? ["basketball_nba", "americanfootball_nfl"].includes(sport) && hasLiveRead(leg) && Number.isFinite(leg.contextScore) && leg.contextScore > 0
          : (!plusMoney || leg.price >= 2) && Number.isFinite(chance) && chance >= 0.55 && chance <= 1) &&
        (!filtered || (data.gameFilter === "live" ? hasLiveRead(leg)
          : data.gameFilter === "upcoming" ? !leg.live : !leg.live || hasLiveRead(leg))) &&
        (!liveOnly || hasLiveRead(leg));
    });
    if ((liveOnly || filtered) && candidates.length < 2) return { legs: [], removed };
    return { legs: candidates.slice(0, target), removed };
  }

  // Prices, estimates and ranking change on each refresh; only a new player/side/line is a new pick.
  function pickKey(leg, sport) {
    return JSON.stringify([leg.sport || sport, leg.eventId, leg.player, leg.market, leg.side || "over", leg.line]);
  }

  function ticket(data, legs, now = Date.now()) {
    return {
      id: globalThis.crypto.randomUUID(), createdAt: now, sport: data.sport, book: data.book,
      legs: legs.map(leg => ({
        player: leg.player, sport: leg.sport || data.sport, eventId: leg.eventId,
        market: leg.market, line: leg.line, side: leg.side || "over", price: leg.price,
        home: leg.home, away: leg.away, start: leg.start
      }))
    };
  }

  function validateTicket(value, now = Date.now()) {
    if (!value || !/^[\da-f-]{36}$/i.test(value.id || "") || !Number.isFinite(value.createdAt) ||
        now - value.createdAt > 24 * 60 * 60_000) throw new Error("This parlay notification has expired. Choose a current suggestion instead.");
    if (typeof value.book !== "string" || !Array.isArray(value.legs) || value.legs.length < 2 || value.legs.length > 8 ||
        value.legs.some(leg => !leg || ["player", "sport", "eventId", "market", "home", "away", "start"].some(key =>
          typeof leg[key] !== "string" || !leg[key].trim() || leg[key].length > 200) ||
          !Number.isFinite(Date.parse(leg.start)) || !Number.isFinite(leg.line) || leg.line < 0 ||
          !Number.isFinite(leg.price) || leg.price <= 1 || !["over", "under"].includes(leg.side))) {
      throw new Error("This notification does not contain a complete parlay. No picks were added.");
    }
    return value;
  }

  function check(previous, data, target, isRemoved = () => false, now = Date.now()) {
    if (!data || data.stale || data.previous) return null;
    if (!Array.isArray(data.legs)) throw new Error("Invalid parlay alert response.");
    const scope = JSON.stringify([data.sport, data.book, data.side, data.gameFilter, Boolean(data.smart), target]);
    const sameScope = previous?.scope === scope;
    const seen = {};
    if (sameScope && previous.seen && typeof previous.seen === "object" && !Array.isArray(previous.seen)) {
      for (const [key, until] of Object.entries(previous.seen)) {
        if (Number.isFinite(until) && until > now) seen[key] = until;
      }
    }
    const { legs } = selectLegs(data, target, isRemoved);
    let added = false;
    if (legs.length >= 2) {
      for (const leg of legs) {
        const key = pickKey(leg, data.sport);
        if (seen[key]) continue;
        added = true;
        const start = Date.parse(leg.start);
        seen[key] = Math.max(Number.isFinite(start) ? start : now, now) + 12 * 60 * 60_000;
      }
    }
    const snapshot = sameScope && added ? ticket(data, legs, now) : null;
    return {
      state: { scope, seen },
      ticket: snapshot,
      message: sameScope && added ? {
        title: "New parlay suggestions",
        body: `${legs.length} qualifying picks are ready. Tap to add this parlay to your tracker. Estimates are not guarantees.`,
        tag: "wb-parlay-suggestions",
        url: `/?parlayAlert=${snapshot.id}#tracker-dock`
      } : null
    };
  }

  const support = { suggestionsPaused, expertSuggestionsPaused, suggestionAlertsPaused, suggestionHistoryPaused,
    pauseMessage, expertPauseMessage, alertPauseMessage, suggestionPriceAllowed, supportedMarkets, tennisMarkets, strategy, legTarget, selectLegs, check, validateTicket };
  if (typeof module !== "undefined" && module.exports) module.exports = support;
  else root.parlayAlerts = support;
})(globalThis);
