/* ==========================================================================
   墨字帖 · 交互逻辑
   数据来自 data/catalog.js（window.MOZI_CATALOG），无任何外部依赖。
   ========================================================================== */
(function () {
  'use strict';

  const DATA = window.MOZI_CATALOG;
  if (!DATA) {
    document.body.insertAdjacentHTML(
      'beforeend',
      '<div class="noscript">未找到 data/catalog.js，请先运行构建脚本生成字库目录。</div>'
    );
    return;
  }

  /* ------------------------------------------------------------------------
     基础数据
     ------------------------------------------------------------------------ */
  const FONTS = DATA.fonts.map((font, index) => ({
    ...font,
    index,
    bit: 1 << index,
  }));
  const ALL_WRITER_IDS = new Set(
    DATA.writers.map((w) => w.id).filter((id) => FONTS.some((f) => f.writerId === id))
  );
  const ALL_FONT_IDS = new Set(FONTS.map((f) => f.id));
  const ATLAS_FONTS = FONTS.filter((f) => f.kind === 'atlas');
  const KAI_FONT = FONTS.find((f) => f.styleKey === 'kai') || null;
  const XING_FONT = FONTS.find((f) => f.id === 'tyz-xing') || FONTS.find((f) => f.styleKey === 'xing') || null;
  const XINGKAI_FONT = FONTS.find((f) => f.id === 'jxp-xingkai') || FONTS.find((f) => f.styleKey === 'xingkai') || null;
  const KNOWN_BADGES = new Set(['kai', 'xing', 'xingkai']);

  const ENTRIES = Object.entries(DATA.entries).map(([ch, value]) => ({
    ch,
    cp: ch.codePointAt(0),
    strokes: value[0],
    mask: value[1],
  }));

  // version 2：每张扫描图集独立描述（列 × 行 × 页数），并支持同一字有多个写法
  const ATLAS_CELLS = new Map(); // fontId -> 按格位索引的定位信息
  const ATLAS_CHARS = new Map(); // fontId -> Map(字 -> [格位, ...])
  for (const font of ATLAS_FONTS) {
    const cfg = DATA.atlases && DATA.atlases[font.id];
    if (!cfg) continue;
    const perPage = cfg.cols * cfg.rows;
    const cells = new Array(cfg.labels.length).fill(null);
    const chars = new Map();
    cfg.labels.forEach((label, cell) => {
      if (!label) return;
      const pageIndex = Math.floor(cell / perPage);
      const inPage = cell % perPage;
      const row = Math.floor(inPage / cfg.cols);
      const col = inPage % cfg.cols;
      cells[cell] = {
        file: cfg.files[pageIndex],
        bx: (cfg.cols > 1 ? (col * 100) / (cfg.cols - 1) : 0).toFixed(3) + '%',
        by: (cfg.rows > 1 ? (row * 100) / (cfg.rows - 1) : 0).toFixed(3) + '%',
        bw: cfg.cols * 100 + '%',
        bh: cfg.rows * 100 + '%',
        page: cfg.pages[pageIndex],
        row,
        col,
      };
      if (!chars.has(label)) chars.set(label, []);
      chars.get(label).push(cell);
    });
    ATLAS_CELLS.set(font.id, cells);
    ATLAS_CHARS.set(font.id, chars);
  }

  function atlasCellList(font, ch) {
    const map = ATLAS_CHARS.get(font.id);
    return (map && map.get(ch)) || [];
  }

  function badgeKey(styleKey) {
    return KNOWN_BADGES.has(styleKey) ? styleKey : 'other';
  }

  const SAMPLES = [
    { label: '永和九年', text: '永和九年，岁在癸丑。' },
    { label: '春风得意', text: '春风得意马蹄疾，一日看尽长安花。' },
    { label: '厚德载物', text: '天行健，君子以自强不息；地势坤，君子以厚德载物。' },
    { label: '上善若水', text: '上善若水，水善利万物而不争。' },
  ];

  const CN_DIGITS = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九'];
  const numberFormatter = new Intl.NumberFormat('zh-CN');
  const formatNumber = (n) => numberFormatter.format(n);
  const BATCH_SIZE = 160;
  const REDUCED_MOTION = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const state = {
    text: '',
    writers: new Set(ALL_WRITER_IDS),
    fonts: new Set(ALL_FONT_IDS),
    stroke: 'all',
    mode: 'browse',
    previewSize: window.innerWidth < 760 ? 62 : 88,
    list: [],
    rendered: 0,
    hasMore: false,
    groupGrids: new Map(),
  };

  /* ------------------------------------------------------------------------
     DOM
     ------------------------------------------------------------------------ */
  const $ = (sel, root = document) => root.querySelector(sel);
  const textInput = $('#textInput');
  const clearBtn = $('#clearBtn');
  const charCount = $('#charCount');
  const sampleChips = $('#sampleChips');
  const writerChips = $('#writerChips');
  const fontChips = $('#fontChips');
  const filterSummary = $('#filterSummary');
  const resetFiltersBtn = $('#resetFilters');
  const stage = $('#stage');
  const navPreview = $('#navPreview');
  const navBrowse = $('#navBrowse');
  const dialog = $('#charDialog');
  const dialogTitle = $('#dialogTitle');
  const dialogStrokes = $('#dialogStrokes');
  const dialogCode = $('#dialogCode');
  const dialogCount = $('#dialogCount');
  const dialogSub = $('#dialogSub');
  const dialogTiles = $('#dialogTiles');
  const dialogClose = $('#dialogClose');
  const dialogUse = $('#dialogUse');
  const dialogCopy = $('#dialogCopy');
  const toastEl = $('#toast');

  let activeDialogChar = null;
  let toastTimer = null;
  let renderTimer = null;
  let isComposing = false;
  let loadObserver = null;

  /* ------------------------------------------------------------------------
     工具函数
     ------------------------------------------------------------------------ */
  function esc(value) {
    return String(value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function cnNumber(n) {
    if (n <= 0) return String(n);
    if (n < 10) return CN_DIGITS[n];
    if (n === 10) return '十';
    if (n < 20) return '十' + CN_DIGITS[n - 10];
    if (n < 100) {
      const tens = Math.floor(n / 10);
      const ones = n % 10;
      return CN_DIGITS[tens] + '十' + (ones ? CN_DIGITS[ones] : '');
    }
    return String(n);
  }

  function strokeLabel(n) {
    return n > 0 ? cnNumber(n) + '画' : '笔画待考';
  }

  function styleMark(style, styleKey = '') {
    if (styleKey === 'kai') return '楷';
    if (styleKey === 'xing') return '行';
    if (styleKey === 'xingkai') return '行楷';
    return Array.from(String(style || ''))[0] || '体';
  }

  function isCovered(font, ch) {
    const entry = DATA.entries[ch];
    return !!entry && (entry[1] & font.bit) !== 0;
  }

  function needsCoverage(ch) {
    const cp = ch.codePointAt(0);
    if (cp < 0x80) return false; // ASCII 字母、数字、标点交给普通字体
    if (/[\p{P}\p{S}]/u.test(ch)) return false; // 中英文标点、符号、表情
    if (/\p{N}/u.test(ch)) return false; // 〇、全角数字、圈号等数字形式不要求书法字形
    if ((cp >= 0xff21 && cp <= 0xff3a) || (cp >= 0xff41 && cp <= 0xff5a)) return false; // 全角字母
    return true;
  }

  function fontListText(fonts) {
    return fonts.map((f) => `${f.writer} · ${f.style}`).join('、');
  }

  function unionCount(fonts) {
    let n = 0;
    for (const item of ENTRIES) {
      if (fonts.some((f) => (item.mask & f.bit) !== 0)) n++;
    }
    return n;
  }

  function prefersReducedMotion() {
    return REDUCED_MOTION;
  }

  function scrollToStage() {
    stage.scrollIntoView({
      behavior: prefersReducedMotion() ? 'auto' : 'smooth',
      block: 'start',
    });
  }

  function showToast(message) {
    toastEl.textContent = message;
    toastEl.classList.add('is-show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove('is-show'), 1900);
  }

  /* ------------------------------------------------------------------------
     字体声明
     ------------------------------------------------------------------------ */
  function injectFontFaces() {
    const css = FONTS.filter((f) => f.kind === 'font')
      .map((f) => {
        const format = f.format === 'woff2' ? 'woff2' : f.format === 'woff' ? 'woff' : f.format === 'otf' ? 'opentype' : 'truetype';
        return `@font-face{font-family:"${f.cssFamily}";src:url("${f.file}") format("${format}");font-display:swap;}`;
      })
      .join('\n');
    const style = document.createElement('style');
    style.id = 'mozifont-faces';
    style.textContent = css;
    document.head.appendChild(style);
  }

  function hydrateStatic() {
    const total = ENTRIES.length;
    const kaiCount = KAI_FONT ? KAI_FONT.count : 0;
    const xingCount = XING_FONT ? XING_FONT.count : 0;
    const xingkaiCount = XINGKAI_FONT ? XINGKAI_FONT.count : 0;
    const setText = (sel, value) => {
      const el = $(sel);
      if (el) el.textContent = value;
    };
    setText('#statFonts', formatNumber(FONTS.length));
    setText('#statChars', formatNumber(total));
    setText('#statKai', formatNumber(kaiCount));
    setText('#statXing', formatNumber(xingCount));
    setText('#statXingkai', formatNumber(xingkaiCount));
    setText('#aboutKai', formatNumber(kaiCount));
    setText('#aboutXing', formatNumber(xingCount));
    setText('#aboutXingkai', formatNumber(xingkaiCount));
    setText(
      '#footerMeta',
      `楷书 ${formatNumber(kaiCount)} 字 · 行书 ${formatNumber(xingCount)} 字 · 行楷 ${formatNumber(xingkaiCount)} 字 · 共 ${formatNumber(total)} 字 · 笔画数据来自 Unicode Unihan`
    );
  }

  function renderSamples() {
    sampleChips.innerHTML =
      '<span class="samples-label">试试</span>' +
      SAMPLES.map(
        (s, i) =>
          `<button class="sample-chip" type="button" data-sample="${i}" title="${esc(s.text)}">${esc(s.label)}</button>`
      ).join('');
  }

  /* ------------------------------------------------------------------------
     筛选器
     ------------------------------------------------------------------------ */
  // 作家、字体均为多选：state.writers / state.fonts 保存当前选中的 id
  function scopedFonts() {
    return FONTS.filter((f) => state.writers.has(f.writerId));
  }

  function activeFonts() {
    return FONTS.filter((f) => state.writers.has(f.writerId) && state.fonts.has(f.id));
  }

  function allWritersSelected() {
    return state.writers.size === ALL_WRITER_IDS.size;
  }

  function allScopedFontsSelected() {
    const scoped = scopedFonts();
    return scoped.length > 0 && scoped.every((f) => state.fonts.has(f.id));
  }

  // 作家范围变化后，移除不属于当前作家的已选字体；若被清空则回到「该范围全部字体」
  function pruneFontsToScope() {
    const scopedIds = new Set(scopedFonts().map((f) => f.id));
    for (const id of Array.from(state.fonts)) {
      if (!scopedIds.has(id)) state.fonts.delete(id);
    }
    if (!state.fonts.size) state.fonts = new Set(scopedIds);
  }

  function toggleWriter(id) {
    // 若切换前字体是该作家范围内的「全部字体」，切换后继续自动跟随新范围的全选
    const followedAllFonts = allScopedFontsSelected();
    if (id === 'all') {
      state.writers = new Set(ALL_WRITER_IDS);
    } else {
      if (!ALL_WRITER_IDS.has(id)) return;
      if (allWritersSelected()) {
        // 从全选状态点某一作家：只看这一位
        state.writers = new Set([id]);
      } else if (state.writers.has(id)) {
        state.writers.delete(id);
        if (!state.writers.size) state.writers = new Set(ALL_WRITER_IDS);
      } else {
        state.writers.add(id);
      }
    }
    if (followedAllFonts) {
      state.fonts = new Set(scopedFonts().map((f) => f.id));
    } else {
      pruneFontsToScope();
    }
  }

  function toggleFont(id) {
    const scoped = scopedFonts();
    const scopedIds = new Set(scoped.map((f) => f.id));
    if (id === 'all') {
      state.fonts = new Set(scopedIds);
      return;
    }
    if (!scopedIds.has(id)) return;
    if (allScopedFontsSelected()) {
      // 从全选状态点某一字体：只看这一种，再点其他字体可叠加
      state.fonts = new Set([id]);
      return;
    }
    if (state.fonts.has(id)) {
      state.fonts.delete(id);
      if (!state.fonts.size) state.fonts = new Set(scopedIds);
    } else {
      state.fonts.add(id);
      if (allScopedFontsSelected()) state.fonts = new Set(scopedIds);
    }
  }

  function renderFilterBar() {
    // 作家（多选）
    const writerButtons = [
      `<button class="chip" type="button" data-writer="all" aria-pressed="${allWritersSelected()}">全部作家<span class="chip-count">${FONTS.length} 体</span></button>`,
    ];
    for (const writer of DATA.writers) {
      const count = FONTS.filter((f) => f.writerId === writer.id).length;
      if (!count) continue;
      writerButtons.push(
        `<button class="chip" type="button" data-writer="${esc(writer.id)}" aria-pressed="${state.writers.has(writer.id)}">${esc(writer.name)}<span class="chip-count">${count} 体</span></button>`
      );
    }
    writerChips.innerHTML = writerButtons.join('');

    // 字体（多选，范围随所选作家收窄）
    const scoped = scopedFonts();
    pruneFontsToScope();
    const allFonts = allScopedFontsSelected();
    const fontButtons = [
      `<button class="chip" type="button" data-font="all" aria-pressed="${allFonts}">全部字体<span class="chip-count">${formatNumber(unionCount(scoped))} 字</span></button>`,
    ];
    for (const font of scoped) {
      fontButtons.push(
        `<button class="chip" type="button" data-font="${esc(font.id)}" aria-pressed="${state.fonts.has(font.id)}"><span class="font-mark style-${esc(badgeKey(font.styleKey))}" aria-hidden="true">${esc(styleMark(font.style, font.styleKey))}</span>${esc(font.style)}<span class="chip-count">${formatNumber(font.count)} 字</span></button>`
      );
    }
    fontChips.innerHTML = fontButtons.join('');

    const active = activeFonts();
    const names = active.length === FONTS.length ? '全部字体' : fontListText(active);
    filterSummary.innerHTML = active.length
      ? `当前字库：<strong>${esc(names)}</strong> · 共 <strong>${formatNumber(unionCount(active))}</strong> 字`
      : '当前筛选下没有可用字体';

    const dirty = !allWritersSelected() || !allScopedFontsSelected() || state.stroke !== 'all';
    resetFiltersBtn.hidden = !dirty;
  }

  function resetFilters() {
    state.writers = new Set(ALL_WRITER_IDS);
    state.fonts = new Set(ALL_FONT_IDS);
    state.stroke = 'all';
    renderAll(true);
  }

  /* ------------------------------------------------------------------------
     输入区
     ------------------------------------------------------------------------ */
  function autoGrow() {
    textInput.style.height = 'auto';
    textInput.style.height = Math.min(Math.max(textInput.scrollHeight + 2, 0), 236) + 'px';
  }

  function updateInputMeta() {
    const len = Array.from(state.text).length;
    charCount.textContent = len + ' 字';
    clearBtn.hidden = len === 0 && state.text.length === 0;
  }

  function setText(value, { focus = false, render = true, animate = true } = {}) {
    textInput.value = value;
    state.text = value;
    autoGrow();
    updateInputMeta();
    if (focus) textInput.focus({ preventScroll: true });
    if (render) renderAll(animate, { fromInput: true });
  }

  function scheduleRenderFromInput() {
    autoGrow();
    state.text = textInput.value;
    updateInputMeta();
    clearTimeout(renderTimer);
    renderTimer = setTimeout(() => {
      renderAll(false, { fromInput: true });
    }, 110);
  }

  function clearTextAndRender() {
    setText('', { render: true, animate: true });
  }

  /* ------------------------------------------------------------------------
     渲染总入口
     ------------------------------------------------------------------------ */
  function renderAll(animate = false, options = {}) {
    const mode = state.text.trim() ? 'preview' : 'browse';
    state.mode = mode;

    // 从预览切回总览时，如果笔画筛选已不适用则重置
    if (mode === 'browse' && state.stroke !== 'all') {
      // 保留笔画筛选（若当前字库下该笔画没有任何字，renderBrowse 会自动回退）
    }

    if (animate) {
      stage.classList.remove('is-switching');
      // 触发重排以重启动画
      void stage.offsetWidth;
      stage.classList.add('is-switching');
    }

    updateInputMeta();
    renderFilterBar();

    stage.style.setProperty('--preview-size', state.previewSize + 'px');

    if (mode === 'preview') {
      renderPreview();
    } else {
      renderBrowse();
    }

    if (!options.keepScroll && options.fromInput === true) {
      // 输入时保持视口稳定，不做自动滚动
    }
  }

  /* ------------------------------------------------------------------------
     字帖预览
     ------------------------------------------------------------------------ */
  function atlasGlyphHtml(font, cell, { className = 'glyph glyph-atlas', aria = null } = {}) {
    const cells = ATLAS_CELLS.get(font.id);
    const pos = cells ? cells[cell] : null;
    if (!pos) return '';
    const label = aria ? ` role="img" aria-label="${esc(aria)}"` : ' aria-hidden="true"';
    return `<span class="${className}" style="background-image:url('${pos.file}');--bx:${pos.bx};--by:${pos.by};--bw:${pos.bw};--bh:${pos.bh}"${label}></span>`;
  }

  function fontGlyphHtml(font, ch, className = 'glyph glyph-font') {
    return `<span class="${className}" style="font-family:'${esc(font.cssFamily)}'">${esc(ch)}</span>`;
  }

  const OPENING_PUNCT = /[（《【「『“‘〈〔〖「『(\[{]/;

  function fallbackGlyphHtml(ch) {
    const cp = ch.codePointAt(0);
    const isAscii = cp < 128;
    return `<span class="glyph glyph-fallback${isAscii ? ' is-ascii' : ''}">${esc(ch)}</span>`;
  }

  function punctGlyphHtml(ch) {
    const isAscii = ch.codePointAt(0) < 128;
    const isOpen = OPENING_PUNCT.test(ch);
    return `<span class="glyph-punct${isOpen ? ' is-open' : ''}${isAscii ? ' is-ascii' : ''}">${esc(ch)}</span>`;
  }

  function buildSheetHtml(font, units) {
    let covered = 0;
    let total = 0;
    let html = '';
    const missing = [];
    // 标点与相邻汉字合成一个不可拆分的 cluster：句末标点不落行首，开头标点不落行尾
    let cluster = null; // { parts: string[], expectBase: boolean }

    const flush = () => {
      if (!cluster) return;
      html += `<span class="glyph-cluster">${cluster.parts.join('')}</span>`;
      cluster = null;
    };

    for (const ch of units) {
      if (ch === '\r') continue;
      if (ch === '\n') {
        flush();
        html += '<br>';
        continue;
      }
      if (/\s/.test(ch)) {
        flush();
        html += '<span class="glyph glyph-space" aria-hidden="true"></span>';
        continue;
      }

      const isPunct = /[\p{P}\p{S}]/u.test(ch);

      if (isPunct) {
        const isOpen = OPENING_PUNCT.test(ch);
        if (isOpen) {
          if (!cluster || !cluster.expectBase) {
            flush();
            cluster = { parts: [], expectBase: true };
          }
          cluster.parts.push(punctGlyphHtml(ch));
        } else if (cluster && cluster.parts.length) {
          cluster.parts.push(punctGlyphHtml(ch));
        } else {
          flush();
          cluster = { parts: [punctGlyphHtml(ch)], expectBase: false };
        }
        continue;
      }

      // 基础字符：汉字（字库字形 / 缺失框）或 ASCII 字母数字
      total += needsCoverage(ch) ? 1 : 0;
      let tokenHtml;
      if (!needsCoverage(ch)) {
        tokenHtml = fallbackGlyphHtml(ch);
      } else if (isCovered(font, ch)) {
        covered++;
        tokenHtml =
          font.kind === 'atlas'
            ? atlasGlyphHtml(font, atlasCellList(font, ch)[0], { aria: ch })
            : fontGlyphHtml(font, ch);
      } else {
        if (!missing.includes(ch)) missing.push(ch);
        tokenHtml = `<span class="glyph glyph-missing" title="${esc(font.writer)} · ${esc(font.style)}未收录「${esc(ch)}」">${esc(ch)}</span>`;
      }

      if (cluster && cluster.expectBase) {
        cluster.parts.push(tokenHtml);
        cluster.expectBase = false;
      } else {
        flush();
        cluster = { parts: [tokenHtml], expectBase: false };
      }
    }
    flush();

    return { html, covered, total, missing };
  }

  function buildBoardHtml(font, units) {
    const { html, covered, total, missing } = buildSheetHtml(font, units);
    const isFull = covered === total;
    const kindLabel = font.kind === 'font' ? '矢量字库' : '扫描字形';
    const kindChip = font.kind === 'font' ? '矢量字体 · 可任意放大' : '字形图集 · 原大 128px';
    let missingHtml = '';
    if (missing.length) {
      const hint =
        font.kind === 'atlas'
          ? font.styleKey === 'xing'
            ? '行书字库仅收录《最常用1000字》，其余字可切换其他字体查看。'
            : '行楷字库收录《通用规范汉字表》一、二级共 6,500 字，表外字可切换其他字体查看。'
          : font.kind === 'font'
          ? '该字体文件里没有这些字，已用虚线框标出。'
          : '可在上方切换其他字体查看。';
      missingHtml = `
        <p class="board-missing">
          <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M12 7.5v5.4M12 16.2v.2" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>
          <span><strong>${esc(font.style)}未收录 ${missing.length} 字：</strong>${missing
        .map((ch) => `<span class="missing-tag">${esc(ch)}</span>`)
        .join('')} ${esc(hint)}</span>
        </p>`;
    }

    return `
      <article class="paper-card preview-board" data-font-board="${esc(font.id)}">
        <header class="board-head">
          <div class="board-ident">
            <span class="font-seal style-${esc(badgeKey(font.styleKey))}${Array.from(styleMark(font.style, font.styleKey)).length > 1 ? ' mark-wide' : ''}" aria-hidden="true">${esc(styleMark(font.style, font.styleKey))}</span>
            <div>
              <h3>${esc(font.writer)} · ${esc(font.style)} <small>${kindLabel}</small></h3>
            </div>
          </div>
          <div class="board-stats">
            <span class="meta-chip ${isFull ? 'is-full' : 'is-partial'}">覆盖 ${covered} / ${total} 字</span>
            <span class="meta-chip">${kindChip}</span>
          </div>
        </header>
        <div class="sheet">
          <div class="sheet-text" lang="zh-CN">${html}</div>
        </div>
        ${missingHtml}
      </article>`;
  }

  function renderPreview() {
    const fonts = activeFonts();
    if (!fonts.length) {
      renderEmpty('当前筛选下没有可用字体', '换一个作家或字体筛选试试。', { reset: true });
      return;
    }
    const units = Array.from(state.text);
    const boards = fonts.map((font) => buildBoardHtml(font, units)).join('');

    stage.innerHTML = `
      <div class="preview-toolbar">
        <div class="toolbar-title">
          <h2>字帖预览</h2>
          <p>${esc(fontListText(fonts))} · 保留标点与换行 · 未收录的字以虚线框标出</p>
        </div>
        <div class="toolbar-controls">
          <label class="size-control" for="sizeRange">
            <span>字号</span>
            <input id="sizeRange" type="range" min="44" max="140" step="2" value="${state.previewSize}">
            <output id="sizeOut" for="sizeRange">${state.previewSize}px</output>
          </label>
          <button class="text-link" id="browseAllBtn" type="button">清空输入，按笔画浏览全部 <span aria-hidden="true">→</span></button>
        </div>
      </div>
      <div class="preview-boards">${boards}</div>`;

    const slider = $('#sizeRange', stage);
    const out = $('#sizeOut', stage);
    slider.addEventListener('input', () => {
      state.previewSize = Number(slider.value);
      stage.style.setProperty('--preview-size', state.previewSize + 'px');
      out.textContent = state.previewSize + 'px';
    });
    $('#browseAllBtn', stage).addEventListener('click', () => {
      clearTextAndRender();
    });
  }

  /* ------------------------------------------------------------------------
     字库总览（按笔画）
     ------------------------------------------------------------------------ */
  function renderEmpty(title, desc, { reset = true } = {}) {
    stage.innerHTML = `
      <div class="paper-card empty-state">
        <span class="empty-seal" aria-hidden="true">空</span>
        <h3>${esc(title)}</h3>
        <p>${esc(desc)}</p>
        ${reset ? '<button class="btn btn-primary" id="emptyReset" type="button">查看全部字库</button>' : ''}
      </div>`;
    const btn = $('#emptyReset', stage);
    if (btn) btn.addEventListener('click', () => resetFilters());
  }

  function buildCard(item, fonts) {
    const available = fonts.filter((f) => (item.mask & f.bit) !== 0);
    const primary = available.find((f) => f.kind === 'font') || available[0];
    const alt = available.find((f) => f.kind === 'atlas' && f.id !== primary.id) || null;
    if (!primary) return null;

    const primaryHtml =
      primary.kind === 'atlas'
        ? atlasGlyphHtml(primary, atlasCellList(primary, item.ch)[0], {
            className: 'card-glyph is-atlas',
            aria: null,
          })
        : fontGlyphHtml(primary, item.ch, 'card-glyph is-font');
    const altHtml = alt
      ? atlasGlyphHtml(alt, atlasCellList(alt, item.ch)[0], {
          className: 'card-glyph is-atlas is-alt',
          aria: null,
        })
      : '';
    const badges = available
      .map((f) => {
        const mark = styleMark(f.style, f.styleKey);
        return `<i class="badge badge-${esc(badgeKey(f.styleKey))}${Array.from(mark).length > 1 ? ' badge-wide' : ''}" title="${esc(f.writer)} · ${esc(f.style)}">${esc(mark)}</i>`;
      })
      .join('');
    const label = `${item.ch}，${strokeLabel(item.strokes)}，${available
      .map((f) => f.writer + f.style)
      .join('、')}`;

    return `
      <button class="char-card${primary.kind === 'atlas' ? ' is-atlas-only' : ''}" type="button" data-char="${esc(item.ch)}" aria-label="${esc(label)}">
        <span class="card-top">
          <span class="card-badges">${badges}</span>
          <span class="card-stroke">${item.strokes > 0 ? item.strokes + '画' : '待考'}</span>
        </span>
        <span class="glyph-stack" aria-hidden="true">
          ${primaryHtml}
          ${altHtml}
        </span>
        <span class="char-print" aria-hidden="true">${esc(item.ch)}</span>
      </button>`;
  }

  function buildStrokeBar(countByStroke, totalCount) {
    const items = [
      `<button class="chip stroke-chip" type="button" data-stroke="all" aria-pressed="${state.stroke === 'all'}">全部笔画<span class="chip-count">${formatNumber(totalCount)}</span></button>`,
    ];
    const keys = Array.from(countByStroke.keys()).sort((a, b) => {
      if (a === 0) return 1;
      if (b === 0) return -1;
      return a - b;
    });
    for (const stroke of keys) {
      const label = stroke === 0 ? '待考' : strokeLabel(stroke);
      items.push(
        `<button class="chip stroke-chip" type="button" data-stroke="${stroke}" aria-pressed="${state.stroke === stroke}">${label}<span class="chip-count">${formatNumber(countByStroke.get(stroke))}</span></button>`
      );
    }
    return `<div class="stroke-bar" id="strokeBar" role="group" aria-label="按笔画筛选"><span class="stroke-bar-label">笔画</span>${items.join('')}</div>`;
  }

  function renderBrowse() {
    const fonts = activeFonts();
    if (!fonts.length) {
      renderEmpty('当前筛选下没有可用字体', '换一个作家或字体筛选试试。', { reset: true });
      return;
    }

    const countByStroke = new Map();
    const fontFiltered = [];
    for (const item of ENTRIES) {
      if (!fonts.some((f) => (item.mask & f.bit) !== 0)) continue;
      countByStroke.set(item.strokes, (countByStroke.get(item.strokes) || 0) + 1);
      fontFiltered.push(item);
    }

    if (state.stroke !== 'all' && !countByStroke.has(state.stroke)) {
      state.stroke = 'all';
    }

    const list = fontFiltered
      .filter((item) => state.stroke === 'all' || item.strokes === state.stroke)
      .sort((a, b) => {
        const sa = a.strokes || 999;
        const sb = b.strokes || 999;
        return sa - sb || a.cp - b.cp;
      });

    const totalCount = fontFiltered.length;
    const activeNames = fonts.length === FONTS.length ? '全部字体' : fontListText(fonts);
    const filterNote =
      state.stroke === 'all'
        ? '按笔画从少到多排列'
        : `当前只看「${strokeLabel(state.stroke)}」`;
    const legend = fonts
      .map((f) => {
        const mark = styleMark(f.style, f.styleKey);
        return `<span><i class="badge badge-${esc(badgeKey(f.styleKey))}${Array.from(mark).length > 1 ? ' badge-wide' : ''}" aria-hidden="true">${esc(mark)}</i>${esc(f.writer)} · ${esc(f.style)}</span>`;
      })
      .join('');
    const hasVector = fonts.some((f) => f.kind === 'font');
    const hasAtlas = fonts.some((f) => f.kind === 'atlas');
    const hoverHint = hasVector && hasAtlas ? '<span>悬停卡片可切换另一种写法</span>' : '';

    stage.innerHTML = `
      <div class="browse-head">
        <div>
          <h2>字库总览</h2>
          <p>${esc(filterNote)} · ${esc(activeNames)} · 当前共 <strong>${formatNumber(list.length)}</strong> 字</p>
        </div>
        <div class="browse-legend">${legend}${hoverHint}</div>
      </div>
      ${buildStrokeBar(countByStroke, totalCount)}
      <div class="browse-groups" id="browseGroups"></div>
      <div class="load-area" id="loadArea">
        <p class="load-status" id="loadStatus"></p>
        <button class="btn btn-more" id="loadMoreBtn" type="button">再展开一些</button>
        <div class="load-sentinel" id="loadSentinel" aria-hidden="true"></div>
      </div>`;

    state.list = list;
    state.rendered = 0;
    state.hasMore = list.length > 0;
    state.groupGrids = new Map();

    if (!list.length) {
      renderEmpty('这个笔画下暂时没有字', '可能是当前字体没有收录该笔画的字，换一个笔画或清除筛选试试。');
      return;
    }

    bindBrowseEvents();
    appendNextBatch();
  }

  function bindBrowseEvents() {
    const bar = $('#strokeBar', stage);
    if (bar) {
      bar.addEventListener('click', (event) => {
        const btn = event.target.closest('[data-stroke]');
        if (!btn) return;
        const raw = btn.dataset.stroke;
        state.stroke = raw === 'all' ? 'all' : Number(raw);
        renderAll(false);
        // 切换笔画后保持在工具栏附近，不强行滚动
      });
    }

    const groups = $('#browseGroups', stage);
    if (groups) {
      groups.addEventListener('click', (event) => {
        const card = event.target.closest('.char-card');
        if (!card) return;
        openDetail(card.dataset.char);
      });
    }

    const loadArea = $('#loadArea', stage);
    if (loadArea) {
      loadArea.addEventListener('click', (event) => {
        if (event.target.closest('#loadMoreBtn')) appendNextBatch();
      });
    }
  }

  function appendNextBatch() {
    if (state.mode !== 'browse' || !state.hasMore) return;
    const slice = state.list.slice(state.rendered, state.rendered + BATCH_SIZE);
    if (!slice.length) {
      updateLoadArea();
      return;
    }

    const groupsEl = $('#browseGroups', stage);
    const fonts = activeFonts();
    const touched = new Map();

    for (const item of slice) {
      const key = item.strokes;
      if (!touched.has(key)) touched.set(key, []);
      touched.get(key).push(item);
    }

    for (const [stroke, items] of touched) {
      let grid = state.groupGrids.get(stroke);
      if (!grid) {
        const section = document.createElement('section');
        section.className = 'stroke-group';
        section.dataset.stroke = String(stroke);
        section.innerHTML = `
          <div class="stroke-head">
            <h3 class="stroke-name">${esc(strokeLabel(stroke))}</h3>
            <span class="stroke-count">${formatNumber(activeCountForStroke(stroke, fonts))} 字</span>
            <span class="stroke-rule" aria-hidden="true"></span>
          </div>
          <div class="char-grid"></div>`;
        groupsEl.appendChild(section);
        grid = section.querySelector('.char-grid');
        state.groupGrids.set(stroke, grid);
      }
      const html = items.map((item) => buildCard(item, fonts)).join('');
      grid.insertAdjacentHTML('beforeend', html);
    }

    state.rendered += slice.length;
    state.hasMore = state.rendered < state.list.length;
    updateLoadArea();
  }

  function activeCountForStroke(stroke, fonts) {
    let n = 0;
    for (const item of ENTRIES) {
      if (item.strokes !== stroke) continue;
      if (fonts.some((f) => (item.mask & f.bit) !== 0)) n++;
    }
    return n;
  }

  function updateLoadArea() {
    const loadArea = $('#loadArea', stage);
    if (!loadArea) return;
    const total = state.list.length;
    if (!state.hasMore) {
      if (loadObserver) loadObserver.disconnect();
      loadArea.innerHTML = `<p class="load-end">已展开全部 ${formatNumber(total)} 字</p>`;
      return;
    }
    const status = $('#loadStatus', loadArea);
    const btn = $('#loadMoreBtn', loadArea);
    const sentinel = $('#loadSentinel', loadArea);
    if (status) {
      status.textContent = `已展开 ${formatNumber(state.rendered)} / ${formatNumber(total)} 字`;
    }
    if (btn) btn.hidden = false;
    if (sentinel) sentinel.hidden = false;
    if (loadObserver && sentinel) {
      loadObserver.disconnect();
      loadObserver.observe(sentinel);
    }
  }

  function setupLoadObserver() {
    if (!('IntersectionObserver' in window)) return;
    loadObserver = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting) && state.mode === 'browse' && state.hasMore) {
          appendNextBatch();
        }
      },
      { rootMargin: '700px 0px' }
    );
  }

  /* ------------------------------------------------------------------------
     单字详情
     ------------------------------------------------------------------------ */
  function openDetail(ch) {
    const entry = DATA.entries[ch];
    if (!entry) return;

    const tiles = [];
    FONTS.forEach((font, index) => {
      if (!(entry[1] & (1 << index))) return;
      if (font.kind === 'atlas') {
        const cells = atlasCellList(font, ch);
        cells.forEach((cell, i) => {
          tiles.push({ font, cell, variant: i + 1, variants: cells.length });
        });
      } else {
        tiles.push({ font, cell: null });
      }
    });
    if (!tiles.length) return;

    const fontCount = new Set(tiles.map((t) => t.font.id)).size;
    activeDialogChar = ch;
    dialogTitle.textContent = ch;
    dialogStrokes.textContent = entry[0] > 0 ? strokeLabel(entry[0]) : '笔画待考';
    dialogCode.textContent = 'U+' + ch.codePointAt(0).toString(16).toUpperCase().padStart(4, '0');
    dialogCount.textContent = `${fontCount} 种字体 · ${tiles.length} 个字形`;
    dialogSub.textContent =
      '笔画数按 Unicode Unihan 标准统计；不同字体会在同一字上呈现不同笔意，行书重见字保留原书中的多种写法。';

    dialogTiles.innerHTML = tiles
      .map((tile) => {
        const f = tile.font;
        const kind = f.kind === 'font' ? '矢量字库' : '扫描字形';
        const glyph =
          f.kind === 'font'
            ? fontGlyphHtml(f, ch, 'style-glyph is-font')
            : atlasGlyphHtml(f, tile.cell, { className: 'style-glyph is-atlas', aria: ch });
        const small = tile.variants && tile.variants > 1 ? `写法 ${tile.variant} / ${tile.variants}` : kind;
        return `
          <div class="style-tile">
            <div class="style-stage" role="img" aria-label="${esc(f.writer)}${esc(f.style)}：${esc(ch)}">${glyph}</div>
            <div class="style-label">
              <strong>${esc(f.writer)} · ${esc(f.style)}</strong>
              <small>${esc(small)}</small>
            </div>
          </div>`;
      })
      .join('');

    if (typeof dialog.showModal === 'function') {
      if (!dialog.open) dialog.showModal();
    } else {
      dialog.setAttribute('open', '');
    }
    document.body.classList.add('is-dialog-open');
  }

  function closeDetail() {
    if (typeof dialog.close === 'function') {
      if (dialog.open) dialog.close();
    } else {
      dialog.removeAttribute('open');
    }
    document.body.classList.remove('is-dialog-open');
  }

  async function copyCharacter(ch) {
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(ch);
      } else {
        const ta = document.createElement('textarea');
        ta.value = ch;
        ta.setAttribute('readonly', '');
        ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0;';
        document.body.appendChild(ta);
        ta.select();
        const ok = document.execCommand('copy');
        ta.remove();
        if (!ok) throw new Error('copy failed');
      }
      showToast(`已复制「${ch}」`);
      return true;
    } catch (error) {
      showToast('复制失败，请手动选中文字复制');
      return false;
    }
  }

  let copyFlashTimer = null;

  function flashCopyButton(ok) {
    const original = dialogCopy.dataset.label || '复制字符';
    dialogCopy.dataset.label = original;
    dialogCopy.textContent = ok ? '已复制 ✓' : '复制失败';
    clearTimeout(copyFlashTimer);
    copyFlashTimer = setTimeout(() => {
      dialogCopy.textContent = original;
    }, 1500);
  }

  /* ------------------------------------------------------------------------
     事件绑定
     ------------------------------------------------------------------------ */
  function bindEvents() {
    // 输入框：中文输入法组合期间不打断
    textInput.addEventListener('compositionstart', () => {
      isComposing = true;
    });
    textInput.addEventListener('compositionend', () => {
      isComposing = false;
      scheduleRenderFromInput();
    });
    textInput.addEventListener('input', () => {
      if (isComposing) return;
      scheduleRenderFromInput();
    });

    clearBtn.addEventListener('click', () => {
      clearTextAndRender();
      textInput.focus({ preventScroll: true });
    });

    sampleChips.addEventListener('click', (event) => {
      const btn = event.target.closest('[data-sample]');
      if (!btn) return;
      const sample = SAMPLES[Number(btn.dataset.sample)];
      if (!sample) return;
      clearTimeout(renderTimer);
      setText(sample.text, { render: true, animate: true });
      // 首屏输入区仍在视野内时不强制滚动；较矮的窗口自动把字帖带入视野
      const rect = stage.getBoundingClientRect();
      if (rect.top > window.innerHeight - 140) {
        scrollToStage();
      }
    });

    writerChips.addEventListener('click', (event) => {
      const btn = event.target.closest('[data-writer]');
      if (!btn) return;
      toggleWriter(btn.dataset.writer);
      renderAll(true);
    });

    fontChips.addEventListener('click', (event) => {
      const btn = event.target.closest('[data-font]');
      if (!btn) return;
      toggleFont(btn.dataset.font);
      renderAll(true);
    });

    resetFiltersBtn.addEventListener('click', () => resetFilters());

    navPreview.addEventListener('click', (event) => {
      event.preventDefault();
      textInput.scrollIntoView({ behavior: prefersReducedMotion() ? 'auto' : 'smooth', block: 'center' });
      textInput.focus({ preventScroll: true });
    });

    navBrowse.addEventListener('click', (event) => {
      event.preventDefault();
      if (textInput.value.trim()) {
        clearTimeout(renderTimer);
        setText('', { render: true, animate: true });
      }
      scrollToStage();
    });

    // 跳转到「字库说明」前先把剩余卡片全部展开，避免自动加载把说明区域继续往下推
    document.querySelectorAll('a[href="#about"]').forEach((link) => {
      link.addEventListener('click', (event) => {
        event.preventDefault();
        if (state.mode === 'browse' && state.hasMore) {
          while (state.hasMore) appendNextBatch();
        }
        const about = $('#about');
        if (about) {
          about.scrollIntoView({
            behavior: prefersReducedMotion() ? 'auto' : 'smooth',
            block: 'start',
          });
        }
      });
    });

    // 对话框
    dialogClose.addEventListener('click', closeDetail);
    dialog.addEventListener('click', (event) => {
      if (event.target === dialog) closeDetail();
    });
    dialog.addEventListener('close', () => {
      document.body.classList.remove('is-dialog-open');
      activeDialogChar = null;
    });
    dialogUse.addEventListener('click', () => {
      if (!activeDialogChar) return;
      const ch = activeDialogChar;
      closeDetail();
      clearTimeout(renderTimer);
      setText(ch, { render: true, animate: true });
      scrollToStage();
    });
    dialogCopy.addEventListener('click', async () => {
      if (!activeDialogChar) return;
      const ok = await copyCharacter(activeDialogChar);
      flashCopyButton(ok);
    });

    // 窗口尺寸变化时，仅调整尚未手动改过字号的窄屏默认值
    let lastNarrow = window.innerWidth < 760;
    window.addEventListener('resize', () => {
      const narrow = window.innerWidth < 760;
      if (narrow !== lastNarrow) {
        lastNarrow = narrow;
        if (state.previewSize === 88 || state.previewSize === 62) {
          state.previewSize = narrow ? 62 : 88;
          if (state.mode === 'preview') renderAll(false);
        }
      }
    });
  }

  /* ------------------------------------------------------------------------
     启动
     ------------------------------------------------------------------------ */
  function init() {
    injectFontFaces();
    hydrateStatic();
    renderSamples();
    bindEvents();
    setupLoadObserver();
    autoGrow();
    updateInputMeta();
    renderAll(false);
  }

  init();
})();
