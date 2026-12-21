// Trennt die eBay-Verbindung des Nutzers: loescht den gespeicherten Refresh-Token.
// (POST, Authorization: Bearer <supabase-jwt>)

const { bearer, userFromToken, deleteTokens, jsonRes } = require("./_lib");

module.exports = async (req, res) => {
  const user = await userFromToken(bearer(req));
  if (!user) return jsonRes(res, 401, { error: "not_authenticated" });
  try { await deleteTokens(user.id); } catch (e) {}
  return jsonRes(res, 200, { ok: true });
};
