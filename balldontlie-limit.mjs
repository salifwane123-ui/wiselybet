export function createBallDontLieLimiter(now = Date.now) {
  const requests = [];
  return () => {
    const time = now();
    while (requests.length && requests[0] <= time - 60_000) requests.shift();
    if (requests.length >= 4) {
      throw Object.assign(new Error("BALLDONTLIE is busy. Please try again in a minute."), { status: 429 });
    }
    requests.push(time);
  };
}
