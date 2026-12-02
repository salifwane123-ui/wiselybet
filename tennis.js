(function (root) {
  const isTennis = sport => /^tennis_(atp|wta)_[a-z0-9_]+$/.test(String(sport || ""));
  const tour = sport => isTennis(sport) ? sport.split("_")[1] : "";
  const nameKey = name => String(name || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .toLowerCase().replace(/[^a-z0-9]/g, "");

  function winnerOdds(event) {
    const home = nameKey(event?.home_team), away = nameKey(event?.away_team);
    if (!home || !away || home === away) return event;
    return {
      ...event,
      bookmakers: (event.bookmakers || []).map(book => ({
        ...book,
        markets: (book.markets || []).map(market => {
          if (market.key !== "h2h") return market;
          const outcomes = market.outcomes || [];
          const a = outcomes.filter(item => nameKey(item.name) === home && Number.isFinite(item.price) && item.price > 1);
          const b = outcomes.filter(item => nameKey(item.name) === away && Number.isFinite(item.price) && item.price > 1);
          if (a.length !== 1 || b.length !== 1 || outcomes.length !== 2) return { ...market, key: "match_winner", outcomes: [] };
          return { ...market, key: "match_winner", outcomes: [
            { ...a[0], name: "Over", description: event.home_team, point: 0.5 },
            { ...b[0], name: "Under", description: event.home_team, point: 0.5 },
            { ...b[0], name: "Over", description: event.away_team, point: 0.5 },
            { ...a[0], name: "Under", description: event.away_team, point: 0.5 }
          ] };
        })
      }))
    };
  }

  function odds(event) {
    const converted = winnerOdds(event);
    return { ...converted, bookmakers: (converted.bookmakers || []).map(book => ({
      ...book, markets: (book.markets || []).map(market => market.key === "totals"
        ? { ...market, outcomes: (market.outcomes || []).filter(item => Number.isFinite(item.point) && item.point % 1 === 0.5) }
        : market)
    })) };
  }

  function matches(feed) {
    return (feed?.events || []).flatMap(event =>
      (event.groupings || []).flatMap(group => (group.competitions || []).map(match => ({ event, match }))));
  }

  function matchGame(feed, sport, home, away) {
    const homeKey = nameKey(home), awayKey = nameKey(away);
    if (!isTennis(sport) || !homeKey || !awayKey || homeKey === awayKey) return null;
    const found = matches(feed).filter(({ match }) => {
      const competitors = match.competitors || [];
      return competitors.length === 2 && competitors.some(item => nameKey(item.athlete?.displayName) === homeKey) &&
        competitors.some(item => nameKey(item.athlete?.displayName) === awayKey);
    });
    if (found.length !== 1) return null;
    const { event, match } = found[0];
    const status = match.status?.type || {};
    const state = ["pre", "in", "post"].includes(status.state) ? status.state : "";
    if (!state) return null;
    const noteText = [status.name, status.description, status.detail, status.shortDetail,
      ...(match.notes || []).map(note => typeof note === "string" ? note : note?.headline || note?.text || "")]
      .filter(Boolean).join(" ");
    const interrupted = /retir|withdraw|walk.?over|abandon|disqualif|cancel|suspend|forfeit|postpon/i.test(noteText);
    const teams = [home, away].map((name, index) => {
      const competitor = match.competitors.find(item => nameKey(item.athlete?.displayName) === nameKey(name));
      const sets = competitor.linescores;
      const valid = Array.isArray(sets) && sets.length > 0 &&
        sets.every(set => Number.isInteger(set.value) && set.value >= 0 && set.value <= 7);
      return {
        id: String(competitor.id || ""), name, homeAway: index ? "away" : "home",
        score: valid ? sets.reduce((sum, set) => sum + set.value, 0) : null,
        sets: valid ? sets.map(set => set.value) : null, winner: competitor.winner === true, players: []
      };
    });
    const scoresKnown = teams.every(team => team.sets && team.sets.length === teams[0].sets.length);
    const winnerKnown = teams.filter(team => team.winner).length === 1;
    const finishedSets = scoresKnown && teams[0].sets.every((score, index) => {
      const other = teams[1].sets[index], high = Math.max(score, other), low = Math.min(score, other);
      return high === 6 && low <= 4 || high === 7 && (low === 5 || low === 6);
    });
    const winningSets = finishedSets && winnerKnown && teams.find(team => team.winner).sets.filter((score, index) =>
      score > teams.find(team => !team.winner).sets[index]).length;
    const complete = state === "post" && !interrupted && /^final$/i.test(String(status.description || "").trim()) &&
      winnerKnown && finishedSets && winningSets >= 2;
    return {
      sport, id: String(match.id || ""), date: match.date || event.date || "", state,
      period: Number(match.status?.period) || 0, periodLabel: status.shortDetail || status.detail || status.description || "",
      clock: "", teams, injuries: [], updatedAt: new Date().toISOString(),
      tennis: { scoresKnown, complete, review: interrupted || state === "post" && !complete }
    };
  }

  const support = { isTennis, tour, winnerOdds, odds, matches, matchGame, nameKey };
  if (typeof module !== "undefined" && module.exports) module.exports = support;
  else root.tennisSupport = support;
})(globalThis);
