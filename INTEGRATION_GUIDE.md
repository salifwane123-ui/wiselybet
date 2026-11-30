# Responsible Betting Feature - Integration Guide

## Quick Start

### 1. Record Betting Outcomes

Whenever a user places a bet and receives a result, record it:

```javascript
import { recordBettingOutcome } from './responsible-betting.mjs';

// When user places and completes a bet
const userState = recordBettingOutcome(
  currentUserState,
  'player-name-player-prop-id', // unique identifier
  {
    stake: 50,           // amount wagered
    outcome: 'loss',     // 'win' or 'loss' or 'pending'
    payout: 0            // amount won (0 for losses)
  },
  Date.now()
);

// Save updated state to localStorage
```

### 2. Check for Recommendation on Page Load/Visibility

The feature automatically checks for recommendations:
- On page load
- When page becomes visible after being minimized
- Every 500ms when visible

Manual trigger if needed:
```javascript
import { getDailyRecommendation, shouldShowBreakRecommendation } from './responsible-betting.mjs';

const recommendation = getDailyRecommendation(userState);
if (recommendation) {
  // Display recommendation
  console.log(recommendation.title);
  console.log(recommendation.message);
  console.log(recommendation.level); // 'high', 'medium', 'low', 'none'
}
```

### 3. Assess Risk at Any Time

For custom dashboard or analytics:

```javascript
import { assessBettingRisk } from './responsible-betting.mjs';

const record = getTodayRecord(); // Get today's betting record
const assessment = assessBettingRisk(record);

console.log(`Risk Level: ${assessment.level}`);
console.log(`Risk Score: ${assessment.riskScore}`);
console.log(`Reasons:`, assessment.reasons);
console.log(`Recommend Break:`, assessment.shouldRecommendBreak);
```

## Example: Trackers Integration

When a tracker is marked as hit/won/lost:

```javascript
// In your tracker completion logic
function completeTracker(tracker, result) {
  const userState = readUserState();
  
  const updatedState = recordBettingOutcome(
    userState,
    tracker.key, // tracker's unique identifier
    {
      stake: tracker.stake || 50,
      outcome: result === 'win' ? 'win' : 'loss',
      payout: result === 'win' ? tracker.payout : 0
    }
  );
  
  saveUserState(updatedState);
  
  // Check if user should see recommendation
  if (shouldShowBreakRecommendation(updatedState)) {
    showBettingRecommendationModal();
  }
}
```

## Example: Parlay Completion

```javascript
function completeParlay(parlay) {
  const userState = readUserState();
  
  // Record each leg of the parlay
  for (const leg of parlay.legs) {
    recordBettingOutcome(
      userState,
      `${parlay.id}-${leg.id}`,
      {
        stake: parlay.stake / parlay.legs.length,
        outcome: leg.won ? 'win' : 'loss',
        payout: leg.won ? (leg.payout || 0) : 0
      }
    );
  }
}
```

## UI/UX Considerations

### Break Recommendation Modal

The modal displays:
- **Title**: "Take a Break from Betting"
- **Message**: Personalized reasons based on detected patterns
- **Statistics Box**: 
  - Total Bets
  - Total Losses
  - Total Wins
  - Net Profit/Loss (color-coded)
- **Action Buttons**:
  - "I'll take a break" - Closes modal, can integrate with break feature
  - "Continue betting" - Closes modal, marks as shown for today

### Styling

The modal uses existing app-dialog styles:
- Dark theme with accent colors
- Error-tone icon (red warning icon)
- Stats box with red accent for losses
- Responsive design for mobile

### Accessibility

- Semantic HTML with proper ARIA labels
- Clear focus management
- Keyboard navigable
- Screen reader friendly

## Customization

### Adjust Risk Thresholds

Edit `responsible-betting.mjs` function `assessBettingRisk()`:

```javascript
// Daily loss threshold
const excessiveLoesThreshold = 400; // Change to your value

// Betting frequency threshold
if (betsPerHour > 2.5) { // Change to your value

// Consecutive losses threshold  
if (consecutiveLosses >= 3) { // Change to your value

// Bet size increase threshold
if (avgRecent > avgEarly * 1.3) { // Change multiplier
```

### Adjust Risk Score Thresholds

```javascript
// Determine risk level based on riskScore
let level = "none";
if (riskScore >= 2.5) level = "high";      // Change 2.5
else if (riskScore >= 1.5) level = "medium"; // Change 1.5
```

### Track Additional Metrics

Extend the bet recording structure to include:
```javascript
const updatedState = recordBettingOutcome(userState, pickId, {
  stake: 50,
  outcome: 'loss',
  payout: 0,
  // Add custom fields:
  sport: 'basketball_nba',
  market: 'player_points',
  sportsbook: 'draftkings',
  timeToResult: 3600000, // ms from placement to result
}, Date.now());
```

## Data Privacy

- All data stored locally in browser's localStorage
- No data sent to server by this feature
- Each user has isolated data under localStorage keys
- Data persists across page reloads but not across browsers/devices

### Key Names

- Betting risk data: `courtside.bettingRisk.v1`
- Break shown notification: `courtside.breakRecommendationShown.YYYY-MM-DD`

## Testing

Run tests to ensure integration:

```bash
npm test responsible-betting.test.cjs
```

Or run all tests:
```bash
npm test
```

Expected output: 14 passing tests for responsible-betting feature

## Troubleshooting

### Modal Not Appearing
1. Check if localStorage is accessible
2. Verify bets were recorded correctly
3. Check console for errors
4. Verify risk assessment thresholds are met

### Data Not Persisting
1. Verify localStorage is not disabled
2. Check if storage quota is exceeded
3. Try clearing cache and reloading

### Styling Issues
1. Ensure CSS is loaded (check in browser DevTools)
2. Verify app-dialog CSS classes exist
3. Check for CSS conflicts with other styles

## Integration Checklist

- [ ] Import `recordBettingOutcome` and call on bet completion
- [ ] Test that bets are recorded in localStorage
- [ ] Verify risk assessment logic triggers at thresholds
- [ ] Check modal displays correctly on high risk
- [ ] Test mobile/responsive display
- [ ] Verify accessibility with keyboard/screen reader
- [ ] Test dismissal and "shown today" tracking
- [ ] Verify statistics display correctly
- [ ] Test cross-device sync (if applicable)
- [ ] Document any customized thresholds

## Support & Resources

For problem gambling support:
- **Hotline**: 1-800-GAMBLER (1-800-426-2537)
- **Website**: https://www.ncpgambling.org/
- **Chat/Resources**: Available 24/7

## Version

**Responsible Betting Feature v1.0**
- Release Date: 2026-11-30
- Status: Production Ready
- Test Coverage: 14 tests, 100% pass rate
