<div align="center">

[![Italiano](https://img.shields.io/badge/🇮🇹_Italiano-IT-1e293b?style=flat-square)](./README.it.md)
[![English](https://img.shields.io/badge/🇬🇧_English-EN-1e293b?style=flat-square)](./README.md)
[![Français](https://img.shields.io/badge/🇫🇷_Français-FR-1e293b?style=flat-square)](./README.fr.md)
[![Deutsch](https://img.shields.io/badge/🇩🇪_Deutsch-DE-1e293b?style=flat-square)](./README.de.md)
[![Português](https://img.shields.io/badge/🇵🇹_Português-ativo-22c55e?style=flat-square)](./README.pt.md)

# <picture><source media="(prefers-color-scheme: dark)" srcset="./assets/LogoLight.png"><source media="(prefers-color-scheme: light)" srcset="./assets/LogoDark.png"><img src="./assets/LogoDark.png" alt="YGO Edison Proxy Forge Logo" width="44" align="absmiddle" /></picture> YGO Edison Proxy Forge

**Proxies prontas para impressão no formato Edison (2010 / Pré-Xyz) — 100% estático, multilíngue, sem etapa de build.**

[![App Online](https://img.shields.io/badge/🚀_Abrir_App_Online-GitHub_Pages-10b981?style=for-the-badge)](https://chrisleftwork.github.io/YGO_ProxyForge/)
[![Download Release](https://img.shields.io/badge/⬇️_Versão_Local-Releases-f59e0b?style=for-the-badge)](https://github.com/chrisleftwork/YGO_ProxyForge/releases/latest)
[![Estrelas GitHub](https://img.shields.io/github/stars/GregorioCavulla/YGO_ProxyForge?style=for-the-badge&color=eab308)](https://github.com/GregorioCavulla/YGO_ProxyForge/stargazers)
![Estático](https://img.shields.io/badge/100%25-HTML5_Estático_%2B_ES_Modules-3b82f6?style=for-the-badge)
![Multilíngue](https://img.shields.io/badge/Multilíngue-IT_%7C_EN_%7C_FR_%7C_DE_%7C_PT-22c55e?style=for-the-badge)
![Licença: MIT](https://img.shields.io/badge/Licença_Código-MIT-8b5cf6?style=for-the-badge)

</div>

---

**Ciao, duelistas!** 👋 *(Feito com ❤️ na Itália!)*

**YGO Edison Proxy Forge** gera proxies nítidas a **350 DPI (`59 × 86 mm`)** diretamente no navegador — sem backend e com suporte **multilíngue completo**.

👉 **[Abrir a Web App no GitHub Pages](https://chrisleftwork.github.io/YGO_ProxyForge/)**

---

## 🌍 Multilíngue desde a base

- **🌐 5 idiomas (`IT`, `EN`, `FR`, `DE`, `PT`):** alterne toda a interface e todas as cartas carregadas instantaneamente sem recarregar a página.
- **🧠 Busca inteligente entre idiomas:** cole uma lista mista (`3 Dragão Branco de Olhos Azuis`, `2 Stardust Dragon`, `1 46986414`) e a API **YGOPRODeck v7** resolve todas as cartas **no idioma escolhido**.
- **🏷️ Localização completa:** traduz Tipos, Subtipos, cabeçalhos (`[Carta de Magia]`, `[Carta de Armadilha]`), rótulos de Atributo (`TREVAS`, `LUZ`, `MAGIA`, `ARMADILHA`) e acentos (`á, ã, ç, é, ô...`). Nomes, linhas de Tipo e cabeçalhos são impressos exatamente como estão escritos: maiúsculas em altura total, as outras letras em versalete, sem mudar maiúsculas e minúsculas.

---

## ✨ Recursos principais

- **🎯 Formato Edison em primeiro lugar (Pré-Xyz):** construído em torno dos 7 frames da era Edison (*Normal, Efeito, Ritual, Fusão, Sincro, Magia, Armadilha*), também desenha cartas Xyz, Pêndulo, Link, Ficha, Habilidade (Skill) e Deuses Egípcios.
- **📥 Importação multiformato:** texto livre, arquivos **`.ydk`** (arrastar e soltar) e links **`ydke://`**, com ou sem o side deck, substituindo a lista atual ou adicionando as cartas depois dela.
- **🖼️ Escolha das artes:** todas as artes de cada carta são carregadas. Para cartas com mais de uma, escolha **Padrão**, **Alternativa** ou **Perguntar**, que abre uma janela com uma miniatura de cada arte.
- **🎨 Motor Canvas de 5 camadas (`813 × 1185 px`):** texto justificado com ajuste automático de fonte, controle de quantidade, troca/upload de arte, duplicação de cartas (⧉) e marca d'água.
- **📏 Texto que não cabe:** textos longos diminuem passo a passo, até 13 px (11 px no efeito Pêndulo). Sob as caixas **Texto do efeito** e **Efeito Pêndulo**, ✎ e o criador de cartas dizem quantas linhas cabem. Um texto ainda longo demais no menor tamanho deixa essa linha âmbar e oferece **Reduzir para caber** (linhas mais juntas, letras do mesmo tamanho) ou **Imprimir sem essas linhas** (a pergunta volta quando o texto ou o layout muda); **Desfazer** volta atrás. Uma carta que perde linhas sem uma escolha mostra ⚠ na sua miniatura, e **Gerar e Baixar PDF** lista essas cartas primeiro: edite uma, reduza-as, imprima-as sem essas linhas ou cancele.
- **📝 Opções de texto:** cartas de Magia em inglês podem dizer "Magic", como as cartas antigas. Monstros Normais não levam "Normal" na linha de Tipo (o frame amarelo já o mostra), a menos que você marque a opção que o devolve.
- **✏️ Editor e criador de cartas:** ✎, ou um clique na própria carta, abre uma janela de edição com pré-visualização ao vivo (nome, linha de Tipo, textos, ATK/DEF, Atributo, Nível/Classe, Escalas Pêndulo, Setas Link e Classificação Link, ícone de Magia/Armadilha); cada campo tem seu próprio Restaurar e as edições valem para todas as cópias e para o PDF. A linha de Tipo dos monstros tem campos para Tipo, Invocação, Pêndulo, Habilidade, Regulador e Efeito/Normal, com as palavras do idioma escolhido; você ainda pode digitar qualquer linha à mão. **+ Carta personalizada** cria uma carta do zero em qualquer frame que a aplicação desenha, mais Dark Synchro e Lendária, com a sua arte. Os campos da linha de Tipo oferecem só as palavras do tipo de carta escolhido, e a linha se ajusta quando você troca o tipo. Uma carta com várias artes ganha um seletor `‹ 1/N ›` no criador para escolher uma. **+ Ficha de Monstro** e **+ Ficha não-Monstro** adicionam Fichas em branco. ⧉ adiciona uma carta de novo com outra das suas artes, e as duplicatas ficam com artes diferentes, para imprimir várias artes da mesma carta; também pode abrir o criador a partir dessa carta, com o texto, as edições e a arte dela.
- **🔖 Código de Set (`GPRX-PT001`, ...)** persistido em JSON local e sincronizável com Google Sheets.
- **🏅 Edição, código de set e passcode:** o painel Marca d'água Proxy define a edição que cada carta imprime sob a arte (*1st Edition* com o "st" sobrescrito, *LIMITED EDITION*, *SPEED DUEL*, *DUEL TERMINAL* ou um texto seu) e se o código de set e o passcode são os originais, ocultos ou um texto seu. Em ✎ uma carta pode escolher os seus, e o seu próprio texto da marca d'água ou nenhum. As cartas Pêndulo os imprimem onde as cartas Pêndulo reais os imprimem.
- **🖨️ Exportação PDF (`jsPDF`):** grade centralizada com quantas cartas couberem na folha (**A5** a **A2**, **Letter**, **Legal**, **Tabloid**), controles deslizantes de escala (70–130%) e espaço entre cartas (0–10 mm), marcas de corte, sangria, borda de corte opcional (0,5 ou 1 mm), margem de segurança da impressora opcional de 10 mm (desligada por padrão) e versos **espelhados para impressão frente e verso**, escolhidos entre miniaturas de nove versos (TCG, OCG, Coreano, Proxy Forge, Clássico, Original, Master Duel, Hieróglifos, Anime) ou uma imagem sua.
- **👁️ Pré-visualização de impressão:** o seletor **Cartas / Pré-visualização de impressão** mostra as folhas que o PDF vai imprimir, cada frente seguida do seu verso espelhado quando um verso é escolhido.
- **✂️ Siser Print & Cut (experimental):** marcas de registro Siser opcionais no PDF e um arquivo de corte SVG com os contornos das cartas, para cortar a folha impressa com o Leonardo Design Studio (passos no [README em inglês](./README.md)).
- **🌗 Temas de cores:** o menu de temas na barra de ferramentas troca a interface entre Proxy Forge (padrão), Duel Disk, Milênio, Mesa de Duelo, Fichário e Original. As cartas e os PDFs ficam iguais em todos os temas.
- **💾 Configurações salvas:** **Salvar configurações**, no fim da barra lateral, guarda as configurações da barra lateral para a sua próxima visita, e baixar um PDF ou um arquivo de corte também as salva. Elas ficam no seu navegador, para o endereço em que você abriu o app, e nunca saem dele. Com a versão local, **Gerar e Baixar PDF** envia as cartas (o texto, as edições e as artes enviadas), o verso e as opções do PDF para o backend Python que roda no seu próprio computador, que cria o PDF; o app online o cria no seu navegador. **Voltar às configurações salvas** e **Restaurar as configurações padrão** desfazem as suas mudanças. Um verso enviado não é guardado.

---

## 🐛 Reportar Bugs & Formatos Futuros

Encontrou algum bug ou erro de tradução? **Abra uma Issue no GitHub** (também há o botão **"Reportar Bug / Issue"** no topo da página da aplicação!).

👉 **[Reportar Bug ou Sugerir Melhoria no GitHub](https://github.com/GregorioCavulla/YGO_ProxyForge/issues)**

O gerador é construído em torno do **formato Edison** (porque é o formato que eu jogo!). Agora também desenha cartas **Xyz, Pêndulo, Link, Habilidade (Skill) e Deuses Egípcios**: se alguma delas sair errada, abra uma Issue.

<div align="center">

[![Estrela no GitHub](https://img.shields.io/badge/⭐_Star_no_GitHub-181717?style=for-the-badge&logo=github)](https://github.com/GregorioCavulla/YGO_ProxyForge/stargazers)
[![Abrir App](https://img.shields.io/badge/🚀_Abrir_App-GitHub_Pages-10b981?style=for-the-badge)](https://chrisleftwork.github.io/YGO_ProxyForge/)
[![Reportar Bug](https://img.shields.io/badge/🐛_Reportar_Bug-Issues-ef4444?style=for-the-badge&logo=github)](https://github.com/GregorioCavulla/YGO_ProxyForge/issues)

</div>

---

## 🛠️ Versão Local Rápida (Recomendada para > 54 cartas)

Para decks grandes (**mais de 54 cartas**), a geração de PDF no navegador pode levar vários minutos. Baixe a **versão local com backend em Python** na seção **[Releases](https://github.com/chrisleftwork/YGO_ProxyForge/releases/latest)** (`YGO-ProxyForge-Windows.zip`, `YGO-ProxyForge-macOS.zip` ou `YGO-ProxyForge-Portable.zip`), extraia o arquivo e execute **`YGO-ProxyForge.exe`** (ou `./start-local.sh` / `Start-Local-Windows.bat`).

### 🖼️ Opcional: imagens sem perdas para o Hi-Fi

O app local também pode usar molduras, atributos, ícones e o verso “YGO Original” sem perdas. O conjunto de origem tem 401 arquivos master Hi-Fi, cerca de 141 MB antes da compactação ZIP. Ao enviar uma tag de versão, o fluxo do GitHub gera os ZIPs padrão com os arquivos Hi-Fi. Em uma execução manual, `omit_hifi` seleciona as variantes `-NoHiFi`. A opção `include_masters` acrescenta o `YGO-ProxyForge-Masters.zip` a qualquer uma das variantes. Os pacotes locais incluem os arquivos Hi-Fi por padrão. `--omit-hifi` omite esses arquivos e o comando `masters` cria o ZIP separado. Os 141 MB se referem aos arquivos de imagem antes da compactação, não ao tamanho do ZIP baixado nem do app instalado. O app nunca baixa esse pacote por conta própria.

1. Extraia o ZIP em uma pasta nova e vazia.
2. Copie as quatro pastas que estão na pasta `assets` dele (`lossless attributes`, `lossless backs`, `lossless frames`, `lossless icons`) para a pasta `assets` que já existe no app. Não substitua a pasta `assets`.
   - Portable ou código-fonte: `assets` fica ao lado de `index.html`.
   - Pacote Windows ou macOS: `assets` fica ao lado de `index.html`, dentro de `_internal`.
3. Feche o app, abra-o novamente e recarregue a página.

A chave **Lo-Fi / Hi-Fi** fica sempre visível ao lado do menu Tema. Se faltar uma imagem Hi-Fi, a carta afetada usa a imagem Lo-Fi correspondente nessa parte e mostra um aviso.

---

## ⚖️ Aviso Legal & Fair Use

Projeto de fã não oficial destinado exclusivamente a **playtest casual** (`PROXY - NOT FOR TOURNAMENT USE`). Sem afiliação com Konami Digital Entertainment, Studio Dice, Shueisha ou Kazuki Takahashi. Dados e artes obtidos dinamicamente da [API pública YGOPRODeck](https://ygoprodeck.com/api-guide/). O app e seus downloads incluem duas pequenas tabelas tiradas do texto das cartas: `token_stats.json` (Atributo, Nível, ATK e DEF de 102 Fichas, lidos do texto das cartas do YGOPRODeck por `tools/gen_token_stats.py`) e `edison_errata.json` (o texto em inglês de antes da errata de 90 cartas). Os versos oficiais TCG, OCG e coreano vêm da [Yugipedia](https://yugipedia.com); os versos Master Duel, hieróglifos e anime vêm do projeto [yugioh-proxy](https://github.com/lucasfrag/yugioh-proxy). Código-fonte original sob a [Licença MIT](./LICENSE).

Alguns elementos gráficos, como molduras, bordas, gráficos de Link e ícones de Atributo, usam material do **ygocarder**. O README do projeto agradece a Grezar, 9558able, SlackerMagician e icycatelf pelos modelos que forneceram. [Créditos das imagens](./assets/CREDITS.txt)
