// Status der Kaufland-Anbindung fuer den eingeloggten Nutzer.
// GET (Authorization: Bearer <supabase-jwt>)
//   -> { configured:true, connected, last_sync, connected_at }
// "configured" ist bei Kaufland immer true (keine App-weite Konfiguration noetig —
// die Zugangsdaten gehoeren dem Nutzer).

const { userFromToken, bearer, loadCreds, jsonRes } = require("./_lib");

module.exports = async (req, res) => {
  const user = await userFromToken(bearer(req));
  if (!user) return jsonRes(res, 401, { error: "not_authenticated" });

  let row = null;
  try { row = await loadCreds(user.id); } catch (e) {}
  const connected = !!(row && row.client_key && row.secret_key);
  return jsonRes(res, 200, {
    configured: true,
    connected,
    last_sync: (row && row.last_sync) || null,
    connected_at: (row && row.connected_at) || null,
  });
};
