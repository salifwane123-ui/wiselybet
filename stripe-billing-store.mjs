import { randomBytes } from "node:crypto";

function failure(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

const terminalStatuses = new Set(["canceled", "incomplete_expired"]);
const maxReservationAgeMs = 23 * 60 * 60_000;

export function createStripeBillingStore({ db, now = Date.now, random = () => randomBytes(16).toString("hex") }) {
  const userRef = uid => db.collection("users").doc(uid);
  const referenceRef = reference => db.collection("stripeBillingReferences").doc(reference);

  function account(snapshot, allowDeleting = false) {
    if (!snapshot.exists) throw failure(409, "The account is no longer available.");
    const data = snapshot.data();
    if (data.deleting && !allowDeleting) throw failure(409, "Account deletion is in progress.");
    return data;
  }

  async function reserveCheckout(uid, { plan, priceId, trialEnd }) {
    if (!["monthly", "yearly"].includes(plan) || !/^price_/.test(priceId) ||
        !Number.isSafeInteger(trialEnd) || trialEnd < 0) {
      throw failure(400, "Invalid checkout details.");
    }
    const proposedKey = random();
    const proposedReference = random();
    return db.runTransaction(async tx => {
      const ref = userRef(uid);
      const data = account(await tx.get(ref));
      const protectedUntil = Math.max(Number(data.planUntil) || 0, Number(data.trialEndsAtOverride) || 0);
      if (protectedUntil > now() && trialEnd * 1000 < protectedUntil) {
        throw failure(409, "Account access changed. Refresh your plan and try again.");
      }
      const billing = data.stripeBilling || {};
      if (billing.subscriptionId && !terminalStatuses.has(billing.status)) {
        throw failure(409, "A subscription already exists. Manage it before subscribing again.");
      }
      if (billing.checkout) {
        if (billing.checkout.plan !== plan) throw failure(409, "A different checkout is already in progress.");
        if (!billing.checkout.sessionId && now() - billing.checkout.createdAt >= maxReservationAgeMs) {
          throw failure(409, "The previous checkout needs review before another can be started.");
        }
        return billing.checkout;
      }
      const reference = billing.reference || proposedReference;
      const checkout = {
        key: proposedKey, reference, plan, priceId, trialEnd,
        customerId: billing.customerId || "", createdAt: now(), sessionId: ""
      };
      tx.set(ref, { stripeBilling: { ...billing, reference, checkout } }, { merge: true });
      if (!billing.reference) tx.set(referenceRef(reference), { uid });
      return checkout;
    });
  }

  async function recordCheckout(uid, key, sessionId) {
    if (!key || !/^cs_/.test(sessionId)) throw failure(400, "Invalid checkout session.");
    return db.runTransaction(async tx => {
      const ref = userRef(uid);
      const data = account(await tx.get(ref), true);
      const billing = data.stripeBilling || {};
      if (billing.checkout?.key !== key) throw failure(409, "Checkout reservation changed.");
      if (billing.checkout.sessionId && billing.checkout.sessionId !== sessionId) {
        throw failure(409, "Conflicting checkout sessions require review.");
      }
      tx.set(ref, { stripeBilling: { ...billing, checkout: { ...billing.checkout, sessionId } } }, { merge: true });
      return { deleting: Boolean(data.deleting) };
    });
  }

  async function clearCheckout(uid, key) {
    return db.runTransaction(async tx => {
      const ref = userRef(uid);
      const data = account(await tx.get(ref), true);
      const billing = data.stripeBilling || {};
      if (billing.checkout?.key !== key) throw failure(409, "Checkout reservation changed.");
      tx.set(ref, { stripeBilling: { ...billing, checkout: null } }, { merge: true });
    });
  }

  async function beginReconcile(uid, reference) {
    return db.runTransaction(async tx => {
      const ref = userRef(uid);
      const data = account(await tx.get(ref), true);
      const billing = data.stripeBilling || {};
      if (!reference || billing.reference !== reference) throw failure(409, "Subscription ownership does not match.");
      const generation = (billing.reconcileGeneration || 0) + 1;
      tx.set(ref, { stripeBilling: { ...billing, reconcileGeneration: generation } }, { merge: true });
      return { generation, subscriptionId: billing.subscriptionId || "" };
    });
  }

  async function finishReconcile(uid, reference, reconciliation, subscription) {
    return db.runTransaction(async tx => {
      const ref = userRef(uid);
      const data = account(await tx.get(ref), true);
      const billing = data.stripeBilling || {};
      if (!reference || billing.reference !== reference) throw failure(409, "Subscription ownership does not match.");
      const { generation, subscriptionId } = reconciliation;
      if (generation <= (billing.appliedGeneration || 0)) return false;
      if (generation > (billing.reconcileGeneration || 0)) throw failure(409, "Invalid reconciliation generation.");
      if (billing.subscriptionId && billing.subscriptionId !== subscription.id &&
          billing.subscriptionId !== subscriptionId) return false;
      if (billing.subscriptionId && billing.subscriptionId !== subscription.id && !terminalStatuses.has(billing.status)) {
        throw failure(409, "Conflicting subscriptions require review.");
      }
      tx.set(ref, { stripeBilling: {
        ...billing, subscriptionId: subscription.id, customerId: subscription.customerId,
        status: subscription.status, plan: subscription.plan, periodEnd: subscription.periodEnd,
        cancelAtPeriodEnd: subscription.cancelAtPeriodEnd, checkedAt: now(), appliedGeneration: generation
      } }, { merge: true });
      return true;
    });
  }

  async function markDeleting(uid) {
    return db.runTransaction(async tx => {
      const ref = userRef(uid);
      const snapshot = await tx.get(ref);
      const data = snapshot.exists ? snapshot.data() : {};
      tx.set(ref, { deleting: true }, { merge: true });
      return data.stripeBilling || {};
    });
  }

  async function findUser(reference) {
    if (!/^[a-f0-9]{32}$/.test(reference)) throw failure(400, "Invalid billing reference.");
    const snapshot = await referenceRef(reference).get();
    return snapshot.exists ? snapshot.data().uid : null;
  }

  async function removeReference(reference, uid) {
    if (!/^[a-f0-9]{32}$/.test(reference)) throw failure(400, "Invalid billing reference.");
    await db.runTransaction(async tx => {
      const ref = referenceRef(reference);
      const snapshot = await tx.get(ref);
      if (snapshot.exists && snapshot.data().uid !== uid) throw failure(409, "Billing reference ownership does not match.");
      if (snapshot.exists) tx.delete(ref);
    });
  }

  async function getBilling(uid, allowDeleting = false) {
    return account(await userRef(uid).get(), allowDeleting).stripeBilling || {};
  }

  return { reserveCheckout, recordCheckout, clearCheckout, beginReconcile, finishReconcile, markDeleting, findUser, removeReference, getBilling };
}
