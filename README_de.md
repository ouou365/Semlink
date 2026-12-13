# Semlink für Obsidian

[English](README.md) · [简体中文](README_CN.md) · [繁體中文](README_zh-Hant.md) · [日本語](README_ja.md) · [한국어](README_ko.md) · **Deutsch** · [Français](README_fr.md) · [Español](README_es.md) · [Português](README_pt.md) · [Italiano](README_it.md) · [Русский](README_ru.md)

**Stelle Fragen zu deinen Notizen, prüfe die zitierten Stellen und speichere die Antwort als Markdown.** Semlink läuft in der Seitenleiste von Obsidian. Du kannst deinen eigenen API-Schlüssel oder ein lokales Modell verwenden.

![Semlink neben einer Notiz in Obsidian](assets/screenshot-overview.png)

## Mit einer Notiz beginnen

1. Suche in den Community-Erweiterungen von **Obsidian Desktop ab Version 1.6.0** nach **Semlink**. Installiere und aktiviere die Erweiterung.
2. Öffne Semlink über das Symbol links. Wähle einen Anbieter, gib bei Bedarf deinen API-Schlüssel ein und wähle ein Chatmodell, das Werkzeuge aufrufen kann. Auch lokale Dienste wie Ollama sind möglich.
3. Ziehe ein Protokoll in den Chat und frage „Was haben wir beschlossen und wer übernimmt den nächsten Schritt?“ Klicke auf die Quellenangabe und speichere die geprüfte Antwort als neue Notiz.
4. Zum Lesen und für die Stichwortsuche reicht das Chatmodell. Für die semantische Suche kannst du unter **Dateien** Pfade ausschließen und ein **Embedding-Modell** einrichten.

Diese Anleitung beschreibt den aktuellen Quellstand. Die Versionshinweise zeigen, welche Funktionen deine installierte Version enthält.

## Ein Projekt wieder aufnehmen

- **Entscheidungen nachvollziehen.** Lege ein Projekt an, wähle Quellordner und ordne die zugehörigen Chats zu. Klappe einen Werkzeugaufruf auf, um Anfrage und Ergebnis zu sehen.
- **Unterlagen einlesen.** Ziehe PDF-, DOCX-, PPT-, PPTX- oder TXT-Dateien in den **Converter**. Die Markdown-Dateien landen standardmäßig in `Converted documents`. Für Scans lädt das lokale PaddleOCR beim ersten Einsatz Modelle herunter. Alternativ kannst du ein externes Modell mit Bildeingabe wählen. Ein Klick auf den Fortschritt zeigt Seitenstatus und Restzeit.
- **Aktuelle Quellen prüfen.** Aktiviere unter **Verbindungen → Websuche** einen Dienst. Gib bei Bedarf deinen Schlüssel ein und wähle **Testen & Speichern**. Lass dir Notizen und Webquellen getrennt ausweisen. Zur Auswahl stehen Tavily, Perplexity, Brave Search, Exa, SerpApi, You.com und DeepSeek.
- **Entwürfe sichern.** Öffne **Versionsverlauf der Notiz** im Notizmenü oder in der Befehlspalette. Nach dem ersten Speichern einer Version werden Änderungen automatisch erfasst. Du kannst Stände vergleichen und wiederherstellen.
- **Ergebnisse teilen.** Gib einen Chat per Link oder QR-Code im lokalen Netzwerk zum Lesen frei. Beende die Freigabe, um den Link zu deaktivieren.

## Modelle und andere Apps

Unter **Modell** kannst du nach Fähigkeiten filtern, Schlüssel eintragen oder eigene Endpunkte hinzufügen. In der [Modellübersicht](https://getsemlink.com/models/) vergleichst du Kontextfenster, Ein- und Ausgabeformate, API-Preise und Abos und kopierst die Modell-ID.

Kopiere unter **Verbindungen → MCP** die Verbindungsdaten von **semlink** für Claude, Codex oder Cursor. Der integrierte Server ist nur auf deinem Rechner erreichbar, normalerweise unter `http://127.0.0.1:3001/mcp`. Lass Obsidian geöffnet, während der Client Notizen sucht und liest.

## Kostenlose Version und Pro

Suche, KI-Chat mit Quellen, Indexierung, lokale OCR und der integrierte MCP-Server sind kostenlos. **Pro gilt nach einmaligem Kauf dauerhaft auf bis zu 3 Geräten.** Aktivierung unter **Allgemein → Lizenz**.

| Funktion | Kostenlos | Pro |
| --- | --- | --- |
| Chatverlauf | 5 neueste Chats | Gespeicherte Titel und Nachrichten durchsuchen, Chats anheften |
| Projekte | 1 Projekt mit 5 aktiven Chats | Unbegrenzt viele Projekte und aktive Chats je Projekt |
| Gleichzeitige Konvertierungen | Bis zu 3 Dateien | Bis zu 10 Dateien |
| Externe OCR | Bis zu 10 Anfragen pro Minute | Bis zu 20 Anfragen pro Minute |
| Nutzung | Summen | Verlauf und Details je Modell |

Semlink speichert standardmäßig 500 Chats lokal. Danach werden zuerst die ältesten nicht angehefteten Chats entfernt. Speichere wichtige Antworten als Notizen.

## Daten und Kosten

Index und Verlauf liegen auf deinem Gerät. Cloud-Dienste erhalten je nach Funktion Fragen und Kontext, Text für die Indexierung, Seitenbilder für OCR oder Suchbegriffe. Du kannst lokale Modelle nutzen und die Websuche abschalten. Anbieter rechnen API-Aufrufe gegebenenfalls separat ab. [Datenschutz](https://getsemlink.com/privacy.html)

[Problem melden](https://github.com/ouou365/Semlink/issues) · [MIT-Lizenz](LICENSE)
