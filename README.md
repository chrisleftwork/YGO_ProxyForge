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
- **[Digital CutOut Studio](#digital-cutout-studio)** lets you cut a subject out of the original artwork, compare automatic selections and place the foreground over the frame.
- **📏 Text that does not fit:** ✎ and the creator say how many lines fit. When text is too long even at the smallest size, choose **Shrink to fit** or **Print without these lines**, and **Generate & Download PDF** lists any card still losing lines before it prints.
- **🏅 Edition, set code and passcode:** print *1st Edition*, *LIMITED EDITION*, *SPEED DUEL*, *DUEL TERMINAL* or your own text under the artwork, and keep, hide or replace the set code and passcode, for the whole deck or per card.
- **📝 Wording options:** English Spell cards can say "Magic" like older cards, and Normal monsters can leave "Normal" off the type line.
- **🔤 Exact casing:** names, type lines and Spell/Trap headers print as written, capitals at full height and every other letter in small caps.
- **✂️ Siser Print & Cut (experimental):** registration marks in the PDF and an SVG cut file, for cutting printed sheets on a Siser cutter. See **Siser Print & Cut** below.
- **💾 Saved settings:** **Save settings** keeps the sidebar's settings in your browser for next time, with **Reset to saved** and **Reset to defaults**.
- **📦 Release builds:** Windows and macOS native bundles are built from pinned packages in a fresh environment. The Portable download contains the source and launchers, which install Python dependencies from `requirements.txt` on first use. The default downloads include Hi-Fi images. Choose `-NoHiFi` for a smaller download. See [How the downloads are built](#-how-the-downloads-are-built).
- **🌍 Five languages** are available for the card editor and deck tools. Digital CutOut Studio controls are in English.

---

## Digital CutOut Studio

Click **✦** on a card in **Cards**, or choose **Digital CutOut Studio** in the editor after selecting artwork. To change just one linked copy, click **✂** in Cards first. Studio works on the full original, even if you’ve zoomed or moved the artwork on the card.

1. **Select the subject.** Draw with **Brush** or **Lasso** and choose **Keep as drawn** for a manual cutout. With local models installed, run on the whole image or draw a region first. Enlarge a small region to give it more detail on the model grid, or keep the original framing.
2. **Compare and refine.** Studio defaults to all four models and uses the available ones. **Compare results** links pan and zoom across the four panes. Adjust **Shrink / grow** and **Edge blur** without running the models again. Pick a preview, touch it up, then **Accept** or **Reject**. Repeat to recover a missing piece.
3. **Apply to card** shows which copies will change. For each of foreground and background, skip it, add to an empty slot or replace its current image. A foreground enables **Extended Art (overframe)**. Review the placement in the card editor and **Save** or **Add** to finish.

**Closing Studio keeps a draft in the current project**, even without Apply. Finish adding a new or duplicate card to keep it in the deck. Use **Save Project** before leaving the app. Reopening restores masks, results, pending edits and settings without running any models. Undo history starts fresh.

### Local models

The web version supports manual editing, saved results and `.pfcutout` exchange. Use the local app for **Apply to card** and PNG export, even for manual selections. Neither needs model weights. Automatic runs also need the inference runtime and at least one model.

Native bundles include the CPU runtime. For Portable or source, follow the [optional setup](#optional-cutout-runtime) first. Windows Studio testing is pending in [#32](https://github.com/chrisleftwork/YGO_ProxyForge/issues/32).

Open **Settings → CutOut models** or **Models** in Studio. Choose a bundle, review the publisher’s linked model terms, then click **Install**. The app downloads only missing models. Each verified model is stored once per user and works offline. You can cancel, retry or remove a model without losing saved work.

| Bundle | Download and disk space from empty |
| --- | ---: |
| BiRefNet V2 Full FP16 | 626 MB |
| BiRefNet V2 Lite FP32 | 144 MB |
| ToonOut FP16 | 492 MB |
| ToonOut FP32 | 974 MB |
| Both FP16 | 1.12 GB |
| Both FP32 | 1.12 GB |
| Complete | 2.24 GB |

Sizes are rounded decimal units for the model files alone. Complete totals 2,236,724,071 bytes.

**One model runs at a time.** Choosing one model in Studio runs it first, then runs the other installed models in the background by default. Uncheck **Run other installed models in the background** to turn that off.

In **Models**, set **Inference threads** from 1 to the number of logical CPUs shown. Click **Apply CPU settings** to change the thread budget after the current run finishes. If browser storage is available, the browser remembers the accepted count for this app address, including the port. On the next visit, opening CPU settings or starting a new prediction restores that count up to the available CPU limit. If the service declines the change, its current settings stay in effect.

### Bulk cutouts

Select cards and models in **Bulk cutouts**. Check the estimated time, storage and affected copies before starting. Only checked models run. **Review each card** is the default. Open results as they finish and move between cards in the filmstrip. If you choose automatic application, select a preferred model and review the layers it can replace. **Bulk Apply has no editor Undo.** Conflicting drafts, changed cards and incomplete linked groups stay in review.

### Export / Import

- **Save .pfcutout** carries the selected model results and editable draft to another card or computer. Open the exact same original artwork there and choose **Import .pfcutout**. Renaming the file is fine. Cropping or re-encoding changes its identity, even if the image looks identical. Importing needs no models and leaves applied card layers alone.
- **PNG** saves finished images or masks. Export the accepted selection or choose raw model results before edge adjustments and edits. Multiple PNGs download together as a ZIP. PNGs carry no Studio editing history.

---

## 💎 Lo-Fi and Hi-Fi

Proxy Forge draws each card from image layers: the frame, the Attribute, the Level and Spell/Trap icons, and the card back. These come in two qualities.

| | **Lo-Fi** (default) | **Hi-Fi** (optional, your choice) |
| --- | --- | --- |
| Frames | 421 × 614 px, lossy WebP | 813 × 1185 px, lossless WebP |
| Attributes, icons, Original YGO back | Standard files | Lossless masters |
| Files | Included in every download | 401 Hi-Fi master files, about 141 MB before ZIP compression. This estimate covers the source images alone. The default downloads include them. |
| Speed | Faster loading | Loading may take longer |

Both draw onto the same 813 × 1185 px card, so card size, text layout, bleed, crop marks and the cut file are identical in both modes. Card artwork and PDF compression don't change either. Hi-Fi only swaps in sharper source images for the card's image layers.

**How the switch works**

- The **Hi-Fi card images** switch (shown as **Lo-Fi / Hi-Fi**) sits next to the Theme menu. It is always there, even when some Hi-Fi files are missing.
- **Lo-Fi** is the default unless you saved a Hi-Fi preference. Switching redraws the cards, the editor preview, the print preview and both PDF paths without reloading your deck.
- **Save settings** keeps your choice for next time, on the same address (see [Saved settings follow the address](#saved-settings-follow-the-address)). **Reset to saved** goes back to that saved choice. **Reset to defaults** goes back to Lo-Fi.
- If a Hi-Fi file is missing, for example in a `-NoHiFi` download or after a damaged copy, the affected card shows Lo-Fi for that part. A warning and a **Retry** button appear beside the card. The rest of the card and the rest of the deck stay in Hi-Fi.
- If a required Hi-Fi image is missing, PDF export pauses. Choose **Retry**, **Export all Lo-Fi** or **Cancel**. After two failed retries or 30 seconds, whichever comes first, **Export mixed quality** may become available if some Hi-Fi images still work. Review the list of replacements. **Export with these Lo-Fi images** approves just those replacements for this PDF. **Not now** returns to the panel. A `-NoHiFi` download without added masters can use **Export all Lo-Fi** only if all required Lo-Fi files work.

**Image format**: choose **JPEG** or **Lossless**. This PDF output setting is separate from the Lo-Fi / Hi-Fi source-image switch.

**Getting the Hi-Fi files**

- **Using the [web app](https://chrisleftwork.github.io/YGO_ProxyForge/)?** Nothing to do. The Hi-Fi files are already on the site.
- **Cloned the repository?** You already have them, in the four `assets/lossless …` folders.
- **Using the default Windows, macOS or Portable download?** Nothing to do. These downloads include the Hi-Fi files.
- **Using a `-NoHiFi` download?** It leaves the Hi-Fi files out and runs in Lo-Fi, with the fallback described above. To add them, download `YGO-ProxyForge-Masters.zip` from the **same release**, if that release lists it (not every release does), then:
  1. Unzip it into a new, empty folder.
  2. Copy the four folders inside its `assets` folder (`lossless attributes`, `lossless backs`, `lossless frames`, `lossless icons`) into the app's existing `assets` folder. Don't replace the `assets` folder itself. Nothing else in `assets` changes.
     - Portable or source: `assets` is next to `index.html`.
     - Windows or macOS bundle: `assets` is next to `index.html`, inside `_internal`.
  3. Close the app, start it again and reload the page.

The app never downloads the pack for you.

---

## 📦 How the downloads are built

Releases are built by GitHub Actions from [`.github/workflows/release.yml`](./.github/workflows/release.yml).

- **Pushing a version tag** (`v1.2.3`) builds three downloads from the tagged commit and publishes them as a GitHub Release. Each one includes the Hi-Fi files:
  - `YGO-ProxyForge-Windows.zip` (Windows x64) and `YGO-ProxyForge-macOS.zip` (Macs with Apple silicon; Intel Macs use the Portable download): standalone bundles made with PyInstaller on Python 3.12, so no Python install is needed.
  - `YGO-ProxyForge-Portable.zip`: the source app with its launchers, for Python 3.10+ on any system.
- **Running the workflow by hand** (Actions → *Build & Publish Local Release* → *Run workflow*) with an existing tag gives two options:
  - **omit_hifi** builds `-NoHiFi` versions, named `YGO-ProxyForge-Windows-NoHiFi.zip`, `YGO-ProxyForge-macOS-NoHiFi.zip` and `YGO-ProxyForge-Portable-NoHiFi.zip`. They leave out every Hi-Fi file and are smaller. Leave it unticked for the same names as the tag build.
  - **include_masters** also builds `YGO-ProxyForge-Masters.zip`, the Hi-Fi pack for the fallback above. Tag pushes never build it.
  - Manual builds add their files to the existing release. They never replace the default downloads.
- The Windows and macOS native builds install pinned packages from prebuilt wheels, including the CPU runtime. Portable installs `requirements.txt` on first use and includes `requirements-cutout.txt` for optional setup. All three builds download model weights only on request. The manager shows the publishers’ licence declarations. Review of upstream terms and notices is pending before release.
- Each download is checked against its expected file list: every app file must match byte for byte, and a `-NoHiFi` download must contain no Hi-Fi file.
- The release is only published if the tag still points at the commit that was built.
- The workflow runs `tools/package_runtime.py check-tag --tag <tag> --sha <commit>` before packaging and again before attaching files. It fetches the remote tag into `FETCH_HEAD`, without changing a local tag.
- The source register identifies compact card reference data as `2026-12-14.b11c.4`. Each ZIP has a matching `.zip.json` record with its SHA-256 and source commit; release notes list the files actually attached.

**Building a variant yourself:** Install Node.js first; the package tool uses it to cross-check JavaScript asset paths. From the repository root, run `python -B tools/package_runtime.py build --target Portable --out <new empty folder outside the repository>`. Use `--target Windows` or `--target macOS` for the bundles. Add `--omit-hifi` for the `-NoHiFi` version. Run `python -B tools/package_runtime.py masters --out <new empty folder outside the repository>` to create the separate Masters ZIP.

**Regenerating assets** (only needed to change the artwork, not to run the app): `tools/gen_link_frames.py` builds the 255 Link frames from the designer's SVG, with `--lossless` for the Hi-Fi set; `tools/gen_back_thumbs.py` makes the back picker thumbnails; `tools/gen_token_stats.py` rebuilds `token_stats.json`. Each script explains its setup at the top of the file.

**Tests** for the Lo-Fi / Hi-Fi work are in `tests/lossless`: run the server tests with `.venv/bin/python -m unittest discover -s tests/lossless` and the browser tests with `node --test tests/lossless/`. They need Node 22 or newer and Chrome or Chromium. If Chrome is not found automatically, set `CHROME` to its executable path. Without Chrome, browser checks are skipped; a skip is not a pass.

**Focused UI check (U1–U5):** From the root of a source checkout, run the approved interface and accessibility check with Node.js 22+:

```sh
node --test tests/lossless/js_app_ui.test.mjs
```

The dictionary checks run without a browser. The browser checks are skipped if Chrome or Chromium is unavailable; record a skip as incomplete, not as a pass.

---

## 🌍 Built Multilingual From the Ground Up

Unlike most proxy generators locked to English only, **YGO Edison Proxy Forge** treats **5 languages (`EN` default, `IT`, `FR`, `DE`, `PT`)** as first-class citizens across every part of the card:

- **🌐 Instant Language Switching:** Switch the interface between English, Italian, French, German and Portuguese without reloading the page.
- **🧠 Smart Cross-Language Lookup:** Paste a mixed-language list (e.g. `3 Drago Bianco Occhi Blu`, `2 Stardust Dragon`, `1 46986414`, `1 Force de Miroir`). **YGOPRODeck v7** looks for each card in your selected language when a translation is available.
- **🏷️ Full Card Anatomy Localization:** Automatically translates Monster Types & Subtypes (`[Bestia Alata / Effetto]`, `[Spellcaster / Synchro]`), Spell/Trap headers (`[Carta Magia]`, `[Carte Piège]`, `[Zauberkarte]`), and overlays localized Attribute labels (`OSCURITÀ`, `DARK`, `TÉNÈBRES`, `FINSTERNIS`, `TREVAS`) onto the attribute sphere.
- **🔤 Accented Glyphs:** Full native accent support (`à è é ì ò ù â ê î ô û ä ö ü ç ã õ...`).

---

## ✨ Core Features (from the original)

- **🎯 Edison Format First (Pre-Xyz):** Built around the 7 Edison-era layouts (*Normal, Effect, Ritual, Fusion, Synchro, Spell, Trap*).
- **📥 Multi-Format Deck Import:** free-form text lists (with quantities and an artwork index `[1]`, `[2]`, ...), **`.ydk`** files (drag & drop or file picker) and **`ydke://`** links.
- **🎨 5-Layer HTML5 Canvas Engine (`813 × 1185 px`):** justified effect text that shrinks step by step to fit, per-card controls (quantity `−`/`+`, artwork switcher `‹ 1/N ›`, your own artwork upload) and a built-in proxy watermark.
- **📜 Historical card text** lets you choose Edison or GOAT wording where available and override the choice for individual cards.
- **🔖 Custom Set Identifier (`GPRX-IT001`, `GPRX-EN001`, ...):** an incremental set code per unique card, saved locally (`localStorage` / `catalog.json`), with optional Google Sheets sync.
- **🖨️ Print-Ready PDF Export (`jsPDF`):** exact `59 × 86 mm` cards, crop marks, print bleed, JPEG or Lossless images and **horizontally mirrored duplex backs** for clean double-sided printing.
- **⚡ Local Python backend:** a FastAPI + Pillow + ReportLab server for local PDF export.

---

## 🛠️ Fast Local Version (Recommended for > 54 cards)

The browser builds PDFs itself, which can take several minutes for large decks (**> 54 cards**). The **local version with its Python backend (Pillow + ReportLab)** can speed up large exports. Download it from **[GitHub Releases](https://github.com/chrisleftwork/YGO_ProxyForge/releases/latest)**:

### 1️⃣ Ready-to-run Bundle (Windows x64 or macOS on Apple silicon — no Python needed)

**Windows**
1. Download `YGO-ProxyForge-Windows.zip` from **[GitHub Releases](https://github.com/chrisleftwork/YGO_ProxyForge/releases/latest)**.
2. Extract the `.zip` archive into a folder. The folder's path may contain spaces.
3. Double-click **`YGO-ProxyForge.exe`**. Your browser opens the address shown in the console. Keep the console window open while you use the app.

Windows startup instructions were not verified in this round.

**macOS (Apple silicon; Intel Macs: use the Portable download)**
1. Download `YGO-ProxyForge-macOS.zip` and extract it.
2. In Terminal, go to the extracted folder and run `./YGO-ProxyForge`. Your browser opens the address shown in the Terminal window. Keep the window open while you use the app.

### 2️⃣ Portable / Linux / From Source (Python 3.10+)

Download `YGO-ProxyForge-Portable.zip` from Releases (or clone the repository), extract it (it unpacks to a `YGO-ProxyForge-Portable` folder), and run from inside that folder:
- **Windows:** double-click **`Start-Local-Windows.bat`**
- **macOS / Linux:** from the folder, run `./start-local.sh`. If the script is not executable, run `chmod +x start-local.sh` first.

The first launch creates `.venv` inside the Portable or source folder and installs the Python packages. This setup needs a writable folder and internet access. Later launches can start offline. On macOS and Linux, if `uv` is installed, `start-local.sh` makes `.venv` with Python 3.12 through uv, which may download Python on first start. Otherwise it uses your system `python3` (3.10 or newer). `Start-Local-Windows.bat` uses `py -3` or `python` from your PATH.

The Portable download includes the Hi-Fi files. The `-NoHiFi` version does not; see [Lo-Fi and Hi-Fi](#-lo-fi-and-hi-fi).

### Optional CutOut runtime

For automatic selections in Portable or source, the app’s `.venv` needs Python 3.12 or newer and compatible prebuilt wheels. While online, stop the local app and run the setup command once from its folder.

| System | Install the optional CPU runtime | Start the app afterwards |
| --- | --- | --- |
| macOS / Linux | `./start-local.sh --cutout` | `./start-local.sh` |
| Windows PowerShell | `.\Start-Local-Windows.bat --cutout` | `.\Start-Local-Windows.bat` |

The setup command installs [the optional packages](./requirements-cutout.txt) and exits. Choose [local models](#local-models) separately in Settings.

**Already using Python 3.10 or 3.11?** The normal launcher still works for manual editing. Both launchers reuse the existing `.venv`, even after you install a newer Python. To add automatic selections while keeping the old environment intact, follow these steps.

1. Stop the app and install Python 3.12 if needed. Move the existing `.venv` folder aside, or start with a fresh Portable or source folder.
2. In the app folder, run `python3.12 -m venv .venv` on macOS or Linux, or `py -3.12 -m venv .venv` on Windows.
3. Run the setup command and then the normal launch command from the table above, both in the app folder.

### Local artwork cache

The local Python server saves downloaded artwork in your user cache for reuse.

| System | Artwork cache |
| --- | --- |
| macOS | `~/Library/Caches/ProxyForge/artworks` |
| Windows | `%LOCALAPPDATA%\ProxyForge\Cache\artworks` when `LOCALAPPDATA` is an absolute path |
| Linux | `$XDG_CACHE_HOME/ProxyForge/artworks` when `XDG_CACHE_HOME` is an absolute path, or `~/.cache/ProxyForge/artworks` otherwise |

For a cache on a portable drive or in another location, set `PROXYFORGE_CACHE_DIR` to a writable absolute directory before starting the app. The server creates an `artworks` subfolder when it first saves a valid image. If the cache path is invalid or its storage is unavailable, the local server still starts and renders artwork it can fetch or already has available. The console reports a cache problem once per launch.

### Saved settings follow the address

Browsers keep saved settings separately for each address. The local app runs on `127.0.0.1` at the port shown in its console. If port 8000 is busy, it uses 8001, 8080 or another free port. Settings saved on one port don't appear on another, so save them again on the new address.

### Project files and saved card text

**Save Project** saves a `.pfproject` file with the deck, edits, images and project settings. **Open Project** asks before replacing your project. Your saved preferences and theme stay the same. The project opens with the exact wording you saved, including localized text from the online catalog. The project keeps the text’s language and identifies online wording that differs from the installed catalog.

**Open Project** fills in **Project name** from the file. Edit it before saving to suggest a different name. If the browser offers **Save As**, choose a new file or confirm replacement. Otherwise the app requests a download and numbers known duplicates in this tab before the extension, as in `Deck-2.pfproject`. The browser controls the final name. You can also open `Deck.pfproject-2` directly. Its project name will be `Deck-2`.

After opening the project, the app can check eligible catalog cards online in the project’s language. If the current wording differs, a notice shows how many cards changed. **Keep saved text** leaves the wording as it is. Only **Update** changes the underlying name, effect text and Pendulum effect. The saved wording stays in place if you’re offline, the check fails or no usable translation is available.

Updates and language changes preserve your manual name, type line, effect text and Pendulum effect, even when you deliberately leave a field blank. Resetting a field reveals its underlying text, including any update you accepted. Custom cards, historical text and artwork stay unchanged. To keep the original file, save the update under a different name.

### Offline use

Once you’ve set up the local app, you can open a saved project, edit it and export PDFs offline.

- Card search, catalog sync, online text checks and downloading uncached remote artwork require internet access.
- The Portable first launch, optional CPU setup and downloading new CutOut models require internet access.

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

> *This workflow is experimental and is not supported by Siser. The page-mark measurements come from the linked project. Physical cutting was not verified in this round. Test on plain paper first; if cuts are offset, calibrate the cutter.*

---

## 🐛 Bugs & Feedback

Found a problem with something this fork added (anything in [What this fork adds](#-what-this-fork-adds))? Please **[open an issue on this fork](https://github.com/chrisleftwork/YGO_ProxyForge/issues)**. For the original app, use [Gregorio's issue tracker](https://github.com/GregorioCavulla/YGO_ProxyForge/issues).

---

## ⚖️ Legal & Fair Use Notice

- **Unofficial Fan Project:** **YGO Edison Proxy Forge** is an independent, free, open-source software utility created solely for **casual home playtesting, cube drafting, and deck prototyping**. It is **not** affiliated with, endorsed by, sponsored by, or associated with Konami Digital Entertainment, Konami Group Corporation, Studio Dice, Shueisha, or Kazuki Takahashi.
- **Trademarks & Card Data:** *Yu-Gi-Oh!* and all related card names, mechanics, and artwork remain the intellectual property of their respective holders. Card search and artwork may use the public [YGOPRODeck API](https://ygoprodeck.com/api-guide/). Bundled data files are `assets/reference/manifest.json`, `assets/reference/index.json`, `assets/reference/catalog-source.json`, `assets/reference/token-catalog-source.json`, `token_stats.json`, `edison_errata.json`, `goat_errata.json`; the compact reference data is registered as `2026-12-14.b11c.4`. `token_stats.json` contains Attribute, Level, ATK and DEF for 102 Tokens, generated from YGOPRODeck card text by `tools/gen_token_stats.py`; `edison_errata.json` contains pre-errata English text for 90 cards. See [Asset credits](./assets/CREDITS.txt). The MIT License covers original code only; third-party data and assets remain subject to their respective rights and notices.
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
