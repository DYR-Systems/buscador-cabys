# Buscador CABYS 🇨🇷

Buscador web del **Catálogo de Bienes y Servicios (CABYS)** de Costa Rica. Es un sitio **100 % estático**: no tiene base de datos, backend ni microservicios. El catálogo en Excel se convierte en un archivo de datos y la búsqueda se ejecuta por completo en el navegador.

> **Repositorio:** <https://github.com/DYR-Systems/buscador-cabys> · **Sitio (GitHub Pages):** <https://www.dyrsystems.com/buscador-cabys/>
>
> **Demo local:** `python -m http.server 8000 --directory dist` y abre <http://localhost:8000>.

## ¿Qué permite hacer?

- Buscar por **código** (coincidencia exacta, prefijo o código dentro del texto) o por **descripción** (sin distinguir mayúsculas ni tildes, y con varias palabras).
- Ver el detalle de cada código:
  - descripción oficial,
  - tarifa de impuesto (13 %, 4 %, 2 %, 1 %, Exento, N/A),
  - ruta completa de categorías (niveles 1 a 8),
  - notas explicativas «Incluye» y «Excluye» (con enlaces entre códigos cuando la nota menciona otros códigos),
  - historial de cambios del código (IVA, descripción y código).
- Filtrar por impuesto y por **útiles escolares**.
- Explorar por categoría principal.
- Copiar el código con un clic.
- Enlaces compartibles: la búsqueda y el código seleccionado quedan en la URL (`#q=arroz&code=...`).
- Atajos de teclado: `/` o `Ctrl/Cmd + K` para enfocar el buscador, `↑` `↓` para recorrer resultados y `Esc` para limpiar.
- Diseño responsive (móvil y escritorio) con modo claro/oscuro automático, sin dependencias externas de CSS/JS.

## Tecnologías

- **Python 3.12** + **openpyxl** para leer el Excel.
- **Jinja2** para renderizar el `index.html` estático.
- **HTML, CSS y JavaScript vanilla** para la interfaz y la búsqueda (sin frameworks ni CDN).
- **GitHub Actions + GitHub Pages** para publicar.

## Estructura del proyecto

```text
buscador-cabys/
├── .github/workflows/pages.yml   # Build y despliegue a GitHub Pages
├── data/catalogo.xlsx            # Catálogo CABYS de origen (Excel)
├── scripts/build.py              # Genera dist/ a partir del Excel
├── templates/index.html          # Plantilla Jinja2
├── static/
│   ├── app.js                    # Búsqueda, filtros, detalle y URL
│   ├── styles.css                # Estilos (claro/oscuro, responsive)
│   └── favicon.svg
├── requirements.txt
└── dist/                         # Sitio generado (ignorado por git)
```

## Desarrollo local

Requisitos: Python 3.10 o superior (recomendado 3.12).

```bash
git clone https://github.com/DYR-Systems/buscador-cabys.git
cd buscador-cabys
python3 -m venv .venv
source .venv/bin/activate          # En Windows: .venv\Scripts\activate
pip install -r requirements.txt
python scripts/build.py
python -m http.server 8000 --directory dist
```

Abre <http://localhost:8000>. También puedes abrir `dist/index.html` directamente en el navegador (los datos se cargan con un `<script>`, no con `fetch`, para que funcione incluso con `file://`).

### ¿Qué genera `python scripts/build.py`?

1. Lee `data/catalogo.xlsx` (hojas «Catálogo», «Útiles escolares» y «Modificación Cabys»).
2. Normaliza los impuestos (en el Excel vienen mezclados como `0.13`, `"13%"`, `"Exento"`, `"na"`).
3. Deduplica las categorías y arma el árbol de niveles 1 a 8.
4. Escribe `dist/data/cabys.js` con `window.CABYS_DATA` (JSON compacto).
5. Renderiza `dist/index.html` con Jinja2 y copia `static/` a `dist/assets/`.

Cada ejecución reemplaza `dist/` por completo.

## Actualizar el catálogo

1. Reemplaza `data/catalogo.xlsx` por el nuevo Excel oficial.
2. Ajusta en `scripts/build.py` las constantes `SOURCE_FILENAME` y `CATALOG_DATE` (por ejemplo `2026-01-01`).
3. Ejecuta `python scripts/build.py` y revisa la salida (el script avisa si hay códigos repetidos, categorías inconsistentes o cambios de códigos inexistentes).
4. Haz commit y push: GitHub Actions reconstruye y publica automáticamente.

## Publicar en GitHub Pages

El sitio está publicado en <https://www.dyrsystems.com/buscador-cabys/> (GitHub Pages con el dominio personalizado de DYR-Systems; la URL `https://dyr-systems.github.io/buscador-cabys/` redirige allí).

El workflow `.github/workflows/pages.yml` se ejecuta en cada push a `main` y:

1. instala las dependencias de Python,
2. ejecuta `python scripts/build.py`,
3. publica el contenido de `dist/` en la rama `gh-pages` (con un commit nuevo cada vez).

GitHub Pages sirve automáticamente esa rama, por lo que no hay que activar nada más en **Settings → Pages** (la fuente es `gh-pages`, carpeta `/`, con el dominio personalizado de DYR-Systems).

Para publicar cambios:

```bash
git add .
git commit -m "descripción del cambio"
git push
```

También puedes ejecutar el workflow manualmente desde **Actions → Deploy to GitHub Pages → Run workflow**.

Todas las rutas del sitio son relativas, por lo que funciona tanto en la raíz de un dominio propio como en un subdirectorio (`/buscador-cabys/`).

## Datos

- Fuente: archivo `2025-04-01-catalogo-de-bienes-servicios-1.xlsx` (incluido como `data/catalogo.xlsx`).
- 20 506 códigos de 13 dígitos, 27 830 nodos de categoría (niveles 1 a 8), 817 códigos con notas explicativas, 91 códigos de útiles escolares y 1 759 cambios históricos asociados a 1 455 códigos vigentes.
- Los cambios del historial que pertenecen a códigos que no están en el catálogo vigente (317 registros) se omiten.
- Las búsquedas numéricas se hacen sobre el código (coincidencia exacta, por prefijo o por fragmento); las búsquedas de texto revisan la descripción y la ruta de categorías, sin distinguir mayúsculas ni tildes.
- El impuesto se presenta tal como aparece en el catálogo, sin interpretaciones adicionales.

## Personalización rápida

- **Colores y modo oscuro:** variables CSS al inicio de `static/styles.css`.
- **Textos, metadatos y SEO:** `templates/index.html`.
- **Lógica de búsqueda, orden y filtros:** `static/app.js` (`runSearch`).
- **Tamaño de página de resultados:** constante `PAGE_SIZE` en `static/app.js` (25 por defecto).
