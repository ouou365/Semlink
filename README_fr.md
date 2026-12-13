# Semlink pour Obsidian

[English](README.md) · [简体中文](README_CN.md) · [繁體中文](README_zh-Hant.md) · [日本語](README_ja.md) · [한국어](README_ko.md) · [Deutsch](README_de.md) · **Français** · [Español](README_es.md) · [Português](README_pt.md) · [Italiano](README_it.md) · [Русский](README_ru.md)

**Interrogez vos notes, vérifiez les passages cités et enregistrez la réponse en Markdown.** Semlink fonctionne dans la barre latérale d’Obsidian avec votre clé API ou un modèle local.

![Semlink ouvert à côté d’une note dans Obsidian](assets/screenshot-overview.png)

## Commencer avec une note

1. Dans les modules complémentaires communautaires d’**Obsidian pour ordinateur, version 1.6.0 ou ultérieure**, recherchez **Semlink**, installez-le et activez-le.
2. Cliquez sur l’icône Semlink à gauche. Choisissez un fournisseur, indiquez votre clé API si nécessaire et sélectionnez un modèle conversationnel capable d’appeler des outils. Vous pouvez aussi utiliser Ollama en local.
3. Faites glisser un compte rendu dans la conversation et demandez « Qu’avons-nous décidé et qui s’occupe de la suite ? » Cliquez sur un numéro de citation pour vérifier le passage, puis enregistrez la réponse dans une nouvelle note.
4. Le modèle conversationnel suffit pour lire les notes et chercher par mots-clés. Pour la recherche sémantique, choisissez les chemins à exclure dans **Fichiers**, puis configurez **Modèle d'embedding**.

Ce guide décrit le code actuel. Consultez les notes de version pour connaître les fonctions de votre installation.

## Reprendre un projet

- **Retrouver les décisions.** Créez un projet, choisissez ses dossiers sources et regroupez les conversations associées. Dépliez un appel d’outil pour voir la requête et les résultats.
- **Intégrer des documents.** Déposez des fichiers PDF, DOCX, PPT, PPTX ou TXT dans **Converter**. Les notes Markdown sont enregistrées par défaut dans `Converted documents`. Pour les scans, PaddleOCR télécharge ses modèles à la première utilisation et travaille en local. Vous pouvez aussi choisir un modèle distant qui accepte les images. Cliquez sur la progression pour voir l’état des pages et le temps restant.
- **Vérifier les informations récentes.** Activez un service dans **Connexions → Recherche Web**. Au besoin, saisissez votre clé et cliquez sur **Tester et enregistrer**. Demandez des références distinctes pour vos notes et le Web. Vous pouvez choisir entre Tavily, Perplexity, Brave Search, Exa, SerpApi, You.com et DeepSeek.
- **Conserver un brouillon.** Ouvrez **Historique des versions de la note** dans le menu de la note ou la palette de commandes. Enregistrez une première version pour suivre automatiquement les changements, comparer les versions et les restaurer.
- **Partager le résultat.** Envoyez un lien ou un QR code pour une consultation en lecture seule sur le réseau local. Arrêtez le partage pour désactiver le lien.

## Modèles et applications externes

Dans **Modèle**, filtrez par capacité, saisissez vos clés ou ajoutez un point d’accès personnalisé. Dans l’[Espace modèles](https://getsemlink.com/models/), comparez les fenêtres de contexte, les formats d’entrée et de sortie, les tarifs API et les abonnements, puis copiez l’identifiant du modèle.

Dans **Connexions → MCP**, copiez les paramètres de **semlink** pour Claude, Codex ou Cursor. Le serveur intégré est accessible uniquement depuis votre ordinateur, par défaut à l’adresse `http://127.0.0.1:3001/mcp`. Gardez Obsidian ouvert pendant que le client recherche et lit vos notes.

## Offre gratuite et Pro

La recherche, le chat avec citations, l’indexation, l’OCR local et le serveur MCP intégré sont gratuits. **Un achat unique donne accès à Pro à vie sur 3 appareils maximum.** Activez votre licence dans **Général → Licence**.

| Fonction | Gratuit | Pro |
| --- | --- | --- |
| Historique | 5 dernières conversations | Recherche dans les titres et les messages, conversations épinglées |
| Projets | 1 projet avec 5 conversations actives | Projets et conversations actives par projet illimités |
| Conversion simultanée | Jusqu’à 3 fichiers | Jusqu’à 10 fichiers |
| OCR distant | 10 requêtes par minute maximum | 20 requêtes par minute maximum |
| Utilisation | Totaux | Tendances et détail par modèle |

Semlink conserve par défaut 500 conversations en local. Au-delà, les plus anciennes parmi celles qui ne sont pas épinglées sont supprimées en premier. Enregistrez les réponses importantes dans vos notes.

## Données et coûts

L’index et l’historique restent sur votre appareil. Selon la fonction utilisée, les services distants reçoivent les questions et leur contexte, le texte à indexer, les images des pages ou les termes de recherche. Vous pouvez utiliser des modèles locaux et désactiver la recherche Web. Les fournisseurs peuvent facturer les appels API séparément. [Confidentialité](https://getsemlink.com/privacy.html)

[Signaler un problème](https://github.com/ouou365/Semlink/issues) · [Licence MIT](LICENSE)
