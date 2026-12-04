import { createHash } from "node:crypto";

function invalid(message) {
  const error = new Error(message);
  error.status = 400;
  return error;
}

function text(value, label, max) {
  if (typeof value !== "string" || !value.trim() || value.trim().length > max) {
    throw invalid(`${label} is required and must be at most ${max} characters.`);
  }
  return value.trim();
}

export function validatePickReport(body) {
  if (!body || body.consent !== true) throw invalid("Consent is required to share a report.");
  const pickKey = text(body.pickKey, "Pick identifier", 500);
  const sport = text(body.sport, "Sport", 100);
  const name = text(body.name, "Player or team", 150);
  const stat = text(body.stat, "Stat", 40);
  const gameDate = text(body.gameDate, "Game date", 40);
  if (!Number.isFinite(Date.parse(gameDate))) throw invalid("A valid game date is required.");
  const target = body.target;
  if (typeof target !== "number" || !Number.isFinite(target) || target <= 0 || target > 10000) throw invalid("A valid target is required.");
  if (!["over", "under"].includes(body.side)) throw invalid("A valid pick side is required.");
  if (!["hit", "miss", "void", "unknown"].includes(body.outcome)) throw invalid("A valid outcome is required.");
  const observedValue = body.observedValue;
  if (observedValue !== null && (typeof observedValue !== "number" || !Number.isFinite(observedValue) || Math.abs(observedValue) > 10000)) {
    throw invalid("The final value must be a number or left blank.");
  }
  const explanation = typeof body.explanation === "string" ? body.explanation.trim() : "";
  if (explanation.length > 500) throw invalid("The explanation must be at most 500 characters.");
  return { pickKey, sport, name, stat, gameDate, target, side: body.side, outcome: body.outcome, observedValue, explanation };
}

export function createPickReports(db) {
  const collection = db.collection("pickReports");
  const idFor = (uid, pickKey) => createHash("sha256").update(JSON.stringify([uid, pickKey])).digest("hex");
  async function save(uid, body) {
    const report = validatePickReport(body);
    const id = idFor(uid, report.pickKey);
    const user = db.collection("users").doc(uid);
    const ref = collection.doc(id);
    const recordedAt = new Date().toISOString();
    await db.runTransaction(async transaction => {
      const snapshot = await transaction.get(user);
      if (!snapshot.exists || snapshot.data().deleting === true) {
        const error = new Error("Account unavailable.");
        error.status = 409;
        throw error;
      }
      const existing = await transaction.get(ref);
      const count = snapshot.data().pickReportCount || 0;
      if (!existing.exists && count >= 1000) {
        const error = new Error("You have reached the 1,000 shared report limit. Delete a report before adding another.");
        error.status = 409;
        throw error;
      }
      if (!existing.exists) transaction.set(user, { pickReportCount: count + 1 }, { merge: true });
      transaction.set(ref, { ...report, uid, source: "user-reported", recordedAt });
    });
    return { id };
  }
  async function list(uid) {
    const result = await collection.where("uid", "==", uid).get();
    return result.docs.map(doc => {
      const { uid: owner, ...report } = doc.data();
      return { id: doc.id, ...report };
    });
  }
  async function remove(uid, id) {
    if (typeof id !== "string" || !/^[a-f0-9]{64}$/.test(id)) throw invalid("Invalid report identifier.");
    const ref = collection.doc(id);
    const user = db.collection("users").doc(uid);
    await db.runTransaction(async transaction => {
      const snapshot = await transaction.get(ref);
      if (snapshot.exists && snapshot.data().uid === uid) {
        const account = await transaction.get(user);
        if (!account.exists || account.data().deleting === true) {
          const error = new Error("Account unavailable.");
          error.status = 409;
          throw error;
        }
        transaction.set(user, { pickReportCount: Math.max(0, (account.data().pickReportCount || 0) - 1) }, { merge: true });
        transaction.delete(ref);
      }
    });
  }
  return { save, list, remove };
}
