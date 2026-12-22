// Kaufland-Anbindung — EINE Serverless-Function fuer alle Aktionen (Vercel Hobby
// erlaubt max. 12 Functions pro Deployment, darum gebuendelt statt pro Endpoint).
// Dispatch ueber ?action=status|connect|sync|disconnect.
//
//   GET  /api/kaufland?action=status
//   POST /api/kaufland?action=connect       Body { client_key, secret_key }
//   GET  /api/kaufland?action=sync[&days=n|&since=ISO]
//   POST /api/kaufland?action=disconnect
//
// Auth der Kaufland-API: HMAC-SHA256 ueber "METHOD\nURI\nBODY\nTIMESTAMP",
// Schluessel = Secret-Key (UTF-8-String, NICHT hex-dekodieren). Gegen den offiziellen
// Testvektor verifiziert. Supabase-/JWT-Infra aus der eBay-Lib wiederverwendet.

const crypto = require("crypto");
const { jsonRes, bearer, userFromToken, sbAdmin } = require("./ebay/_lib");

const KAUFLAND_API = "https://sellerapi.kaufland.com/v2";
const UA = "Flipdeck (Inhouse_development)";

function signRequest(method, uri, body, ts, secret) {
  const plain = [String(method).toUpperCase(), uri, body == null ? "" : body, String(ts)].join("\n");
  return crypto.createHmac("sha256", secret).update(plain, "utf8").digest("hex");
}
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
async function saveCreds(uid, row) {
  const body = JSON.stringify([Object.assign({ user_id: uid }, row)]);
  const r = await sbAdmin("kaufland_tokens?on_conflict=user_id", {
    method: "POST", headers: { Prefer: "resolution=merge-duplicates,return=minimal" }, body,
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
  const r = await sbAdmin("kaufland_tokens?user_id=eq." + encodeURIComponent(uid), { method: "DELETE", headers: { Prefer: "return=minimal" } });
  return r.ok;
}
function readBody(req) {
  return new Promise((resolve) => {
    let d = "";
    req.on("data", (c) => { d += c; if (d.length > 1e6) d = d.slice(0, 1e6); });
    req.on("end", () => { try { resolve(JSON.parse(d || "{}")); } catch (e) { resolve({}); } });
    req.on("error", () => resolve({}));
  });
}
function cents(n) { const v = parseFloat(n); return isFinite(v) ? v / 100 : 0; }
function parseTs(s) { return Date.parse(String(s || "").replace(" ", "T")); }
function firstEan(eans) {
  if (!eans) return "";
  if (typeof eans === "string") return eans;
  try { const v = Object.values(eans); return v && v.length ? String(v[0]) : ""; } catch (e) { return ""; }
}

async function handleConnect(req, res, user) {
  if (req.method !== "POST") return jsonRes(res, 405, { error: "method_not_allowed" });
  const b = await readBody(req);
  const clientKey = String((b && b.client_key) || "").trim();
  const secret = String((b && b.secret_key) || "").trim();
  if (clientKey.length < 16 || secret.length < 32) return jsonRes(res, 400, { error: "invalid_keys" });
  let r;
  try { r = await kauflandFetch(clientKey, secret, "GET", "/order-units?limit=1"); }
  catch (e) { return jsonRes(res, 502, { error: "kaufland_unreachable", detail: String((e && e.message) || e) }); }
  if (r.status === 401) { const t = (await r.text()).slice(0, 400); return jsonRes(res, 401, { error: "auth_failed", status: 401, detail: t }); }
  if (r.status === 403) { const t = (await r.text()).slice(0, 400); return jsonRes(res, 403, { error: "forbidden", status: 403, detail: t }); }
  if (!r.ok) { const t = (await r.text()).slice(0, 400); return jsonRes(res, 502, { error: "kaufland_api", status: r.status, detail: t }); }
  try { await saveCreds(user.id, { client_key: clientKey, secret_key: secret, connected_at: new Date().toISOString() }); }
  catch (e) { return jsonRes(res, 500, { error: "save_failed", detail: String((e && e.message) || e) }); }
  return jsonRes(res, 200, { ok: true, connected: true });
}

async function handleStatus(req, res, user) {
  let row = null;
  try { row = await loadCreds(user.id); } catch (e) {}
  const connected = !!(row && row.client_key && row.secret_key);
  return jsonRes(res, 200, {
    configured: true, connected,
    last_sync: (row && row.last_sync) || null,
    connected_at: (row && row.connected_at) || null,
  });
}

async function handleDisconnect(req, res, user) {
  try { await deleteCreds(user.id); } catch (e) {}
  return jsonRes(res, 200, { ok: true });
}

async function handleSync(req, res, user, params) {
  const row = await loadCreds(user.id);
  if (!row || !row.client_key || !row.secret_key) return jsonRes(res, 409, { error: "not_connected" });
  let since = params.get("since") || null;
  const days = parseInt(params.get("days") || "0", 10) || 0;
  if (!since) {
    if (days > 0) since = new Date(Date.now() - days * 86400000).toISOString();
    else since = row.last_sync || new Date(Date.now() - 90 * 86400000).toISOString();
  }
  const sinceT = parseTs(since);
  const until = new Date().toISOString();
  const units = [];
  let offset = 0; const limit = 100;
  try {
    for (let page = 0; page < 50; page++) {
      const qs = new URLSearchParams();
      qs.set("limit", String(limit)); qs.set("offset", String(offset)); qs.set("sort", "ts_created:desc"); qs.append("embedded[]", "product");
      const r = await kauflandFetch(row.client_key, row.secret_key, "GET", "/order-units?" + qs.toString());
      if (!r.ok) { const txt = (await r.text()).slice(0, 500); return jsonRes(res, 502, { error: "kaufland_api", status: r.status, detail: txt }); }
      const d = await r.json();
      const batch = (d && d.data) || [];
      batch.forEach((u) => units.push(u));
      const total = d && d.pagination && typeof d.pagination.total === "number" ? d.pagination.total : offset + batch.length;
      offset += limit;
      if (batch.length) {
        const oldest = parseTs(batch[batch.length - 1].ts_created_iso);
        if (isFinite(oldest) && isFinite(sinceT) && oldest < sinceT) break;
      }
      if (batch.length === 0 || offset >= total || units.length >= 5000) break;
    }
  } catch (e) { return jsonRes(res, 502, { error: "kaufland_fetch", detail: String((e && e.message) || e) }); }
  const sales = [];
  units.forEach((u) => {
    const t = parseTs(u.ts_created_iso);
    if (isFinite(t) && isFinite(sinceT) && t < sinceT) return;
    const prod = u.product || {};
    const canceled = !!(String(u.status || "").toLowerCase() === "cancelled" || u.cancel_reason);
    sales.push({
      kauflandOrderId: String(u.id_order || ""),
      kauflandUnitId: String(u.id_order_unit || (u.id_order ? u.id_order + "-" + (sales.length) : "")),
      date: u.ts_created_iso ? String(u.ts_created_iso).replace(" ", "T") : null,
      title: prod.title || "", sku: firstEan(prod.eans), qty: 1,
      unitPrice: cents(u.price), buyerShipping: cents(u.shipping_rate),
      image: prod.main_picture || "", currency: "EUR", canceled,
    });
  });
  try { await saveCreds(user.id, { last_sync: until }); } catch (e) {}
  return jsonRes(res, 200, { since, until, units: units.length, count: sales.length, sales });
}

module.exports = async (req, res) => {
  const user = await userFromToken(bearer(req));
  if (!user) return jsonRes(res, 401, { error: "not_authenticated" });
  let params;
  try { params = new URL(req.url, "https://x").searchParams; } catch (e) { params = new URLSearchParams(); }
  const action = params.get("action") || "";
  if (action === "status") return handleStatus(req, res, user);
  if (action === "connect") return handleConnect(req, res, user);
  if (action === "sync") return handleSync(req, res, user, params);
  if (action === "disconnect") return handleDisconnect(req, res, user);
  return jsonRes(res, 404, { error: "unknown_action" });
};
