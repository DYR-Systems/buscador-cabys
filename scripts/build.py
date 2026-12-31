#!/usr/bin/env python3
"""Genera el sitio estático del buscador CABYS a partir del catálogo en Excel.

Uso:
    python scripts/build.py

Salida (dist/):
    index.html          Página estática renderizada con Jinja2
    assets/             CSS, JS, favicon
    data/cabys.js       Catálogo compacto para búsqueda en el navegador
"""

from __future__ import annotations

import json
import re
import shutil
import unicodedata
from collections import Counter, defaultdict
from datetime import date, datetime
from pathlib import Path
from typing import Any, Iterable

import openpyxl
from jinja2 import Environment, FileSystemLoader, select_autoescape

ROOT = Path(__file__).resolve().parent.parent
SOURCE_XLSX = ROOT / "data" / "catalogo.xlsx"
SOURCE_FILENAME = "2025-04-01-catalogo-de-bienes-servicios-1.xlsx"
CATALOG_DATE = "2025-04-01"

DIST = ROOT / "dist"
TEMPLATES_DIR = ROOT / "templates"
STATIC_DIR = ROOT / "static"

# Longitud de cada nivel del árbol CABYS (categoría 1 a 9).
LEVEL_LENGTHS = (1, 2, 3, 4, 5, 7, 9, 11, 13)

# Orden preferido para mostrar las tarifas de impuesto.
TAX_ORDER = {"13": 0, "4": 1, "2": 2, "1": 3, "exento": 4, "na": 5}


# ---------------------------------------------------------------------------
# Utilidades de limpieza
# ---------------------------------------------------------------------------

def clean_text(value: Any) -> str:
    """Convierte una celda en texto limpio (sin extremos y con saltos \\n)."""
    if value is None:
        return ""
    if isinstance(value, float) and value.is_integer():
        value = int(value)
    text = str(value).replace("\r\n", "\n").replace("\r", "\n")
    return text.strip()


def clean_code(value: Any, length: int) -> str:
    """Normaliza un código: texto sin espacios y rellenado con ceros a la izquierda."""
    if value is None:
        return ""
    if isinstance(value, float) and value.is_integer():
        value = int(value)
    text = str(value).strip()
    if not text:
        return ""
    if text.isdigit():
        text = text.zfill(length)
    return text


def normalize_header(value: Any) -> str:
    """Minúsculas, sin acentos y con espacios colapsados (para ubicar columnas)."""
    text = clean_text(value)
    text = unicodedata.normalize("NFD", text)
    text = "".join(ch for ch in text if unicodedata.category(ch) != "Mn")
    return re.sub(r"\s+", " ", text).strip().lower()


def slugify(text: str) -> str:
    text = unicodedata.normalize("NFD", text)
    text = "".join(ch for ch in text if unicodedata.category(ch) != "Mn")
    return re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-") or "otro"


def iso_date(value: Any) -> str | None:
    """Convierte fechas de Excel a ISO (YYYY-MM-DD)."""
    if value is None:
        return None
    if isinstance(value, datetime):
        return value.date().isoformat()
    if isinstance(value, date):
        return value.isoformat()
    text = str(value).strip()
    if not text:
        return None
    for fmt in ("%Y-%m-%d", "%d/%m/%Y", "%Y-%m-%d %H:%M:%S"):
        try:
            return datetime.strptime(text, fmt).date().isoformat()
        except ValueError:
            continue
    return text


def format_int(number: int) -> str:
    """20506 -> '20 506' (separador de miles con espacio)."""
    return f"{number:,}".replace(",", " ")


# ---------------------------------------------------------------------------
# Impuestos
# ---------------------------------------------------------------------------

def normalize_tax(value: Any) -> tuple[str, str] | None:
    """Devuelve (slug, etiqueta) para el valor de la columna Impuesto.

    El catálogo mezcla números (0.13), porcentajes en texto ('13%') y 'Exento'/'na'.
    """
    if value is None:
        return None
    if isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        pct = round(float(value) * 100, 2)
        label = f"{pct:g}%"
        return slugify(label), label
    text = str(value).strip()
    if not text:
        return None
    low = re.sub(r"\s+", "", text.lower())
    if low in {"exento", "exenta"}:
        return "exento", "Exento"
    if low in {"na", "n/a", "noaplica"}:
        return "na", "N/A"
    match = re.fullmatch(r"(\d+(?:[.,]\d+)?)\s*%", text)
    if match:
        pct = float(match.group(1).replace(",", "."))
        label = f"{pct:g}%"
        return slugify(label), label
    return slugify(text), text


def format_history_value(variable: str, value: Any) -> str:
    """Normaliza los valores 'actual'/'anterior' del historial de cambios."""
    if value is None:
        return ""
    if isinstance(value, bool):
        return "Sí" if value else "No"
    text = clean_text(value)
    if not text:
        return ""
    var_low = variable.lower()
    if "iva" in var_low or "impuesto" in var_low:
        if isinstance(value, (int, float)):
            pct = round(float(value) * 100, 2)
            return f"{pct:g}%"
        low = text.lower()
        if low in {"exento", "exenta"}:
            return "Exento"
        if low in {"na", "n/a"}:
            return "N/A"
    return text


# ---------------------------------------------------------------------------
# Lectura del Excel
# ---------------------------------------------------------------------------

def load_sheet_rows(workbook: openpyxl.Workbook, name: str) -> list[tuple[Any, ...]]:
    if name not in workbook.sheetnames:
        raise ValueError(f"No se encontró la hoja '{name}' en el archivo Excel.")
    sheet = workbook[name]
    return [tuple(row) for row in sheet.iter_rows(values_only=True)]


def find_header(rows: list[tuple[Any, ...]], required: Iterable[str]) -> tuple[int, dict[str, int]]:
    """Busca la fila de encabezados que contiene todos los textos requeridos."""
    required_norm = [normalize_header(r) for r in required]
    for row_index, row in enumerate(rows[:30]):
        headers = [normalize_header(cell) for cell in row]
        if all(any(req in header for header in headers) for req in required_norm):
            mapping: dict[str, int] = {}
            for col_index, header in enumerate(headers):
                if header and header not in mapping:
                    mapping[header] = col_index
            return row_index, mapping
    raise ValueError(f"No se encontró una fila de encabezados con: {', '.join(required)}")


def col(mapping: dict[str, int], name: str) -> int:
    key = normalize_header(name)
    if key not in mapping:
        raise ValueError(f"Columna no encontrada: '{name}'")
    return mapping[key]


def get_cell(row: tuple[Any, ...], index: int) -> Any:
    return row[index] if index < len(row) else None


def read_catalog(workbook: openpyxl.Workbook) -> dict[str, Any]:
    rows = load_sheet_rows(workbook, "Catálogo")
    header_index, mapping = find_header(rows, ["Categoría 1", "Impuesto"])

    cat_cols = [col(mapping, f"Categoría {n}") for n in range(1, 10)]
    desc_cols = [col(mapping, f"Descripción (categoría {n})") for n in range(1, 10)]
    tax_col = col(mapping, "Impuesto")
    note1_col = col(mapping, "Nota explicativa 1. Incluye")
    note2_col = col(mapping, "Nota explicativa 2. Excluye")

    categories: dict[str, str] = {}
    category_conflicts: Counter[str] = Counter()
    raw_items: list[tuple[str, str, str, str]] = []
    notes_raw: dict[str, list[str]] = {}
    duplicates: set[str] = set()
    warnings: list[str] = []
    seen_codes: set[str] = set()

    for row in rows[header_index + 1:]:
        if row is None or all(clean_text(cell) == "" for cell in row):
            continue

        code = clean_code(get_cell(row, cat_cols[8]), LEVEL_LENGTHS[8])
        description = clean_text(get_cell(row, desc_cols[8]))
        if not code or not description:
            warnings.append(f"Fila omitida por código o descripción vacía: {row[:2]!r}")
            continue

        if code in seen_codes:
            duplicates.add(code)
            continue
        seen_codes.add(code)

        if not (code.isdigit() and len(code) == LEVEL_LENGTHS[8]):
            warnings.append(f"Código con formato inesperado: {code!r}")

        # Categorías 1 a 8 (la categoría 9 es el propio código de 13 dígitos).
        for level in range(8):
            cat_code = clean_code(get_cell(row, cat_cols[level]), LEVEL_LENGTHS[level])
            cat_desc = clean_text(get_cell(row, desc_cols[level]))
            if not cat_code:
                continue
            if not code.startswith(cat_code):
                warnings.append(f"El código {code} no inicia con la categoría {cat_code}")
            if cat_code in categories:
                if categories[cat_code] != cat_desc and cat_desc:
                    category_conflicts[cat_code] += 1
            else:
                categories[cat_code] = cat_desc

        tax = normalize_tax(get_cell(row, tax_col))
        if tax is None:
            tax_slug, tax_label = "na", "N/A"
            warnings.append(f"Código {code} sin impuesto definido; se usa N/A")
        else:
            tax_slug, tax_label = tax
        raw_items.append((code, description, tax_slug, tax_label))

        note1 = clean_text(get_cell(row, note1_col))
        note2 = clean_text(get_cell(row, note2_col))
        if note1 or note2:
            notes_raw[code] = [note1, note2]

    raw_items.sort(key=lambda item: item[0])

    # Orden y catálogo de impuestos.
    tax_catalog: dict[str, str] = {}
    tax_counts: Counter[str] = Counter()
    for _, _, slug, label in raw_items:
        tax_catalog.setdefault(slug, label)
        tax_counts[slug] += 1

    ordered_slugs = sorted(
        tax_catalog,
        key=lambda slug: (TAX_ORDER.get(slug, 99), tax_catalog[slug]),
    )
    taxes = [
        {"slug": slug, "label": tax_catalog[slug], "count": tax_counts[slug]}
        for slug in ordered_slugs
    ]
    tax_index = {slug: index for index, slug in enumerate(ordered_slugs)}

    items = [[code, description, tax_index[slug]] for code, description, slug, _ in raw_items]
    notes = {code: notes_raw[code] for code, _, _, _ in raw_items if code in notes_raw}

    if duplicates:
        warnings.append(f"Códigos duplicados omitidos: {len(duplicates)}")
    if category_conflicts:
        warnings.append(
            "Categorías con descripciones distintas (se conserva la primera): "
            + ", ".join(sorted(category_conflicts)[:10])
        )

    categories = dict(sorted(categories.items(), key=lambda kv: (len(kv[0]), kv[0])))

    return {
        "categories": categories,
        "items": items,
        "notes": notes,
        "taxes": taxes,
        "tax_index": tax_index,
        "warnings": warnings,
    }


def read_school_supplies(workbook: openpyxl.Workbook, valid_codes: set[str]) -> list[str]:
    if "Útiles escolares" not in workbook.sheetnames:
        return []
    rows = load_sheet_rows(workbook, "Útiles escolares")
    header_index, mapping = find_header(rows, ["Cabys"])
    code_col = col(mapping, "Cabys")
    codes: list[str] = []
    seen: set[str] = set()
    for row in rows[header_index + 1:]:
        code = clean_code(get_cell(row, code_col), LEVEL_LENGTHS[8])
        if not code or code in seen:
            continue
        if code in valid_codes:
            seen.add(code)
            codes.append(code)
    return codes


def read_history(workbook: openpyxl.Workbook, valid_codes: set[str]) -> tuple[dict[str, list[list[Any]]], int]:
    sheet_name = "Modificación Cabys"
    if sheet_name not in workbook.sheetnames:
        return {}, 0
    rows = load_sheet_rows(workbook, sheet_name)
    header_index, mapping = find_header(rows, ["Código Cabys", "Variable"])

    code_col = col(mapping, "Código Cabys")
    var_col = col(mapping, "Variable modificada")
    current_col = col(mapping, "Variable actual")
    previous_col = col(mapping, "Variable anterior")
    change_col = col(mapping, "Descripción del cambio")
    published_col = col(mapping, "Fecha de publicación del cambio")
    valid_from_col = col(mapping, "Fecha a partir de que rige el cambio")
    created_col = col(mapping, "Fecha de creación del código")
    removed_col = col(mapping, "Fecha de eliminación del código")

    grouped: dict[str, list[list[Any]]] = defaultdict(list)
    skipped = 0

    for row in rows[header_index + 1:]:
        if row is None or all(clean_text(cell) == "" for cell in row):
            continue
        code = clean_code(get_cell(row, code_col), LEVEL_LENGTHS[8])
        if not code:
            continue
        if code not in valid_codes:
            skipped += 1
            continue
        variable = clean_text(get_cell(row, var_col))
        if not variable:
            continue
        entry = [
            variable,
            format_history_value(variable, get_cell(row, current_col)),
            format_history_value(variable, get_cell(row, previous_col)),
            clean_text(get_cell(row, change_col)),
            iso_date(get_cell(row, published_col)),
            iso_date(get_cell(row, valid_from_col)),
            iso_date(get_cell(row, created_col)),
            iso_date(get_cell(row, removed_col)),
        ]
        grouped[code].append(entry)

    ordered: dict[str, list[list[Any]]] = {}
    for code in sorted(grouped):
        entries = grouped[code]
        entries.sort(
            key=lambda item: (item[4] or item[5] or item[6] or "", item[5] or ""),
            reverse=True,
        )
        ordered[code] = entries
    return ordered, skipped


# ---------------------------------------------------------------------------
# Construcción del sitio
# ---------------------------------------------------------------------------

def build_data(workbook: openpyxl.Workbook) -> tuple[dict[str, Any], dict[str, Any]]:
    catalog = read_catalog(workbook)
    items = catalog["items"]
    valid_codes = {item[0] for item in items}
    school = read_school_supplies(workbook, valid_codes)
    history, history_skipped = read_history(workbook, valid_codes)

    meta = {
        "source_file": SOURCE_FILENAME,
        "catalog_date": CATALOG_DATE,
        "generated_at": date.today().isoformat(),
        "total": len(items),
        "category_count": len(catalog["categories"]),
        "notes_count": len(catalog["notes"]),
        "school_count": len(school),
        "history_records": sum(len(entries) for entries in history.values()),
        "history_codes": len(history),
        "level_lengths": list(LEVEL_LENGTHS),
        "taxes": catalog["taxes"],
    }
    payload = {
        "meta": meta,
        "categories": catalog["categories"],
        "items": items,
        "notes": catalog["notes"],
        "school": school,
        "history": history,
    }
    return payload, {"warnings": catalog["warnings"], "history_skipped": history_skipped}


def write_data_file(payload: dict[str, Any]) -> Path:
    target = DIST / "data" / "cabys.js"
    target.parent.mkdir(parents=True, exist_ok=True)
    json_text = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
    target.write_text("window.CABYS_DATA=" + json_text + ";\n", encoding="utf-8")
    return target


def write_site(payload: dict[str, Any]) -> Path:
    meta = payload["meta"]

    env = Environment(
        loader=FileSystemLoader(str(TEMPLATES_DIR)),
        autoescape=select_autoescape(["html", "xml"]),
        trim_blocks=True,
        lstrip_blocks=True,
    )
    template = env.get_template("index.html")

    taxes = [
        {
            "slug": tax["slug"],
            "label": tax["label"],
            "count": tax["count"],
            "count_fmt": format_int(tax["count"]),
        }
        for tax in meta["taxes"]
    ]

    context = {
        "meta": meta,
        "taxes": taxes,
        "total_fmt": format_int(meta["total"]),
        "notes_fmt": format_int(meta["notes_count"]),
        "school_fmt": format_int(meta["school_count"]),
        "history_fmt": format_int(meta["history_records"]),
        "category_count_fmt": format_int(meta["category_count"]),
        "generated_label": _format_date_label(meta["generated_at"]),
        "catalog_date_label": _format_date_label(meta["catalog_date"]),
    }
    html = template.render(**context)
    target = DIST / "index.html"
    target.write_text(html, encoding="utf-8")

    # Copiar activos estáticos.
    assets_target = DIST / "assets"
    if assets_target.exists():
        shutil.rmtree(assets_target)
    shutil.copytree(STATIC_DIR, assets_target)

    # Evita que GitHub Pages intente procesar el sitio con Jekyll.
    (DIST / ".nojekyll").write_text("", encoding="utf-8")
    return target


def _format_date_label(iso: str) -> str:
    try:
        parsed = date.fromisoformat(iso)
    except ValueError:
        return iso
    return f"{parsed.day:02d}/{parsed.month:02d}/{parsed.year}"


def human_size(num_bytes: int) -> str:
    size = float(num_bytes)
    for unit in ("B", "KB", "MB", "GB"):
        if size < 1024 or unit == "GB":
            return f"{size:.1f} {unit}" if unit != "B" else f"{int(size)} B"
        size /= 1024
    return f"{num_bytes} B"


def main() -> int:
    if not SOURCE_XLSX.exists():
        print(f"ERROR: no se encontró el catálogo en {SOURCE_XLSX}")
        return 1

    print(f"Leyendo {SOURCE_XLSX.relative_to(ROOT)} ...")
    workbook = openpyxl.load_workbook(SOURCE_XLSX, read_only=True, data_only=True)
    try:
        payload, info = build_data(workbook)
    finally:
        workbook.close()

    if DIST.exists():
        shutil.rmtree(DIST)
    DIST.mkdir(parents=True)

    data_file = write_data_file(payload)
    index_file = write_site(payload)

    meta = payload["meta"]
    print("")
    print(f"  Catálogo:          {format_int(meta['total'])} códigos ({meta['catalog_date']})")
    print(f"  Categorías:        {format_int(meta['category_count'])} nodos (niveles 1 a 8)")
    print(f"  Notas:             {format_int(meta['notes_count'])} códigos con nota explicativa")
    print(f"  Útiles escolares:  {format_int(meta['school_count'])} códigos")
    print(
        "  Historial:         "
        f"{format_int(meta['history_records'])} cambios en {format_int(meta['history_codes'])} códigos"
    )
    print(
        "  Impuestos:         "
        + " · ".join(f"{tax['label']} ({format_int(tax['count'])})" for tax in meta["taxes"])
    )
    for warning in info["warnings"]:
        print(f"  AVISO: {warning}")
    if info["history_skipped"]:
        print(f"  Nota: {info['history_skipped']} cambios de códigos inexistentes fueron omitidos.")
    print("")
    print(f"  {index_file.relative_to(ROOT)}  ({human_size(index_file.stat().st_size)})")
    print(f"  {data_file.relative_to(ROOT)}  ({human_size(data_file.stat().st_size)})")
    for asset in sorted((DIST / "assets").iterdir()):
        print(f"  {asset.relative_to(ROOT)}  ({human_size(asset.stat().st_size)})")
    print("")
    print("Listo. Para probar localmente: python -m http.server 8000 --directory dist")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
