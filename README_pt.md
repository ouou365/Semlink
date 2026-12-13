# Semlink para Obsidian

[English](README.md) · [简体中文](README_CN.md) · [繁體中文](README_zh-Hant.md) · [日本語](README_ja.md) · [한국어](README_ko.md) · [Deutsch](README_de.md) · [Français](README_fr.md) · [Español](README_es.md) · **Português** · [Italiano](README_it.md) · [Русский](README_ru.md)

**Faça perguntas sobre suas notas, confira os trechos citados e salve a resposta em Markdown.** O Semlink funciona na barra lateral do Obsidian com sua chave de API ou um modelo local.

![Semlink ao lado de uma nota no Obsidian](assets/screenshot-overview.png)

## Comece com uma nota

1. Procure **Semlink** nos plugins da comunidade do **Obsidian para computador 1.6.0 ou posterior**. Instale e ative o plugin.
2. Abra o Semlink pelo ícone à esquerda. Escolha um provedor, informe a chave de API se necessário e selecione um modelo de chat que possa usar ferramentas. Você também pode conectar um serviço local como o Ollama.
3. Arraste uma ata para o chat e pergunte “O que decidimos e quem ficou responsável pelo próximo passo?”. Clique no número da citação para conferir o texto original e salve a resposta como nota.
4. O modelo de chat já permite ler notas e pesquisar por palavras-chave. Para pesquisar por significado, escolha os caminhos a excluir em **Arquivos** e configure o **Modelo de embedding**.

Este guia descreve o código atual. Consulte as notas de versão para saber quais recursos estão disponíveis na sua instalação.

## Retome um projeto

- **Recupere o contexto.** Crie um projeto, selecione as pastas de origem e agrupe as conversas relacionadas. Expanda uma chamada de ferramenta para conferir a solicitação e os resultados.
- **Inclua documentos.** Arraste arquivos PDF, DOCX, PPT, PPTX ou TXT para o **Converter**. O destino padrão dos arquivos Markdown é `Converted documents`. Para digitalizações, o PaddleOCR baixa os modelos no primeiro uso e roda localmente. Você também pode escolher um modelo remoto que aceite imagens. Clique no progresso para ver o estado de cada página e o tempo restante.
- **Confira informações recentes.** Ative um serviço em **Conexões → Pesquisa na web**. Se necessário, insira a chave e clique em **Testar e salvar**. Peça referências separadas para suas notas e as fontes públicas. As opções são Tavily, Perplexity, Brave Search, Exa, SerpApi, You.com e DeepSeek.
- **Guarde rascunhos.** Abra **Histórico de versões da nota** no menu da nota ou na paleta de comandos. Salve a primeira versão para registrar as alterações automaticamente, comparar versões e restaurar o texto anterior.
- **Compartilhe o resultado.** Envie um link ou QR Code para leitura na rede local. Ao encerrar o compartilhamento, o link deixa de funcionar.

## Modelos e outros aplicativos

Em **Modelo**, filtre por recurso, configure chaves ou adicione um endpoint personalizado. Em [Explorar modelos](https://getsemlink.com/models/), compare janelas de contexto, tipos de entrada e saída, preços de API e assinaturas. Copie o ID do modelo do provedor escolhido.

Em **Conexões → MCP**, copie os dados de conexão de **semlink** para o Claude, Codex ou Cursor. O servidor integrado aceita conexões apenas do próprio computador, por padrão em `http://127.0.0.1:3001/mcp`. Deixe o Obsidian aberto enquanto o cliente pesquisa e lê suas notas.

## Gratuito e Pro

A pesquisa, o chat com citações, a indexação, o OCR local e o servidor MCP integrado são gratuitos. **Um pagamento único dá acesso vitalício ao Pro em até 3 dispositivos.** Ative a licença em **Geral → Licença**.

| Recurso | Gratuito | Pro |
| --- | --- | --- |
| Histórico | 5 conversas recentes | Pesquisa em títulos e mensagens salvas, fixação de conversas |
| Projetos | 1 projeto com 5 conversas ativas | Projetos e conversas ativas por projeto sem limite |
| Conversão simultânea | Até 3 arquivos | Até 10 arquivos |
| OCR remoto | Até 10 solicitações por minuto | Até 20 solicitações por minuto |
| Uso | Totais | Tendências e detalhes por modelo |

Por padrão, o Semlink mantém 500 conversas no dispositivo. Ao atingir o limite, remove primeiro as conversas mais antigas que não foram fixadas. Salve as respostas importantes como notas.

## Dados e custos

O índice e o histórico ficam no dispositivo. Conforme o recurso, os serviços em nuvem recebem perguntas e contexto, texto para indexação, imagens das páginas ou termos de pesquisa. Você pode usar modelos locais e desativar a pesquisa na web. Os provedores podem cobrar pelo uso das APIs separadamente. [Privacidade](https://getsemlink.com/privacy.html)

[Relatar um problema](https://github.com/ouou365/Semlink/issues) · [Licença MIT](LICENSE)
