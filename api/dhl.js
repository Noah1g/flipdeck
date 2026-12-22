// DHL Paket DE Versenden (API v2) — EINE Serverless-Function fuer alle Aktionen
// (Vercel Hobby: max. 12 Functions/Deployment). Dispatch ueber ?action=.
//
//   GET  /api/dhl?action=status
//   POST /api/dhl?action=connect   Body { env, api_key, api_secret, gkp_user, gkp_password, billing_number, print_format, sender:{...} }
//   POST /api/dhl?action=label     Body { recipient:{...}, weightG?, refNo?, validate? }
//   POST /api/dhl?action=disconnect
//
// Auth (offiziell, developer.dhl.com v2.2.0): OAuth2 "Resource Owner Password
// Credentials" -> POST {host}/parcel/de/account/auth/ropc/v1/token mit
//   grant_type=password & username=<GKP> & password=<GKP> & client_id=<API-Key> & client_secret=<API-Secret>
// -> access_token. Danach POST /parcel/de/shipping/v2/orders mit Authorization: Bearer.
// Secrets liegen pro Nutzer in Supabase (dhl_tokens), nie im Client-Bundle.

const { jsonRes, bearer, userFromToken, sbAdmin, env } = require("./ebay/_lib");

const HOSTS = { sandbox: "https://api-sandbox.dhl.com", production: "https://api-eu.dhl.com" };
function hostFor(e) { return HOSTS[e === "production" ? "production" : "sandbox"]; }

// Die Entwickler-App-Zugangsdaten liegen zentral in Vercel-Env (NICHT pro Nutzer),
// wie bei eBay. Nutzer geben nur ihren GKP-Login + EKP ein. Optionale _PROD-Override
// fuer Produktiv, falls DHL dort andere Keys vergibt.
function appCreds(envMode) {
  const prod = envMode === "production";
  const key = (prod && env("DHL_API_KEY_PROD")) || env("DHL_API_KEY");
  const sec = (prod && env("DHL_API_SECRET_PROD")) || env("DHL_API_SECRET");
  return { key, sec };
}
// Abrechnungsnummer (14) = EKP(10) + Verfahren(2) + Teilnahme(2). Verfahren fuer
// V01PAK (DHL Paket national) = "01".
function billingFor(ekp, teilnahme) { return String(ekp) + "01" + String(teilnahme); }

function readBody(req) {
  return new Promise((resolve) => {
    let d = "";
    req.on("data", (c) => { d += c; if (d.length > 2e6) d = d.slice(0, 2e6); });
    req.on("end", () => { try { resolve(JSON.parse(d || "{}")); } catch (e) { resolve({}); } });
    req.on("error", () => resolve({}));
  });
}

async function getToken(creds) {
  const host = hostFor(creds.env);
  const { key, sec } = appCreds(creds.env);
  if (!key || !sec) return { ok: false, status: 0, token: null, body: { error: "app_not_configured" } };
  const form = new URLSearchParams({
    grant_type: "password",
    username: creds.gkp_user,
    password: creds.gkp_password,
    client_id: key,
    client_secret: sec,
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

async function createOrder(creds, token, orderBody, pathQuery) {
  const host = hostFor(creds.env);
  const q = pathQuery ? ("?" + pathQuery) : "";
  const r = await fetch(host + "/parcel/de/shipping/v2/orders" + q, {
    method: "POST",
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify(orderBody),
  });
  let j = {}; try { j = await r.json(); } catch (e) {}
  return { ok: r.ok, status: r.status, body: j };
}

async function saveCreds(uid, row) {
  const body = JSON.stringify([Object.assign({ user_id: uid }, row)]);
  const r = await sbAdmin("dhl_tokens?on_conflict=user_id", {
    method: "POST", headers: { Prefer: "resolution=merge-duplicates,return=minimal" }, body,
  });
  if (!r.ok) throw new Error("saveCreds " + r.status + " " + (await r.text()).slice(0, 300));
  return true;
}
async function patchCreds(uid, row) {
  try { await sbAdmin("dhl_tokens?user_id=eq." + encodeURIComponent(uid), { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify(row) }); } catch (e) {}
}
async function loadCreds(uid) {
  const r = await sbAdmin("dhl_tokens?user_id=eq." + encodeURIComponent(uid) + "&select=*", { method: "GET" });
  if (!r.ok) return null;
  const arr = await r.json().catch(() => null);
  return arr && arr[0] ? arr[0] : null;
}
async function deleteCreds(uid) {
  const r = await sbAdmin("dhl_tokens?user_id=eq." + encodeURIComponent(uid), { method: "DELETE", headers: { Prefer: "return=minimal" } });
  return r.ok;
}

async function handleConnect(req, res, user) {
  if (req.method !== "POST") return jsonRes(res, 405, { error: "method_not_allowed" });
  const b = await readBody(req);
  const envMode = b.env === "production" ? "production" : "sandbox";
  const gkp_user = String((b && b.gkp_user) || "").trim();
  const gkp_password = String((b && b.gkp_password) || "");
  const ekp = String((b && b.ekp) || "").replace(/\s/g, "");
  const teilnahme = (String((b && b.teilnahme) || "").replace(/\s/g, "").toUpperCase()) || "01";
  const print_format = (String((b && b.print_format) || "A4").trim()) || "A4";
  const s = b && b.sender && typeof b.sender === "object" ? b.sender : null;

  // App-Keys sind serverseitig (Vercel-Env) konfiguriert?
  if (!appCreds(envMode).key || !appCreds(envMode).sec) return jsonRes(res, 500, { error: "app_not_configured" });
  if (!gkp_user || !gkp_password) return jsonRes(res, 400, { error: "missing_fields" });
  if (!/^\d{10}$/.test(ekp)) return jsonRes(res, 400, { error: "bad_ekp" });
  if (!/^[0-9A-Z]{2}$/.test(teilnahme)) return jsonRes(res, 400, { error: "bad_teilnahme" });
  if (!s || !s.name1 || !s.addressStreet || !s.postalCode || !s.city) return jsonRes(res, 400, { error: "bad_sender" });

  const billing_number = billingFor(ekp, teilnahme);

  let t;
  try { t = await getToken({ env: envMode, gkp_user, gkp_password }); }
  catch (e) { return jsonRes(res, 502, { error: "dhl_unreachable", detail: String((e && e.message) || e) }); }
  if (!t.token) {
    if (t.body && t.body.error === "app_not_configured") return jsonRes(res, 500, { error: "app_not_configured" });
    const detail = (t.body && (t.body.error_description || t.body.error || t.body.message)) || ("HTTP " + t.status);
    const reason = t.status === 401 || t.status === 400 ? "auth_failed" : (t.status === 0 ? "dhl_unreachable" : "token_failed");
    return jsonRes(res, reason === "auth_failed" ? 401 : 502, { error: reason, status: t.status, detail: String(detail).slice(0, 220) });
  }
  try {
    await saveCreds(user.id, {
      env: envMode, gkp_user, gkp_password, ekp, teilnahme, billing_number, print_format,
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
  } catch (e) { return jsonRes(res, 500, { error: "save_failed", detail: String((e && e.message) || e) }); }
  return jsonRes(res, 200, { ok: true, connected: true, env: envMode });
}

async function handleStatus(req, res, user) {
  const c = await loadCreds(user.id);
  if (!c) return jsonRes(res, 200, { configured: true, connected: false, app_ready: !!(appCreds("sandbox").key && appCreds("sandbox").sec) });
  return jsonRes(res, 200, {
    configured: true, connected: true,
    env: c.env || "sandbox",
    has_sender: !!c.sender,
    sender_name: c.sender && c.sender.name1 ? c.sender.name1 : null,
    ekp_tail: (c.ekp || "").slice(-4),
    teilnahme: c.teilnahme || null,
    print_format: c.print_format || "A4",
    connected_at: c.connected_at || null,
    last_label_at: c.last_label_at || null,
  });
}

async function handleDisconnect(req, res, user) {
  if (req.method !== "POST") return jsonRes(res, 405, { error: "method_not_allowed" });
  await deleteCreds(user.id);
  return jsonRes(res, 200, { ok: true });
}

async function handleLabel(req, res, user) {
  if (req.method !== "POST") return jsonRes(res, 405, { error: "method_not_allowed" });
  const creds = await loadCreds(user.id);
  if (!creds) return jsonRes(res, 409, { error: "not_connected" });
  const b = await readBody(req);
  const rec = b && b.recipient && typeof b.recipient === "object" ? b.recipient : null;
  if (!rec || !rec.name1 || !rec.addressStreet || !rec.postalCode || !rec.city) return jsonRes(res, 400, { error: "bad_recipient" });
  const weightG = Math.min(31500000, Math.max(1, parseInt(b.weightG, 10) || 1000));
  const validate = !!b.validate;
  const refNo = b.refNo && String(b.refNo).trim().length >= 8 ? String(b.refNo).trim().slice(0, 35) : undefined;

  let t;
  try { t = await getToken(creds); }
  catch (e) { return jsonRes(res, 502, { error: "dhl_unreachable", detail: String((e && e.message) || e) }); }
  if (!t.token) {
    const detail = (t.body && (t.body.error_description || t.body.error)) || ("HTTP " + t.status);
    return jsonRes(res, t.status === 401 || t.status === 400 ? 401 : 502,
      { error: t.status === 401 || t.status === 400 ? "auth_failed" : "token_failed", status: t.status, detail: String(detail).slice(0, 220) });
  }

  const shipment = {
    product: "V01PAK",
    billingNumber: creds.billing_number,
    shipper: {
      name1: creds.sender.name1, addressStreet: creds.sender.addressStreet,
      postalCode: creds.sender.postalCode, city: creds.sender.city, country: creds.sender.country || "DEU",
    },
    consignee: {
      name1: String(rec.name1).slice(0, 50), addressStreet: String(rec.addressStreet).slice(0, 50),
      postalCode: String(rec.postalCode).slice(0, 10), city: String(rec.city).slice(0, 40),
      country: (rec.country ? String(rec.country).toUpperCase() : "DEU").slice(0, 3),
    },
    details: { weight: { uom: "g", value: weightG } },
  };
  if (creds.sender.email) shipment.shipper.email = creds.sender.email;
  if (rec.email) shipment.consignee.email = String(rec.email).slice(0, 80);
  if (rec.addressHouse) shipment.consignee.addressHouse = String(rec.addressHouse).slice(0, 10);
  if (refNo) shipment.refNo = refNo;

  const order = { profile: "STANDARD_GRUPPENPROFIL", shipments: [shipment] };
  const qp = ["docFormat=PDF", "includeDocs=include"];
  if (creds.print_format) qp.push("printFormat=" + encodeURIComponent(creds.print_format));
  if (validate) qp.push("validate=true");

  let r;
  try { r = await createOrder(creds, t.token, order, qp.join("&")); }
  catch (e) { return jsonRes(res, 502, { error: "dhl_unreachable", detail: String((e && e.message) || e) }); }

  const item = r.body && Array.isArray(r.body.items) ? r.body.items[0] : null;
  const sstatus = item && item.sstatus;
  const code = (sstatus && typeof sstatus.status === "number") ? sstatus.status : r.status;
  const okItem = r.ok && item && code >= 200 && code < 300;
  if (!okItem) {
    const msgs = (item && Array.isArray(item.validationMessages))
      ? item.validationMessages.map((m) => m && (m.validationMessage || m.property)).filter(Boolean) : [];
    const title = (sstatus && (sstatus.detail || sstatus.title))
      || (r.body && r.body.status && (r.body.status.detail || r.body.status.title)) || ("HTTP " + r.status);
    return jsonRes(res, 400, { error: "label_failed", status: code, detail: String(title).slice(0, 220), messages: msgs.slice(0, 8) });
  }
  if (validate) return jsonRes(res, 200, { ok: true, validated: true });
  const shipmentNo = item.shipmentNo || null;
  const labelB64 = (item.label && item.label.b64) || null;
  if (!labelB64) return jsonRes(res, 502, { error: "no_label", detail: "DHL lieferte kein Label zurueck", shipmentNo });
  patchCreds(user.id, { last_label_at: new Date().toISOString() });
  return jsonRes(res, 200, {
    ok: true, shipmentNo, labelB64,
    printFormat: (item.label && item.label.printFormat) || creds.print_format || null,
    env: creds.env || "sandbox",
  });
}

module.exports = async (req, res) => {
  const user = await userFromToken(bearer(req));
  if (!user) return jsonRes(res, 401, { error: "not_authenticated" });
  let params;
  try { params = new URL(req.url, "https://x").searchParams; } catch (e) { params = new URLSearchParams(); }
  const action = params.get("action") || "";
  if (action === "status") return handleStatus(req, res, user);
  if (action === "connect") return handleConnect(req, res, user);
  if (action === "label") return handleLabel(req, res, user);
  if (action === "disconnect") return handleDisconnect(req, res, user);
  return jsonRes(res, 404, { error: "unknown_action" });
};
