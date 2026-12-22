// DHL trennen: Zugangsdaten des Nutzers loeschen.
// POST (Authorization: Bearer <supabase-jwt>) -> { ok:true }

const { userFromToken, bearer, deleteCreds, jsonRes } = require("./_lib");

module.exports = async (req, res) => {
  if (req.method !== "POST") return jsonRes(res, 405, { error: "method_not_allowed" });
  const user = await userFromToken(bearer(req));
  if (!user) return jsonRes(res, 401, { error: "not_authenticated" });
  await deleteCreds(user.id);
  return jsonRes(res, 200, { ok: true });
};
