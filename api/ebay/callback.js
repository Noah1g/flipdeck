// eBay leitet nach der Zustimmung hierher zurueck (?code=...&state=...).
// Wir pruefen den state (HMAC), tauschen den Code gegen Tokens und speichern den
// Refresh-Token serverseitig (ebay_tokens, service-role). Danach zurueck in die App.

const { env, baseUrl, verifyState, exchangeCode, saveTokens } = require("./_lib");

module.exports = async (req, res) => {
  const base = baseUrl();
  const back = (status) => {
    res.statusCode = 302;
    res.setHeader("Location", base + "/?ebay=" + status);
    res.setHeader("Cache-Control", "no-store");
    res.end();
  };

  let code = null, state = null, oauthErr = null;
  try {
    const u = new URL(req.url, base);
    code = u.searchParams.get("code");
    state = u.searchParams.get("state");
    oauthErr = u.searchParams.get("error");
  } catch (e) {}

  if (oauthErr) return back("denied");

  const uid = verifyState(state, 15 * 60 * 1000); // state max. 15 Min gueltig
  if (!uid || !code) return back("error");

  try {
    const tok = await exchangeCode(code);
    if (!tok || !tok.refresh_token) return back("error");
    const refreshExpires = tok.refresh_token_expires_in
      ? new Date(Date.now() + Number(tok.refresh_token_expires_in) * 1000).toISOString()
      : null;
    await saveTokens(uid, {
      refresh_token: tok.refresh_token,
      refresh_expires: refreshExpires,
      connected_at: new Date().toISOString(),
    });
    return back("connected");
  } catch (e) {
    console.error("[ebay callback]", (e && e.message) || e);
    return back("error");
  }
};
