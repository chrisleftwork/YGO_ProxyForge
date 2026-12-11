<div align="center">

[![Italiano](https://img.shields.io/badge/🇮🇹_Italiano-IT-1e293b?style=flat-square)](./README.md)
[![English](https://img.shields.io/badge/🇬🇧_English-EN-1e293b?style=flat-square)](./README.en.md)
[![Français](https://img.shields.io/badge/🇫🇷_Français-FR-1e293b?style=flat-square)](./README.fr.md)
[![Deutsch](https://img.shields.io/badge/🇩🇪_Deutsch-aktiv-22c55e?style=flat-square)](./README.de.md)
[![Português](https://img.shields.io/badge/🇵🇹_Português-PT-1e293b?style=flat-square)](./README.pt.md)

# <picture><source media="(prefers-color-scheme: dark)" srcset="./assets/LogoLight.png"><source media="(prefers-color-scheme: light)" srcset="./assets/LogoDark.png"><img src="./assets/LogoDark.png" alt="YGO Edison Proxy Forge Logo" width="44" align="absmiddle" /></picture> YGO Edison Proxy Forge

**Druckfertige Yu-Gi-Oh! Edison-Format Proxies (2010 / Prä-Xyz) — 100 % statisch, mehrsprachig, ohne Build-Schritt.**

[![Live App](https://img.shields.io/badge/🚀_Live_App_öffnen-GitHub_Pages-10b981?style=for-the-badge)](https://gregoriocavulla.github.io/YGO_ProxyForge/)
[![Download Release](https://img.shields.io/badge/⬇️_Lokale_Version-Releases-f59e0b?style=for-the-badge)](https://github.com/GregorioCavulla/YGO_ProxyForge/releases/latest)
[![GitHub Stars](https://img.shields.io/github/stars/GregorioCavulla/YGO_ProxyForge?style=for-the-badge&color=eab308)](https://github.com/GregorioCavulla/YGO_ProxyForge/stargazers)
![Statisch](https://img.shields.io/badge/100%25-Statisches_HTML5_%2B_ES_Modules-3b82f6?style=for-the-badge)
![Mehrsprachig](https://img.shields.io/badge/Mehrsprachig-IT_%7C_EN_%7C_FR_%7C_DE_%7C_PT-22c55e?style=for-the-badge)
![Lizenz: MIT](https://img.shields.io/badge/Code_Lizenz-MIT-8b5cf6?style=for-the-badge)

</div>

---

**Ciao, liebe Duellanten!** 👋 *(Mit ❤️ in Italien entwickelt!)*

**YGO Edison Proxy Forge** erstellt gestochen scharfe Playtest-Proxies mit **350 DPI (`59 × 86 mm`)** direkt im Browser — ganz ohne Backend und mit konsequenter **Mehrsprachigkeit**.

👉 **[Web-App direkt auf GitHub Pages öffnen](https://gregoriocavulla.github.io/YGO_ProxyForge/)**

---

## 🌍 Von Grund auf mehrsprachig

- **🌐 5 Sprachen (`IT`, `EN`, `FR`, `DE`, `PT`):** Wechsle die gesamte Benutzeroberfläche und alle geladenen Karten jederzeit ohne Neuladen.
- **🧠 Sprachübergreifende Erkennung:** Füge gemischte Listen ein (`3 Blauäugiger w. Drache`, `2 Stardust Dragon`, `1 46986414`) — über **YGOPRODeck v7** werden automatisch alle Karten **in deiner gewählten Sprache** geladen.
- **🏷️ Vollständige Lokalisierung:** Übersetzt Typen, Subtypen, Zauber/Falle-Kopfzeilen (`[Zauberkarte]`, `[Fallenkarte]`), Attribut-Texte (`FINSTERNIS`, `LICHT`, `ZAUBER`, `FALLE`) sowie Umlaute (`ä, ö, ü, ß`) und Kapitälchen.

---

## ✨ Funktionen

- **🎯 Edison-Format (Prä-Xyz):** Alle 7 klassischen Rahmen (*Normal, Effekt, Ritual, Fusion, Synchro, Zauber, Falle*).
- **📥 Multi-Format-Import:** Freitext, **`.ydk`**-Dateien (Drag & Drop) und **`ydke://`**-Links.
- **🎨 5-Layer Canvas-Engine (`813 × 1185 px`):** Blocksatz im Effektfeld mit Auto-Skalierung, Stückzahl-Steuerung, alternativen/eigenen Artworks und Wasserzeichen.
- **🔖 Set-Code (`GPRX-DE001`, ...)** mit lokalem JSON-Register und optionaler Google-Sheets-Synchronisation.
- **🖨️ Druckfertiger PDF-Export (`jsPDF`):** Zentriertes Raster mit so vielen Karten, wie auf das Blatt passen (**A5** bis **A2**, **Letter**, **Legal**, **Tabloid**), Schnittmarken und **gespiegelte Duplexdruck-Rückseiten**.
- **✂️ Siser Print & Cut (experimentell):** optionale Siser-Passermarken im PDF und eine SVG-Schneidedatei mit den Kartenumrissen, um das gedruckte Blatt mit Leonardo Design Studio zu schneiden (Anleitung im [englischen README](./README.en.md)).

---

## 🐛 Fehler melden & Zukunftspläne

Einen Bug gefunden? **Erstelle gerne ein Issue auf GitHub** (oder nutze direkt den Button **"Bug / Issue melden"** oben in der Web-App!).

👉 **[Bug oder Feature-Wunsch auf GitHub melden](https://github.com/GregorioCavulla/YGO_ProxyForge/issues)**

Aktuell konzentriert sich der Generator auf das **Edison-Format**, da ich dieses Format selbst spiele. Bei ausreichend Interesse und freiwilliger Unterstützung für die Open-Source-Entwicklung könnte ich die App künftig auch auf neuere Formate (**Xyz, Pendel, Link**) erweitern.

<div align="center">

[![Star auf GitHub](https://img.shields.io/badge/⭐_Star_auf_GitHub-181717?style=for-the-badge&logo=github)](https://github.com/GregorioCavulla/YGO_ProxyForge/stargazers)
[![Live App](https://img.shields.io/badge/🚀_Live_App_öffnen-GitHub_Pages-10b981?style=for-the-badge)](https://gregoriocavulla.github.io/YGO_ProxyForge/)
[![Bug melden](https://img.shields.io/badge/🐛_Bug_melden-Issues-ef4444?style=for-the-badge&logo=github)](https://github.com/GregorioCavulla/YGO_ProxyForge/issues)

</div>

---

## 🛠️ Schnelle Lokale Version (Empfohlen für > 54 Karten)

Bei großen Decks (**über 54 Karten**) kann die PDF-Erstellung im Browser mehrere Minuten dauern. Lade einfach die **lokale Version mit Python-Backend** unter **[Releases](https://github.com/GregorioCavulla/YGO_ProxyForge/releases/latest)** herunter (`YGO-ProxyForge-Windows.zip`, `YGO-ProxyForge-macOS.zip` oder `YGO-ProxyForge-Portable.zip`), entpacke das Archiv und starte **`YGO-ProxyForge.exe`** (oder `./start-local.sh` / `Start-Local-Windows.bat`).

---

## ⚖️ Rechtlicher Hinweis & Fair Use

Inoffizielles Fan-Projekt ausschließlich für privates **Playtesting** (`PROXY - NOT FOR TOURNAMENT USE`). Nicht mit Konami Digital Entertainment, Studio Dice, Shueisha oder Kazuki Takahashi verbunden. Kartendaten und Artworks stammen dynamisch aus der öffentlichen [YGOPRODeck API](https://ygoprodeck.com/api-guide/). Eigener Quellcode unter der [MIT-Lizenz](./LICENSE).

