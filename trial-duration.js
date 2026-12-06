(function (root) {
  function formatTrialDuration(seconds) {
    const units = [
      [86400, "day"],
      [3600, "hour"],
      [60, "minute"],
      [1, "second"]
    ];
    let remaining = Math.max(0, Math.ceil(seconds));
    const first = units.findIndex(([size]) => remaining >= size);
    if (first === -1) return "0 seconds";
    return units.slice(first, first + 2).map(([size, name]) => {
      const count = Math.floor(remaining / size);
      remaining %= size;
      return `${count} ${name}${count === 1 ? "" : "s"}`;
    }).join(" ");
  }
  root.formatTrialDuration = formatTrialDuration;
})(typeof window !== "undefined" ? window : module.exports);
