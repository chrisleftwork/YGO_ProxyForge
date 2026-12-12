<div align="center">

[![Italiano](https://img.shields.io/badge/🇮🇹_Italiano-IT-1e293b?style=flat-square)](./README.md)
[![English](https://img.shields.io/badge/🇬🇧_English-active-22c55e?style=flat-square)](./README.en.md)
[![Français](https://img.shields.io/badge/🇫🇷_Français-FR-1e293b?style=flat-square)](./README.fr.md)
[![Deutsch](https://img.shields.io/badge/🇩🇪_Deutsch-DE-1e293b?style=flat-square)](./README.de.md)
[![Português](https://img.shields.io/badge/🇵🇹_Português-PT-1e293b?style=flat-square)](./README.pt.md)

# <picture><source media="(prefers-color-scheme: dark)" srcset="./assets/LogoLight.png"><source media="(prefers-color-scheme: light)" srcset="./assets/LogoDark.png"><img src="./assets/LogoDark.png" alt="YGO Edison Proxy Forge Logo" width="44" align="absmiddle" /></picture> YGO Edison Proxy Forge

**Print-ready Yu-Gi-Oh! Edison Format (2010 / Pre-Xyz) playtest proxies — 100% static, deeply multilingual, zero build step.**

[![Live App](https://img.shields.io/badge/🚀_Open_Live_App-GitHub_Pages-10b981?style=for-the-badge)](https://gregoriocavulla.github.io/YGO_ProxyForge/)
[![Download Release](https://img.shields.io/badge/⬇️_Download_Local_Version-Releases-f59e0b?style=for-the-badge)](https://github.com/GregorioCavulla/YGO_ProxyForge/releases/latest)
[![GitHub Stars](https://img.shields.io/github/stars/GregorioCavulla/YGO_ProxyForge?style=for-the-badge&color=eab308)](https://github.com/GregorioCavulla/YGO_ProxyForge/stargazers)
![Static](https://img.shields.io/badge/100%25-Static_HTML5_%2B_ES_Modules-3b82f6?style=for-the-badge)
![Multilingual](https://img.shields.io/badge/Multilingual-IT_%7C_EN_%7C_FR_%7C_DE_%7C_PT-22c55e?style=for-the-badge)
![License: MIT](https://img.shields.io/badge/Code_License-MIT-8b5cf6?style=for-the-badge)

</div>

---

**Ciao, fellow duelists!** 👋 *(Built with ❤️ from Italy!)*

Want to brew and playtest Edison Format decks (*Blackwing*, *Vayu Turbo*, *Frog Monarch*, *Quickdraw*) at the kitchen table without spending a small fortune or wrestling with blurry screenshots? **YGO Edison Proxy Forge** turns any decklist into crisp **350 DPI (`59 × 86 mm`)** playtest proxies directly in your browser — with **no backend, no build step, and full multilingual support**.

👉 **[Launch the Web App directly on GitHub Pages](https://gregoriocavulla.github.io/YGO_ProxyForge/)**

---

## 🌍 Built Multilingual From the Ground Up

Unlike most proxy generators locked to English only, **YGO Edison Proxy Forge** treats **5 languages (`EN` default, `IT`, `FR`, `DE`, `PT`)** as first-class citizens across every part of the card:

- **🌐 Instant Language Switching:** Toggle the entire UI and every loaded card between **Italian, English, French, German, and Portuguese** without reloading the page.
- **🧠 Smart Cross-Language Lookup:** Paste a mixed-language list (e.g. `3 Drago Bianco Occhi Blu`, `2 Stardust Dragon`, `1 46986414`, `1 Force de Miroir`) and the **YGOPRODeck v7** client resolves each entry and outputs **every card in your selected target language**.
- **🏷️ Full Card Anatomy Localization:** Automatically translates Monster Types & Subtypes (`[Bestia Alata / Effetto]`, `[Spellcaster / Synchro]`), Spell/Trap headers (`[Carta Magia]`, `[Carte Piège]`, `[Zauberkarte]`), and overlays localized Attribute labels (`OSCURITÀ`, `DARK`, `TÉNÈBRES`, `FINSTERNIS`, `TREVAS`) onto the attribute sphere.
- **🔤 Accented Glyphs & Exact Casing:** Full native accent support (`à è é ì ò ù â ê î ô û ä ö ü ç ã õ...`). Names, type lines and Spell/Trap headers print exactly as written: capitals at full height, every other letter in small caps, nothing recased.

---

## ✨ Core Features

- **🎯 Edison Format First (Pre-Xyz):** Built around the 7 Edison-era layouts (*Normal, Effect, Ritual, Fusion, Synchro, Spell, Trap*), and also draws Xyz, Pendulum, Link, Token, Skill and Egyptian God cards.
- **📥 Multi-Format Deck Import:**
  - Free-form text lists (supports quantities and alternate artwork index `[1]`, `[2]`, ...).
  - **`.ydk`** files (drag & drop or file picker).
  - **`ydke://`** links (Base64 little-endian `Main / Extra / Side` decoding).
  - Import options: include or leave out the side deck, and replace the current list or add the new cards after it.
  - Every artwork of each card is loaded. For cards with more than one, choose **Standard**, **Alternate**, or **Ask**, which opens a chooser with a thumbnail of each artwork.
- **🎨 5-Layer HTML5 Canvas Engine (`813 × 1185 px`):**
  - Justified effect box layout: long texts shrink step by step, down to 13 px (11 px in the Pendulum effect box).
  - **Text that does not fit:** under the Effect text and Pendulum effect boxes, ✎ and the card creator say how many lines fit. Text still too long at the smallest size turns that line amber and offers **Shrink to fit** (tighter line spacing, letters at the same size) or **Print without these lines** (asked again when the text or layout changes); **Undo** takes the choice back. A card that loses lines with no choice shows ⚠ on its tile, and **Generate & Download PDF** first lists those cards: edit one, shrink them, print them without those lines, or cancel.
  - Per-card live controls: quantity `−`/`+`, alternate artwork switcher (`‹ 1/N ›`), local custom artwork upload, ✎ to edit the card, and ⧉ to duplicate it.
  - Built-in proxy watermark (bottom-right or diagonal across the artwork).
- **📝 Wording Options:** English Spell cards can say "Magic", like older cards. Normal monsters leave "Normal" off their type line (the yellow frame already shows it) unless you tick the option that puts it back.
- **✏️ Card Editor & Card Creator:**
  - ✎, or a click on the card itself, opens an edit dialog with a live preview: name, type line, effect and Pendulum text, ATK/DEF, Attribute, Level/Rank, Pendulum Scales, Link Arrows and Rating, and the Spell/Trap icon. Edits apply to every copy and to the PDF, and each field has its own reset.
  - Monster type lines have slots for the Type, Summon, Pendulum, Ability, Tuner and Effect/Normal parts, filled from the language's words. You can still type any line by hand.
  - **+ Custom Card** builds a card from scratch in any frame the app draws, plus Dark Synchro and Legendary, with your own artwork. The type line slots offer only the words the chosen card type prints, and the line adapts when you change the type. A card with several artworks gets a `‹ 1/N ›` switcher in the creator to pick one. **+ Monster Token** and **+ Non-monster Token** add blank Tokens.
  - ⧉ adds a card again with another of its artworks, and duplicates keep to different artworks, so one deck can print several artworks of a card; it can also open the card creator starting from that card, with its text, edits and artwork.
- **🔖 Custom Set Identifier (`GPRX-IT001`, `GPRX-EN001`, ...):**
  - Assigns an incremental set code per unique card, adapts the 2-letter language tag dynamically, persists locally (`localStorage` / `catalog.json`), and supports optional Google Sheets sync.
- **🏅 Edition, Set Code & Passcode:** the Proxy Watermark panel sets the edition every card prints under its artwork (*1st Edition* with its raised "st", *LIMITED EDITION*, *SPEED DUEL*, *DUEL TERMINAL* or your own text) and whether its set code and passcode are the original ones, hidden or your own text. In ✎ a card can choose its own, and its own watermark text or none. Pendulum cards print them where real Pendulum cards do.
- **🖨️ Print-Ready PDF Export (`jsPDF`):**
  - Centered grid with as many cards as fit on the sheet (**A5** to **A2**, **Letter**, **Legal**, **Tabloid**), exact `59 × 86 mm` card proportions, scale (70–130%) and card gap (0–10 mm) sliders, corner crop marks, print bleed, an optional cut border (0.5 or 1 mm), an optional 10 mm printer safety margin (off by default), and lossless PNG fronts.
  - **Mirrored Duplex Backs:** pick one of nine backs from thumbnails (TCG, OCG, Korean, Proxy Forge, Classic, Original, Master Duel, Hieroglyphs, Anime) or upload your own, with horizontally mirrored columns (first ↔ last) for clean double-sided printing.
  - **Print Preview:** the **Cards / Print preview** switch shows the sheets the PDF will print, each front followed by its mirrored back when a back is chosen.
- **✂️ Siser Print & Cut (Experimental):** optional Siser registration marks in the PDF and an SVG cut file of the card outlines, to cut the printed sheet with Leonardo Design Studio (see below).
- **🌗 Colour Themes:** the toolbar's theme menu switches the interface between Proxy Forge (default), Duel Disk, Millennium, Duel Table, Binder and Original. Cards and PDFs look the same under every theme.
- **💾 Saved Settings:** **Save settings** at the end of the sidebar keeps the sidebar's settings for your next visit, and downloading a PDF or cut file saves them too. They are kept in your browser, for the address you opened the app at, and never leave it. With the local version (see below), **Generate & Download PDF** sends the cards (their text, edits and any uploaded artwork), the card back and the PDF options to the Python backend running on your own computer, which builds the PDF; the online app builds it in your browser. **Reset to saved** and **Reset to defaults** undo your changes. An uploaded card back is not kept.

---

## 🐛 Bugs, Feedback & Future Formats

Found a layout glitch, missing translation, or weird card interaction? **Please open an issue on GitHub** (you can also use the quick **"Report a Bug / Issue"** button right at the top of the web app!).

👉 **[Report a Bug or Suggest a Feature](https://github.com/GregorioCavulla/YGO_ProxyForge/issues)**

### 🔮 Roadmap & Voluntary Support
The generator is built around **Edison Format (Pre-Xyz)** — simply because **that's the format I play**!  
It now also draws **Xyz, Pendulum, Link, Skill and Egyptian God** cards. If one of them prints wrong, please open an issue.

> *Note: Any future voluntary tips/donations strictly support open-source coding time and tool maintenance — never the sale of cards, proxies, or copyrighted assets.*

<div align="center">

[![Star on GitHub](https://img.shields.io/badge/⭐_Star_on_GitHub-181717?style=for-the-badge&logo=github)](https://github.com/GregorioCavulla/YGO_ProxyForge/stargazers)
[![Open Live App](https://img.shields.io/badge/🚀_Open_Live_App-GitHub_Pages-10b981?style=for-the-badge)](https://gregoriocavulla.github.io/YGO_ProxyForge/)
[![Report a Bug](https://img.shields.io/badge/🐛_Report_a_Bug-Issues-ef4444?style=for-the-badge&logo=github)](https://github.com/GregorioCavulla/YGO_ProxyForge/issues)

</div>

---

## 🛠️ Fast Local Version (Recommended for > 54 cards)

The GitHub Pages web app generates PDFs directly inside your browser, which can take several minutes for large decks (**> 54 cards**).  
To export large decks in **a few seconds**, download the **local version with Python backend (Pillow + ReportLab)** from **[GitHub Releases](https://github.com/GregorioCavulla/YGO_ProxyForge/releases/latest)**:

### 1️⃣ Ready-to-run Bundle (Windows / macOS — no Python needed)
1. Go to **[GitHub Releases](https://github.com/GregorioCavulla/YGO_ProxyForge/releases/latest)** and download `YGO-ProxyForge-Windows.zip` (or `YGO-ProxyForge-macOS.zip`).
2. Extract the `.zip` archive.
3. Double-click **`YGO-ProxyForge.exe`**: your browser will automatically open `http://127.0.0.1:8000` (keep the console window open while using the app).

### 2️⃣ Portable / Linux / From Source (Python 3.10+)
Download `YGO-ProxyForge-Portable.zip` from Releases (or clone the repo) and run:
- **Windows:** double-click **`Start-Local-Windows.bat`**
- **macOS / Linux:**
```bash
chmod +x start-local.sh
./start-local.sh
```
*(Automatically sets up `.venv`, installs dependencies on first launch, and opens the app in your browser).*

---

## ✂️ Siser Print & Cut (Experimental)

Print the PDF on your own printer, then cut the cards with a Siser cutter in **Leonardo Design Studio (LDS)**. The PDF carries copies of LDS's *Page Marks* for the cutter's camera, and the cut file holds the card outlines at their place on the sheet.

1. Turn on **Siser Print & Cut registration marks**, keep **Print bleed** on and a **Card gap** of at least 1 mm. Download the PDF and the cut file without changing any setting in between.
2. Print the PDF at actual size (100%), with borderless printing off.
3. In LDS, create a page of the same paper size and turn on **Print and Cut Job** with **Page Marks**.
4. Import the cut file as **Artwork Only** (*Editable Artwork* in the LDS 1.1.8 manual), not as Print and Cut and not as Cut only.
5. Place the import at X 0, Y 0, or centre it on the page. Delete the page outline and set the card outlines to **Cut**.
6. Load the printed sheet and cut. The same job serves every sheet of the PDF.
7. Test on plain paper first. If the cuts are offset, run the cutter's calibration.

> *This workflow is experimental and is not supported by Siser. The mark measurements come from the [MTGProxyPrinter-Siser](https://github.com/bigntazt/MTGProxyPrinter-Siser/blob/siser-dev/doc/architecture/siser-page-marks.md) project by bigntazt, whose sheets with these marks cut the same as an LDS-printed sheet on Letter (Siser Juliet, LDS 1.1.31); an A4 sheet with landscape artwork also cut cleanly. Other sizes, portrait A4 and the Siser Romeo are untested. The Juliet reads marks across at most 282 mm, so A3 and A2 sheets do not fit.*

---

## ⚖️ Legal & Fair Use Notice

- **Unofficial Fan Project:** **YGO Edison Proxy Forge** is an independent, free, open-source software utility created solely for **casual home playtesting, cube drafting, and deck prototyping**. It is **not** affiliated with, endorsed by, sponsored by, or associated with Konami Digital Entertainment, Konami Group Corporation, Studio Dice, Shueisha, or Kazuki Takahashi.
- **Trademarks & Card Data:** *Yu-Gi-Oh!* and all related card names, mechanics, and artwork remain the intellectual property of their respective copyright and trademark holders. Card metadata and artwork are retrieved dynamically from the public [YGOPRODeck API](https://ygoprodeck.com/api-guide/). The app and its downloads include two small tables built from card text: `token_stats.json` (Attribute, Level, ATK and DEF of 102 Tokens, read from YGOPRODeck card text by `tools/gen_token_stats.py`) and `edison_errata.json` (the pre-errata English text of 90 cards).
- **Card Back Credits:** The official TCG, OCG and Korean card back images come from [Yugipedia](https://yugipedia.com). The Master Duel, hieroglyph and anime backs come from the [yugioh-proxy](https://github.com/lucasfrag/yugioh-proxy) project.
- **Non-Commercial & No Tournament Use:** Generated printouts are marked as non-official playtest proxies (`PROXY - NOT FOR TOURNAMENT USE` and custom `GPRX` set identifier). Never sell, trade, or use proxies generated by this tool in sanctioned or official tournaments.
- **Code License:** Original source code in this repository is licensed under the [MIT License](./LICENSE). Third-party assets, templates, and fonts remain subject to their respective owners' rights; if you are a rights holder with a concern, please open an issue on GitHub and it will be addressed promptly.