// DHL-Versandlabel erstellen (POST /orders, Produkt V01PAK national).
// POST (Authorization: Bearer <supabase-jwt>)
//   Body: { recipient:{name1,addressStreet,postalCode,city,country?,email?}, weightG?, refNo?, validate? }
//   -> { ok:true, shipmentNo, labelB64, printFormat }
//   validate:true -> Trockenlauf (nur pruefen, kein Label, keine Kosten)

const { userFromToken, bearer, readBody, loadCreds, getToken, createOrder, patchCreds, jsonRes } = require("./_lib");

module.exports = async (req, res) => {
  if (req.method !== "POST") return jsonRes(res, 405, { error: "method_not_allowed" });
  const user = await userFromToken(bearer(req));
  if (!user) return jsonRes(res, 401, { error: "not_authenticated" });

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
      name1: creds.sender.name1,
      addressStreet: creds.sender.addressStreet,
      postalCode: creds.sender.postalCode,
      city: creds.sender.city,
      country: creds.sender.country || "DEU",
    },
    consignee: {
      name1: String(rec.name1).slice(0, 50),
      addressStreet: String(rec.addressStreet).slice(0, 50),
      postalCode: String(rec.postalCode).slice(0, 10),
      city: String(rec.city).slice(0, 40),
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
      ? item.validationMessages.map((m) => m && (m.validationMessage || m.property)).filter(Boolean)
      : [];
    const title = (sstatus && (sstatus.detail || sstatus.title))
      || (r.body && r.body.status && (r.body.status.detail || r.body.status.title))
      || ("HTTP " + r.status);
    return jsonRes(res, 400, { error: "label_failed", status: code, detail: String(title).slice(0, 220), messages: msgs.slice(0, 8) });
  }

  if (validate) return jsonRes(res, 200, { ok: true, validated: true });

  const shipmentNo = item.shipmentNo || null;
  const labelB64 = (item.label && item.label.b64) || null;
  if (!labelB64) return jsonRes(res, 502, { error: "no_label", detail: "DHL lieferte kein Label zurueck", shipmentNo });

  patchCreds(user.id, { last_label_at: new Date().toISOString() });
  return jsonRes(res, 200, {
    ok: true,
    shipmentNo,
    labelB64,
    printFormat: (item.label && item.label.printFormat) || creds.print_format || null,
    env: creds.env || "sandbox",
  });
};
