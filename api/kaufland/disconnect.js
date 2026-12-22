// Kaufland trennen: gespeicherte Zugangsdaten des Nutzers loeschen.
// POST (Authorization: Bearer <supabase-jwt>)  -> { ok:true }

const { userFromToken, bearer, deleteCreds, jsonRes } = require("./_lib");

module.exports = async (req, res) => {
  const user = await userFromToken(bearer(req));
  if (!user) return jsonRes(res, 401, { error: "not_authenticated" });
  try { await deleteCreds(user.id); } catch (e) {}
  return jsonRes(res, 200, { ok: true });
};
