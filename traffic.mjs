import { createHash } from "node:crypto";

const dayMs = 24 * 60 * 60_000;
const retentionDays = 30;
const dailyLimit = 10_000;

export function trafficCountry(header) {
  const code = typeof header === "string" ? header.toUpperCase() : "";
  return /^[A-Z]{2}$/.test(code) && code !== "XX" ? code : "unknown";
}

export function createTrafficService(db, now = () => Date.now()) {
  const days = db.collection("trafficDays");
  const visitors = db.collection("trafficVisitors");

  async function record(id, country) {
    if (typeof id !== "string" || !/^[a-f0-9]{32}$/.test(id)) {
      const error = new Error("Invalid visitor identifier.");
      error.status = 400;
      throw error;
    }
    const time = now();
    const day = new Date(time).toISOString().slice(0, 10);
    const dayRef = days.doc(day);
    const hash = createHash("sha256").update(`${day}:${id}`).digest("hex");
    const visitorRef = visitors.doc(`${day}-${hash}`);
    const expiresAt = new Date(Date.parse(`${day}T00:00:00.000Z`) + retentionDays * dayMs);
    const code = trafficCountry(country);
    await db.runTransaction(async tx => {
      const [summary, visitor] = await Promise.all([tx.get(dayRef), tx.get(visitorRef)]);
      const data = summary.exists ? summary.data() : { views: 0, unique: 0, countries: {} };
      if (data.views >= dailyLimit) {
        const error = new Error("Traffic collection is temporarily at capacity.");
        error.status = 429;
        throw error;
      }
      const countries = { ...data.countries };
      if (!visitor.exists) countries[code] = (countries[code] || 0) + 1;
      tx.set(dayRef, { day, views: data.views + 1, unique: data.unique + (visitor.exists ? 0 : 1), countries, expiresAt });
      if (!visitor.exists) tx.set(visitorRef, { expiresAt });
    });
  }

  async function summary() {
    const today = Date.parse(`${new Date(now()).toISOString().slice(0, 10)}T00:00:00.000Z`);
    const refs = Array.from({ length: 7 }, (_, index) => days.doc(new Date(today - index * dayMs).toISOString().slice(0, 10)));
    const snapshots = await db.getAll(...refs);
    return {
      days: snapshots.map((snapshot, index) => {
        const data = snapshot.exists ? snapshot.data() : null;
        return { day: refs[index].id, views: data?.views || 0, unique: data?.unique || 0, countries: data?.countries || {} };
      })
    };
  }

  async function prune() {
    for (const collection of [visitors, days]) {
      for (let i = 0; i < 10; i += 1) {
        const expired = await collection.where("expiresAt", "<=", new Date(now())).limit(400).get();
        if (expired.empty) break;
        const batch = db.batch();
        for (const doc of expired.docs) batch.delete(doc.ref);
        await batch.commit();
        if (expired.docs.length < 400) break;
      }
    }
  }
  return { record, summary, prune };
}
