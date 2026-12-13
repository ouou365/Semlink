# Semlink per Obsidian

[English](README.md) · [简体中文](README_CN.md) · [繁體中文](README_zh-Hant.md) · [日本語](README_ja.md) · [한국어](README_ko.md) · [Deutsch](README_de.md) · [Français](README_fr.md) · [Español](README_es.md) · [Português](README_pt.md) · **Italiano** · [Русский](README_ru.md)

**Fai domande sulle tue note, controlla i passaggi citati e salva la risposta in Markdown.** Semlink funziona nella barra laterale di Obsidian con la tua chiave API o un modello locale.

![Semlink accanto a una nota in Obsidian](assets/screenshot-overview.png)

## Inizia con una nota

1. Cerca **Semlink** tra i plugin della comunità in **Obsidian per desktop 1.6.0 o successivo**. Installa e attiva il plugin.
2. Apri Semlink dall’icona a sinistra. Scegli un fornitore, inserisci la chiave API se richiesta e seleziona un modello di chat in grado di usare strumenti. Puoi anche collegare un servizio locale come Ollama.
3. Trascina un verbale nella chat e chiedi «Che cosa abbiamo deciso e a chi spetta il prossimo passo?». Fai clic sul numero della citazione per verificare il testo e salva la risposta in una nuova nota.
4. Per leggere le note e cercare parole chiave basta il modello di chat. Per la ricerca semantica, scegli i percorsi da escludere in **File** e configura il **Modello di embedding**.

Questa guida descrive il codice attuale. Consulta le note di rilascio per le funzionalità della versione installata.

## Riprendi un progetto

- **Ricostruisci le decisioni.** Crea un progetto, scegli le cartelle di origine e raggruppa le conversazioni pertinenti. Espandi la chiamata a uno strumento per vedere la richiesta e i risultati.
- **Aggiungi documenti.** Trascina i file PDF, DOCX, PPT, PPTX o TXT in **Converter**. La cartella predefinita per i file Markdown è `Converted documents`. Per le scansioni, PaddleOCR scarica i modelli al primo utilizzo ed esegue il riconoscimento sul dispositivo. Puoi anche scegliere un modello remoto che accetti immagini. Fai clic sull’avanzamento per vedere lo stato delle pagine e il tempo rimanente.
- **Verifica le novità.** Attiva un servizio in **Connessioni → Ricerca sul web**. Se richiesto, inserisci la chiave e scegli **Testa e salva**. Chiedi di distinguere le fonti pubbliche dalle tue note. Puoi scegliere tra Tavily, Perplexity, Brave Search, Exa, SerpApi, You.com e DeepSeek.
- **Conserva le bozze.** Apri **Cronologia delle versioni della nota** dal menu della nota o dalla tavolozza dei comandi. Salva una prima versione per registrare automaticamente le modifiche, confrontare versioni e ripristinare una bozza.
- **Condividi il risultato.** Invia un link o un codice QR per la lettura sulla rete locale. Quando interrompi la condivisione il link si disattiva.

## Modelli e altre applicazioni

In **Modello** puoi filtrare per funzionalità, configurare le chiavi e aggiungere endpoint personalizzati. In [Esplora modelli](https://getsemlink.com/models/) confronta finestre di contesto, tipi di input e output, prezzi delle API e abbonamenti. Copia l’ID del modello scelto.

In **Connessioni → MCP** copia i parametri di **semlink** per Claude, Codex o Cursor. Il server integrato accetta connessioni solo dal computer locale, di norma all’indirizzo `http://127.0.0.1:3001/mcp`. Tieni aperto Obsidian mentre il client cerca e legge le note.

## Versione gratuita e Pro

La ricerca, la chat con citazioni, l’indicizzazione, l’OCR locale e il server MCP integrato sono gratuiti. **Con un solo acquisto puoi usare Pro a vita su un massimo di 3 dispositivi.** Attiva la licenza in **Generali → Licenza**.

| Funzione | Gratis | Pro |
| --- | --- | --- |
| Cronologia | Le ultime 5 chat | Ricerca nei titoli e nei messaggi salvati, chat in evidenza |
| Progetti | 1 progetto con 5 chat attive | Progetti e chat attive per progetto illimitati |
| Conversioni simultanee | Fino a 3 file | Fino a 10 file |
| OCR remoto | Fino a 10 richieste al minuto | Fino a 20 richieste al minuto |
| Utilizzo | Totali | Andamento e dettagli per modello |

Per impostazione predefinita Semlink conserva 500 chat sul dispositivo. Oltre questa soglia elimina prima le chat meno recenti tra quelle non fissate. Salva le risposte importanti come note.

## Dati e costi

L’indice e la cronologia restano sul dispositivo. A seconda della funzione, i servizi cloud ricevono domande e contesto, testo da indicizzare, immagini delle pagine o termini di ricerca. Puoi usare modelli locali e disattivare la ricerca web. I fornitori possono addebitare separatamente l’uso delle API. [Privacy](https://getsemlink.com/privacy.html)

[Segnala un problema](https://github.com/ouou365/Semlink/issues) · [Licenza MIT](LICENSE)
