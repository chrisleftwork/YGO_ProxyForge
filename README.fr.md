<div align="center">

[![Italiano](https://img.shields.io/badge/🇮🇹_Italiano-IT-1e293b?style=flat-square)](./README.it.md)
[![English](https://img.shields.io/badge/🇬🇧_English-EN-1e293b?style=flat-square)](./README.md)
[![Français](https://img.shields.io/badge/🇫🇷_Français-actif-22c55e?style=flat-square)](./README.fr.md)
[![Deutsch](https://img.shields.io/badge/🇩🇪_Deutsch-DE-1e293b?style=flat-square)](./README.de.md)
[![Português](https://img.shields.io/badge/🇵🇹_Português-PT-1e293b?style=flat-square)](./README.pt.md)

# <picture><source media="(prefers-color-scheme: dark)" srcset="./assets/LogoLight.png"><source media="(prefers-color-scheme: light)" srcset="./assets/LogoDark.png"><img src="./assets/LogoDark.png" alt="YGO Edison Proxy Forge Logo" width="44" align="absmiddle" /></picture> YGO Edison Proxy Forge

**Proxies prêts à imprimer pour le format Edison (2010 / Pré-Xyz) — 100% statique, multilingue, sans étape de build.**

[![App en ligne](https://img.shields.io/badge/🚀_Ouvrir_l'App-GitHub_Pages-10b981?style=for-the-badge)](https://chrisleftwork.github.io/YGO_ProxyForge/)
[![Télécharger Release](https://img.shields.io/badge/⬇️_Version_Locale-Releases-f59e0b?style=for-the-badge)](https://github.com/chrisleftwork/YGO_ProxyForge/releases/latest)
[![Étoiles GitHub](https://img.shields.io/github/stars/GregorioCavulla/YGO_ProxyForge?style=for-the-badge&color=eab308)](https://github.com/GregorioCavulla/YGO_ProxyForge/stargazers)
![Statique](https://img.shields.io/badge/100%25-HTML5_Statique_%2B_ES_Modules-3b82f6?style=for-the-badge)
![Multilingue](https://img.shields.io/badge/Multilingue-IT_%7C_EN_%7C_FR_%7C_DE_%7C_PT-22c55e?style=for-the-badge)
![Licence: MIT](https://img.shields.io/badge/Licence_Code-MIT-8b5cf6?style=for-the-badge)

</div>

---

**Ciao, amis duellistes !** 👋 *(Développé avec ❤️ depuis l'Italie !)*

**YGO Edison Proxy Forge** génère des proxies de playtest nets à **350 DPI (`59 × 86 mm`)** directement dans votre navigateur — sans backend, sans compilation, et conçu autour d'un véritable moteur **multilingue**.

👉 **[Lancer l'application sur GitHub Pages](https://chrisleftwork.github.io/YGO_ProxyForge/)**

---

## 🌍 Conçu pour le Multilingue

- **🌐 5 langues supportées (`IT`, `EN`, `FR`, `DE`, `PT`) :** basculez instantanément toute l'interface et les cartes déjà chargées vers le français (ou toute autre langue).
- **🧠 Résolution intelligente multilingue :** collez une liste mélangée (`3 Dragon Blanc aux Yeux Bleus`, `2 Stardust Dragon`, `1 46986414`) et obtenez **toutes vos cartes traduites dans votre langue cible** via **YGOPRODeck v7**.
- **🏷️ Traduction complète de la carte :** Types/Sous-types, en-têtes (`[Carte Magie]`, `[Carte Piège]`), attributs (`TÉNÈBRES`, `LUMIÈRE`, `MAGIE`, `PIÈGE`) et accents. Noms, lignes de Type et en-têtes s'impriment tels qu'ils sont écrits : majuscules en pleine hauteur, autres lettres en petites capitales, sans changement de casse.

---

## ✨ Fonctionnalités clés

- **🎯 Format Edison d'abord (Pré-Xyz) :** construit autour des 7 cadres de l'ère Edison (*Normal, Effet, Rituel, Fusion, Synchro, Magie, Piège*), dessine aussi les cartes Xyz, Pendule, Lien, Jeton, Compétence et Dieux Égyptiens.
- **📥 Import multi-format :** texte libre, fichiers **`.ydk`** (glisser-déposer) et liens **`ydke://`**, avec ou sans le side deck, en remplaçant la liste actuelle ou en ajoutant les cartes à la suite.
- **🖼️ Choix des illustrations :** toutes les illustrations de chaque carte sont chargées. Pour les cartes qui en ont plusieurs, choisissez **Standard**, **Alternative** ou **Demander**, qui ouvre une fenêtre avec une miniature de chaque illustration.
- **🎨 Moteur Canvas 5 couches (`813 × 1185 px`) :** texte justifié avec mise à l'échelle automatique, gestion des quantités, artworks alternatifs/personnalisés, duplication des cartes (⧉) et filigrane proxy.
- **📏 Texte qui ne tient pas :** les textes longs rétrécissent pas à pas, jusqu'à 13 px (11 px dans l'effet Pendule). Sous les cadres **Texte d'effet** et **Effet Pendule**, ✎ et le créateur de cartes indiquent combien de lignes tiennent. Un texte encore trop long à la plus petite taille fait passer cette ligne en ambre et propose **Réduire pour ajuster** (lignes plus serrées, lettres de la même taille) ou **Imprimer sans ces lignes** (la question revient quand le texte ou la mise en page change) ; **Annuler ce choix** revient en arrière. Une carte qui perd des lignes sans choix affiche ⚠ sur sa vignette, et **Générer et Télécharger PDF** liste d'abord ces cartes : modifiez-en une, réduisez-les, imprimez-les sans ces lignes ou annulez.
- **📝 Options de texte :** les cartes Magie en anglais peuvent dire « Magic », comme les anciennes cartes. Les Monstres Normaux n'ont pas « Normal » sur leur ligne de Type (le cadre jaune le montre déjà), sauf si vous cochez l'option qui le remet.
- **✏️ Éditeur et créateur de cartes :** ✎, ou un clic sur la carte elle-même, ouvre une fenêtre de modification avec aperçu en direct (nom, ligne de Type, textes, ATK/DEF, Attribut, Niveau/Rang, Échelles Pendule, Flèches Lien et Classe Lien, icône Magie/Piège) ; chaque champ a son bouton Rétablir et les modifications s'appliquent à chaque copie et au PDF. La ligne de Type des monstres a des cases pour le Type, l'Invocation, Pendule, la Capacité, Syntoniseur et Effet/Normal, avec les mots de la langue choisie ; vous pouvez toujours écrire la ligne à la main. **+ Carte personnalisée** crée une carte de zéro dans tout cadre que l'application dessine, plus Dark Synchro et Légendaire, avec votre illustration. Les cases de la ligne de Type ne proposent que les mots du type de carte choisi, et la ligne s'adapte quand vous changez de type. Une carte qui a plusieurs illustrations a un sélecteur `‹ 1/N ›` dans le créateur pour en choisir une. **+ Jeton Monstre** et **+ Jeton non-Monstre** ajoutent des Jetons vierges. ⧉ ajoute à nouveau une carte avec une autre de ses illustrations, et les doublons gardent des illustrations différentes, pour imprimer plusieurs illustrations d'une même carte ; il peut aussi ouvrir le créateur à partir de cette carte, avec son texte, ses modifications et son illustration.
- **🔖 Code de Set (`GPRX-FR001`, ...)** avec registre JSON persistant et synchronisation Google Sheets optionnelle.
- **🏅 Édition, code de set et passcode :** le panneau Filigrane Proxy règle l'édition que chaque carte imprime sous son illustration (*1st Edition* avec son « st » en exposant, *LIMITED EDITION*, *SPEED DUEL*, *DUEL TERMINAL* ou votre propre texte) et si le code de set et le passcode sont les originaux, masqués ou votre propre texte. Dans ✎, une carte peut choisir les siens, ainsi que son propre texte de filigrane ou aucun. Les cartes Pendule les impriment là où les impriment les vraies cartes Pendule.
- **🖨️ Export PDF (`jsPDF`) :** grille centrée avec autant de cartes que la feuille en contient (**A5** à **A2**, **Letter**, **Legal**, **Tabloid**), curseurs d'échelle (70–130 %) et d'espacement (0–10 mm), traits de coupe, fond perdu, bordure de coupe en option (0,5 ou 1 mm), marge de sécurité de l'imprimante de 10 mm en option (désactivée par défaut) et dos **recto/verso en miroir**, à choisir parmi les miniatures de neuf dos (TCG, OCG, Coréen, Proxy Forge, Classique, Original, Master Duel, Hiéroglyphes, Anime) ou votre propre image.
- **👁️ Aperçu avant impression :** le sélecteur **Cartes / Aperçu avant impression** montre les feuilles que le PDF imprimera, chaque recto suivi de son verso en miroir quand un dos est choisi.
- **✂️ Siser Print & Cut (expérimental) :** marques de repérage Siser en option dans le PDF et fichier de découpe SVG avec les contours des cartes, pour découper la feuille imprimée avec Leonardo Design Studio (étapes dans le [README anglais](./README.md)).
- **🌗 Thèmes de couleur :** le menu des thèmes de la barre d'outils passe l'interface de Proxy Forge (par défaut) à Duel Disk, Millénium, Table de Duel, Classeur ou Original. Les cartes et les PDF restent identiques avec chaque thème.
- **💾 Paramètres enregistrés :** **Enregistrer les paramètres**, en bas de la barre latérale, garde les paramètres de la barre latérale pour votre prochaine visite, et télécharger un PDF ou un fichier de découpe les enregistre aussi. Ils restent dans votre navigateur, pour l'adresse où vous avez ouvert l'app, et n'en sortent jamais. Avec la version locale, **Générer et Télécharger PDF** envoie les cartes (leur texte, leurs modifications et les illustrations importées), le dos et les options du PDF au backend Python qui tourne sur votre ordinateur, et c'est lui qui crée le PDF ; l'app en ligne le crée dans votre navigateur. **Revenir aux paramètres enregistrés** et **Rétablir les paramètres par défaut** annulent vos changements. Un dos importé n'est pas conservé.

---

## 🐛 Signaler un Bug & Formats Futurs

Vous avez repéré un bug ou une traduction manquante ? **Ouvrez une Issue sur GitHub** (le bouton **"Signaler un Bug / Issue"** est aussi disponible en haut de l'application !).

👉 **[Signaler un Bug sur GitHub](https://github.com/GregorioCavulla/YGO_ProxyForge/issues)**

Le générateur est construit autour du **format Edison** (car c'est le format auquel je joue !). Il dessine désormais aussi les cartes **Xyz, Pendule, Lien, Compétence et Dieux Égyptiens** : si l'une d'elles s'imprime mal, ouvrez une issue.

<div align="center">

[![Étoile sur GitHub](https://img.shields.io/badge/⭐_Star_sur_GitHub-181717?style=for-the-badge&logo=github)](https://github.com/GregorioCavulla/YGO_ProxyForge/stargazers)
[![Ouvrir l'App](https://img.shields.io/badge/🚀_Ouvrir_l'App-GitHub_Pages-10b981?style=for-the-badge)](https://chrisleftwork.github.io/YGO_ProxyForge/)
[![Signaler un Bug](https://img.shields.io/badge/🐛_Signaler_un_Bug-Issues-ef4444?style=for-the-badge&logo=github)](https://github.com/GregorioCavulla/YGO_ProxyForge/issues)

</div>

---

## 🛠️ Version Locale Rapide (Conseillée pour > 54 cartes)

Pour les grands decks (**plus de 54 cartes**), la génération PDF dans le navigateur peut prendre plusieurs minutes. Téléchargez la **version locale avec backend Python** depuis **[Releases](https://github.com/chrisleftwork/YGO_ProxyForge/releases/latest)**.

**Windows (x64)** : téléchargez `YGO-ProxyForge-Windows.zip`, extrayez-le dans un dossier (le chemin peut contenir des espaces), puis double-cliquez sur **`YGO-ProxyForge.exe`**. Votre navigateur s'ouvre sur `http://127.0.0.1:8000` ; gardez la fenêtre de console ouverte.

**macOS (Apple silicon ; Mac Intel : utilisez Portable)** : téléchargez `YGO-ProxyForge-macOS.zip`, extrayez-le, puis, dans le Terminal et depuis le dossier extrait, lancez `./YGO-ProxyForge`. Votre navigateur s'ouvre à l'adresse affichée dans le Terminal, qui doit rester ouvert. [VERIFY-B08b: double-clic et éventuelle approbation au premier lancement sur macOS]

**Portable / Linux / source (Python 3.10+)** : téléchargez `YGO-ProxyForge-Portable.zip` (ou clonez le dépôt), extrayez-le (il s'ouvre dans un dossier `YGO-ProxyForge-Portable`), puis lancez depuis ce dossier **`Start-Local-Windows.bat`** (Windows) ou `./start-local.sh` (macOS / Linux). Au premier lancement, l'installation des paquets Python nécessite internet ; les lancements suivants n'en ont pas besoin. Sous macOS et Linux, si `uv` est installé, `start-local.sh` crée `.venv` avec Python 3.12 via uv, qui peut télécharger ce Python au premier lancement ; sinon il utilise le `python3` du système (3.10 ou plus récent). `Start-Local-Windows.bat` utilise `py -3` ou `python` du PATH et n'utilise pas uv. [VERIFY-B08b: besoin réseau et essai avec Python 3.10]

### 🖼️ Images Hi-Fi sans perte (facultatives)

Le Hi-Fi utilise des cadres, attributs, icônes et le dos « YGO Original » sans perte : 370 fichiers supplémentaires, 140,8 Mo de données logiques avant compression des archives. Ils sont inclus dans les téléchargements par défaut Windows, macOS et Portable. Lo-Fi reste le choix de départ. [VERIFY-B08b : confirmer le contenu des paquets et la taille des archives]

- Le sélecteur **Lo-Fi / Hi-Fi** (à côté du menu Thème) est toujours visible. Chaque nouvelle page démarre en **Lo-Fi**. Le changement redessine les cartes, l'aperçu de l'éditeur, l'aperçu d'impression et les PDF sans recharger votre deck.
- **Enregistrer les paramètres** garde votre choix pour la prochaine visite, à la même adresse. **Revenir aux paramètres enregistrés** retourne à ce choix ; **Rétablir les paramètres par défaut** revient à Lo-Fi.
- Si un fichier Hi-Fi manque (par exemple dans une version `-NoHiFi` ou après une copie endommagée), la carte concernée affiche Lo-Fi pour cette partie, avec un avertissement et un bouton **Réessayer** à côté de la carte. Le reste de la carte et du deck reste en Hi-Fi.
- Si un fichier Hi-Fi nécessaire manque à l'export PDF, l'export se met en pause. Vous pouvez choisir **Réessayer**, **Exporter tout en Lo-Fi** ou **Annuler**. Après deux échecs de nouvelle tentative, ou 30 secondes, selon ce qui arrive en premier, le panneau peut proposer **Exporter en qualité mixte** : Hi-Fi partout sauf pour les images listées, qui utilisent Lo-Fi. Les images listées sont affichées en premier, et rien n'est exporté tant que vous ne choisissez pas **Exporter avec ces images Lo-Fi** (ou **Pas maintenant**). Jusque-là, il continue de réessayer. Dans une version `-NoHiFi`, il ne reste aucun fichier Hi-Fi à mélanger : le panneau propose **Exporter tout en Lo-Fi** mais pas l'option mixte. Un PDF n'imprime jamais un cadre manquant. [VERIFY-B08b: libellés des boutons par rapport à l'interface]

**Versions et fichiers Hi-Fi**
- **Version par défaut** (Windows, macOS, Portable) : fichiers Hi-Fi inclus. Rien à faire.
- **Version `-NoHiFi`** : sans les fichiers Hi-Fi, plus légère. Obtenue avec l'option manuelle `omit_hifi` (ou `--omit-hifi` en local).
- **Application en ligne et dépôt cloné** : les fichiers sont déjà là.
- Pour ajouter les fichiers à une version `-NoHiFi`, téléchargez `YGO-ProxyForge-Masters.zip` depuis **la même release**, si elle le propose :
  1. Décompressez le ZIP dans un nouveau dossier vide.
  2. Copiez les quatre dossiers contenus dans son dossier `assets` (`lossless attributes`, `lossless backs`, `lossless frames`, `lossless icons`) dans le dossier `assets` déjà présent dans l'application. Ne remplacez pas le dossier `assets`.
     - Version portable ou code source : `assets` se trouve à côté de `index.html`.
     - Version Windows ou macOS : `assets` se trouve à côté de `index.html`, dans `_internal`.
  3. Fermez l'application, relancez-la et rechargez la page.

**Adresse et paramètres enregistrés** : les paramètres enregistrés sont propres à chaque adresse. L'application utilise `127.0.0.1` sur le port affiché dans la console. Si le port 8000 est occupé, elle utilise 8001, 8080 ou un autre port libre ; les paramètres enregistrés sur un port n'apparaissent pas sur un autre, enregistrez-les à nouveau.

**Hors ligne** : une fois l'application locale lancée, restaurer un projet enregistré, le modifier et exporter des PDF ne nécessitent pas internet. La recherche de cartes et le chargement d'illustrations depuis YGOPRODeck, la synchronisation du catalogue et le téléchargement d'illustrations depuis DeviantArt ou Imgur nécessitent internet. [VERIFY-B08b: essai hors ligne à froid, hôtes distants bloqués]

---

## 🧪 Vérification ciblée de l’interface (U1–U5)

Depuis la racine d’un dépôt source, lancez la vérification approuvée de l’interface et de l’accessibilité avec Node.js 22 ou version ultérieure :

```sh
node --test tests/lossless/js_app_ui.test.mjs
```

Les vérifications du dictionnaire s’exécutent sans navigateur. Les vérifications dans le navigateur sont ignorées si Chrome ou Chromium est absent ; une vérification ignorée reste incomplète, ce n’est pas une réussite. [VERIFY-B08b : consigner le résultat du contrôle ciblé]

---

## ⚖️ Mentions Légales & Fair Use

Projet fan-made non officiel destiné exclusivement au **playtest amical et hors tournoi** (`PROXY - NOT FOR TOURNAMENT USE`). Non affilié à Konami Digital Entertainment, Studio Dice, Shueisha ou Kazuki Takahashi. Données et illustrations issues de l'[API publique YGOPRODeck](https://ygoprodeck.com/api-guide/). L'application et ses téléchargements incluent deux petites tables tirées du texte des cartes : `token_stats.json` (Attribut, Niveau, ATK et DEF de 102 Jetons, lus dans le texte des cartes de YGOPRODeck par `tools/gen_token_stats.py`) et `edison_errata.json` (le texte anglais d'avant errata de 90 cartes). Elles incluent aussi les données de référence compactes et la table d'errata GOAT. [VERIFY-B08b: liste finale des fichiers de données inclus, avec sources et licences] Les dos de cartes officiels TCG, OCG et coréen viennent de [Yugipedia](https://yugipedia.com) ; les dos Master Duel, hiéroglyphes et anime viennent du projet [yugioh-proxy](https://github.com/lucasfrag/yugioh-proxy). Code source original sous [licence MIT](./LICENSE).

