const invalidSessionCodes = new Set([
  "auth/argument-error", "auth/invalid-session-cookie", "auth/session-cookie-expired",
  "auth/session-cookie-revoked", "auth/user-disabled", "auth/user-not-found"
]);

export async function hasAdminAccess(uid, allowedUids, db) {
  if (!uid || !allowedUids.has(uid)) return false;
  const access = await db.collection("adminAccess").doc(uid).get();
  return access.exists && access.data()?.enabled === true;
}

export async function verifyAdminCookie({ cookie, allowedUids, auth, db }) {
  if (!cookie || !allowedUids.size) return null;
  try {
    const decoded = await auth.verifySessionCookie(cookie);
    if (!decoded?.uid || !allowedUids.has(decoded.uid)) return null;
    await auth.verifySessionCookie(cookie, true);
    return await hasAdminAccess(decoded.uid, allowedUids, db) ? decoded.uid : null;
  } catch (error) {
    if (invalidSessionCodes.has(error?.code)) return null;
    throw error;
  }
}
