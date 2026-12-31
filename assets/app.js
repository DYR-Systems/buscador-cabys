/* ==========================================================================
   Buscador CABYS · lógica del cliente (sin dependencias)
   Los datos llegan en window.CABYS_DATA desde data/cabys.js
   ========================================================================== */

(function () {
  'use strict';

  const DATA = window.CABYS_DATA;
  if (!DATA) {
    console.error('No se encontró window.CABYS_DATA. Ejecuta: python scripts/build.py');
    return;
  }

  const meta = DATA.meta || {};
  const categories = DATA.categories || {};
  const items = DATA.items || [];
  const notesMap = DATA.notes || {};
  const historyMap = DATA.history || {};
  const taxes = meta.taxes || [];
  const LEVELS = meta.level_lengths || [1, 2, 3, 4, 5, 7, 9, 11, 13];
  const schoolSet = new Set(DATA.school || []);

  const PAGE_SIZE = 25;
  const MOBILE_QUERY = window.matchMedia('(max-width: 899px)');
  const REDUCED_MOTION = window.matchMedia('(prefers-reduced-motion: reduce)');
  const numberFmt = new Intl.NumberFormat('es-CR');

  const $ = (id) => document.getElementById(id);
  const form = $('searchForm');
  const input = $('searchInput');
  const clearBtn = $('searchClear');
  const taxFilter = $('taxFilter');
  const schoolToggle = $('schoolToggle');
  const clearAllBtn = $('clearAll');
  const resultsPane = $('resultsPane');
  const resultsTitle = $('resultsTitle');
  const resultsCount = $('resultsCount');
  const categoriesView = $('categoriesView');
  const resultsView = $('resultsView');
  const resultsList = $('resultsList');
  const loadMoreBtn = $('loadMore');
  const emptyState = $('emptyState');
  const detailPane = $('detailPane');
  const detailContent = $('detailContent');
  const detailBack = $('detailBack');

  const ICONS = {
    copy: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg>',
    check: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m4.5 12.5 5 5 10-11"></path></svg>',
    searchSmall: '<svg class="path-icon" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7"></circle><path d="m20 20-3.6-3.6"></path></svg>',
    arrowRight: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14"></path><path d="m13 6 6 6-6 6"></path></svg>',
    searchLarge: '<svg viewBox="0 0 24 24" width="25" height="25" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7"></circle><path d="m20 20-3.6-3.6"></path></svg>',
    empty: '<svg viewBox="0 0 24 24" width="25" height="25" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7"></circle><path d="m20 20-3.6-3.6"></path><path d="M8.5 11h5"></path></svg>'
  };

  const state = {
    q: '',
    taxSlug: '',
    onlySchool: false,
    code: null,
    results: [],
    selectedPos: -1,
    visible: PAGE_SIZE,
    active: false,
    tokens: [],
    phrase: '',
    detailOpen: false
  };

  let lastFocused = null;
  let placeholderCache = null;
  const topCategories = [];

  /* ------------------------------------------------------------------------
     Utilidades de texto
     ------------------------------------------------------------------------ */

  function normalize(value) {
    return String(value)
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/\s+/g, ' ')
      .trim();
  }

  function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, (ch) => {
      switch (ch) {
        case '&': return '&amp;';
        case '<': return '&lt;';
        case '>': return '&gt;';
        case '"': return '&quot;';
        default: return '&#39;';
      }
    });
  }

  function formatInt(number) {
    return numberFmt.format(number);
  }

  function formatDate(iso) {
    if (!iso) return '';
    const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
    return match ? `${match[3]}/${match[2]}/${match[1]}` : iso;
  }

  function taxLabel(slug) {
    const found = taxes.find((tax) => tax.slug === slug);
    return found ? found.label : slug;
  }

  function normalizeWithMap(value) {
    const text = String(value);
    let out = '';
    const map = [];
    for (let i = 0; i < text.length; i++) {
      const piece = text.charAt(i).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
      for (let k = 0; k < piece.length; k++) {
        out += piece.charAt(k);
        map.push(i);
      }
    }
    return { out, map };
  }

  function highlightTokens(text, tokens) {
    const usable = tokens.filter((token) => token.length >= 2);
    if (!usable.length) return escapeHtml(text);

    const source = String(text);
    const { out, map } = normalizeWithMap(source);
    const ranges = [];

    for (const token of usable) {
      let from = 0;
      while (from <= out.length - token.length) {
        const idx = out.indexOf(token, from);
        if (idx === -1) break;
        const start = map[idx];
        const end = map[idx + token.length - 1] + 1;
        if (end > start) ranges.push([start, end]);
        from = idx + token.length;
      }
    }
    if (!ranges.length) return escapeHtml(source);

    ranges.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const merged = [];
    for (const range of ranges) {
      const last = merged[merged.length - 1];
      if (last && range[0] <= last[1]) last[1] = Math.max(last[1], range[1]);
      else merged.push([range[0], range[1]]);
    }

    let html = '';
    let cursor = 0;
    for (const [start, end] of merged) {
      if (start > cursor) html += escapeHtml(source.slice(cursor, start));
      html += '<mark>' + escapeHtml(source.slice(start, end)) + '</mark>';
      cursor = end;
    }
    html += escapeHtml(source.slice(cursor));
    return html;
  }

  /* ------------------------------------------------------------------------
     Índice de búsqueda
     ------------------------------------------------------------------------ */

  const entries = items.map((item, i) => {
    const code = item[0];
    let pathText = '';
    for (let level = 0; level < 8; level++) {
      const catDesc = categories[code.slice(0, LEVELS[level])];
      if (catDesc) pathText += ' ' + catDesc;
    }
    return { i, code, nd: normalize(item[1]), np: normalize(pathText) };
  });

  const byCode = new Map();
  for (let i = 0; i < items.length; i++) byCode.set(items[i][0], i);

  function runSearch() {
    const rawQuery = state.q.trim();
    const normalizedQuery = normalize(rawQuery);
    const tokens = normalizedQuery
      ? normalizedQuery
          .split(/\s+/)
          .map((token) => token.replace(/^[.,;:()\-/]+|[.,;:()\-/]+$/g, ''))
          .filter(Boolean)
      : [];
    const phrase = tokens.join(' ');
    const allDigits = tokens.length > 0 && tokens.every((token) => /^\d+$/.test(token));
    const codeQuery = allDigits ? tokens.join('') : '';
    const taxIdx = state.taxSlug ? taxes.findIndex((tax) => tax.slug === state.taxSlug) : -1;
    const onlySchool = state.onlySchool;
    const active = tokens.length > 0 || taxIdx >= 0 || onlySchool;

    if (!tokens.length) {
      const list = [];
      for (let i = 0; i < items.length; i++) {
        if (taxIdx >= 0 && items[i][2] !== taxIdx) continue;
        if (onlySchool && !schoolSet.has(items[i][0])) continue;
        list.push(i);
      }
      return { active, list, tokens, phrase };
    }

    // Consulta numérica: se busca únicamente en el código (exacto, prefijo o contenido).
    if (allDigits) {
      const scored = [];
      for (let i = 0; i < items.length; i++) {
        const entry = entries[i];
        if (taxIdx >= 0 && items[i][2] !== taxIdx) continue;
        if (onlySchool && !schoolSet.has(entry.code)) continue;

        let score;
        if (entry.code === codeQuery) score = 10000;
        else if (entry.code.startsWith(codeQuery)) score = 4000 + Math.min(codeQuery.length, 12) * 40;
        else if (codeQuery.length >= 5 && entry.code.includes(codeQuery)) score = 400;
        else continue;
        scored.push([score, i]);
      }
      scored.sort((a, b) => {
        if (b[0] !== a[0]) return b[0] - a[0];
        const codeA = items[a[1]][0];
        const codeB = items[b[1]][0];
        return codeA < codeB ? -1 : codeA > codeB ? 1 : 0;
      });
      return { active, list: scored.map((pair) => pair[1]), tokens, phrase };
    }

    const scored = [];
    for (let i = 0; i < items.length; i++) {
      const entry = entries[i];
      if (taxIdx >= 0 && items[i][2] !== taxIdx) continue;
      if (onlySchool && !schoolSet.has(entry.code)) continue;

      let allInDescription = true;
      let allInHaystack = true;
      for (let t = 0; t < tokens.length; t++) {
        const token = tokens[t];
        if (!entry.nd.includes(token)) {
          allInDescription = false;
          const inPath = entry.np.includes(token);
          const inCode = /^\d+$/.test(token) && entry.code.includes(token);
          if (!inPath && !inCode) {
            allInHaystack = false;
            break;
          }
        }
      }
      if (!allInHaystack) continue;

      let score = 0;
      if (allInDescription) {
        score += 300;
        if (entry.nd === phrase) score += 5000;
        else if (entry.nd.startsWith(phrase)) score += 800;
        else if (entry.nd.includes(phrase)) score += 300;

        const firstToken = tokens[0];
        const idx = entry.nd.indexOf(firstToken);
        if (idx === 0 || (idx > 0 && /[\s,.;:()\-/]/.test(entry.nd.charAt(idx - 1)))) score += 60;
      } else {
        score += 50;
        if (entry.np.includes(phrase)) score += 120;
      }

      scored.push([score, i]);
    }

    scored.sort((a, b) => {
      if (b[0] !== a[0]) return b[0] - a[0];
      const codeA = items[a[1]][0];
      const codeB = items[b[1]][0];
      return codeA < codeB ? -1 : codeA > codeB ? 1 : 0;
    });

    return { active, list: scored.map((pair) => pair[1]), tokens, phrase };
  }

  /* ------------------------------------------------------------------------
     Renderizado: categorías, resultados, estado vacío
     ------------------------------------------------------------------------ */

  function buildCategoriesView() {
    const counts = new Map();
    for (let i = 0; i < items.length; i++) {
      const key = items[i][0].slice(0, LEVELS[0]);
      counts.set(key, (counts.get(key) || 0) + 1);
    }
    for (const [code, desc] of Object.entries(categories)) {
      if (code.length === LEVELS[0]) {
        topCategories.push({ code, desc, count: counts.get(code) || 0 });
      }
    }
    topCategories.sort((a, b) => a.code.localeCompare(b.code));

    categoriesView.innerHTML = '<div class="category-grid">' + topCategories.map((cat) => (
      '<a class="category-card" href="#q=' + encodeURIComponent(cat.code) + '" data-query="' + cat.code + '">' +
        '<span class="category-top">' +
          '<span class="category-code">' + cat.code + '</span>' +
          '<span class="category-count">' + formatInt(cat.count) + (cat.count === 1 ? ' código' : ' códigos') + '</span>' +
        '</span>' +
        '<span class="category-name">' + escapeHtml(cat.desc) + '</span>' +
        '<span class="category-arrow">Ver categoría ' + ICONS.arrowRight + '</span>' +
      '</a>'
    )).join('') + '</div>';
  }

  function summaryText() {
    const count = state.results.length;
    let text = count === 1 ? '1 resultado' : formatInt(count) + ' resultados';
    const query = state.q.trim();
    if (query) text += ' para “' + query + '”';
    if (state.taxSlug) text += ' · impuesto ' + taxLabel(state.taxSlug);
    if (state.onlySchool) text += ' · útiles escolares';
    return text;
  }

  function renderList() {
    const visibleItems = state.results.slice(0, state.visible);
    const tokens = state.tokens;

    resultsList.innerHTML = visibleItems.map((itemIdx, pos) => {
      const item = items[itemIdx];
      const code = item[0];
      const desc = item[1];
      const tax = taxes[item[2]] || { slug: 'na', label: 'N/A' };
      const selected = pos === state.selectedPos;
      const topCat = categories[code.slice(0, LEVELS[0])] || '';
      const isSchool = schoolSet.has(code);

      return (
        '<li>' +
          '<a class="result' + (selected ? ' is-selected' : '') + '" href="#code=' + encodeURIComponent(code) + '" data-code="' + code + '" data-pos="' + pos + '"' + (selected ? ' aria-current="true"' : '') + '>' +
            '<span class="result-top">' +
              '<span class="result-code">' + highlightTokens(code, tokens) + '</span>' +
              '<span class="tax-badge" data-tax="' + escapeHtml(tax.slug) + '">' + escapeHtml(tax.label) + '</span>' +
            '</span>' +
            '<span class="result-desc">' + highlightTokens(desc, tokens) + '</span>' +
            '<span class="result-meta">' +
              '<span class="result-cat">' + escapeHtml(topCat) + '</span>' +
              (isSchool ? '<span class="school-badge">Útil escolar</span>' : '') +
            '</span>' +
          '</a>' +
        '</li>'
      );
    }).join('');

    const remaining = state.results.length - visibleItems.length;
    loadMoreBtn.hidden = remaining <= 0;
    if (remaining > 0) {
      loadMoreBtn.textContent = 'Mostrar más resultados (' + formatInt(remaining) + ' restantes)';
    }
  }

  function renderEmptyState() {
    const query = state.q.trim();
    let detail = '';
    if (query) detail += ' para “<strong>' + escapeHtml(query) + '</strong>”';
    if (state.taxSlug) detail += (detail ? ' con' : ' con') + ' impuesto <strong>' + escapeHtml(taxLabel(state.taxSlug)) + '</strong>';
    if (state.onlySchool) detail += (detail ? ' y' : ' con') + ' <strong>útiles escolares</strong>';

    emptyState.innerHTML =
      '<div class="empty-icon" aria-hidden="true">' + ICONS.empty + '</div>' +
      '<h3>Sin resultados</h3>' +
      '<p>No encontramos códigos' + detail + '.</p>' +
      '<p class="empty-hint">Revisa la ortografía, prueba con menos palabras o busca por los primeros dígitos del código.</p>' +
      '<div class="empty-actions">' +
        '<button type="button" class="btn-primary" data-clear-all>Limpiar búsqueda y filtros</button>' +
      '</div>' +
      '<div class="empty-suggest">' +
        '<span>Prueba con:</span>' +
        '<button type="button" class="suggestion" data-query="arroz">arroz</button>' +
        '<button type="button" class="suggestion" data-query="internet">internet</button>' +
        '<button type="button" class="suggestion" data-query="computadora">computadora</button>' +
        '<button type="button" class="suggestion" data-query="llanta">llanta</button>' +
      '</div>';
  }

  /* ------------------------------------------------------------------------
     Renderizado: panel de detalle
     ------------------------------------------------------------------------ */

  function linkifyNote(text) {
    return escapeHtml(text).replace(/\b\d{13}\b/g, (match) => {
      if (!byCode.has(match)) return match;
      return '<button type="button" class="code-ref" data-code-link="' + match + '" title="Abrir el código ' + match + '">' + match + '</button>';
    });
  }

  function renderChange(entry) {
    const variable = entry[0] || '';
    const current = entry[1] || '';
    const previous = entry[2] || '';
    const description = entry[3] || '';
    const published = entry[4] || '';
    const validFrom = entry[5] || '';
    const created = entry[6] || '';
    const removed = entry[7] || '';
    const mainDate = published || validFrom || created || '';
    const oldValue = previous && previous.toLowerCase() !== 'na' ? previous : '';

    let valuesHtml;
    if (oldValue && current) {
      valuesHtml =
        '<span class="value-old">' + escapeHtml(oldValue) + '</span>' +
        '<span class="change-arrow" aria-hidden="true">→</span>' +
        '<span class="value-new">' + escapeHtml(current) + '</span>';
    } else {
      valuesHtml = '<span class="value-new">' + escapeHtml(current || oldValue) + '</span>';
    }

    const metaParts = [];
    if (validFrom && validFrom !== mainDate) metaParts.push('Rige desde ' + formatDate(validFrom));
    if (removed) metaParts.push('Eliminado el ' + formatDate(removed));

    return (
      '<li class="change">' +
        '<div class="change-head">' +
          '<span class="change-var">' + escapeHtml(variable) + '</span>' +
          (mainDate ? '<time class="change-date" datetime="' + escapeHtml(mainDate) + '">' + escapeHtml(formatDate(mainDate)) + '</time>' : '') +
        '</div>' +
        '<div class="change-values">' + valuesHtml + '</div>' +
        (description ? '<p class="change-desc">' + escapeHtml(description) + '</p>' : '') +
        (metaParts.length ? '<div class="change-meta">' + escapeHtml(metaParts.join(' · ')) + '</div>' : '') +
      '</li>'
    );
  }

  function placeholderHtml() {
    if (placeholderCache) return placeholderCache;
    const legend = taxes.map((tax) => (
      '<li><span class="tax-badge" data-tax="' + escapeHtml(tax.slug) + '">' + escapeHtml(tax.label) + '</span>' +
      '<span class="legend-count">' + formatInt(tax.count) + '</span></li>'
    )).join('');

    placeholderCache =
      '<div class="placeholder">' +
        '<div class="placeholder-icon" aria-hidden="true">' + ICONS.searchLarge + '</div>' +
        '<h2>Consulta un código</h2>' +
        '<p>Selecciona un resultado para ver aquí el impuesto, la ruta completa de categorías, las notas explicativas y el historial de cambios.</p>' +
        '<div class="placeholder-block">' +
          '<h3>Atajos de teclado</h3>' +
          '<ul class="shortcut-list">' +
            '<li><span><kbd>/</kbd> o <kbd>Ctrl</kbd> + <kbd>K</kbd></span><span>Enfocar el buscador</span></li>' +
            '<li><span><kbd>↑</kbd> <kbd>↓</kbd></span><span>Recorrer resultados</span></li>' +
            '<li><span><kbd>Esc</kbd></span><span>Limpiar la búsqueda</span></li>' +
          '</ul>' +
        '</div>' +
        '<div class="placeholder-block">' +
          '<h3>Tarifas de impuesto en el catálogo</h3>' +
          '<ul class="legend-list">' + legend + '</ul>' +
        '</div>' +
      '</div>';
    return placeholderCache;
  }

  function renderDetail() {
    let itemIndex;
    if (state.code) itemIndex = byCode.get(state.code);

    if (itemIndex === undefined) {
      if (state.detailOpen) closeDetail();
      detailContent.innerHTML = placeholderHtml();
      return;
    }

    const item = items[itemIndex];
    const code = item[0];
    const desc = item[1];
    const tax = taxes[item[2]] || { slug: 'na', label: 'N/A' };
    const isSchool = schoolSet.has(code);

    let pathHtml = '';
    for (let level = 0; level < 8; level++) {
      const catCode = code.slice(0, LEVELS[level]);
      const catDesc = categories[catCode] || '';
      pathHtml +=
        '<li>' +
          '<button type="button" class="path-row path-link" data-query="' + catCode + '" title="Ver todos los códigos de esta categoría">' +
            '<span class="path-code">' + catCode + '</span>' +
            '<span class="path-desc">' + escapeHtml(catDesc) + '</span>' +
            ICONS.searchSmall +
          '</button>' +
        '</li>';
    }
    pathHtml +=
      '<li>' +
        '<span class="path-row path-leaf">' +
          '<span class="path-code">' + code + '</span>' +
          '<span class="path-desc">' + escapeHtml(desc) + '</span>' +
        '</span>' +
      '</li>';

    const notePair = notesMap[code];
    let notesHtml = '';
    if (notePair) {
      if (notePair[0]) {
        notesHtml +=
          '<div class="note note-incl">' +
            '<h4>Incluye <span class="note-tag">Nota explicativa 1</span></h4>' +
            '<p>' + linkifyNote(notePair[0]) + '</p>' +
          '</div>';
      }
      if (notePair[1]) {
        notesHtml +=
          '<div class="note note-excl">' +
            '<h4>Excluye <span class="note-tag">Nota explicativa 2</span></h4>' +
            '<p>' + linkifyNote(notePair[1]) + '</p>' +
          '</div>';
      }
    }

    const changes = historyMap[code] || [];
    let historyHtml = '';
    if (changes.length) {
      historyHtml =
        '<section class="detail-section">' +
          '<h3 class="section-title">Historial de cambios <span class="count-chip">' + changes.length + '</span></h3>' +
          '<ol class="history-list">' + changes.map(renderChange).join('') + '</ol>' +
        '</section>';
    }

    detailContent.innerHTML =
      '<div class="detail-head">' +
        '<div class="detail-code">' + code + '</div>' +
        '<button type="button" class="copy-btn" data-copy="' + code + '" aria-label="Copiar código ' + code + '">' +
          ICONS.copy + '<span>Copiar</span>' +
        '</button>' +
      '</div>' +
      '<div class="detail-badges">' +
        '<span class="tax-badge tax-badge-lg" data-tax="' + escapeHtml(tax.slug) + '">' + escapeHtml(tax.label) + '</span>' +
        (isSchool ? '<span class="school-badge">Útil escolar</span>' : '') +
        (notePair ? '<span class="note-badge">Con nota explicativa</span>' : '') +
      '</div>' +
      '<h2 class="detail-title">' + escapeHtml(desc) + '</h2>' +
      '<section class="detail-section">' +
        '<h3 class="section-title">Ruta de categorías</h3>' +
        '<ol class="path">' + pathHtml + '</ol>' +
        '<p class="path-hint">Selecciona una categoría para ver todos sus códigos.</p>' +
      '</section>' +
      (notesHtml ?
        '<section class="detail-section">' +
          '<h3 class="section-title">Notas explicativas</h3>' +
          notesHtml +
        '</section>' : '') +
      historyHtml;
  }

  /* ------------------------------------------------------------------------
     Orquestación de estado y URL
     ------------------------------------------------------------------------ */

  function renderAll() {
    const hasQuery = state.q.trim().length > 0;
    clearBtn.hidden = !hasQuery;
    clearAllBtn.hidden = !(hasQuery || state.taxSlug || state.onlySchool);

    if (!state.active) {
      resultsTitle.textContent = 'Explora por categoría';
      resultsCount.textContent = topCategories.length + ' categorías · ' + formatInt(meta.total) + ' códigos en total';
      categoriesView.hidden = false;
      resultsView.hidden = true;
      resultsList.innerHTML = '';
      loadMoreBtn.hidden = true;
      emptyState.hidden = true;
      renderDetail();
      return;
    }

    categoriesView.hidden = true;
    resultsView.hidden = false;
    resultsTitle.textContent = 'Resultados';
    resultsCount.textContent = summaryText();

    if (state.results.length) {
      resultsList.hidden = false;
      emptyState.hidden = true;
      renderList();
    } else {
      resultsList.hidden = true;
      resultsList.innerHTML = '';
      loadMoreBtn.hidden = true;
      emptyState.hidden = false;
      renderEmptyState();
    }
    renderDetail();
  }

  function recompute() {
    const previousCode = state.code;
    const search = runSearch();
    state.results = search.list;
    state.active = search.active;
    state.tokens = search.tokens;
    state.phrase = search.phrase;
    state.visible = PAGE_SIZE;

    if (state.active && state.results.length) {
      let pos = -1;
      if (state.code) {
        const itemIndex = byCode.get(state.code);
        if (itemIndex !== undefined) pos = state.results.indexOf(itemIndex);
      }
      if (pos === -1) {
        pos = 0;
        state.code = items[state.results[0]][0];
      }
      state.selectedPos = pos;
      state.visible = Math.max(PAGE_SIZE, Math.ceil((pos + 1) / PAGE_SIZE) * PAGE_SIZE);
    } else {
      state.selectedPos = -1;
      state.code = null;
    }

    renderAll();
    if (state.code !== previousCode) detailPane.scrollTop = 0;
    syncHash();
  }

  function parseHash() {
    const params = new URLSearchParams(location.hash.replace(/^#/, ''));
    const validSlugs = new Set(taxes.map((tax) => tax.slug));
    const taxSlug = params.get('tax') || '';
    const code = params.get('code') || '';
    return {
      q: params.get('q') || '',
      taxSlug: validSlugs.has(taxSlug) ? taxSlug : '',
      onlySchool: params.get('util') === '1',
      code: byCode.has(code) ? code : null
    };
  }

  function applyStateFromHash() {
    const parsed = parseHash();
    state.q = parsed.q;
    state.taxSlug = parsed.taxSlug;
    state.onlySchool = parsed.onlySchool;
    state.code = parsed.code;
    if (!state.q && !state.taxSlug && !state.onlySchool && state.code) {
      state.q = state.code;
    }
    input.value = state.q;
    taxFilter.value = state.taxSlug;
    schoolToggle.checked = state.onlySchool;
  }

  function syncHash() {
    const params = new URLSearchParams();
    const query = state.q.trim();
    if (query) params.set('q', query);
    if (state.taxSlug) params.set('tax', state.taxSlug);
    if (state.onlySchool) params.set('util', '1');
    if (state.code) params.set('code', state.code);
    const hash = params.toString();
    try {
      const base = location.pathname + location.search;
      history.replaceState(null, '', hash ? '#' + hash : base);
    } catch (error) {
      try {
        location.hash = hash;
      } catch (nestedError) {
        /* ignorar */
      }
    }
  }

  /* ------------------------------------------------------------------------
     Selección y navegación
     ------------------------------------------------------------------------ */

  function updateSelectedClasses() {
    const links = resultsList.querySelectorAll('.result');
    links.forEach((link) => {
      const selected = Number(link.getAttribute('data-pos')) === state.selectedPos;
      link.classList.toggle('is-selected', selected);
      if (selected) link.setAttribute('aria-current', 'true');
      else link.removeAttribute('aria-current');
    });
  }

  function ensureSelectedVisible() {
    const selected = resultsList.querySelector('.result.is-selected');
    if (selected) selected.scrollIntoView({ block: 'nearest' });
  }

  function selectByPos(pos) {
    if (pos < 0 || pos >= state.results.length) return;
    state.selectedPos = pos;
    state.code = items[state.results[pos]][0];
    updateSelectedClasses();
    renderDetail();
    detailPane.scrollTop = 0;
    syncHash();

    if (MOBILE_QUERY.matches) {
      openDetail();
    } else {
      ensureSelectedVisible();
    }
  }

  function moveSelection(delta) {
    if (!state.results.length) return;
    const maxPos = state.results.length - 1;
    const nextPos = Math.min(Math.max(state.selectedPos + delta, 0), maxPos);
    if (nextPos === state.selectedPos) return;

    state.selectedPos = nextPos;
    state.code = items[state.results[nextPos]][0];

    if (nextPos >= state.visible) {
      state.visible = Math.ceil((nextPos + 1) / PAGE_SIZE) * PAGE_SIZE;
      renderList();
    } else {
      updateSelectedClasses();
    }

    renderDetail();
    detailPane.scrollTop = 0;
    syncHash();
    ensureSelectedVisible();
  }

  function openDetail() {
    if (!MOBILE_QUERY.matches || state.detailOpen || !state.code) return;
    lastFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    state.detailOpen = true;
    detailPane.classList.add('is-open');
    document.body.classList.add('detail-open');
    detailPane.scrollTop = 0;
    detailBack.focus({ preventScroll: true });
  }

  function closeDetail() {
    if (!state.detailOpen) return;
    state.detailOpen = false;
    detailPane.classList.remove('is-open');
    document.body.classList.remove('detail-open');
    const selected = resultsList.querySelector('.result.is-selected');
    if (selected) {
      selected.focus({ preventScroll: true });
    } else if (lastFocused && document.contains(lastFocused)) {
      lastFocused.focus({ preventScroll: true });
    } else {
      input.focus({ preventScroll: true });
    }
    lastFocused = null;
  }

  function focusSearch() {
    input.focus({ preventScroll: false });
    input.select();
  }

  function scrollToResults() {
    const top = resultsPane.getBoundingClientRect().top + window.scrollY - 86;
    window.scrollTo({ top: Math.max(0, top), behavior: REDUCED_MOTION.matches ? 'auto' : 'smooth' });
  }

  function clearQuery() {
    if (!state.q) {
      input.value = '';
      return;
    }
    state.q = '';
    state.code = null;
    input.value = '';
    recompute();
    if (!MOBILE_QUERY.matches) input.focus({ preventScroll: true });
  }

  function resetAll() {
    state.q = '';
    state.taxSlug = '';
    state.onlySchool = false;
    state.code = null;
    input.value = '';
    taxFilter.value = '';
    schoolToggle.checked = false;
    if (state.detailOpen) closeDetail();
    recompute();
    if (!MOBILE_QUERY.matches) input.focus({ preventScroll: true });
  }

  function goToQuery(query) {
    state.q = query;
    state.taxSlug = '';
    state.onlySchool = false;
    state.code = null;
    input.value = query;
    taxFilter.value = '';
    schoolToggle.checked = false;
    if (state.detailOpen) closeDetail();
    recompute();
    scrollToResults();
    if (!MOBILE_QUERY.matches) input.focus({ preventScroll: true });
  }

  function goToCode(code) {
    if (!byCode.has(code)) return;
    const itemIndex = byCode.get(code);
    const existingPos = state.results.indexOf(itemIndex);

    if (existingPos >= 0) {
      state.selectedPos = existingPos;
      state.code = code;
      if (existingPos >= state.visible) {
        state.visible = Math.ceil((existingPos + 1) / PAGE_SIZE) * PAGE_SIZE;
        renderList();
      } else {
        updateSelectedClasses();
      }
      renderDetail();
      detailPane.scrollTop = 0;
      syncHash();
      ensureSelectedVisible();
      return;
    }

    // El código enlazado no está en los resultados actuales: se busca directamente.
    state.q = code;
    state.taxSlug = '';
    state.onlySchool = false;
    state.code = code;
    input.value = code;
    taxFilter.value = '';
    schoolToggle.checked = false;
    recompute();
    detailPane.scrollTop = 0;
    ensureSelectedVisible();
  }

  function copyCode(button, code) {
    const showCopied = () => {
      button.classList.add('is-copied');
      button.innerHTML = ICONS.check + '<span>Copiado</span>';
      window.clearTimeout(button._resetTimer);
      button._resetTimer = window.setTimeout(() => {
        if (!button.isConnected) return;
        button.classList.remove('is-copied');
        button.innerHTML = ICONS.copy + '<span>Copiar</span>';
      }, 1600);
    };

    const fallback = () => {
      try {
        const helper = document.createElement('textarea');
        helper.value = code;
        helper.setAttribute('readonly', '');
        helper.style.position = 'fixed';
        helper.style.opacity = '0';
        document.body.appendChild(helper);
        helper.select();
        const ok = document.execCommand('copy');
        document.body.removeChild(helper);
        if (ok) showCopied();
      } catch (error) {
        /* sin soporte para copiar */
      }
    };

    if (navigator.clipboard && window.isSecureContext) {
      navigator.clipboard.writeText(code).then(showCopied).catch(fallback);
    } else {
      fallback();
    }
  }

  /* ------------------------------------------------------------------------
     Eventos
     ------------------------------------------------------------------------ */

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (state.active && state.results.length && MOBILE_QUERY.matches) openDetail();
  });

  input.addEventListener('input', () => {
    state.q = input.value;
    state.code = null;
    recompute();
  });

  clearBtn.addEventListener('click', clearQuery);

  taxFilter.addEventListener('change', () => {
    state.taxSlug = taxFilter.value;
    state.code = null;
    recompute();
  });

  schoolToggle.addEventListener('change', () => {
    state.onlySchool = schoolToggle.checked;
    state.code = null;
    recompute();
  });

  clearAllBtn.addEventListener('click', resetAll);

  loadMoreBtn.addEventListener('click', () => {
    const previousVisible = state.visible;
    state.visible += PAGE_SIZE;
    renderList();
    const firstNew = resultsList.querySelector('.result[data-pos="' + previousVisible + '"]');
    if (firstNew && firstNew.scrollIntoView) firstNew.scrollIntoView({ block: 'nearest' });
  });

  detailBack.addEventListener('click', closeDetail);

  document.addEventListener('click', (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;

    const clearTrigger = target.closest('[data-clear-all]');
    if (clearTrigger) {
      event.preventDefault();
      resetAll();
      return;
    }

    const copyTrigger = target.closest('[data-copy]');
    if (copyTrigger) {
      event.preventDefault();
      copyCode(copyTrigger, copyTrigger.getAttribute('data-copy'));
      return;
    }

    const codeRef = target.closest('[data-code-link]');
    if (codeRef) {
      event.preventDefault();
      goToCode(codeRef.getAttribute('data-code-link'));
      return;
    }

    const queryTrigger = target.closest('[data-query]');
    if (queryTrigger) {
      event.preventDefault();
      goToQuery(queryTrigger.getAttribute('data-query'));
      return;
    }

    const resultLink = target.closest('a.result');
    if (resultLink) {
      event.preventDefault();
      selectByPos(Number(resultLink.getAttribute('data-pos')));
    }
  });

  document.addEventListener('keydown', (event) => {
    const target = event.target instanceof Element ? event.target : null;
    const tag = target ? target.tagName : '';
    const typing = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (target && target.isContentEditable);

    if ((event.key === '/' && !typing) || ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'k')) {
      event.preventDefault();
      focusSearch();
      return;
    }

    if (event.key === 'Escape') {
      if (state.detailOpen) {
        event.preventDefault();
        closeDetail();
        return;
      }
      if (target === input) {
        if (input.value) {
          event.preventDefault();
          clearQuery();
        } else {
          input.blur();
        }
        return;
      }
      if (state.q || state.taxSlug || state.onlySchool) {
        event.preventDefault();
        resetAll();
      }
      return;
    }

    if (!state.active || !state.results.length || state.detailOpen) return;
    if (target && target.closest && target.closest('.detail-pane')) return;

    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (tag === 'SELECT' || event.altKey || event.ctrlKey || event.metaKey) return;
      event.preventDefault();
      moveSelection(event.key === 'ArrowDown' ? 1 : -1);
    }
  });

  window.addEventListener('hashchange', () => {
    applyStateFromHash();
    recompute();
  });

  function updatePlaceholder() {
    input.placeholder = MOBILE_QUERY.matches
      ? 'Código o descripción…'
      : 'Ej. 0111100000100, arroz, servicio de internet…';
  }

  const onMobileChange = (event) => {
    updatePlaceholder();
    if (!event.matches && state.detailOpen) closeDetail();
  };
  if (typeof MOBILE_QUERY.addEventListener === 'function') MOBILE_QUERY.addEventListener('change', onMobileChange);
  else if (typeof MOBILE_QUERY.addListener === 'function') MOBILE_QUERY.addListener(onMobileChange);

  /* ------------------------------------------------------------------------
     Inicio
     ------------------------------------------------------------------------ */

  buildCategoriesView();
  updatePlaceholder();
  applyStateFromHash();
  recompute();
})();
