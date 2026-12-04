(function (root) {
  const nameKey = name => String(name || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .toLowerCase().replace(/[^a-z0-9]/g, "");

  function outcomes(event, market, threeWay) {
    const home = nameKey(event?.home_team), away = nameKey(event?.away_team);
    if (!home || !away || home === away || home === "draw" || away === "draw" || !Array.isArray(market?.outcomes)) return [];
    const expected = threeWay ? [home, away, "draw"] : [home, away];
    if (market.outcomes.length !== expected.length) return [];
    const byName = new Map();
    for (const outcome of market.outcomes) {
      const key = nameKey(outcome?.name);
      if (!expected.includes(key) || byName.has(key) || !Number.isFinite(outcome.price) || outcome.price <= 1) return [];
      byName.set(key, outcome);
    }
    const total = [...byName.values()].reduce((sum, outcome) => sum + 1 / outcome.price, 0);
    return expected.map(key => ({ key, outcome: byName.get(key), probability: (1 / byName.get(key).price) / total }));
  }

  function result(tracker, game) {
    if (game?.state !== "post" || game.resultConfirmed !== true || !Array.isArray(game.teams) || game.teams.length !== 2) return null;
    const home = game.teams.find(team => team.homeAway === "home");
    const away = game.teams.find(team => team.homeAway === "away");
    if (!home || !away || [home, away].some(team => team.scoreConfirmed !== true ||
        team.score === "" || team.score == null || !Number.isFinite(Number(team.score)) || Number(team.score) < 0)) return null;
    if (tracker.sport.startsWith("soccer_") && Number(game.period) !== 2) return null;
    const selected = nameKey(tracker.name);
    const homeKey = nameKey(tracker.home), awayKey = nameKey(tracker.away);
    if (!homeKey || !awayKey || homeKey === awayKey || ![homeKey, awayKey, "draw"].includes(selected)) return null;
    const tied = Number(home.score) === Number(away.score);
    if (tracker.sport.startsWith("soccer_")) {
      return tied ? selected === "draw" ? "won" : "lost"
        : selected === (Number(home.score) > Number(away.score) ? homeKey : awayKey) ? "won" : "lost";
    }
    if (selected === "draw") return null;
    if (tied) return tracker.sport === "americanfootball_nfl" ? "void" : null;
    return selected === (Number(home.score) > Number(away.score) ? homeKey : awayKey) ? "won" : "lost";
  }

  const support = { nameKey, outcomes, result };
  if (typeof module !== "undefined" && module.exports) module.exports = support;
  else root.moneylineSupport = support;
})(globalThis);
