// Gemeinsame Helfer fuer die DHL-Anbindung (DHL Paket DE Versenden API v2).
// Laeuft NUR serverseitig (Vercel Node Functions). Die Zugangsdaten des Nutzers
// (Entwickler-App-Key/-Secret + GKP-Benutzer/-Passwort + Abrechnungsnummer +
// Absenderadresse) liegen pro Nutzer in Supabase (Tabelle dhl_tokens), NIE im
// Client-Bundle. Dateiname mit "_" -> Vercel legt KEINE Route an.
//
// Auth (offiziell, developer.dhl.com): OAuth2 "Resource Owner Password Credentials".
//   POST {host}/parcel/de/account/auth/ropc/v1/token
//     grant_type=password & username=<GKP> & password=<GKP> & client_id=<API-Key> & client_secret=<API-Secret>
//   -> { access_token }  danach:  POST /parcel/de/shipping/v2/orders  mit  Authorization: Bearer <token>
//
// Supabase-/JWT-Infrastruktur wird aus der eBay-Lib wiederverwendet.

const ebay = require("../ebay/_lib");
const { env, jsonRes, bearer, userFromToken, sbAdmin } = ebay;

const HOSTS = { sandbox: "https://api-sandbox.dhl.com", production: "https://api-eu.dhl.com" };
function hostFor(e) { return HOSTS[e === "production" ? "production" : "sandbox"]; }

function readBody(req) {
  return new Promise((resolve) => {
    let d = "";
    req.on("data", (c) => { d += c; if (d.length > 2e6) d = d.slice(0, 2e6); });
    req.on("end", () => { try { resolve(JSON.parse(d || "{}")); } catch (e) { resolve({}); } });
    req.on("error", () => resolve({}));
  });
}

// Access-Token holen (ROPC). Gibt { ok, status, token, body } zurueck.
async function getToken(creds) {
  const host = hostFor(creds.env);
  const form = new URLSearchParams({
    grant_type: "password",
    username: creds.gkp_user,
    password: creds.gkp_password,
    client_id: creds.api_key,
    client_secret: creds.api_secret,
  });
  let r, j = {};
  try {
    r = await fetch(host + "/parcel/de/account/auth/ropc/v1/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: form.toString(),
    });
  } catch (e) { return { ok: false, status: 0, token: null, body: { error: "network", error_description: String((e && e.message) || e) } }; }
  try { j = await r.json(); } catch (e) {}
  return { ok: r.ok, status: r.status, token: (j && j.access_token) || null, body: j };
}

// Sendung/Label erstellen (POST /orders). pathQuery z. B. "docFormat=PDF&includeDocs=include".
async function createOrder(creds, token, orderBody, pathQuery) {
  const host = hostFor(creds.env);
  const q = pathQuery ? ("?" + pathQuery) : "";
  let r, j = {};
  r = await fetch(host + "/parcel/de/shipping/v2/orders" + q, {
    method: "POST",
    headers: {
      Authorization: "Bearer " + token,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify(orderBody),
  });
  try { j = await r.json(); } catch (e) {}
  return { ok: r.ok, status: r.status, body: j };
}

// --- Zugangsdaten (Supabase: dhl_tokens) ---
async function saveCreds(uid, row) {
  const body = JSON.stringify([Object.assign({ user_id: uid }, row)]);
  const r = await sbAdmin("dhl_tokens?on_conflict=user_id", {
    method: "POST",
    headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
    body,
  });
  if (!r.ok) throw new Error("saveCreds " + r.status + " " + (await r.text()).slice(0, 300));
  return true;
}
async function patchCreds(uid, row) {
  try {
    await sbAdmin("dhl_tokens?user_id=eq." + encodeURIComponent(uid), {
      method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify(row),
    });
  } catch (e) {}
}
async function loadCreds(uid) {
  const r = await sbAdmin("dhl_tokens?user_id=eq." + encodeURIComponent(uid) + "&select=*", { method: "GET" });
  if (!r.ok) return null;
  const arr = await r.json().catch(() => null);
  return arr && arr[0] ? arr[0] : null;
}
async function deleteCreds(uid) {
  const r = await sbAdmin("dhl_tokens?user_id=eq." + encodeURIComponent(uid), {
    method: "DELETE", headers: { Prefer: "return=minimal" },
  });
  return r.ok;
}

module.exports = {
  HOSTS, hostFor, readBody, getToken, createOrder,
  saveCreds, patchCreds, loadCreds, deleteCreds,
  env, jsonRes, bearer, userFromToken,
};
