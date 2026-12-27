<div align="center">

[![Italiano](https://img.shields.io/badge/🇮🇹_Italiano-IT-1e293b?style=flat-square)](./README.it.md)
[![English](https://img.shields.io/badge/🇬🇧_English-EN-1e293b?style=flat-square)](./README.md)
[![Français](https://img.shields.io/badge/🇫🇷_Français-FR-1e293b?style=flat-square)](./README.fr.md)
[![Deutsch](https://img.shields.io/badge/🇩🇪_Deutsch-aktiv-22c55e?style=flat-square)](./README.de.md)
[![Português](https://img.shields.io/badge/🇵🇹_Português-PT-1e293b?style=flat-square)](./README.pt.md)

# <picture><source media="(prefers-color-scheme: dark)" srcset="./assets/LogoLight.png"><source media="(prefers-color-scheme: light)" srcset="./assets/LogoDark.png"><img src="./assets/LogoDark.png" alt="YGO Edison Proxy Forge Logo" width="44" align="absmiddle" /></picture> YGO Edison Proxy Forge

**Druckfertige Yu-Gi-Oh! Edison-Format Proxies (2010 / Prä-Xyz) — 100 % statisch, mehrsprachig, ohne Build-Schritt.**

[![Live App](https://img.shields.io/badge/🚀_Live_App_öffnen-GitHub_Pages-10b981?style=for-the-badge)](https://chrisleftwork.github.io/YGO_ProxyForge/)
[![Download Release](https://img.shields.io/badge/⬇️_Lokale_Version-Releases-f59e0b?style=for-the-badge)](https://github.com/chrisleftwork/YGO_ProxyForge/releases/latest)
[![GitHub Stars](https://img.shields.io/github/stars/GregorioCavulla/YGO_ProxyForge?style=for-the-badge&color=eab308)](https://github.com/GregorioCavulla/YGO_ProxyForge/stargazers)
![Statisch](https://img.shields.io/badge/100%25-Statisches_HTML5_%2B_ES_Modules-3b82f6?style=for-the-badge)
![Mehrsprachig](https://img.shields.io/badge/Mehrsprachig-IT_%7C_EN_%7C_FR_%7C_DE_%7C_PT-22c55e?style=for-the-badge)
![Lizenz: MIT](https://img.shields.io/badge/Code_Lizenz-MIT-8b5cf6?style=for-the-badge)

</div>

---

**Ciao, liebe Duellanten!** 👋 *(Mit ❤️ in Italien entwickelt!)*

**YGO Edison Proxy Forge** erstellt gestochen scharfe Playtest-Proxies mit **350 DPI (`59 × 86 mm`)** direkt im Browser — ganz ohne Backend und mit konsequenter **Mehrsprachigkeit**.

👉 **[Web-App direkt auf GitHub Pages öffnen](https://chrisleftwork.github.io/YGO_ProxyForge/)**

---

## 🌍 Von Grund auf mehrsprachig

- **🌐 5 Sprachen (`IT`, `EN`, `FR`, `DE`, `PT`):** Wechsle die gesamte Benutzeroberfläche und alle geladenen Karten jederzeit ohne Neuladen.
- **🧠 Sprachübergreifende Erkennung:** Füge gemischte Listen ein (`3 Blauäugiger w. Drache`, `2 Stardust Dragon`, `1 46986414`) — über **YGOPRODeck v7** werden automatisch alle Karten **in deiner gewählten Sprache** geladen.
- **🏷️ Vollständige Lokalisierung:** Übersetzt Typen, Subtypen, Zauber/Falle-Kopfzeilen (`[Zauberkarte]`, `[Fallenkarte]`), Attribut-Texte (`FINSTERNIS`, `LICHT`, `ZAUBER`, `FALLE`) sowie Umlaute (`ä, ö, ü, ß`). Namen, Typzeilen und Kopfzeilen werden genau so gedruckt, wie sie geschrieben sind: Großbuchstaben in voller Höhe, alle anderen Buchstaben als Kapitälchen, ohne Änderung der Groß- und Kleinschreibung.

---

## ✨ Funktionen

- **🎯 Edison-Format zuerst (Prä-Xyz):** Gebaut um die 7 Rahmen der Edison-Ära (*Normal, Effekt, Ritual, Fusion, Synchro, Zauber, Falle*), zeichnet außerdem Xyz-, Pendel-, Link-, Spielmarken-, Fertigkeits- und Ägyptische-Götter-Karten.
- **📥 Multi-Format-Import:** Freitext, **`.ydk`**-Dateien (Drag & Drop) und **`ydke://`**-Links, mit oder ohne Side Deck, als Ersatz der aktuellen Liste oder an sie angehängt.
- **🖼️ Artwork-Auswahl:** Alle Artworks jeder Karte werden geladen. Für Karten mit mehreren wählst du **Standard**, **Alternativ** oder **Fragen**, das ein Fenster mit einem Vorschaubild jedes Artworks öffnet.
- **🎨 5-Layer Canvas-Engine (`813 × 1185 px`):** Blocksatz im Effektfeld mit Auto-Skalierung, Stückzahl-Steuerung, alternativen/eigenen Artworks, Duplizieren von Karten (⧉) und Wasserzeichen.
- **📏 Text, der nicht passt:** Lange Texte werden schrittweise kleiner, bis 13 px (11 px im Pendeleffekt). Unter den Feldern **Effekttext** und **Pendeleffekt** zeigen ✎ und der Kartenersteller, wie viele Zeilen passen. Ist der Text auch in der kleinsten Größe zu lang, wird diese Zeile bernsteinfarben und bietet **Verkleinern, bis es passt** (engere Zeilen, gleich große Buchstaben) oder **Ohne diese Zeilen drucken** (wird erneut gefragt, wenn sich Text oder Layout ändern); **Rückgängig** nimmt die Wahl zurück. Eine Karte, die ohne Wahl Zeilen verliert, zeigt ⚠ auf ihrer Kachel, und **PDF erstellen & herunterladen** listet zuerst diese Karten auf: eine bearbeiten, sie verkleinern, sie ohne diese Zeilen drucken oder abbrechen.
- **📝 Textoptionen:** Englische Zauberkarten können „Magic“ sagen, wie ältere Karten. Normale Monster haben kein „Normal“ in der Typzeile (der gelbe Rahmen zeigt es schon), außer du aktivierst die Option, die es zurückbringt.
- **✏️ Karteneditor und Kartenersteller:** ✎, oder ein Klick auf die Karte selbst, öffnet ein Bearbeitungsfenster mit Live-Vorschau (Name, Typzeile, Texte, ATK/DEF, Eigenschaft, Stufe/Rang, Pendelbereiche, Linkpfeile und Link-Wert, Zauber/Falle-Symbol); jedes Feld hat sein eigenes Zurücksetzen, und Änderungen gelten für jede Kopie und das PDF. Die Typzeile von Monstern hat Felder für Typ, Beschwörung, Pendel, Fähigkeit, Empfänger und Effekt/Normal mit den Wörtern der gewählten Sprache; jede Zeile lässt sich weiterhin von Hand eingeben. **+ Eigene Karte** erstellt eine Karte von Grund auf in jedem Rahmen, den die App zeichnet, dazu Dark Synchro und Legendär, mit eigenem Artwork. Die Felder der Typzeile bieten nur die Wörter, die der gewählte Kartentyp druckt, und die Zeile passt sich an, wenn du den Typ wechselst. Hat die Karte mehrere Artworks, wählst du im Kartenersteller mit `‹ 1/N ›` eines davon. **+ Monster-Spielmarke** und **+ Nicht-Monster-Spielmarke** fügen leere Spielmarken hinzu. ⧉ fügt eine Karte mit einem anderen ihrer Artworks erneut hinzu, und Duplikate behalten verschiedene Artworks, sodass ein Deck mehrere Artworks einer Karte drucken kann; es kann auch den Kartenersteller ausgehend von dieser Karte öffnen, mit ihrem Text, ihren Änderungen und ihrem Artwork.
- **🔖 Set-Code (`GPRX-DE001`, ...)** mit lokalem JSON-Register und optionaler Google-Sheets-Synchronisation.
- **🏅 Auflage, Set-Code und Passcode:** Im Bereich Proxy-Wasserzeichen legst du die Auflage fest, die jede Karte unter ihrem Artwork druckt (*1st Edition* mit hochgestelltem „st“, *LIMITED EDITION*, *SPEED DUEL*, *DUEL TERMINAL* oder ein eigener Text), und ob Set-Code und Passcode original, ausgeblendet oder ein eigener Text sind. In ✎ kann eine Karte eigene wählen, dazu einen eigenen Wasserzeichen-Text oder keinen. Pendelkarten drucken sie dort, wo echte Pendelkarten sie drucken.
- **🖨️ Druckfertiger PDF-Export (`jsPDF`):** Zentriertes Raster mit so vielen Karten, wie auf das Blatt passen (**A5** bis **A2**, **Letter**, **Legal**, **Tabloid**), Schieberegler für Skalierung (70–130 %) und Kartenabstand (0–10 mm), Schnittmarken, Anschnitt, optionalem Schnittrand (0,5 oder 1 mm), optionalem 10 mm Sicherheitsrand für den Drucker (standardmäßig aus) und **gespiegelten Duplexdruck-Rückseiten**, gewählt aus Vorschaubildern von neun Rückseiten (TCG, OCG, Koreanisch, Proxy Forge, Klassisch, Original, Master Duel, Hieroglyphen, Anime) oder einem eigenen Bild.
- **👁️ Druckvorschau:** Der Umschalter **Karten / Druckvorschau** zeigt die Blätter, die das PDF druckt, jede Vorderseite gefolgt von ihrer gespiegelten Rückseite, wenn eine Rückseite gewählt ist.
- **✂️ Siser Print & Cut (experimentell):** optionale Siser-Passermarken im PDF und eine SVG-Schneidedatei mit den Kartenumrissen, um das gedruckte Blatt mit Leonardo Design Studio zu schneiden (Anleitung im [englischen README](./README.md)).
- **🌗 Farbschemata:** Das Farbschema-Menü in der Werkzeugleiste wechselt die Oberfläche zwischen Proxy Forge (Standard), Duel Disk, Millennium, Duelltisch, Sammelalbum und Original. Karten und PDFs sehen in jedem Schema gleich aus.
- **💾 Gespeicherte Einstellungen:** **Einstellungen speichern** am Ende der Seitenleiste behält die Einstellungen der Seitenleiste für deinen nächsten Besuch, und auch das Herunterladen eines PDFs oder einer Schneidedatei speichert sie. Sie bleiben in deinem Browser, für die Adresse, unter der du die App geöffnet hast, und verlassen ihn nie. Mit der lokalen Version schickt **PDF erstellen & herunterladen** die Karten (ihren Text, ihre Änderungen und hochgeladene Artworks), die Rückseite und die PDF-Optionen an das Python-Backend auf deinem eigenen Computer, das das PDF erstellt; die Online-App erstellt es in deinem Browser. **Auf gespeicherte zurücksetzen** und **Auf Standardwerte zurücksetzen** machen deine Änderungen rückgängig. Eine hochgeladene Kartenrückseite wird nicht behalten.

---

## 🐛 Fehler melden & Zukunftspläne

Einen Bug gefunden? **Erstelle gerne ein Issue auf GitHub** (oder nutze direkt den Button **"Bug / Issue melden"** oben in der Web-App!).

👉 **[Bug oder Feature-Wunsch auf GitHub melden](https://github.com/GregorioCavulla/YGO_ProxyForge/issues)**

Der Generator ist um das **Edison-Format** gebaut, da ich dieses Format selbst spiele. Inzwischen zeichnet er auch **Xyz-, Pendel-, Link-, Fertigkeits- und Ägyptische-Götter-Karten**: Wird eine davon falsch gedruckt, erstelle bitte ein Issue.

<div align="center">

[![Star auf GitHub](https://img.shields.io/badge/⭐_Star_auf_GitHub-181717?style=for-the-badge&logo=github)](https://github.com/GregorioCavulla/YGO_ProxyForge/stargazers)
[![Live App](https://img.shields.io/badge/🚀_Live_App_öffnen-GitHub_Pages-10b981?style=for-the-badge)](https://chrisleftwork.github.io/YGO_ProxyForge/)
[![Bug melden](https://img.shields.io/badge/🐛_Bug_melden-Issues-ef4444?style=for-the-badge&logo=github)](https://github.com/GregorioCavulla/YGO_ProxyForge/issues)

</div>

---

## 🛠️ Schnelle Lokale Version (Empfohlen für > 54 Karten)

Bei großen Decks (**über 54 Karten**) kann die PDF-Erstellung im Browser mehrere Minuten dauern. Lade einfach die **lokale Version mit Python-Backend** unter **[Releases](https://github.com/chrisleftwork/YGO_ProxyForge/releases/latest)** herunter (`YGO-ProxyForge-Windows.zip`, `YGO-ProxyForge-macOS.zip` oder `YGO-ProxyForge-Portable.zip`), entpacke das Archiv und starte **`YGO-ProxyForge.exe`** (oder `./start-local.sh` / `Start-Local-Windows.bat`).

### 🖼️ Optional: verlustfreie Bilder für Hi-Fi

Die lokale App kann Rahmen, Eigenschaften, Symbole und die Rückseite „Original YGO“ auch verlustfrei verwenden. Der Quellbestand umfasst 401 Hi-Fi-Masterdateien mit etwa 141 MB vor der ZIP-Komprimierung. Der GitHub-Workflow erstellt bei einem Versions-Tag die Standard-ZIPs mit den Hi-Fi-Dateien. Bei einem manuellen Lauf wählt `omit_hifi` die `-NoHiFi`-Varianten. Mit `include_masters` kann bei beiden Varianten zusätzlich `YGO-ProxyForge-Masters.zip` erstellt werden. Lokale Builds enthalten standardmäßig die Hi-Fi-Dateien. `--omit-hifi` lässt sie weg, und der Befehl `masters` erstellt das separate ZIP. Die 141 MB bezeichnen die Bilddateien vor der Komprimierung, nicht die Größe des ZIP-Downloads oder der installierten App. Die App lädt den Download nie selbst herunter.

1. Entpacke das ZIP in einen neuen, leeren Ordner.
2. Kopiere die vier Ordner aus seinem `assets`-Ordner (`lossless attributes`, `lossless backs`, `lossless frames`, `lossless icons`) in den vorhandenen `assets`-Ordner der App. Ersetze den `assets`-Ordner selbst nicht.
   - Portable oder Quellcode: `assets` liegt neben `index.html`.
   - Windows- oder macOS-Paket: `assets` liegt neben `index.html`, im Ordner `_internal`.
3. Schließe die App, starte sie erneut und lade die Seite neu.

Der Schalter **Lo-Fi / Hi-Fi** ist immer neben dem Menü „Farbschema“ sichtbar. Fehlt ein Hi-Fi-Bild, verwendet die betroffene Karte dafür das passende Lo-Fi-Bild und zeigt eine Warnung.

---

## ⚖️ Rechtlicher Hinweis & Fair Use

Inoffizielles Fan-Projekt ausschließlich für privates **Playtesting** (`PROXY - NOT FOR TOURNAMENT USE`). Nicht mit Konami Digital Entertainment, Studio Dice, Shueisha oder Kazuki Takahashi verbunden. Kartendaten und Artworks stammen dynamisch aus der öffentlichen [YGOPRODeck API](https://ygoprodeck.com/api-guide/). Die App und ihre Downloads enthalten zwei kleine Tabellen aus Kartentexten: `token_stats.json` (Eigenschaft, Stufe, ATK und DEF von 102 Spielmarken, von `tools/gen_token_stats.py` aus den Kartentexten von YGOPRODeck gelesen) und `edison_errata.json` (der englische Text von 90 Karten vor ihrer Errata). Die offiziellen TCG-, OCG- und koreanischen Kartenrückseiten stammen von [Yugipedia](https://yugipedia.com), die Rückseiten Master Duel, Hieroglyphen und Anime aus dem Projekt [yugioh-proxy](https://github.com/lucasfrag/yugioh-proxy). Eigener Quellcode unter der [MIT-Lizenz](./LICENSE).

Einige Kartenrahmen und -ränder, Link-Grafiken und Eigenschaftssymbole verwenden Material aus dem Projekt **ygocarder**. Das Projekt dankt Grezar, 9558able, SlackerMagician und icycatelf in seiner README für die bereitgestellten Vorlagen. [Bildnachweise](./assets/CREDITS.txt)
