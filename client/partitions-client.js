// Obsidian Prism - Project Partitions Channel (vendor/project-partitions/partitions-client.js)
// Opt-in 3-level project partitioning in Antigravity sidebar (Partition -> Project -> Conversations).
(function (root) {
  'use strict';
  const G = root || (typeof globalThis !== 'undefined' ? globalThis : typeof window !== 'undefined' ? window : null);
  if (!G) return;

  const UI =
    G.__agPrismProjectPartitionsUi ||
    (typeof window !== 'undefined' && window.__agPrismProjectPartitionsUi) ||
    (typeof require === 'function' ? require('./partitions-ui.js') : null);
  const HOST =
    G.__agPrismProjectPartitionsHost ||
    (typeof window !== 'undefined' && window.__agPrismProjectPartitionsHost) ||
    (typeof require === 'function' ? require('./partitions-host.js') : null);
  if (!UI || !HOST) return;

  const {
    STORAGE_KEY, STYLE_ID, HIDE_STYLE_ID, ROOT_ATTR, MAX_VISIBLE_CONVS,
    PARTITIONS_CSS, I18N, safe, fmt, cssEsc, resolveLang, markOwned, el,
    makeIcon, makeIconBtn, formatRelativeTime, positionPopup, buildPopupMenu, openNameDialog,
    compactZhTitle, needsTitleTranslation, buildConvRow, buildProjectBranch,
  } = UI;
  const TITLE_CACHE_KEY = 'ag-prism:title-zh-cache.v1';
  const { normalizeUriKey, parseTsMs, normalizePartitionsState, buildPartitionsRenderSig, createHostBridge } = HOST;
  const makeId = () => 'part-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7);
  const hasOwn = Object.prototype.hasOwnProperty;
  const FORBIDDEN_MAP_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
  const normKey = (k) => {
    const s = typeof k === 'string' ? k.trim().slice(0, 128) : '';
    return s && !FORBIDDEN_MAP_KEYS.has(s) ? s : '';
  };

  function createProjectPartitionsController(opts = {}) {
    const win = opts.root || opts.win || G.window || G;
    const doc = opts.doc || win?.document || G.document || null;
    const ls = opts.storage || safe(() => win?.localStorage || G.localStorage) || null;
    let cfgLang = opts.config?.language && opts.config.language !== 'auto' ? opts.config.language : '';
    const getLangFn = typeof opts.getLang === 'function'
      ? opts.getLang
      : () => cfgLang || doc?.documentElement?.getAttribute?.('data-ag-cs-lang') || safe(() => win?.__agPrism?.getState?.()?.cfg?.language) || doc?.documentElement?.lang || 'en';

    let enabled = opts.enabled !== false && opts.mode !== 'off' && opts.config?.projectPartitions !== 'off';
    let destroyed = false;
    let state = {
      version: 1,
      partitions: [],
      projectToPartition: Object.create(null),
      expandedProjects: Object.create(null),
      convAliases: Object.create(null),
      convToProject: Object.create(null),
      pinnedConvs: Object.create(null),
    };
    const getPartId = (pid) => {
      const k = normKey(pid);
      return k && hasOwn.call(state.projectToPartition, k) ? state.projectToPartition[k] : '';
    };
    const isProjExpanded = (pid) => {
      const k = normKey(pid);
      return Boolean(k && hasOwn.call(state.expandedProjects, k) && state.expandedProjects[k]);
    };
    const showAllConvsFor = new Set();
    const knownProjectIds = new Set();
    const host = createHostBridge({ win, doc, hostStore: opts.hostStore || null, hostServices: opts.hostServices || null, hostRouter: opts.hostRouter || null, onHostChange: () => scheduleRender() });

    let bodyMo = null, domBusUnsub = null, observedListEl = null, renderRaf = 0, pollTimer = 0, toastEl = null, toastTimer = 0;
    let lastProjMenuTrigger = null, activeNativeMenu = null, activeSubmenu = null, activeFloatingMenu = null, activeDialog = null, submenuCloseTimer = 0;
    let diskLoadTimer = 0, diskLoadAttempts = 0, diskHydrated = false;
    let lastRenderSig = '', lastHideSig = '';
    let standaloneExpanded = false;
    let didAutoExpand = false;
    let searchQuery = '';
    let onlyActiveFilter = false;
    let dragProjectId = '';
    let dragConvId = '';
    let prevActiveRunSet = new Set();
    const localUnreadSet = new Set();
    let treeBodyEl = null;
    let searchInputEl = null;
    let filterBtnEl = null;
    const titleZhCache = new Map();
    const pendingTitleSet = new Set();
    const cleanups = [];
    const PERSIST_BINDING = opts.persistBinding || '__agPrismPartitionsCall';
    const curLang = () => resolveLang(getLangFn());
    const L = () => I18N[curLang()] || I18N.en;

    function loadTitleCache() {
      const raw = ls ? safe(() => JSON.parse(ls.getItem(TITLE_CACHE_KEY) || '')) : null;
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
      for (const [k, v] of Object.entries(raw)) {
        if (k && v && typeof v.zh === 'string' && v.zh) titleZhCache.set(k, v);
      }
    }

    function saveTitleCache() {
      if (!ls) return;
      const obj = Object.create(null);
      let count = 0;
      const entries = Array.from(titleZhCache.entries());
      const start = Math.max(0, entries.length - 450);
      for (let i = start; i < entries.length; i++) {
        obj[entries[i][0]] = entries[i][1];
        count++;
      }
      if (count > 0) safe(() => ls.setItem(TITLE_CACHE_KEY, JSON.stringify(obj)));
    }

    function resolveDisplayTitle(rawTitle, cascadeId = '') {
      const orig = String(rawTitle || '').trim();
      const cid = normKey(cascadeId);
      if (cid && state.convAliases && hasOwn.call(state.convAliases, cid) && state.convAliases[cid]) {
        const alias = state.convAliases[cid];
        return { display: alias, tooltip: orig ? `${alias}\n(${orig})` : alias };
      }
      if (!orig) return { display: '', tooltip: '' };
      const cached = titleZhCache.get(orig);
      if (cached && cached.zh) {
        const tooltip = cached.fullZh && cached.fullZh !== orig ? `${cached.fullZh}\n(${orig})` : orig;
        return { display: cached.zh, tooltip };
      }
      return { display: compactZhTitle(orig) || orig, tooltip: orig };
    }

    function queueMissingTitleTranslations(convsList) {
      if (destroyed || !enabled || !Array.isArray(convsList) || convsList.length === 0) return;
      const batch = [];
      for (let i = 0; i < convsList.length && batch.length < 30; i++) {
        const t = String(convsList[i]?.title || '').trim();
        if (!t || titleZhCache.has(t) || pendingTitleSet.has(t)) continue;
        if (!needsTitleTranslation(t)) continue;
        pendingTitleSet.add(t);
        batch.push(t);
      }
      if (batch.length > 0) {
        callPersistBinding({ action: 'translate-titles', titles: batch, lang: curLang() });
      }
    }

    function applyTranslatedTitles(map) {
      if (destroyed || !map || typeof map !== 'object') return;
      let changed = false;
      for (const [orig, rec] of Object.entries(map)) {
        pendingTitleSet.delete(orig);
        if (!orig || !rec || typeof rec.zh !== 'string' || !rec.zh) continue;
        const prev = titleZhCache.get(orig);
        if (!prev || prev.zh !== rec.zh || prev.fullZh !== rec.fullZh) {
          titleZhCache.set(orig, { zh: rec.zh, fullZh: String(rec.fullZh || rec.zh) });
          changed = true;
        }
      }
      if (changed) {
        saveTitleCache();
        scheduleRender(true);
      }
    }

    function ensureStyleSheet() {
      if (!doc || destroyed || !enabled) return;
      const head = doc.head || doc.documentElement;
      if (!head) return;
      if (!doc.getElementById?.(STYLE_ID)) {
        const s = markOwned(el(doc, 'style', null, PARTITIONS_CSS));
        s.id = STYLE_ID;
        head.appendChild(s);
      }
      if (doc.documentElement?.getAttribute?.(ROOT_ATTR) !== '1') {
        doc.documentElement?.setAttribute?.(ROOT_ATTR, '1');
      }
    }

    function syncHideStyleSheet(shouldHideNative = false) {
      if (!doc) return;
      const head = doc.head || doc.documentElement;
      if (!head) return;
      const hideOn = Boolean(enabled && shouldHideNative);
      const hideSig = hideOn ? 'hide-native-all' : 'off';
      let styleEl = doc.getElementById?.(HIDE_STYLE_ID);
      if (hideSig === lastHideSig && ((!hideOn && !styleEl) || (hideOn && styleEl?.isConnected))) {
        return;
      }
      lastHideSig = hideSig;
      if (!hideOn) {
        if (styleEl) safe(() => styleEl.remove());
        return;
      }
      const cssText =
        '[data-testid="conversation-list-sidebar"]{position:fixed!important;left:-9999px!important;top:0!important;width:1px!important;height:1px!important;min-height:0!important;max-height:1px!important;padding:0!important;margin:0!important;overflow:hidden!important;opacity:0!important;pointer-events:none!important;visibility:hidden!important;z-index:-1!important;}' +
        '[data-testid="conversation-list-sidebar"] *{pointer-events:none!important;}';
      if (!styleEl) {
        styleEl = markOwned(el(doc, 'style'));
        styleEl.id = HIDE_STYLE_ID;
        head.appendChild(styleEl);
      }
      if (styleEl.textContent !== cssText) styleEl.textContent = cssText;
    }

    const normalizeState = normalizePartitionsState;

    function loadState() {
      const parsed = ls ? safe(() => JSON.parse(ls.getItem(STORAGE_KEY) || '')) : null;
      return normalizeState(parsed);
    }

    function callPersistBinding(payloadObj) {
      const fn = win?.[PERSIST_BINDING] || G?.[PERSIST_BINDING];
      if (typeof fn !== 'function') return false;
      safe(() => fn(JSON.stringify(payloadObj)));
      return true;
    }

    const persistToDisk = () => callPersistBinding({ action: 'save', data: state });

    function requestDiskLoad() {
      if (destroyed) return;
      if (callPersistBinding({ action: 'load' })) {
        if (diskLoadTimer) { clearTimeout(diskLoadTimer); diskLoadTimer = 0; }
        return;
      }
      if (!diskHydrated && diskLoadAttempts < 8) {
        diskLoadAttempts += 1;
        if (diskLoadTimer) clearTimeout(diskLoadTimer);
        diskLoadTimer = setTimeout(() => {
          diskLoadTimer = 0;
          if (!destroyed && !diskHydrated) requestDiskLoad();
        }, 450);
        if (diskLoadTimer && typeof diskLoadTimer.unref === 'function') diskLoadTimer.unref();
      }
    }

    function applyPersistedState(rawData, exists = true) {
      if (destroyed) return;
      diskHydrated = true;
      if (diskLoadTimer) { clearTimeout(diskLoadTimer); diskLoadTimer = 0; }
      if (exists) {
        const next = normalizeState(rawData);
        const same = JSON.stringify(next) === JSON.stringify(state);
        state = next;
        if (ls) safe(() => ls.setItem(STORAGE_KEY, JSON.stringify(state)));
        if (!same || !doc?.querySelector?.('.ag-prism-partitions-root')) scheduleRender(true);
      } else if (state.partitions.length > 0) {
        persistToDisk();
      }
    }

    const saveState = () => {
      if (ls) safe(() => ls.setItem(STORAGE_KEY, JSON.stringify(state)));
      persistToDisk();
    };

    function showToast(msg) {
      if (destroyed || !doc?.body || !msg) return;
      if (toastTimer) { clearTimeout(toastTimer); toastTimer = 0; }
      safe(() => toastEl?.remove());
      const node = markOwned(el(doc, 'div', 'ag-cs-ctx-toast ag-prism-part-toast', msg, { role: 'status' }));
      doc.body.appendChild(node);
      toastEl = node;
      toastTimer = setTimeout(() => {
        toastTimer = 0;
        if (toastEl === node) { safe(() => node.remove()); toastEl = null; }
      }, 2200);
    }

    function copyProjectName(project) {
      const name = String(project?.name || '').trim();
      if (!name) return;
      const cbs = host.getNativeProjectCallbacks(project.id);
      if (cbs?.onCopyClick) { safe(() => cbs.onCopyClick()); return; }
      if (win?.navigator?.clipboard?.writeText) win.navigator.clipboard.writeText(name).catch(() => {});
      showToast(L().copied);
    }

    const commitState = (immediate = true, toast = '') => {
      saveState();
      scheduleRender(immediate);
      if (toast) showToast(toast);
    };

    function createPartition(rawName, assignProjectId = null) {
      const name = String(rawName || '').trim().slice(0, 60);
      if (!name) return { ok: false, error: L().emptyName };
      if (state.partitions.some((p) => p.name.toLowerCase() === name.toLowerCase())) return { ok: false, error: L().duplicateName };
      const part = { id: makeId(), name, collapsed: false };
      state.partitions.push(part);
      const assignKey = normKey(assignProjectId);
      if (assignKey) state.projectToPartition[assignKey] = part.id;
      commitState(true, assignKey ? fmt(L().movedTo, name) : fmt(L().createdToast, name));
      return { ok: true, partition: part };
    }

    function renamePartition(partId, rawName) {
      const name = String(rawName || '').trim().slice(0, 60);
      if (!name) return { ok: false, error: L().emptyName };
      const part = state.partitions.find((p) => p.id === partId);
      if (!part) return { ok: false, error: 'not-found' };
      if (state.partitions.some((p) => p.id !== partId && p.name.toLowerCase() === name.toLowerCase())) return { ok: false, error: L().duplicateName };
      part.name = name;
      commitState(true, fmt(L().renamedToast, name));
      return { ok: true };
    }

    function deletePartition(partId) {
      const idx = state.partitions.findIndex((p) => p.id === partId);
      if (idx < 0) return;
      state.partitions.splice(idx, 1);
      for (const projId of Object.keys(state.projectToPartition)) {
        if (hasOwn.call(state.projectToPartition, projId) && state.projectToPartition[projId] === partId) {
          delete state.projectToPartition[projId];
        }
      }
      commitState(true, L().deletedToast);
    }

    function movePartition(partId, delta) {
      const idx = state.partitions.findIndex((p) => p.id === partId);
      const next = idx + delta;
      if (idx < 0 || next < 0 || next >= state.partitions.length) return;
      const [item] = state.partitions.splice(idx, 1);
      state.partitions.splice(next, 0, item);
      commitState(true);
    }

    function assignProjectToPartition(projectId, partId) {
      const pid = normKey(projectId);
      if (!pid) return;
      if (!partId) {
        if (hasOwn.call(state.projectToPartition, pid) && state.projectToPartition[pid]) {
          delete state.projectToPartition[pid];
          commitState(true, L().removedToast);
        }
        return;
      }
      const part = state.partitions.find((p) => p.id === partId);
      if (!part) return;
      const nativeHdr = doc?.querySelector?.(`[data-sidebar-section-drop-id="${cssEsc(pid)}"] [data-testid="project-header"]`);
      if (nativeHdr?.getAttribute?.('aria-expanded') === 'true') state.expandedProjects[pid] = true;
      state.projectToPartition[pid] = partId;
      part.collapsed = false;
      commitState(true, fmt(L().movedTo, part.name));
    }

    function togglePartitionCollapsed(partId) {
      const part = state.partitions.find((p) => p.id === partId);
      if (!part) return;
      part.collapsed = !part.collapsed;
      commitState(false);
    }

    function toggleProjectExpanded(projectId, force) {
      const pid = normKey(projectId);
      if (!pid) return;
      const next = typeof force === 'boolean' ? force : !isProjExpanded(pid);
      if (next) state.expandedProjects[pid] = true;
      else delete state.expandedProjects[pid];
      commitState(false);
    }

    const cancelCloseSubmenu = () => { if (submenuCloseTimer) { clearTimeout(submenuCloseTimer); submenuCloseTimer = 0; } };
    function closeSubmenu() {
      cancelCloseSubmenu();
      if (activeSubmenu) { safe(() => activeSubmenu.remove()); activeSubmenu = null; }
      activeNativeMenu?.querySelector?.('.ag-prism-part-menu-item[data-highlighted="1"]')?.removeAttribute?.('data-highlighted');
    }
    const scheduleCloseSubmenu = () => { cancelCloseSubmenu(); submenuCloseTimer = setTimeout(() => { submenuCloseTimer = 0; closeSubmenu(); }, 170); };
    const closeFloatingMenu = () => { closeSubmenu(); if (activeFloatingMenu) { safe(() => activeFloatingMenu.remove()); activeFloatingMenu = null; } };
    const closeDialog = () => { if (activeDialog) { safe(() => activeDialog.remove()); activeDialog = null; } };
    function dismissNativeMenu() {
      closeSubmenu();
      if (!activeNativeMenu) return;
      const ref = activeNativeMenu;
      activeNativeMenu = null;
      safe(() => {
        const Ev = win?.KeyboardEvent || G.KeyboardEvent;
        if (!Ev) return;
        const ev = new Ev('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true, cancelable: true });
        ref.dispatchEvent?.(ev);
        doc.dispatchEvent?.(ev);
      });
    }
    const closeAllPopups = () => { closeFloatingMenu(); dismissNativeMenu(); };

    function openPartitionNameDialog({ title, initialValue = '', onSubmit }) {
      closeDialog();
      closeAllPopups();
      if (!doc?.body) return;
      activeDialog = openNameDialog(doc, { title, initialValue, labels: L(), onSubmit, onClose: closeDialog });
    }

    function openPartitionSubmenu(projectId, anchorEl) {
      if (!doc?.body || !anchorEl || !projectId) return;
      cancelCloseSubmenu();
      closeSubmenu();
      const anchorRect = anchorEl.getBoundingClientRect ? anchorEl.getBoundingClientRect() : { left: 100, right: 260, top: 100, bottom: 130 };
      const curPartId = getPartId(projectId);
      const items = state.partitions.length === 0
        ? [{ empty: L().noPartitions }]
        : state.partitions.map((p) => ({
            icon: 'partition',
            label: p.name,
            checked: p.id === curPartId,
            stopPointerDown: true,
            onClick: () => { assignProjectToPartition(projectId, p.id === curPartId ? null : p.id); closeAllPopups(); },
          }));
      if (curPartId) {
        items.push({ sep: true }, { icon: 'undo', label: L().removeFromPartition, stopPointerDown: true, onClick: () => { assignProjectToPartition(projectId, null); closeAllPopups(); } });
      }
      items.push({ sep: true }, {
        icon: 'plus',
        label: L().newPartition,
        stopPointerDown: true,
        onClick: () => { closeAllPopups(); openPartitionNameDialog({ title: L().newPartition, onSubmit: (val) => createPartition(val, projectId) }); },
      });
      const sub = buildPopupMenu(doc, {
        className: 'ag-prism-part-submenu ag-prism-part-popup',
        attrs: { 'data-ag-part-submenu': '1' },
        items,
        onPointerEnter: cancelCloseSubmenu,
        onPointerLeave: scheduleCloseSubmenu,
      });
      doc.body.appendChild(sub);
      activeSubmenu = sub;
      anchorEl.setAttribute('data-highlighted', '1');
      positionPopup(win, sub, anchorRect, 'beside');
    }

    function createPartitionMenuTriggerRow(projectId, nativeStyle) {
      const curPartId = getPartId(projectId);
      const curPart = curPartId ? state.partitions.find((p) => p.id === curPartId) : null;
      const item = markOwned(el(
        doc,
        'button',
        nativeStyle ? 'ag-prism-part-menu-item agy-overlay-item' : 'ag-prism-part-popup-item ag-prism-part-menu-item',
        null,
        { role: 'menuitem', 'aria-haspopup': 'menu' }
      ));
      const ic = el(doc, 'span', 'ag-prism-part-popup-icon');
      ic.appendChild(makeIcon(doc, 'partition', 15));
      item.appendChild(ic);
      item.appendChild(el(doc, 'span', 'ag-prism-part-popup-label', L().partition));
      if (curPart) item.appendChild(el(doc, 'span', 'ag-prism-part-menu-badge', curPart.name));
      const chev = el(doc, 'span', 'ag-prism-part-menu-chev');
      chev.appendChild(makeIcon(doc, 'chevronRight', 13));
      item.appendChild(chev);
      const openSub = () => openPartitionSubmenu(projectId, item);
      item.addEventListener('pointerenter', openSub);
      item.addEventListener('pointerleave', scheduleCloseSubmenu);
      item.addEventListener('pointerdown', (e) => { e.preventDefault(); e.stopPropagation(); });
      item.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); openSub(); });
      return item;
    }

    function isProjectOptionsMenuEl(menuEl) {
      if (!menuEl || menuEl.getAttribute?.('data-ag-part-submenu') === '1' || menuEl.getAttribute?.('data-ag-owned') === '1') return false;
      if (lastProjMenuTrigger && Date.now() - lastProjMenuTrigger.ts < 1200 && lastProjMenuTrigger.triggerId) {
        const lid = menuEl.getAttribute?.('aria-labelledby') || menuEl.querySelector?.('[role="menu"]')?.getAttribute?.('aria-labelledby') || '';
        if (lid && lid === lastProjMenuTrigger.triggerId) return true;
      }
      const hasOps = /(?:Copy Project Name|Project Settings|Delete Project|Show in File Explorer|Reveal in Finder|复制项目名称|项目配置|删除项目|在文件资源管理器中显示)/i.test(String(menuEl.textContent || ''));
      return hasOps && Boolean(lastProjMenuTrigger && Date.now() - lastProjMenuTrigger.ts < 2000);
    }

    function tryInjectIntoNativeMenu(rootNode) {
      if (!enabled || destroyed || !lastProjMenuTrigger) return false;
      const candidates = [];
      if (rootNode?.matches?.('[role="menu"], .agy-overlay')) candidates.push(rootNode);
      if (rootNode?.querySelectorAll) candidates.push(...rootNode.querySelectorAll('[role="menu"], .agy-overlay'));
      for (const cand of candidates) {
        if (!isProjectOptionsMenuEl(cand)) continue;
        const container = cand.matches?.('[role="menu"]') ? cand : cand.querySelector?.('[role="menu"]') || cand;
        const projectId = lastProjMenuTrigger.projectId;
        if (!container || !projectId || container.querySelector?.('.ag-prism-part-menu-item')) continue;
        const sep = markOwned(el(doc, 'div', 'ag-prism-part-menu-sep', null, { role: 'separator' }));
        const triggerRow = createPartitionMenuTriggerRow(projectId, true);
        const items = Array.from(container.children || []).filter((ch) => ch.getAttribute?.('role') === 'menuitem' || ch.matches?.('.agy-overlay-item, button'));
        const delItem = items.find((n) => /(?:Delete Project|Remove Project|删除项目|刪除專案)/i.test(n.textContent || ''));
        if (delItem && delItem.parentElement === container) {
          container.insertBefore(triggerRow, delItem);
          container.insertBefore(sep, delItem);
        } else {
          container.appendChild(sep);
          container.appendChild(triggerRow);
        }
        for (const sib of items) {
          if (sib._agPartHoverBound) continue;
          sib._agPartHoverBound = true;
          sib.addEventListener?.('pointerenter', closeSubmenu);
        }
        activeNativeMenu = cand;
        return true;
      }
      return false;
    }

    function openFloatingPopup(anchorBtn, className, items) {
      if (!doc?.body || !anchorBtn) return;
      closeAllPopups();
      const anchorRect = anchorBtn.getBoundingClientRect ? anchorBtn.getBoundingClientRect() : { left: 100, right: 120, top: 100, bottom: 120 };
      const menu = buildPopupMenu(doc, { className, items });
      doc.body.appendChild(menu);
      activeFloatingMenu = menu;
      positionPopup(win, menu, anchorRect, 'below');
    }

    function openProjectOptionsMenu(project, anchorBtn) {
      if (!project) return;
      const cbs = host.getNativeProjectCallbacks(project.id);
      const wrapAct = (fn) => () => { closeAllPopups(); fn(); };
      const items = [{ icon: 'copy', iconSize: 15, label: L().copyProjectName, onPointerEnter: closeSubmenu, onClick: wrapAct(() => copyProjectName(project)) }];
      if (cbs?.onSettingsClick) items.push({ icon: 'settings', iconSize: 15, label: L().projectSettings, onPointerEnter: closeSubmenu, onClick: wrapAct(() => safe(() => cbs.onSettingsClick())) });
      if (cbs?.onRevealClick) items.push({ icon: 'external', iconSize: 15, label: L().revealInExplorer, onPointerEnter: closeSubmenu, onClick: wrapAct(() => safe(() => cbs.onRevealClick())) });
      items.push({ sep: true }, { node: createPartitionMenuTriggerRow(project.id, false) });
      if (cbs?.onDeleteClick) {
        items.push({ sep: true }, { icon: 'trash', iconSize: 15, label: L().deleteProject, danger: true, onPointerEnter: closeSubmenu, onClick: wrapAct(() => safe(() => cbs.onDeleteClick())) });
      }
      openFloatingPopup(anchorBtn, 'ag-prism-part-popup ag-prism-part-project-menu', items);
    }

    const PART_COLORS = [
      { id: '', zh: '默认', en: 'Default' },
      { id: 'blue', zh: '海蓝', en: 'Blue' },
      { id: 'emerald', zh: '翡翠绿', en: 'Emerald' },
      { id: 'amber', zh: '琥珀金', en: 'Amber' },
      { id: 'rose', zh: '玫瑰红', en: 'Rose' },
      { id: 'violet', zh: '星辰紫', en: 'Violet' },
    ];

    function setPartitionColor(partId, colorId) {
      const part = state.partitions.find((p) => p.id === partId);
      if (!part) return;
      if (colorId) part.color = colorId;
      else delete part.color;
      commitState(false);
    }

    function toggleAllProjects(expand) {
      const { projects } = host.readProjects();
      if (expand) {
        for (const p of projects) state.expandedProjects[p.id] = true;
        for (const pt of state.partitions) pt.collapsed = false;
        standaloneExpanded = true;
      } else {
        state.expandedProjects = Object.create(null);
        standaloneExpanded = false;
      }
      commitState(false);
    }

    function setConvAlias(cascadeId, alias) {
      const cid = normKey(cascadeId);
      if (!cid) return { ok: false, error: L().emptyName };
      const clean = String(alias || '').trim().slice(0, 60);
      if (!state.convAliases || typeof state.convAliases !== 'object') state.convAliases = Object.create(null);
      if (clean) state.convAliases[cid] = clean;
      else delete state.convAliases[cid];
      commitState(false);
      return { ok: true };
    }

    function toggleConvPin(cascadeId) {
      const cid = normKey(cascadeId);
      if (!cid) return;
      if (!state.pinnedConvs || typeof state.pinnedConvs !== 'object') state.pinnedConvs = Object.create(null);
      if (state.pinnedConvs[cid]) delete state.pinnedConvs[cid];
      else state.pinnedConvs[cid] = true;
      commitState(false);
    }

    function assignConvToProject(cascadeId, projectId) {
      const cid = normKey(cascadeId);
      if (!cid) return;
      if (!state.convToProject || typeof state.convToProject !== 'object') state.convToProject = Object.create(null);
      const pid = normKey(projectId);
      if (pid) {
        state.convToProject[cid] = pid;
        state.expandedProjects[pid] = true;
      } else {
        delete state.convToProject[cid];
      }
      commitState(true);
    }

    function openConvOptionsMenu(conv, anchorBtn) {
      if (!conv || !conv.cascadeId) return;
      const cid = conv.cascadeId;
      const isZh = curLang().startsWith('zh');
      const wrapAct = (fn) => () => { closeAllPopups(); fn(); };
      const isPinned = Boolean(conv.pinned || (state.pinnedConvs && hasOwn.call(state.pinnedConvs, cid) && state.pinnedConvs[cid]));
      const hasAlias = Boolean(state.convAliases && hasOwn.call(state.convAliases, cid) && state.convAliases[cid]);
      const curManualPid = state.convToProject && hasOwn.call(state.convToProject, cid) ? state.convToProject[cid] : '';
      const { projects } = host.readProjects();
      const items = [
        {
          icon: 'pin',
          label: isPinned ? (isZh ? '取消置顶' : 'Unpin') : (isZh ? '置顶对话' : 'Pin Conversation'),
          onClick: wrapAct(async () => {
            toggleConvPin(cid);
            await host.updateConversationAnnotations(cid, { pinned: !isPinned });
            scheduleRender(true);
          }),
        },
        {
          icon: 'edit',
          label: isZh ? '自定义短标题' : 'Set Short Title',
          onClick: wrapAct(() => openPartitionNameDialog({
            title: isZh ? '自定义短标题' : 'Custom Short Title',
            initialValue: (state.convAliases && state.convAliases[cid]) || resolveDisplayTitle(conv.title, cid).display,
            onSubmit: (val) => setConvAlias(cid, val),
          })),
        },
      ];
      if (hasAlias) {
        items.push({
          icon: 'undo',
          label: isZh ? '恢复自动标题' : 'Restore Auto Title',
          onClick: wrapAct(() => setConvAlias(cid, '')),
        });
      }
      if (projects.length > 0) {
        items.push({ sep: true });
        for (let i = 0; i < projects.length && i < 12; i++) {
          const p = projects[i];
          items.push({
            icon: 'folder',
            label: (isZh ? '归入：' : 'Move to: ') + p.name,
            checked: curManualPid === p.id,
            onClick: wrapAct(() => assignConvToProject(cid, curManualPid === p.id ? '' : p.id)),
          });
        }
        if (curManualPid) {
          items.push({
            icon: 'undo',
            label: isZh ? '取消手动归类' : 'Reset Project Link',
            onClick: wrapAct(() => assignConvToProject(cid, '')),
          });
        }
      }
      items.push(
        { sep: true },
        {
          icon: 'undo',
          label: isZh ? '归档对话' : 'Archive',
          onClick: wrapAct(async () => {
            const res = await host.updateConversationAnnotations(cid, { archived: true });
            if (res?.ok) showToast(isZh ? '已归档对话' : 'Archived');
            scheduleRender(true);
          }),
        },
        {
          icon: 'trash',
          label: isZh ? '删除对话' : 'Delete',
          danger: true,
          onClick: wrapAct(async () => {
            const res = await host.deleteConversation(cid);
            if (res?.ok) showToast(isZh ? '已删除对话' : 'Deleted');
            scheduleRender(true);
          }),
        }
      );
      openFloatingPopup(anchorBtn, 'ag-prism-part-popup', items);
    }

    function openPartitionOptionsMenu(partition, partIndex, anchorBtn) {
      if (!partition) return;
      const isZh = curLang().startsWith('zh');
      const wrapAct = (fn) => () => { closeAllPopups(); fn(); };
      const colorItems = PART_COLORS.map((c) => ({
        icon: 'partition',
        label: (isZh ? '颜色：' : 'Color: ') + (isZh ? c.zh : c.en),
        checked: (partition.color || '') === c.id,
        onClick: wrapAct(() => setPartitionColor(partition.id, c.id)),
      }));
      openFloatingPopup(anchorBtn, 'ag-prism-part-popup', [
        { icon: 'edit', label: L().renamePartition, onClick: wrapAct(() => openPartitionNameDialog({ title: L().renamePartition, initialValue: partition.name, onSubmit: (val) => renamePartition(partition.id, val) })) },
        { icon: 'arrowUp', label: L().moveUp, disabled: partIndex <= 0, onClick: wrapAct(() => movePartition(partition.id, -1)) },
        { icon: 'arrowDown', label: L().moveDown, disabled: partIndex >= state.partitions.length - 1, onClick: wrapAct(() => movePartition(partition.id, 1)) },
        { sep: true },
        ...colorItems,
        { sep: true },
        { icon: 'plus', label: L().newPartition, onClick: wrapAct(() => openPartitionNameDialog({ title: L().newPartition, onSubmit: (val) => createPartition(val) })) },
        { sep: true },
        { icon: 'trash', label: L().deletePartition, danger: true, onClick: wrapAct(() => deletePartition(partition.id)) },
      ]);
    }

    function ensureProjectsHeaderAddPartitionBtn(listEl) {
      const sh = listEl?.querySelector?.('[data-testid="section-header"][data-title="Projects"]');
      const addProjBtn = sh?.querySelector?.('[data-testid="sidebar-add-project-button"]');
      const btnBar = addProjBtn?.parentElement;
      if (!btnBar) return;
      let btn = btnBar.querySelector?.('.ag-prism-part-add-btn');
      if (!enabled) { safe(() => btn?.remove()); return; }
      const lbl = L().newPartition;
      if (!btn) {
        btn = markOwned(makeIconBtn(doc, 'partitionAdd', 15, lbl, () => openPartitionNameDialog({ title: L().newPartition, onSubmit: (val) => createPartition(val) }), 'ag-prism-part-add-btn agy-button agy-button-icon-sm'));
        btnBar.insertBefore(btn, addProjBtn);
      } else if (btn.title !== lbl) {
        btn.setAttribute('aria-label', lbl);
        btn.title = lbl;
      }
    }

    function handleNewConvInProject(projectId) {
      const pid = normKey(projectId);
      if (!pid) return;
      if (!isProjExpanded(pid)) {
        state.expandedProjects[pid] = true;
        saveState();
      }
      host.navigateToNewConversation(pid);
      scheduleRender(true);
    }

    function ensureRootShell(mountHost, listEl) {
      let rootEl = mountHost.querySelector?.('.ag-prism-partitions-root') || doc.querySelector?.('.ag-prism-partitions-root');
      if (rootEl && rootEl.isConnected && rootEl.parentElement === mountHost && treeBodyEl && treeBodyEl.parentElement === rootEl) {
        return rootEl;
      }
      if (rootEl) safe(() => rootEl.remove());
      const lang = curLang();
      const isZh = lang.startsWith('zh');
      const labels = L();
      rootEl = markOwned(el(doc, 'div', 'ag-prism-partitions-root', null, { 'data-ag-prism-partitions': '1' }));

      const topBar = el(doc, 'div', 'ag-prism-part-topbar');
      const topTitle = lang === 'zh-CN' ? '项目' : lang === 'zh-TW' ? '專案' : 'Projects';
      topBar.appendChild(el(doc, 'span', 'ag-prism-part-topbar-title', topTitle));
      const topActs = el(doc, 'div', 'ag-prism-part-topbar-actions');
      topActs.appendChild(makeIconBtn(doc, 'chevronRight', 14, isZh ? '全部展开 / 折叠' : 'Expand / Collapse All', () => {
        const anyCollapsed = Object.keys(state.expandedProjects).length === 0;
        toggleAllProjects(anyCollapsed);
      }));
      topActs.appendChild(makeIconBtn(doc, 'partitionAdd', 14, labels.newPartition, () => openPartitionNameDialog({ title: labels.newPartition, onSubmit: (val) => createPartition(val) })));
      topActs.appendChild(makeIconBtn(doc, 'plus', 14, isZh ? '添加项目' : 'Add Project', () => {
        const nativeAddBtn = listEl?.querySelector?.('[data-testid="sidebar-add-project-button"]');
        if (nativeAddBtn && typeof nativeAddBtn.click === 'function') nativeAddBtn.click();
      }));
      topBar.appendChild(topActs);

      const searchRow = el(doc, 'div', 'ag-prism-part-search-row');
      const searchWrap = el(doc, 'div', 'ag-prism-part-search-wrap');
      const searchIc = el(doc, 'span', 'ag-prism-part-search-ic');
      searchIc.appendChild(makeIcon(doc, 'folder', 12));
      searchWrap.appendChild(searchIc);
      searchInputEl = el(doc, 'input', 'ag-prism-part-search-inp', null, {
        type: 'text',
        placeholder: isZh ? '搜索项目或对话…' : 'Filter projects or chats…',
      });
      searchInputEl.value = searchQuery;
      const clrBtn = el(doc, 'button', 'ag-prism-part-search-clr', '×', { title: isZh ? '清空' : 'Clear' });
      clrBtn.style.display = searchQuery ? 'inline-flex' : 'none';
      searchInputEl.addEventListener('input', () => {
        searchQuery = String(searchInputEl.value || '');
        clrBtn.style.display = searchQuery ? 'inline-flex' : 'none';
        scheduleRender(true);
      });
      searchInputEl.addEventListener('keydown', (e) => {
        e.stopPropagation();
        if (e.key === 'Escape' && searchQuery) {
          searchQuery = '';
          searchInputEl.value = '';
          clrBtn.style.display = 'none';
          scheduleRender(true);
        }
      });
      clrBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        searchQuery = '';
        searchInputEl.value = '';
        clrBtn.style.display = 'none';
        searchInputEl.focus();
        scheduleRender(true);
      });
      searchWrap.appendChild(searchInputEl);
      searchWrap.appendChild(clrBtn);

      filterBtnEl = el(doc, 'button', 'ag-prism-part-filter-btn', isZh ? '未读' : 'Active', {
        'data-active': onlyActiveFilter ? '1' : '0',
        title: isZh ? '仅显示未读与进行中对话' : 'Only show active & unread',
      });
      filterBtnEl.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        onlyActiveFilter = !onlyActiveFilter;
        filterBtnEl.setAttribute('data-active', onlyActiveFilter ? '1' : '0');
        scheduleRender(true);
      });
      searchRow.appendChild(searchWrap);
      searchRow.appendChild(filterBtnEl);

      treeBodyEl = el(doc, 'div', 'ag-prism-part-tree-body');
      treeBodyEl.style.display = 'flex';
      treeBodyEl.style.flexDirection = 'column';
      treeBodyEl.style.gap = '4px';
      rootEl.appendChild(topBar);
      rootEl.appendChild(searchRow);
      rootEl.appendChild(treeBodyEl);
      mountHost.insertBefore(rootEl, listEl);
      return rootEl;
    }

    function renderPartitions() {
      if (destroyed || !doc) return;
      ensureStyleSheet();
      const listEl = doc.querySelector?.('[data-testid="conversation-list-sidebar"]');
      const mountHost = listEl?.parentElement || null;
      if (!listEl || !mountHost) { lastRenderSig = ''; syncHideStyleSheet(false); return; }
      const listChanged = observedListEl !== listEl;
      observedListEl = listEl;

      const existingRoot = mountHost.querySelector?.('.ag-prism-partitions-root') || doc.querySelector?.('.ag-prism-partitions-root');
      if (!enabled) {
        lastRenderSig = '';
        if (existingRoot) safe(() => existingRoot.remove());
        syncHideStyleSheet(false);
        return;
      }

      const { projects } = host.readProjects();
      let hasNewProj = false;
      for (let i = 0; i < projects.length; i++) {
        if (!knownProjectIds.has(projects[i].id)) { knownProjectIds.add(projects[i].id); hasNewProj = true; }
      }
      if (listChanged || hasNewProj) host.captureAllNativeProjectCallbacks();

      const lang = curLang();
      const isZh = lang.startsWith('zh');
      const labels = L();
      const convsByProject = host.readConversationsByProject(projects, labels.untitled, {
        convToProject: state.convToProject,
        pinnedConvs: state.pinnedConvs,
      });
      const standaloneConvs = Array.isArray(convsByProject.standalone) ? convsByProject.standalone : [];
      const activeCid = host.getActiveCascadeId();
      if (activeCid) localUnreadSet.delete(activeCid);

      const nextActiveRunSet = new Set();
      const applyLocalUnread = (c) => {
        if (!c) return;
        if (c.running || c.needsInput) {
          nextActiveRunSet.add(c.cascadeId);
        } else {
          if (prevActiveRunSet.has(c.cascadeId) && c.cascadeId !== activeCid) {
            localUnreadSet.add(c.cascadeId);
          }
          if (localUnreadSet.has(c.cascadeId)) c.unread = true;
        }
      };
      for (const p of projects) {
        for (const c of convsByProject.get(p.id) || []) applyLocalUnread(c);
      }
      for (const c of standaloneConvs) applyLocalUnread(c);
      prevActiveRunSet = nextActiveRunSet;

      const projHasNeedsInput = (pid) => (convsByProject.get(pid) || []).some((c) => c.needsInput);
      const projHasRunning = (pid) => (convsByProject.get(pid) || []).some((c) => c.running && !c.needsInput);
      const projHasUnread = (pid) => (convsByProject.get(pid) || []).some((c) => c.unread && !c.running && !c.needsInput);
      const projLatestTs = (pid) => {
        const arr = convsByProject.get(pid) || [];
        let maxTs = 0;
        for (let i = 0; i < arr.length; i++) if (arr[i].updatedAt > maxTs) maxTs = arr[i].updatedAt;
        return maxTs;
      };

      if (!didAutoExpand && (projects.length > 0 || standaloneConvs.length > 0)) {
        didAutoExpand = true;
        if (Object.keys(state.expandedProjects).length === 0) {
          let expandedAny = false;
          for (const p of projects) {
            if (projHasNeedsInput(p.id) || projHasRunning(p.id) || projHasUnread(p.id) || (activeCid && (convsByProject.get(p.id) || []).some((c) => c.cascadeId === activeCid))) {
              state.expandedProjects[p.id] = true;
              expandedAny = true;
            }
          }
          if (!expandedAny) {
            for (let i = 0; i < projects.length && i < 2; i++) {
              state.expandedProjects[projects[i].id] = true;
            }
          }
          if (standaloneConvs.some((c) => c.needsInput || c.running || c.unread || (activeCid && c.cascadeId === activeCid))) {
            standaloneExpanded = true;
          }
        }
      }

      const allConvsForTr = [...standaloneConvs];
      for (const p of projects) {
        const arr = convsByProject.get(p.id) || [];
        for (const c of arr) allConvsForTr.push(c);
      }
      queueMissingTitleTranslations(allConvsForTr);

      const q = searchQuery.trim().toLowerCase();
      const matchConv = (c) => {
        if (onlyActiveFilter && !c.needsInput && !c.running && !c.unread) return false;
        if (!q) return true;
        const d = resolveDisplayTitle(c.title, c.cascadeId);
        return (
          String(c.title || '').toLowerCase().includes(q) ||
          String(d.display || '').toLowerCase().includes(q) ||
          String(d.tooltip || '').toLowerCase().includes(q)
        );
      };

      const filteredConvsByProject = new Map();
      const visibleProjects = [];
      for (const p of projects) {
        const rawConvs = convsByProject.get(p.id) || [];
        const projMatches = q && p.name.toLowerCase().includes(q);
        const fc = projMatches && !onlyActiveFilter ? rawConvs : rawConvs.filter(matchConv);
        filteredConvsByProject.set(p.id, fc);
        if (!q && !onlyActiveFilter) visibleProjects.push(p);
        else if (projMatches || fc.length > 0) visibleProjects.push(p);
      }
      const filteredStandalone = standaloneConvs.filter(matchConv);

      const projectsByPart = new Map(state.partitions.map((p) => [p.id, []]));
      const unpartitionedProjects = [];
      for (const p of visibleProjects) {
        const partId = getPartId(p.id);
        if (partId && projectsByPart.has(partId)) projectsByPart.get(partId).push(p);
        else unpartitionedProjects.push(p);
      }

      const sortProjList = (arr) => arr.sort((a, b) =>
        (projHasNeedsInput(b.id) ? 1 : 0) - (projHasNeedsInput(a.id) ? 1 : 0) ||
        (projHasRunning(b.id) ? 1 : 0) - (projHasRunning(a.id) ? 1 : 0) ||
        (projHasUnread(b.id) ? 1 : 0) - (projHasUnread(a.id) ? 1 : 0) ||
        projLatestTs(b.id) - projLatestTs(a.id)
      );
      for (const arr of projectsByPart.values()) sortProjList(arr);
      sortProjList(unpartitionedProjects);

      if (projects.length === 0 && state.partitions.length === 0 && standaloneConvs.length === 0) {
        lastRenderSig = '';
        if (existingRoot) safe(() => existingRoot.remove());
        syncHideStyleSheet(false);
        return;
      }

      const renderSig = buildPartitionsRenderSig({
        enabled, lang, nowLabel: labels.now, state, activeCid,
        searchQuery: q, onlyActive: onlyActiveFilter,
        projects: visibleProjects, projectsByPart,
        unpartitionedProjects, standaloneConvs: filteredStandalone, standaloneExpanded,
        convsByProject: filteredConvsByProject, showAllConvsFor, maxVisibleConvs: MAX_VISIBLE_CONVS, formatRelativeTime,
        resolveDisplayTitle,
      });
      if (existingRoot && existingRoot.isConnected && existingRoot.parentElement === mountHost && treeBodyEl && renderSig === lastRenderSig) {
        syncHideStyleSheet(true);
        return;
      }

      ensureRootShell(mountHost, listEl);
      const items = [];

      const openConvAndClearUnread = (cid) => {
        localUnreadSet.delete(cid);
        host.navigateToConversation(cid);
        setTimeout(() => scheduleRender(false), 60);
      };

      const onDragStartConv = (cid, e) => {
        dragConvId = cid;
        dragProjectId = '';
        try { e.dataTransfer.setData('text/ag-conv-id', cid); e.dataTransfer.effectAllowed = 'move'; } catch {}
      };

      if (!q && !onlyActiveFilter) {
        const needsItems = [];
        const runningItems = [];
        const unreadItems = [];
        const pushStatusItem = (c, projName) => {
          if (c.needsInput) needsItems.push({ c, projName });
          else if (c.running) runningItems.push({ c, projName });
          else if (c.unread) unreadItems.push({ c, projName });
        };
        for (const p of projects) {
          for (const c of convsByProject.get(p.id) || []) pushStatusItem(c, p.name);
        }
        for (const c of standaloneConvs) pushStatusItem(c, labels.otherConvs || 'Other');

        const renderStatusGroup = (kind, titleText, list) => {
          if (list.length === 0) return;
          list.sort((a, b) => b.c.updatedAt - a.c.updatedAt);
          const strip = el(doc, 'div', 'ag-prism-part-active-strip');
          const head = el(doc, 'div', 'ag-prism-part-active-head', `${titleText} (${list.length})`, { 'data-kind': kind });
          strip.appendChild(head);
          for (let i = 0; i < list.length && i < 8; i++) {
            const { c, projName } = list[i];
            strip.appendChild(buildConvRow(doc, {
              c,
              activeCid,
              labels,
              dispInfo: resolveDisplayTitle(c.title, c.cascadeId),
              projectTag: projName,
              onOpenConv: openConvAndClearUnread,
              onConvOptions: openConvOptionsMenu,
              onDragStartConv,
            }));
          }
          items.push(strip);
        };

        renderStatusGroup('needsInput', isZh ? '需要输入' : 'Needs Input', needsItems);
        renderStatusGroup('running', isZh ? '正在进行' : 'In Progress', runningItems);
        renderStatusGroup('unread', isZh ? '未读' : 'Unread', unreadItems);
      }

      const bindProjDropForConv = (projEl, projId) => {
        projEl.addEventListener('dragover', (e) => {
          if (!dragConvId) return;
          e.preventDefault();
          e.stopPropagation();
          projEl.setAttribute('data-drop-hover', '1');
        });
        projEl.addEventListener('dragleave', () => projEl.removeAttribute('data-drop-hover'));
        projEl.addEventListener('drop', (e) => {
          projEl.removeAttribute('data-drop-hover');
          const cid = dragConvId || e.dataTransfer?.getData?.('text/ag-conv-id') || '';
          if (!cid) return;
          dragConvId = '';
          e.preventDefault();
          e.stopPropagation();
          assignConvToProject(cid, projId);
        });
      };

      const bindDropZone = (zoneEl, targetPartId) => {
        zoneEl.addEventListener('dragover', (e) => {
          if (!dragProjectId) return;
          e.preventDefault();
          zoneEl.setAttribute('data-drop-hover', '1');
        });
        zoneEl.addEventListener('dragleave', () => zoneEl.removeAttribute('data-drop-hover'));
        zoneEl.addEventListener('drop', (e) => {
          zoneEl.removeAttribute('data-drop-hover');
          const pid = dragProjectId || e.dataTransfer?.getData?.('text/ag-project-id') || '';
          dragProjectId = '';
          if (!pid) return;
          e.preventDefault();
          assignProjectToPartition(pid, targetPartId || null);
        });
      };

      const onDragStartProj = (pid, e) => {
        dragProjectId = pid;
        dragConvId = '';
        try { e.dataTransfer.setData('text/ag-project-id', pid); e.dataTransfer.effectAllowed = 'move'; } catch {}
      };

      for (let pi = 0; pi < state.partitions.length; pi++) {
        const part = state.partitions[pi];
        const partProjects = projectsByPart.get(part.id) || [];
        if ((q || onlyActiveFilter) && partProjects.length === 0) continue;
        const collapsed = Boolean(part.collapsed) && !q && !onlyActiveFilter;
        const sec = el(doc, 'div', 'ag-prism-part-section', null, { 'data-part-id': part.id, 'data-collapsed': collapsed ? 'true' : 'false' });
        bindDropZone(sec, part.id);
        const headRow = el(doc, 'div', 'ag-prism-part-sec-head', null, { 'data-ag-part-header': '1' });
        const toggleBtn = el(doc, 'button', 'ag-prism-part-sec-toggle', null, { 'aria-expanded': collapsed ? 'false' : 'true' });
        if (part.color) toggleBtn.appendChild(el(doc, 'span', 'ag-prism-part-color-dot', null, { 'data-color': part.color }));
        toggleBtn.appendChild(el(doc, 'span', 'ag-prism-part-sec-title', part.name));
        const chev = el(doc, 'span', 'ag-prism-part-sec-chev');
        chev.appendChild(makeIcon(doc, 'chevronRight', 13));
        toggleBtn.appendChild(chev);
        toggleBtn.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); togglePartitionCollapsed(part.id); });

        const secActs = el(doc, 'div', 'ag-prism-part-sec-actions');
        secActs.appendChild(makeIconBtn(doc, 'moreVert', 14, labels.partitionOptions, (b) => openPartitionOptionsMenu(part, pi, b)));
        headRow.appendChild(toggleBtn);
        headRow.appendChild(secActs);
        sec.appendChild(headRow);

        const bodyGrid = el(doc, 'div', 'ag-prism-part-grid', null, { 'data-collapsed': collapsed ? '1' : '0' });
        const bodyInner = el(doc, 'div', 'ag-prism-part-grid-inner');
        if (partProjects.length === 0) {
          bodyInner.appendChild(el(doc, 'div', 'ag-prism-part-empty', labels.emptyProjects));
        } else {
          for (const proj of partProjects) {
            const branch = buildProjectBranch(doc, {
              proj,
              convs: filteredConvsByProject.get(proj.id) || [],
              expanded: Boolean(q || onlyActiveFilter) || isProjExpanded(proj.id),
              activeCid,
              showAll: Boolean(q || onlyActiveFilter) || showAllConvsFor.has(proj.id),
              labels,
              draggable: true,
              resolveDisplayTitle,
              onToggleExpand: toggleProjectExpanded,
              onProjectOptions: openProjectOptionsMenu,
              onNewConv: handleNewConvInProject,
              onOpenConv: openConvAndClearUnread,
              onToggleShowAll: (pid, cur) => { if (cur) showAllConvsFor.delete(pid); else showAllConvsFor.add(pid); scheduleRender(false); },
              onConvOptions: openConvOptionsMenu,
              onDragStartProj,
              onDragStartConv,
            });
            bindProjDropForConv(branch, proj.id);
            bodyInner.appendChild(branch);
          }
        }
        bodyGrid.appendChild(bodyInner);
        sec.appendChild(bodyGrid);
        items.push(sec);
      }

      const unpartWrap = el(doc, 'div', 'ag-prism-part-unpart-drop');
      unpartWrap.style.display = 'flex';
      unpartWrap.style.flexDirection = 'column';
      unpartWrap.style.gap = '1px';
      if (state.partitions.length > 0) bindDropZone(unpartWrap, '');
      for (const proj of unpartitionedProjects) {
        const branch = buildProjectBranch(doc, {
          proj,
          convs: filteredConvsByProject.get(proj.id) || [],
          expanded: Boolean(q || onlyActiveFilter) || isProjExpanded(proj.id),
          activeCid,
          showAll: Boolean(q || onlyActiveFilter) || showAllConvsFor.has(proj.id),
          labels,
          draggable: true,
          resolveDisplayTitle,
          onToggleExpand: toggleProjectExpanded,
          onProjectOptions: openProjectOptionsMenu,
          onNewConv: handleNewConvInProject,
          onOpenConv: openConvAndClearUnread,
          onToggleShowAll: (pid, cur) => { if (cur) showAllConvsFor.delete(pid); else showAllConvsFor.add(pid); scheduleRender(false); },
          onConvOptions: openConvOptionsMenu,
          onDragStartProj,
          onDragStartConv,
        });
        bindProjDropForConv(branch, proj.id);
        unpartWrap.appendChild(branch);
      }
      if (unpartitionedProjects.length > 0) items.push(unpartWrap);

      if (filteredStandalone.length > 0) {
        items.push(buildProjectBranch(doc, {
          proj: { id: '__standalone__', name: labels.otherConvs || 'Other' },
          convs: filteredStandalone,
          expanded: Boolean(q || onlyActiveFilter) || standaloneExpanded,
          activeCid,
          showAll: Boolean(q || onlyActiveFilter) || showAllConvsFor.has('__standalone__'),
          labels,
          isStandalone: true,
          resolveDisplayTitle,
          onToggleExpand: () => { standaloneExpanded = !standaloneExpanded; scheduleRender(true); },
          onProjectOptions: () => {},
          onNewConv: () => {},
          onOpenConv: openConvAndClearUnread,
          onToggleShowAll: (pid, cur) => { if (cur) showAllConvsFor.delete(pid); else showAllConvsFor.add(pid); scheduleRender(false); },
          onConvOptions: openConvOptionsMenu,
          onDragStartConv,
        }));
      }

      if ((q || onlyActiveFilter) && visibleProjects.length === 0 && filteredStandalone.length === 0) {
        items.push(el(doc, 'div', 'ag-prism-part-empty', isZh ? '没有匹配的对话或项目' : 'No matching projects or chats'));
      }

      if (typeof treeBodyEl.replaceChildren === 'function') treeBodyEl.replaceChildren(...items);
      else {
        while (treeBodyEl.firstChild) treeBodyEl.removeChild(treeBodyEl.firstChild);
        for (const it of items) treeBodyEl.appendChild(it);
      }
      lastRenderSig = renderSig;
      syncHideStyleSheet(true);
    }

    function cancelPendingRaf() {
      if (!renderRaf) return;
      const id = renderRaf;
      renderRaf = 0;
      safe(() => {
        if (typeof win?.cancelAnimationFrame === 'function') win.cancelAnimationFrame(id);
        else if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(id);
      });
    }

    function scheduleRender(immediate = false) {
      if (destroyed) return;
      if (immediate) {
        cancelPendingRaf();
        safe(renderPartitions);
        return;
      }
      if (renderRaf) return;
      const raf = win?.requestAnimationFrame || ((fn) => setTimeout(fn, 16));
      renderRaf = raf(() => { renderRaf = 0; if (!destroyed) safe(renderPartitions); });
    }

    function recordProjectTriggerFromEvent(target) {
      const btn = target?.closest?.('button[aria-haspopup="menu"]');
      const dropRow = btn?.closest?.('[data-sidebar-section-drop-id]');
      const projectId = dropRow?.getAttribute?.('data-sidebar-section-drop-id') || '';
      if (!projectId || projectId === 'main-section-header' || projectId === 'standalone') return;
      const ph = dropRow.querySelector?.('[data-testid="project-header"]');
      if (!ph) return;
      host.captureCallbacksFromRow(projectId, dropRow);
      lastProjMenuTrigger = { projectId, projectName: ph.getAttribute('data-project-label') || ph.textContent?.trim() || '', triggerId: btn.id || '', ts: Date.now() };
    }

    function handleDomMutations(mutations) {
      if (destroyed || !enabled) return;
      if (activeNativeMenu && activeNativeMenu.isConnected === false) { activeNativeMenu = null; closeSubmenu(); }
      let needSidebarCheck = false;
      const wantMenu = Boolean(lastProjMenuTrigger && Date.now() - lastProjMenuTrigger.ts < 2000);
      for (const m of mutations || []) {
        if (m?.type !== 'childList') continue;
        for (const n of m.addedNodes || []) {
          if (!n || n.nodeType !== 1 || n.getAttribute?.('data-ag-owned') === '1') continue;
          if (wantMenu && (n.matches?.('[role="menu"], .agy-overlay') || n.querySelector?.('[role="menu"], .agy-overlay'))) {
            tryInjectIntoNativeMenu(n);
          }
          if (n.matches?.('[data-testid="conversation-list-sidebar"]') || n.querySelector?.('[data-testid="conversation-list-sidebar"]')) needSidebarCheck = true;
        }
      }
      if (needSidebarCheck) scheduleRender(false);
    }

    function init() {
      if (!doc || !win) return;
      loadTitleCache();
      if (opts.hasPersistedState && opts.initialState && typeof opts.initialState === 'object') {
        state = normalizeState(opts.initialState);
        if (ls) safe(() => ls.setItem(STORAGE_KEY, JSON.stringify(state)));
      } else {
        state = loadState();
      }
      if (!enabled) return;

      const onPointerDown = (e) => {
        if (destroyed || !enabled) return;
        const target = e.target;
        recordProjectTriggerFromEvent(target);
        if (activeFloatingMenu && !activeFloatingMenu.contains?.(target) && (!activeSubmenu || !activeSubmenu.contains?.(target))) closeFloatingMenu();
        if (activeSubmenu && !activeSubmenu.contains?.(target) && !target?.closest?.('.ag-prism-part-menu-item')) closeSubmenu();
      };
      const onKeyDown = (e) => {
        if (destroyed || e.key !== 'Escape') return;
        if (activeDialog) closeDialog();
        else if (activeSubmenu) closeSubmenu();
        else if (activeFloatingMenu) closeFloatingMenu();
      };
      const onStorage = (e) => { if (!destroyed && e && e.key === STORAGE_KEY) { state = loadState(); scheduleRender(true); } };
      const onPopState = () => { if (!destroyed && enabled) scheduleRender(false); };

      doc.addEventListener?.('pointerdown', onPointerDown, true);
      doc.addEventListener?.('keydown', onKeyDown, true);
      win.addEventListener?.('storage', onStorage);
      win.addEventListener?.('popstate', onPopState);
      cleanups.push(
        () => doc.removeEventListener?.('pointerdown', onPointerDown, true),
        () => doc.removeEventListener?.('keydown', onKeyDown, true),
        () => win.removeEventListener?.('storage', onStorage),
        () => win.removeEventListener?.('popstate', onPopState)
      );

      const domBus = win?.__agPrismDomBus || G.__agPrismDomBus || win?.__agDomBus || G.__agDomBus;
      if (domBus && typeof domBus.subscribe === 'function') {
        domBusUnsub = domBus.subscribe('project-partitions', handleDomMutations, {
          doc,
          win,
          priority: 'normal',
          observeOptions: { childList: true, subtree: true },
          filter: (m) => {
            if (destroyed || !enabled || m?.type !== 'childList') return false;
            if (activeNativeMenu && activeNativeMenu.isConnected === false) return true;
            const added = m.addedNodes;
            if (!added || !added.length) return false;
            const wantMenu = Boolean(lastProjMenuTrigger && Date.now() - lastProjMenuTrigger.ts < 2000);
            for (let i = 0; i < added.length; i++) {
              const n = added[i];
              if (!n || n.nodeType !== 1 || n.getAttribute?.('data-ag-owned') === '1') continue;
              if (wantMenu && (n.matches?.('[role="menu"], .agy-overlay') || n.querySelector?.('[role="menu"], .agy-overlay'))) return true;
              if (n.matches?.('[data-testid="conversation-list-sidebar"]') || n.querySelector?.('[data-testid="conversation-list-sidebar"]')) return true;
            }
            return false;
          },
        });
      } else {
        const MO = win.MutationObserver || G.MutationObserver;
        if (typeof MO === 'function' && doc.body) {
          bodyMo = new MO(handleDomMutations);
          bodyMo.observe(doc.body, { childList: true, subtree: true });
        }
      }

      pollTimer = setInterval(() => {
        if (destroyed || !enabled) return;
        const listEl = doc.querySelector?.('[data-testid="conversation-list-sidebar"]');
        if (!listEl) return;
        const mountHost = listEl.parentElement;
        if (observedListEl === listEl && mountHost?.querySelector?.('.ag-prism-partitions-root')) return;
        scheduleRender(false);
      }, 1500);
      if (pollTimer && typeof pollTimer.unref === 'function') pollTimer.unref();

      scheduleRender(true);
      requestDiskLoad();
    }

    function sync(nextCfg) {
      if (destroyed) return;
      const cfgObj = nextCfg && typeof nextCfg === 'object' ? nextCfg : {};
      if (typeof cfgObj.language === 'string') cfgLang = cfgObj.language !== 'auto' ? cfgObj.language : '';
      enabled = cfgObj.projectPartitions === 'on' || cfgObj.projectPartitions === true;
      if (!enabled) { destroy(); return; }
      scheduleRender(true);
    }

    function destroy() {
      if (destroyed) return;
      destroyed = true;
      enabled = false;
      lastRenderSig = '';
      lastHideSig = '';
      knownProjectIds.clear();
      cancelPendingRaf();
      if (pollTimer) { clearInterval(pollTimer); pollTimer = 0; }
      if (toastTimer) { clearTimeout(toastTimer); toastTimer = 0; }
      if (diskLoadTimer) { clearTimeout(diskLoadTimer); diskLoadTimer = 0; }
      cancelCloseSubmenu();
      closeAllPopups();
      closeDialog();
      safe(() => toastEl?.remove());
      if (domBusUnsub) { safe(domBusUnsub); domBusUnsub = null; }
      if (bodyMo) { safe(() => bodyMo.disconnect()); bodyMo = null; }
      host.dispose();
      while (cleanups.length) safe(cleanups.pop());
      safe(() => doc?.documentElement?.removeAttribute?.(ROOT_ATTR));
      safe(() => doc?.getElementById?.(STYLE_ID)?.remove());
      safe(() => doc?.getElementById?.(HIDE_STYLE_ID)?.remove());
      doc?.querySelectorAll?.('.ag-prism-partitions-root, .ag-prism-part-add-btn, .ag-prism-part-menu-item, .ag-prism-part-menu-sep, .ag-prism-part-popup, .ag-prism-part-dialog-backdrop').forEach((n) => safe(() => n.remove()));
    }

    init();

    return {
      sync,
      destroy,
      createPartition,
      renamePartition,
      deletePartition,
      movePartition,
      assignProjectToPartition,
      togglePartitionCollapsed,
      toggleProjectExpanded,
      tryInjectIntoNativeMenu,
      recordProjectTriggerFromEvent,
      renderPartitions,
      applyPersistedState,
      applyTranslatedTitles,
      requestDiskLoad,
      getState: () => JSON.parse(JSON.stringify(state)),
      getStatus: () => ({
        status: destroyed ? 'destroyed' : enabled ? 'active' : 'off',
        mode: enabled ? 'on' : 'off',
        partitionCount: state.partitions.length,
        assignedCount: Object.keys(state.projectToPartition).length,
      }),
    };
  }

  function mountProjectPartitions(opts = {}) {
    const win = opts.root || G.window || G;
    if (win.__agPrismProjectPartitions && typeof win.__agPrismProjectPartitions.destroy === 'function') {
      safe(() => win.__agPrismProjectPartitions.destroy());
    }
    const inst = createProjectPartitionsController(opts);
    win.__agPrismProjectPartitions = inst;
    return inst;
  }

  const factoryApi = {
    PARTITIONS_CSS,
    I18N,
    resolveLang,
    STORAGE_KEY,
    STYLE_ID,
    HIDE_STYLE_ID,
    ROOT_ATTR,
    normalizeUriKey,
    parseTsMs,
    createProjectPartitionsController,
    mountProjectPartitions,
  };
  G.__agPrismProjectPartitionsFactory = factoryApi;
  if (typeof window !== 'undefined') window.__agPrismProjectPartitionsFactory = factoryApi;
  if (typeof module === 'object' && module.exports) module.exports = factoryApi;
})(typeof globalThis !== 'undefined' ? globalThis : typeof window !== 'undefined' ? window : null);
