(function (root) {
  const extendedStats = ["3PM", "BLK", "STL", "TO", "PRA"];
  function value(stat, stats) {
    const number = label => {
      const raw = stats[label];
      return typeof raw === "string" && /^\d+$/.test(raw.trim()) ? Number(raw.trim())
        : typeof raw === "number" && Number.isSafeInteger(raw) && raw >= 0 ? raw : null;
    };
    if (stat === "3PM") {
      const match = /^(\d+)-(\d+)$/.exec(String(stats["3PT"] ?? "").trim());
      return match && Number(match[1]) <= Number(match[2]) ? Number(match[1]) : null;
    }
    if (stat === "PRA") {
      const parts = ["PTS", "REB", "AST"].map(number);
      return parts.every(part => part !== null) ? parts.reduce((sum, part) => sum + part, 0) : null;
    }
    return number(stat);
  }
  const api = { extendedStats, value };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.basketballTracking = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
