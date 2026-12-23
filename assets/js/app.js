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
  const ATLAS_PAGE_CHARS = new Map(); // fontId -> [每页按阅读顺序的汉字]
  for (const font of ATLAS_FONTS) {
    const cfg = DATA.atlases && DATA.atlases[font.id];
    if (!cfg) continue;
    const perPage = cfg.cols * cfg.rows;
    const cells = new Array(cfg.labels.length).fill(null);
    const chars = new Map();
    const pageChars = Array.from({ length: cfg.files.length }, () => []);
    cfg.labels.forEach((label, cell) => {
      if (!label) return;
      const pageIndex = Math.floor(cell / perPage);
      if (DATA.entries[label]) {
        const list = pageChars[pageIndex];
        if (list && !list.includes(label)) list.push(label);
      }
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
        pageIndex,
        row,
        col,
      };
      if (!chars.has(label)) chars.set(label, []);
      chars.get(label).push(cell);
    });
    ATLAS_CELLS.set(font.id, cells);
    ATLAS_CHARS.set(font.id, chars);
    ATLAS_PAGE_CHARS.set(font.id, pageChars);
  }

  function atlasCellList(font, ch) {
    const map = ATLAS_CHARS.get(font.id);
    return (map && map.get(ch)) || [];
  }

  function atlasPageChars(fontId, pageIndex) {
    const pages = ATLAS_PAGE_CHARS.get(fontId);
    return (pages && pages[pageIndex]) || [];
  }

  function badgeKey(styleKey) {
    return KNOWN_BADGES.has(styleKey) ? styleKey : 'other';
  }

  // 按需加载 / 本机缓存：列出全部可下载资源与字节数，用于计算进度
  const ALL_RESOURCES = [];
  for (const font of FONTS) {
    if (font.kind === 'font') {
      ALL_RESOURCES.push({
        key: `font:${font.id}`,
        url: font.file,
        bytes: font.bytes || 0,
        kind: 'font',
        fontId: font.id,
        label: `${font.writer} · ${font.style}字体`,
      });
    } else if (font.kind === 'atlas') {
      const cfg = DATA.atlases && DATA.atlases[font.id];
      if (!cfg) continue;
      cfg.files.forEach((file, pageIndex) => {
        ALL_RESOURCES.push({
          key: `atlas:${font.id}:${pageIndex}`,
          url: file,
          bytes: (cfg.fileBytes && cfg.fileBytes[pageIndex]) || 0,
          kind: 'atlas',
          fontId: font.id,
          pageIndex,
          label: `${font.writer} · ${font.style} · 第 ${cfg.pages[pageIndex]} 页`,
        });
      });
    }
  }
  const RESOURCE_BY_KEY = new Map(ALL_RESOURCES.map((res) => [res.key, res]));
  const RESOURCE_STATE = new Map(
    ALL_RESOURCES.map((res) => [
      res.key,
      { ...res, status: 'idle', loaded: 0, fromCache: false, chars: [] },
    ])
  );
  // 当前输入文字所需的资源：加载时优先于后台自动缓存
  let PRIORITY_KEYS = new Set();
  const TOTAL_BYTES = DATA.totalBytes || ALL_RESOURCES.reduce((sum, res) => sum + (res.bytes || 0), 0);
  const CACHE_API = typeof caches !== 'undefined' && /^https?:$/.test(location.protocol);
  const CACHE_NAME = `mozi-assets-${DATA.generated || 'v2'}-${TOTAL_BYTES}`;
  const atlasUrlPromises = new Map(); // key -> Promise<blobUrl | directUrl>
  const atlasObjectUrls = new Map(); // key -> blobUrl / directUrl
  // 同步拿到 cache 句柄的 Promise，避免字体比 initCache 更早开始下载而漏缓存
  let cachePromise = CACHE_API ? caches.open(CACHE_NAME).catch(() => null) : Promise.resolve(null);
  let cacheUsable = CACHE_API;
  let cachingAll = false;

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
    stageActivated: false,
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
  const loaderCard = $('#loaderCard');
  const loaderFill = $('#loaderFill');
  const loaderPercent = $('#loaderPercent');
  const loaderBar = $('#loaderBar');
  const loaderBarText = $('#loaderBarText');
  const loaderHint = $('#loaderHint');
  const cacheAllBtn = $('#cacheAllBtn');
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
  let stageObserver = null;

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
     资源按需加载 / 加载进度 / 本机缓存（Cache Storage）
     ------------------------------------------------------------------------ */
  const formatMB = (bytes) => `${(bytes / 1048576).toFixed(2)} MB`;

  function assetHref(path) {
    return new URL(path, location.href).href;
  }

  function atlasResource(fontId, pageIndex) {
    return RESOURCE_BY_KEY.get(`atlas:${fontId}:${pageIndex}`);
  }

  function priorityResources() {
    const list = [];
    for (const key of PRIORITY_KEYS) {
      const res = RESOURCE_STATE.get(key);
      if (!res) continue;
      if (res.status === 'cached' || res.status === 'done' || res.status === 'error') continue;
      list.push(res);
    }
    return list;
  }

  function setPriorityForText(fonts, units) {
    const keys = new Set();
    for (const font of fonts) {
      if (font.kind === 'font') {
        keys.add(`font:${font.id}`);
        continue;
      }
      if (font.kind !== 'atlas') continue;
      const cells = ATLAS_CELLS.get(font.id);
      if (!cells) continue;
      for (const ch of units) {
        for (const cell of atlasCellList(font, ch)) {
          const pos = cells[cell];
          if (pos) keys.add(`atlas:${font.id}:${pos.pageIndex}`);
        }
      }
    }
    PRIORITY_KEYS = keys;
  }

  function clearPriorityResources() {
    if (PRIORITY_KEYS.size) PRIORITY_KEYS = new Set();
  }

  // 字帖预览时按输入文字的先后顺序展示正在下载的字
  function orderCharsForText(chars) {
    const result = chars.filter(Boolean);
    if (!result.length || !state.text.trim()) return result;
    const textChars = Array.from(state.text);
    return result.sort((a, b) => {
      const ia = textChars.indexOf(a);
      const ib = textChars.indexOf(b);
      if (ia === -1 && ib === -1) return 0;
      if (ia === -1) return 1;
      if (ib === -1) return -1;
      return ia - ib;
    });
  }

  function updateLoaderUI() {
    if (!loaderCard) return;
    let loaded = 0;
    let allDone = true;
    let hasError = false;
    let hasCacheGap = false;
    const active = [];
    const failed = [];
    for (const res of RESOURCE_STATE.values()) {
      const full = res.bytes || res.loaded || 0;
      loaded += Math.min(res.loaded || 0, full);
      if (res.status !== 'cached' && res.status !== 'done') allDone = false;
      if (res.status === 'loading') active.push(res);
      if (res.status === 'error') {
        hasError = true;
        failed.push(res);
      }
      if (res.cacheError) hasCacheGap = true;
    }
    const total = TOTAL_BYTES || loaded || 1;
    const pct = allDone ? 100 : Math.max(0, Math.min(99, Math.floor((loaded / total) * 100)));
    const pctText = pct + '%';
    const allCached = allDone && cacheUsable && !hasCacheGap;
    loaderFill.style.width = pct + '%';
    loaderBar.setAttribute('aria-valuenow', String(pct));
    loaderPercent.textContent = pctText;
    if (loaderBarText) loaderBarText.textContent = pctText;

    const busy = cachingAll || active.length > 0;
    loaderCard.classList.toggle('is-loading', busy);
    loaderCard.classList.toggle('is-complete', allDone && !busy);
    loaderCard.classList.toggle('is-error', hasError && !busy);
    loaderCard.classList.toggle('is-over-half', pct >= 50);

    const priorityPending = priorityResources();
    let hint;
    if (allDone) {
      hint = allCached
        ? '全部字库已缓存到本机，下次打开可直接使用'
        : cacheUsable
        ? '全部字库已加载完成，本次可正常使用（部分资源未能写入本机缓存）'
        : '全部字形已加载完成（当前环境不支持本机缓存）';
    } else if (priorityPending.length) {
      // 输入文字后，先把这段文字用到的字体/图集页排在后台自动缓存前面加载
      const pFonts = priorityPending.filter((r) => r.kind === 'font');
      const pAtlas = priorityPending.filter((r) => r.kind === 'atlas');
      const pendingPages = new Set(pAtlas.map((r) => r.key));
      const fonts = activeFonts();
      const chars = [];
      for (const ch of new Set(Array.from(state.text))) {
        if (!needsCoverage(ch)) continue;
        let needed = pFonts.length > 0;
        if (!needed) {
          for (const font of fonts) {
            if (font.kind !== 'atlas') continue;
            const cells = ATLAS_CELLS.get(font.id);
            if (!cells) continue;
            for (const cell of atlasCellList(font, ch)) {
              const pos = cells[cell];
              if (pos && pendingPages.has(`atlas:${font.id}:${pos.pageIndex}`)) {
                needed = true;
                break;
              }
            }
            if (needed) break;
          }
        }
        if (needed) chars.push(ch);
      }
      const charText = chars.length
        ? `：${chars.slice(0, 8).join('、')}${chars.length > 8 ? ` 等 ${chars.length} 字` : ''}`
        : '';
      const where = [];
      if (pFonts.length) where.push(...pFonts.map((r) => r.label));
      if (pAtlas.length) {
        if (pAtlas.length === 1) {
          where.push(pAtlas[0].label);
        } else {
          const styleName = pAtlas[0].label.split(' · ')[1] || '图集';
          where.push(`${styleName} ${pAtlas.length} 页图集`);
        }
      }
      let text = `正在优先加载当前文字${charText}${where.length ? `（${where.join('、')}）` : ''}… 已加载 ${formatMB(loaded)} / ${formatMB(total)}`;
      if (cachingAll) text += '；加载完当前文字后继续缓存其余字库';
      hint = text;
    } else if (cachingAll) {
      const atlasActive = active.filter((r) => r.kind === 'atlas');
      const fontActive = active.filter((r) => r.kind === 'font');
      let detail = '';
      if (atlasActive.length) {
        const first = atlasActive[0];
        const pageChars = orderCharsForText(first.chars || []);
        const charText = pageChars.length
          ? `：${pageChars.slice(0, 8).join('、')}${pageChars.length > 8 ? '…' : ''}`
          : '';
        const morePages = atlasActive.length > 1 ? ` 等 ${atlasActive.length} 页图集` : '';
        detail = `（${first.label}${charText}${morePages}）`;
      }
      if (fontActive.length) {
        const fontNames = fontActive.map((r) => r.label).join('、');
        detail += detail ? `，另加载 ${fontNames}` : `（${fontNames}）`;
      }
      hint = `正在缓存全部字库${detail}… 已加载 ${formatMB(loaded)} / ${formatMB(total)}`;
    } else if (active.length) {
      const atlasActive = active.filter((r) => r.kind === 'atlas');
      const fontActive = active.filter((r) => r.kind === 'font');
      const chars = [];
      const seenChars = new Set();
      for (const res of atlasActive) {
        for (const ch of res.chars || []) {
          if (!ch || seenChars.has(ch)) continue;
          seenChars.add(ch);
          chars.push(ch);
        }
      }
      const orderedChars = orderCharsForText(chars);
      let action;
      if (orderedChars.length) {
        const shown =
          orderedChars.slice(0, 8).join('、') +
          (orderedChars.length > 8 ? ` 等 ${orderedChars.length} 字` : '');
        const where =
          atlasActive.length === 1 ? `（${atlasActive[0].label}）` : `（行楷 ${atlasActive.length} 页图集）`;
        action = `正在下载：${shown}${where}…`;
        if (fontActive.length) {
          action += ` 另加载 ${fontActive.map((r) => r.label).join('、')}…`;
        }
      } else if (atlasActive.length) {
        action = `正在下载：${atlasActive[0].label}${atlasActive.length > 1 ? ` 等 ${atlasActive.length} 页图集` : ''}…`;
        if (fontActive.length) {
          action += ` 另加载 ${fontActive.map((r) => r.label).join('、')}…`;
        }
      } else {
        action = `正在下载：${fontActive.map((r) => r.label).join('、')}…`;
      }
      hint = `${action} 已加载 ${formatMB(loaded)} / ${formatMB(total)}`;
    } else if (hasError) {
      const names = failed.slice(0, 2).map((res) => {
        let name = res.label;
        if (res.kind === 'atlas' && res.chars && res.chars.length) {
          name = `${res.chars.slice(0, 4).join('、')}${res.chars.length > 4 ? ' 等' : ''}（${res.label}）`;
        }
        return res.error ? `${name}：${res.error}` : name;
      });
      hint = `加载失败：${names.join('；')}${failed.length > 2 ? ` 等 ${failed.length} 项` : ''}（已加载 ${formatMB(loaded)} / ${formatMB(total)}），可点右侧重试`;
    } else {
      hint = cacheUsable
        ? `按需加载 · 本机已加载 ${formatMB(loaded)} / ${formatMB(total)}`
        : `按需加载 · 当前环境不支持本机缓存（已加载 ${formatMB(loaded)} / ${formatMB(total)}）`;
    }
    loaderHint.textContent = hint;

    if (cacheAllBtn) {
      if (allDone) {
        cacheAllBtn.disabled = true;
        cacheAllBtn.textContent = allCached ? '已全部缓存 ✓' : '已全部加载 ✓';
      } else if (cachingAll && priorityPending.length) {
        cacheAllBtn.disabled = true;
        cacheAllBtn.textContent = '优先加载中…';
      } else if (cachingAll) {
        cacheAllBtn.disabled = true;
        cacheAllBtn.textContent = '正在缓存…';
      } else if (hasError) {
        cacheAllBtn.disabled = false;
        cacheAllBtn.textContent = '重试缓存全部';
      } else {
        cacheAllBtn.disabled = false;
        cacheAllBtn.textContent = cacheUsable ? '缓存全部到本机' : '加载全部字形';
      }
    }
  }

  async function initCache() {
    const cache = await cachePromise;
    if (!cache) {
      cacheUsable = false;
      updateLoaderUI();
      return;
    }
    cacheUsable = true;
    try {
      const requests = await cache.keys();
      const cached = new Map(); // pathname -> { req, size }
      for (const req of requests) {
        const hit = await cache.match(req);
        let size = null;
        if (hit) {
          const header = Number(hit.headers.get('content-length'));
          if (Number.isFinite(header) && header > 0) {
            size = header;
          } else {
            try {
              size = (await hit.clone().arrayBuffer()).byteLength;
            } catch (err) {
              size = null;
            }
          }
        }
        cached.set(new URL(req.url).pathname, { req, size });
      }
      for (const res of RESOURCE_STATE.values()) {
        const entry = cached.get(new URL(assetHref(res.url)).pathname);
        if (!entry) continue;
        // 缓存条目损坏或大小对不上时丢弃，避免一直拿着坏缓存当“已加载”
        if (res.bytes && entry.size !== null && entry.size !== res.bytes) {
          try {
            await cache.delete(entry.req);
          } catch (err) {
            // 忽略删除失败，后面会重新下载并覆盖
          }
          continue;
        }
        res.status = 'cached';
        res.loaded = res.bytes || entry.size || 0;
        res.fromCache = true;
      }
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((key) => key.startsWith('mozi-assets-') && key !== CACHE_NAME)
          .map((key) => caches.delete(key))
      );
    } catch (err) {
      console.warn('本机缓存不可用，改为普通加载', err);
      cacheUsable = false;
      cachePromise = null;
    }
    updateLoaderUI();
  }

  function describeFetchError(err) {
    if (!err) return '下载失败';
    if (err.httpStatus) return `HTTP ${err.httpStatus}`;
    const msg = String(err.message || err);
    if (/Failed to fetch|NetworkError|Load failed|network/i.test(msg)) return '网络请求失败';
    return msg;
  }

  async function fetchAssetBytes(res) {
    const st = RESOURCE_STATE.get(res.key);
    if (!st) throw new Error(`未知资源 ${res.key}`);
    if (st.promise) return st.promise;

    st.status = 'loading';
    st.loaded = 0;
    st.error = null;
    st.cacheError = false;
    updateLoaderUI();
    st.promise = (async () => {
      const href = assetHref(res.url);
      const cache = cachePromise ? await cachePromise : null;
      if (cache) {
        const hit = await cache.match(href);
        if (hit) {
          const buf = await hit.arrayBuffer();
          // 缓存里若是坏条目（大小对不上）就删掉重下
          if (res.bytes && buf.byteLength !== res.bytes) {
            try {
              await cache.delete(href);
            } catch (err) {
              // 删除失败就直接走网络覆盖
            }
          } else {
            st.status = 'cached';
            st.loaded = res.bytes || buf.byteLength;
            st.fromCache = true;
            updateLoaderUI();
            return buf;
          }
        }
      }

      // 网络偶发失败自动重试一次，重试时加查询参数绕过可能被缓存的错误响应
      let resp = null;
      let lastErr = null;
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const target =
            attempt === 0 ? href : `${href}${href.includes('?') ? '&' : '?'}retry=${Date.now()}`;
          const response = await fetch(target, { cache: 'no-store' });
          if (!response.ok) {
            const httpErr = new Error(`HTTP ${response.status}`);
            httpErr.httpStatus = response.status;
            throw httpErr;
          }
          resp = response;
          break;
        } catch (err) {
          lastErr = err;
          if (attempt === 0) await new Promise((resolve) => setTimeout(resolve, 300));
        }
      }
      if (!resp) throw lastErr || new Error('网络请求失败');

      let buffer;
      if (resp.body && resp.body.getReader) {
        const reader = resp.body.getReader();
        const chunks = [];
        let loaded = 0;
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          chunks.push(value);
          loaded += value.length;
          st.loaded = res.bytes ? Math.min(loaded, res.bytes) : loaded;
          updateLoaderUI();
        }
        const merged = new Uint8Array(loaded);
        let offset = 0;
        for (const chunk of chunks) {
          merged.set(chunk, offset);
          offset += chunk.length;
        }
        buffer = merged.buffer;
      } else {
        buffer = await resp.arrayBuffer();
        st.loaded = res.bytes || buffer.byteLength;
      }

      if (cache) {
        try {
          const type = resp.headers.get('content-type') || (res.kind === 'font' ? 'font/woff2' : 'image/webp');
          await cache.put(
            href,
            new Response(buffer, {
              status: 200,
              headers: { 'Content-Type': type, 'Content-Length': String(buffer.byteLength) },
            })
          );
          st.fromCache = true;
        } catch (err) {
          st.cacheError = true;
        }
      }
      st.status = 'done';
      st.loaded = res.bytes || buffer.byteLength;
      updateLoaderUI();
      return buffer;
    })();

    try {
      return await st.promise;
    } catch (err) {
      st.status = 'error';
      st.promise = null;
      st.loaded = 0;
      st.error = describeFetchError(err);
      updateLoaderUI();
      throw err;
    }
  }

  function loadAtlasDirect(res) {
    return new Promise((resolve, reject) => {
      const url = assetHref(res.url);
      const img = new Image();
      img.onload = () => resolve(url);
      img.onerror = () => reject(new Error('图集图片无法加载'));
      img.src = url;
    });
  }

  function ensureAtlasUrl(fontId, pageIndex, chars = []) {
    const key = `atlas:${fontId}:${pageIndex}`;
    const res = atlasResource(fontId, pageIndex);
    if (!res) return Promise.reject(new Error(`未知图集页 ${fontId}#${pageIndex}`));
    const st = RESOURCE_STATE.get(res.key);

    // 把触发本次下载的字记到资源状态里，进度条便能显示「正在下载：永、和…」
    let charsChanged = false;
    for (const ch of chars) {
      if (ch && !st.chars.includes(ch)) {
        st.chars.push(ch);
        charsChanged = true;
      }
    }
    if (atlasObjectUrls.has(key)) return Promise.resolve(atlasObjectUrls.get(key));
    if (atlasUrlPromises.has(key)) {
      if (charsChanged && st.status === 'loading') updateLoaderUI();
      return atlasUrlPromises.get(key);
    }

    let promise;
    if (CACHE_API) {
      promise = fetchAssetBytes(res)
        .then((buffer) => {
          const blob = new Blob([buffer], { type: 'image/webp' });
          const url = URL.createObjectURL(blob);
          atlasObjectUrls.set(key, url);
          return url;
        })
        .catch((err) => {
          // 有些网络/浏览器会拦截 fetch 或 Cache 写入，但 <img> 仍能正常显示
          console.warn('图集按字节加载失败，尝试直连图片地址', res.key, err);
          return loadAtlasDirect(res)
            .then((url) => {
              if (st) {
                st.status = 'done';
                st.loaded = res.bytes || st.loaded;
                st.promise = null;
                st.error = null;
                st.cacheError = true;
                updateLoaderUI();
              }
              atlasObjectUrls.set(key, url);
              return url;
            })
            .catch((directErr) => {
              if (st) {
                st.status = 'error';
                st.loaded = 0;
                st.promise = null;
                st.error = '图集下载失败（网络请求与直连均失败）';
                updateLoaderUI();
              }
              throw directErr;
            });
        });
    } else {
      // file:// 等不支持 Cache Storage 的环境：用 Image 预加载原始文件，直接作为背景地址
      if (!st.promise) {
        st.status = 'loading';
        st.loaded = 0;
        st.error = null;
        updateLoaderUI();
        st.promise = loadAtlasDirect(res)
          .then((url) => {
            st.status = 'done';
            st.loaded = res.bytes;
            updateLoaderUI();
            atlasObjectUrls.set(key, url);
            return url;
          })
          .catch((err) => {
            st.status = 'error';
            st.loaded = 0;
            st.promise = null;
            st.error = '图集图片无法加载';
            updateLoaderUI();
            throw err;
          });
      }
      promise = st.promise;
    }
    atlasUrlPromises.set(key, promise);
    promise.catch(() => atlasUrlPromises.delete(key));
    return promise;
  }

  function fontFormatCSS(font) {
    return font.format === 'woff2'
      ? 'woff2'
      : font.format === 'otf'
      ? 'opentype'
      : font.format === 'ttf'
      ? 'truetype'
      : 'woff';
  }

  function injectFontFaceStyle(font, src) {
    const styleId = `fontface-${font.id}`;
    let style = document.getElementById(styleId);
    if (!style) {
      style = document.createElement('style');
      style.id = styleId;
      document.head.appendChild(style);
    }
    style.textContent = `@font-face{font-family:"${font.cssFamily}";src:${src};font-display:block;}`;
  }

  // 直连字体地址：不经过 fetch/ArrayBuffer，兼容 file:// 与部分内置浏览器
  async function loadFontDirect(font) {
    const url = assetHref(font.file);
    const format = fontFormatCSS(font);
    if (typeof FontFace === 'function') {
      try {
        const face = new FontFace(font.cssFamily, `url("${url}") format("${format}")`);
        await face.load();
        document.fonts.add(face);
        return;
      } catch (err) {
        // 某些浏览器不支持用 URL 构造 FontFace，继续尝试 CSS @font-face
      }
    }
    injectFontFaceStyle(font, `url("${url}") format("${format}")`);
    await document.fonts.load(`1em "${font.cssFamily}"`, '永和九年');
  }

  // 用已下载/缓存的字节注册字体：依次尝试 ArrayBuffer → Blob URL → CSS @font-face
  async function loadFontFromBuffer(font, buffer) {
    const errors = [];
    if (typeof FontFace === 'function') {
      try {
        const face = new FontFace(font.cssFamily, buffer);
        await face.load();
        document.fonts.add(face);
        return;
      } catch (err) {
        errors.push(err);
      }
    }
    let blobUrl = null;
    try {
      blobUrl = URL.createObjectURL(
        new Blob([buffer], { type: font.format === 'woff2' ? 'font/woff2' : 'application/octet-stream' })
      );
      if (typeof FontFace === 'function') {
        try {
          const face = new FontFace(font.cssFamily, `url("${blobUrl}")`);
          await face.load();
          document.fonts.add(face);
          return;
        } catch (err) {
          errors.push(err);
        }
      }
      // 部分内置浏览器不支持 FontFace(ArrayBuffer)，但支持 @font-face；保留 blob URL 不 revoke
      injectFontFaceStyle(font, `url("${blobUrl}") format("${fontFormatCSS(font)}")`);
      await document.fonts.load(`1em "${font.cssFamily}"`, '永和九年');
      return;
    } catch (err) {
      errors.push(err);
    }
    throw new Error(errors.map((e) => e.message || String(e)).join('；') || '字体解析失败');
  }

  async function loadVectorFont(font) {
    const res = RESOURCE_BY_KEY.get(`font:${font.id}`);
    if (!res) throw new Error(`缺少字体资源描述 ${font.id}`);
    const st = RESOURCE_STATE.get(res.key);
    if (CACHE_API) {
      let buffer = null;
      try {
        buffer = await fetchAssetBytes(res);
      } catch (err) {
        console.warn(`字体 ${font.id} 下载失败，尝试直连字体地址`, err);
      }
      if (buffer) {
        try {
          await loadFontFromBuffer(font, buffer);
          return;
        } catch (parseErr) {
          console.warn(`字体 ${font.id} 字节解析失败，尝试直连字体地址`, parseErr);
          try {
            await loadFontDirect(font);
            return;
          } catch (directErr) {
            if (st) {
              st.status = 'error';
              st.error = '字体无法在当前浏览器解析，请更新浏览器或继续使用系统楷体';
              updateLoaderUI();
            }
            throw directErr;
          }
        }
      }
      try {
        await loadFontDirect(font);
      } catch (directErr) {
        if (st) {
          st.status = 'error';
          st.loaded = 0;
          st.promise = null;
          st.error = '字体下载失败，请检查网络或浏览器是否拦截字体文件';
          updateLoaderUI();
        }
        throw directErr;
      }
      if (st) {
        st.status = 'done';
        st.loaded = res.bytes || st.loaded;
        st.promise = null;
        st.error = null;
        st.cacheError = true;
        updateLoaderUI();
      }
      return;
    }
    await loadFontDirect(font);
    if (st) {
      st.status = 'done';
      st.loaded = res.bytes;
      st.error = null;
      updateLoaderUI();
    }
  }

  function ensureFontReady(font) {
    if (font._ready || font._failed || font._promise) return;
    font._promise = loadVectorFont(font)
      .then(() => {
        font._ready = true;
        font._error = null;
      })
      .catch((err) => {
        console.warn(`字体 ${font.id} 加载失败，将使用系统楷体回退`, err);
        font._failed = true;
        font._error = err && err.message ? err.message : String(err);
      })
      .finally(() => {
        font._promise = null;
        queueMicrotask(() => renderAll(false));
      });
  }

  async function cacheAllResources() {
    if (cachingAll) return;
    cachingAll = true;
    updateLoaderUI();
    const queue = Array.from(RESOURCE_STATE.values()).filter((res) => {
      if (res.status === 'error') return true;
      if (res.kind === 'font') {
        const font = FONTS.find((f) => f.id === res.fontId);
        if (font && !font._ready) return true;
      }
      return res.status !== 'cached' && res.status !== 'done';
    });
    const worker = async () => {
      while (queue.length) {
        // 当前输入文字所需资源优先：后台自动缓存先暂停，等优先资源加载完再继续
        if (priorityResources().length) {
          await new Promise((resolve) => setTimeout(resolve, 80));
          continue;
        }
        const res = queue.shift();
        if (!res) break;
        if (res.kind === 'font') {
          const font = FONTS.find((f) => f.id === res.fontId);
          if (font && font._ready) continue;
        } else if (res.status === 'done' || res.status === 'cached') {
          continue;
        }
        if (res.status === 'loading' && res.promise) {
          try {
            await res.promise;
          } catch (err) {
            // 错误已记录在资源状态里，这里继续处理下一项
          }
          continue;
        }
        try {
          if (res.kind === 'font') {
            const font = FONTS.find((f) => f.id === res.fontId);
            if (font) {
              if (!font._ready) {
                font._failed = false;
                font._error = null;
                try {
                  await loadVectorFont(font);
                  font._ready = true;
                } catch (err) {
                  font._failed = true;
                  font._error = err && err.message ? err.message : String(err);
                  console.warn('缓存字体失败', err);
                }
              }
            } else {
              await fetchAssetBytes(res);
            }
          } else {
            await ensureAtlasUrl(res.fontId, res.pageIndex, atlasPageChars(res.fontId, res.pageIndex));
          }
        } catch (err) {
          console.warn('缓存资源失败', res.key, err);
        }
      }
    };
    try {
      // 后台普通缓存用 2 个并发，给输入文字触发的优先加载留出连接与带宽
      await Promise.all([worker(), worker()]);
    } finally {
      cachingAll = false;
      updateLoaderUI();
      renderAll(false);
    }
  }

  // 默认自动把全部字库缓存到本机：页面打开、扫描完已有缓存后立即开始
  let autoCacheScheduled = false;

  function scheduleAutoCache() {
    if (autoCacheScheduled) return;
    autoCacheScheduled = true;
    if (!cacheUsable || cachingAll) return;
    let allDone = true;
    for (const res of RESOURCE_STATE.values()) {
      if (res.status !== 'cached' && res.status !== 'done') {
        allDone = false;
        break;
      }
    }
    if (allDone) {
      updateLoaderUI();
      return;
    }
    cacheAllResources();
  }

  function hydrateStatic() {
    const total = ENTRIES.length;
    const kaiCount = KAI_FONT ? KAI_FONT.count : 0;
    const xingkaiCount = XINGKAI_FONT ? XINGKAI_FONT.count : 0;
    const setText = (sel, value) => {
      const el = $(sel);
      if (el) el.textContent = value;
    };
    setText('#statFonts', formatNumber(FONTS.length));
    setText('#statChars', formatNumber(total));
    setText('#statKai', formatNumber(kaiCount));
    setText('#statXingkai', formatNumber(xingkaiCount));
    setText('#aboutKai', formatNumber(kaiCount));
    setText('#aboutXingkai', formatNumber(xingkaiCount));
    setText(
      '#footerMeta',
      `楷书 ${formatNumber(kaiCount)} 字 · 行楷 ${formatNumber(xingkaiCount)} 字 · 共 ${formatNumber(total)} 字 · 笔画数据来自 Unicode Unihan`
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
  function renderStageIdle() {
    stage.innerHTML = `
      <div class="paper-card empty-state stage-idle">
        <span class="empty-seal" aria-hidden="true">字</span>
        <h3>字库总览会在滚动到这里时加载</h3>
        <p>为了省流量，首屏只读取字库目录；田英章楷书字体与荆霄鹏行楷图集都会按需加载。</p>
      </div>`;
  }

  function renderStageLoading(fonts) {
    const pending = fonts.filter((f) => f.kind === 'font' && !f._ready && !f._failed);
    const labels = pending.map((f) => `${f.writer} · ${f.style}`).join('、') || '字库';
    const bytes = pending.reduce((sum, f) => sum + (f.bytes || 0), 0);
    stage.innerHTML = `
      <div class="paper-card stage-loading" role="status" aria-live="polite">
        <div class="stage-loading-title"><span class="loading-ring" aria-hidden="true"></span>正在加载 ${esc(labels)}…</div>
        <p>${bytes ? `首次打开需要下载约 ${formatMB(bytes)} 的字体文件；` : ''}加载完成后才会显示字形，不会用黑体代替。</p>
        <div class="stage-loading-lines" aria-hidden="true"><span></span><span></span><span></span></div>
      </div>`;
  }

  function renderAll(animate = false, options = {}) {
    const mode = state.text.trim() ? 'preview' : 'browse';
    state.mode = mode;

    if (animate) {
      stage.classList.remove('is-switching');
      // 触发重排以重启动画
      void stage.offsetWidth;
      stage.classList.add('is-switching');
    }

    updateInputMeta();
    renderFilterBar();

    stage.style.setProperty('--preview-size', state.previewSize + 'px');

    if (mode === 'browse') clearPriorityResources();

    // 首屏/手机端：字库总览进入视口附近后才激活；输入文字则立即进入预览
    if (mode === 'preview' || options.fromInput) state.stageActivated = true;
    if (mode === 'browse' && !state.stageActivated) {
      renderStageIdle();
      return;
    }

    // 输入文字时把当前文字所需字体/图集页标记为优先，后台缓存先让路
    const fonts = activeFonts();
    if (mode === 'preview') setPriorityForText(fonts, Array.from(state.text));
    updateLoaderUI();

    // 矢量字体按需加载：未就绪时先显示加载占位，字体失败才回退系统楷体
    const pendingFonts = fonts.filter((f) => f.kind === 'font' && !f._ready && !f._failed);
    if (pendingFonts.length) {
      pendingFonts.forEach((font) => ensureFontReady(font));
      renderStageLoading(fonts);
      return;
    }

    if (mode === 'preview') {
      renderPreview();
    } else {
      renderBrowse();
    }
  }

  /* ------------------------------------------------------------------------
     字帖预览
     ------------------------------------------------------------------------ */
  function atlasGlyphHtml(font, cell, { className = 'glyph glyph-atlas', aria = null, lazy = false, char = '' } = {}) {
    const cells = ATLAS_CELLS.get(font.id);
    const pos = cells ? cells[cell] : null;
    if (!pos) return '';
    const label = aria ? ` role="img" aria-label="${esc(aria)}"` : ' aria-hidden="true"';
    const charAttr = char ? ` data-atlas-char="${esc(char)}"` : '';
    return `<span class="${className}" style="--bx:${pos.bx};--by:${pos.by};--bw:${pos.bw};--bh:${pos.bh}" data-atlas-font="${esc(font.id)}" data-atlas-page="${pos.pageIndex}" data-atlas-cell="${cell}"${charAttr}${lazy ? ' data-atlas-lazy="1"' : ''}${label}></span>`;
  }

  // 矢量字体加载前/失败时的回退顺序：系统楷体优先，绝不再落到默认黑体
  function fontStack(font) {
    return `'${esc(font.cssFamily)}','Kaiti SC','STKaiti','KaiTi','楷体','Songti SC','STSong','SimSun',serif`;
  }

  function fontGlyphHtml(font, ch, className = 'glyph glyph-font') {
    return `<span class="${className}${font._failed ? ' is-font-fallback' : ''}" style="font-family:${fontStack(font)}">${esc(ch)}</span>`;
  }

  // 把尚未加载的图集字形按「图集页」去重加载，拿到本机缓存地址后填到对应格子上
  function hydrateAtlasGlyphs(root, { includeLazy = false } = {}) {
    if (!root) return;
    const selector =
      '[data-atlas-font]:not([data-atlas-ready]):not(.is-atlas-error)' +
      (includeLazy ? '' : ':not([data-atlas-lazy])');
    const groups = new Map();
    root.querySelectorAll(selector).forEach((el) => {
      if (el.dataset.atlasLoading === '1') return;
      const key = `${el.dataset.atlasFont}|${el.dataset.atlasPage}`;
      if (!groups.has(key)) {
        groups.set(key, {
          fontId: el.dataset.atlasFont,
          pageIndex: Number(el.dataset.atlasPage),
          els: [],
          chars: [],
        });
      }
      const group = groups.get(key);
      group.els.push(el);
      const ch = el.dataset.atlasChar;
      if (ch && !group.chars.includes(ch)) group.chars.push(ch);
    });
    for (const group of groups.values()) {
      group.els.forEach((el) => {
        el.dataset.atlasLoading = '1';
      });
      ensureAtlasUrl(group.fontId, group.pageIndex, group.chars)
        .then((url) => {
          group.els.forEach((el) => {
            el.style.backgroundImage = `url("${url}")`;
            el.dataset.atlasReady = '1';
            el.classList.add('is-atlas-ready');
            delete el.dataset.atlasLoading;
          });
        })
        .catch((err) => {
          console.warn('图集页加载失败', group.fontId, group.pageIndex, err);
          group.els.forEach((el) => {
            el.classList.add('is-atlas-error');
            el.title = '字形加载失败，请检查网络后重试';
            delete el.dataset.atlasLoading;
          });
        });
    }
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
            ? atlasGlyphHtml(font, atlasCellList(font, ch)[0], { aria: ch, char: ch })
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
    const kindChip = font.kind === 'font' ? '矢量字体 · 可任意放大' : '字形图集 · 按需加载';
    const fallbackChip = font._failed
      ? `<span class="meta-chip is-partial" title="${esc(font._error || '请检查网络后点击上方重试')}">字体加载失败 · 已用系统楷体代替</span>`
      : '';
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
            ${fallbackChip}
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
    hydrateAtlasGlyphs(stage);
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
            char: item.ch,
          })
        : fontGlyphHtml(primary, item.ch, 'card-glyph is-font');
    const altHtml = alt
      ? atlasGlyphHtml(alt, atlasCellList(alt, item.ch)[0], {
          className: 'card-glyph is-atlas is-alt',
          aria: null,
          lazy: true,
          char: item.ch,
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
      // 悬停/聚焦时才加载卡片背后的行楷写法，不提前下载未用到的图集页
      groups.addEventListener('pointerover', (event) => {
        const card = event.target.closest('.char-card');
        if (card) hydrateAtlasGlyphs(card, { includeLazy: true });
      });
      groups.addEventListener('focusin', (event) => {
        const card = event.target.closest('.char-card');
        if (card) hydrateAtlasGlyphs(card, { includeLazy: true });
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
    // 只加载当前批次里作为主字形展示的图集页；悬停用的 alt 字形保持懒加载
    hydrateAtlasGlyphs(groupsEl);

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

  function setupStageObserver() {
    if (!('IntersectionObserver' in window)) {
      state.stageActivated = true;
      renderAll(false);
      return;
    }
    stageObserver = new IntersectionObserver(
      (entries) => {
        if (!entries.some((e) => e.isIntersecting)) return;
        if (stageObserver) stageObserver.disconnect();
        if (state.stageActivated) return;
        state.stageActivated = true;
        renderAll(false);
      },
      { rootMargin: '-120px 0px -8% 0px' }
    );
    stageObserver.observe(stage);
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
            : atlasGlyphHtml(f, tile.cell, { className: 'style-glyph is-atlas', aria: ch, char: ch });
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
    hydrateAtlasGlyphs(dialogTiles);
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

    if (cacheAllBtn) {
      cacheAllBtn.addEventListener('click', () => {
        cacheAllResources();
      });
    }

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

    // 跳转到「字库说明」：瞬间定位；若总览还没激活，先暂停观察器，避免跳到说明时顺手把总览激活
    document.querySelectorAll('a[href="#about"]').forEach((link) => {
      link.addEventListener('click', (event) => {
        event.preventDefault();
        const about = $('#about');
        if (!about) return;
        const wasIdleBrowse = state.mode === 'browse' && !state.stageActivated;
        if (wasIdleBrowse && stageObserver) stageObserver.disconnect();
        // 用 instant 覆盖 CSS 的 scroll-behavior: smooth，避免滚动途中经过总览而误触发懒加载
        const top = about.getBoundingClientRect().top + window.scrollY - 10;
        window.scrollTo({ top: Math.max(0, top), behavior: 'instant' });
        if (wasIdleBrowse && stageObserver) {
          // 回到上方、字库总览重新进入视口时再激活；在说明区域停留时不会触发
          setTimeout(() => {
            if (!state.stageActivated && state.mode === 'browse' && stageObserver) {
              stageObserver.observe(stage);
            }
          }, 160);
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
    hydrateStatic();
    renderSamples();
    renderFilterBar();
    bindEvents();
    setupLoadObserver();
    autoGrow();
    updateInputMeta();
    updateLoaderUI();
    initCache().then(scheduleAutoCache);
    renderStageIdle();
    setupStageObserver();
  }

  init();
})();
