/**
 * Responsible Betting Feature
 * Tracks daily losses, betting behavior, and recommends users to stop betting
 * when they may be at risk of making poor decisions.
 */

export const bettingRiskDataKey = "courtside.bettingRisk.v1";

/**
 * Daily betting record structure:
 * {
 *   date: ISO date string (YYYY-MM-DD),
 *   startTime: timestamp when first bet was tracked,
 *   bets: [{ timestamp, outcome, stake, payout }, ...],
 *   dailyLosses: total amount lost,
 *   dailyWins: total amount won,
 *   dailyNetProfit: wins - losses,
 *   bettingCount: number of bets placed,
 *   lastBetTime: timestamp of most recent bet
 * }
 */

/**
 * Analyzes betting behavior and returns risk assessment
 * @param {Object} record - Daily betting record
 * @param {number} now - Current timestamp
 * @returns {Object} Risk assessment with level, reasons, and recommendation
 */
export function assessBettingRisk(record, now = Date.now()) {
  if (!record || !record.bets || record.bets.length === 0) {
    return { level: "none", reasons: [], shouldRecommendBreak: false };
  }

  const reasons = [];
  let riskScore = 0;

  // Check 1: Excessive daily losses
  const excessiveLoesThreshold = 400; // dollars - lowered threshold
  if (record.dailyLosses > excessiveLoesThreshold) {
    reasons.push(`Daily losses ($${record.dailyLosses.toFixed(2)}) exceed recommended threshold`);
    riskScore += 3;
  }

  // Check 2: Chasing losses (rebetting profits)
  if (record.dailyNetProfit < 0 && record.bettingCount > 4) {
    const totalBetAmount = record.dailyLosses + record.dailyWins;
    const losesPercentage = (record.dailyLosses / (totalBetAmount || 1)) * 100;
    
    if (losesPercentage > 55) {
      reasons.push(`Losing streak detected: ${losesPercentage.toFixed(0)}% of bets are losses`);
      riskScore += 2.5;
    }
  }

  // Check 3: High betting frequency in short time
  if (record.bettingCount > 8) {
    const timeSinceStart = record.lastBetTime - record.startTime;
    const hoursSpent = timeSinceStart / (1000 * 60 * 60);
    const betsPerHour = record.bettingCount / Math.max(hoursSpent, 0.1); // Avoid division by zero
    
    if (betsPerHour > 2.5) {
      reasons.push(`High betting frequency: ${betsPerHour.toFixed(1)} bets per hour`);
      riskScore += 2;
    }
  }

  // Check 4: Consecutive losses
  const recentBets = record.bets.slice(-5);
  const consecutiveLosses = recentBets.filter(b => b.outcome === "loss").length;
  if (consecutiveLosses >= 3) {
    reasons.push(`${consecutiveLosses} losses in the last 5 bets - consider taking a break`);
    riskScore += 1.5;
  }

  // Check 5: Increasing bet sizes (potential desperation)
  if (record.bets.length >= 4) {
    const recentStakes = record.bets.slice(-3).map(b => b.stake || 0).filter(s => s > 0);
    const earlyStakes = record.bets.slice(0, 3).map(b => b.stake || 0).filter(s => s > 0);
    
    if (recentStakes.length > 0 && earlyStakes.length > 0) {
      const avgRecent = recentStakes.reduce((a, b) => a + b, 0) / recentStakes.length;
      const avgEarly = earlyStakes.reduce((a, b) => a + b, 0) / earlyStakes.length;
      
      if (avgRecent > avgEarly * 1.3) {
        reasons.push(`Bet sizes increasing over time - potential sign of chasing losses`);
        riskScore += 1.5;
      }
    }
  }

  // Determine risk level based on riskScore
  let level = "none";
  if (riskScore >= 2.5) level = "high";
  else if (riskScore >= 1.5) level = "medium";
  else if (riskScore > 0) level = "low";

  return {
    level,
    riskScore,
    reasons,
    shouldRecommendBreak: level === "high" || (level === "medium" && record.bettingCount > 7)
  };
}

/**
 * Records a betting outcome
 * @param {Object} userState - User's saved state from localStorage
 * @param {string} pickIdentity - Unique identifier for the pick/bet
 * @param {Object} betInfo - { stake, outcome ('win'|'loss'|'pending'), payout }
 * @param {number} now - Current timestamp
 * @returns {Object} Updated user state
 */
export function recordBettingOutcome(userState = {}, pickIdentity, betInfo, now = Date.now()) {
  const today = new Date(now).toISOString().split('T')[0];
  
  // Parse existing betting risk data
  let riskData = {};
  if (userState[bettingRiskDataKey]) {
    try {
      riskData = JSON.parse(userState[bettingRiskDataKey]);
    } catch {
      riskData = {};
    }
  }

  // Initialize or fetch today's record
  if (!riskData[today]) {
    riskData[today] = {
      date: today,
      startTime: now,
      bets: [],
      dailyLosses: 0,
      dailyWins: 0,
      dailyNetProfit: 0,
      bettingCount: 0,
      lastBetTime: now
    };
  }

  const record = riskData[today];
  
  // Update betting record
  if (betInfo.outcome === "win") {
    record.dailyWins += betInfo.payout || 0;
    record.dailyNetProfit += betInfo.payout || 0;
  } else if (betInfo.outcome === "loss") {
    record.dailyLosses += betInfo.stake || 0;
    record.dailyNetProfit -= betInfo.stake || 0;
  }

  record.bets.push({
    timestamp: now,
    identity: pickIdentity,
    stake: betInfo.stake || 0,
    payout: betInfo.payout || 0,
    outcome: betInfo.outcome
  });

  record.bettingCount = record.bets.length;
  record.lastBetTime = now;

  riskData[today] = record;
  
  return {
    ...userState,
    [bettingRiskDataKey]: JSON.stringify(riskData)
  };
}

/**
 * Gets recommendation for current user
 * @param {Object} userState - User's saved state
 * @param {number} now - Current timestamp
 * @returns {Object|null} Recommendation or null if no break needed
 */
export function getDailyRecommendation(userState, now = Date.now()) {
  if (!userState[bettingRiskDataKey]) {
    return null;
  }

  const today = new Date(now).toISOString().split('T')[0];
  let riskData = {};
  
  try {
    riskData = JSON.parse(userState[bettingRiskDataKey]);
  } catch {
    return null;
  }

  const record = riskData[today];
  if (!record) {
    return null;
  }

  const assessment = assessBettingRisk(record, now);
  
  if (!assessment.shouldRecommendBreak) {
    return null;
  }

  return {
    title: "Take a Break from Betting",
    message: buildRecommendationMessage(assessment, record),
    level: assessment.level,
    reasons: assessment.reasons,
    dailyStats: {
      bettingCount: record.bettingCount,
      dailyLosses: record.dailyLosses,
      dailyWins: record.dailyWins,
      netProfit: record.dailyNetProfit
    }
  };
}

/**
 * Builds a user-friendly recommendation message
 * @param {Object} assessment - Risk assessment
 * @param {Object} record - Daily betting record
 * @returns {string} Formatted message
 */
function buildRecommendationMessage(assessment, record) {
  const timeSpent = (record.lastBetTime - record.startTime) / (1000 * 60);
  
  let message = "Based on your betting activity today, we recommend taking a break:\n\n";
  
  if (record.dailyNetProfit < 0) {
    message += `• You've lost $${Math.abs(record.dailyNetProfit).toFixed(2)} so far today\n`;
    message += "• Continuing to bet may lead to larger losses\n";
  }
  
  if (record.bettingCount > 8) {
    message += `• You've placed ${record.bettingCount} bets in ${Math.round(timeSpent)} minutes\n`;
    message += "• Taking a break can help you make more thoughtful decisions\n";
  }
  
  if (assessment.reasons.length > 0) {
    message += `• ${assessment.reasons[0]}\n`;
  }
  
  message += "\nRemember: Gambling should be fun and within your means. If you need help, please call 1-800-GAMBLER.";
  
  return message;
}

/**
 * Checks if user should see the break recommendation modal
 * @param {Object} userState - User's saved state
 * @param {number} now - Current timestamp
 * @returns {boolean} True if recommendation should be shown
 */
export function shouldShowBreakRecommendation(userState, now = Date.now()) {
  const recommendation = getDailyRecommendation(userState, now);
  
  if (!recommendation) {
    return false;
  }

  // Don't show the same recommendation multiple times
  const today = new Date(now).toISOString().split('T')[0];
  const shownTodayKey = `courtside.breakRecommendationShown.${today}`;
  
  return !userState[shownTodayKey];
}

/**
 * Marks that the break recommendation has been shown
 * @param {Object} userState - User's saved state
 * @param {number} now - Current timestamp
 * @returns {Object} Updated user state
 */
export function markBreakRecommendationShown(userState, now = Date.now()) {
  const today = new Date(now).toISOString().split('T')[0];
  const shownTodayKey = `courtside.breakRecommendationShown.${today}`;
  
  return {
    ...userState,
    [shownTodayKey]: JSON.stringify({ shown: true, at: now })
  };
}

/**
 * Gets summary of betting performance over multiple days
 * @param {Object} userState - User's saved state
 * @returns {Object} Performance summary
 */
export function getBettingPerformanceSummary(userState) {
  if (!userState[bettingRiskDataKey]) {
    return null;
  }

  let riskData = {};
  try {
    riskData = JSON.parse(userState[bettingRiskDataKey]);
  } catch {
    return null;
  }

  const records = Object.values(riskData).filter(r => r && r.date);
  if (records.length === 0) {
    return null;
  }

  const totalLosses = records.reduce((sum, r) => sum + (r.dailyLosses || 0), 0);
  const totalWins = records.reduce((sum, r) => sum + (r.dailyWins || 0), 0);
  const totalNetProfit = totalWins - totalLosses;
  const totalBets = records.reduce((sum, r) => sum + (r.bettingCount || 0), 0);
  const winRate = totalBets > 0 ? (records.reduce((sum, r) => sum + r.bets.filter(b => b.outcome === 'win').length, 0) / totalBets) * 100 : 0;

  return {
    daysTracked: records.length,
    totalBets,
    totalWins,
    totalLosses,
    totalNetProfit,
    winRate,
    averageBetsPerDay: (totalBets / records.length).toFixed(1),
    worstDay: records.reduce((min, r) => r.dailyNetProfit < min.dailyNetProfit ? r : min),
    bestDay: records.reduce((max, r) => r.dailyNetProfit > max.dailyNetProfit ? r : max)
  };
}
