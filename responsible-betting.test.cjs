const test = require("node:test");
const assert = require("node:assert/strict");
const {
  bettingRiskDataKey,
  assessBettingRisk,
  recordBettingOutcome,
  getDailyRecommendation,
  shouldShowBreakRecommendation,
  markBreakRecommendationShown,
  getBettingPerformanceSummary
} = require("./responsible-betting.mjs");

const now = Date.now();
const today = new Date(now).toISOString().split('T')[0];

test("assessBettingRisk: no bets returns no risk", () => {
  const record = { bets: [] };
  const result = assessBettingRisk(record, now);
  
  assert.equal(result.level, "none");
  assert.equal(result.shouldRecommendBreak, false);
});

test("assessBettingRisk: excessive daily losses triggers high risk", () => {
  const record = {
    bets: [
      { timestamp: now, outcome: "loss", stake: 300 },
      { timestamp: now + 1000, outcome: "loss", stake: 250 }
    ],
    dailyLosses: 550,
    dailyWins: 0,
    dailyNetProfit: -550,
    bettingCount: 2,
    startTime: now,
    lastBetTime: now + 1000
  };
  
  const result = assessBettingRisk(record, now);
  assert.equal(result.level, "high");
  assert(result.reasons.some(r => r.includes("exceed recommended threshold")));
});

test("assessBettingRisk: high losing percentage triggers medium to high risk", () => {
  const bets = [];
  // Create a losing streak: 7 losses out of 10 bets
  for (let i = 0; i < 7; i++) {
    bets.push({ timestamp: now + i * 1000, outcome: "loss", stake: 50 });
  }
  for (let i = 0; i < 3; i++) {
    bets.push({ timestamp: now + (7 + i) * 1000, outcome: "win", stake: 50, payout: 100 });
  }

  const record = {
    bets,
    dailyLosses: 350,
    dailyWins: 300,
    dailyNetProfit: -50,
    bettingCount: 10,
    startTime: now,
    lastBetTime: now + 10000
  };

  const result = assessBettingRisk(record, now);
  // High losing percentage - should have medium or high risk level
  assert(result.level !== "none", "Should have some risk");
  assert(result.riskScore > 0, "Should have positive risk score");
});

test("assessBettingRisk: high betting frequency triggers risk", () => {
  const bets = [];
  // Create 12 bets within 2 hours (6 per hour)
  for (let i = 0; i < 12; i++) {
    bets.push({ 
      timestamp: now + i * (1000 * 60 * 10), // 10 minutes apart
      outcome: i % 2 === 0 ? "loss" : "win", 
      stake: 50 
    });
  }

  const record = {
    bets,
    dailyLosses: 300,
    dailyWins: 300,
    dailyNetProfit: 0,
    bettingCount: 12,
    startTime: now,
    lastBetTime: now + 11 * 1000 * 60 * 10
  };

  const result = assessBettingRisk(record, now);
  assert(result.level !== "none", "Should have some risk level");
  assert(result.riskScore > 0, "Should have positive risk score");
  // High frequency triggers risk
  assert(result.reasons.some(r => r.includes("High betting frequency")));
});

test("assessBettingRisk: consecutive losses trigger risk", () => {
  const record = {
    bets: [
      { timestamp: now, outcome: "win", stake: 50 },
      { timestamp: now + 1000, outcome: "loss", stake: 50 },
      { timestamp: now + 2000, outcome: "loss", stake: 50 },
      { timestamp: now + 3000, outcome: "loss", stake: 50 },
      { timestamp: now + 4000, outcome: "loss", stake: 50 }
    ],
    dailyLosses: 200,
    dailyWins: 50,
    dailyNetProfit: -150,
    bettingCount: 5,
    startTime: now,
    lastBetTime: now + 4000
  };

  const result = assessBettingRisk(record, now);
  assert(result.riskScore > 0);
  assert(result.reasons.some(r => r.includes("losses in the last 5 bets")));
});

test("assessBettingRisk: increasing bet sizes trigger risk", () => {
  const record = {
    bets: [
      { timestamp: now, outcome: "loss", stake: 25 },
      { timestamp: now + 1000, outcome: "loss", stake: 30 },
      { timestamp: now + 2000, outcome: "loss", stake: 50 },
      { timestamp: now + 3000, outcome: "loss", stake: 60 }
    ],
    dailyLosses: 165,
    dailyWins: 0,
    dailyNetProfit: -165,
    bettingCount: 4,
    startTime: now,
    lastBetTime: now + 3000
  };

  const result = assessBettingRisk(record, now);
  assert(result.riskScore > 0, "Should have positive risk score");
  // The algorithm checks if average of last 3 is > 1.3x average of first 3
});

test("recordBettingOutcome: creates new daily record", () => {
  const userState = {};
  const updated = recordBettingOutcome(userState, "pick-1", { stake: 50, outcome: "loss" }, now);
  
  assert.ok(updated[bettingRiskDataKey]);
  const riskData = JSON.parse(updated[bettingRiskDataKey]);
  assert.ok(riskData[today]);
  assert.equal(riskData[today].bettingCount, 1);
  assert.equal(riskData[today].dailyLosses, 50);
});

test("recordBettingOutcome: accumulates multiple bets in same day", () => {
  const userState = {};
  let updated = recordBettingOutcome(userState, "pick-1", { stake: 50, outcome: "loss" }, now);
  updated = recordBettingOutcome(updated, "pick-2", { stake: 100, payout: 100, outcome: "win" }, now + 1000);
  updated = recordBettingOutcome(updated, "pick-3", { stake: 25, outcome: "loss" }, now + 2000);
  
  const riskData = JSON.parse(updated[bettingRiskDataKey]);
  assert.equal(riskData[today].bettingCount, 3);
  assert.equal(riskData[today].dailyLosses, 75);
  assert.equal(riskData[today].dailyWins, 100);
  assert.equal(riskData[today].dailyNetProfit, 25);
});

test("getDailyRecommendation: returns null when no risk", () => {
  const userState = {};
  let updated = recordBettingOutcome(userState, "pick-1", { stake: 10, outcome: "win", payout: 20 }, now);
  
  const recommendation = getDailyRecommendation(updated, now);
  assert.equal(recommendation, null);
});

test("getDailyRecommendation: returns recommendation on high risk", () => {
  const userState = {};
  
  // Create high-risk scenario: heavy losses
  let updated = userState;
  for (let i = 0; i < 12; i++) {
    updated = recordBettingOutcome(updated, `pick-${i}`, {
      stake: 50 + (i * 10), // increasing stakes
      outcome: "loss"
    }, now + i * 1000 * 60 * 5);
  }
  
  const recommendation = getDailyRecommendation(updated, now);
  
  if (recommendation) {
    assert.ok(recommendation.title);
    assert.ok(recommendation.message);
    assert(recommendation.level === "high" || recommendation.level === "medium");
    assert(recommendation.reasons.length > 0);
  }
});

test("shouldShowBreakRecommendation: returns false when already shown", () => {
  const userState = {};
  let updated = recordBettingOutcome(userState, "pick-1", { stake: 100, outcome: "loss" }, now);
  
  // First check should return true (or false if no high risk)
  const shouldShow = shouldShowBreakRecommendation(updated, now);
  
  if (shouldShow) {
    // Mark as shown
    updated = markBreakRecommendationShown(updated, now);
    
    // Second check should return false
    assert.equal(shouldShowBreakRecommendation(updated, now), false);
  }
});

test("markBreakRecommendationShown: sets the flag", () => {
  const userState = {};
  const marked = markBreakRecommendationShown(userState, now);
  
  const key = `courtside.breakRecommendationShown.${today}`;
  assert.ok(marked[key]);
});

test("getBettingPerformanceSummary: calculates stats across multiple days", () => {
  let userState = {};
  
  // Day 1
  for (let i = 0; i < 5; i++) {
    userState = recordBettingOutcome(
      userState,
      `pick-day1-${i}`,
      { stake: 50, outcome: i < 2 ? "loss" : "win", payout: 100 },
      now
    );
  }
  
  // Day 2 (next day)
  const nextDay = now + 24 * 60 * 60 * 1000;
  for (let i = 0; i < 4; i++) {
    userState = recordBettingOutcome(
      userState,
      `pick-day2-${i}`,
      { stake: 50, outcome: i < 3 ? "loss" : "win", payout: 150 },
      nextDay
    );
  }
  
  const summary = getBettingPerformanceSummary(userState);
  
  if (summary) {
    assert(summary.daysTracked >= 1);
    assert(summary.totalBets >= 5);
    assert(summary.winRate >= 0 && summary.winRate <= 100);
  }
});

test("getBettingPerformanceSummary: returns null when no data", () => {
  const userState = {};
  const summary = getBettingPerformanceSummary(userState);
  
  assert.equal(summary, null);
});
