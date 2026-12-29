# Privacy

*Last updated: December 29, 2026. [Versión en español](#privacidad)*

EDGAR Bridge reads public documents and figures from the U.S. Securities and Exchange Commission. It has no accounts, no analytics and no database.

| | |
|---|---|
| **What it receives** | The arguments of each tool call: a ticker, a company number, accounting concepts, a search phrase or a filing link. It never receives your conversation. |
| **What it stores** | Nothing. Public SEC answers may stay in Cloudflare's cache for up to 30 days, without any link to who asked. |
| **Who else sees it** | The SEC receives each request and the contact email of whoever runs the server. Cloudflare hosts the server and keeps operational logs under its own policy. FINRA receives the tickers asked through the short interest tool. GitHub hosts the daily files with House trades. If the owner turns on the market scan, the purchases found, which are public SEC filings, are stored in the owner's own Cloudflare account. If the owner adds a Finnhub key, Finnhub receives the tickers asked through its three tools. |
| **What it logs** | Only the tool name and a technical message when something fails. |

If you run your own copy, you are the operator, and only you and the SEC see your requests. If you use a copy run by someone else, that person is the operator: ask them.

Questions: open an issue in this repository.

## Privacidad

EDGAR Bridge lee documentos y cifras públicas de la SEC. No tiene cuentas, analítica ni base de datos.

- **Qué recibe:** los datos de cada consulta, como un ticker, un número de empresa, una frase o un enlace. Nunca recibe tu conversación.
- **Qué guarda:** nada. Las respuestas públicas de la SEC pueden quedar hasta 30 días en la caché de Cloudflare, sin relación con quien preguntó.
- **Quién más lo ve:** la SEC recibe cada consulta y el correo de contacto de quien opera el servidor. Cloudflare aloja el servidor y guarda registros técnicos según su propia política. FINRA recibe los tickers que se consultan con la herramienta de ventas en corto. GitHub aloja los archivos diarios con las operaciones del Congreso. Si el dueño enciende la lectura del mercado, las compras encontradas, que son reportes públicos de la SEC, se guardan en su propia cuenta de Cloudflare. Si el dueño agrega una clave de Finnhub, Finnhub recibe los tickers que se consultan con sus tres herramientas.
- **Qué registra:** solo el nombre de la herramienta y un mensaje técnico cuando algo falla.

Si usas tu propia copia, tú eres quien la opera. Dudas: abre un issue en este repositorio.
