// Verbindungsstatus fuer den Client: ist eBay verbunden? wann zuletzt synchronisiert?
// ist der Server ueberhaupt konfiguriert? (GET, Authorization: Bearer <supabase-jwt>)

const { env, bearer, userFromToken, loadTokens, jsonRes } = require("./_lib");

module.exports = async (req, res) => {
  const configured = !!(env("EBAY_CLIENT_ID") && env("EBAY_RUNAME") && env("SUPABASE_SERVICE_ROLE_KEY"));
  const user = await userFromToken(bearer(req));
  if (!user) return jsonRes(res, 401, { error: "not_authenticated", configured });

  const row = await loadTokens(user.id);
  return jsonRes(res, 200, {
    configured,
    connected: !!(row && row.refresh_token),
    last_sync: (row && row.last_sync) || null,
    connected_at: (row && row.connected_at) || null,
  });
};
