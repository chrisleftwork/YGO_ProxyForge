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

Para decks grandes (**mais de 54 cartas**), a geração de PDF no navegador pode levar vários minutos. Baixe a **versão local com backend em Python** na seção **[Releases](https://github.com/chrisleftwork/YGO_ProxyForge/releases/latest)**.

**Windows (x64):** baixe `YGO-ProxyForge-Windows.zip`, extraia em uma pasta (o caminho pode ter espaços) e clique duas vezes em **`YGO-ProxyForge.exe`**. O navegador abre `http://127.0.0.1:8000`; mantenha a janela do console aberta.

**macOS (Apple silicon; Mac Intel: use o Portable):** baixe `YGO-ProxyForge-macOS.zip` e extraia. No Terminal, dentro da pasta extraída, execute `./YGO-ProxyForge`. O navegador abre o endereço mostrado no Terminal; mantenha a janela aberta. [VERIFY-B08b: clique duplo e possível aprovação no primeiro início no macOS]

**Portable / Linux / código-fonte (Python 3.10+):** baixe `YGO-ProxyForge-Portable.zip` (ou clone o repositório), extraia (abre-se a pasta `YGO-ProxyForge-Portable`) e execute, de dentro dela, **`Start-Local-Windows.bat`** (Windows) ou `./start-local.sh` (macOS / Linux). No primeiro início, a instalação dos pacotes Python precisa de internet; os próximos inícios não. No macOS e Linux, se o `uv` estiver instalado, o `start-local.sh` cria o `.venv` com Python 3.12 pelo uv, que pode baixar esse Python no primeiro início; caso contrário usa o `python3` do sistema (3.10 ou mais novo). O `Start-Local-Windows.bat` usa `py -3` ou `python` do PATH e não usa uv. [VERIFY-B08b: necessidade de rede e teste com Python 3.10]

### 🖼️ Imagens Hi-Fi sem perdas (opcional)

O Hi-Fi usa molduras, atributos, ícones e o verso “YGO Original” sem perda de qualidade: 370 arquivos adicionais, 140,8 MB de dados lógicos antes da compressão dos arquivos compactados. Eles vêm nos downloads padrão Windows, macOS e Portable. O Lo-Fi é a escolha inicial. [VERIFY-B08b: confirmar o conteúdo dos pacotes e o tamanho dos arquivos compactados]

- A chave **Lo-Fi / Hi-Fi** (ao lado do menu Tema) fica sempre visível. Cada página nova começa em **Lo-Fi**. Trocar redesenha as cartas, a prévia do editor, a prévia de impressão e os PDFs sem recarregar o seu deck.
- **Salvar configurações** guarda a sua escolha para a próxima visita, no mesmo endereço. **Voltar às configurações salvas** retorna a essa escolha; **Restaurar as configurações padrão** volta ao Lo-Fi.
- Se faltar um arquivo Hi-Fi (por exemplo numa versão `-NoHiFi` ou depois de uma cópia danificada), a carta afetada mostra Lo-Fi nessa parte, com um aviso e um botão **Tentar novamente** ao lado da carta. O resto da carta e do deck continua em Hi-Fi.
- Se faltar um arquivo Hi-Fi necessário na exportação de PDF, a exportação pausa. Você pode escolher **Tentar novamente**, **Exportar tudo em Lo-Fi** ou **Cancelar**. Depois de duas tentativas falhas, ou 30 segundos, o que vier primeiro, o painel pode oferecer **Exportar qualidade mista**: Hi-Fi em tudo, exceto nas imagens listadas, que usam Lo-Fi. As imagens listadas aparecem primeiro, e nada é exportado até você escolher **Exportar com estas imagens Lo-Fi** (ou **Agora não**). Até lá, continua tentando. Numa versão `-NoHiFi` não sobra nenhum arquivo Hi-Fi para misturar: o painel oferece **Exportar tudo em Lo-Fi**, mas não a opção mista. Um PDF nunca imprime uma moldura faltando. [VERIFY-B08b: rótulos dos botões em relação à interface]

**Versões e arquivos Hi-Fi**
- **Versão padrão** (Windows, macOS, Portable): inclui os arquivos Hi-Fi. Nada a fazer.
- **Versão `-NoHiFi`**: sem os arquivos Hi-Fi, mais leve. Gerada pela opção manual `omit_hifi` (ou `--omit-hifi` localmente).
- **App online e repositório clonado**: os arquivos já estão lá.
- Para acrescentar os arquivos a uma versão `-NoHiFi`, baixe `YGO-ProxyForge-Masters.zip` da **mesma release**, se ela oferecer:
  1. Extraia o ZIP em uma pasta nova e vazia.
  2. Copie as quatro pastas que estão na pasta `assets` dele (`lossless attributes`, `lossless backs`, `lossless frames`, `lossless icons`) para a pasta `assets` que já existe no app. Não substitua a pasta `assets`.
     - Portable ou código-fonte: `assets` fica ao lado de `index.html`.
     - Pacote Windows ou macOS: `assets` fica ao lado de `index.html`, dentro de `_internal`.
  3. Feche o app, abra-o novamente e recarregue a página.

**Endereço e configurações salvas:** as configurações salvas valem separadamente para cada endereço. O app roda em `127.0.0.1` na porta mostrada no console. Se a porta 8000 estiver ocupada, ele usa 8001, 8080 ou outra porta livre; configurações salvas numa porta não aparecem em outra, então salve-as de novo.

**Offline:** com o app local em execução, restaurar um projeto salvo, editá-lo e exportar PDFs não precisam de internet. Buscar cartas e carregar artes do YGOPRODeck, sincronizar o catálogo e baixar artes do DeviantArt ou Imgur precisam de internet. [VERIFY-B08b: teste offline a frio com hosts remotos bloqueados]

---

## 🧪 Verificação direcionada da interface (U1–U5)

Na raiz de um checkout do código-fonte, execute a verificação aprovada da interface e acessibilidade com Node.js 22 ou superior:

```sh
node --test tests/lossless/js_app_ui.test.mjs
```

As verificações do dicionário são executadas sem navegador. As verificações no navegador são ignoradas se Chrome ou Chromium não estiver disponível; uma etapa ignorada continua incompleta, não é aprovação. [VERIFY-B08b: registrar o resultado da verificação direcionada]

---

## ⚖️ Aviso Legal & Fair Use

Projeto de fã não oficial destinado exclusivamente a **playtest casual** (`PROXY - NOT FOR TOURNAMENT USE`). Sem afiliação com Konami Digital Entertainment, Studio Dice, Shueisha ou Kazuki Takahashi. Dados e artes obtidos dinamicamente da [API pública YGOPRODeck](https://ygoprodeck.com/api-guide/). O app e seus downloads incluem duas pequenas tabelas tiradas do texto das cartas: `token_stats.json` (Atributo, Nível, ATK e DEF de 102 Fichas, lidos do texto das cartas do YGOPRODeck por `tools/gen_token_stats.py`) e `edison_errata.json` (o texto em inglês de antes da errata de 90 cartas). Também incluem os dados de referência compactos e a tabela de errata GOAT. [VERIFY-B08b: lista final dos arquivos de dados incluídos, com fontes e licenças] Os versos oficiais TCG, OCG e coreano vêm da [Yugipedia](https://yugipedia.com); os versos Master Duel, hieróglifos e anime vêm do projeto [yugioh-proxy](https://github.com/lucasfrag/yugioh-proxy). Código-fonte original sob a [Licença MIT](./LICENSE).

