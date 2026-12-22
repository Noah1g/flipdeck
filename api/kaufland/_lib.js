// Gemeinsame Helfer fuer die Kaufland-Anbindung.
// Laeuft NUR serverseitig (Vercel Node Functions). Die API-Zugangsdaten des Nutzers
// (Client-Key + Secret-Key aus dem Kaufland-Seller-Portal) liegen pro Nutzer in
// Supabase (Tabelle kaufland_tokens), NIE im Client-Bundle. Dateiname mit "_" ->
// Vercel legt KEINE Route an.
//
// Auth der Kaufland-API: HMAC-SHA256 ueber "METHOD\nURI\nBODY\nTIMESTAMP",
// Schluessel = Secret-Key (als UTF-8-String, NICHT hex-dekodieren). Verifiziert
// gegen den offiziellen Testvektor der Doku.
//
// Supabase-/JWT-Infrastruktur wird aus der eBay-Lib wiederverwendet.

const crypto = require("crypto");
const ebay = require("../ebay/_lib");
const { env, jsonRes, bearer, userFromToken, sbAdmin } = ebay;

const KAUFLAND_API = "https://sellerapi.kaufland.com/v2";
const UA = "Flipdeck (Inhouse_development)";

// --- Request-Signatur (offizieller Algorithmus) ---
function signRequest(method, uri, body, ts, secret) {
  const plain = [String(method).toUpperCase(), uri, body == null ? "" : body, String(ts)].join("\n");
  return crypto.createHmac("sha256", secret).update(plain, "utf8").digest("hex");
}

// Authentifizierter Request an die Kaufland-API. pathWithQuery z. B. "/order-units?limit=1".
async function kauflandFetch(clientKey, secret, method, pathWithQuery, bodyObj) {
  const uri = KAUFLAND_API + pathWithQuery;
  const body = bodyObj != null ? JSON.stringify(bodyObj) : "";
  const ts = Math.floor(Date.now() / 1000);
  const sig = signRequest(method, uri, body, ts, secret);
  const headers = {
    Accept: "application/json",
    "Shop-Client-Key": clientKey,
    "Shop-Timestamp": String(ts),
    "Shop-Signature": sig,
    "User-Agent": UA,
  };
  if (method === "POST" || method === "PATCH") headers["Content-Type"] = "application/json";
  return fetch(uri, { method, headers, body: body || undefined });
}

// --- Zugangsdaten (Supabase: kaufland_tokens) ---
async function saveCreds(uid, row) {
  const body = JSON.stringify([Object.assign({ user_id: uid }, row)]);
  const r = await sbAdmin("kaufland_tokens?on_conflict=user_id", {
    method: "POST",
    headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
    body,
  });
  if (!r.ok) throw new Error("saveCreds " + r.status + " " + (await r.text()).slice(0, 300));
  return true;
}
async function loadCreds(uid) {
  const r = await sbAdmin("kaufland_tokens?user_id=eq." + encodeURIComponent(uid) + "&select=*", { method: "GET" });
  if (!r.ok) return null;
  const arr = await r.json().catch(() => null);
  return arr && arr[0] ? arr[0] : null;
}
async function deleteCreds(uid) {
  const r = await sbAdmin("kaufland_tokens?user_id=eq." + encodeURIComponent(uid), {
    method: "DELETE", headers: { Prefer: "return=minimal" },
  });
  return r.ok;
}

module.exports = {
  KAUFLAND_API, signRequest, kauflandFetch,
  saveCreds, loadCreds, deleteCreds,
  env, jsonRes, bearer, userFromToken,
};
