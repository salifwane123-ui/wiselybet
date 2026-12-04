# WiselyBet

Live sports odds, player props and parlay tracking in one dashboard. WiselyBet is a small Node.js server with no web framework: it serves plain HTML pages and a JSON API, signs users in with Firebase (or local accounts during development), and can send phone alerts and email.

Live site: https://wiselybet.onrender.com

> WiselyBet is an information tool. It doesn't take bets, and nothing in it is betting advice. Users must be of legal betting age where they live.

## Features

- **Odds board**: games and bookmaker odds for basketball, hockey, baseball, football and seven soccer leagues (Premier League, La Liga, Serie A, Bundesliga, Ligue 1, MLS and the Champions League) from the configured odds provider, with live scores and injury reports from ESPN.
- **Player props**: Over and Under tracking, form signals (good-form and warning icons) and followed players.
- **Tennis (initial coverage)**: Tennis remains visible in the board and parlay sport selector even when The Odds API lists no active ATP or WTA tournament; reload later to check for available tournaments. The Tennis parlay choice follows available tournaments as they change. When listed, match-winner odds and half-game total lines appear where offered. Suggested tennis legs can be added to the tracker, which uses ESPN match results and waits for a verified final before declaring a result; interrupted, ambiguous or incomplete results require checking the sportsbook. The parlay review does not re-line or model tennis legs. Tennis suggestions use pre-game market odds only: select Upcoming or Both. Live tennis suggestions, player projections and whole-game total lines are not supported. Availability varies by tournament and sportsbook.
- **Player search**: type a name in **Find a player** to see matching and similarly spelled players from every team in the selected sport, such as "lebrn" for LeBron James or "SGA" for Shai Gilgeous-Alexander. Names come from ESPN rosters (FBS teams for college football), refreshed every 6 hours. Each suggestion shows the team, position, number and the player's listed game; choose one to open that game's props, filtered to the player. Players without a listed game are shown but can't be chosen. Use the arrow keys and Enter to choose, or Escape to close. The same matching also filters the prop cards of the selected game.
- **Trackers and parlays**: a tracking desk with status totals for the selected view, labeled Over/Under progress, and expandable final recaps. Automated analysis notes change with the pick's stat, game clock, availability and result; they are not human expert recommendations. Parlays can share players. Entry, score-change and analysis-update animations respect reduced-motion preferences.
- **Broadcast-style tracking**: the pick monitor uses clearly separated stat lines, progress rails, compact box scores and quieter status colors. Stat updates keep their animations, while cards no longer continuously shake or flash. Game scoreboards sit above the playing surface with team-color accents, leaving the parquet court, marked football field, baseball diamond, hockey rink and soccer pitch unobstructed. Surfaces are illustrative, not live player-location feeds; the existing basketball play re-creations remain approximate. Both views adapt to mobile, light mode and reduced motion. Tracking, settlement, alerts and collapse behavior are unchanged.
- Each player pick in the Live tracker offers **Move to parlay** and **Copy to parlay**. Choose an existing group or create one; grouped picks can also return to single picks. Move removes only that copy from its previous group, while Copy keeps it there. The displayed line and Over/Under side are preserved; destination duplicates are updated rather than doubled. Previous-group sportsbook adjustments and decisions do not carry into a new group. Changes save and sync like other tracker edits.
- Tracking window headers show a **LIVE** badge whenever at least one pick has a verified game in progress, including when the window is collapsed. Its tooltip and accessible label identify the live-pick count; finished, scheduled and unavailable feeds do not count.
- Parlay tracking windows start collapsed after every page refresh, including parlays loaded by account sync. Manually expanded windows stay open during live updates in that page session; single-pick windows are unchanged.
- Within each parlay, unresolved live picks appear first, upcoming picks next, and already-hit picks last. Lost, void and unavailable picks sit between upcoming picks and hits. Ordering updates with the live feed, preserves the order within each category and does not change saved picks. Unders remain unresolved until the existing settlement rules mark them won.
- When the same pick belongs to multiple parlays, each score update shows one shared animation above the tracking windows, labeled with those parlays. Non-shared picks keep their window-specific animations; scores and progress still update in every copy.
- Failed parlays stop score animations, sounds and pick notifications, including phone push alerts. Live stats and history continue updating; the decorative character can still count money when an individual leg wins, even if its parlay has lost. Copies in active parlays or tracked as singles continue alerting; independently followed players are unaffected. All legs are evaluated before sending updates so a newly failed parlay is muted in the same polling cycle.
- The decorative character counts money once for a newly won tracked pick or leg and bows for a confirmed whole-parlay win, after a three-second reaction delay; it does not appear randomly. Reactions are queued while the page is hidden and disabled for reduced motion. First-load results are not replayed as new pick wins.
- Tracker and suggested-parlay picks show ESPN roster headshots where a player and game team match. The tracker shows the jersey number on the photo when available. Otherwise, a jersey shows the available roster number and team color; `?` means the number is unavailable. Team-total picks show the game feed's team logo when available.
- Each tracker pick-dot group slides back and forth only when its dots overflow the available width, keeping the parlay badge and label stationary. Resizing recalculates the travel distance; reduced-motion mode wraps the dots instead.
- Each parlay's sportsbook dropdown returns to **Choose sportsbook…** after opening its sportsbook button or after its 60-second selection timer expires. Selection and unanswered suggestion timers keep counting when the tracking panel or parlay card is closed; reopening checks elapsed time even if the browser delayed a background timer. Recorded sportsbook, targets and odds remain intact for tracking and payout calculations. Selecting a sportsbook again starts a fresh timer.
- NFL player props include **Anytime Touchdown** when offered by the odds provider. Track the Yes pick as one touchdown, individually or in a parlay. Live tracking and phone alerts count rushing, receiving, defensive and kick/punt return touchdowns; passing touchdowns, extra points and two-point conversions are excluded. No score loses only when the game finishes. Missing final participation is treated as no action; confirm your sportsbook's void rules. Sportsbook Yes/No prices and links are retained, and no unsupported alternate market is requested.
- NFL player props also include **Passing + rushing yards** and **Rushing + receiving yards**, with alternate lines when offered. Live tracking and phone alerts add the player's yards from the live box score (negative rushing yards included); the tracking window shows the component stats.
- **Suggestion limits**: Best parlay suggestions allow only individual prices of -500 or better (decimal 1.20 or higher). Odds and the app's unvalidated estimates do not establish a high true hit rate or prove a good deal. Expert suggestions, suggestion notifications, historical suggestions and opening old suggestion notifications remain paused. Saved trackers and manually entered picks remain available. Historical published snapshots are not deleted. The expert-picks publishing workflow remains paused.
- **Parlay studio**: Open **Picks & filters** to see the full suggestion and controls. The compact view shows its first pick or the current status. Open **Set your board** to choose sports, sportsbook, game status and markets. The collapsed board summarizes the current filters; open **Fine-tune your picks** for date range, player stat, pick side and ticket size. The ticket shows the current suggestion and its estimates; **All legs** opens the full details, and **Add to tracker** does not place a bet. **Standard** defaults to 2–8 legs, one per player. **Smart pair** needs two players from different games on half-point lines and is enabled only when explicitly selected. Live games are the default; upcoming or both can also be selected. Main and alternate lines can qualify. Removing a player promotes the next eligible pick; below two legs the fresh ticket pauses. Clearing the sport selection pauses suggestions. Selections are saved and synced; Champions League props remain unavailable.
- **Parlay stat filter**: Choose one supported player stat across the selected sports, such as NBA points, rebounds or assists, or NHL points, assists or shots on goal. A selected stat excludes all other markets, including game and team totals. The separate Totals only option temporarily disables the stat filter; switching back restores it. Availability and qualifying lines depend on the sportsbook and account access.
- **Previous suggestion** (currently hidden): the last qualifying ticket is saved across reloads and synced with the account. When enabled, a snapshot can be shown only for the same selection and after removals. It is labelled historical with its save time; games may have finished. It has no current forecasts, sportsbook links, tracker actions or new-pick notifications.
- **Payout preview and source times**: open **All legs** to try a hypothetical USD stake and compare total return, net profit and the amount at risk. This preview does not place a bet or change a pick. If two legs share a game, the board withholds combined odds and payout until a sportsbook quotes the combination. Each leg shows the book's quote update time and, for live picks, when the box score was fetched. Missing timestamps say **Not reported**; a saved ticket never substitutes the save time for a source update.
- **NBA and NFL selection**: live picks in both strategies use a fresh line at the selected sportsbook and a favorable live read to determine the player, side, line and ranking. The price must be -500 or better. One book offering one side is enough. Upcoming NBA and NFL picks use the same market-based method as upcoming NHL picks, without a live performance or playing-time forecast. On mixed tickets, NBA/NFL live context picks rank first, followed by eligible market-based picks. A context score is not a win probability, so no hit percentage is displayed for these legs or their combined ticket.
- **Market-based picks**: all upcoming sports use market-implied estimates; for other sports' live picks, live performance adjusts the no-vig probability `p` by `4 × p × (1 − p) × liveAdjustment`. Standard needs at least 55% and -500 or better odds. An easier upcoming line can inherit a harder line's estimate. Smart requires +100 odds or higher, two distinct books to imply at least 75% on the exact line, and market-based live picks to remain at 75% or more after adjustment. Different-game market-based tickets multiply the leg estimates assuming independence; same-game chance is not estimated because correlation is unknown. These are not validated hit rates.
- Each suggestion explains its odds basis, any harder reference line, and live adjustment where available. Once the tracked parlay's automated Expert review finishes, matching suggestions show the reviewed target, estimate and available model inputs. Pre-game reviews use market prices rather than a separate player or matchup model; unavailable, changed or stale reviews are not presented as current evidence. These estimates are not guarantees.
- **Available pick checks**: when at least two fresh books quote the exact player, market, line and side, suggestions compare the selected price with the median and best observed price, show the selected price's break-even probability, and use relative price to break otherwise equal ranking scores. The median main line is shown separately when available. A no-vig market reference requires two two-sided half-point quotes; it is not an independent probability or proof of value. Up to six injury reports matched to the game's teams and any live warning are shown when available. Same-game legs are flagged for possible correlation and require a sportsbook combination quote. Missing checks do not exclude a pick, and reports do not establish final lineups or role changes. Season matchup trends, weather, independent player projections and correlated parlay pricing are not inferred when unavailable.
- **Bettors** means unique people on that exact player, side and line at the selected sportsbook. Current feeds do not supply this count, so picks show **Not reported**. Only an explicit nonnegative integer `bettorCount` on that book's outcome is displayed; ticket totals, percentages, public picks and the number of books quoting a line are not substitutes. Popularity is not part of the hit estimate.
- **NBA live context**: generated NBA parlays wait until Q2 and require at least six observed player minutes. Quarter-specific foul thresholds (2/3/4/5, advancing at quarter breaks) exclude Overs in foul trouble and reduce expected minutes for eligible Unders. Confirmed ejections, foul-outs and current-game Out reports exclude both sides. Late-Q3/Q4 blowouts discount starter minutes and exclude starter Overs, without assuming extra bench minutes. Full substitution history identifies currently active early-Q2/Q4 entries and extended bench rests. Shot attempts and free-throw volume damp hot/cold points production using conservative, non-player-specific conversion anchors (45% twos, 35% threes, 75% free throws); shooting percentage alone earns no boost. Team possession pace uses `FGA + 0.44 × FTA − OREB + TO`, with 100 possessions per 48 minutes as a heuristic reference, only when both teams have complete inputs. An unavailable teammate creates only a small role adjustment when the candidate already has observed shot/assist workload; redistribution is not guaranteed. Q4 adjustments are halved and close games (eight points or fewer) inside six minutes are withheld. Potential assists, rebound chances, touches, planned rest, future rotations and defensive matchup assignments are not supplied by this feed. Per-leg notes expose those limits.
- **NFL live context**: generated passing-, rushing- and receiving-yard parlays require observed attempts/carries/targets (at least 6/3/3) and 7.5 elapsed minutes. Full drive history, not just the last 25 display plays, supplies halftime target/carry/pass-share changes and the latest 12 classified offensive plays within 12 game-clock minutes. Halftime target/carry shifts require sufficient samples and at least 70% identified targets/runners in both halves; unmatched names cannot manufacture a lost role. Nullified/penalty plays, kneels, spikes and ambiguous player names do not produce player-volume boosts. Sacks are a pressure proxy, explicit scrambles exclude designed runs, and short targets do not prove checkdown intent. A Q4 margin of 17+ requires recent player workload instead of automatically rejecting every blowout; score direction affects pass/run opportunity only with supporting recent volume. Unconfirmed recent quarterback work or blowout participation withholds picks on both sides; this is not a claim of a confirmed benching. Reported timeouts take priority over labeled estimates from numbered timeout events in the current half; absence of either remains unknown, not zero or three. A trailing/tied team with possession and zero timeouts in the last five minutes of a half gets a modest pass-versus-designed-run adjustment. Blowout/late-half live adjustments are halved; overtime and the final two minutes are excluded. Double coverage, stacked boxes, pressure rate, sideline routes, prevent defense and planned starter rest are unavailable and never asserted.
- Market-estimated legs retain the Player Props heat colors, flame and count-up; reduced-motion preferences disable the animation. Expand **All legs** for the performance notes, or remove a player for the next eligible pick. **Add to tracker** follows the whole parlay at your chosen sportsbook without opening it; each leg's own link still opens and tracks that pick. Player Props percentages and separately published analyst tickets are unchanged.
- **Teammate workload**: for supported live player markets, the tracked-parlay Expert review and Player Props can flag a same-position teammate's increased workload and production alongside the selected player's decreased workload. Generated live Over suggestions with a verified warning are excluded; tracked picks are never removed automatically. A warning needs six recent completed team games, unique identities, current player availability and a fresh injury feed. Upcoming NBA/WNBA points reviews can also show roster-matched historical comparisons from three to six paired games, including for players on an injury report. These partial observations do not verify current availability, do not change picks and do not establish that no risk exists. Missing or ambiguous data, unsupported markets and capacity or feed failures remain unavailable, not safe. The comparisons are observational, not evidence that the teammate caused a change or that a bet is more likely to lose. ESPN often omits the required positions, availability or per-player statistics in football and soccer. Published expert tickets contain unstructured source text and are shown unchanged with the check marked unavailable.
- **Parlay odds budget**: suggestions continue requesting fresh odds even when the provider reports low remaining credits; there is no app-level reserve cutoff. Fresh cached responses still avoid duplicate requests. This can exhaust credits shared with the live-odds board. If the provider rejects a request, suggestions show an error rather than reuse stale picks.
- **Live game page**: a court view that acts out live basketball plays, and live match centers for soccer.
- **Live player watchlist**: open an NBA, NFL, NHL or supported soccer matchup before it starts. Leave the game page visible; the watchlist uses the existing 15-second ESPN refresh, with no separate odds request or background alerts. It shows up to three players, with observed stats and a caution for each: basketball minutes and scoring, assists or rebounds; football attempts/carries/catches and yards; hockey shot volume or goalie saves; soccer shots on target and reported participation. These are whole-game workload and production signals, not predictions about the next play. No players are flagged before play, after the final, on a failed/stale refresh, or when the evidence is insufficient. **Compare a sportsbook line** accepts a manually entered full-game half-point line and American price for a listed market. It shows what the player still needs and the price’s break-even probability, not a predicted win rate. Champions League is stats-only.
- **Accounts and sync**: settings, trackers and parlays follow the user across devices. New accounts get a free trial, and the subscription checkout is a demo.
- **Light and dark themes**: dark by default; Settings → Theme switches the dashboard, live game pages, sign-in, subscribe and legal pages to a daylight palette. Pages apply the saved theme before first paint, and the browser bar color follows it.
- **Suggestion alerts** (currently paused): Settings → Alerts to show → **New parlay suggestions** saves the user's preference for the bell, clickable toast and distinct rising three-note sound, plus phone push. Other alerts retain their usual bell sound. When enabled, alerts follow the saved sports, sportsbook, game filter, strategy and leg count, including removed players. The first successful check (or a changed selection) establishes a baseline without an alert. A new player/side/line in a qualifying ticket of at least two picks triggers one batch alert; reordering, price-only updates and briefly disappearing/reappearing picks do not repeat it. Seen picks are retained through the game's window (12 hours after its start or first sighting); server-side history survives deploys. In-app sounds respect mute and volume; suggestion push respects mute. Phone push uses the device's notification sound, not the custom in-app effect.
- **Notification tracking**: tapping a new parlay toast, bell/feed entry or phone notification adds that notification's exact picks, sides, lines and saved odds as one sportsbook parlay, then opens the tracker. It never places a bet or substitutes a newer board. Repeated taps open the existing ticket; different lines remain separate. Existing sign-in/subscription gates apply and the clicked ticket resumes after signing in in the same tab. Phone notifications resolve an account-owned snapshot (latest 20, usable for 24 hours); old/expired notifications show an error rather than adding different picks.
- **Phone alerts**: Web Push notifications for hits, close calls, fouls, injuries and final results remain available. Suggestion push checks are currently paused. Sign in, allow notifications and enable **Push to this phone** (iPhone users must install the Home Screen app). No alerts are sent during a responsible-play break or after the account's subscription expires. VAPID keys and an always-running host are required for continuous background delivery.
- **Responsible play**: optional time-check reminders, a 24-hour, 7-day or 30-day break that locks the app on every device, and links to help lines.
- **Privacy controls**: download my data, delete my account, and public Terms, Privacy and Responsible gaming pages.
- **Feedback and error reports**: an in-app feedback form that emails the team, and browser errors reported to the server log.
- **AI guide** (optional): signed-in users can choose a predefined topic in Settings or the footer for general app and betting terminology guidance. Only the server's fixed public prompt for that topic is sent to OpenAI, never free-text messages, account details, saved parlays or personalized picks. Answers can be inaccurate and do not change the parlay strategy. Customer-specific support and administrator summaries are not included.
- **Hardening**: security headers (CSP, plus HSTS in production), rate limits, a 404 page, `robots.txt`, `/healthz` and a graceful shutdown.

## Requirements

- Node.js 22 or newer (required by `firebase-admin`)
- npm

## Run locally

```bash
npm install
npm start
```

Open http://127.0.0.1:3000 and create an account. Without Firebase settings the server uses local accounts stored in `data/` (ignored by git). The default provider for local development and Render is The Odds API. Set its provider and API key before starting:

```powershell
$env:ODDS_PROVIDER = "the-odds-api"; $env:THE_ODDS_API_KEY = "your-api-key"; npm start
```

Never paste API keys into chat or commit them to the repository. SportsDataIO remains available as an opt-in provider (see below).

If a `firebase-key.json` file is in the project folder, the server switches to Firebase mode and uses that project. To force local accounts, set `FIREBASE_KEY_FILE` to a path that doesn't exist.

## Configuration

All settings come from environment variables.

| Variable | Default | What it does |
| --- | --- | --- |
| `PORT` | `3000` | HTTP port. |
| `HOST` | `127.0.0.1` | Address to listen on. Use `0.0.0.0` on a host. |
| `NODE_ENV` | (none) | `production` adds HSTS and marks the session cookie `Secure`. |
| `ODDS_PROVIDER` | `the-odds-api` | `the-odds-api` (local and Render default) or `sportsdataio`. |
| `SPORTSDATAIO_API_KEY` | (none) | Production key for SportsDataIO; required when `ODDS_PROVIDER=sportsdataio`. If empty, the server uses `THE_ODDS_API_KEY` as the SportsDataIO key. |
| `THE_ODDS_API_KEY` | (none) | The Odds API key; required when `ODDS_PROVIDER=the-odds-api`. With `ODDS_PROVIDER=sportsdataio`, it is used only as a fallback for an empty `SPORTSDATAIO_API_KEY`. |
| `ODDS_REGIONS` | `us` | Bookmaker regions requested by The Odds API. |
| `FIREBASE_KEY_JSON` | (none) | Firebase service-account JSON, raw or base64. |
| `FIREBASE_KEY_FILE` | `./firebase-key.json` | Service-account file, used when `FIREBASE_KEY_JSON` is empty. |
| `FIREBASE_WEB_JSON` | `./firebase-web.json` | Firebase web config (`apiKey`, `authDomain`, `projectId`, `appId`). |
| `ADMIN_CONSOLE_ENABLED` | off | `1` enables the Firebase administrator console and saves new feedback as support requests. Do not enable until the prerequisites below are met. |
| `AI_GUIDE_ENABLED` | off | `1` enables the optional predefined-topic AI guide for signed-in users when its separate API key is configured. |
| `AI_GUIDE_OPENAI_API_KEY` | (none) | Server-only OpenAI API key for the optional guide. Never put this key in browser code, source control or chat. |
| `ADMIN_UIDS` | (none) | Comma-separated Firebase UIDs permitted to use the administrator console; each must also have an enabled Firestore access flag. |
| `DATA_DIR` | `./data` | Folder for local accounts and sessions (local mode only). |
| `TRIAL_MINUTES` | `5` | Free-trial length for new accounts. |
| `SUBSCRIPTIONS_DEMO` | on | Demo checkout that takes no payment. `0` turns checkout off until real payments are connected. |
| `VAPID_PUBLIC`, `VAPID_PRIVATE` | (none) | Web Push keys. Phone alerts are off without them. Create a pair with `npx web-push generate-vapid-keys`. |
| `VAPID_SUBJECT` | owner's `mailto:` | Contact URL sent to push services. |
| `SMTP_HOST`, `SMTP_PORT` | `smtp.gmail.com`, `465` | Mail server for feedback and parlay recaps. |
| `SMTP_USER`, `SMTP_PASS` | (none) | Mail login. Without it, Firebase mode queues mail in the Firestore `mail` collection (for the Trigger Email extension), and local mode can't send mail. |
| `MAIL_TO` | owner's inbox | Where feedback and recaps are delivered. |
| `MAIL_DRY_RUN` | (none) | `1` builds messages without sending them. The tests use this. |
| `SUPPORT_EMAIL` | (none) | Public support address shown on the legal pages. Without it, they point to the in-app feedback form. |

Keep secrets such as `firebase-key.json` and `.env` out of git; both are listed in `.gitignore`.

### Optional AI guide

Create a funded OpenAI API project and configure provider-side spending limits. In the server's private environment, set `AI_GUIDE_OPENAI_API_KEY` and `AI_GUIDE_ENABLED=1`, then restart or deploy. This is separate from the GitHub Actions key used by the expert-feed collector. The guide uses `gpt-4.1-mini`, requests no response storage, and accepts only fixed topic IDs; it does not accept or send user-entered messages or account data. Signed-in requests require same-origin JSON. Successful answers are cached per topic for 24 hours per server process; requests are limited to five per account per minute and 20 provider calls per hour per process. These are not a hard spending cap across restarts or instances. Provider charges apply, and a missing key or provider error is shown to users rather than replaced with a generated-looking fallback. Test with non-sensitive topics before enabling it publicly.

### Administrator console

The console is disabled by default and requires Firebase. The proposal approval flow does not prevent all cross-device sync conflicts: a concurrent edit may overwrite a change. Real Firebase end-to-end testing is still needed.

Before any activation, verify the live Firebase project's Firestore security rules with the rules simulator or emulator. Ordinary Firebase clients must not read or write `adminAccess`, `adminNotifications` (including its subcollections), `supportRequests`, or `adminAudit`. Check **all** overlapping wildcard matches: Firestore grants access if any matching `allow` expression permits it, so adding a narrower `deny` does not override an existing permissive rule. Do not replace existing rules without reviewing their effects on the rest of the application. The server's Firebase Admin SDK bypasses Firestore rules.

After securing and testing the project, add the chosen Firebase Authentication UID to the server's `ADMIN_UIDS`, create the Firestore document `adminAccess/{uid}` with the boolean field `enabled: true`, and set `ADMIN_CONSOLE_ENABLED=1`. Both the allowlist and the exact boolean are required for each request; set the field to `false` or remove the UID to revoke console access. Avoid sharing service-account credentials or adding them to the repository.

The customer directory loads Firebase Authentication accounts 50 at a time; use **Load more customers** to browse the rest. Overview counts, sorting, search and sign-in, subscription, and activity filters apply to loaded customers only, while exact email/UID lookup searches all accounts. Activity reflects the snapshot taken when each account was loaded or refreshed. Opening a customer loads their saved parlays, active messages and latest 50 support requests. The support dashboard shows the latest 50 requests across customers; its status filter and counts apply only to those requests. These reads are audited. Support requests include only those saved after the console feature was enabled.

While the console is visible, the bell checks for support requests every 30 seconds and the loaded directory, support dashboard, selected account details and open audit log refresh every minute. Updates preserve drafts and avoid replacing focused or selected content; hidden tabs pause polling. The bell opens a paginated inbox with unread/read and request-status filters. Its unread count is shared by administrators: opening a message in the inbox marks it read, independently of whether the request is open or closed. Older requests without a read marker count as unread until opened here. Selecting an older message includes it alongside the customer's latest 50 requests. The inbox scans support-request metadata to count and filter all saved requests; Firestore read costs grow with request history and the number of open administrator tabs. Background reads are audited and may appear in the latest audit entries.

The directory and account view show subscription status and activity separately. Recent activity means a recorded signed-in app request in the five minutes before the displayed check time; background requests can count, so it is not an online-presence guarantee. Use the refresh buttons to update the snapshot. No new tracking is added; the console reads the existing `presence/{uid}` last-active record.

The selected customer's saved parlays show each tracked selection, bet type, line, matchup, start time and saved odds when available. Game status and pick results are estimates from the existing ESPN game feed, not sportsbook settlement; missing or unverifiable data is shown as unavailable. Overs and unders use the tracker's saved half-point line convention. Checking a customer looks up at most 40 distinct games per refresh, grouped by matchup, using the administrator's time zone; additional or unsupported games show unavailable. The 60-second workspace refresh also checks these games unless a parlay proposal is being edited.

The console can look up an account, change sign-in or subscription status, send in-app notices, propose parlay changes, and manage newly submitted support requests. Notices are not email or push notifications, and proposals require the account owner's action. Subscription changes do not process payments. Feedback submitted before activation is not imported. Audit entries and support records are retained until account deletion; dismissing a notice removes it. Subscription cache invalidation is local to the running server instance.

### Odds providers and key changes

The server reads provider settings once at startup. For Render, set `ODDS_PROVIDER=the-odds-api` and save your active key from [The Odds API dashboard](https://dash.the-odds-api.com/) in `THE_ODDS_API_KEY`, then save and deploy; refreshing the browser alone cannot activate a changed key. When switching back from SportsDataIO, make sure `THE_ODDS_API_KEY` contains a key issued by The Odds API, not a SportsDataIO key stored there during the previous setup. `SPORTSDATAIO_API_KEY` is ignored when The Odds API is selected. Keep keys in Render's environment settings, not in chat or source control.

To opt into SportsDataIO, set `ODDS_PROVIDER=sportsdataio` and `SPORTSDATAIO_API_KEY` to a production key, then restart or deploy. If that variable is empty, the server falls back to `THE_ODDS_API_KEY`, which must then contain a SportsDataIO key instead. The SportsDataIO value may contain several keys separated by commas (for example one key per league); the server tries each and remembers the one that works for each league. Surrounding quotes and labels such as `key=` are ignored. If SportsDataIO rejects every key, the server logs each key's length, format and a short fingerprint (never the key) and asks for the active production key. The adapter sends the key in the `Ocp-Apim-Subscription-Key` header and never in the request URL. SportsDataIO free-trial keys return scrambled odds (market, outcome and sportsbook names read "Scrambled"); the server reports this as an error, and the live board needs a paid production subscription. Soccer leagues need a plan that includes those competitions.

The display-only SportsDataIO player-context adapter is a mock-tested prototype, not connected to the app. Do not display trial data: player statistics and names may be scrambled. A production feed, league entitlements, matching, freshness, and live behavior must be verified before wiring it into the UI; it must not alter parlay selection.

Player props, previews and parlay pricing share cached event odds. Matching requests and market subsets reuse completed or in-flight requests. Populated pre-game prices refresh after 8 minutes within an hour of game time, or 15 minutes further out, with expiry capped at game time. Live, unknown-start and empty responses refresh after at most 60 seconds. Each server instance has its own in-memory cache, which clears on restart. Provider usage limits and costs depend on the account; caching does not change those provider terms.

The Odds API's market/region credit model applies only when `ODDS_PROVIDER=the-odds-api`; see [its usage-cost guide](https://the-odds-api.com/liveapi/guides/v4/#get-event-odds).

## Automatic expert-picks feed

The collector and in-app feed are currently paused; the setup and behavior below describe the feed when enabled.

The dashboard's **Expert parlay suggestions** section shows upcoming same-game parlays from TheLines and SportsGambler. It is separate from Best parlay, requires no login, and does not place bets or add picks to a tracker. Every card links to the analyst's article. Combined American odds appear only if quoted for that ticket; they are not live prices.

The default **Smart filter** keeps complete two- or three-leg tickets whose published combined price implies at least 50%, highest implied probability first. This price includes the sportsbook's margin and is not a verified chance of winning. Choose **All published tickets** to include longer, unpriced or longer-odds tickets. The app never cuts legs from an analyst's ticket.

To activate:

1. Deploy the app changes to `main`. In GitHub **Settings → Secrets and variables → Actions**, add an Actions repository secret named `OPENAI_API_KEY` for a funded OpenAI project with access to `gpt-4.1-mini`. Do not put the key in Render, client code, the repo, or chat.
2. Enable GitHub Actions. Allow the **Publish expert picks** workflow to write its `expert-feed` data branch. Run it once from **Actions → Publish expert picks → Run workflow** on `main`; it is subsequently scheduled every three hours, including when Render sleeps. GitHub scheduled runs can be delayed.
3. Check the run and open the dashboard (or `GET /api/expert-picks`). Allow several minutes for GitHub and the app's read cache. Before first publication the board says it is waiting; a successful check with no qualifying games is a distinct empty state.

The collector checks the next 48 hours of confirmed NFL, NBA and men's NCAA basketball fixtures on ESPN. It looks for recent, explicitly grouped tickets on the two publisher sites, not arbitrary singles. At most one paid model request per run processes a bounded batch of public article excerpts; no user, tracker or sportsbook-account data is sent. The model selects source rows, not new picks. Each public snapshot contains just the attributed tickets, prices when supported, source URLs and dates. It lives on the public `expert-feed` branch of `salifwane123-ui/wiselybet`; refreshing the dashboard never calls the model or redeploys the app.

If a collector, publisher, schedule or model request fails, the workflow fails without overwriting the last snapshot. Check the failed run in Actions. Picks disappear at their scheduled start, and snapshots older than nine hours are not shown. Disable the workflow to stop future model calls.

## Tests

```bash
npm test
```

The suite uses Node's built-in `node:test` runner, so it needs no extra test packages.

- `server.test.mjs` starts the real server on a free port with local accounts, a temporary data folder and dry-run mail. It then checks pages, headers, feedback, error reports, breaks and account deletion.
- `page-scripts.test.cjs` parses every inline script in every page, so a syntax error can't blank a page in production.
- The other tests load code straight out of the pages and modules. Each one cuts a script out between fixed marker comments (for example `// Break lock:` in `index.html` or `// Live court:` in `game.html`) and runs it in `node:vm`. If you rename or move one of those comments, update the matching test.

Add every new test file to the `test` script in `package.json`. GitHub Actions (`.github/workflows/ci.yml`) checks script syntax and runs the full suite on Node 22 and 24 for every push to `main` and every pull request.

## Deploy

`render.yaml` describes the Render service, and every commit to `main` deploys to https://wiselybet.onrender.com.

1. Create the service from the blueprint.
2. In the Render dashboard, set `THE_ODDS_API_KEY` to your active key from The Odds API, and set `FIREBASE_KEY_JSON` and `FIREBASE_WEB_JSON`. `render.yaml` selects `ODDS_PROVIDER=the-odds-api`; for an existing service, also verify that its environment has this provider value and save and deploy after any key change. Optionally add the `VAPID_*`, `SMTP_*`, `MAIL_TO` and `SUPPORT_EMAIL` settings.
3. After a deploy, `GET /healthz` answers `ok`.

Use Firebase mode in production. The free Render plan has no persistent disk, so local accounts in `DATA_DIR` would be lost on every deploy.

## Project layout

| Path | Purpose |
| --- | --- |
| `server.mjs` | HTTP server: pages, JSON API, odds and ESPN data, security headers. |
| `auth.mjs` | Accounts, sessions, synced user data and subscriptions (Firebase or local JSON). |
| `push.mjs` | Web Push subscriptions and the background checks behind phone alerts. |
| `best-parlay.mjs` | Builds the Best parlay suggestions from live box scores and odds, or pre-game prop probabilities when no game is live. |
| `parlay-alerts.js` | Shared suggested-pick selection and new-pick detection for the page and background notifications. |
| `soccer.js` | Soccer leagues and helpers shared by the server and the pages. |
| `player-search.js` | Similar-name player matching shared by the server's `/api/players` roster search and the Player props search box. |
| `index.html` | Main app: odds, props, trackers, parlays and settings. |
| `game.html` | Live game page. |
| `login.html`, `subscribe.html` | Sign-in, subscription and account pages. |
| `terms.html`, `privacy.html`, `responsible-gaming.html`, `404.html`, `legal.css` | Public legal and error pages. |
| `client-errors.js` | Reports browser errors to `/api/client-error`. |
| `icons/` | App icons. |
| `*.test.cjs`, `*.test.mjs` | Tests. |

## Responsible gambling

Gambling involves risk. If betting stops being fun, call or text 1-800-GAMBLER (US) or visit https://www.ncpgambling.org. More help links are on the app's [Responsible gaming](https://wiselybet.onrender.com/responsible-gaming) page.
