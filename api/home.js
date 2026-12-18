// Liefert die Startseite DYNAMISCH aus (nicht als statische Datei).
//
// Hintergrund: Vercels Edge-Cache lieferte das gecachte, grosse index.html-Objekt
// in der Region zeitweise unvollstaendig aus (korrekte Content-Length, Stream bricht
// ab -> "App laedt nicht"). Frische Origin-Antworten (Cache-MISS) kamen dagegen immer
// vollstaendig durch. Eine Serverless-Funktion mit "no-store" wird nie edge-gecacht,
// also wird die Seite bei jedem Aufruf frisch gestreamt -> zuverlaessig.
//
// Den HTML-Inhalt holen wir vom GitHub-CDN jsDelivr (liefert Repo-Dateien stabil),
// damit die Funktion nicht selbst auf eine evtl. haengende Vercel-Datei zugreifen muss.

// Die eigentliche App liegt als app.html im Repo (nicht index.html), damit an "/"
// keine statische Datei liegt und die Umleitung "/" -> diese Funktion greift.
const SOURCE = "https://cdn.jsdelivr.net/gh/Noah1g/flipdeck@main/app.html";

module.exports = async (req, res) => {
  try {
    const upstream = await fetch(SOURCE, { cache: "no-store" });
    if (!upstream.ok) throw new Error("upstream " + upstream.status);
    const html = await upstream.text();
    if (!html || html.length < 10000) throw new Error("unvollstaendig");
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
