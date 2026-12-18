// Liefert app.js DYNAMISCH aus (nicht als statische Datei).
//
// Grund wie bei api/home.js: Vercels Edge-Cache lieferte grosse statische
// Objekte in der Region zeitweise unvollstaendig aus. Diese no-store-Funktion
// wird nie edge-gecacht -> der App-Code wird je Aufruf frisch gestreamt und von
// Vercel komprimiert. Die Datei liegt im Repo als app.core.js (damit kein
// statisches /app.js die /app.js-Rewrite auf diese Funktion blockiert).
//
// Quelle:
//  1) bevorzugt die lokale app.core.js aus dem Deploy (immer aktuell)
//  2) sonst jsDelivr am GENAUEN Deploy-Commit (immutable, nie stale wie @main)

const fs = require("fs");
const path = require("path");

function readLocal() {
  const cwd = process.cwd();
  const candidates = [
    path.join(cwd, "app.core.js"),
    path.join(__dirname, "..", "app.core.js"),
    path.join(__dirname, "app.core.js"),
  ];
  for (const p of candidates) {
    try {
      const js = fs.readFileSync(p, "utf8");
      if (js && js.length > 10000) return js;
    } catch (e) {}
  }
  return null;
}

async function readJsdelivr() {
  const sha = process.env.VERCEL_GIT_COMMIT_SHA || "main";
  const url = "https://cdn.jsdelivr.net/gh/Noah1g/flipdeck@" + sha + "/app.core.js";
  const r = await fetch(url, { cache: "no-store" });
  if (!r.ok) throw new Error("jsdelivr " + r.status);
  const js = await r.text();
  if (!js || js.length < 10000) throw new Error("jsdelivr unvollstaendig");
  return js;
}

module.exports = async (req, res) => {
  try {
    let js = readLocal();
    if (!js) js = await readJsdelivr();
    res.setHeader("Content-Type", "application/javascript; charset=utf-8");
    res.setHeader("Cache-Control", "no-store, max-age=0, must-revalidate");
    res.setHeader("CDN-Cache-Control", "no-store");
    res.setHeader("Vercel-CDN-Cache-Control", "no-store");
    res.statusCode = 200;
    res.end(js);
  } catch (e) {
    res.setHeader("Content-Type", "application/javascript; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    res.statusCode = 502;
    res.end("/* Flipdeck: App-Code konnte nicht geladen werden. Bitte Seite neu laden. */\n" +
            "setTimeout(function(){try{location.reload()}catch(e){}},4000);");
  }
};
