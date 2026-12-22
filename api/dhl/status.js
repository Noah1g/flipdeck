// DHL-Status: ist der Nutzer verbunden? Gibt keine Secrets zurueck.
// GET (Authorization: Bearer <supabase-jwt>) -> { configured:true, connected, env, ... }

const { userFromToken, bearer, loadCreds, jsonRes } = require("./_lib");

module.exports = async (req, res) => {
  const user = await userFromToken(bearer(req));
  if (!user) return jsonRes(res, 401, { error: "not_authenticated" });
  const c = await loadCreds(user.id);
  if (!c) return jsonRes(res, 200, { configured: true, connected: false });
  return jsonRes(res, 200, {
    configured: true,
    connected: true,
    env: c.env || "sandbox",
    has_sender: !!c.sender,
    sender_name: c.sender && c.sender.name1 ? c.sender.name1 : null,
    billing_tail: (c.billing_number || "").slice(-4),
    print_format: c.print_format || "A4",
    connected_at: c.connected_at || null,
    last_label_at: c.last_label_at || null,
  });
};
