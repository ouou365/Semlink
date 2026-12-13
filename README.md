# Semlink for Obsidian

**English** · [简体中文](README_CN.md) · [繁體中文](README_zh-Hant.md) · [日本語](README_ja.md) · [한국어](README_ko.md) · [Deutsch](README_de.md) · [Français](README_fr.md) · [Español](README_es.md) · [Português](README_pt.md) · [Italiano](README_it.md) · [Русский](README_ru.md)

**Ask questions across your notes, check the passages behind an answer, and save the result as Markdown.** Semlink runs in the Obsidian sidebar. Choose your own AI provider or connect a local model.

![Semlink open beside a Markdown note in Obsidian](assets/screenshot-overview.png)

## Try it with one note

1. In **Obsidian Desktop 1.6.0 or later**, open **Settings → Community plugins → Browse**. Search for **Semlink**, install it and enable it.
2. Click the Semlink ribbon icon. Follow the setup guide to choose a provider, enter an API key if required, and select a chat model that supports tool calls. You can also connect a compatible local endpoint such as Ollama.
3. Drag a meeting note into the chat and ask, “What did we decide, and who owns the next step?” Click a numbered citation to check the passage. Save the answer as a new note if you want to keep it.
4. **Add semantic search when you need it.** The chat model can already read notes and search by keyword. In **Semlink settings → Files**, choose any paths to exclude, then set up an **Embedding Model**. Semlink can now combine exact matches with related passages, even if they use different words.

Some features in this guide may be newer than your installed version. Check the [release notes](https://github.com/ouou365/Semlink/releases) for availability.

## Bring a project back into focus

- **Start with the sources.** Create a project, choose its source folders and group related chats under it. Ask Semlink to compare an early proposal with later decisions. Expand a tool call to inspect its request and results.
- **Bring in documents.** Drop PDF, DOCX, PPT, PPTX or TXT files into **Converter**. By default, Markdown goes to `Converted documents` in your vault. For scanned pages, local PaddleOCR downloads its models on first use. You can also choose a remote vision model. Click a file’s progress to see page status and time remaining.
- **Check what changed.** Enable a provider under **Link → Web Search** and ask, “Which assumptions in this proposal have changed? Cite my notes and the current public sources separately.” If prompted, enter your key and choose **Test & Save**. Supported services include Tavily, Perplexity, Brave Search, Exa, SerpApi, You.com and DeepSeek.
- **Keep a draft you can return to.** Open **Note version history** from a Markdown note’s menu or the command palette. Save a named version to start tracking changes, compare revisions and restore an earlier draft.
- **Share the outcome.** Send a read-only link or QR code to someone on your local network. Stop sharing to revoke access.

## Choose models and connect other apps

In **Semlink settings → Model**, filter models by capability, configure provider keys or add a custom endpoint. Use the [Model Hub](https://getsemlink.com/models/) to compare context windows, input and output types, API prices and subscription options. Copy the model ID for your chosen provider.

For Claude, Codex, Cursor or another MCP client, open **Link → MCP** and copy the connection details for **semlink**. The built-in server listens on your computer, normally at `http://127.0.0.1:3001/mcp`. Keep Obsidian open while the client searches or reads your vault.

## Free and Pro

Vault search, AI chat with citations, indexing, local OCR and the built-in MCP server are free. **Buy Pro once for lifetime access on up to three devices.** Activate your license under **General → License**. [View pricing](https://getsemlink.com/#pricing)

| Feature | Free | Pro |
| --- | --- | --- |
| Chat history | 5 most recent chats | Search all saved titles and messages and pin chats |
| Projects | 1 project, up to 5 unarchived chats | No project or per-project chat limit |
| Concurrent document conversions | Up to 3 files | Up to 10 files |
| Remote OCR | Up to 10 requests/min | Up to 20 requests/min |
| Usage | Summary totals | Detailed trends and per-model breakdowns |

Semlink keeps up to 500 chats locally by default. Above that limit, Semlink removes the least recently updated unpinned chats first. Save important answers as notes for long-term reference.

## Data and provider costs

Your index and chat history live on your device. Cloud chat providers receive prompts and selected context. Cloud embedding providers receive text for indexing, remote OCR providers receive page images, and web search services receive search queries. You can use local models and turn off web search in **Link**.

API usage is billed separately by your providers. The Pro license covers plugin features. [Privacy policy](https://getsemlink.com/privacy.html)

[Report an issue](https://github.com/ouou365/Semlink/issues) · [MIT license](LICENSE)
