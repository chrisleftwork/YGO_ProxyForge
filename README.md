<div align="center">

[![Italiano](https://img.shields.io/badge/🇮🇹_Italiano-IT-1e293b?style=flat-square)](./README.it.md)
[![English](https://img.shields.io/badge/🇬🇧_English-active-22c55e?style=flat-square)](./README.md)
[![Français](https://img.shields.io/badge/🇫🇷_Français-FR-1e293b?style=flat-square)](./README.fr.md)
[![Deutsch](https://img.shields.io/badge/🇩🇪_Deutsch-DE-1e293b?style=flat-square)](./README.de.md)
[![Português](https://img.shields.io/badge/🇵🇹_Português-PT-1e293b?style=flat-square)](./README.pt.md)

# <picture><source media="(prefers-color-scheme: dark)" srcset="./assets/LogoLight.png"><source media="(prefers-color-scheme: light)" srcset="./assets/LogoDark.png"><img src="./assets/LogoDark.png" alt="YGO Edison++ Proxy Forge Logo" width="44" align="absmiddle" /></picture> YGO Edison++ Proxy Forge

**Print-ready Yu-Gi-Oh! proxies for Edison Format (2010 / Pre-Xyz), with support for modern formats — multilingual, runs in your browser or on your own computer.**

[![Live App](https://img.shields.io/badge/🚀_Open_Live_App-GitHub_Pages-10b981?style=for-the-badge)](https://chrisleftwork.github.io/YGO_ProxyForge/)
[![Download Release](https://img.shields.io/badge/⬇️_Download_Local_Version-Releases-f59e0b?style=for-the-badge)](https://github.com/chrisleftwork/YGO_ProxyForge/releases/latest)
[![Forked from](https://img.shields.io/badge/Forked_from-GregorioCavulla%2FYGO__ProxyForge-181717?style=for-the-badge&logo=github)](https://github.com/GregorioCavulla/YGO_ProxyForge)
![Multilingual](https://img.shields.io/badge/Multilingual-IT_%7C_EN_%7C_FR_%7C_DE_%7C_PT-22c55e?style=for-the-badge)
![License: MIT](https://img.shields.io/badge/Code_License-MIT-8b5cf6?style=for-the-badge)

</div>

---

**Ciao, fellow duelists!** 👋 _(Built with ❤ from Italy! & extended with care & consideration from Cali 🏝)_

Want to brew and playtest Edison Format decks (*Blackwing*, *Vayu Turbo*, *Frog Monarch*, *Quickdraw*) at the kitchen table without spending a small fortune or wrestling with blurry screenshots? **YGO Edison Proxy Forge** turns any decklist into crisp **350 DPI (`59 × 86 mm`)** playtest proxies, drawn card by card in five languages.

This repository is an **extended fork** of [YGO Edison Proxy Forge](https://github.com/GregorioCavulla/YGO_ProxyForge) by **Gregorio Cavulla**. His app is the foundation: the multilingual card engine, the canvas renderer, deck import, the PDF export and the local Python server are all his work. I'm [Chris](https://github.com/chrisleftwork), and this fork adds a lot on top of it, listed in **[What this fork adds](#-what-this-fork-adds)** just below. Everything the original does, this fork still does.

👉 **[Launch this fork's web app on GitHub Pages](https://chrisleftwork.github.io/YGO_ProxyForge/)**, or download the local version from **[Releases](https://github.com/chrisleftwork/YGO_ProxyForge/releases/latest)** for big decks (see **Fast Local Version** below). Gregorio's original app is still at [gregoriocavulla.github.io/YGO_ProxyForge](https://gregoriocavulla.github.io/YGO_ProxyForge/).

---

## 🧩 What this fork adds

### 🔁 Ported from yugioh-proxy

Several features come from another proxy app I like and use: [**yugioh-proxy**](https://github.com/lucasfrag/yugioh-proxy) by **lucasfrag** ([live app](https://yugioh-proxy.pages.dev)). It was my inspiration for what to bring into Proxy Forge. yugioh-proxy prints card scans, while Proxy Forge draws every card itself, so the *behaviour* was rebuilt here rather than the code copied. The Master Duel, hieroglyph and anime card backs and the colour theme palettes do come from yugioh-proxy.

- **📥 Import options:** include or leave out the side deck, and replace the current list or add new cards after it. Works for text lists, `.ydk` files and `ydke://` links.
- **🖼️ Every artwork, and a choice of which:** each card loads all of its artworks. For cards with more than one, pick **Standard**, **Alternate** or **Ask**, which opens a chooser with a thumbnail of every artwork.
- **🖨️ Print settings:** paper sizes from **A5 to A2**, plus **Letter**, **Legal** and **Tabloid**, with the grid worked out from the paper instead of a fixed 3 × 3. Card scale (70–130%) and card gap (0–10 mm) sliders, an optional 10 mm printer safety margin and an optional cut border (0.5 or 1 mm).
- **🂠 Card back picker:** nine backs to choose from as thumbnails (TCG, OCG, Korean, Proxy Forge, Classic, Original, Master Duel, Hieroglyphs, Anime), or upload your own.
- **👁️ Print preview:** a **Cards / Print preview** switch shows the sheets the PDF will print, each front followed by its mirrored back.
- **🌗 Colour themes:** Duel Disk, Millennium, Duel Table, Binder and Original, alongside the default Proxy Forge look. Cards and PDFs print the same under every theme.

### 🛠️ Built new in this fork

- **💎 Lo-Fi / Hi-Fi card images:** an optional switch between the standard images and lossless masters. See [Lo-Fi and Hi-Fi](#-lo-fi-and-hi-fi) below.
- **🃏 Modern frames:** besides the 7 Edison-era layouts, the app now draws Xyz, Pendulum, Link (all 255 arrow combinations), Token, Skill and Egyptian God cards.
- **✏️ Card editor:** ✎, or a click on a card, opens an editor with a live preview for name, type line, effect and Pendulum text, ATK/DEF, Attribute, Level/Rank, Pendulum Scales, Link Arrows and Rating, and the Spell/Trap icon. Edits apply to every copy and to the PDF, and each field has its own reset. Type lines have slots (Type, Summon, Pendulum, Ability, Tuner, Effect/Normal) filled from the chosen language's words.
- **➕ Card creator:** **+ Custom Card** builds a card from scratch in any frame the app draws, plus Dark Synchro and Legendary, with your own artwork. **+ Monster Token** and **+ Non-monster Token** add blank Tokens.
- **⧉ Duplicate with another artwork:** add a card again with a different artwork, so one deck can print several artworks of the same card, or start a custom card from it.
- **📏 Text that does not fit:** ✎ and the creator say how many lines fit. When text is too long even at the smallest size, choose **Shrink to fit** or **Print without these lines**, and **Generate & Download PDF** lists any card still losing lines before it prints.
- **🏅 Edition, set code and passcode:** print *1st Edition*, *LIMITED EDITION*, *SPEED DUEL*, *DUEL TERMINAL* or your own text under the artwork, and keep, hide or replace the set code and passcode, for the whole deck or per card.
- **📝 Wording options:** English Spell cards can say "Magic" like older cards, and Normal monsters can leave "Normal" off the type line.
- **🔤 Exact casing:** names, type lines and Spell/Trap headers print as written, capitals at full height and every other letter in small caps.
- **✂️ Siser Print & Cut (experimental):** registration marks in the PDF and an SVG cut file, for cutting printed sheets on a Siser cutter. See **Siser Print & Cut** below.
- **💾 Saved settings:** **Save settings** keeps the sidebar's settings in your browser for next time, with **Reset to saved** and **Reset to defaults**.
- **📦 Release builds** include the Hi-Fi masters by default. A manual workflow run can create the smaller `-NoHiFi` ZIPs and add the optional Masters ZIP. The local package tool uses the same variants. See [How the downloads are built](#-how-the-downloads-are-built).
- **🌍 All of it in five languages:** every new control, dialog and help text is translated into English, Italian, French, German and Portuguese.

---

## 💎 Lo-Fi and Hi-Fi

Proxy Forge draws each card from image layers: the frame, the Attribute, the Level and Spell/Trap icons, and the card back. These come in two qualities.

| | **Lo-Fi** (default) | **Hi-Fi** (optional) |
| --- | --- | --- |
| Frames | 421 × 614 px, lossy WebP | 813 × 1185 px, lossless WebP |
| Attributes, icons, Original YGO back | Standard files | Lossless masters |
| Size | Ships with every download | 401 Hi-Fi master files, about 141 MB before ZIP compression. This is the image set, not the size of a download or installed app. |
| Speed | Faster loading | Loading may take longer |

Both draw onto the same 813 × 1185 px card, so card size, text layout, bleed, crop marks and the cut file are identical in both modes. Card artwork and PDF compression don't change either. Hi-Fi only swaps in sharper source images for the frame layers.

**How the switch works**

- The **Lo-Fi / Hi-Fi** switch is always visible next to the Theme menu. If a Hi-Fi image is missing, the affected card uses its Lo-Fi image for that part and shows a warning.
- Every page starts in Lo-Fi. Switching redraws the cards, the editor preview, the print preview and both PDF paths without reloading your deck.

**Getting the Hi-Fi files**

- **Using a default ZIP or default static build?** The Hi-Fi files are included.
- **Cloned the repository?** The four `assets/lossless …` folders contain the Hi-Fi files.
- **Adding Hi-Fi to a `-NoHiFi` package?** Use a matching `YGO-ProxyForge-Masters.zip` from a [release](https://github.com/chrisleftwork/YGO_ProxyForge/releases/latest) that offers it, or build it locally with `tools/package_runtime.py masters`.
  1. Unzip it into a new, empty folder.
  2. Copy the four folders inside its `assets` folder (`lossless attributes`, `lossless backs`, `lossless frames`, `lossless icons`) into the app's existing `assets` folder. Don't replace the `assets` folder itself.
     - Portable or source: `assets` is next to `index.html`.
     - Windows or macOS bundle: `assets` is next to `index.html`, inside `_internal`.
  3. Close the app, start it again and reload the page.

The app never downloads the pack for you.

---

## 📦 How the downloads are built

Releases are built by GitHub Actions from [`.github/workflows/release.yml`](./.github/workflows/release.yml).

- A **version-tag push** such as `v1.2.3` selects the default set from that commit. `YGO-ProxyForge-Windows.zip` and `YGO-ProxyForge-macOS.zip` are native bundles. `YGO-ProxyForge-Portable.zip` includes the app source and its launchers for Python 3.10+. All three include the Hi-Fi masters.
- A **manual workflow run** (Actions → *Build & Publish Local Release*) uses an existing version tag on the selected commit. Turn on `omit_hifi` for `YGO-ProxyForge-Windows-NoHiFi.zip`, `YGO-ProxyForge-macOS-NoHiFi.zip`, and `YGO-ProxyForge-Portable-NoHiFi.zip`. Turn on `include_masters` to also build `YGO-ProxyForge-Masters.zip` with either variant.
- For **local builds**, `tools/package_runtime.py build` reads a committed source. Use `--omit-hifi` to omit the masters. The `static` target stages a tree, and the `masters` command builds the separate optional ZIP.
- Native workflow builds use pinned wheels in fresh Python 3.12 environments. The package tool checks the delivered files against the manifest for the selected variant.
- **Check an existing release tag:** For a local-only check, resolve an existing tag with `git rev-parse --verify 'refs/tags/<tag>^{commit}'` and compare its full SHA with the reviewed commit. To check the remote tag, run `python3 -B tools/package_runtime.py check-tag --tag '<existing-version-tag>' --sha '<reviewed-commit>'`; it requires network access and updates local `FETCH_HEAD`, while leaving local tags and the remote unchanged. It stops if the tag is missing or names another commit. Neither check creates or pushes a tag or publishes a release. The workflow checks the remote tag before packaging and again before attaching files.

**Regenerating assets** (only needed to change the artwork, not to run the app): `tools/gen_link_frames.py` builds the 255 Link frames from the designer's SVG, with `--lossless` for the Hi-Fi set; `tools/gen_back_thumbs.py` makes the back picker thumbnails; `tools/gen_token_stats.py` rebuilds `token_stats.json`. Each script explains its setup at the top of the file.

**Tests** for the Lo-Fi / Hi-Fi work are in `tests/lossless`: run the server tests with `.venv/bin/python -m unittest discover -s tests/lossless` and the browser tests with `node --test tests/lossless/`.

---

## 🌍 Built Multilingual From the Ground Up

Unlike most proxy generators locked to English only, **YGO Edison Proxy Forge** treats **5 languages (`EN` default, `IT`, `FR`, `DE`, `PT`)** as first-class citizens across every part of the card:

- **🌐 Instant Language Switching:** Toggle the entire UI and every loaded card between **Italian, English, French, German, and Portuguese** without reloading the page.
- **🧠 Smart Cross-Language Lookup:** Paste a mixed-language list (e.g. `3 Drago Bianco Occhi Blu`, `2 Stardust Dragon`, `1 46986414`, `1 Force de Miroir`) and the **YGOPRODeck v7** client resolves each entry and outputs **every card in your selected target language**.
- **🏷️ Full Card Anatomy Localization:** Automatically translates Monster Types & Subtypes (`[Bestia Alata / Effetto]`, `[Spellcaster / Synchro]`), Spell/Trap headers (`[Carta Magia]`, `[Carte Piège]`, `[Zauberkarte]`), and overlays localized Attribute labels (`OSCURITÀ`, `DARK`, `TÉNÈBRES`, `FINSTERNIS`, `TREVAS`) onto the attribute sphere.
- **🔤 Accented Glyphs:** Full native accent support (`à è é ì ò ù â ê î ô û ä ö ü ç ã õ...`).

---

## ✨ Core Features (from the original)

- **🎯 Edison Format First (Pre-Xyz):** Built around the 7 Edison-era layouts (*Normal, Effect, Ritual, Fusion, Synchro, Spell, Trap*).
- **📥 Multi-Format Deck Import:** free-form text lists (with quantities and an artwork index `[1]`, `[2]`, ...), **`.ydk`** files (drag & drop or file picker) and **`ydke://`** links.
- **🎨 5-Layer HTML5 Canvas Engine (`813 × 1185 px`):** justified effect text that shrinks step by step to fit, per-card controls (quantity `−`/`+`, artwork switcher `‹ 1/N ›`, your own artwork upload) and a built-in proxy watermark.
- **📜 Pre-errata text:** a per-card errata toggle with the original English text of 90 Edison-era cards.
- **🔖 Custom Set Identifier (`GPRX-IT001`, `GPRX-EN001`, ...):** an incremental set code per unique card, saved locally (`localStorage` / `catalog.json`), with optional Google Sheets sync.
- **🖨️ Print-Ready PDF Export (`jsPDF`):** exact `59 × 86 mm` cards, crop marks, print bleed, lossless PNG fronts and **horizontally mirrored duplex backs** for clean double-sided printing.
- **⚡ Local Python backend:** a FastAPI + Pillow + ReportLab server that builds large PDFs in seconds.

---

## 🛠️ Fast Local Version (Recommended for > 54 cards)

The browser builds PDFs itself, which can take several minutes for large decks (**> 54 cards**). The **local version with its Python backend (Pillow + ReportLab)** exports large decks in **a few seconds**. Download it from **[GitHub Releases](https://github.com/chrisleftwork/YGO_ProxyForge/releases/latest)**:

### 1️⃣ Ready-to-run Bundle (Windows / macOS — no Python needed)
1. Go to **[GitHub Releases](https://github.com/chrisleftwork/YGO_ProxyForge/releases/latest)** and download `YGO-ProxyForge-Windows.zip` (or `YGO-ProxyForge-macOS.zip`).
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
*(Automatically sets up `.venv`, installs dependencies on first launch, and opens the app in your browser.)*

Want the Hi-Fi images too? See [Getting the Hi-Fi files](#-lo-fi-and-hi-fi).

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

## 🐛 Bugs & Feedback

Found a problem with something this fork added (anything in [What this fork adds](#-what-this-fork-adds))? Please **[open an issue on this fork](https://github.com/chrisleftwork/YGO_ProxyForge/issues)**. For the original app, use [Gregorio's issue tracker](https://github.com/GregorioCavulla/YGO_ProxyForge/issues).

---

## ⚖️ Legal & Fair Use Notice

- **Unofficial Fan Project:** **YGO Edison Proxy Forge** is an independent, free, open-source software utility created solely for **casual home playtesting, cube drafting, and deck prototyping**. It is **not** affiliated with, endorsed by, sponsored by, or associated with Konami Digital Entertainment, Konami Group Corporation, Studio Dice, Shueisha, or Kazuki Takahashi.
- **Trademarks & Card Data:** *Yu-Gi-Oh!* and all related card names, mechanics, and artwork remain the intellectual property of their respective copyright and trademark holders. Card metadata and artwork are retrieved dynamically from the public [YGOPRODeck API](https://ygoprodeck.com/api-guide/). The app and its downloads include two small tables built from card text: `token_stats.json` (Attribute, Level, ATK and DEF of 102 Tokens, read from YGOPRODeck card text by `tools/gen_token_stats.py`) and `edison_errata.json` (the pre-errata English text of 90 cards).
- **Non-Commercial & No Tournament Use:** Generated printouts are marked as non-official playtest proxies (`PROXY - NOT FOR TOURNAMENT USE` and custom `GPRX` set identifier). Never sell, trade, or use proxies generated by this tool in sanctioned or official tournaments.
- **Code License:** Original source code in this repository is licensed under the [MIT License](./LICENSE). Third-party assets, templates, and fonts remain subject to their respective owners' rights; if you are a rights holder with a concern, please open an issue on GitHub and it will be addressed promptly.

---

## 💐 Credits

- **[Gregorio Cavulla](https://github.com/GregorioCavulla)** — creator of [YGO Edison Proxy Forge](https://github.com/GregorioCavulla/YGO_ProxyForge), the app this fork is built on ([original web app](https://gregoriocavulla.github.io/YGO_ProxyForge/)).
- **[lucasfrag](https://github.com/lucasfrag)** — creator of [yugioh-proxy](https://github.com/lucasfrag/yugioh-proxy), the inspiration for the import options, artwork choice, print settings, card backs, print preview and themes in this fork, and the source of the Master Duel, hieroglyph and anime backs and the theme palettes.
- Selected card frames and borders, Link graphics, and Attribute icons draw on material from **ygocarder**. Its README credits Grezar, 9558able, SlackerMagician, and icycatelf for providing its templates. [Asset credits](./assets/CREDITS.txt)
- **[bigntazt](https://github.com/bigntazt)** — for measuring Leonardo Design Studio's page marks in [MTGProxyPrinter-Siser](https://github.com/bigntazt/MTGProxyPrinter-Siser).
- **[Yugipedia](https://yugipedia.com)** — the official TCG, OCG and Korean card back images.
- **[YGOPRODeck](https://ygoprodeck.com/api-guide/)** — card data and artwork.

---

## 🙏 Grazie, Gregorio

A huge thank-you to **Gregorio Cavulla** for building YGO Edison Proxy Forge and sharing it with everyone. The multilingual card engine, the canvas renderer and the local server were a fantastic foundation, and every feature in this fork stands on top of them. I've had a great time building on your work, and I hope you like what I've made with it — even if none of it ever ends up merged into your repo. Grazie mille! 🇮🇹🤝🏝
