// eBay Marketplace Account Deletion / Closure Notification Endpoint.
// Pflicht, bevor der Production-Keyset aktiv wird (sonst "Non Compliant").
//
// GET  ?challenge_code=XYZ  -> { "challengeResponse": SHA256hex(challengeCode + verificationToken + endpointURL) }
//      (UTF-8, ohne Trennzeichen, in GENAU dieser Reihenfolge; sonst scheitert die Verifizierung)
// POST (Benachrichtigung)   -> sofort mit 200 bestaetigen.
//
// Hinweis Phase 1: Flipdeck speichert keine eBay-Personendaten ausser dem
// Verbindungs-Token des jeweiligen Nutzers (in ebay_tokens, nur serverseitig).
// Wird ein eBay-Konto geloescht, wird dessen Refresh-Token ohnehin ungueltig.
// Eine gezielte Loeschung per eBay-userId kann spaeter ergaenzt werden (braucht den
// commerce.identity-Scope beim Verbinden). Fuer die Pflicht genuegt: Challenge korrekt
// beantworten + jede POST-Benachrichtigung quittieren.

const crypto = require("crypto");
const { env, baseUrl } = require("./_lib");

module.exports = async (req, res) => {
  const method = (req.method || "GET").toUpperCase();

  if (method === "GET") {
    let challenge = null;
    try {
      const u = new URL(req.url, baseUrl());
      challenge = u.searchParams.get("challenge_code");
    } catch (e) {}
    if (!challenge) {
      res.statusCode = 400;
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      return res.end(JSON.stringify({ error: "missing challenge_code" }));
    }
    const token = env("EBAY_VERIFICATION_TOKEN");
    if (!token) {
      res.statusCode = 500;
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      return res.end(JSON.stringify({ error: "verification_token_not_configured" }));
    }
    const endpoint = baseUrl() + "/api/ebay/deletion";
    const hash = crypto.createHash("sha256");
    hash.update(challenge);
    hash.update(token);
    hash.update(endpoint);
    const challengeResponse = hash.digest("hex");
    res.statusCode = 200;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    return res.end(JSON.stringify({ challengeResponse }));
  }

  if (method === "POST") {
    // Verarbeitung = Benachrichtigung quittieren. Body wird fuer Phase 1 nicht benoetigt;
    // bewusst kein Stream-Read, damit Vercels Body-Parsing nicht kollidiert.
    res.statusCode = 200;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    return res.end(JSON.stringify({ ok: true }));
  }

  res.statusCode = 405;
  res.setHeader("Allow", "GET, POST");
  res.end("Method Not Allowed");
};
