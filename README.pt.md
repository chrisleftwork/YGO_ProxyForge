<div align="center">

[![Italiano](https://img.shields.io/badge/🇮🇹_Italiano-IT-1e293b?style=flat-square)](./README.md)
[![English](https://img.shields.io/badge/🇬🇧_English-EN-1e293b?style=flat-square)](./README.en.md)
[![Français](https://img.shields.io/badge/🇫🇷_Français-FR-1e293b?style=flat-square)](./README.fr.md)
[![Deutsch](https://img.shields.io/badge/🇩🇪_Deutsch-DE-1e293b?style=flat-square)](./README.de.md)
[![Português](https://img.shields.io/badge/🇵🇹_Português-ativo-22c55e?style=flat-square)](./README.pt.md)

# <picture><source media="(prefers-color-scheme: dark)" srcset="./assets/LogoLight.png"><source media="(prefers-color-scheme: light)" srcset="./assets/LogoDark.png"><img src="./assets/LogoDark.png" alt="YGO Edison Proxy Forge Logo" width="44" align="absmiddle" /></picture> YGO Edison Proxy Forge

**Proxies prontas para impressão no formato Edison (2010 / Pré-Xyz) — 100% estático, multilíngue, sem etapa de build.**

[![App Online](https://img.shields.io/badge/🚀_Abrir_App_Online-GitHub_Pages-10b981?style=for-the-badge)](https://gregoriocavulla.github.io/YGO_ProxyForge/)
[![Download Release](https://img.shields.io/badge/⬇️_Versão_Local-Releases-f59e0b?style=for-the-badge)](https://github.com/GregorioCavulla/YGO_ProxyForge/releases/latest)
[![Estrelas GitHub](https://img.shields.io/github/stars/GregorioCavulla/YGO_ProxyForge?style=for-the-badge&color=eab308)](https://github.com/GregorioCavulla/YGO_ProxyForge/stargazers)
![Estático](https://img.shields.io/badge/100%25-HTML5_Estático_%2B_ES_Modules-3b82f6?style=for-the-badge)
![Multilíngue](https://img.shields.io/badge/Multilíngue-IT_%7C_EN_%7C_FR_%7C_DE_%7C_PT-22c55e?style=for-the-badge)
![Licença: MIT](https://img.shields.io/badge/Licença_Código-MIT-8b5cf6?style=for-the-badge)

</div>

---

**Ciao, duelistas!** 👋 *(Feito com ❤️ na Itália!)*

**YGO Edison Proxy Forge** gera proxies nítidas a **350 DPI (`59 × 86 mm`)** diretamente no navegador — sem backend e com suporte **multilíngue completo**.

👉 **[Abrir a Web App no GitHub Pages](https://gregoriocavulla.github.io/YGO_ProxyForge/)**

---

## 🌍 Multilíngue desde a base

- **🌐 5 idiomas (`IT`, `EN`, `FR`, `DE`, `PT`):** alterne toda a interface e todas as cartas carregadas instantaneamente sem recarregar a página.
- **🧠 Busca inteligente entre idiomas:** cole uma lista mista (`3 Dragão Branco de Olhos Azuis`, `2 Stardust Dragon`, `1 46986414`) e a API **YGOPRODeck v7** resolve todas as cartas **no idioma escolhido**.
- **🏷️ Localização completa:** traduz Tipos, Subtipos, cabeçalhos (`[Carta de Magia]`, `[Carta de Armadilha]`), rótulos de Atributo (`TREVAS`, `LUZ`, `MAGIA`, `ARMADILHA`), acentos (`á, ã, ç, é, ô...`) e versalete (Small Caps).

---

## ✨ Recursos principais

- **🎯 Foco no Formato Edison (Pré-Xyz):** todos os 7 frames clássicos (*Normal, Efeito, Ritual, Fusão, Sincro, Magia, Armadilha*).
- **📥 Importação multiformato:** texto livre, arquivos **`.ydk`** (arrastar e soltar) e links **`ydke://`**.
- **🎨 Motor Canvas de 5 camadas (`813 × 1185 px`):** texto justificado com ajuste automático de fonte, controle de quantidade, troca/upload de arte e marca d'água.
- **🔖 Código de Set (`GPRX-PT001`, ...)** persistido em JSON local e sincronizável com Google Sheets.
- **🖨️ Exportação PDF (`jsPDF`):** grade centralizada com quantas cartas couberem na folha (**A5** a **A2**, **Letter**, **Legal**, **Tabloid**), marcas de corte e versos **espelhados para impressão frente e verso**.
- **✂️ Siser Print & Cut (experimental):** marcas de registro Siser opcionais no PDF e um arquivo de corte SVG com os contornos das cartas, para cortar a folha impressa com o Leonardo Design Studio (passos no [README em inglês](./README.en.md)).

---

## 🐛 Reportar Bugs & Formatos Futuros

Encontrou algum bug ou erro de tradução? **Abra uma Issue no GitHub** (também há o botão **"Reportar Bug / Issue"** no topo da página da aplicação!).

👉 **[Reportar Bug ou Sugerir Melhoria no GitHub](https://github.com/GregorioCavulla/YGO_ProxyForge/issues)**

Por enquanto o gerador é focado no **formato Edison** (porque é o formato que eu jogo!), mas dependendo do interesse da comunidade e apoio voluntário ao desenvolvimento open-source, posso considerar expandir no futuro para formatos mais recentes (**Xyz, Pêndulo, Link**).

<div align="center">

[![Estrela no GitHub](https://img.shields.io/badge/⭐_Star_no_GitHub-181717?style=for-the-badge&logo=github)](https://github.com/GregorioCavulla/YGO_ProxyForge/stargazers)
[![Abrir App](https://img.shields.io/badge/🚀_Abrir_App-GitHub_Pages-10b981?style=for-the-badge)](https://gregoriocavulla.github.io/YGO_ProxyForge/)
[![Reportar Bug](https://img.shields.io/badge/🐛_Reportar_Bug-Issues-ef4444?style=for-the-badge&logo=github)](https://github.com/GregorioCavulla/YGO_ProxyForge/issues)

</div>

---

## 🛠️ Versão Local Rápida (Recomendada para > 54 cartas)

Para decks grandes (**mais de 54 cartas**), a geração de PDF no navegador pode levar vários minutos. Baixe a **versão local com backend em Python** na seção **[Releases](https://github.com/GregorioCavulla/YGO_ProxyForge/releases/latest)** (`YGO-ProxyForge-Windows.zip`, `YGO-ProxyForge-macOS.zip` ou `YGO-ProxyForge-Portable.zip`), extraia o arquivo e execute **`YGO-ProxyForge.exe`** (ou `./start-local.sh` / `Start-Local-Windows.bat`).

---

## ⚖️ Aviso Legal & Fair Use

Projeto de fã não oficial destinado exclusivamente a **playtest casual** (`PROXY - NOT FOR TOURNAMENT USE`). Sem afiliação com Konami Digital Entertainment, Studio Dice, Shueisha ou Kazuki Takahashi. Dados e artes obtidos dinamicamente da [API pública YGOPRODeck](https://ygoprodeck.com/api-guide/). Código-fonte original sob a [Licença MIT](./LICENSE).

