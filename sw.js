/* Flipdeck · Service Worker
   Ziel: Die App startet und zeigt die zuletzt geladenen Daten, auch ohne Netz.
   - App-Hülle (index.html) wird vorgehalten
   - Supabase-Leseanfragen: erst Netz, sonst letzter bekannter Stand
   - Produktbilder aus dem Storage: erst Cache (spart Datenvolumen)
   - Schreibvorgänge werden NICHT abgefangen: ohne Netz schlagen sie fehl,
     statt so zu tun, als wäre gespeichert worden.
*/
const VERSION    = "flipdeck-v179";   // v179 (App v5.26.31): Import-Genauigkeit — (1) dein Versand/Porto landet jetzt im Gewinn: Import übernimmt die Porto-Schätzung aus Bestand/Historie/Standard statt 0 €, und das DHL-Label schreibt das echte Porto pro Stück in den Verkauf zurück (neues Porto-Feld in der Label-Maske); (2) Gebühren-Schätzung so genau wie der Rechner: eBay-Fixgebühr EINMAL pro Bestellung + Kategorie-% × USt-Faktor, Privat/§25a/Kleinunternehmer berücksichtigt (gemeinsame Funktion importSalePayout, für eBay+Kaufland); (3) „EK fehlt"-Warnung jetzt auch an importierten Verkäufen in Liste + Detail (nicht mehr nur im Import-Dialog), damit ein fehlender Einkaufspreis nicht still den Gewinn zu hoch zeigt. v178 (App v5.26.30): Guides durch Hilfe-Chat ersetzt — lokaler Frage-Antwort-Assistent (KEIN Backend/LLM): durchsucht eine kuratierte Wissensbasis (Keyword + Synonym + Tippfehler-Toleranz, bester Treffer pro Wort), antwortet mit Direkt-Sprung zum Feature + verwandten Themen-Chips; nie halluziniert, läuft offline/privat. Wissensbasis frisch: alte Guide-Themen portiert + NEU eBay/Kaufland/DHL-Verbinden, Auto-Sync, Tracking-an-eBay, Overselling/Bestands-Match, neue Settings-Tab-Struktur. Profil-Menü „Guides & Hilfe" → „Hilfe-Chat". v177 (App v5.26.29): Einstellungen bereinigt (nexustool-inspiriert) — neue Tab-Struktur: Geschäft (nur noch Steuer/Grenzen/Einkauf/Zahlung), NEUER Tab „Marktplätze" (eBay/Kaufland-Anbindung + Marktplatz-Verwaltung), DHL von den Marktplätzen in den Tab „Versand" verschoben, Dashboard + Features zu „Ansicht" zusammengelegt. Alle IDs/Handler unverändert. v176 (App v5.26.28): Heller Modus lesbar gemacht — Light-Mode nutzt jetzt ein dunkleres Grün (#0A7A52 ≈ Emerald-700 statt Moss #29A87A, das als Text auf Weiß nur ~3.3:1 hatte) -> alle color:var(--accent)/--brand-Texte UND weiß-auf-grün-Buttons kontraststark; --sub dunkler (#525a66); Sonderfälle gefixt (.pill-blue hellte Text Richtung Weiß auf -> unlesbar; Avatar-Initialen waren weiß). v175 (App v5.26.27): Import-Dialog ploppt nicht mehr ständig — Auto-Sync öffnet die Vorschau nur bei WIRKLICH neuen Verkäufen (nicht bei reinen Dubletten/bereits importiert); Dubletten per Button dauerhaft ausblendbar (_ebayCfg.dismissed, dbSave). v174 war: Bestands-Match robuster + Overselling-Schutz — Import zeigt pro Zeile ob/was vom Bestand abgezogen wird, nicht erkannte Artikel manuell zuordnen (wird als Alias gelernt -> künftig automatisch), Matching normalisiert (Groß/Klein, Satzzeichen, Leerzeichen) + SKU-enthält-EAN, KEIN unscharfes Namens-Matching. v173 war: Bestands-Logik — eBay-Verkauf bucht jetzt den zugeordneten Bestandsartikel ab (EAN/Name-Match -> invId); Storno-Nachzug beim Sync (stornierter eBay-Verkauf -> raus aus Umsatz + Menge zurück ins Lager); Löschen eines Verkaufs fragt nun nach (+ optional zurück ins Lager). v172 war: Tracking zurück an eBay — nach DHL-Label wird die eBay-Bestellung automatisch als versandt gemeldet (createShippingFulfillment, Scope sell.fulfillment WRITE); Button "Tracking an eBay melden" im Verkaufs-Detail; schützt vor "Tracking zu spät"-Verstößen. ACHTUNG: eBay muss wegen Scope-Wechsel EINMAL neu verbunden werden. v171 war: eBay-Lieferadresse wird beim Import mitgezogen (sync.js shipAddr) + am Verkauf gespeichert (flip.shipTo); DHL-Label-Maske füllt den Empfänger automatisch vor. v170 war: DHL-Verbinden-Maske verschlankt (nexustool-Stil) — App-Key/Secret NICHT mehr im Formular, liegen jetzt in Vercel-Env (DHL_API_KEY/_SECRET); Nutzer gibt nur GKP-Benutzer+Passwort+EKP(10)+Teilnahme(2) ein, Backend baut die 14-stellige Abrechnungsnr (EKP+01+Teilnahme). Test/Live-Schalter, "Sandbox-Testdaten einsetzen"-Button. v169 war: DHL-Client (Verbinden alt mit Key/Secret-Feldern, Status, Label, ROPC->POST /orders). v168 war: Kaufland-Fehlerdiagnose 401/403. v167 war: Kaufland-Client
const SHELL      = `${VERSION}-shell`;
const DATA       = `${VERSION}-data`;
const IMAGES     = `${VERSION}-img`;

// app.js NICHT mehr vorladen – es kommt jetzt von jsDelivr und wird beim ersten
// Online-Aufruf ganz normal im Cache abgelegt (siehe Fetch-Zweig 4). So kann ein
// zeitweise haengendes Vercel-app.js die Installation nicht mehr blockieren.
const SHELL_FILES = ["./", "./index.html", "./tailwind.css"];

self.addEventListener("install", e => {
  e.waitUntil(
    caches.open(SHELL)
      .then(c => c.addAll(SHELL_FILES))
      .then(() => self.skipWaiting())
      .catch(() => self.skipWaiting())   // Precache-Fehler darf die Installation nicht killen
  );
});

self.addEventListener("activate", e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(
        keys.filter(k => !k.startsWith(VERSION)).map(k => caches.delete(k))
      ))
      .then(() => self.clients.claim())
  );
});

const isSupabaseRest    = url => url.pathname.includes("/rest/v1/");
const isSupabaseStorage = url => url.pathname.includes("/storage/v1/object/");

self.addEventListener("fetch", e => {
  const req = e.request;
  const url = new URL(req.url);

  // Schreibvorgänge (POST/PATCH/DELETE) und Auth: nie cachen, nie vortäuschen
  if (req.method !== "GET") return;
  if (url.pathname.includes("/auth/v1/")) return;
  // Netz-Proben der App (?ping=…) niemals abfangen/cachen – sonst wächst der Cache zu
  // und die Probe würde aus dem Cache "gelingen", obwohl gar kein Netz da ist.
  if (url.searchParams.has("ping")) return;

  // 1) Seitenaufruf -> Netz, sonst App-Hülle aus dem Cache
  if (req.mode === "navigate") {
    e.respondWith(
      fetch(req)
        .then(res => {
          const copy = res.clone();
          caches.open(SHELL).then(c => c.put("./index.html", copy));
          return res;
        })
        .catch(() => caches.match("./index.html", { ignoreSearch: true })
          .then(r => r || caches.match("./")))
    );
    return;
  }

  // 2) Produktbilder -> erst Cache, dann Netz
  if (isSupabaseStorage(url)) {
    e.respondWith(
      caches.match(req).then(hit => hit || fetch(req).then(res => {
        if (res.ok) { const copy = res.clone(); caches.open(IMAGES).then(c => c.put(req, copy)); }
        return res;
      }))
    );
    return;
  }

  // 3) Supabase-Daten (lesend) -> erst Netz, bei Ausfall letzter Stand
  if (isSupabaseRest(url)) {
    e.respondWith(
      fetch(req)
        .then(res => {
          if (res.ok) { const copy = res.clone(); caches.open(DATA).then(c => c.put(req, copy)); }
          return res;
        })
        .catch(() => caches.match(req).then(hit => hit || new Response(
          JSON.stringify({ offline: true }),
          { status: 503, headers: { "Content-Type": "application/json" } }
        )))
    );
    return;
  }

  // 3b) App-Code (app.js / tailwind.css) -> IMMER Netz zuerst, damit Updates sofort ankommen.
  if (url.origin === self.location.origin && (url.pathname.endsWith("/app.js") || url.pathname.endsWith("/tailwind.css"))) {
    e.respondWith(fetch(req).then(res => { if (res.ok) { const copy = res.clone(); caches.open(SHELL).then(c => c.put(req, copy)); } return res; }).catch(() => caches.match(req)));
    return;
  }

  // 4) Alles andere (CDN-Skripte, Schriften) -> Cache, im Hintergrund erneuern
  e.respondWith(
    caches.match(req).then(hit => {
      const net = fetch(req).then(res => {
        if (res.ok) { const copy = res.clone(); caches.open(SHELL).then(c => c.put(req, copy)); }
        return res;
      }).catch(() => hit);
      return hit || net;
    })
  );
});
