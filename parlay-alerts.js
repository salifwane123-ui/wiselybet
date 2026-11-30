(function (root) {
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
      return !isRemoved(leg) && Number.isFinite(leg.price) && (plusMoney ? leg.price >= 2 : leg.price > 1) &&
        Number.isFinite(chance) && chance >= 0.55 && chance <= 1 &&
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
    return {
      state: { scope, seen },
      message: sameScope && added ? {
        title: "New parlay suggestions",
        body: `${legs.length} qualifying picks are ready in Best parlay. Review the latest odds; estimates are not guarantees.`,
        tag: "wb-parlay-suggestions",
        url: "/#best-parlay"
      } : null
    };
  }

  const support = { strategy, legTarget, selectLegs, check };
  if (typeof module !== "undefined" && module.exports) module.exports = support;
  else root.parlayAlerts = support;
})(globalThis);
