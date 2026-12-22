// DHL verbinden: Nutzer schickt Entwickler-App-Key/-Secret + GKP-Benutzer/-Passwort
// + Abrechnungsnummer + Absenderadresse. Wir holen testweise EINEN Access-Token
// (prueft App- und GKP-Zugangsdaten) und speichern dann serverseitig (Supabase).
//
// POST (Authorization: Bearer <supabase-jwt>)
//   Body: { env, api_key, api_secret, gkp_user, gkp_password, billing_number, print_format, sender:{...} }
//   -> { ok:true, connected:true, env }  |  { error: ... }

const { userFromToken, bearer, readBody, getToken, saveCreds, jsonRes } = require("./_lib");

module.exports = async (req, res) => {
  if (req.method !== "POST") return jsonRes(res, 405, { error: "method_not_allowed" });
  const user = await userFromToken(bearer(req));
  if (!user) return jsonRes(res, 401, { error: "not_authenticated" });

  const b = await readBody(req);
  const env = b.env === "production" ? "production" : "sandbox";
  const api_key = String((b && b.api_key) || "").trim();
  const api_secret = String((b && b.api_secret) || "").trim();
  const gkp_user = String((b && b.gkp_user) || "").trim();
  const gkp_password = String((b && b.gkp_password) || "");
  const billing_number = String((b && b.billing_number) || "").trim();
  const print_format = (String((b && b.print_format) || "A4").trim()) || "A4";
  const s = b && b.sender && typeof b.sender === "object" ? b.sender : null;

  if (!api_key || !api_secret || !gkp_user || !gkp_password) return jsonRes(res, 400, { error: "missing_fields" });
  if (!/^\w{14}$/.test(billing_number)) return jsonRes(res, 400, { error: "bad_billing_number" });
  if (!s || !s.name1 || !s.addressStreet || !s.postalCode || !s.city) return jsonRes(res, 400, { error: "bad_sender" });

  // Testaufruf: Access-Token holen. Scheitert -> App- oder GKP-Zugangsdaten falsch.
  let t;
  try { t = await getToken({ env, gkp_user, gkp_password, api_key, api_secret }); }
  catch (e) { return jsonRes(res, 502, { error: "dhl_unreachable", detail: String((e && e.message) || e) }); }

  if (!t.token) {
    const detail = (t.body && (t.body.error_description || t.body.error || t.body.message)) || ("HTTP " + t.status);
    const reason = t.status === 401 || t.status === 400 ? "auth_failed" : (t.status === 0 ? "dhl_unreachable" : "token_failed");
    return jsonRes(res, reason === "auth_failed" ? 401 : 502, { error: reason, status: t.status, detail: String(detail).slice(0, 220) });
  }

  try {
    await saveCreds(user.id, {
      env, api_key, api_secret, gkp_user, gkp_password, billing_number, print_format,
      sender: {
        name1: String(s.name1).slice(0, 50),
        addressStreet: String(s.addressStreet).slice(0, 50),
        postalCode: String(s.postalCode).slice(0, 10),
        city: String(s.city).slice(0, 40),
        country: "DEU",
        email: s.email ? String(s.email).slice(0, 80) : null,
      },
      connected_at: new Date().toISOString(),
    });
  } catch (e) {
    return jsonRes(res, 500, { error: "save_failed", detail: String((e && e.message) || e) });
  }
  return jsonRes(res, 200, { ok: true, connected: true, env });
};
