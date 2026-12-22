// Liest die eBay-Verkaeufe des Nutzers (Fulfillment-API getOrders) und gibt sie
// NORMALISIERT zurueck. Die Zuordnung auf Flipdecks Verkaufs-Modell + die
// Gebuehren-Schaetzung passieren im Client (dort liegt der Gebuehrenrechner).
//
// GET  (Authorization: Bearer <supabase-jwt>)  optional ?since=<ISO>&days=<n>
//   -> { since, until, orders, count, sales:[ {ebayOrderId, ebayLineItemId, date,
//        title, sku, qty, unitPrice, buyerShipping, currency, canceled,
//        shipTo:{name,street,zip,city,state,country,email,phone}|null} ] }

const { bearer, userFromToken, loadTokens, refreshAccess, saveTokens, EBAY, jsonRes } = require("./_lib");

function amt(x) { return x && x.value != null ? (parseFloat(x.value) || 0) : 0; }

// Liefer-Adresse des Kaeufers aus der Order ziehen (order-level, fuer DHL-Labels).
// eBay getOrders: fulfillmentStartInstructions[0].shippingStep.shipTo
function shipAddr(o) {
  const fsi = Array.isArray(o.fulfillmentStartInstructions) ? o.fulfillmentStartInstructions[0] : null;
  const st = fsi && fsi.shippingStep && fsi.shippingStep.shipTo;
  if (!st) return null;
  const a = st.contactAddress || {};
  const street = [a.addressLine1, a.addressLine2].filter(Boolean).join(" ").trim();
  const out = {
    name: st.fullName || "",
    street: street,
    zip: a.postalCode || "",
    city: a.city || "",
    state: a.stateOrProvince || "",
    country: a.countryCode || "DE",
    email: st.email || "",
    phone: (st.primaryPhone && st.primaryPhone.phoneNumber) || "",
  };
  if (!out.name && !out.street && !out.zip && !out.city) return null;
  return out;
}

module.exports = async (req, res) => {
  const user = await userFromToken(bearer(req));
  if (!user) return jsonRes(res, 401, { error: "not_authenticated" });

  const row = await loadTokens(user.id);
  if (!row || !row.refresh_token) return jsonRes(res, 409, { error: "not_connected" });

  let access;
  try { access = (await refreshAccess(row.refresh_token)).access_token; }
  catch (e) { return jsonRes(res, 502, { error: "refresh_failed", detail: String((e && e.message) || e) }); }
  if (!access) return jsonRes(res, 502, { error: "no_access_token" });

  // Zeitfenster bestimmen
  let since, days = 0;
  try {
    const u = new URL(req.url, "https://x");
    since = u.searchParams.get("since") || null;
    days = parseInt(u.searchParams.get("days") || "0", 10) || 0;
  } catch (e) {}
  if (!since) {
    if (days > 0) since = new Date(Date.now() - days * 86400000).toISOString();
    else since = row.last_sync || new Date(Date.now() - 90 * 86400000).toISOString();
  }
  const until = new Date().toISOString();

  // getOrders paginieren
  const orders = [];
  let offset = 0;
  const limit = 200;
  try {
    for (let page = 0; page < 25; page++) {
      const qs = new URLSearchParams({
        filter: "creationdate:[" + since + ".." + until + "]",
        limit: String(limit),
        offset: String(offset),
      });
      const r = await fetch(EBAY.API + "/sell/fulfillment/v1/order?" + qs.toString(), {
        headers: { Authorization: "Bearer " + access, "Content-Type": "application/json" },
      });
      if (!r.ok) {
        const txt = (await r.text()).slice(0, 500);
        return jsonRes(res, 502, { error: "ebay_api", status: r.status, detail: txt });
      }
      const d = await r.json();
      const batch = d.orders || [];
      batch.forEach((o) => orders.push(o));
      const total = typeof d.total === "number" ? d.total : offset + batch.length;
      offset += limit;
      if (batch.length === 0 || offset >= total || orders.length >= 3000) break;
    }
  } catch (e) {
    return jsonRes(res, 502, { error: "ebay_fetch", detail: String((e && e.message) || e) });
  }

  // normalisieren (Versand ist order-level -> nur auf die erste Position buchen)
  const sales = [];
  orders.forEach((o) => {
    const date = o.creationDate || null;
    const orderId = o.orderId;
    const cs = o.cancelStatus && o.cancelStatus.cancelState;
    const canceled = !!(cs && cs !== "NONE_REQUESTED");
    const buyerShipping = o.pricingSummary ? amt(o.pricingSummary.deliveryCost) : 0;
    const currency = (o.pricingSummary && o.pricingSummary.total && o.pricingSummary.total.currency) || "EUR";
    const shipTo = shipAddr(o); // order-level: an JEDE Position haengen (Adresse wird nicht summiert)
    (o.lineItems || []).forEach((li, idx) => {
      sales.push({
        ebayOrderId: orderId,
        ebayLineItemId: li.lineItemId || (orderId + "-" + idx),
        legacyItemId: li.legacyItemId || "",
        date: date,
        title: li.title || "",
        sku: li.sku || "",
        qty: li.quantity || 1,
        unitPrice: amt(li.lineItemCost),
        buyerShipping: idx === 0 ? buyerShipping : 0,
        currency: currency,
        canceled: canceled,
        shipTo: shipTo,
      });
    });
  });

  // Produktbilder (best effort) ueber Browse-API getItemByLegacyId nachladen.
  // Scheitert ein Lookup (z. B. beendetes Listing), bleibt das Bild leer.
  const imgMap = {};
  try {
    const ids = Array.from(new Set(sales.map((s) => s.legacyItemId).filter(Boolean))).slice(0, 60);
    for (const id of ids) {
      try {
        const ir = await fetch(
          EBAY.API + "/buy/browse/v1/item/get_item_by_legacy_id?legacy_item_id=" + encodeURIComponent(id),
          { headers: { Authorization: "Bearer " + access, "X-EBAY-C-MARKETPLACE-ID": "EBAY_DE" } }
        );
        if (ir.ok) {
          const it = await ir.json();
          const url =
            (it.image && it.image.imageUrl) ||
            (it.thumbnailImages && it.thumbnailImages[0] && it.thumbnailImages[0].imageUrl) ||
            "";
          if (url) imgMap[id] = url;
        }
      } catch (e) {}
    }
  } catch (e) {}
  sales.forEach((s) => { s.image = imgMap[s.legacyItemId] || ""; });

  try { await saveTokens(user.id, { last_sync: until }); } catch (e) {}

  return jsonRes(res, 200, { since, until, orders: orders.length, count: sales.length, sales });
};
