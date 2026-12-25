// End-to-end checks of the HTTP server: a real server.mjs runs on a free port with local accounts,
// a throwaway data folder and dry-run mail, so nothing touches Firebase, SMTP or the odds API.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import parlayAlerts from "./parlay-alerts.js";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const directory = dirname(fileURLToPath(import.meta.url));
const password = "correct horse battery";

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.on("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

async function waitFor(check, what, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await new Promise(resolve => setTimeout(resolve, 50));
  }
}

async function startServer(extraEnv = {}) {
  const port = await freePort();
  const dataDir = await mkdtemp(join(tmpdir(), "wiselybet-test-"));
  const env = {
    ...process.env,
    HOST: "127.0.0.1",
    PORT: String(port),
    DATA_DIR: dataDir,
    FIREBASE_KEY_FILE: join(dataDir, "no-firebase-key.json"),
    FIREBASE_KEY_JSON: "",
    FIREBASE_WEB_JSON: "",
    VAPID_PUBLIC: "",
    VAPID_PRIVATE: "",
    SMTP_USER: "",
    SMTP_PASS: "",
    MAIL_DRY_RUN: "1",
    SUPPORT_EMAIL: "",
    THE_ODDS_API_KEY: "",
    SPORTSGAMEODDS_API_KEY: "",
    TRIAL_MINUTES: "5",
    NODE_ENV: "test",
    ...extraEnv
  };
  const child = spawn(process.execPath, [join(directory, "server.mjs")], { cwd: directory, env, stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  child.stdout.on("data", chunk => { output += chunk; });
  child.stderr.on("data", chunk => { output += chunk; });
  const base = `http://127.0.0.1:${port}`;
  try {
    await waitFor(async () => {
      if (child.exitCode !== null) throw new Error(`server.mjs exited early:\n${output}`);
      return fetch(`${base}/healthz`).then(reply => reply.ok, () => false);
    }, "the server to start");
  } catch (error) {
    child.kill();
    throw error;
  }
  return {
    base,
    child,
    output: () => output,
    async stop(signal) {
      if (child.exitCode === null && child.signalCode === null) {
        const exited = once(child, "exit");
        child.kill(signal);
        await exited;
      }
      await rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  };
}

let server;
before(async () => { server = await startServer(); });
after(async () => { await server?.stop(); });

test("sandbox creates a seven-day trial and protects checkout and webhook endpoints", async () => {
  const sandbox = await startServer({
    STRIPE_SANDBOX: "1",
    STRIPE_TEST_SECRET_KEY: "sk_test_placeholder",
    STRIPE_TEST_WEBHOOK_SECRET: "whsec_placeholder"
  });
  try {
    const signup = await fetch(`${sandbox.base}/api/auth/signup`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "sandbox-user", password })
    });
    assert.equal(signup.status, 200);
    const cookie = sessionCookie(signup);
    assert.ok(cookie);
    const sub = await (await fetch(`${sandbox.base}/api/subscription`, { headers: { Cookie: cookie } })).json();
    assert.equal(sub.status, "trial");
    assert.equal(sub.sandbox, true);
    assert.ok(sub.remainingMs > 7 * 86400_000 - 10_000 && sub.remainingMs <= 7 * 86400_000);
    const checkout = await fetch(`${sandbox.base}/api/subscription/subscribe`, {
      method: "POST", headers: { Cookie: cookie, "Content-Type": "application/json" },
      body: JSON.stringify({ plan: "monthly" })
    });
    assert.equal(checkout.status, 403);
    const webhook = await fetch(`${sandbox.base}/api/stripe-sandbox/webhook`, { method: "POST", body: "{}" });
    assert.equal(webhook.status, 400);
  } finally {
    await sandbox.stop();
  }
});

test("live Stripe billing refuses Firebase emulator configuration", async () => {
  for (const emulator of ["FIRESTORE_EMULATOR_HOST", "FIREBASE_AUTH_EMULATOR_HOST"]) {
    const child = spawn(process.execPath, [join(directory, "server.mjs")], {
      cwd: directory,
      env: {
        ...process.env, HOST: "127.0.0.1", PORT: "0", NODE_ENV: "production",
        FIREBASE_KEY_JSON: "{}", FIREBASE_WEB_JSON: "{}", STRIPE_SANDBOX: "",
        STRIPE_BILLING_MODE: "live", STRIPE_SECRET_KEY: "sk_live_placeholder",
        STRIPE_WEBHOOK_SECRET: "whsec_placeholder", STRIPE_MONTHLY_PRICE_ID: "price_month",
        STRIPE_YEARLY_PRICE_ID: "price_year", STRIPE_TRIAL_CUTOFF: "2020-01-01",
        PUBLIC_BASE_URL: "https://example.test", FIRESTORE_EMULATOR_HOST: "",
        FIREBASE_AUTH_EMULATOR_HOST: "", [emulator]: "127.0.0.1:8187"
      },
      stdio: ["ignore", "ignore", "pipe"]
    });
    let output = "";
    child.stderr.on("data", chunk => { output += chunk; });
    const timeout = setTimeout(() => child.kill(), 3000);
    const [code] = await once(child, "exit");
    clearTimeout(timeout);
    assert.notEqual(code, 0);
    assert.match(output, /Stripe billing configuration is invalid or not isolated/);
    assert.match(output, /Firebase emulator settings/);
  }
});

test("Stripe startup reports invalid setting names without exposing secret values", async () => {
  const child = spawn(process.execPath, [join(directory, "server.mjs")], {
    cwd: directory,
    env: {
      ...process.env, HOST: "127.0.0.1", PORT: "0", NODE_ENV: "production",
      FIREBASE_KEY_JSON: "{}", FIREBASE_WEB_JSON: "{}", STRIPE_SANDBOX: "",
      STRIPE_BILLING_MODE: "live", STRIPE_SECRET_KEY: "not-a-secret-key",
      STRIPE_WEBHOOK_SECRET: "not-a-signing-secret", STRIPE_MONTHLY_PRICE_ID: "price_month",
      STRIPE_YEARLY_PRICE_ID: "price_year", STRIPE_TRIAL_CUTOFF: "2020-01-01",
      PUBLIC_BASE_URL: "https://example.test", FIRESTORE_EMULATOR_HOST: "",
      FIREBASE_AUTH_EMULATOR_HOST: ""
    },
    stdio: ["ignore", "ignore", "pipe"]
  });
  let output = "";
  child.stderr.on("data", chunk => { output += chunk; });
  const timeout = setTimeout(() => child.kill(), 3000);
  const [code] = await once(child, "exit");
  clearTimeout(timeout);
  assert.notEqual(code, 0);
  assert.match(output, /STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET/);
  assert.doesNotMatch(output, /not-a-secret-key|not-a-signing-secret/);
});

test("legal pages describe the configured billing mode", async () => {
  const demoTerms = await (await fetch(`${server.base}/terms`)).text();
  const demoPrivacy = await (await fetch(`${server.base}/privacy`)).text();
  assert.match(demoTerms, /Payments are not connected yet/);
  assert.match(demoPrivacy, /We do not collect payment details/);
  const live = await startServer({
    NODE_ENV: "production", FIREBASE_KEY_JSON: "{}", FIREBASE_WEB_JSON: "{}",
    STRIPE_SANDBOX: "", STRIPE_BILLING_MODE: "live", STRIPE_SECRET_KEY: "sk_live_placeholder",
    STRIPE_WEBHOOK_SECRET: "whsec_placeholder", STRIPE_MONTHLY_PRICE_ID: "price_month",
    STRIPE_YEARLY_PRICE_ID: "price_year", STRIPE_TRIAL_CUTOFF: "2020-01-01",
    PUBLIC_BASE_URL: "https://example.test", FIRESTORE_EMULATOR_HOST: "", FIREBASE_AUTH_EMULATOR_HOST: ""
  });
  try {
    const terms = await (await fetch(`${live.base}/terms`)).text();
    const privacy = await (await fetch(`${live.base}/privacy`)).text();
    assert.match(terms, /\$9\.99 per month or \$79\.99 per year/);
    assert.match(terms, /renew automatically until cancelled/);
    assert.match(privacy, /Stripe collects and processes payment details/);
    assert.match(privacy, /minimal account deletion marker/);
    assert.doesNotMatch(terms + privacy, /%BILLING_[A-Z]+%/);
  } finally {
    await live.stop();
  }
});

test("player performance validates input and reports missing provider configuration", async () => {
  const query = new URLSearchParams({ sport: "basketball_nba", player: "Jaylen Brown", home: "Boston Celtics",
    away: "New York Knicks", start: new Date().toISOString() });
  const unavailable = await request(`/api/player-performance?${query}`);
  assert.equal(unavailable.status, 503);
  assert.match((await unavailable.json()).error, /not configured/);
  query.set("sport", "baseball_mlb");
  assert.equal((await request(`/api/player-performance?${query}`)).status, 400);
});

test("traffic ingestion requires same-origin consent and reporting requires an admin", async () => {
  const id = "a".repeat(32);
  assert.equal((await post("/api/traffic", { consent: true, id })).status, 403);
  assert.equal((await post("/api/traffic", { consent: true, id }, undefined, { Origin: "https://elsewhere.example" })).status, 403);
  assert.equal((await post("/api/traffic", { consent: false, id }, undefined, { Origin: server.base })).status, 400);
  const unavailable = await post("/api/traffic", { consent: true, id }, undefined, { Origin: server.base });
  assert.equal(unavailable.status, 503);
  assert.match((await unavailable.json()).error, /requires Firebase/);
  assert.equal((await get("/api/admin/traffic")).status, 401);
  const script = await get("/traffic.js");
  assert.equal(script.status, 200);
  assert.match(script.headers.get("content-type"), /javascript/);
});

test("SportsGameOdds routes supported events and discovery and reports missing configuration", async () => {
  const trial = await startServer({ ODDS_PROVIDER: "sportsgameodds", BALLDONTLIE_ODDS_SPORTS: "basketball_nba" });
  try {
    const events = await fetch(`${trial.base}/api/events?sport=basketball_nba`);
    assert.equal(events.status, 503);
    assert.match((await events.json()).error, /SportsGameOdds is not configured/);
    const props = await fetch(`${trial.base}/api/player-props?sport=basketball_nba&eventId=Event123&market=player_points`);
    assert.equal(props.status, 503);
    assert.match((await props.json()).error, /SportsGameOdds is not configured/);
    for (const sport of ["icehockey_nhl", "soccer_epl", "baseball_mlb", "basketball_wnba",
      "americanfootball_ncaaf", "tennis_atp_tour", "tennis_wta_tour"]) {
      const events = await fetch(`${trial.base}/api/events?sport=${sport}`);
      assert.equal(events.status, 503);
      assert.match((await events.json()).error, /SportsGameOdds is not configured/);
    }
    const sports = await fetch(`${trial.base}/api/sports`);
    assert.equal(sports.status, 503);
    assert.match((await sports.json()).error, /SportsGameOdds is not configured/);
  } finally {
    await trial.stop();
  }
});

test("best parlay rejects an unsupported game selection before requesting odds", async () => {
  const reply = await request("/api/best-parlay?sport=basketball_nba&book=fanduel&games=finished");
  assert.equal(reply.status, 400);
  assert.match((await reply.json()).error, /Live only, Upcoming only, or Both/);
});

test("best parlay validates the market, period and time zone", async () => {
  for (const query of ["totals=invalid", "moneyline=invalid", "moneyline=only&totals=only", "moneyline=on&stat=player_points", "period=invalid", "period=week&tz=Not%2FAZone", "stat=player_unavailable", "stat=player_points&totals=only"]) {
    const reply = await request(`/api/best-parlay?sport=basketball_nba&book=fanduel&${query}`);
    assert.equal(reply.status, 400, query);
    assert.match((await reply.json()).error, /valid|supported/i);
  }
});

test("notification tickets are account-owned and cannot be supplied by client account data", async () => {
  const id = "12345678-1234-1234-1234-123456789abc";
  assert.equal((await request(`/api/parlay-alert?id=${id}`)).status, 401);
  const cookie = await signUp("notified-player");
  await save(cookie, { "courtside.parlayAlertTickets.v1": JSON.stringify([{ id }]) });
  assert.equal((await savedData(cookie))["courtside.parlayAlertTickets.v1"], undefined);
  assert.equal((await get(`/api/parlay-alert?id=${id}`, cookie)).status, 503);

  const source = await readFile(join(directory, "server.mjs"), "utf8");
  const start = source.indexOf('    if (url.pathname === "/api/parlay-alert")');
  const end = source.indexOf('    if (url.pathname === "/api/preview")', start);
  const ticket = {
    id, createdAt: Date.now(), sport: "basketball_nba", book: "fanduel",
    legs: ["A", "B"].map(player => ({ player, sport: "basketball_nba", eventId: player, market: "player_points",
      line: 20.5, side: "over", price: 1.8, home: "Home", away: "Away", start: new Date().toISOString() }))
  };
  let account = "owner";
  const read = runInNewContext(`async (url, response, userKey) => { ${source.slice(start, end)} }`, {
    parlayAlertTicketsKey: "tickets", parlayAlerts: { ...parlayAlerts, suggestionsPaused: false, suggestionAlertsPaused: false },
    getUserData: async key => key === account ? { tickets: JSON.stringify([ticket]) } : {},
    sendJson: (response, status, data) => Object.assign(response, { status, data })
  });
  const readFor = async key => {
    const result = {};
    await read(new URL(`https://example.test/api/parlay-alert?id=${id}`), result, key);
    return result;
  };
  assert.deepEqual(JSON.parse(JSON.stringify((await readFor("owner")).data)), ticket);
  assert.equal((await readFor("someone-else")).status, 404);
  ticket.createdAt -= 25 * 3600000;
  assert.equal((await readFor("owner")).status, 404);
});

test("expert picks stay paused", async () => {
  const expert = await request("/api/expert-picks");
  assert.equal(expert.status, 200);
  assert.deepEqual((await expert.json()).picks, []);
  assert.equal((await (await request("/api/expert-picks")).json()).status, "paused");
});

function request(path, { method = "GET", body, cookie, headers = {}, redirect = "follow" } = {}) {
  return fetch(server.base + path, {
    method,
    redirect,
    headers: {
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      ...(cookie ? { Cookie: cookie } : {}),
      ...headers
    },
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body)
  });
}
const get = (path, cookie, options = {}) => request(path, { ...options, cookie });

test("basketball tracking helper is publicly available", async () => {
  const helper = await get("/basketball-tracking.js");
  assert.equal(helper.status, 200);
  assert.match(await helper.text(), /basketballTracking/);
});

test("Anytime Touchdown helper is public and NFL market passes validation while retaining account gating", async () => {
  const helper = await get("/football.js");
  assert.equal(helper.status, 200);
  assert.match(await helper.text(), /player_anytime_td/);
  const props = await get("/api/player-props?sport=americanfootball_nfl&eventId=0123456789abcdef0123456789abcdef&market=player_anytime_td");
  assert.equal(props.status, 401);
  assert.match((await props.json()).error, /account|trial/);
});
test("NFL Passing + rushing and Rushing + receiving yards pass player-prop validation while retaining account gating", async () => {
  for (const market of ["player_pass_rush_yds", "player_rush_reception_yds"]) {
    const props = await get(`/api/player-props?sport=americanfootball_nfl&eventId=0123456789abcdef0123456789abcdef&market=${market}`);
    assert.equal(props.status, 401);
  }
});
test("player search helper is public and the search only covers sports with player props", async () => {
  const helper = await get("/player-search.js");
  assert.equal(helper.status, 200);
  assert.match(helper.headers.get("content-type"), /javascript/);
  assert.match(await helper.text(), /playerSearch/);
  for (const sport of ["bogus", "soccer_uefa_champs_league", "__proto__"]) {
    const reply = await get(`/api/players?sport=${sport}&q=lebron`);
    assert.equal(reply.status, 400, sport);
    assert.match((await reply.json()).error, /not available/);
  }
});
const post = (path, body, cookie, headers) => request(path, { method: "POST", body, cookie, headers });
const put = (path, body, cookie) => request(path, { method: "PUT", body, cookie });

function sessionCookie(reply) {
  const match = /wb_session=([^;]*)/.exec(reply.headers.get("set-cookie") || "");
  return match?.[1] ? `wb_session=${match[1]}` : "";
}
async function signUp(username) {
  const reply = await post("/api/auth/signup", { username, password });
  assert.equal(reply.status, 200, await reply.clone().text());
  const cookie = sessionCookie(reply);
  assert.ok(cookie, "sign-up starts a session");
  return cookie;
}
async function logIn(username) {
  const reply = await post("/api/auth/login", { username, password });
  assert.equal(reply.status, 200, await reply.clone().text());
  return sessionCookie(reply);
}
async function savedData(cookie) {
  const reply = await get("/api/user-data", cookie);
  assert.equal(reply.status, 200);
  return (await reply.json()).data;
}
async function save(cookie, data) {
  const reply = await put("/api/user-data", { data }, cookie);
  assert.equal(reply.status, 200, await reply.clone().text());
}

test("live pick signals require an account and validate sportsbook and game parameters", async () => {
  assert.equal((await get("/api/live-pick-alerts?book=draftkings")).status, 401);
  const cookie = await signUp("live-alert-user");
  for (const query of [
    "", "book=invalid", "book=draftkings&sport=basketball_nba",
    "book=draftkings&sport=__proto__&eventId=game1",
    "book=draftkings&sport=basketball_nba&eventId=invalid%2Fid"
  ]) {
    assert.equal((await get(`/api/live-pick-alerts?${query}`, cookie)).status, 400, query);
  }
  assert.equal((await get("/api/live-pick-alerts?book=draftkings&sport=soccer_uefa_champs_league&eventId=game1", cookie)).status, 503);
  assert.equal((await get("/api/live-pick-alerts?book=draftkings&sport=tennis_atp_sample&eventId=game1", cookie)).status, 503);
  const champions = "/api/player-props?sport=soccer_uefa_champs_league&eventId=0123456789abcdef0123456789abcdef";
  assert.equal((await get(`${champions}&market=totals`, cookie)).status, 503);
  assert.equal((await get(`${champions}&market=player_shots`, cookie)).status, 400);
});

test("shared reports require an account, same-origin consent and Firebase", async () => {
  assert.equal((await get("/api/pick-reports")).status, 401);
  assert.equal((await post("/api/pick-reports", {})).status, 401);
  const cookie = await signUp("manual-reporter");
  assert.deepEqual(await (await get("/api/pick-reports", cookie)).json(), { reports: [] });
  assert.equal((await post("/api/pick-reports", {}, cookie)).status, 403);
  const reply = await post("/api/pick-reports", {}, cookie, { Origin: server.base });
  assert.equal(reply.status, 503);
  assert.match((await reply.json()).error, /Firebase/);
});

test("automatic archive routes require an account, same-origin JSON and Firebase", async () => {
  assert.equal((await get("/api/parlay-archive")).status, 401);
  assert.equal((await post("/api/parlay-archive/enable", { consent: true })).status, 401);
  const cookie = await signUp("archive-user");
  assert.deepEqual(await (await get("/api/parlay-archive", cookie)).json(), { available: false, enabled: false, deleting: false, entries: [] });
  assert.equal((await post("/api/parlay-archive/enable", { consent: false }, cookie, { Origin: server.base })).status, 400);
  for (const path of ["/api/parlay-archive/enable", "/api/parlay-archive/delete"]) {
    assert.equal((await post(path, { consent: true }, cookie)).status, 403);
    assert.equal((await post(path, { consent: true }, cookie, { Origin: "https://example.test" })).status, 403);
    assert.equal((await post(path, { consent: true }, cookie, { Origin: server.base })).status, 503);
  }
});

test("health check, legal pages, robots.txt and shared files are public", async () => {
  const health = await get("/healthz");
  assert.equal(await health.text(), "ok");
  assert.equal(health.headers.get("x-content-type-options"), "nosniff");
  assert.match(health.headers.get("content-security-policy"), /default-src 'self'/);
  assert.equal(health.headers.get("strict-transport-security"), null, "HSTS is only sent in production");

  for (const [path, heading] of [["/terms", "Terms of Use"], ["/privacy", "Privacy Policy"], ["/responsible-gaming", "Responsible gaming"]]) {
    const reply = await get(path);
    assert.equal(reply.status, 200, path);
    assert.match(reply.headers.get("content-type"), /^text\/html/);
    const html = await reply.text();
    assert.ok(html.includes(`<h1>${heading}</h1>`), path);
    assert.ok(!html.includes("%SUPPORT_CONTACT%"), `${path} has its contact filled in`);
  }
  assert.match(await (await get("/privacy")).text(), /<strong>Send feedback<\/strong> in the app/, "without SUPPORT_EMAIL the pages point to the feedback form");

  const robots = await get("/robots.txt");
  assert.equal(robots.status, 200);
  assert.match(await robots.text(), /^Disallow: \/api\/$/m);
  for (const [path, type] of [["/legal.css", /^text\/css/], ["/client-errors.js", /^text\/javascript/], ["/trial-duration.js", /^text\/javascript/], ["/parlay-alerts.js", /^text\/javascript/]]) {
    const reply = await get(path);
    assert.equal(reply.status, 200, path);
    assert.match(reply.headers.get("content-type"), type, path);
  }
});

test("administrator routes reject guests and ordinary accounts, including direct API calls", async () => {
  const anonymousAccess = await get("/api/admin/access");
  assert.deepEqual(await anonymousAccess.json(), { enabled: false });
  assert.equal((await get("/admin")).status, 401);
  assert.equal((await get("/api/admin/support-inbox")).status, 401);
  const cookie = await signUp("not-an-admin");
  const access = await get("/api/admin/access", cookie);
  assert.deepEqual(await access.json(), { enabled: false });
  assert.equal((await get("/admin", cookie)).status, 403);
  assert.equal((await get("/api/admin/users", cookie)).status, 403);
  assert.equal((await get("/api/admin/traffic", cookie)).status, 403);
  assert.equal((await get("/api/admin/support?uid=other", cookie)).status, 403);
  assert.equal((await get("/api/admin/support", cookie)).status, 403);
  assert.equal((await get("/api/admin/support-inbox", cookie)).status, 403);
  assert.equal((await post("/api/admin/support-open", { id: "request" }, cookie, { Origin: server.base })).status, 403);
  assert.equal((await post("/api/admin/user", { query: "someone@example.test" }, cookie,
    { Origin: server.base })).status, 403);
  assert.equal((await post("/api/admin/account-status", { uid: "other", disabled: true }, cookie,
    { Origin: "https://other.example" })).status, 403);
  assert.equal((await post("/api/admin/account-status", { uid: "other", disabled: true }, cookie)).status, 403);
});

test("best parlay rejects empty and unsupported selected sports before fetching odds", async () => {
  for (const sports of ["", "invalid", "basketball_nba,invalid"]) {
    const reply = await get(`/api/best-parlay?sport=all&book=fanduel&sports=${encodeURIComponent(sports)}`);
    assert.equal(reply.status, 400);
    assert.equal((await reply.json()).error, "Select at least one supported sport.");
  }
});

test("the expert review needs an account and checks the picks before fetching odds", async () => {
  const pick = { sport: "basketball_nba", eventId: "0123456789abcdef0123456789abcdef", player: "Role Player", market: "player_points", side: "over", line: 25.5 };
  assert.equal((await post("/api/parlay-review", { book: "draftkings", legs: [pick] })).status, 401);
  const cookie = await signUp("expert-reviewer");
  for (const [body, error] of [
    [{ book: "nowhere", legs: [pick] }, /sportsbook/],
    [{ book: "draftkings", legs: [] }, /^Send 1 to \d+ picks\.$/],
    [{ book: "draftkings", legs: [{ ...pick, side: "sideways" }] }, /can't be reviewed/],
    [{ book: "draftkings", legs: [{ ...pick, market: "player_threes" }] }, /doesn't cover these markets/]
  ]) {
    const reply = await post("/api/parlay-review", body, cookie);
    assert.equal(reply.status, 400, JSON.stringify(body));
    assert.match((await reply.json()).error, error);
  }
});

test("unknown addresses get the branded 404 page; API paths answer in JSON", async () => {
  let reply = await get("/no-such-page");
  assert.equal(reply.status, 404);
  assert.match(reply.headers.get("content-type"), /^text\/html/);
  assert.equal(reply.headers.get("cache-control"), "no-store");
  assert.match(await reply.text(), /This page isn't on the board/);

  reply = await get("/api/no-such-endpoint");
  assert.equal(reply.status, 401, "guests are asked to sign in before anything else");
  reply = await get("/api/events?sport=bad%2Fkey");
  assert.equal(reply.status, 400, "fixture metadata remains publicly available without a moneyline request");
  reply = await get("/subscribe", undefined, { redirect: "manual" });
  assert.equal(reply.status, 302);
  assert.equal(reply.headers.get("location"), "/login");

  const cookie = await signUp("lost-visitor");
  reply = await get("/api/no-such-endpoint", cookie);
  assert.equal(reply.status, 404);
  assert.deepEqual(await reply.json(), { error: "Not found." });
  reply = await get("/api/odds?sport=basketball_nba", cookie);
  assert.equal(reply.status, 404, "the former H2H odds endpoint is removed");
  reply = await get("/no-such-page", cookie);
  assert.equal(reply.status, 404);
  assert.match(await reply.text(), /This page isn't on the board/);
});

test("chat endpoints require a session, same-origin writes and administrator authorization", async () => {
  assert.equal((await get("/support-chat.js")).status, 200);
  assert.equal((await get("/api/chat")).status, 401);
  assert.equal((await post("/api/chat", { message: "Hello" })).status, 401);
  const cookie = await signUp("chat-fan");
  assert.equal((await post("/api/chat", { message: "Hello" }, cookie)).status, 403);
  assert.equal((await post("/api/chat", { message: "Hello" }, cookie, { Origin: "https://other.example" })).status, 403);
  assert.equal((await post("/api/chat", { message: "Hello" }, cookie, { Origin: server.base })).status, 503);
  assert.equal((await get("/api/admin/chat?uid=someone", cookie)).status, 403);
  assert.equal((await post("/api/admin/chat", { uid: "someone", message: "Hello" }, cookie, { Origin: server.base })).status, 403);
});

test("feedback needs an account and a real message, is escaped, and is rate limited", async () => {
  assert.equal((await post("/api/feedback", { topic: "idea", message: "A guest trying to send this" })).status, 401);
  const cookie = await signUp("feedback-fan");

  let reply = await post("/api/feedback", { topic: "idea", message: "  too short  " }, cookie);
  assert.equal(reply.status, 400);
  assert.match((await reply.json()).error, /few more words/);

  const details = { page: "/#props", screen: "1280x720", theme: "dark", timeZone: "America/New_York" };
  reply = await post("/api/feedback", { topic: "idea", message: "Please add <b>tennis</b> props.", details }, cookie);
  assert.equal(reply.status, 200);
  const sent = await reply.json();
  assert.equal(sent.dryRun, true);
  assert.equal(sent.subject, "WiselyBet feedback: Idea or request");
  assert.match(sent.text, /^Topic: Idea or request$/m);
  assert.match(sent.text, /^From: feedback-fan$/m);
  assert.match(sent.text, /^Screen: 1280x720$/m);
  assert.match(sent.text, /^Time zone: America\/New_York$/m);
  assert.ok(sent.text.endsWith("Please add <b>tennis</b> props."));
  assert.ok(sent.html.includes("Please add &lt;b&gt;tennis&lt;/b&gt; props."), "the HTML email escapes the message");
  assert.ok(!sent.html.includes("<b>tennis</b>"));
  assert.equal(sent.replyTo, undefined, "a username is not an email address to reply to");

  reply = await post("/api/feedback", { topic: "not-a-topic", message: "Unknown topics are filed under Other." }, cookie);
  const other = await reply.json();
  assert.equal(other.subject, "WiselyBet feedback: Other");
  assert.doesNotMatch(other.text, /^(Screen|Browser|Page):/m, "device details are only sent when the user opts in");

  for (let count = 3; count <= 5; count += 1) {
    assert.equal((await post("/api/feedback", { topic: "bug", message: `Report number ${count} with details` }, cookie)).status, 200);
  }
  reply = await post("/api/feedback", { topic: "bug", message: "One report too many this hour" }, cookie);
  assert.equal(reply.status, 429);
});

test("client error reports are logged once, without query strings, and need no account", async () => {
  const report = {
    kind: "error",
    message: "Uncaught TypeError: boom is not a function",
    source: `${server.base}/game?token=secret-value`,
    line: 12,
    column: 4,
    stack: "TypeError: boom is not a function\n    at render (https://example.test/app.js?v=private:1:2)",
    page: "/game?id=private"
  };
  assert.equal((await post("/api/client-error", report)).status, 204);
  assert.equal((await post("/api/client-error", report)).status, 204, "repeats are accepted but not logged again");
  await waitFor(() => server.output().includes("Client error:"), "the client error log line", 5000);
  await new Promise(resolve => setTimeout(resolve, 300));

  const lines = server.output().split(/\r?\n/).filter(line => line.includes("Client error:"));
  assert.equal(lines.length, 1);
  const logged = JSON.parse(lines[0].slice(lines[0].indexOf("{")));
  assert.equal(logged.kind, "error");
  assert.equal(logged.message, report.message);
  assert.equal(logged.source, `${server.base}/game`);
  assert.equal(logged.page, "/game");
  assert.equal(logged.line, 12);
  assert.ok(!lines[0].includes("secret-value") && !lines[0].includes("private"), "query strings never reach the log");

  assert.equal((await post("/api/client-error", { message: "x".repeat(5000) })).status, 413);
  assert.equal((await post("/api/client-error", report, undefined, { Origin: "https://elsewhere.example" })).status, 403);
});

test("an active break can be extended but not removed, shortened or set too far ahead", async () => {
  const cookie = await signUp("break-taker");
  const now = Date.now();
  const hour = 3_600_000;
  const breakUntil = async () => JSON.parse((await savedData(cookie))["courtside.break.v1"] || "null")?.until;
  const breakFor = until => JSON.stringify({ until, startedAt: now });

  await save(cookie, { "courtside.break.v1": breakFor(now + hour), "courtside.settings.v1": JSON.stringify({ theme: "dark" }) });
  assert.equal(await breakUntil(), now + hour);
  await save(cookie, { "courtside.break.v1": null, "courtside.settings.v1": JSON.stringify({ theme: "light" }) });
  assert.equal(await breakUntil(), now + hour, "an active break can't be removed");
  assert.equal(JSON.parse((await savedData(cookie))["courtside.settings.v1"]).theme, "light", "other keys in the same save still apply");
  await save(cookie, { "courtside.break.v1": breakFor(now + 60_000) });
  assert.equal(await breakUntil(), now + hour, "or shortened");
  await save(cookie, { "courtside.break.v1": breakFor(now + 40 * 24 * hour) });
  assert.equal(await breakUntil(), now + hour, "or pushed beyond 31 days");
  await save(cookie, { "courtside.break.v1": breakFor(now + 2 * hour) });
  assert.equal(await breakUntil(), now + 2 * hour, "but it can be extended");

  const finished = await signUp("break-finished");
  await save(finished, { "courtside.break.v1": JSON.stringify({ until: now - 1000, startedAt: now - hour }) });
  await save(finished, { "courtside.break.v1": null });
  assert.equal((await savedData(finished))["courtside.break.v1"], undefined, "a finished break can be cleared");
});

test("deleting an account needs DELETE, signs out every session and frees the name", async () => {
  assert.equal((await post("/api/account/delete", { confirm: "DELETE" })).status, 401);
  const first = await signUp("short-lived");
  const second = await logIn("short-lived");
  await save(first, { "courtside.settings.v1": JSON.stringify({ theme: "light" }) });

  assert.equal((await post("/api/account/delete", {}, first)).status, 400);
  assert.equal((await post("/api/account/delete", { confirm: "delete" }, first)).status, 400);
  assert.equal((await get("/api/auth/me", first)).status, 200, "a refused request keeps the account");

  const reply = await post("/api/account/delete", { confirm: "DELETE" }, first);
  assert.equal(reply.status, 200);
  assert.deepEqual(await reply.json(), { ok: true });
  assert.match(reply.headers.get("set-cookie"), /^wb_session=;.*Max-Age=0/);
  for (const cookie of [first, second]) {
    assert.equal((await get("/api/auth/me", cookie)).status, 401);
    assert.equal((await get("/api/user-data", cookie)).status, 401);
    assert.equal((await put("/api/user-data", { data: { "courtside.settings.v1": "{}" } }, cookie)).status, 401);
  }
  assert.equal((await post("/api/auth/login", { username: "short-lived", password })).status, 401);

  const again = await signUp("short-lived");
  const fresh = await (await get("/api/user-data", again)).json();
  assert.deepEqual(fresh.data, {}, "nothing from the deleted account carries over");
  assert.equal(fresh.subscription.status, "trial");
});

test("production adds HSTS, shows SUPPORT_EMAIL and shuts down cleanly on SIGTERM", async () => {
  const production = await startServer({ NODE_ENV: "production", SUPPORT_EMAIL: "help@example.com" });
  try {
    const health = await fetch(`${production.base}/healthz`);
    assert.equal(health.headers.get("strict-transport-security"), "max-age=31536000");
    const terms = await (await fetch(`${production.base}/terms`)).text();
    assert.ok(terms.includes('<a href="mailto:help@example.com">help@example.com</a>'));
  } finally {
    // Windows has no SIGTERM: kill() there ends the process at once, so the graceful path is checked on Linux/macOS.
    if (process.platform !== "win32") {
      // "close" waits for the output streams too, so the shutdown message has arrived.
      const closed = once(production.child, "close");
      production.child.kill("SIGTERM");
      const [code] = await closed;
      assert.equal(code, 0);
      assert.match(production.output(), /SIGTERM received, closing the server\./);
    }
    await production.stop();
  }
});
