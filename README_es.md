# Semlink para Obsidian

[English](README.md) · [简体中文](README_CN.md) · [繁體中文](README_zh-Hant.md) · [日本語](README_ja.md) · [한국어](README_ko.md) · [Deutsch](README_de.md) · [Français](README_fr.md) · **Español** · [Português](README_pt.md) · [Italiano](README_it.md) · [Русский](README_ru.md)

**Haz preguntas sobre tus notas, abre los pasajes citados y guarda la respuesta en Markdown.** Semlink funciona en la barra lateral de Obsidian con tu propia clave de API o un modelo local.

![Semlink junto a una nota de Obsidian](assets/screenshot-overview.png)

## Empieza con una nota

1. Busca **Semlink** entre los complementos de la comunidad de **Obsidian para escritorio 1.6.0 o posterior**. Instálalo y actívalo.
2. Abre Semlink desde el icono de la izquierda. Elige un proveedor, introduce la clave de API si hace falta y selecciona un modelo de chat que pueda usar herramientas. También puedes conectar un servicio local como Ollama.
3. Arrastra un acta al chat y pregunta «¿Qué decidimos y quién se encarga del siguiente paso?». Pulsa el número de una cita para comprobar el texto original y guarda la respuesta como nota.
4. Para leer notas y buscar por palabras clave basta con el modelo de chat. Para buscar por significado, elige las rutas que quieras excluir en **Archivos** y configura el **Modelo de embedding**.

Esta guía describe el código actual. Consulta las notas de la versión para saber qué incluye tu instalación.

## Retoma un proyecto

- **Recupera el contexto.** Crea un proyecto, elige sus carpetas de origen y agrupa las conversaciones relacionadas. Despliega una llamada a una herramienta para consultar la solicitud y los resultados.
- **Incorpora documentos.** Arrastra archivos PDF, DOCX, PPT, PPTX o TXT a **Converter**. Los archivos Markdown se guardan por defecto en `Converted documents`. Para los documentos escaneados, PaddleOCR descarga sus modelos la primera vez y trabaja en tu equipo. También puedes elegir un modelo remoto que acepte imágenes. Pulsa el progreso para ver el estado de cada página y el tiempo restante.
- **Contrasta información actual.** Activa un servicio en **Conexiones → Búsqueda web**. Si hace falta, introduce la clave y pulsa **Probar y guardar**. Pide que se distingan las citas de tus notas de las fuentes públicas. Puedes elegir entre Tavily, Perplexity, Brave Search, Exa, SerpApi, You.com y DeepSeek.
- **Conserva los borradores.** Abre **Historial de versiones de la nota** desde el menú de la nota o la paleta de comandos. Guarda la primera versión para registrar cambios automáticamente, comparar versiones y restaurarlas.
- **Comparte el resultado.** Envía un enlace o un código QR de solo lectura a quienes estén en la misma red local. El enlace deja de funcionar cuando dejas de compartir.

## Modelos y aplicaciones externas

En **Modelo** puedes filtrar por capacidad, configurar claves y añadir endpoints personalizados. En [Explorar modelos](https://getsemlink.com/models/) puedes comparar ventanas de contexto, tipos de entrada y salida, precios de API y suscripciones, y copiar el ID del modelo.

En **Conexiones → MCP**, copia la configuración de **semlink** para Claude, Codex o Cursor. Solo puedes acceder al servidor integrado desde tu equipo. La dirección predeterminada es `http://127.0.0.1:3001/mcp`. Mantén Obsidian abierto mientras el cliente busca y lee tus notas.

## Versión gratuita y Pro

La búsqueda, el chat con citas, la indexación, el OCR local y el servidor MCP integrado son gratuitos. **Un único pago te da acceso de por vida a Pro en hasta 3 dispositivos.** Activa tu licencia en **General → Licencia**.

| Función | Gratis | Pro |
| --- | --- | --- |
| Historial | 5 chats recientes | Búsqueda en títulos y mensajes guardados, chats fijados |
| Proyectos | 1 proyecto con 5 chats activos | Proyectos y chats activos por proyecto ilimitados |
| Conversión simultánea | Hasta 3 archivos | Hasta 10 archivos |
| OCR remoto | Hasta 10 solicitudes por minuto | Hasta 20 solicitudes por minuto |
| Uso | Totales | Tendencias y desglose por modelo |

Semlink conserva por defecto 500 chats en el dispositivo. Al superar el límite, elimina primero los chats sin fijar con la fecha de actualización más antigua. Guarda las respuestas importantes como notas.

## Datos y costes

El índice y el historial se guardan en tu dispositivo. Según la función, los servicios remotos reciben las preguntas y su contexto, el texto que se va a indexar, las imágenes de las páginas o las consultas web. Puedes usar modelos locales y desactivar la búsqueda web. Los proveedores pueden cobrar el uso de sus API por separado. [Privacidad](https://getsemlink.com/privacy.html)

[Informar de un problema](https://github.com/ouou365/Semlink/issues) · [Licencia MIT](LICENSE)
