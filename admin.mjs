import { complimentarySubscription, subscriptionDetails } from "./auth.mjs";
import { stripeAccessIsActive } from "./stripe-billing.mjs";

const parlayKey = "courtside.parlays.v1";
const trackerKey = "courtside.trackers.v1";
const activityWindowMs = 5 * 60_000;
const validId = value => typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value);

function activityDetails(data, checkedAt) {
  const lastActiveAt = typeof data.lastActiveAt === "string" ? data.lastActiveAt : "";
  const timestamp = Date.parse(lastActiveAt);
  if (!Number.isFinite(timestamp) || timestamp > checkedAt) return { status: "unknown", lastActiveAt: "", checkedAt };
  return { status: checkedAt - timestamp < activityWindowMs ? "recent" : "not-recent", lastActiveAt, checkedAt };
}

function fail(status, message) {
  const error = new Error(message);
  error.status = status;
  throw error;
}

function text(value, max) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function parseArray(value, label) {
  if (value === undefined) return [];
  let result;
  try { result = JSON.parse(value); } catch { fail(409, `Saved ${label} cannot be read.`); }
  if (!Array.isArray(result)) fail(409, `Saved ${label} cannot be read.`);
  return result;
}

export function createAdminService({ auth, db, invalidateAccountCaches, fetchGame, summarizeTracker, isComplimentary = async () => false,
  prepareStripePlanChange, now = Date.now }) {
  const userRef = uid => db.collection("users").doc(uid);
  const presenceRef = uid => db.collection("presence").doc(uid);
  const auditRef = () => db.collection("adminAudit").doc();
  const noticeCollection = uid => db.collection("adminNotifications").doc(uid).collection("messages");
  const audit = (actor, action, target, detail = {}) => ({ actor, action, target, at: now(), ...detail });
  const requireId = id => { if (!validId(id)) fail(400, "Invalid account ID."); };
  const activeAccount = snapshot => {
    if (snapshot.exists && snapshot.data().deleting === true) fail(409, "Account deletion is in progress.");
  };
  const accountSubscription = (data, checkedAt) => {
    const billing = prepareStripePlanChange && data.stripeBilling;
    if (billing && stripeAccessIsActive(billing.status)) {
      return { status: "active", plan: billing.plan, planUntil: billing.periodEnd, trialEndsAt: 0,
        remainingMs: 0, serverNow: checkedAt, billingStatus: billing.status, billingProvider: "stripe" };
    }
    return subscriptionDetails(data, checkedAt);
  };
  async function getUser(id) {
    try { return await auth.getUser(id); }
    catch (error) {
      if (error?.code === "auth/user-not-found") fail(404, "Account not found.");
      throw error;
    }
  }
  async function record(actor, action, target, detail) {
    await auditRef().set(audit(actor, action, target, detail));
  }
  async function userData(uid) {
    const snapshot = await userRef(uid).get();
    return snapshot.exists ? snapshot.data() : {};
  }
  async function listUsers(actor, pageToken) {
    if (pageToken !== null && (typeof pageToken !== "string" || pageToken.length > 2048)) {
      fail(400, "Invalid account page token.");
    }
    let result;
    try { result = await auth.listUsers(50, pageToken || undefined); }
    catch (error) {
      if (error?.code === "auth/invalid-page-token") fail(400, "Invalid account page token.");
      throw error;
    }
    const refs = result.users.flatMap(user => {
      requireId(user.uid);
      return [userRef(user.uid), presenceRef(user.uid)];
    });
    const snapshots = refs.length ? await db.getAll(...refs, {
      fieldMask: ["plan", "planUntil", "trialStartedAt", "trialEndsAtOverride",
        ...(prepareStripePlanChange ? ["stripeBilling.status", "stripeBilling.plan", "stripeBilling.periodEnd"] : []), "lastActiveAt"]
    }) : [];
    const checkedAt = now();
    const records = new Map(snapshots.map(snapshot => [snapshot.ref.path, snapshot.exists ? snapshot.data() : {}]));
    await record(actor, "account.list", "", { count: result.users.length });
    return {
      users: await Promise.all(result.users.map(async user => {
        const accountData = records.get(userRef(user.uid).path);
        const presence = records.get(presenceRef(user.uid).path);
        if (!accountData || !presence) throw new Error("Customer directory data could not be read.");
        return {
          uid: user.uid, email: user.email || "", disabled: user.disabled === true,
          createdAt: user.metadata?.creationTime || "", lastSignInAt: user.metadata?.lastSignInTime || "",
          subscriptionStatus: (await isComplimentary(user.uid)) ? "active" : accountSubscription(accountData, checkedAt).status,
          activity: activityDetails(presence, checkedAt)
        };
      })),
      nextPageToken: result.pageToken || null
    };
  }
  async function lookup(actor, query) {
    const term = text(query, 254);
    if (!term) fail(400, "Enter an exact email address or account ID.");
    let user;
    try { user = term.includes("@") ? await auth.getUserByEmail(term) : await auth.getUser(term); }
    catch (error) {
      if (error?.code === "auth/user-not-found") fail(404, "Account not found.");
      throw error;
    }
    requireId(user.uid);
    const [data, presence, complimentary] = await Promise.all([userData(user.uid), presenceRef(user.uid).get(), isComplimentary(user.uid)]);
    const checkedAt = now();
    await record(actor, "account.read", user.uid);
    return {
      uid: user.uid, email: user.email || "", disabled: user.disabled === true,
      createdAt: user.metadata?.creationTime || "", lastSignInAt: user.metadata?.lastSignInTime || "",
      subscription: { ...(complimentary ? complimentarySubscription(checkedAt) : accountSubscription(data, checkedAt)), trialStartedAt: data.trialStartedAt || 0,
        trialEndsAtOverride: data.trialEndsAtOverride || 0 },
      activity: activityDetails(presence.exists ? presence.data() : {}, checkedAt)
    };
  }
  async function setDisabled(actor, uid, disabled) {
    requireId(uid);
    if (typeof disabled !== "boolean") fail(400, "Select a valid account status.");
    if (actor === uid && disabled) fail(400, "You cannot disable your own account here.");
    await getUser(uid);
    await record(actor, "account.status.attempt", uid, { disabled });
    await auth.updateUser(uid, { disabled });
    invalidateAccountCaches(uid);
    if (disabled) {
      try { await auth.revokeRefreshTokens(uid); }
      catch (error) {
        console.error("Could not revoke disabled account sessions:", error.message);
        fail(503, "The account was disabled, but session revocation failed. Check Firebase before retrying.");
      }
    }
    try { await record(actor, "account.status.changed", uid, { disabled }); }
    catch (error) {
      console.error("Could not complete admin audit:", error.message);
      fail(503, "The account status changed, but its audit confirmation failed. Check the audit log before retrying.");
    }
    return { ok: true };
  }
  async function setSubscription(actor, uid, mode, plan, until) {
    requireId(uid);
    await getUser(uid);
    const timestamp = Number(until);
    if (!["active", "trial", "expired"].includes(mode) ||
        (mode === "active" && !["monthly", "yearly"].includes(plan)) ||
        (mode !== "expired" && (!Number.isSafeInteger(timestamp) || timestamp <= now() || timestamp > now() + 366 * 86_400_000))) {
      fail(400, "Choose a valid status and an end date within one year.");
    }
    const update = mode === "active"
      ? { plan, planUntil: timestamp, trialEndsAtOverride: 1 }
      : { plan: "", planUntil: 0, trialEndsAtOverride: mode === "trial" ? timestamp : 1 };
    if (prepareStripePlanChange && (await userData(uid)).stripeBilling) await prepareStripePlanChange(uid);
    await db.runTransaction(async transaction => {
      const snapshot = await transaction.get(userRef(uid));
      activeAccount(snapshot);
      const billing = snapshot.exists && snapshot.data().stripeBilling;
      if (prepareStripePlanChange && billing &&
          (billing.checkout || (billing.subscriptionId && !["canceled", "incomplete_expired"].includes(billing.status)))) {
        fail(409, "Cancel the Stripe subscription and resolve any checkout before changing this plan.");
      }
      transaction.set(userRef(uid), update, { merge: true });
      transaction.set(auditRef(), audit(actor, "subscription.changed", uid, { mode, plan: update.plan, until: mode === "expired" ? 0 : timestamp }));
    });
    invalidateAccountCaches(uid);
    return { ok: true };
  }
  async function parlays(actor, uid, timeZone = "UTC") {
    requireId(uid);
    await getUser(uid);
    let formatter;
    try { formatter = new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }); }
    catch (error) {
      if (error instanceof RangeError) fail(400, "Invalid time zone.");
      throw error;
    }
    const data = (await userData(uid)).data || {};
    const saved = parseArray(data[parlayKey], "parlays");
    const trackers = parseArray(data[trackerKey], "picks");
    await record(actor, "parlays.read", uid);
    const result = saved.filter(parlay => parlay && typeof parlay.id === "string").map(parlay => ({
      parlay, picks: trackers.filter(pick => pick?.parlay === parlay.id)
    }));
    if (!fetchGame || !summarizeTracker) return result;
    const groups = new Map();
    for (const { picks } of result) for (const pick of picks) {
      const start = new Date(pick.date);
      if (typeof pick.date !== "string" || !Number.isFinite(start.getTime()) || typeof pick.sport !== "string" ||
          typeof pick.home !== "string" || typeof pick.away !== "string" || !pick.home || !pick.away) continue;
      const parts = Object.fromEntries(formatter.formatToParts(start).map(part => [part.type, part.value]));
      const date = `${parts.year}-${parts.month}-${parts.day}`;
      const key = JSON.stringify([pick.sport, date, pick.home, pick.away]);
      if (!groups.has(key)) groups.set(key, { sport: pick.sport, date, home: pick.home, away: pick.away, picks: [] });
      groups.get(key).picks.push(pick);
    }
    const games = [...groups.values()];
    for (let offset = 0; offset < Math.min(games.length, 40); offset += 5) {
      await Promise.all(games.slice(offset, Math.min(offset + 5, 40)).map(async group => {
        let game;
        try { game = await fetchGame(group.sport, group.date, group.home, group.away); }
        catch (error) {
          console.error("Admin parlay game lookup failed:", error.message);
          for (const pick of group.picks) pick.displayStatus = { state: "unknown", outcome: "unknown", current: null };
          return;
        }
        for (const pick of group.picks) pick.displayStatus = summarizeTracker(pick, game);
      }));
    }
    return result;
  }
  async function sendNotice(actor, uid, message) {
    requireId(uid);
    await getUser(uid);
    const body = text(message, 1000);
    if (!body) fail(400, "Enter a notification message.");
    await db.runTransaction(async transaction => {
      activeAccount(await transaction.get(userRef(uid)));
      transaction.set(noticeCollection(uid).doc(), { kind: "message", text: body, createdAt: now(), dismissed: false });
      transaction.set(auditRef(), audit(actor, "notification.sent", uid));
    });
    return { ok: true };
  }
  async function proposeParlay(actor, uid, body) {
    requireId(uid);
    await getUser(uid);
    const action = body?.action, parlayId = body?.parlayId;
    if (!["rename", "remove-pick", "delete"].includes(action) || typeof parlayId !== "string" || parlayId.length > 128) {
      fail(400, "Choose a valid parlay change.");
    }
    const name = text(body?.name, 40);
    const pickKey = typeof body?.pickKey === "string" ? body.pickKey : "";
    if (action === "rename" && !name) fail(400, "Enter a new parlay name.");
    await db.runTransaction(async transaction => {
      const account = await transaction.get(userRef(uid));
      activeAccount(account);
      const data = account.exists ? account.data().data || {} : {};
      const saved = parseArray(data[parlayKey], "parlays");
      const trackers = parseArray(data[trackerKey], "picks");
      const matching = saved.filter(item => item?.id === parlayId);
      if (matching.length !== 1) fail(409, "That parlay has changed or is no longer available.");
      const parlay = matching[0];
      const picks = trackers.filter(item => item?.parlay === parlayId);
      if (action === "remove-pick" && (pickKey.length > 300 || picks.filter(pick => pick?.key === pickKey).length !== 1 ||
          trackers.filter(pick => pick?.key === pickKey).length !== 1)) {
        fail(409, "That pick has changed or is no longer available.");
      }
      const proposal = { action, parlayId, name, pickKey, snapshot: JSON.stringify({ parlay, picks }) };
      if (Buffer.byteLength(proposal.snapshot, "utf8") > 64_000) fail(413, "This parlay is too large to propose safely.");
      transaction.set(noticeCollection(uid).doc(), {
        kind: "parlay-proposal", text: "Support suggested a change to your parlay. Review it before applying.",
        proposal, createdAt: now(), dismissed: false
      });
      transaction.set(auditRef(), audit(actor, "parlay.proposed", uid, { action, parlayId }));
    });
    return { ok: true };
  }
  async function notices(uid) {
    requireId(uid);
    const snapshot = await noticeCollection(uid).orderBy("createdAt", "desc").limit(50).get();
    return snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() })).filter(item => item.dismissed !== true);
  }
  async function dismissNotice(uid, id) {
    requireId(uid);
    if (!validId(id)) fail(400, "Invalid notification ID.");
    const ref = noticeCollection(uid).doc(id);
    await db.runTransaction(async transaction => {
      const current = await transaction.get(ref);
      if (!current.exists) fail(404, "Notification not found.");
      transaction.delete(ref);
    });
    return { ok: true };
  }
  async function claimProposal(uid, id) {
    requireId(uid);
    if (!validId(id)) fail(400, "Invalid notification ID.");
    const ref = noticeCollection(uid).doc(id);
    return db.runTransaction(async transaction => {
      const current = await transaction.get(ref);
      if (!current.exists || current.data().dismissed || current.data().kind !== "parlay-proposal") {
        fail(409, "This proposal is no longer available.");
      }
      const value = current.data();
      if (!value.acceptedAt) {
        const account = await transaction.get(userRef(uid));
        activeAccount(account);
        const data = account.exists ? account.data().data || {} : {};
        const saved = parseArray(data[parlayKey], "parlays");
        const trackers = parseArray(data[trackerKey], "picks");
        const matches = saved.filter(item => item?.id === value.proposal?.parlayId);
        const picks = trackers.filter(item => item?.parlay === value.proposal?.parlayId);
        if (matches.length !== 1 || JSON.stringify({ parlay: matches[0], picks }) !== value.proposal?.snapshot) {
          fail(409, "Your saved parlay changed since this proposal. Ask support to review it again.");
        }
        transaction.update(ref, { acceptedAt: now() });
        transaction.set(auditRef(), audit(uid, "parlay.approved", uid, { parlayId: value.proposal?.parlayId || "" }));
      }
      return { proposal: value.proposal };
    });
  }
  async function sentNotices(actor, uid) {
    requireId(uid);
    await getUser(uid);
    const result = await notices(uid);
    await record(actor, "notification.list", uid);
    return result;
  }
  async function retractNotice(actor, uid, id) {
    requireId(uid);
    if (!validId(id)) fail(400, "Invalid notification ID.");
    const ref = noticeCollection(uid).doc(id);
    await db.runTransaction(async transaction => {
      const notice = await transaction.get(ref);
      if (!notice.exists || notice.data().dismissed) fail(409, "This notification is no longer active.");
      if (notice.data().acceptedAt) fail(409, "The user has already approved this proposal.");
      transaction.delete(ref);
      transaction.set(auditRef(), audit(actor, "notification.retracted", uid, { notificationId: id }));
    });
    return { ok: true };
  }
  async function support(actor, uid = null, includeId = null) {
    let snapshot;
    if (uid !== null) {
      requireId(uid);
      await getUser(uid);
      if (includeId !== null && !validId(includeId)) fail(400, "Invalid support request ID.");
      snapshot = await db.collection("supportRequests").where("uid", "==", uid).get();
    } else {
      if (includeId !== null) fail(400, "Choose an account for the requested support message.");
      snapshot = await db.collection("supportRequests").orderBy("createdAt", "desc").limit(50).get();
    }
    await record(actor, "support.list", uid || "");
    const requests = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }))
      .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0)).slice(0, 50);
    if (includeId && !requests.some(request => request.id === includeId)) {
      const selected = snapshot.docs.find(doc => doc.id === includeId);
      if (!selected) fail(404, "Support request not found for this account.");
      requests.push({ id: selected.id, ...selected.data() });
    }
    return requests;
  }
  async function supportInbox(actor, filter = "all", page = 1, summaryOnly = false) {
    if (!["all", "unread", "read", "open", "closed"].includes(filter) ||
        !Number.isSafeInteger(page) || page < 1 || typeof summaryOnly !== "boolean") {
      fail(400, "Invalid inbox filter or page.");
    }
    const snapshot = await db.collection("supportRequests").select("createdAt", "status", "adminOpenedAt").get();
    const entries = snapshot.docs.map(doc => ({ id: doc.id, ref: doc.ref, ...doc.data() }))
      .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0) || a.id.localeCompare(b.id));
    const unread = entries.filter(item => !item.adminOpenedAt).length;
    if (summaryOnly) return { unread };
    const filtered = entries.filter(item => filter === "all" ||
      (filter === "unread" ? !item.adminOpenedAt : filter === "read" ? Boolean(item.adminOpenedAt) : item.status === filter));
    const pageSize = 10, pages = Math.max(1, Math.ceil(filtered.length / pageSize));
    const currentPage = Math.min(page, pages);
    const selected = filtered.slice((currentPage - 1) * pageSize, currentPage * pageSize);
    const docs = selected.length ? await db.getAll(...selected.map(item => item.ref)) : [];
    await record(actor, "support.inbox.read", "", { count: docs.length, filter, page: currentPage });
    return { unread, total: filtered.length, page: currentPage, pages,
      requests: docs.filter(doc => doc.exists).map(doc => ({ id: doc.id, ...doc.data() })) };
  }
  async function openSupport(actor, id) {
    if (!validId(id)) fail(400, "Invalid support request ID.");
    await db.runTransaction(async transaction => {
      const ref = db.collection("supportRequests").doc(id);
      const request = await transaction.get(ref);
      if (!request.exists) fail(404, "Support request not found.");
      if (!request.data().adminOpenedAt) {
        transaction.update(ref, { adminOpenedAt: now() });
        transaction.set(auditRef(), audit(actor, "support.opened", request.data().uid, { requestId: id }));
      }
    });
    return { ok: true };
  }
  async function auditLog(actor) {
    const snapshot = await db.collection("adminAudit").orderBy("at", "desc").limit(50).get();
    await record(actor, "audit.read", "");
    return snapshot.docs.map(doc => doc.data());
  }
  async function setSupportStatus(actor, id, status) {
    if (!validId(id) || !["open", "closed"].includes(status)) fail(400, "Invalid support request or status.");
    const ref = db.collection("supportRequests").doc(id);
    await db.runTransaction(async transaction => {
      const request = await transaction.get(ref);
      if (!request.exists) fail(404, "Support request not found.");
      transaction.update(ref, { status, updatedAt: now() });
      transaction.set(auditRef(), audit(actor, "support.status.changed", request.data().uid, { status, requestId: id }));
    });
    return { ok: true };
  }
  async function saveSupport(uid, topic, message) {
    requireId(uid);
    await db.runTransaction(async transaction => {
      activeAccount(await transaction.get(userRef(uid)));
      transaction.set(db.collection("supportRequests").doc(), { uid, topic, message, status: "open", createdAt: now(), updatedAt: now() });
    });
  }
  async function chat(uid) {
    requireId(uid);
    const snapshot = await db.collection("supportChatMessages").where("uid", "==", uid).get();
    return snapshot.docs.map(doc => {
      const { uid: owner, ...message } = doc.data();
      return { id: doc.id, ...message };
    }).sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
  }
  async function sendChat(uid, sender, message, actor = null) {
    requireId(uid);
    if (!["user", "admin"].includes(sender) || typeof message !== "string" ||
        !message.trim() || message.length > 2000) fail(400, "Enter a message of up to 2,000 characters.");
    if (sender === "admin") await getUser(uid);
    const createdAt = now(), body = message.trim();
    await db.runTransaction(async transaction => {
      const account = await transaction.get(userRef(uid));
      if (!account.exists || account.data().deleting === true) fail(409, "Account unavailable.");
      transaction.set(db.collection("supportChatMessages").doc(), { uid, sender, message: body, createdAt });
      if (sender === "user") {
        transaction.set(db.collection("supportRequests").doc(), {
          uid, topic: "Support chat", message: body, status: "open", createdAt, updatedAt: createdAt
        });
      } else {
        transaction.set(auditRef(), audit(actor, "support.chat.reply", uid));
      }
    });
    return { ok: true };
  }
  async function exportAccountData(uid) {
    requireId(uid);
    const [messages, requests, auditEntries, reports, archive, chatMessages] = await Promise.all([
      noticeCollection(uid).get(),
      db.collection("supportRequests").where("uid", "==", uid).get(),
      db.collection("adminAudit").where("target", "==", uid).get(),
      db.collection("pickReports").where("uid", "==", uid).get(),
      db.collection("parlayArchive").where("uid", "==", uid).get(),
      chat(uid)
    ]);
    return {
      notifications: messages.docs.map(doc => ({ id: doc.id, ...doc.data() })),
      supportRequests: requests.docs.map(doc => ({ id: doc.id, ...doc.data() })),
      chatMessages,
      pickReports: reports.docs.map(doc => {
        const { uid: owner, ...report } = doc.data();
        return { id: doc.id, ...report };
      }),
      parlayArchive: archive.docs.map(doc => {
        const { uid: owner, ...entry } = doc.data();
        return { id: doc.id, ...entry };
      }),
      accountActions: auditEntries.docs.map(doc => {
        const { actor, target, ...entry } = doc.data();
        return entry;
      })
    };
  }
  return { listUsers, lookup, setDisabled, setSubscription, parlays, sendNotice, proposeParlay, notices, dismissNotice,
    claimProposal, sentNotices, retractNotice,
    support, supportInbox, openSupport, auditLog, setSupportStatus, saveSupport, chat, sendChat, exportAccountData };
}
