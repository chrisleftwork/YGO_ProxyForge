<div align="center">

[![Italiano](https://img.shields.io/badge/🇮🇹_Italiano-attivo-22c55e?style=flat-square)](./README.it.md)
[![English](https://img.shields.io/badge/🇬🇧_English-EN-1e293b?style=flat-square)](./README.md)
[![Français](https://img.shields.io/badge/🇫🇷_Français-FR-1e293b?style=flat-square)](./README.fr.md)
[![Deutsch](https://img.shields.io/badge/🇩🇪_Deutsch-DE-1e293b?style=flat-square)](./README.de.md)
[![Português](https://img.shields.io/badge/🇵🇹_Português-PT-1e293b?style=flat-square)](./README.pt.md)

# <picture><source media="(prefers-color-scheme: dark)" srcset="./assets/LogoLight.png"><source media="(prefers-color-scheme: light)" srcset="./assets/LogoDark.png"><img src="./assets/LogoDark.png" alt="YGO Edison Proxy Forge Logo" width="44" align="absmiddle" /></picture> YGO Edison Proxy Forge

**Proxy pronte per la stampa per il formato Edison (2010 / Pre-Xyz) — 100% statico, nativamente multilingua, zero build step.**

[![App Live](https://img.shields.io/badge/🚀_Apri_l'App_Live-GitHub_Pages-10b981?style=for-the-badge)](https://chrisleftwork.github.io/YGO_ProxyForge/)
[![Download Release](https://img.shields.io/badge/⬇️_Download_Versione_Locale-Releases-f59e0b?style=for-the-badge)](https://github.com/chrisleftwork/YGO_ProxyForge/releases/latest)
[![Stelle GitHub](https://img.shields.io/github/stars/GregorioCavulla/YGO_ProxyForge?style=for-the-badge&color=eab308)](https://github.com/GregorioCavulla/YGO_ProxyForge/stargazers)
![Static](https://img.shields.io/badge/100%25-Static_HTML5_%2B_ES_Modules-3b82f6?style=for-the-badge)
![Multilingua](https://img.shields.io/badge/Multilingua-IT_%7C_EN_%7C_FR_%7C_DE_%7C_PT-22c55e?style=for-the-badge)
![Licenza: MIT](https://img.shields.io/badge/Licenza_Codice-MIT-8b5cf6?style=for-the-badge)

</div>

---

**Ciao a tutti i duellanti!** 👋 *(Creato con ❤️ dall'Italia!)*

Vuoi testare al tavolo mazzi Edison (*Alanera*, *Vayu Turbo*, *Frog Monarch*, *Quickdraw*) senza spendere una fortuna o impazzire con screenshot sfocati? **YGO Edison Proxy Forge** genera proxy da playtest a **350 DPI (`59 × 86 mm`)** direttamente nel browser — **senza backend, senza build step e con supporto multilingua completo**.

👉 **[Apri subito la Web App su GitHub Pages](https://chrisleftwork.github.io/YGO_ProxyForge/)**

---

## 🌍 Progettato Multilingua fin dalle basi

A differenza della maggior parte dei generatori bloccati sul solo inglese, **YGO Edison Proxy Forge** gestisce **5 lingue (`EN` default, `IT`, `FR`, `DE`, `PT`)** in ogni singolo dettaglio della carta:

- **🌐 Cambio lingua istantaneo:** passa in un clic tutta l'interfaccia e le carte caricate tra **Italiano, Inglese, Francese, Tedesco e Portoghese** senza ricaricare la pagina.
- **🧠 Ricerca intelligente cross-lingua:** incolla una lista mista (es. `3 Drago Bianco Occhi Blu`, `2 Stardust Dragon`, `1 46986414`, `1 Force de Miroir`) e il client **YGOPRODeck v7** risolve automaticamente ogni carta restituendola **nella lingua che hai selezionato**.
- **🏷️ Localizzazione completa:** traduce automaticamente Tipi e Sottotipi (`[Bestia Alata / Effetto]`, `[Spellcaster / Synchro]`), intestazioni Magia/Trappola (`[Carta Magia]`, `[Carte Piège]`, `[Zauberkarte]`) e sovrappone il nome dell'Attributo nella lingua corretta (`OSCURITÀ`, `DARK`, `TÉNÈBRES`, `FINSTERNIS`, `TREVAS`).
- **🔤 Accenti e maiuscole fedeli:** supporto completo ai caratteri accentati (`à è é ì ò ù â ê î ô û ä ö ü ç ã õ...`). Nomi, righe del tipo e intestazioni Magia/Trappola si stampano esattamente come sono scritti: maiuscole a piena altezza, ogni altra lettera in maiuscoletto, senza cambiare maiuscole e minuscole.

---

## ✨ Funzionalità principali

- **🎯 Formato Edison prima di tutto (Pre-Xyz):** costruito attorno ai 7 frame dell'era Edison (*Normale, Effetto, Rituale, Fusione, Synchro, Magia, Trappola*), disegna anche carte Xyz, Pendulum, Link, Segna-Mostro, Abilità (Skill) e Divinità Egizie.
- **📥 Import multiformato:** liste testuali (con quantità e selettore artwork `[1]`, `[2]`), file **`.ydk`** (drag & drop o file picker) e link **`ydke://`**. Opzioni di import: includere o escludere il side deck, e sostituire la lista attuale o aggiungere le nuove carte in coda.
- **🖼️ Scelta degli artwork:** vengono caricati tutti gli artwork di ogni carta. Per le carte che ne hanno più di uno scegli **Standard**, **Alternativo** o **Chiedi**, che apre una finestra con una miniatura di ogni artwork.
- **🎨 Motore Canvas a 5 Layer (`813 × 1185 px`):** testo effetto giustificato con auto-scaling progressivo, controlli per singola carta (`−`/`+`, cambio artwork `‹ 1/N ›`, upload artwork locale, ✎ per modificare la carta, ⧉ per duplicarla) e watermark personalizzabile.
- **📏 Testo che non entra:** i testi lunghi si riducono passo passo fino a 13 px (11 px nell'effetto Pendulum). Sotto i riquadri **Testo effetto** ed **Effetto Pendulum**, ✎ e il creatore di carte dicono quante righe entrano. Se il testo è troppo lungo anche alla dimensione più piccola, quella riga diventa ambra e propone **Riduci per adattare** (righe più ravvicinate, lettere della stessa grandezza) o **Stampa senza queste righe** (richiesto di nuovo quando cambiano il testo o l'impaginazione); **Annulla scelta** torna indietro. Una carta che perde righe senza una scelta mostra ⚠ sulla sua miniatura, e **Genera e Scarica PDF** elenca prima quelle carte: modificane una, riducile, stampale senza quelle righe oppure annulla.
- **📝 Opzioni di testo:** le carte Magia in inglese possono dire "Magic", come le carte più vecchie. I Mostri Normali non riportano "Normale" nella riga del tipo (il frame giallo lo mostra già), a meno che non attivi l'opzione che lo rimette.
- **✏️ Editor e creatore di carte:** ✎, o un clic sulla carta stessa, apre una finestra di modifica con anteprima dal vivo per nome, riga del tipo, testo effetto e Pendulum, ATK/DEF, Attributo, Livello/Rango, Scale Pendulum, Frecce Link e Valore Link, e icona Magia/Trappola. Le modifiche valgono per ogni copia e per il PDF, e ogni campo ha il suo ripristino. La riga del tipo dei mostri ha caselle per Tipo, Evocazione, Pendulum, Abilità, Tuner ed Effetto/Normale, con le parole della lingua scelta; puoi comunque scriverla a mano. **+ Carta personalizzata** crea una carta da zero in qualsiasi frame disegnato dall'app, più Dark Synchro e Leggendaria, con il tuo artwork. Le caselle della riga del tipo offrono solo le parole del tipo di carta scelto, e la riga si adatta quando cambi tipo. Se la carta ha più artwork, il creatore ha un selettore `‹ 1/N ›` per sceglierlo. **+ Segna-Mostro** e **+ Segna-Mostro (non mostro)** aggiungono Segna-Mostri vuoti. ⧉ aggiunge di nuovo una carta con un altro dei suoi artwork, e i duplicati tengono artwork diversi, così un mazzo può stampare più artwork della stessa carta; può anche aprire il creatore partendo da quella carta, con testo, modifiche e artwork.
- **🔖 Codice Set distintivo (`GPRX-IT001`, `GPRX-EN001`, ...):** numerazione incrementale per carta unica salvata in `localStorage` / `catalog.json` con sync opzionale su Google Sheets.
- **🏅 Edizione, codice set e passcode:** il pannello Watermark Proxy imposta l'edizione che ogni carta stampa sotto l'artwork (*1st Edition* con la "st" in apice, *LIMITED EDITION*, *SPEED DUEL*, *DUEL TERMINAL* o un tuo testo) e se codice set e passcode sono quelli originali, nascosti o un tuo testo. In ✎ una carta può scegliere i propri, e un proprio testo del watermark o nessuno. Le carte Pendulum li stampano dove li stampano le vere carte Pendulum.
- **🖨️ Export PDF pronto per la stampa (`jsPDF`):** griglia centrata con tutte le carte che entrano nel foglio (da **A5** ad **A2**, **Letter**, **Legal**, **Tabloid**), carte da `59 × 86 mm`, cursori per scala (70–130%) e spazio tra carte (0–10 mm), crocini di taglio, bleed tipografico, bordo di taglio opzionale (0,5 o 1 mm), margine di sicurezza stampante opzionale di 10 mm (disattivato di default), fronti PNG lossless e retro duplex **specchiato orizzontalmente**: scegli tra le miniature di nove retri (TCG, OCG, Coreano, Proxy Forge, Classico, Originale, Master Duel, Geroglifici, Anime) o carica il tuo.
- **👁️ Anteprima di stampa:** il selettore **Carte / Anteprima di stampa** mostra i fogli che il PDF stamperà, ogni fronte seguito dal suo retro specchiato quando hai scelto un retro.
- **✂️ Siser Print & Cut (sperimentale):** segni di registro Siser opzionali nel PDF e un file di taglio SVG con i contorni delle carte, per tagliare il foglio stampato con Leonardo Design Studio (vedi sotto).
- **🌗 Temi colore:** il menu dei temi nella barra in alto cambia i colori dell'interfaccia tra Proxy Forge (default), Duel Disk, Millennio, Tavolo da Duello, Raccoglitore e Originale. Carte e PDF restano uguali con ogni tema.
- **💾 Impostazioni salvate:** **Salva impostazioni**, in fondo alla barra laterale, conserva le impostazioni della barra laterale per la visita successiva, e anche scaricare un PDF o un file di taglio le salva. Restano nel tuo browser, per l'indirizzo da cui hai aperto l'app, e non ne escono mai. Con la versione locale (vedi sotto), **Genera e Scarica PDF** invia le carte (testo, modifiche ed eventuali artwork caricati), il retro e le opzioni del PDF al backend Python in esecuzione sul tuo computer, che crea il PDF; l'app online lo crea nel browser. **Torna alle impostazioni salvate** e **Ripristina le impostazioni predefinite** annullano le modifiche. Un retro caricato non viene conservato.

---

## 🐛 Segnalazione Bug & Formati Futuri

Hai trovato un bug di impaginazione, una traduzione mancante o un problema con una carta? **Apri una Issue su GitHub** (trovi anche il pulsante rapido **"Segnala un Bug / Issue"** direttamente in cima alla homepage dell'app!).

👉 **[Segnala un Bug o Richiedi una Funzione su GitHub](https://github.com/GregorioCavulla/YGO_ProxyForge/issues)**

### 🔮 Roadmap & Supporto Volontario
Il generatore è costruito attorno al **formato Edison (Pre-Xyz)** perché **è il formato a cui gioco personalmente**!  
Ora disegna anche carte **Xyz, Pendulum, Link, Abilità (Skill) e Divinità Egizie**. Se una di queste si stampa male, apri una issue.

> *Nota: eventuali donazioni volontarie future servono esclusivamente a sostenere il tempo di sviluppo e manutenzione del software open-source, mai alla vendita di carte, proxy o asset protetti da copyright.*

<div align="center">

[![Lascia una Stella su GitHub](https://img.shields.io/badge/⭐_Lascia_una_Stella-GitHub-181717?style=for-the-badge&logo=github)](https://github.com/GregorioCavulla/YGO_ProxyForge/stargazers)
[![Apri l'App Live](https://img.shields.io/badge/🚀_Apri_l'App_Live-GitHub_Pages-10b981?style=for-the-badge)](https://chrisleftwork.github.io/YGO_ProxyForge/)
[![Segnala un Bug](https://img.shields.io/badge/🐛_Segnala_un_Bug-Issues-ef4444?style=for-the-badge&logo=github)](https://github.com/GregorioCavulla/YGO_ProxyForge/issues)

</div>

---

## 🛠️ Versione Locale Veloce (Consigliata per > 54 carte)

La Web App su GitHub Pages elabora i PDF interamente nel browser: per mazzi molto grandi (oltre **54 carte**) la generazione può richiedere diversi minuti.  
Per stampare interi mazzi o più liste in **pochi secondi**, scarica la **versione locale con backend Python (Pillow + ReportLab)** dalla pagina **[Releases](https://github.com/chrisleftwork/YGO_ProxyForge/releases/latest)**:

### 1️⃣ Pacchetto pronto (Windows / macOS — consigliato, senza installare Python)

**Windows (x64)**
1. Vai nella sezione **[Releases su GitHub](https://github.com/chrisleftwork/YGO_ProxyForge/releases/latest)** e scarica `YGO-ProxyForge-Windows.zip`.
2. Estrai lo `.zip` in una cartella. Il percorso può contenere spazi.
3. Fai doppio clic su **`YGO-ProxyForge.exe`**: il browser si aprirà automaticamente su `http://127.0.0.1:8000`. Non chiudere la finestra della console finché usi l'app.

**macOS (Apple silicon; Mac Intel: usa Portable)**
1. Scarica `YGO-ProxyForge-macOS.zip` ed estrailo.
2. Nel Terminale vai nella cartella estratta ed esegui `./YGO-ProxyForge`. Il browser si apre all'indirizzo mostrato nella finestra del Terminale, che va lasciata aperta mentre usi l'app. [VERIFY-B08b: doppio clic ed eventuale approvazione al primo avvio su macOS]

### 2️⃣ Pacchetto Portable / Linux / da sorgente (con Python 3.10+)
Scarica `YGO-ProxyForge-Portable.zip` dalle Releases (o clona il repository), estrailo (si apre nella cartella `YGO-ProxyForge-Portable`) ed esegui dall'interno di quella cartella:
- **Windows:** doppio clic su **`Start-Local-Windows.bat`**
- **macOS / Linux:** dalla cartella esegui `./start-local.sh`. Se lo script non è eseguibile, esegui prima `chmod +x start-local.sh`.

*(Al primo avvio crea `.venv` e installa i pacchetti Python. Questo passaggio richiede internet; gli avvii successivi partono senza. Su macOS e Linux, se `uv` è installato, `start-local.sh` crea `.venv` con Python 3.12 tramite uv, che al primo avvio può scaricare quel Python; altrimenti usa il `python3` di sistema (3.10 o successivo). `Start-Local-Windows.bat` usa `py -3` o `python` dal PATH e non usa uv. [VERIFY-B08b: fabbisogno di rete e prova con Python 3.10])*

### 🖼️ Immagini Hi-Fi senza perdita (facoltative)

La scelta Hi-Fi usa cornici, attributi, icone e il retro «YGO Originale» senza perdita di qualità: 370 file aggiuntivi, 140,8 MB di dati logici prima della compressione degli archivi. Sono inclusi negli scaricabili predefiniti Windows, macOS e Portable. Lo-Fi resta la scelta iniziale. [VERIFY-B08b: confermare i contenuti dei pacchetti e le dimensioni degli archivi]

- L'interruttore **Lo-Fi / Hi-Fi** (accanto al menu Tema) è sempre visibile. Ogni nuova pagina parte in **Lo-Fi**. Il cambio ridisegna le carte, l'anteprima dell'editor, l'anteprima di stampa e i PDF senza ricaricare il mazzo.
- **Salva impostazioni** conserva la scelta per la visita successiva, sullo stesso indirizzo. **Torna alle impostazioni salvate** torna a quella scelta; **Ripristina le impostazioni predefinite** torna a Lo-Fi.
- Se manca un file Hi-Fi (per esempio in una versione `-NoHiFi` o dopo una copia danneggiata), la carta interessata mostra Lo-Fi per quella parte, con un avviso e il pulsante **Riprova** accanto alla carta. Il resto della carta e del mazzo resta in Hi-Fi.
- Se per l'esportazione PDF manca un file Hi-Fi necessario, l'esportazione si ferma. Puoi scegliere **Riprova**, **Esporta tutto in Lo-Fi** o **Annulla**. Dopo due tentativi falliti o dopo 30 secondi, a seconda di quale arriva prima, il pannello può proporre **Esporta qualità mista**: Hi-Fi ovunque tranne che per le immagini elencate, che usano Lo-Fi. Le immagini elencate vengono mostrate per prime, e non si esporta nulla finché non scegli **Esporta con queste immagini Lo-Fi** (oppure **Non ora**). Fino ad allora continua a riprovare. In una versione `-NoHiFi` non resta nessun file Hi-Fi da mescolare: il pannello offre **Esporta tutto in Lo-Fi** ma non quella mista. Un PDF non stampa mai una cornice mancante. [VERIFY-B08b: etichette dei pulsanti rispetto ai testi dell'interfaccia]

**Versioni e file Hi-Fi**
- **Versione predefinita** (Windows, macOS, Portable): include i file Hi-Fi. Nessuna azione.
- **Versione `-NoHiFi`**: esclude i file Hi-Fi ed è più leggera. Si ottiene con l'opzione manuale `omit_hifi` della build (in locale con `--omit-hifi`).
- **Web app e repository clonato**: i file ci sono già.
- Per aggiungere i file a una versione `-NoHiFi`, scarica `YGO-ProxyForge-Masters.zip` dalla **stessa release**, se la release lo offre:
  1. Estrai lo ZIP in una cartella nuova e vuota.
  2. Copia le quattro cartelle contenute nella sua cartella `assets` (`lossless attributes`, `lossless backs`, `lossless frames`, `lossless icons`) nella cartella `assets` già presente nell'app. Non sostituire la cartella `assets`.
     - Portable o sorgente: `assets` è accanto a `index.html`.
     - Pacchetto Windows o macOS: `assets` è accanto a `index.html`, dentro `_internal`.
  3. Chiudi l'app, riavviala e ricarica la pagina.

**Indirizzo e impostazioni salvate:** le impostazioni salvate valgono separatamente per ogni indirizzo. L'app usa `127.0.0.1` sulla porta indicata nella console. Se la porta 8000 è occupata, usa 8001, 8080 o un'altra porta libera: le impostazioni salvate su una porta non compaiono su un'altra, quindi salvale di nuovo.

**Uso offline:** una volta avviata l'app locale, ripristinare un progetto salvato, modificarlo ed esportare PDF non richiede internet. Cercare carte e caricare artwork da YGOPRODeck, sincronizzare il catalogo e scaricare artwork da DeviantArt o Imgur richiedono internet. [VERIFY-B08b: prova offline a freddo con host remoti bloccati]

---

## ✂️ Siser Print & Cut (Sperimentale)

Stampa il PDF con la tua stampante, poi taglia le carte con un plotter Siser in **Leonardo Design Studio (LDS)**. Il PDF riporta una copia dei *Page Marks* di LDS per la fotocamera del plotter, e il file di taglio contiene i contorni delle carte nella loro posizione sul foglio.

1. Attiva **Segni di registro Siser Print & Cut**, lascia attivo il **Bleed tipografico** e uno **Spazio tra carte** di almeno 1 mm. Scarica il PDF e il file di taglio senza cambiare impostazioni nel frattempo.
2. Stampa il PDF a dimensioni reali (100%), con la stampa senza bordi disattivata.
3. In LDS crea una pagina dello stesso formato e attiva **Print and Cut Job** con **Page Marks**.
4. Importa il file di taglio come **Artwork Only** (*Editable Artwork* nel manuale di LDS 1.1.8), non come Print and Cut né come Cut only.
5. Posiziona l'importazione a X 0, Y 0, oppure centrala sulla pagina. Elimina il contorno della pagina e imposta i contorni delle carte su **Cut**.
6. Carica il foglio stampato e taglia. Lo stesso lavoro vale per ogni foglio del PDF.
7. Prova prima su carta comune. Se i tagli sono spostati, esegui la calibrazione del plotter.

> *Questa procedura è sperimentale e non è supportata da Siser. Le misure dei segni vengono dal progetto [MTGProxyPrinter-Siser](https://github.com/bigntazt/MTGProxyPrinter-Siser/blob/siser-dev/doc/architecture/siser-page-marks.md) di bigntazt, i cui fogli con questi segni sono stati tagliati come un foglio stampato da LDS su Letter (Siser Juliet, LDS 1.1.31); anche un foglio A4 con la grafica in orizzontale è stato tagliato in modo pulito. Gli altri formati, l'A4 verticale e il Siser Romeo non sono stati provati. Il Juliet legge i segni su una larghezza massima di 282 mm, quindi i fogli A3 e A2 non sono adatti.*

---

## 🧪 Controllo UI mirato (U1–U5)

Dal root di un checkout del codice sorgente, esegui il controllo approvato di interfaccia e accessibilità con Node.js 22 o successivo:

```sh
node --test tests/lossless/js_app_ui.test.mjs
```

I controlli del dizionario vengono eseguiti anche senza browser. I controlli nel browser vengono saltati se Chrome o Chromium non sono disponibili; uno skip è incompleto, non un risultato positivo. [VERIFY-B08b: registrare il risultato del controllo mirato]

---

## ⚖️ Note Legali e Fair Use

- **Progetto Fan-Made non ufficiale:** **YGO Edison Proxy Forge** è uno strumento open-source indipendente e gratuito creato unicamente per **playtesting amichevole, cube e prototipazione mazzi**. Non è affiliato, approvato o sponsorizzato da Konami Digital Entertainment, Konami Group Corporation, Studio Dice, Shueisha o Kazuki Takahashi.
- **Marchi e Dati Carte:** *Yu-Gi-Oh!* e tutti i relativi nomi, meccaniche e artwork appartengono ai rispettivi titolari dei diritti. I dati e le immagini delle carte vengono caricati dinamicamente dall'API pubblica [YGOPRODeck](https://ygoprodeck.com/api-guide/). L'app e i suoi download includono due piccole tabelle ricavate dal testo delle carte: `token_stats.json` (Attributo, Livello, ATK e DEF di 102 Segna-Mostri, letti dal testo delle carte di YGOPRODeck da `tools/gen_token_stats.py`) e `edison_errata.json` (il testo inglese pre-errata di 90 carte). Includono anche i dati di riferimento compatti e la tabella di errata GOAT. [VERIFY-B08b: elenco finale dei file dati inclusi, con fonti e licenze]
- **Crediti dei dorsi:** le immagini ufficiali dei dorsi TCG, OCG e coreano provengono da [Yugipedia](https://yugipedia.com). I dorsi Master Duel, geroglifici e anime provengono dal progetto [yugioh-proxy](https://github.com/lucasfrag/yugioh-proxy).
- **Uso non commerciale e divieto nei tornei:** le stampe generate riportano il watermark `PROXY - NOT FOR TOURNAMENT USE` e il codice set custom `GPRX`. Non vendere, scambiare o utilizzare mai proxy in tornei ufficiali sanzionati.
- **Licenza Codice:** il codice sorgente originale è rilasciato sotto [Licenza MIT](./LICENSE). Asset, template e font di terze parti restano soggetti ai diritti dei rispettivi proprietari; per qualsiasi segnalazione, apri una issue su GitHub e verrà gestita tempestivamente.

