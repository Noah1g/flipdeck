// Meldet eine Sendung an eBay zurueck (createShippingFulfillment) -> Bestellung
// wird als "versandt" markiert + Sendungsnummer hinterlegt. Verhindert
// "Tracking zu spaet hochgeladen"-Verstoesse im Verkaeuferstandard.
//
// POST (Authorization: Bearer <supabase-jwt>)
//   body { orderId, trackingNumber, carrier?, lineItemId?, qty? }
//   -> 200 { ok, fulfillmentId } | { error, status, detail }
//
// Braucht den Schreib-Scope sell.fulfillment (nicht .readonly). Bestehende
// Verbindungen mit altem Scope -> error "scope_missing" -> eBay neu verbinden.

const { bearer, userFromToken, loadTokens, refreshAccess, EBAY, jsonRes } = require("./_lib");

function readBody(req) {
  return new Promise((resolve) => {
    let data = "";
    req.on("data", (c) => { data += c; if (data.length > 1e6) req.destroy(); });
    req.on("end", () => { try { resolve(JSON.parse(data || "{}")); } catch (e) { resolve({}); } });
    req.on("error", () => resolve({}));
  });
}

// Flipdeck-Carrier -> eBay ShippingCarrierCode (EBAY_DE). "DHL" ist fuer DE gueltig.
const CARRIER = {
  dhl: "DHL", dhlexpress: "DHL", deutschepost: "DeutschePost", post: "DeutschePost",
  hermes: "Hermes", dpd: "DPD", gls: "GLS", ups: "UPS", fedex: "FedEx",
};

module.exports = async (req, res) => {
  const user = await userFromToken(bearer(req));
  if (!user) return jsonRes(res, 401, { error: "not_authenticated" });
  if (req.method !== "POST") return jsonRes(res, 405, { error: "method_not_allowed" });

  const b = await readBody(req);
  const orderId = String((b && b.orderId) || "").trim();
  const trackingNumber = String((b && b.trackingNumber) || "").trim();
  const carrierCode = CARRIER[String((b && b.carrier) || "dhl").trim().toLowerCase()] || "DHL";
  const lineItemId = b && b.lineItemId ? String(b.lineItemId).trim() : "";
  const qty = Math.max(1, parseInt((b && b.qty), 10) || 1);
  if (!orderId || !trackingNumber) return jsonRes(res, 400, { error: "missing_fields" });

  const row = await loadTokens(user.id);
  if (!row || !row.refresh_token) return jsonRes(res, 409, { error: "not_connected" });

  let access;
  try { access = (await refreshAccess(row.refresh_token)).access_token; }
  catch (e) {
    const msg = String((e && e.message) || e);
    // Abgelehnter Refresh wegen Scope-Wechsel -> neu verbinden noetig
    if (/invalid_grant|invalid_scope|consent/i.test(msg)) return jsonRes(res, 401, { error: "scope_missing", detail: msg.slice(0, 180) });
    return jsonRes(res, 502, { error: "refresh_failed", detail: msg.slice(0, 180) });
  }
  if (!access) return jsonRes(res, 502, { error: "no_access_token" });

  const payload = { shippingCarrierCode: carrierCode, trackingNumber: trackingNumber, shippedDate: new Date().toISOString() };
  if (lineItemId) payload.lineItems = [{ lineItemId: lineItemId, quantity: qty }];

  let r, txt = "";
  try {
    r = await fetch(EBAY.API + "/sell/fulfillment/v1/order/" + encodeURIComponent(orderId) + "/shipping_fulfillment", {
      method: "POST",
      headers: { Authorization: "Bearer " + access, "Content-Type": "application/json", Accept: "application/json", "Content-Language": "de-DE" },
      body: JSON.stringify(payload),
    });
    txt = await r.text();
  } catch (e) { return jsonRes(res, 502, { error: "ebay_unreachable", detail: String((e && e.message) || e) }); }

  if (r.status === 201 || r.ok) {
    const loc = (r.headers && r.headers.get && r.headers.get("location")) || "";
    return jsonRes(res, 200, { ok: true, fulfillmentId: (loc.split("/").pop() || "") });
  }

  let err = {}; try { err = JSON.parse(txt); } catch (e) {}
  const first = err && Array.isArray(err.errors) ? err.errors[0] : null;
  const msg = first ? (first.longMessage || first.message || "") : "";
  const detail = msg || txt.slice(0, 200) || ("HTTP " + r.status);
  const blob = (String(msg) + " " + txt).toLowerCase();
  // Bereits versandt gemeldet -> als Erfolg behandeln (idempotent)
  if (/already|exists|fulfilled|fulfillment.*created/i.test(blob)) return jsonRes(res, 200, { ok: true, already: true });
  // Fehlender Schreib-Scope -> eBay neu verbinden
  if (r.status === 403 || /scope|insufficient|not authorized|access denied|permission/i.test(blob)) {
    return jsonRes(res, 401, { error: "scope_missing", status: r.status, detail: String(detail).slice(0, 200) });
  }
  return jsonRes(res, r.status === 401 ? 401 : 502, { error: "ebay_api", status: r.status, detail: String(detail).slice(0, 200) });
};
