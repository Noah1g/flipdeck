// Gemeinsame Helfer fuer die eBay-Anbindung (Spur B, Phase 1).
// Laeuft NUR serverseitig (Vercel Node Functions). Secrets kommen aus Vercel-Env,
// nie aus dem Client-Bundle. Dateiname mit "_" -> Vercel legt KEINE Route an.
//
// Env-Variablen (vom Nutzer in Vercel gesetzt):
//   EBAY_CLIENT_ID            App-ID / Client-ID (Production)
//   EBAY_CLIENT_SECRET        Cert-ID / Client-Secret (Production)
//   EBAY_RUNAME               RuName (Redirect-URL-Name aus dem eBay-Portal)
//   EBAY_VERIFICATION_TOKEN   32-80 Zeichen [A-Za-z0-9_-], fuer den Deletion-Endpoint
//   EBAY_STATE_SECRET         Zufalls-String, signiert den OAuth-state (sonst Fallback)
//   SUPABASE_SERVICE_ROLE_KEY Service-Role-Key (umgeht RLS fuer ebay_tokens)
//   APP_BASE_URL              optional, Default https://getflipdeck.vercel.app
//   SUPABASE_URL              optional, Default auf das bekannte Projekt
//   SUPABASE_ANON_KEY         optional, Default auf den (oeffentlichen) anon-Key

const crypto = require("crypto");

const DEFAULT_BASE = "https://getflipdeck.vercel.app";
const DEFAULT_SB_URL = "https://xkfotgarjhoxarjlohaj.supabase.co";
// oeffentlicher anon-Key (steht ohnehin im Client-Bundle) — nur zum Verifizieren von User-JWTs
const DEFAULT_SB_ANON = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InhrZm90Z2FyamhveGFyamxvaGFqIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODIxODI5NjgsImV4cCI6MjA5Nzc1ODk2OH0.nVl5j4LI4GmIDFDGvZJVMcT3CKFc-DMEpWWFjmsjHsM";

const EBAY = {
  AUTHORIZE: "https://auth.ebay.com/oauth2/authorize",
  TOKEN: "https://api.ebay.com/identity/v1/oauth2/token",
  API: "https://api.ebay.com",
};
// sell.fulfillment (Schreib-Scope, enthaelt auch Lesen) -> Verkaeufe lesen UND
// Sendungen zurueckmelden (createShippingFulfillment). Finances-Scope folgt in Phase 1b.
// ACHTUNG: Scope-Wechsel -> bestehende Verbindungen muessen eBay NEU verbinden.
const SCOPES = [
  "https://api.ebay.com/oauth/api_scope",
  "https://api.ebay.com/oauth/api_scope/sell.fulfillment",
];

function env(name) { const v = process.env[name]; return v && String(v).trim() ? String(v).trim() : null; }
function baseUrl() { return env("APP_BASE_URL") || DEFAULT_BASE; }
function sbUrl() { return env("SUPABASE_URL") || DEFAULT_SB_URL; }
function sbAnon() { return env("SUPABASE_ANON_KEY") || DEFAULT_SB_ANON; }
function serviceKey() { return env("SUPABASE_SERVICE_ROLE_KEY"); }

function basicAuth() {
  const id = env("EBAY_CLIENT_ID"), sec = env("EBAY_CLIENT_SECRET");
  return "Basic " + Buffer.from((id || "") + ":" + (sec || "")).toString("base64");
}
function jsonRes(res, code, obj) {
  res.statusCode = code;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(obj));
}
function bearer(req) {
  const h = req.headers["authorization"] || req.headers["Authorization"] || "";
  const m = /^Bearer\s+(.+)$/i.exec(h);
  return m ? m[1] : null;
}

// ---- OAuth-state: HMAC-signiert, kein DB-Nonce noetig ----
function stateSecret() { return env("EBAY_STATE_SECRET") || serviceKey() || "flipdeck-state-fallback"; }
function signState(uid) {
  const payload = Buffer.from(JSON.stringify({ u: uid, t: Date.now() })).toString("base64url");
  const sig = crypto.createHmac("sha256", stateSecret()).update(payload).digest("base64url");
  return payload + "." + sig;
}
function verifyState(state, maxAgeMs) {
  try {
    if (!state || typeof state !== "string" || state.indexOf(".") < 0) return null;
    const i = state.indexOf(".");
    const payload = state.slice(0, i), sig = state.slice(i + 1);
    const exp = crypto.createHmac("sha256", stateSecret()).update(payload).digest("base64url");
    const a = Buffer.from(sig), b = Buffer.from(exp);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    const obj = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    if (maxAgeMs && Date.now() - obj.t > maxAgeMs) return null;
    return obj.u || null;
  } catch (e) { return null; }
}

// ---- Supabase (service role) -> Tabelle ebay_tokens ----
async function sbAdmin(pathAndQuery, opts) {
  opts = opts || {};
  const headers = Object.assign({
    apikey: serviceKey(),
    Authorization: "Bearer " + serviceKey(),
    "Content-Type": "application/json",
  }, opts.headers || {});
  return fetch(sbUrl() + "/rest/v1/" + pathAndQuery, Object.assign({}, opts, { headers }));
}
async function saveTokens(uid, row) {
  const body = JSON.stringify([Object.assign({ user_id: uid }, row)]);
  const r = await sbAdmin("ebay_tokens?on_conflict=user_id", {
    method: "POST",
    headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
    body,
  });
  if (!r.ok) throw new Error("saveTokens " + r.status + " " + (await r.text()).slice(0, 300));
  return true;
}
async function loadTokens(uid) {
  const r = await sbAdmin("ebay_tokens?user_id=eq." + encodeURIComponent(uid) + "&select=*", { method: "GET" });
  if (!r.ok) return null;
  const arr = await r.json().catch(() => null);
  return arr && arr[0] ? arr[0] : null;
}
async function deleteTokens(uid) {
  const r = await sbAdmin("ebay_tokens?user_id=eq." + encodeURIComponent(uid), {
    method: "DELETE", headers: { Prefer: "return=minimal" },
  });
  return r.ok;
}

// ---- Supabase User-JWT verifizieren -> { id, email, ... } ----
async function userFromToken(token) {
  if (!token) return null;
  try {
    const r = await fetch(sbUrl() + "/auth/v1/user", {
      headers: { apikey: sbAnon(), Authorization: "Bearer " + token },
    });
    if (!r.ok) return null;
    const u = await r.json();
    return u && u.id ? u : null;
  } catch (e) { return null; }
}

// ---- Token-Austausch / Refresh ----
async function exchangeCode(code) {
  const body = new URLSearchParams({ grant_type: "authorization_code", code: code, redirect_uri: env("EBAY_RUNAME") || "" });
  const r = await fetch(EBAY.TOKEN, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Authorization: basicAuth() },
    body,
  });
  if (!r.ok) throw new Error("exchange " + r.status + " " + (await r.text()).slice(0, 300));
  return r.json();
}
async function refreshAccess(refreshToken) {
  const body = new URLSearchParams({ grant_type: "refresh_token", refresh_token: refreshToken, scope: SCOPES.join(" ") });
  const r = await fetch(EBAY.TOKEN, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Authorization: basicAuth() },
    body,
  });
  if (!r.ok) throw new Error("refresh " + r.status + " " + (await r.text()).slice(0, 300));
  return r.json();
}

module.exports = {
  EBAY, SCOPES, DEFAULT_BASE,
  env, baseUrl, basicAuth, jsonRes, bearer,
  signState, verifyState,
  sbAdmin, saveTokens, loadTokens, deleteTokens,
  userFromToken, exchangeCode, refreshAccess,
};
