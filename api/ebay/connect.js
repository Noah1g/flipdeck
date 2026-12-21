// Startet den eBay-OAuth-Flow: verifiziert den Supabase-User (JWT im Authorization-Header),
// baut die Consent-URL mit signiertem state und gibt sie als JSON zurueck.
// Der Client oeffnet die URL -> der Nutzer meldet sich bei eBay an & erlaubt den Zugriff.

const { env, SCOPES, EBAY, signState, userFromToken, bearer, jsonRes } = require("./_lib");

module.exports = async (req, res) => {
  const user = await userFromToken(bearer(req));
  if (!user) return jsonRes(res, 401, { error: "not_authenticated" });

  const clientId = env("EBAY_CLIENT_ID");
  const runame = env("EBAY_RUNAME");
  if (!clientId || !runame) return jsonRes(res, 503, { error: "ebay_not_configured" });

  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: runame,            // bei eBay ist das der RuName, NICHT die rohe URL
    response_type: "code",
    scope: SCOPES.join(" "),
    state: signState(user.id),
    prompt: "login",
  });
  return jsonRes(res, 200, { url: EBAY.AUTHORIZE + "?" + params.toString() });
};
