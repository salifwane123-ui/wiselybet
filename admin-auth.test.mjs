import { test } from "node:test";
import assert from "node:assert/strict";
import { verifyAdminCookie } from "./admin-auth.mjs";

function fixture({ enabled = true, uid = "admin", revoked = false } = {}) {
  const calls = [];
  return {
    calls,
    args: {
      cookie: "session", allowedUids: new Set(["admin"]),
      auth: { async verifySessionCookie(cookie, checkRevoked) {
        calls.push(["verify", cookie, Boolean(checkRevoked)]);
        if (checkRevoked && revoked) throw Object.assign(new Error("revoked"), { code: "auth/session-cookie-revoked" });
        return { uid };
      } },
      db: { collection(name) {
        assert.equal(name, "adminAccess");
        return { doc(id) { return { async get() {
          calls.push(["access", id]);
          return { exists: true, data: () => ({ enabled }) };
        } }; } };
      } }
    }
  };
}

test("admin access requires both allowlist and an exact enabled flag", async () => {
  const yes = fixture();
  assert.equal(await verifyAdminCookie(yes.args), "admin");
  assert.deepEqual(yes.calls, [["verify", "session", false], ["verify", "session", true], ["access", "admin"]]);
  for (const enabled of [false, "true", null]) {
    assert.equal(await verifyAdminCookie(fixture({ enabled }).args), null);
  }
  const other = fixture({ uid: "other" });
  assert.equal(await verifyAdminCookie(other.args), null);
  assert.equal(other.calls.length, 1);
});

test("revoked sessions are rejected and database errors are not mistaken for access denial", async () => {
  assert.equal(await verifyAdminCookie(fixture({ revoked: true }).args), null);
  const broken = fixture();
  broken.args.db.collection = () => { throw new Error("Firestore unavailable"); };
  await assert.rejects(verifyAdminCookie(broken.args), /Firestore unavailable/);
});
