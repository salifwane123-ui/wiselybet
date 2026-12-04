import { createHash } from "node:crypto";

const archiveLimit = 1000;

function problem(status, message) {
  return Object.assign(new Error(message), { status });
}

function savedArray(raw, label) {
  if (raw === undefined || raw === null) return [];
  let value;
  try { value = JSON.parse(raw); } catch { throw problem(400, `Saved ${label} could not be read for the archive.`); }
  if (!Array.isArray(value)) throw problem(400, `Saved ${label} is not a list.`);
  return value;
}

function selectionText(value) {
  return typeof value === "string" && value.length <= 500 ? value : null;
}

export function archiveSnapshots(data) {
  const parlays = savedArray(data["courtside.parlays.v1"], "parlays");
  const trackers = savedArray(data["courtside.trackers.v1"], "trackers");
  const snapshots = [];
  function selection(item) {
    return {
      name: selectionText(item.name), sport: selectionText(item.sport),
      eventId: selectionText(item.eventId), stat: selectionText(item.stat),
      target: (typeof item.target === "number" || (typeof item.target === "string" && item.target.trim())) && Number.isFinite(Number(item.target)) ? Number(item.target) : null,
      side: item.side === "under" ? "under" : "over",
      gameDate: selectionText(item.date)
    };
  }
  const groupedIds = new Set();
  for (const parlay of parlays) {
    if (!parlay || typeof parlay.id !== "string" || !parlay.id || parlay.id.length > 500) {
      throw problem(400, "A saved parlay has an invalid identifier.");
    }
    groupedIds.add(parlay.id);
    const legs = trackers.filter(item => item && !item.demo && item.parlay === parlay.id)
      .map(selection).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
    if (legs.length) snapshots.push({ parlayId: parlay.id, legs });
  }
  for (const item of trackers) {
    if (item && !item.demo && !groupedIds.has(item.parlay)) snapshots.push({ parlayId: null, legs: [selection(item)] });
  }
  if (snapshots.length > 400) throw problem(413, "Too many tracked parlays and singles to archive in one update.");
  return snapshots;
}

export async function archiveSelections(db, transaction, uid, data, count) {
  const snapshots = archiveSnapshots(data);
  const entriesById = new Map();
  for (const snapshot of snapshots) {
    const hash = createHash("sha256").update(JSON.stringify([uid, snapshot])).digest("hex");
    entriesById.set(hash, { snapshot, ref: db.collection("parlayArchive").doc(hash) });
  }
  const entries = [...entriesById.values()];
  const existing = await Promise.all(entries.map(entry => transaction.get(entry.ref)));
  const additions = entries.filter((entry, index) => !existing[index].exists);
  if (count + additions.length > archiveLimit) {
    throw problem(409, "Your automatic archive is full. Stop and delete it in Settings before saving more changes.");
  }
  const observedAt = new Date().toISOString();
  for (const entry of additions) {
    transaction.set(entry.ref, { uid, ...entry.snapshot, firstObservedAt: observedAt, source: "tracked-selection" });
  }
  return count + additions.length;
}

export function createParlayArchive(db) {
  const collection = db.collection("parlayArchive");
  const accountRef = uid => db.collection("users").doc(uid);
  async function enable(uid) {
    const ref = accountRef(uid);
    await db.runTransaction(async transaction => {
      const account = await transaction.get(ref);
      if (!account.exists) throw problem(409, "Save a tracked parlay and wait for account sync before enabling the archive.");
      if (account.data().deleting || account.data().parlayArchiveDeleting) {
        throw problem(409, "Account or archive deletion is in progress.");
      }
      const data = account.data();
      const count = await archiveSelections(db, transaction, uid, data.data || {}, data.parlayArchiveCount || 0);
      transaction.set(ref, { parlayArchiveEnabled: true, parlayArchiveCount: count }, { merge: true });
    });
  }
  async function list(uid) {
    const account = await accountRef(uid).get();
    if (account.exists && account.data().deleting) throw problem(409, "Account unavailable.");
    const result = await collection.where("uid", "==", uid).get();
    return {
      enabled: account.exists && account.data().parlayArchiveEnabled === true,
      deleting: account.exists && account.data().parlayArchiveDeleting === true,
      entries: result.docs.map(doc => {
        const { uid: owner, ...entry } = doc.data();
        return { id: doc.id, ...entry };
      })
    };
  }
  async function disableAndDelete(uid) {
    const ref = accountRef(uid);
    await db.runTransaction(async transaction => {
      const account = await transaction.get(ref);
      if (!account.exists || account.data().deleting) throw problem(409, "Account unavailable.");
      transaction.set(ref, { parlayArchiveEnabled: false, parlayArchiveDeleting: true }, { merge: true });
    });
    for (;;) {
      const done = await db.runTransaction(async transaction => {
        const account = await transaction.get(ref);
        if (!account.exists || account.data().deleting) throw problem(409, "Account deletion is in progress.");
        if (!account.data().parlayArchiveDeleting) return true;
        const result = await transaction.get(collection.where("uid", "==", uid).limit(400));
        if (result.empty) {
          transaction.set(ref, { parlayArchiveDeleting: false, parlayArchiveCount: 0 }, { merge: true });
          return true;
        }
        for (const doc of result.docs) transaction.delete(doc.ref);
        return false;
      });
      if (done) break;
    }
  }
  return { enable, list, disableAndDelete };
}
