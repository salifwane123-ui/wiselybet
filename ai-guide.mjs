const topics = Object.freeze({
  studio: "Explain how to use the WiselyBet Parlay Studio: open Picks & filters, select sport, sportsbook, live or upcoming games and markets, then review the suggested legs. Adding to the tracker does not place a bet.",
  totals: "A game total tracks combined scoring, a team total tracks one team's scoring, and a player prop tracks an individual player's statistic. An over requires more than the line and an under less; an exact whole-number line may push under sportsbook rules. Explain these using a hypothetical example.",
  odds: "American positive odds show profit on a $100 stake; negative odds show the stake needed to win $100. Break-even probability is the win rate needed to break even at that price, not a guaranteed chance of winning. Explain simply.",
  tracker: "Explain that WiselyBet's tracker follows selections using game data, that hit and missed results are estimates, and that sportsbook settlement can differ.",
  support: "Explain that users can open Settings and choose Send feedback to contact the WiselyBet team. Do not claim to access or change their account.",
  safety: "Give general responsible-play guidance: set limits, avoid chasing losses, and use the app's Take a break option or Responsible gaming page for support."
});

function failure(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

export function createAiGuide({ enabled, apiKey, request = fetch, now = Date.now }) {
  let count = 0, reset = 0;
  return async function answer(body) {
    if (!body || typeof body !== "object" || Array.isArray(body) ||
        Object.keys(body).length !== 1 || typeof body.topic !== "string" || !Object.hasOwn(topics, body.topic)) {
      throw failure(400, "Choose one of the available guide topics.");
    }
    if (!enabled || !apiKey) throw failure(503, "AI guide is not enabled yet.");
    if (now() >= reset) { count = 0; reset = now() + 3_600_000; }
    if (count >= 20) throw failure(429, "AI guide is temporarily busy. Please try again later.");
    count++;
    let response;
    try {
      response = await request("https://api.openai.com/v1/responses", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
        body: JSON.stringify({
          model: "gpt-4.1-mini", store: false, max_output_tokens: 300,
          instructions: "You are a concise, factual guide for a sports statistics app. Use only the facts in the request. Do not predict results, recommend bets, imply guaranteed wins, or claim to see user data. If a detail is missing, say so. Reply in plain text in at most three short paragraphs.",
          input: topics[body.topic]
        }),
        signal: AbortSignal.timeout(15_000)
      });
    } catch (error) {
      console.error("AI guide provider connection failed:", error.name);
      throw failure(502, "AI guide is unavailable right now. Please try again.");
    }
    if (!response.ok) {
      console.error("AI guide provider returned HTTP", response.status);
      throw failure(502, "AI guide is unavailable right now. Please try again.");
    }
    let data;
    try { data = await response.json(); }
    catch {
      console.error("AI guide provider returned invalid JSON.");
      throw failure(502, "AI guide returned an invalid response. Please try again.");
    }
    const text = Array.isArray(data?.output)
      ? data.output.flatMap(item => item?.type === "message" && Array.isArray(item.content)
        ? item.content.filter(part => part?.type === "output_text" && typeof part.text === "string").map(part => part.text)
        : []).join("\n").trim()
      : "";
    if (data?.status !== "completed" || !text || text.length > 4000) {
      console.error("AI guide provider returned an incomplete or invalid answer.");
      throw failure(502, "AI guide returned an incomplete response. Please try again.");
    }
    return { answer: text };
  };
}
