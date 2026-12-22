// Kaufland verbinden: Nutzer schickt Client-Key + Secret-Key (aus dem Seller-Portal).
// Wir testen die Schluessel mit EINEM echten API-Aufruf und speichern sie dann
// serverseitig (Supabase). Kein OAuth noetig.
//
// POST (Authorization: Bearer <supabase-jwt>)  Body: { client_key, secret_key }
//   -> { ok:true, connected:true }  |  { error: ... }

const { userFromToken, bearer, kauflandFetch, saveCreds, jsonRes } = require("./_lib");

function readBody(req) {
  return new Promise((resolve) => {
    let d = "";
    req.on("data", (c) => { d += c; if (d.length > 1e6) d = d.slice(0, 1e6); });
    req.on("end", () => { try { resolve(JSON.parse(d || "{}")); } catch (e) { resolve({}); } });
    req.on("error", () => resolve({}));
  });
}

module.exports = async (req, res) => {
  if (req.method !== "POST") return jsonRes(res, 405, { error: "method_not_allowed" });
  const user = await userFromToken(bearer(req));
  if (!user) return jsonRes(res, 401, { error: "not_authenticated" });

  const b = await readBody(req);
  const clientKey = String((b && b.client_key) || "").trim();
  const secret = String((b && b.secret_key) || "").trim();
  if (clientKey.length < 16 || secret.length < 32) return jsonRes(res, 400, { error: "invalid_keys" });

  // Testaufruf: ein Order-Unit abrufen. 401/403 => Schluessel falsch.
  let r;
  try { r = await kauflandFetch(clientKey, secret, "GET", "/order-units?limit=1"); }
  catch (e) { return jsonRes(res, 502, { error: "kaufland_unreachable", detail: String((e && e.message) || e) }); }

  // 401 = Signatur/Schluessel falsch. 403 = Schluessel ok, aber Zugriff (noch) nicht erlaubt
  // (haeufig: Shop-Onboarding nicht abgeschlossen). Beides mit Kauflands eigener Meldung zurueckgeben.
  if (r.status === 401) {
    const t = (await r.text()).slice(0, 400);
    return jsonRes(res, 401, { error: "auth_failed", status: 401, detail: t });
  }
  if (r.status === 403) {
    const t = (await r.text()).slice(0, 400);
    return jsonRes(res, 403, { error: "forbidden", status: 403, detail: t });
  }
  if (!r.ok) {
    const t = (await r.text()).slice(0, 400);
    return jsonRes(res, 502, { error: "kaufland_api", status: r.status, detail: t });
  }

  try {
    await saveCreds(user.id, {
      client_key: clientKey,
      secret_key: secret,
      connected_at: new Date().toISOString(),
    });
  } catch (e) {
    return jsonRes(res, 500, { error: "save_failed", detail: String((e && e.message) || e) });
  }
  return jsonRes(res, 200, { ok: true, connected: true });
};
