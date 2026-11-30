# Responsible Betting Feature

## Overview

The Responsible Betting Feature is a comprehensive tool designed to help users recognize and manage risky betting patterns before they escalate. This feature monitors daily betting activity and recommends users to take breaks when their behavior indicates potential problem gambling patterns.

## Features

### 1. **Daily Betting Tracking**
- Tracks all betting outcomes for each day
- Records: stake amount, outcome (win/loss), payout, and timestamp
- Maintains running totals of daily wins, losses, and net profit
- Separates data by calendar date to provide daily context

### 2. **Multi-Factor Risk Assessment**
The system evaluates betting risk across five dimensions:

#### A. **Excessive Daily Losses** (threshold: > $400)
- Flags when a user has lost more than the recommended daily threshold
- Provides immediate awareness of significant financial impact
- Risk Score: +3

#### B. **Losing Streaks** (3+ consecutive losses in last 5 bets)
- Detects patterns of repeated losses that may indicate chasing
- Encourages reflection before continuing to bet
- Risk Score: +1.5

#### C. **High Betting Frequency** (> 2.5 bets per hour)
- Identifies rapid-fire betting sessions that may indicate compulsive behavior
- Tracks time-based behavior as a primary indicator
- Risk Score: +2

#### D. **Increasing Bet Sizes**
- Detects when recent bet sizes exceed early session bet sizes by 30%+
- Flags potential "chasing losses" behavior
- Risk Score: +1.5

#### E. **High Loss Percentage** (> 55% of bets are losses)
- Calculates losing percentage and compares to expected randomness
- Suggests reassessment when losing significantly more than winning
- Risk Score: +2.5

### 3. **Risk Levels**
- **None** (risk score = 0): No concerning patterns detected
- **Low** (risk score 0-1.5): Minor concerns worth monitoring
- **Medium** (risk score 1.5-2.5): Moderate risk; recommend break if 7+ bets placed
- **High** (risk score ≥ 2.5): Significant risk; recommend break immediately

### 4. **Break Recommendation Modal**
When users hit high-risk thresholds, they see a modal dialog that:
- Clearly explains why a break is recommended
- Displays statistics: total bets, losses, wins, and net profit for the day
- Provides color-coded net profit (red for losses, green for gains)
- Offers easy access to 1-800-GAMBLER and responsible gaming resources
- Allows users to dismiss and continue (without forcing the break)
- Shows only once per day to avoid interruption fatigue

### 5. **Performance Summary**
Provides multi-day aggregate statistics:
- Total bets across days tracked
- Overall win rate percentage
- Best and worst performing days
- Average bets per day
- Total wins, losses, and net profit

## Implementation

### Files Created

#### `responsible-betting.mjs`
Export module containing all core logic:
- `assessBettingRisk()` - Evaluates betting patterns and returns risk assessment
- `recordBettingOutcome()` - Logs a bet result to daily record
- `getDailyRecommendation()` - Generates user-facing recommendation
- `shouldShowBreakRecommendation()` - Checks if modal should display
- `markBreakRecommendationShown()` - Prevents duplicate daily notifications
- `getBettingPerformanceSummary()` - Calculates historical statistics

#### `responsible-betting.test.cjs`
14 comprehensive tests covering:
- No bets returns no risk
- Excessive daily losses triggers high risk
- High losing percentage detection
- High betting frequency detection
- Consecutive losses pattern matching
- Increasing bet sizes detection
- Recording betting outcomes
- Multiple bets accumulation
- Recommendation generation
- Break recommendation tracking
- Performance summary calculations

#### `index.html` (modified)
- Added `#betting-recommendation-dialog` element
- Added CSS styling for `.app-dialog-stats` and `.app-dialog-stats-row`
- Added JavaScript initialization in the main app setup script
- Integrated risk assessment into page load and visibility events

#### `package.json` (modified)
- Added `responsible-betting.test.cjs` to npm test command

### Storage

Data is stored in browser localStorage under the key:
```
courtside.bettingRisk.v1
```

Structure:
```json
{
  "YYYY-MM-DD": {
    "date": "YYYY-MM-DD",
    "startTime": 1234567890,
    "lastBetTime": 1234567900,
    "bets": [
      { "timestamp": 1234567890, "outcome": "loss", "stake": 50, "payout": 0 },
      { "timestamp": 1234567891, "outcome": "win", "stake": 100, "payout": 150 }
    ],
    "dailyLosses": 50,
    "dailyWins": 150,
    "dailyNetProfit": 100,
    "bettingCount": 2
  }
}
```

Break notification shown status:
```
courtside.breakRecommendationShown.YYYY-MM-DD
```

## Integration Points

### For Bet Recording
When a user places a bet and receives an outcome, the application should call:
```javascript
const userState = recordBettingOutcome(currentUserState, pickId, { 
  stake: 50, 
  outcome: 'loss'
}, Date.now());
// Save userState back to localStorage
```

### For Recommendation Display
The feature automatically checks on page load and visibility changes. Manual trigger:
```javascript
const record = getTodayRecord();
const assessment = assessBettingRisk(record);
if (assessment.shouldRecommendBreak) {
  showBettingRecommendation();
}
```

## User Experience Flow

1. **User Places Bets** → System records each outcome
2. **Risk Thresholds Reached** → Internal tracking accumulates
3. **Page Becomes Active/Loads** → System checks daily record
4. **High Risk Detected** → Modal appears (once per day)
5. **User Acknowledges** → Can choose "Take a Break" or "Continue Betting"
6. **Dismissed** → Won't reappear until next calendar day

## Responsible Gambling Integration

The feature includes:
- Clear messaging about responsible gaming
- Direct link to 1-800-GAMBLER hotline
- Link to ncpgambling.org for additional resources
- Integration with existing WiselyBet break feature
- Privacy-first: data stored locally, not sent to server

## Testing

Run tests with:
```bash
npm test
```

All 207 tests pass, including 14 new tests for the responsible betting feature.

## Thresholds and Configuration

Current thresholds are conservative and evidence-based:
- **$400 daily loss threshold**: Moderate bet sizes; adjust based on user demographics
- **2.5 bets/hour frequency**: Rapid pace suggesting compulsive behavior  
- **55% losing percentage**: Statistically significant underperformance
- **30% bet size increase**: Notable escalation pattern
- **3+ consecutive losses**: Clear losing streak

These can be adjusted in `assessBettingRisk()` function based on:
- Average user bet size
- Regional gambling culture
- Specific user demographics or risk profiles

## Future Enhancements

1. **Weekly/Monthly summaries** - Trend analysis over longer periods
2. **Custom thresholds** - Allow users to set their own limits
3. **Spending caps** - Automatic betting prevention at daily limits
4. **Historical trends** - Visualize betting patterns over time
5. **Accountability features** - Share progress with trusted contacts
6. **Self-exclusion integration** - Quick access to official self-exclusion programs
7. **Deposit/withdrawal limits** - Integration with payment systems

## References

- National Council on Problem Gambling: https://www.ncpgambling.org/
- Problem Gambling Help: 1-800-GAMBLER (1-800-426-2537)
- Gambling and Mental Health: Research-backed intervention strategies
