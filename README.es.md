# EDGAR Bridge

**Pregúntale a Claude por cualquier empresa que reporta a la SEC de Estados Unidos, con respuestas de los documentos originales.**

Es un servidor [MCP](https://modelcontextprotocol.io) pequeño y de solo lectura que corre gratis en tu propia cuenta de Cloudflare. No hay que mantener un servidor, comprar claves ni instalar dependencias.

[English](README.md) · [Privacidad](PRIVACY.md#privacidad) · [Licencia MIT](LICENSE)

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/Etrousseller24/edgar-bridge-mcp-etrousselle)

## Qué puedes preguntar

- "¿IonQ dijo que sus controles no eran efectivos? Cita el párrafo."
- "¿Cómo ha cambiado el flujo de efectivo de Visa desde 2020?"
- "¿Los directivos de Nvidia vendieron acciones este trimestre? ¿Eran ventas programadas?"
- "¿Qué reportes 8-K presentó Boeing este año y de qué trataban?"

## Herramientas

| Herramienta | Qué devuelve |
|---|---|
| `find_company` | Nombre y número de la SEC (CIK) a partir del ticker |
| `get_financial_facts` | Cifras reportadas (XBRL), con la fecha en que cada una se hizo pública |
| `list_filings` | 10-K, 10-Q, 8-K y otros reportes, con enlaces y tipo de evento |
| `get_insider_trades` | Compras y ventas de directivos (Forma 4), y si siguieron un plan 10b5-1 |
| `search_filing_text` | Reportes que contienen una frase exacta |
| `read_filing_excerpt` | El texto alrededor de esa frase, o el inicio del documento, listo para citar |
| `get_short_interest` | Acciones vendidas en corto y días para cubrirlas, de FINRA, dos veces al mes |
| `get_congress_trades` | Operaciones con acciones que reportan los miembros de la Cámara de Representantes de EE. UU., por ticker, por persona o las últimas |
| `get_congress_summary` | Las acciones que más congresistas compran, quiénes operan más y con cuánto retraso lo reportan |

Todas solo leen. Ninguna puede cambiar nada.

**Extra opcional.** Agrega una clave gratuita de [Finnhub](https://finnhub.io/register) como secreto con el nombre `FINNHUB_KEY` y aparecen tres más: `get_earnings` (resultados contra estimados y próximo reporte), `get_company_news` (noticias) y `get_analyst_ratings` (opinión de analistas). En servidores públicos quedan apagadas, porque el plan gratis de Finnhub es para uso personal.

**Compras de directivos en todo el mercado.** Agrega un secreto con el nombre `MARKET_SCAN` y el valor `yes`, y el puente lee todos los formatos 4 del mercado, 16 por minuto, para encontrar empresas donde varios directivos están comprando. Aparece una herramienta más, `get_market_insider_buys`. Leer los primeros tres meses toma unos tres días. Cabe en el plan gratis de Cloudflare.

## Instalación

Necesitas una cuenta gratuita de [Cloudflare](https://dash.cloudflare.com/sign-up) y una de GitHub.

1. Presiona **Deploy to Cloudflare** arriba.
2. Llena dos datos:
   - `CONTACT_EMAIL`: tu correo. La SEC [pide que las herramientas automáticas se identifiquen](https://www.sec.gov/os/accessing-edgar-data).
   - `ACCESS_KEY`: una clave privada que inventas, de 16 a 80 letras, números, `-` o `_`.
3. Al terminar, abre `https://<tu-worker>.workers.dev/<ACCESS_KEY>`. La página prueba la conexión con la SEC y te da la dirección para copiar.
4. En Claude, entra a **Customize → Connectors → Add custom connector** y pega esa dirección.

**Sin GitHub:** crea un Worker en el panel de Cloudflare, elige **Edit code**, pega [`src/index.js`](src/index.js), despliega y agrega los dos datos en **Settings → Variables and Secrets**.

## Conviene saber

- **Cabe en el plan gratis.** Cada consulta está hecha para no pasar de los 10 ms de cálculo de Cloudflare. Por eso admite hasta 8 conceptos o 10 formas de directivos a la vez.
- **Respeta a la SEC.** Hace unas 7 consultas por segundo como máximo; la SEC permite 10.
- **Las cifras de flujo son acumuladas en el año.** Para un trimestre, resta el periodo anterior.
- **Lo que EDGAR no tiene:** precios de acciones, estimados de analistas y transcripciones de llamadas.
- **Las empresas extranjeras** suelen reportar con `ifrs-full` en vez de `us-gaap`. Usa `ifrs-full:Revenue`.
- Es información, no asesoría de inversión.

## Operaciones del Congreso

Una vez al día, el proceso de [`data/`](data) lee los [reportes oficiales de la Cámara](https://disclosures-clerk.house.gov/FinancialDisclosure) y deja el resultado en la [versión "data"](../../releases/tag/data). Lo que hay que saber:

- Cubre la Cámara de Representantes, no el Senado.
- Los reportes dan rangos, no montos, y hay hasta 45 días para presentarlos.
- Los reportes en papel son imágenes escaneadas. Se cuentan, nunca se adivinan.
- La ley prohíbe usar estos reportes con fines comerciales (5 U.S.C. 13107(c)).

## Aviso

Proyecto independiente, sin relación con la SEC ni respaldo de ella. EDGAR y SEC son marcas de la U.S. Securities and Exchange Commission. Verifica siempre las cifras importantes en el reporte original.

Creado por **E.Trousselle**.
