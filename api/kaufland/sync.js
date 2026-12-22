// Liest die Kaufland-Verkaeufe des Nutzers (Order-Units) und gibt sie NORMALISIERT
// zurueck. Jede Order-Unit = 1 verkaufte Einheit. Preise kommen in Cent.
//
// GET (Authorization: Bearer <supabase-jwt>)  optional ?since=<ISO>&days=<n>
//   -> { since, until, units, count, sales:[ {kauflandOrderId, kauflandUnitId, date,
//        title, sku, qty, unitPrice, buyerShipping, image, currency, canceled} ] }
//
// Hinweis: Die Kaufland-Doku nennt keinen dokumentierten Datums-Filter-Parameter,
// darum holen wir Order-Units seitenweise und filtern das Zeitfenster serverseitig.

const { userFromToken, bearer, loadCreds, saveCreds, kauflandFetch, jsonRes } = require("./_lib");

function cents(n) { const v = parseFloat(n); return isFinite(v) ? v / 100 : 0; }
function parseTs(s) { return Date.parse(String(s || "").replace(" ", "T")); }
function firstEan(eans) {
  if (!eans) return "";
  if (typeof eans === "string") return eans;
  try { const v = Object.values(eans); return v && v.length ? String(v[0]) : ""; } catch (e) { return ""; }
}

module.exports = async (req, res) => {
  const user = await userFromToken(bearer(req));
  if (!user) return jsonRes(res, 401, { error: "not_authenticated" });

  const row = await loadCreds(user.id);
  if (!row || !row.client_key || !row.secret_key) return jsonRes(res, 409, { error: "not_connected" });

  // Zeitfenster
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
  const sinceT = parseTs(since);
  const until = new Date().toISOString();

  // Order-Units paginieren (Produktdaten mit einbetten)
  const units = [];
  let offset = 0;
  const limit = 100;
  try {
    for (let page = 0; page < 50; page++) {
      const qs = new URLSearchParams();
      qs.set("limit", String(limit));
      qs.set("offset", String(offset));
      qs.set("sort", "ts_created:desc");
      qs.append("embedded[]", "product");
      const r = await kauflandFetch(row.client_key, row.secret_key, "GET", "/order-units?" + qs.toString());
      if (!r.ok) {
        const txt = (await r.text()).slice(0, 500);
        return jsonRes(res, 502, { error: "kaufland_api", status: r.status, detail: txt });
      }
      const d = await r.json();
      const batch = (d && d.data) || [];
      batch.forEach((u) => units.push(u));
      const total = d && d.pagination && typeof d.pagination.total === "number" ? d.pagination.total : offset + batch.length;
      offset += limit;
      // Wenn sortiert (neueste zuerst) und die Seite komplett vor dem Zeitfenster liegt: aufhoeren.
      if (batch.length) {
        const oldest = parseTs(batch[batch.length - 1].ts_created_iso);
        if (isFinite(oldest) && isFinite(sinceT) && oldest < sinceT) break;
      }
      if (batch.length === 0 || offset >= total || units.length >= 5000) break;
    }
  } catch (e) {
    return jsonRes(res, 502, { error: "kaufland_fetch", detail: String((e && e.message) || e) });
  }

  // Zeitfenster filtern + normalisieren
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
      title: prod.title || "",
      sku: firstEan(prod.eans),
      qty: 1,
      unitPrice: cents(u.price),          // Artikelpreis (nach Rabatt), EUR
      buyerShipping: cents(u.shipping_rate),
      image: prod.main_picture || "",
      currency: "EUR",
      canceled: canceled,
    });
  });

  try { await saveCreds(user.id, { last_sync: until }); } catch (e) {}

  return jsonRes(res, 200, { since, until, units: units.length, count: sales.length, sales });
};
