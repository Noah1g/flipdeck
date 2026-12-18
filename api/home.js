// Liefert die Startseite DYNAMISCH aus (nicht als statische Datei).
//
// Hintergrund: Vercels Edge-Cache lieferte das grosse, schlecht komprimierbare
// index.html-Objekt in der Region zeitweise unvollstaendig aus ("App laedt nicht").
// Frische Origin-Antworten (Cache-MISS) kamen dagegen immer vollstaendig durch.
// Diese no-store-Funktion wird nie edge-gecacht -> die Seite wird je Aufruf frisch
// gestreamt und von Vercel komprimiert. Seit die eingebetteten Icons ausgelagert
// sind, ist die Seite klein (~205 KB, ~36 KB brotli) und laedt zuverlaessig.
//
// Quelle der Seite:
//  1) bevorzugt die lokale app.html aus dem Deploy (immer aktuell, keine Fremd-CDN)
//  2) sonst jsDelivr am GENAUEN Deploy-Commit (immutable, nie stale wie @main)

const fs = require("fs");
const path = require("path");

function readLocal() {
  const cwd = process.cwd();
  const candidates = [
    path.join(cwd, "app.html"),
    path.join(__dirname, "..", "app.html"),
    path.join(__dirname, "app.html"),
  ];
  for (const p of candidates) {
    try {
      const html = fs.readFileSync(p, "utf8");
      if (html && html.length > 10000) return html;
    } catch (e) {}
  }
  return null;
}

async function readJsdelivr() {
  const sha = process.env.VERCEL_GIT_COMMIT_SHA || "main";
  const url = "https://cdn.jsdelivr.net/gh/Noah1g/flipdeck@" + sha + "/app.html";
  const r = await fetch(url, { cache: "no-store" });
  if (!r.ok) throw new Error("jsdelivr " + r.status);
  const html = await r.text();
  if (!html || html.length < 10000) throw new Error("jsdelivr unvollstaendig");
  return html;
}

module.exports = async (req, res) => {
  try {
    let html = readLocal();
    if (!html) html = await readJsdelivr();
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.setHeader("Cache-Control", "no-store, max-age=0, must-revalidate");
    res.setHeader("CDN-Cache-Control", "no-store");
    res.setHeader("Vercel-CDN-Cache-Control", "no-store");
    res.statusCode = 200;
    res.end(html);
  } catch (e) {
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    res.statusCode = 200;
    res.end(
      "<!doctype html><html lang=de><head><meta charset=utf-8>" +
      "<meta name=viewport content='width=device-width,initial-scale=1'>" +
      "<title>Flipdeck</title></head><body style='margin:0;background:#060911;color:#F8FAFC;" +
      "font-family:system-ui,sans-serif;display:flex;min-height:100vh;align-items:center;justify-content:center'>" +
      "<div style='text-align:center'><p style='font-size:18px'>Flipdeck startet gerade neu…</p>" +
      "<p style='opacity:.6'>Bitte die Seite in ein paar Sekunden neu laden.</p></div>" +
      "<script>setTimeout(function(){location.reload()},4000)</script></body></html>"
    );
  }
};
