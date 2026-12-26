'use strict';

/* ==========================================================================
   菌藏 · 菌株保种盒 — 前端应用
   ========================================================================== */

const SLOT_COUNT = 81;
const RING_CIRCUMFERENCE = 2 * Math.PI * 36;
const LAST_BOX_KEY = 'strainbox:lastBox';
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

const $ = (id) => document.getElementById(id);

const els = {
  sidebar: $('sidebar'),
  sidebarBackdrop: $('sidebarBackdrop'),
  sidebarClose: $('sidebarClose'),
  addBoxSide: $('addBoxSide'),
  sideBoxCount: $('sideBoxCount'),
  boxList: $('boxList'),
  sideSummary: $('sideSummary'),
  exportBtn: $('exportBtn'),
  importBtn: $('importBtn'),
  importFile: $('importFile'),
  navInventory: $('navInventory'),
  navInventorySub: $('navInventorySub'),

  main: $('main'),
  menuBtn: $('menuBtn'),
  searchArea: $('searchArea'),
  searchBox: $('searchBox'),
  searchInput: $('searchInput'),
  searchClear: $('searchClear'),
  searchKbd: $('searchKbd'),
  searchPanel: $('searchPanel'),
  searchSummary: $('searchSummary'),
  searchProgress: $('searchProgress'),
  searchResults: $('searchResults'),
  addBoxTop: $('addBoxTop'),

  content: $('content'),
  errorBanner: $('errorBanner'),
  errorBannerText: $('errorBannerText'),
  retryLoadBtn: $('retryLoadBtn'),
  loadingState: $('loadingState'),
  welcome: $('welcome'),
  welcomeAddBtn: $('welcomeAddBtn'),
  workspace: $('workspace'),

  inventoryView: $('inventoryView'),
  invMeta: $('invMeta'),
  invRingValue: $('invRingValue'),
  invRingText: $('invRingText'),
  invStrainNum: $('invStrainNum'),
  invCapacityNum: $('invCapacityNum'),
  invEmptyNum: $('invEmptyNum'),
  invCountText: $('invCountText'),
  invExportBtn: $('invExportBtn'),
  invSearch: $('invSearch'),
  invBoxFilter: $('invBoxFilter'),
  invFreezerFilter: $('invFreezerFilter'),
  invSort: $('invSort'),
  invTbody: $('invTbody'),

  boxIndex: $('boxIndex'),
  boxTitle: $('boxTitle'),
  boxNote: $('boxNote'),
  boxMeta: $('boxMeta'),
  editBoxBtn: $('editBoxBtn'),
  deleteBoxBtn: $('deleteBoxBtn'),
  ringValue: $('ringValue'),
  ringText: $('ringText'),
  occupiedNum: $('occupiedNum'),
  emptyNum: $('emptyNum'),
  plateScroll: $('plateScroll'),
  plateScrollHint: $('plateScrollHint'),
  plateGrid: $('plateGrid'),
  plateSerial: $('plateSerial'),

  drawerOverlay: $('drawerOverlay'),
  slotDrawer: $('slotDrawer'),
  drawerSlotNo: $('drawerSlotNo'),
  drawerBoxName: $('drawerBoxName'),
  drawerTitle: $('drawerTitle'),
  drawerStatus: $('drawerStatus'),
  drawerClose: $('drawerClose'),
  slotForm: $('slotForm'),
  strainNameField: $('strainNameField'),
  strainName: $('strainName'),
  strainNameError: $('strainNameError'),
  speciesField: $('speciesField'),
  species: $('species'),
  speciesAlias: $('speciesAlias'),
  speciesCombo: $('speciesCombo'),
  speciesToggle: $('speciesToggle'),
  speciesMenu: $('speciesMenu'),
  storageDate: $('storageDate'),
  notes: $('notes'),
  notesCount: $('notesCount'),
  clearSlotBtn: $('clearSlotBtn'),
  cancelSlotBtn: $('cancelSlotBtn'),
  saveNextBtn: $('saveNextBtn'),
  saveSlotBtn: $('saveSlotBtn'),
  drawerUpdated: $('drawerUpdated'),
  drawerTransfer: $('drawerTransfer'),
  moveSlotBtn: $('moveSlotBtn'),
  copySlotBtn: $('copySlotBtn'),

  boxModal: $('boxModal'),
  boxModalClose: $('boxModalClose'),
  boxModalTitle: $('boxModalTitle'),
  boxModalDesc: $('boxModalDesc'),
  boxForm: $('boxForm'),
  boxFormMode: $('boxFormMode'),
  boxNameField: $('boxNameField'),
  boxNameInput: $('boxNameInput'),
  boxNameError: $('boxNameError'),
  boxNoteInput: $('boxNoteInput'),
  boxCancelBtn: $('boxCancelBtn'),
  boxSubmitBtn: $('boxSubmitBtn'),

  transferModal: $('transferModal'),
  transferModalClose: $('transferModalClose'),
  transferIcon: $('transferIcon'),
  transferTitle: $('transferTitle'),
  transferDesc: $('transferDesc'),
  transferForm: $('transferForm'),
  transferBoxSelect: $('transferBoxSelect'),
  transferGrid: $('transferGrid'),
  transferStats: $('transferStats'),
  transferPick: $('transferPick'),
  transferError: $('transferError'),
  transferCancelBtn: $('transferCancelBtn'),
  transferSubmitBtn: $('transferSubmitBtn'),

  confirmModal: $('confirmModal'),
  confirmTitle: $('confirmTitle'),
  confirmDesc: $('confirmDesc'),
  confirmOk: $('confirmOk'),
  confirmCancel: $('confirmCancel'),

  toastRegion: $('toastRegion'),
  syncBar: $('syncBar'),
};

const state = {
  view: 'box',
  boxes: [],
  stats: { boxes: 0, strains: 0, capacity: 0, empty: 0 },
  box: null,
  activeBoxId: null,
  highlight: null,
  animateSlot: null,
  initialLoading: true,
  pageError: '',
  boxSeq: 0,
  syncCount: 0,

  drawerSlot: null,
  savingSlot: false,

  speciesCombo: {
    open: false,
    query: '',
    items: [],
    activeIndex: -1,
  },

  boxFormMode: 'create',
  editedBox: null,
  boxFormBusy: false,

  confirmAction: null,
  confirmBusy: false,
  confirmLabels: { idle: '确认', busy: '处理中…' },

  inventory: {
    items: [],
    loading: false,
    loaded: false,
    error: '',
    q: '',
    boxFilter: '',
    freezerFilter: '',
    sort: 'default',
    seq: 0,
    boxOptionsKey: '',
  },

  transfer: {
    open: false,
    mode: 'move',
    sourceBoxId: '',
    sourceSlot: null,
    record: null,
    targetBoxId: '',
    targetSlot: null,
    targetDetail: null,
    detailLoading: false,
    detailSeq: 0,
    busy: false,
    armed: false,
    error: '',
  },

  search: {
    open: false,
    scope: 'all',
    results: [],
    matchedBoxes: [],
    shownQuery: '',
    shownKey: '',
    total: 0,
    loading: false,
    error: '',
    seq: 0,
    timer: null,
  },
};

const ICONS = {
  search: '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.2-3.2"/></svg>',
  alert: '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M12 8v5M12 16.5v.1"/><path d="M10.3 4.9 3.2 17a2 2 0 0 0 1.7 3h14.2a2 2 0 0 0 1.7-3L13.7 4.9a2 2 0 0 0-3.4 0Z"/></svg>',
  check: '<svg viewBox="0 0 24 24" width="13" height="13" aria-hidden="true"><path d="m5 12.5 4.2 4L19 7"/></svg>',
  bang: '<svg viewBox="0 0 24 24" width="13" height="13" aria-hidden="true"><path d="M12 7v6M12 16.5v.1"/></svg>',
  resultArrow: '<svg class="result-arrow" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M5 12h14m0 0-5-5m5 5-5 5"/></svg>',
};

/* --------------------------------------------------------------------------
   Small utilities
   -------------------------------------------------------------------------- */

function pad2(n) {
  return String(n).padStart(2, '0');
}

function escapeHtml(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[ch]));
}

function truncate(value, max) {
  const chars = Array.from(String(value == null ? '' : value));
  return chars.length > max ? chars.slice(0, max).join('') + '…' : chars.join('');
}

function highlightText(text, query) {
  const str = String(text == null ? '' : text);
  const q = String(query == null ? '' : query).trim();
  if (!q) return escapeHtml(str);
  const lower = str.toLowerCase();
  const needle = q.toLowerCase();
  let pos = 0;
  let out = '';
  while (pos < str.length) {
    const found = lower.indexOf(needle, pos);
    if (found === -1) {
      out += escapeHtml(str.slice(pos));
      break;
    }
    out += escapeHtml(str.slice(pos, found));
    out += '<mark>' + escapeHtml(str.slice(found, found + needle.length)) + '</mark>';
    pos = found + needle.length;
  }
  return out;
}

function formatDate(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`;
}

function formatDateTime(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return `${d.getMonth() + 1}月${d.getDate()}日 ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function todayLocalISO() {
  const d = new Date();
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function daysSinceDate(dateStr) {
  if (!dateStr) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr));
  if (!m) return null;
  const start = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (Number.isNaN(start.getTime())) return null;
  const nowDate = new Date();
  const today = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate());
  return Math.round((today - start) / 86400000);
}

function buildDrawerUpdated(rec) {
  const parts = [];
  const days = daysSinceDate(rec.storageDate);
  if (days !== null) {
    if (days > 0) parts.push(`已保藏 ${days} 天`);
    else if (days === 0) parts.push('今天登记保藏');
  }
  parts.push(`最近更新于 ${formatDateTime(rec.updatedAt)}`);
  return parts.join(' · ');
}

function formatCsvTime(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function csvEscape(value) {
  const text = String(value == null ? '' : value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function triggerDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1200);
}

function rememberBox(id) {
  try {
    localStorage.setItem(LAST_BOX_KEY, id);
  } catch (err) { /* storage can be unavailable in private mode */ }
}

function readLastBox() {
  try {
    return localStorage.getItem(LAST_BOX_KEY);
  } catch (err) {
    return null;
  }
}

function setHash(boxId, slot, view = 'box') {
  let next = '';
  if (view === 'freezer') next = boxId ? `#/freezer/${encodeURIComponent(boxId)}` : '#/freezer';
  else if (view === 'inventory') next = '#/inventory';
  else if (boxId) next = `#/box/${encodeURIComponent(boxId)}${slot ? `/slot/${slot}` : ''}`;
  const target = next || (location.pathname + location.search);
  if (next && location.hash !== next) {
    history.replaceState(null, '', target);
  } else if (!next && location.hash) {
    history.replaceState(null, '', target);
  }
}

function parseHash() {
  const freezer = location.hash.match(/^#\/freezer(?:\/([A-Za-z0-9_-]+))?\/?$/i);
  if (freezer) return { view: 'freezer', boxId: freezer[1] };
  if (/^#\/inventory\/?$/i.test(location.hash)) {
    return { view: 'inventory', boxId: null, slot: null };
  }
  const m = location.hash.match(/^#\/box\/([^/]+)(?:\/slot\/(\d+))?$/);
  if (!m) return { view: null, boxId: null, slot: null };
  let boxId = m[1];
  try {
    boxId = decodeURIComponent(m[1]);
  } catch (err) { /* keep raw */ }
  const slot = m[2] ? Number(m[2]) : null;
  return {
    view: 'box',
    boxId,
    slot: Number.isInteger(slot) && slot >= 1 && slot <= SLOT_COUNT ? slot : null,
  };
}

/* --------------------------------------------------------------------------
   API + feedback
   -------------------------------------------------------------------------- */

async function api(path, options = {}) {
  const { method = 'GET', body } = options;
  let res;
  try {
    res = await fetch(path, {
      method,
      headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch (err) {
    const e = new Error('无法连接到保存服务，请检查网络后重试');
    e.network = true;
    throw e;
  }
  let data = null;
  try {
    data = await res.json();
  } catch (err) { /* some errors may have no JSON body */ }
  if (!res.ok) {
    const message = data && data.error && data.error.message
      ? data.error.message
      : `请求没有完成（${res.status}），请稍后重试`;
    const e = new Error(message);
    e.status = res.status;
    e.code = data && data.error ? data.error.code : '';
    throw e;
  }
  return data;
}

function friendlyError(err) {
  return err && err.message ? err.message : '操作没有完成，请稍后重试';
}

function toast(message, type = 'success') {
  const item = document.createElement('div');
  item.className = `toast${type === 'error' ? ' error' : ''}`;
  item.setAttribute('role', type === 'error' ? 'alert' : 'status');
  item.innerHTML = `<span class="toast-icon" aria-hidden="true">${type === 'error' ? ICONS.bang : ICONS.check}</span><span>${escapeHtml(message)}</span>`;
  els.toastRegion.appendChild(item);
  while (els.toastRegion.children.length > 3) {
    els.toastRegion.firstElementChild.remove();
  }
  const remove = () => {
    if (!item.isConnected) return;
    item.classList.add('is-leaving');
    setTimeout(() => item.remove(), 240);
  };
  setTimeout(remove, type === 'error' ? 4300 : 3000);
}

function beginSync() {
  state.syncCount += 1;
  els.syncBar.classList.add('active');
}

function endSync() {
  state.syncCount = Math.max(0, state.syncCount - 1);
  if (state.syncCount === 0) els.syncBar.classList.remove('active');
}

/* --------------------------------------------------------------------------
   Rendering — shell
   -------------------------------------------------------------------------- */

function applyOverview(data) {
  if (Array.isArray(data.boxes)) state.boxes = data.boxes;
  if (data.stats) state.stats = data.stats;
  Freezer.update(data);
}

function setPageError(message) {
  state.pageError = message || '';
  els.errorBanner.hidden = !state.pageError;
  els.errorBannerText.textContent = state.pageError;
}

function renderAll() {
  if (state.search.scope === 'current' && (!state.box || state.view !== 'box')) {
    state.search.scope = 'all';
  }
  renderSidebar();
  renderWorkspace();
  Freezer.renderNavigation();
  renderInventoryView();
  updateScopeTab();
}

function renderSidebar() {
  const s = state.stats;
  els.sideBoxCount.textContent = String(state.boxes.length);

  if (!state.boxes.length) {
    els.boxList.innerHTML = '<div class="side-empty">还没有保种盒<br><span>点击上方 ＋ 新建保种盒</span></div>';
  } else {
    els.boxList.innerHTML = state.boxes.map((box, idx) => {
      const pct = Math.round((box.occupied / SLOT_COUNT) * 100);
      const full = box.occupied >= SLOT_COUNT;
      const active = state.view === 'box' && box.id === state.activeBoxId;
      return `
        <button type="button" class="box-item${active ? ' active' : ''}${full ? ' full' : ''}" data-box-id="${escapeHtml(box.id)}" title="${escapeHtml(box.name)}"${active ? ' aria-current="true"' : ''}>
          <span class="box-index">${pad2(idx + 1)}</span>
          <span class="box-info">
            <span class="box-name">${escapeHtml(box.name)}</span>
            <span class="box-sub"><span>${box.occupied} / ${SLOT_COUNT} 格</span><span class="box-pct" title="${escapeHtml(Freezer.address(box.location))}">${escapeHtml(Freezer.shortAddress(box.location))}</span></span>
            <span class="box-progress" aria-hidden="true"><i style="width:${pct}%"></i></span>
          </span>
        </button>`;
    }).join('');
  }

  const invActive = state.view === 'inventory';
  els.navInventory.classList.toggle('active', invActive);
  els.navInventory.setAttribute('aria-pressed', invActive ? 'true' : 'false');
  els.navInventorySub.textContent = s.boxes ? `${s.strains} 株菌株 · ${s.boxes} 个盒` : '暂无记录';

  els.sideSummary.textContent = s.boxes
    ? `共 ${s.boxes} 个保种盒 · ${s.strains} 株菌株`
    : '还没有保种记录';

  if (state.boxes.length) {
    requestAnimationFrame(() => {
      const active = els.boxList.querySelector('.box-item.active');
      if (active) active.scrollIntoView({ block: 'nearest' });
    });
  }
}

function renderWorkspace() {
  const isInventory = state.view === 'inventory';
  const hasBox = !!state.box;
  const hasBoxes = state.boxes.length > 0;

  els.loadingState.hidden = !state.initialLoading;
  els.inventoryView.hidden = state.initialLoading || !isInventory;
  els.workspace.hidden = state.initialLoading || state.view !== 'box' || !hasBox;
  els.welcome.hidden = state.initialLoading || state.view !== 'box' || hasBox || hasBoxes || !!state.pageError;

  if (state.initialLoading || isInventory || !hasBox) {
    if (!state.initialLoading && isInventory) {
      document.title = '菌株总清单 · 菌藏';
    } else if (!state.initialLoading && !hasBoxes && !state.pageError) {
      document.title = '菌藏 · 菌株保种盒';
    }
    return;
  }

  renderHero();
  renderPlate();
  requestAnimationFrame(updateScrollHint);
}

function updateScrollHint() {
  if (!els.plateScrollHint) return;
  if (!state.box || els.workspace.hidden) {
    els.plateScrollHint.hidden = true;
    return;
  }
  els.plateScrollHint.hidden = els.plateScroll.scrollWidth <= els.plateScroll.clientWidth + 2;
}

function renderHero() {
  const box = state.box;
  const idx = state.boxes.findIndex((b) => b.id === box.id);
  const occupied = typeof box.occupied === 'number' ? box.occupied : box.slots.length;
  const pct = Math.round((occupied / SLOT_COUNT) * 100);

  els.boxIndex.textContent = `保种盒 ${pad2(idx >= 0 ? idx + 1 : 1)}`;
  els.boxTitle.textContent = box.name;
  $('boxLocation').innerHTML = Freezer.locationButton(box.location, '未定位 · 选择冰箱位置');
  $('boxLocation').title = box.location ? '查看冰箱位置 ' + Freezer.code(box.location) : '选择冰箱位置';
  els.boxNote.textContent = box.note || '';
  els.boxNote.hidden = !box.note;

  const meta = [`创建于 ${formatDate(box.createdAt)}`];
  if (box.updatedAt && box.updatedAt !== box.createdAt) {
    meta.push(`最近更新 ${formatDateTime(box.updatedAt)}`);
  }
  els.boxMeta.innerHTML = meta.map((part) => `<span>${escapeHtml(part)}</span>`).join('<span class="meta-sep" aria-hidden="true"></span>');

  els.occupiedNum.textContent = String(occupied);
  els.emptyNum.textContent = occupied >= SLOT_COUNT ? '81 格全部用满' : `${SLOT_COUNT - occupied} 格空置`;
  els.ringText.textContent = `${pct}%`;
  els.ringValue.style.strokeDashoffset = String(RING_CIRCUMFERENCE * (1 - occupied / SLOT_COUNT));
  els.plateSerial.textContent = `NO. ${pad2(idx >= 0 ? idx + 1 : 1)}`;
  document.title = `${box.name} · 菌藏`;
}

function renderPlate() {
  const box = state.box;
  if (!box) return;
  const bySlot = new Map(box.slots.map((rec) => [rec.slot, rec]));
  const highlight = state.highlight;
  const popSlot = state.animateSlot;
  let html = '';

  for (let i = 1; i <= SLOT_COUNT; i += 1) {
    const rec = bySlot.get(i);
    const hit = !!(highlight && highlight.boxId === box.id && highlight.slot === i);
    const pop = popSlot === i;
    if (rec) {
      html += `
        <button type="button" class="slot occupied${hit ? ' hit' : ''}${pop ? ' pop' : ''}" data-slot="${i}" title="第 ${i} 格 · ${escapeHtml(rec.strainName)}" aria-label="第 ${i} 格，${escapeHtml(rec.strainName)}${rec.species ? '，' + escapeHtml(rec.species) : ''}，点击编辑">
          <span class="slot-no">${pad2(i)}</span>
          <span class="slot-name">${escapeHtml(rec.strainName)}</span>
          ${rec.species ? `<span class="slot-species">${escapeHtml(rec.species)}</span>` : ''}
        </button>`;
    } else {
      html += `
        <button type="button" class="slot empty${hit ? ' hit' : ''}" data-slot="${i}" title="第 ${i} 格 · 空位" aria-label="第 ${i} 格，空位，点击登记菌株">
          <span class="slot-no">${pad2(i)}</span>
          <span class="slot-plus" aria-hidden="true">+</span>
        </button>`;
    }
  }

  els.plateGrid.innerHTML = html;
  state.animateSlot = null;
}

/* --------------------------------------------------------------------------
   Loading + selecting boxes
   -------------------------------------------------------------------------- */

async function loadInitial() {
  state.boxSeq += 1;
  state.initialLoading = true;
  state.pageError = '';
  state.box = null;
  state.highlight = null;
  setPageError('');
  renderAll();

  try {
    const data = await api('/api/boxes');
    applyOverview(data);

    const hash = parseHash();
    if (!hash.view || hash.view === 'freezer') {
      state.view = 'freezer';
      state.activeBoxId = null;
      state.initialLoading = false;
      Freezer.focusBox(hash.boxId);
      renderAll();
      els.content.scrollTo({ top: 0, behavior: 'auto' });
      return;
    }
    if (hash.view === 'inventory') {
      state.view = 'inventory';
      state.activeBoxId = null;
      state.initialLoading = false;
      state.inventory.loading = true;
      renderAll();
      els.content.scrollTo({ top: 0, behavior: 'auto' });
      await loadInventory();
      return;
    }

    state.view = 'box';
    const has = (id) => id && state.boxes.some((b) => b.id === id);
    let targetId = null;
    if (has(hash.boxId)) targetId = hash.boxId;
    else if (has(readLastBox())) targetId = readLastBox();
    else if (state.boxes.length) targetId = state.boxes[0].id;

    state.activeBoxId = targetId;
    if (targetId) {
      const detail = await api(`/api/boxes/${encodeURIComponent(targetId)}?overview=1`);
      applyOverview(detail);
      state.box = detail.box;
      rememberBox(targetId);
    }

    state.initialLoading = false;
    renderAll();

    if (targetId) {
      setHash(targetId, null);
      if (hash.boxId === targetId && hash.slot) openDrawer(hash.slot);
    } else {
      setHash(null);
    }
  } catch (err) {
    state.initialLoading = false;
    setPageError(friendlyError(err));
    renderAll();
  }
}

function checkSearchHit(box, expected) {
  const record = box.slots.find(r => r.slot === expected.slot);
  if (record && ['strainName','species','storageDate','notes','updatedAt'].every(k =>
    (record[k] || '') === (expected[k] || ''))) return true;
  toast('该格记录已变更，请重新搜索。', 'error');
  return false;
}

async function selectBox(boxId, options = {}) {
  if (!boxId) return;
  if (state.savingSlot) {
    toast('正在保存菌株记录，请稍候', 'error');
    return;
  }
  const seq = ++state.boxSeq;
  const sameBox = !!(state.box && state.box.id === boxId);
  try {
    const data = await api(`/api/boxes/${encodeURIComponent(boxId)}?overview=1`);
    if (seq !== state.boxSeq) return;
    if (options.expected && !checkSearchHit(data.box, options.expected)) {
      if (state.view === 'inventory') await loadInventory();
      return;
    }
    applyOverview(data);

    const hadDrawer = !!state.drawerSlot;
    if (hadDrawer) closeDrawer({ skipHistory: true, force: true });

    state.view = 'box';
    state.box = data.box;
    state.activeBoxId = boxId;
    state.highlight = options.fromSearch && options.slot ? { boxId, slot: options.slot } : null;
    rememberBox(boxId);
    setHash(boxId, options.slot || null);
    renderAll();
    closeSidebar();

    els.content.scrollTo({
      top: 0,
      behavior: (!options.fromSearch && !reducedMotion.matches) ? 'smooth' : 'auto',
    });

    if (options.slot) {
      openDrawer(options.slot, { skipHistory: true });
      if (options.fromSearch) {
        requestAnimationFrame(() => {
          setTimeout(() => {
            const hit = els.plateGrid.querySelector('.slot.hit');
            if (hit) hit.scrollIntoView({
              block: 'center',
              inline: 'nearest',
              behavior: reducedMotion.matches ? 'auto' : 'smooth',
            });
          }, 70);
        });
      }
    }

    if (!sameBox || options.fromSearch) {
      if (state.search.open) runSearch();
    }
  } catch (err) {
    if (seq !== state.boxSeq) return;
    if (err.status === 404) {
      toast('这个保种盒已不存在，正在刷新列表', 'error');
      await loadInitial();
    } else {
      toast(friendlyError(err), 'error');
    }
  }
}

function refreshSearchIfOpen() {
  if (state.search.open) {
    clearTimeout(state.search.timer);
    runSearch();
  }
}

/* --------------------------------------------------------------------------
   Inventory view (all strains)
   -------------------------------------------------------------------------- */

async function selectInventory() {
  if (state.savingSlot) {
    toast('正在保存菌株记录，请稍候', 'error');
    return;
  }
  const wasInventory = state.view === 'inventory';
  state.view = 'inventory';
  state.boxSeq += 1;
  if (state.drawerSlot) closeDrawer({ skipHistory: true, force: true });
  closeSearchPanel();
  setHash(null, null, 'inventory');
  closeSidebar({ restoreFocus: false });
  state.inventory.loading = true;
  renderAll();
  if (!wasInventory) els.content.scrollTo({ top: 0, behavior: 'auto' });
  await loadInventory();
}

async function loadInventory() {
  const inv = state.inventory;
  const seq = ++inv.seq;
  inv.loading = true;
  inv.error = '';
  renderInventoryView();
  try {
    const data = await api('/api/strains');
    if (seq !== inv.seq || state.view !== 'inventory') return;
    applyOverview(data);
    inv.items = Array.isArray(data.items) ? data.items : [];
    inv.loading = false;
    inv.loaded = true;
    inv.error = '';
    renderAll();
  } catch (err) {
    if (seq !== inv.seq || state.view !== 'inventory') return;
    inv.loading = false;
    inv.error = friendlyError(err);
    renderInventoryView();
  }
}

function inventoryBoxCounts() {
  const counts = new Map();
  for (const r of state.inventory.items) {
    counts.set(r.boxId, (counts.get(r.boxId) || 0) + 1);
  }
  return counts;
}

function syncInventoryBoxOptions() {
  const inv = state.inventory;
  Freezer.setOptions(els.invFreezerFilter, inv.freezerFilter, false, [
    new Option('全部冰箱', ''), new Option('未定位', '-'),
  ]);
  if (els.invFreezerFilter.selectedIndex === -1) inv.freezerFilter = els.invFreezerFilter.value = '';
  const counts = inventoryBoxCounts();
  const visible = state.boxes.filter(b => !inv.freezerFilter || (b.location?.freezerId || '-') === inv.freezerFilter);
  const key = `${inv.items.length}#${visible.map((b) => `${b.id}:${b.name}:${counts.get(b.id) || 0}`).join('|')}`;
  if (inv.boxFilter && !visible.some((b) => b.id === inv.boxFilter)) {
    inv.boxFilter = '';
  }
  if (inv.boxOptionsKey === key) {
    els.invBoxFilter.value = inv.boxFilter;
    return;
  }
  const options = ['<option value="">全部保种盒</option>'];
  state.boxes.forEach((box, idx) => {
    if (inv.freezerFilter && (box.location?.freezerId || '-') !== inv.freezerFilter) return;
    options.push(`<option value="${escapeHtml(box.id)}">${pad2(idx + 1)} · ${escapeHtml(box.name)}（${counts.get(box.id) || 0} 株）</option>`);
  });
  els.invBoxFilter.innerHTML = options.join('');
  els.invBoxFilter.value = inv.boxFilter;
  inv.boxOptionsKey = key;
}

function filteredInventory() {
  const inv = state.inventory;
  const q = inv.q.trim().toLowerCase();
  const boxIndex = new Map(state.boxes.map((b, i) => [b.id, i]));
  let list = inv.items.slice();

  if (inv.freezerFilter) list = list.filter(r => (r.location?.freezerId || '-') === inv.freezerFilter);
  if (inv.boxFilter) list = list.filter((r) => r.boxId === inv.boxFilter);
  if (q) {
    list = list.filter((r) => [r.strainName, r.species, r.notes, r.storageDate, r.boxName, pad2(r.slot), String(r.slot)]
      .map((v) => String(v == null ? '' : v).toLowerCase())
      .join('\n')
      .includes(q) || Freezer.matches(r.location, q));
  }

  const idxOf = (r) => (boxIndex.has(r.boxId) ? boxIndex.get(r.boxId) : 1e9);
  const byDefault = (a, b) => (idxOf(a) - idxOf(b)) || (a.slot - b.slot);
  const byDate = (a, b, dir) => {
    const av = a.storageDate || '';
    const bv = b.storageDate || '';
    if (!av && !bv) return byDefault(a, b);
    if (!av) return 1;
    if (!bv) return -1;
    return (dir * av.localeCompare(bv)) || byDefault(a, b);
  };

  switch (inv.sort) {
    case 'freezer':
      list.sort((a, b) => Freezer.compare(a.location, b.location) || byDefault(a, b));
      break;
    case 'updated':
      list.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')) || byDefault(a, b));
      break;
    case 'date-desc':
      list.sort((a, b) => byDate(a, b, -1));
      break;
    case 'date-asc':
      list.sort((a, b) => byDate(a, b, 1));
      break;
    case 'name':
      list.sort((a, b) => a.strainName.localeCompare(b.strainName, 'zh-Hans-CN', { numeric: true, sensitivity: 'base' }) || byDefault(a, b));
      break;
    default:
      list.sort(byDefault);
  }
  return list;
}

function renderInventoryView() {
  if (els.inventoryView.hidden) return;
  const s = state.stats;
  const inv = state.inventory;
  const capacity = s.capacity || 0;
  const pct = capacity > 0 ? Math.round((s.strains / capacity) * 100) : 0;

  els.invMeta.innerHTML = [
    `${s.boxes} 个保种盒`,
    `${s.strains} 株菌株`,
    `总容量 ${capacity} 格`,
  ].map((part) => `<span>${escapeHtml(part)}</span>`).join('<span class="meta-sep" aria-hidden="true"></span>');

  els.invStrainNum.textContent = String(s.strains);
  els.invCapacityNum.textContent = `/ ${capacity} 格`;
  els.invEmptyNum.textContent = s.boxes ? `${Math.max(0, capacity - s.strains)} 格空置` : '还没有保种盒';
  els.invRingText.textContent = `${pct}%`;
  els.invRingValue.style.strokeDashoffset = String(RING_CIRCUMFERENCE * (1 - (capacity ? s.strains / capacity : 0)));

  if (els.invSort.value !== inv.sort) els.invSort.value = inv.sort;
  syncInventoryBoxOptions();
  renderInventoryRows();
}

function invStateRow(inner) {
  return `<tr class="inv-state-row"><td colspan="8"><div class="inv-state">${inner}</div></td></tr>`;
}

function renderInventoryRows() {
  const inv = state.inventory;
  const total = inv.items.length;
  const filtered = filteredInventory();

  if (inv.loading) {
    els.invCountText.textContent = '正在读取菌株记录…';
  } else if (inv.error) {
    els.invCountText.textContent = '清单读取失败';
  } else if (!inv.loaded) {
    els.invCountText.textContent = '清单尚未读取';
  } else if (!total) {
    els.invCountText.textContent = '还没有菌株记录';
  } else {
    const filteredOn = !!(inv.q.trim() || inv.boxFilter || inv.freezerFilter);
    els.invCountText.textContent = filteredOn
      ? `筛选出 ${filtered.length} 株 · 全部共 ${total} 株`
      : `共 ${total} 株菌株 · 分布在 ${state.boxes.length} 个保种盒`;
  }

  els.invExportBtn.disabled = inv.loading || !!inv.error || !inv.loaded || filtered.length === 0;

  if (inv.loading) {
    els.invTbody.innerHTML = invStateRow('<span class="mini-spinner" aria-hidden="true"></span><p>正在读取菌株记录…</p>');
    return;
  }
  if (inv.error) {
    els.invTbody.innerHTML = invStateRow(`<strong>清单读取失败</strong><p>${escapeHtml(inv.error)}</p><button type="button" class="btn btn-ghost btn-sm" data-inv-retry>重新读取</button>`);
    return;
  }
  if (!inv.loaded) {
    els.invTbody.innerHTML = invStateRow('<strong>清单尚未读取</strong><p>点击下方按钮重新读取菌株清单。</p><button type="button" class="btn btn-ghost btn-sm" data-inv-retry>重新读取</button>');
    return;
  }
  if (!total) {
    els.invTbody.innerHTML = invStateRow('<strong>还没有菌株记录</strong><p>打开任意保种盒，点击 9×9 网格里的空位登记第一株菌；登记后会自动汇总到这里。</p><button type="button" class="btn btn-primary btn-sm" data-inv-add>新建保种盒</button>');
    return;
  }
  if (!filtered.length) {
    els.invTbody.innerHTML = invStateRow('<strong>没有符合条件的菌株</strong><p>换个关键词，或清除筛选条件后再看看。</p><button type="button" class="btn btn-ghost btn-sm" data-inv-clear>清除筛选</button>');
    return;
  }

  const q = inv.q.trim();
  const boxIndex = new Map(state.boxes.map((b, i) => [b.id, i]));
  els.invTbody.innerHTML = filtered.map((r) => {
    const idx = boxIndex.has(r.boxId) ? boxIndex.get(r.boxId) : -1;
    const notesFull = r.notes || '';
    const notesShort = truncate(notesFull, 42);
    const speciesShort = truncate(r.species || '', 28);
    return `
      <tr class="inv-row" tabindex="0" data-inv-box="${escapeHtml(r.boxId)}" data-inv-slot="${r.slot}" aria-label="打开「${escapeHtml(r.boxName)}」第 ${r.slot} 格，${escapeHtml(r.strainName)}">
        <td class="inv-box"><span class="inv-box-badge">${idx >= 0 ? pad2(idx + 1) : '—'}</span><span class="inv-box-name">${highlightText(r.boxName, q)}</span>
          <span class="fz-inv-location" title="${Freezer.code(r.location)}">${escapeHtml(Freezer.address(r.location))}</span>
        </td>
        <td class="inv-position"><span class="inv-slot">${pad2(r.slot)}</span></td>
        <td class="inv-name">${highlightText(r.strainName, q)}</td>
        <td class="inv-species"${r.species ? ` title="${escapeHtml(r.species)}"` : ''}>${r.species ? highlightText(speciesShort, q) : '<span class="inv-dash">—</span>'}</td>
        <td class="inv-date">${r.storageDate ? escapeHtml(r.storageDate) : '<span class="inv-dash">—</span>'}</td>
        <td class="inv-notes">${notesFull ? `<span title="${escapeHtml(notesFull)}">${highlightText(notesShort, q)}</span>` : '<span class="inv-dash">—</span>'}</td>
        <td class="inv-updated">${escapeHtml(formatDateTime(r.updatedAt))}</td>
        <td class="inv-arrow" aria-hidden="true">${ICONS.resultArrow}</td>
      </tr>`;
  }).join('');
}

function openInventoryRow(boxId, slot) {
  if (state.savingSlot) {
    toast('正在保存菌株记录，请稍候', 'error');
    return;
  }
  if (!boxId || !slot) return;
  const expected = state.inventory.items.find(r => r.boxId === boxId && r.slot === slot);
  if (expected) selectBox(boxId, { slot, fromSearch: true, expected });
}

function clearInventoryFilters() {
  const inv = state.inventory;
  inv.q = '';
  inv.boxFilter = '';
  inv.freezerFilter = '';
  syncInventoryBoxOptions();
  els.invSearch.value = '';
  els.invBoxFilter.value = '';
  renderInventoryRows();
}

function exportInventoryCsv() {
  const inv = state.inventory;
  if (inv.loading || inv.error || !inv.loaded) {
    toast('菌株清单还没有读取完成，请稍候', 'error');
    return;
  }
  const rows = filteredInventory();
  if (!rows.length) {
    toast('当前没有可导出的菌株记录', 'error');
    return;
  }
  const header = ['保种盒', '位置', '菌株名称/编号', '物种', '保藏日期', '备注', '最近更新', '冰箱位置', '盒位码', '冰箱名称'];
  const lines = [header.map(csvEscape).join(',')];
  for (const r of rows) {
    lines.push([
      r.boxName,
      r.slot,
      r.strainName,
      r.species || '',
      r.storageDate || '',
      r.notes || '',
      formatCsvTime(r.updatedAt),
      Freezer.address(r.location),
      r.location ? Freezer.code(r.location) : '',
      Freezer.name(r.location),
    ].map(csvEscape).join(','));
  }
  const csv = `\ufeff${lines.join('\r\n')}\r\n`;
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  const now = new Date();
  const filename = `菌藏菌株清单-${now.getFullYear()}${pad2(now.getMonth() + 1)}${pad2(now.getDate())}-${pad2(now.getHours())}${pad2(now.getMinutes())}.csv`;
  triggerDownload(blob, filename);
  toast(`已导出 ${rows.length} 株菌株为 CSV`);
}

/* --------------------------------------------------------------------------
   Sidebar (mobile off-canvas)
   -------------------------------------------------------------------------- */

function isSidebarOpen() {
  return els.sidebar.classList.contains('open');
}

function openSidebar() {
  els.sidebar.classList.add('open');
  els.sidebarBackdrop.classList.add('open');
  els.menuBtn.setAttribute('aria-expanded', 'true');
}

function closeSidebar(options = {}) {
  if (!isSidebarOpen()) return;
  const hadFocus = els.sidebar.contains(document.activeElement);
  els.sidebar.classList.remove('open');
  els.sidebarBackdrop.classList.remove('open');
  els.menuBtn.setAttribute('aria-expanded', 'false');
  if (hadFocus && options.restoreFocus !== false) {
    els.menuBtn.focus({ preventScroll: true });
  }
}

/* --------------------------------------------------------------------------
   Add / edit / delete boxes
   -------------------------------------------------------------------------- */

function setBoxNameError(message) {
  const has = !!message;
  els.boxNameField.classList.toggle('has-error', has);
  els.boxNameError.hidden = !has;
  els.boxNameError.textContent = message || '';
  if (has) els.boxNameInput.setAttribute('aria-invalid', 'true');
  else els.boxNameInput.removeAttribute('aria-invalid');
}

function openBoxModal(mode, location = null) {
  if (mode === 'edit' && !state.box) return;
  state.boxFormMode = mode;
  state.editedBox = mode === 'edit' ? state.box : null;
  state.boxFormBusy = false;
  state.boxSeq += 1;
  els.boxForm.reset();
  setBoxNameError('');
  els.boxFormMode.value = mode;
  Freezer.setDraft(mode === 'edit' ? state.box.location : location);

  if (mode === 'edit') {
    els.boxModalTitle.textContent = '编辑保种盒';
    els.boxModalDesc.textContent = '修改名称、备注或冰箱位置，盒内的菌株记录保持不变。';
    els.boxSubmitBtn.textContent = '保存修改';
    els.boxNameInput.value = state.box.name;
    els.boxNoteInput.value = state.box.note || '';
  } else {
    els.boxModalTitle.textContent = '新建保种盒';
    els.boxModalDesc.textContent = '给保种盒起个容易识别的名字，创建后即可登记 81 个位置。';
    els.boxSubmitBtn.textContent = '创建保种盒';
  }

  els.boxSubmitBtn.disabled = false;
  els.boxCancelBtn.disabled = false;
  els.boxModalClose.disabled = false;
  els.boxModal.classList.add('open');
  els.boxModal.setAttribute('aria-hidden', 'false');
  $('app').inert = true;

  setTimeout(() => {
    if (!els.boxModal.classList.contains('open')) return;
    els.boxNameInput.focus();
    if (mode === 'edit') els.boxNameInput.select();
  }, 80);
}

function closeBoxModal(force = false) {
  if (state.boxFormBusy && !force) return;
  els.boxModal.classList.remove('open');
  els.boxModal.setAttribute('aria-hidden', 'true');
  if (els.boxModal.contains(document.activeElement)) document.activeElement.blur();
  $('app').inert = false;
  state.editedBox = null;
}

async function submitBoxForm(event) {
  event.preventDefault();
  if (state.boxFormBusy) return;

  const name = els.boxNameInput.value.trim().replace(/\s+/g, ' ');
  if (!name) {
    setBoxNameError('请填写保种盒名称');
    els.boxNameInput.focus();
    return;
  }
  setBoxNameError('');
  const note = els.boxNoteInput.value.trim();
  const body = { name, note, ...Freezer.formFields() };
  const mode = state.boxFormMode;
  const idleLabel = mode === 'edit' ? '保存修改' : '创建保种盒';
  const busyLabel = mode === 'edit' ? '保存中…' : '创建中…';

  state.boxFormBusy = true;
  els.boxForm.inert = true;
  state.boxSeq += 1;
  els.boxSubmitBtn.disabled = true;
  els.boxCancelBtn.disabled = true;
  els.boxModalClose.disabled = true;
  els.boxSubmitBtn.textContent = busyLabel;
  beginSync();

  try {
    let data;
    if (mode === 'edit') {
      data = await api(`/api/boxes/${encodeURIComponent(state.editedBox.id)}`, {
        method: 'PATCH',
        body,
      });
    } else {
      data = await api('/api/boxes', {
        method: 'POST',
        body,
      });
    }
    applyOverview(data);
    state.view = 'box';
    state.box = data.box;
    if (!state.box.slots) state.box.slots = [];
    state.activeBoxId = data.box.id;
    state.highlight = null;
    rememberBox(data.box.id);
    closeBoxModal(true);
    setHash(data.box.id, null);
    renderAll();
    els.content.scrollTo({ top: 0, behavior: reducedMotion.matches ? 'auto' : 'smooth' });
    toast(mode === 'edit' ? `已更新保种盒「${name}」` : `已创建保种盒「${name}」`);
    refreshSearchIfOpen();
  } catch (err) {
    if (err.code?.includes('location')) {
      await Freezer.refresh().catch(() => {});
      if (err.code === 'location_changed' && state.editedBox) {
        const actual = state.boxes.find(b => b.id === state.editedBox.id);
        if (actual) {
          state.editedBox.location = actual.location;
          Freezer.setDraft(actual.location);
          renderHero();
        }
      }
      $('boxLocationError').textContent = friendlyError(err);
      $('boxLocationError').hidden = false;
      requestAnimationFrame(() => $('boxLocationPick').focus());
    } else {
      setBoxNameError(friendlyError(err));
      requestAnimationFrame(() => els.boxNameInput.focus());
    }
  } finally {
    endSync();
    state.boxFormBusy = false;
    els.boxForm.inert = false;
    els.boxSubmitBtn.disabled = false;
    els.boxCancelBtn.disabled = false;
    els.boxModalClose.disabled = false;
    els.boxSubmitBtn.textContent = idleLabel;
  }
}

function requestDeleteBox() {
  if (!state.box) return;
  if (state.savingSlot) {
    toast('正在保存菌株记录，请稍候', 'error');
    return;
  }
  const box = state.box;
  const occupied = typeof box.occupied === 'number' ? box.occupied : box.slots.length;
  openConfirm({
    title: `删除保种盒「${box.name}」？`,
    desc: occupied > 0
      ? `盒内 ${occupied} 株菌株记录会连同保种盒一起永久删除，且无法恢复。`
      : '这个保种盒还没有菌株记录。删除后无法恢复。',
    okLabel: '删除保种盒',
    busyLabel: '正在删除…',
    onConfirm: async () => {
      beginSync();
      try {
        const data = await api(`/api/boxes/${encodeURIComponent(box.id)}`, { method: 'DELETE' });
        const oldIndex = state.boxes.findIndex((b) => b.id === box.id);
        state.boxSeq += 1;
        applyOverview(data);
        closeConfirm(true);
        if (state.drawerSlot) closeDrawer({ skipHistory: true, force: true });
        state.box = null;
        state.activeBoxId = null;
        state.highlight = null;
        if (state.search.scope === 'current') state.search.scope = 'all';

        if (state.boxes.length) {
          const next = state.boxes[Math.min(Math.max(oldIndex, 0), state.boxes.length - 1)];
          try {
            const detail = await api(`/api/boxes/${encodeURIComponent(next.id)}`);
            state.box = detail.box;
            state.activeBoxId = detail.box.id;
            rememberBox(detail.box.id);
            setHash(detail.box.id, null);
            renderAll();
            els.content.scrollTo({ top: 0, behavior: 'auto' });
          } catch (err) {
            if (err.status === 404) {
              renderAll();
              await loadInitial();
            } else {
              renderAll();
              throw err;
            }
          }
        } else {
          state.view = 'freezer';
          setHash(null, null, 'freezer');
          renderAll();
        }
        toast(`已删除保种盒「${data.deleted && data.deleted.name ? data.deleted.name : box.name}」`);
        refreshSearchIfOpen();
      } finally {
        endSync();
      }
    },
  });
}

/* --------------------------------------------------------------------------
   Slot drawer
   -------------------------------------------------------------------------- */

function setStrainError(message) {
  const has = !!message;
  els.strainNameField.classList.toggle('has-error', has);
  els.strainNameError.hidden = !has;
  els.strainNameError.textContent = message || '';
  if (has) els.strainName.setAttribute('aria-invalid', 'true');
  else els.strainName.removeAttribute('aria-invalid');
}

function setDrawerBusy(busy) {
  state.savingSlot = busy;
  els.saveSlotBtn.disabled = busy;
  els.saveNextBtn.disabled = busy;
  els.clearSlotBtn.disabled = busy;
  els.cancelSlotBtn.disabled = busy;
  els.drawerClose.disabled = busy;
  els.moveSlotBtn.disabled = busy;
  els.copySlotBtn.disabled = busy;
}

/* ---- Species combobox (常见物种下拉 + 可手动输入) ---- */

const SPECIES_OPTIONS = [
  { cn: '酿酒酵母', latin: 'Saccharomyces cerevisiae', aliases: ['yeast', 's. cerevisiae', '出芽酵母', '面包酵母'] },
  { cn: '大肠杆菌', latin: 'Escherichia coli', aliases: ['e. coli', 'e.coli', '大肠埃希氏菌'] },
  { cn: '解脂耶氏酵母', latin: 'Yarrowia lipolytica', aliases: ['y. lipolytica', '解脂酵母', '产油酵母'] },
  { cn: '毕赤酵母', latin: 'Pichia pastoris', aliases: ['komagataella phaffii', 'k. phaffii', '巴斯德毕赤酵母'] },
  { cn: '粟酒裂殖酵母', latin: 'Schizosaccharomyces pombe', aliases: ['s. pombe', '裂殖酵母', '粟酒酵母'] },
  { cn: '粘红酵母', latin: 'Rhodotorula glutinis', aliases: ['r. glutinis', '红酵母'] },
  { cn: '红冬孢酵母', latin: 'Rhodosporidium toruloides', aliases: ['rhodotorula toruloides', 'r. toruloides', '圆红冬孢酵母'] },
  { cn: '三孢布拉氏霉', latin: 'Blakeslea trispora', aliases: ['b. trispora', '三孢布拉霉'] },
  { cn: '黑曲霉', latin: 'Aspergillus niger', aliases: ['a. niger'] },
  { cn: '米曲霉', latin: 'Aspergillus oryzae', aliases: ['a. oryzae'] },
  { cn: '枯草芽孢杆菌', latin: 'Bacillus subtilis', aliases: ['b. subtilis', '枯草杆菌'] },
  { cn: '谷氨酸棒杆菌', latin: 'Corynebacterium glutamicum', aliases: ['c. glutamicum', '谷氨酸棒状杆菌'] },
  { cn: '恶臭假单胞菌', latin: 'Pseudomonas putida', aliases: ['p. putida'] },
  { cn: '运动发酵单胞菌', latin: 'Zymomonas mobilis', aliases: ['z. mobilis'] },
  { cn: '乳酸乳球菌', latin: 'Lactococcus lactis', aliases: ['l. lactis', '乳球菌'] },
  { cn: '植物乳杆菌', latin: 'Lactobacillus plantarum', aliases: ['lactiplantibacillus plantarum', 'l. plantarum'] },
  { cn: '天蓝色链霉菌', latin: 'Streptomyces coelicolor', aliases: ['s. coelicolor', '链霉菌'] },
];

function speciesHaystack(item) {
  return `${item.cn} ${item.latin} ${item.aliases.join(' ')}`.toLowerCase();
}

function filterSpeciesOptions(query) {
  const raw = String(query || '').trim().toLowerCase();
  if (!raw) return SPECIES_OPTIONS.slice();
  const tokens = raw.split(/\s+/).filter(Boolean);
  return SPECIES_OPTIONS.filter((item) => {
    const hay = speciesHaystack(item);
    return tokens.every((tk) => hay.includes(tk));
  });
}

function findSpeciesMatch(value) {
  const v = String(value == null ? '' : value).trim().toLowerCase().replace(/\s+/g, ' ');
  if (!v) return null;
  return SPECIES_OPTIONS.find((item) => (
    item.latin.toLowerCase() === v
    || item.cn.toLowerCase() === v
    || item.aliases.some((alias) => alias.toLowerCase() === v)
  )) || null;
}

function normalizeSpeciesValue(value) {
  const v = String(value == null ? '' : value).trim().replace(/\s+/g, ' ');
  if (!v) return '';
  const hit = findSpeciesMatch(v);
  return hit ? hit.latin : v;
}

function updateSpeciesAlias() {
  if (!els.speciesAlias) return;
  const value = els.species.value.trim();
  els.species.title = value;
  const hit = findSpeciesMatch(value);
  const show = !!hit && value.toLowerCase() !== hit.cn.toLowerCase();
  els.speciesAlias.hidden = !show;
  els.speciesAlias.textContent = show ? hit.cn : '';
  els.speciesAlias.title = show ? `${hit.cn} · ${hit.latin}` : '';
}

function normalizeSpeciesInput() {
  const before = els.species.value;
  const after = normalizeSpeciesValue(before);
  if (after !== before) els.species.value = after;
  updateSpeciesAlias();
}

function renderSpeciesMenu() {
  const combo = state.speciesCombo;
  const q = combo.query;
  const head = `<div class="species-menu-head"><span>${q ? '匹配的常见物种' : '常见物种'}</span><span>${q ? `${combo.items.length} 项` : '点击选择 · 可输入筛选'}</span></div>`;
  if (!combo.items.length) {
    els.speciesMenu.innerHTML = `${head}<div class="species-empty">没有匹配的常见物种<br>可直接保留手动输入的名称</div>`;
    els.species.removeAttribute('aria-activedescendant');
    return;
  }
  const hit = findSpeciesMatch(els.species.value);
  els.speciesMenu.innerHTML = head + combo.items.map((item, index) => {
    const selected = !!hit && hit.latin === item.latin;
    const classes = ['species-option'];
    if (index === combo.activeIndex) classes.push('is-active');
    if (selected) classes.push('is-selected');
    return `<div class="${classes.join(' ')}" role="option" id="species-opt-${index}" data-species-index="${index}" aria-selected="${selected}">
      <span class="species-cn">${highlightText(item.cn, q)}</span>
      <span class="species-latin" title="${escapeHtml(item.latin)}">${highlightText(item.latin, q)}</span>
      <span class="species-check" aria-hidden="true">${selected ? ICONS.check : ''}</span>
    </div>`;
  }).join('');
  if (combo.activeIndex >= 0) {
    els.species.setAttribute('aria-activedescendant', `species-opt-${combo.activeIndex}`);
    const activeEl = els.speciesMenu.querySelector('.species-option.is-active');
    if (activeEl) activeEl.scrollIntoView({ block: 'nearest' });
  } else {
    els.species.removeAttribute('aria-activedescendant');
  }
}

function openSpeciesMenu(options = {}) {
  const filterMode = options.filter === true;
  const query = filterMode ? els.species.value.trim() : '';
  const items = filterSpeciesOptions(query);
  const combo = state.speciesCombo;
  let activeIndex = -1;
  if (query) {
    activeIndex = items.length ? 0 : -1;
  } else {
    const hit = findSpeciesMatch(els.species.value);
    if (hit) activeIndex = items.findIndex((item) => item.latin === hit.latin);
  }
  combo.open = true;
  combo.query = query;
  combo.items = items;
  combo.activeIndex = activeIndex;
  els.speciesMenu.hidden = false;
  els.speciesCombo.classList.add('open');
  els.species.setAttribute('aria-expanded', 'true');
  els.speciesToggle.setAttribute('aria-expanded', 'true');
  renderSpeciesMenu();
}

function closeSpeciesMenu() {
  const combo = state.speciesCombo;
  if (!combo.open) return false;
  combo.open = false;
  combo.query = '';
  combo.items = [];
  combo.activeIndex = -1;
  els.speciesMenu.hidden = true;
  els.speciesMenu.innerHTML = '';
  els.speciesCombo.classList.remove('open');
  els.species.setAttribute('aria-expanded', 'false');
  els.speciesToggle.setAttribute('aria-expanded', 'false');
  els.species.removeAttribute('aria-activedescendant');
  return true;
}

function selectSpeciesIndex(index) {
  const item = state.speciesCombo.items[index];
  if (!item) return false;
  els.species.value = item.latin;
  closeSpeciesMenu();
  updateSpeciesAlias();
  try {
    els.species.focus({ preventScroll: true });
  } catch (err) {
    els.species.focus();
  }
  return true;
}

function moveSpeciesActive(delta) {
  const combo = state.speciesCombo;
  const count = combo.items.length;
  if (!count) return;
  if (combo.activeIndex < 0) combo.activeIndex = delta > 0 ? 0 : count - 1;
  else combo.activeIndex = (combo.activeIndex + delta + count) % count;
  renderSpeciesMenu();
}

function openDrawer(slot, options = {}) {
  if (!state.box) return;
  if (!Number.isInteger(slot) || slot < 1 || slot > SLOT_COUNT) return;
  const rec = state.box.slots.find((s) => s.slot === slot) || null;

  state.drawerSlot = slot;
  els.drawerSlotNo.textContent = pad2(slot);
  els.drawerBoxName.textContent = `保种盒 · ${state.box.name}`;
  Freezer.setDrawerPath(state.box.location, slot);
  els.drawerTitle.textContent = rec ? '编辑菌株记录' : '登记菌株';
  els.drawerStatus.textContent = rec ? '已存菌株' : '空位';
  els.drawerStatus.classList.toggle('occupied', !!rec);

  els.strainName.value = rec ? rec.strainName : '';
  closeSpeciesMenu();
  els.species.value = rec && rec.species ? rec.species : '';
  updateSpeciesAlias();
  els.storageDate.value = rec ? (rec.storageDate || '') : todayLocalISO();
  els.notes.value = rec ? rec.notes : '';
  els.notesCount.textContent = String(els.notes.value.length);

  els.clearSlotBtn.hidden = !rec;
  els.saveSlotBtn.textContent = rec ? '更新记录' : '保存记录';
  els.saveNextBtn.hidden = !!rec;
  els.drawerTransfer.hidden = !rec;
  els.drawerUpdated.hidden = !rec;
  els.drawerUpdated.textContent = rec ? buildDrawerUpdated(rec) : '';

  setStrainError('');
  setDrawerBusy(false);

  els.slotDrawer.classList.add('open');
  els.slotDrawer.setAttribute('aria-hidden', 'false');
  els.drawerOverlay.classList.add('open');

  if (!options.skipHistory) setHash(state.box.id, slot);

  setTimeout(() => {
    if (!els.slotDrawer.classList.contains('open')) return;
    try {
      els.strainName.focus({ preventScroll: true });
    } catch (err) {
      els.strainName.focus();
    }
  }, reducedMotion.matches ? 0 : 130);
}

function closeDrawer(options = {}) {
  if (state.savingSlot && !options.force) return;
  if (state.transfer.open) closeTransferModal(true);
  closeSpeciesMenu();
  const wasOpen = els.slotDrawer.classList.contains('open');
  els.slotDrawer.classList.remove('open');
  els.slotDrawer.setAttribute('aria-hidden', 'true');
  els.drawerOverlay.classList.remove('open');
  state.drawerSlot = null;

  if (!options.skipHistory && state.box) setHash(state.box.id, null);
  if (wasOpen && els.slotDrawer.contains(document.activeElement)) {
    document.activeElement.blur();
  }
}

async function submitSlotForm(event) {
  event.preventDefault();
  if (state.savingSlot || !state.box || !state.drawerSlot) return;

  const strainName = els.strainName.value.trim().replace(/\s+/g, ' ');
  if (!strainName) {
    setStrainError('请填写菌株名称或编号');
    els.strainName.focus();
    return;
  }
  setStrainError('');

  const slot = state.drawerSlot;
  const boxId = state.box.id;
  const submitter = event.submitter === els.saveNextBtn ? els.saveNextBtn : els.saveSlotBtn;
  const wantNext = submitter === els.saveNextBtn;
  const idleLabel = submitter.textContent;
  const payload = {
    strainName,
    species: normalizeSpeciesValue(els.species.value),
    storageDate: els.storageDate.value || '',
    notes: els.notes.value.trim(),
  };

  closeSpeciesMenu();
  setDrawerBusy(true);
  submitter.textContent = '保存中…';
  beginSync();

  try {
    const data = await api(`/api/boxes/${encodeURIComponent(boxId)}/slots/${slot}`, {
      method: 'PUT',
      body: payload,
    });
    applyOverview(data);
    state.box = data.box;
    state.activeBoxId = data.box.id;
    state.animateSlot = slot;
    if (!(state.highlight && state.highlight.boxId === boxId && state.highlight.slot === slot)) {
      state.highlight = null;
    }

    setDrawerBusy(false);
    submitter.textContent = idleLabel;
    renderAll();

    if (wantNext) {
      const nextSlot = findNextEmptySlot(data.box, slot);
      if (nextSlot) {
        openDrawer(nextSlot);
        toast(`已保存至第 ${pad2(slot)} 格，继续登记第 ${pad2(nextSlot)} 格`);
        requestAnimationFrame(() => {
          const cell = els.plateGrid.querySelector(`.slot[data-slot="${nextSlot}"]`);
          if (cell) cell.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        });
      } else {
        closeDrawer();
        toast(`已保存至第 ${pad2(slot)} 格，后面没有空位了`);
        requestAnimationFrame(() => {
          const cell = els.plateGrid.querySelector(`.slot[data-slot="${slot}"]`);
          if (cell) cell.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        });
      }
    } else {
      closeDrawer();
      renderAll();
      toast(`已保存至第 ${pad2(slot)} 格`);
      requestAnimationFrame(() => {
        const cell = els.plateGrid.querySelector(`.slot[data-slot="${slot}"]`);
        if (cell) cell.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      });
    }

    refreshSearchIfOpen();
  } catch (err) {
    setDrawerBusy(false);
    submitter.textContent = idleLabel;
    if (err.status === 404) {
      toast(friendlyError(err), 'error');
      closeDrawer({ force: true, skipHistory: true });
      await loadInitial();
    } else {
      toast(friendlyError(err), 'error');
    }
  } finally {
    endSync();
  }
}

function findNextEmptySlot(box, fromSlot) {
  const occupied = new Set(box.slots.map((s) => s.slot));
  for (let i = fromSlot + 1; i <= SLOT_COUNT; i += 1) {
    if (!occupied.has(i)) return i;
  }
  return null;
}

function requestClearSlot() {
  if (!state.box || !state.drawerSlot || state.savingSlot) return;
  const box = state.box;
  const slot = state.drawerSlot;
  const rec = box.slots.find((s) => s.slot === slot);
  if (!rec) return;

  openConfirm({
    title: `清除第 ${pad2(slot)} 格的菌株？`,
    desc: `「${rec.strainName}」的记录将从「${box.name}」中移除，该位置会变成空位。此操作无法撤销。`,
    okLabel: '清除记录',
    busyLabel: '正在清除…',
    onConfirm: async () => {
      beginSync();
      try {
        const data = await api(`/api/boxes/${encodeURIComponent(box.id)}/slots/${slot}`, { method: 'DELETE' });
        applyOverview(data);
        state.box = data.box;
        state.activeBoxId = data.box.id;
        state.highlight = null;
        closeConfirm(true);
        closeDrawer({ skipHistory: true, force: true });
        setHash(box.id, null);
        renderAll();
        toast(`已清除第 ${pad2(slot)} 格`);
        refreshSearchIfOpen();
      } finally {
        endSync();
      }
    },
  });
}

/* --------------------------------------------------------------------------
   Move / copy a strain to another slot or box
   -------------------------------------------------------------------------- */

function openTransferModal(mode) {
  if (!state.box || !state.drawerSlot || state.savingSlot) return;
  const rec = state.box.slots.find((s) => s.slot === state.drawerSlot) || null;
  if (!rec) return;

  const t = state.transfer;
  t.open = true;
  t.mode = mode === 'copy' ? 'copy' : 'move';
  t.sourceBoxId = state.box.id;
  t.sourceSlot = state.drawerSlot;
  t.record = rec;
  t.targetBoxId = state.box.id;
  t.targetSlot = null;
  t.targetDetail = null;
  t.detailLoading = false;
  t.detailSeq += 1;
  t.busy = false;
  t.armed = false;
  t.error = '';

  const verb = t.mode === 'move' ? '移动' : '复制';
  els.transferTitle.textContent = `${verb}菌株`;
  els.transferDesc.innerHTML = `将第 <strong>${pad2(rec.slot)}</strong> 格的「<strong>${escapeHtml(rec.strainName)}</strong>」${t.mode === 'move' ? '移动到新的位置，原位置会变为空位' : '复制到新的位置，原记录保留不变'}。请选择目标保种盒和位置：`;
  els.transferSubmitBtn.textContent = `确认${verb}`;
  els.transferSubmitBtn.className = 'btn btn-primary';
  els.transferSubmitBtn.disabled = true;
  els.transferModalClose.disabled = false;
  els.transferCancelBtn.disabled = false;
  els.transferBoxSelect.disabled = false;

  els.transferBoxSelect.innerHTML = state.boxes.map((box, idx) => `<option value="${escapeHtml(box.id)}">${pad2(idx + 1)} · ${escapeHtml(box.name)} · ${escapeHtml(Freezer.shortAddress(box.location))}</option>`).join('');
  els.transferBoxSelect.value = t.targetBoxId;

  setTransferError('');
  els.transferModal.classList.add('open');
  els.transferModal.setAttribute('aria-hidden', 'false');

  loadTransferTarget(t.targetBoxId);
  setTimeout(() => {
    if (t.open) els.transferBoxSelect.focus();
  }, 90);
}

function closeTransferModal(force = false) {
  const t = state.transfer;
  if (t.busy && !force) return;
  t.open = false;
  t.detailSeq += 1;
  t.targetSlot = null;
  t.targetDetail = null;
  t.targetBoxId = '';
  els.transferModal.classList.remove('open');
  els.transferModal.setAttribute('aria-hidden', 'true');
  if (els.transferModal.contains(document.activeElement)) document.activeElement.blur();
}

function setTransferError(message) {
  els.transferError.hidden = !message;
  els.transferError.textContent = message || '';
}

async function loadTransferTarget(boxId) {
  $('transferLocation').textContent = '';
  const t = state.transfer;
  const seq = ++t.detailSeq;
  t.targetBoxId = boxId;
  t.targetSlot = null;
  t.targetDetail = null;
  t.detailLoading = true;
  t.armed = false;
  t.error = '';
  setTransferError('');
  renderTransferGrid();

  try {
    const data = await api(`/api/boxes/${encodeURIComponent(boxId)}`);
    if (seq !== t.detailSeq || !t.open) return;
    t.targetDetail = data.box;
    $('transferLocation').textContent = Freezer.address(data.box.location, data.freezers);
    t.detailLoading = false;
    renderTransferGrid();
  } catch (err) {
    if (seq !== t.detailSeq || !t.open) return;
    t.detailLoading = false;
    t.error = friendlyError(err);
    renderTransferGrid();
  }
}

function renderTransferGrid() {
  const t = state.transfer;
  const detail = t.targetDetail;
  const grid = els.transferGrid;

  if (t.detailLoading) {
    grid.innerHTML = '';
    grid.classList.add('is-loading');
    els.transferStats.textContent = '';
    els.transferPick.textContent = '正在读取目标保种盒…';
    els.transferPick.className = 'transfer-pick';
    els.transferSubmitBtn.disabled = true;
    return;
  }
  grid.classList.remove('is-loading');

  if (t.error || !detail) {
    grid.innerHTML = '';
    els.transferStats.textContent = '';
    els.transferPick.textContent = t.error || '目标保种盒读取失败';
    els.transferPick.className = 'transfer-pick is-error';
    els.transferSubmitBtn.disabled = true;
    updateTransferSubmitLabel();
    return;
  }

  const bySlot = new Map(detail.slots.map((s) => [s.slot, s]));
  let html = '';
  for (let i = 1; i <= SLOT_COUNT; i += 1) {
    const rec = bySlot.get(i);
    const isSource = t.sourceBoxId === detail.id && i === t.sourceSlot;
    const selected = i === t.targetSlot;
    const cls = ['tcell', rec ? 'occupied' : 'empty'];
    if (isSource) cls.push('source');
    if (selected) cls.push('selected');
    const title = isSource
      ? `第 ${i} 格 · 当前所在位置`
      : rec ? `第 ${i} 格 · ${rec.strainName}` : `第 ${i} 格 · 空位`;
    const aria = isSource
      ? `第 ${i} 格，当前所在位置，不可选择`
      : rec ? `第 ${i} 格，已存放 ${rec.strainName}` : `第 ${i} 格，空位`;
    html += `<button type="button" class="${cls.join(' ')}" data-tslot="${i}"${isSource ? ' disabled' : ''} title="${escapeHtml(title)}" aria-label="${escapeHtml(aria)}" aria-pressed="${selected ? 'true' : 'false'}">${pad2(i)}</button>`;
  }
  grid.innerHTML = html;
  els.transferStats.textContent = `已用 ${detail.occupied} / ${SLOT_COUNT} 格`;
  updateTransferSelection();
}

function updateTransferSubmitLabel() {
  const t = state.transfer;
  const verb = t.mode === 'move' ? '移动' : '复制';
  if (t.busy) els.transferSubmitBtn.textContent = `${verb}中…`;
  else els.transferSubmitBtn.textContent = `确认${verb}`;
}

function updateTransferSelection() {
  const t = state.transfer;
  const detail = t.targetDetail;
  const submit = els.transferSubmitBtn;
  const verb = t.mode === 'move' ? '移动' : '复制';

  if (!detail || !t.targetSlot) {
    els.transferPick.textContent = '请选择一个目标位置';
    els.transferPick.className = 'transfer-pick';
    submit.disabled = true;
    submit.textContent = `确认${verb}`;
    submit.className = 'btn btn-primary';
    return;
  }

  const occ = detail.slots.find((s) => s.slot === t.targetSlot) || null;
  const slotLabel = `第 ${pad2(t.targetSlot)} 格`;
  if (occ) {
    els.transferPick.innerHTML = `${slotLabel}已存放「<strong>${escapeHtml(occ.strainName)}</strong>」，${t.armed ? '再次点击下方按钮将覆盖原记录。' : '继续操作会覆盖它。'}`;
    els.transferPick.className = 'transfer-pick is-warn';
    submit.textContent = t.armed ? `覆盖并${verb}到这里` : `${verb}到这里（将覆盖）`;
    submit.className = t.armed ? 'btn btn-danger' : 'btn btn-primary';
  } else {
    els.transferPick.innerHTML = `${slotLabel}是空位，可以直接${verb}。`;
    els.transferPick.className = 'transfer-pick is-ok';
    submit.textContent = `${verb}到${slotLabel}`;
    submit.className = 'btn btn-primary';
  }
  if (t.busy) {
    submit.disabled = true;
    submit.textContent = `${verb}中…`;
  } else {
    submit.disabled = false;
  }
}

function handleTransferGridClick(event) {
  const t = state.transfer;
  const btn = event.target.closest('.tcell');
  if (!btn || btn.disabled || t.busy || !t.targetDetail) return;
  const slot = Number(btn.dataset.tslot);
  if (!Number.isInteger(slot)) return;
  if (t.targetSlot !== slot) {
    t.targetSlot = slot;
    t.armed = false;
    t.error = '';
    setTransferError('');
  }
  els.transferGrid.querySelectorAll('.tcell.selected').forEach((el) => {
    el.classList.remove('selected');
    el.setAttribute('aria-pressed', 'false');
  });
  btn.classList.add('selected');
  btn.setAttribute('aria-pressed', 'true');
  updateTransferSelection();
}

async function submitTransfer(event) {
  event.preventDefault();
  const t = state.transfer;
  if (t.busy || !t.targetSlot || !t.targetDetail) return;

  const targetOccupied = t.targetDetail.slots.some((s) => s.slot === t.targetSlot);
  t.busy = true;
  setTransferError('');
  els.transferModalClose.disabled = true;
  els.transferCancelBtn.disabled = true;
  els.transferBoxSelect.disabled = true;
  els.transferGrid.querySelectorAll('.tcell').forEach((el) => { el.disabled = true; });
  updateTransferSelection();
  beginSync();

  try {
    const data = await api(`/api/boxes/${encodeURIComponent(t.sourceBoxId)}/slots/${t.sourceSlot}/transfer`, {
      method: 'POST',
      body: {
        targetBoxId: t.targetBoxId,
        targetSlot: t.targetSlot,
        mode: t.mode,
        overwrite: t.armed === true && targetOccupied,
      },
    });
    const movedTo = data.transferred ? data.transferred.to : { boxName: t.targetDetail.name, slot: t.targetSlot };
    const strainName = data.transferred ? data.transferred.strainName : (t.record ? t.record.strainName : '');
    const targetSlot = t.targetSlot;
    const targetBoxId = t.targetBoxId;
    const mode = t.mode;

    applyOverview(data);
    if (state.box && data.targetBox && state.box.id === data.targetBox.id) {
      state.box = data.targetBox;
    } else if (data.sourceBox) {
      state.box = data.sourceBox;
    }
    if (state.box) state.activeBoxId = state.box.id;
    state.highlight = null;
    const targetIsCurrent = !!(state.box && data.targetBox && state.box.id === data.targetBox.id);
    state.animateSlot = targetIsCurrent ? targetSlot : null;

    t.busy = false;
    closeTransferModal(true);
    closeDrawer({ skipHistory: true, force: true });
    if (state.box) setHash(state.box.id, null);
    renderAll();

    if (targetIsCurrent) {
      requestAnimationFrame(() => {
        const cell = els.plateGrid.querySelector(`.slot[data-slot="${targetSlot}"]`);
        if (cell) cell.scrollIntoView({ block: 'center', inline: 'nearest', behavior: reducedMotion.matches ? 'auto' : 'smooth' });
      });
    }

    toast(mode === 'move'
      ? `已将「${strainName}」移动到「${movedTo.boxName}」第 ${pad2(movedTo.slot)} 格`
      : `已将「${strainName}」复制到「${movedTo.boxName}」第 ${pad2(movedTo.slot)} 格`);
    refreshSearchIfOpen();
  } catch (err) {
    t.busy = false;
    els.transferModalClose.disabled = false;
    els.transferCancelBtn.disabled = false;
    els.transferBoxSelect.disabled = false;
    if (err.code === 'target_occupied') {
      t.armed = true;
      setTransferError('目标位置已有菌株，再点一次将覆盖原记录。');
    } else {
      setTransferError(friendlyError(err));
    }
    renderTransferGrid();
  } finally {
    endSync();
  }
}

/* --------------------------------------------------------------------------
   Confirm dialog
   -------------------------------------------------------------------------- */

function openConfirm({ title, desc, okLabel = '确认', busyLabel = '处理中…', okClass = 'btn-danger', onConfirm }) {
  state.confirmAction = onConfirm;
  state.confirmBusy = false;
  state.confirmLabels = { idle: okLabel, busy: busyLabel };
  els.confirmTitle.textContent = title;
  els.confirmDesc.textContent = desc;
  els.confirmOk.textContent = okLabel;
  els.confirmOk.className = `btn ${okClass}`;
  els.confirmOk.disabled = false;
  els.confirmCancel.disabled = false;
  els.confirmModal.classList.add('open');
  els.confirmModal.setAttribute('aria-hidden', 'false');
  setTimeout(() => {
    if (els.confirmModal.classList.contains('open')) els.confirmCancel.focus();
  }, 70);
}

function closeConfirm(force = false) {
  if (state.confirmBusy && !force) return;
  els.confirmModal.classList.remove('open');
  els.confirmModal.setAttribute('aria-hidden', 'true');
  state.confirmAction = null;
  if (els.confirmModal.contains(document.activeElement)) document.activeElement.blur();
}

async function handleConfirmOk() {
  if (state.confirmBusy || !state.confirmAction) return;
  state.confirmBusy = true;
  els.confirmOk.disabled = true;
  els.confirmCancel.disabled = true;
  els.confirmOk.textContent = state.confirmLabels.busy;

  try {
    await state.confirmAction();
  } catch (err) {
    toast(friendlyError(err), 'error');
  } finally {
    state.confirmBusy = false;
    els.confirmOk.disabled = false;
    els.confirmCancel.disabled = false;
    if (els.confirmModal.classList.contains('open')) {
      els.confirmOk.textContent = state.confirmLabels.idle;
    } else {
      state.confirmAction = null;
    }
  }
}

/* --------------------------------------------------------------------------
   Search
   -------------------------------------------------------------------------- */

function updateSearchClear() {
  els.searchClear.hidden = els.searchInput.value.length === 0;
}

function updateScopeTab() {
  document.querySelectorAll('.scope-tab').forEach((tab) => {
    const scope = tab.dataset.scope;
    const active = state.search.scope === scope;
    tab.classList.toggle('active', active);
    tab.setAttribute('aria-selected', active ? 'true' : 'false');
    if (scope === 'current') {
      const usable = !!(state.box && state.view === 'box');
      tab.disabled = !usable;
      tab.title = usable ? `只搜索「${state.box.name}」` : '请先打开一个保种盒';
    }
  });
}

function openSearchPanel(runNow = true) {
  if (state.search.open) {
    if (runNow) runSearch();
    return;
  }
  state.search.open = true;
  if (state.highlight) {
    state.highlight = null;
    if (state.box) renderPlate();
  }
  els.searchPanel.classList.add('open');
  els.searchPanel.setAttribute('aria-hidden', 'false');
  els.searchBox.classList.add('active');
  els.searchInput.setAttribute('aria-expanded', 'true');
  updateScopeTab();
  if (runNow) runSearch();
}

function closeSearchPanel(options = {}) {
  clearTimeout(state.search.timer);
  state.search.seq += 1;
  state.search.open = false;
  state.search.loading = false;
  els.searchPanel.classList.remove('open');
  els.searchPanel.setAttribute('aria-hidden', 'true');
  els.searchBox.classList.remove('active');
  els.searchInput.setAttribute('aria-expanded', 'false');
  els.searchProgress.classList.remove('active');
  els.searchResults.classList.remove('is-loading');
  if (options.clear) {
    els.searchInput.value = '';
    state.search.results = [];
    state.search.matchedBoxes = [];
    state.search.total = 0;
    state.search.shownQuery = '';
    state.search.shownKey = '';
    state.search.error = '';
    state.search.query = '';
    updateSearchClear();
  }
  if (options.blur) els.searchInput.blur();
}

function scheduleSearch(delay = 160) {
  clearTimeout(state.search.timer);
  state.search.timer = setTimeout(() => runSearch(), delay);
}

function searchKey(query, scope = state.search.scope, boxId = (scope === 'current' && state.box ? state.box.id : '')) {
  return `${scope}|${boxId}|${query}`;
}

function markSearchPending() {
  state.search.seq += 1;
  const query = els.searchInput.value.trim();
  if (searchKey(query) === state.search.shownKey) return;
  state.search.loading = true;
  state.search.results = [];
  state.search.matchedBoxes = [];
  state.search.total = 0;
  state.search.error = '';
  renderSearch();
}

async function runSearch() {
  const query = els.searchInput.value.trim();
  const boxId = state.search.scope === 'current' && state.box ? state.box.id : '';
  const key = searchKey(query, state.search.scope, boxId);
  const seq = ++state.search.seq;
  state.search.loading = true;
  state.search.error = '';
  if (key !== state.search.shownKey) {
    state.search.results = [];
    state.search.matchedBoxes = [];
    state.search.total = 0;
  }
  renderSearch();

  const params = new URLSearchParams();
  if (query) params.set('q', query);
  if (boxId) params.set('boxId', boxId);

  try {
    const data = await api(`/api/search?${params.toString()}`);
    if (seq !== state.search.seq) return;
    state.search.freezers = data.freezers;
    state.search.loading = false;
    state.search.results = Array.isArray(data.results) ? data.results : [];
    state.search.matchedBoxes = data.matchedBoxes || [];
    state.search.total = typeof data.total === 'number' ? data.total : state.search.results.length;
    state.search.shownQuery = query;
    state.search.shownKey = key;
    state.search.error = '';
    els.searchResults.scrollTop = 0;
    renderSearch();
  } catch (err) {
    if (seq !== state.search.seq) return;
    state.search.loading = false;
    state.search.results = [];
    state.search.matchedBoxes = [];
    state.search.total = 0;
    state.search.shownQuery = query;
    state.search.error = friendlyError(err);
    renderSearch();
  }
}

function searchEmptyHtml({ icon, title, text, retry = false }) {
  return `
    <div class="search-empty">
      <div class="search-empty-icon" aria-hidden="true">${icon === 'alert' ? ICONS.alert : ICONS.search}</div>
      <strong>${escapeHtml(title)}</strong>
      <p>${text}</p>
      ${retry ? '<button type="button" class="btn btn-ghost btn-sm" data-search-retry>重新检索</button>' : ''}
    </div>`;
}

function renderSearch() {
  const s = state.search;
  const liveQuery = els.searchInput.value.trim();
  const term = s.shownQuery;

  els.searchProgress.classList.toggle('active', s.loading);
  els.searchResults.classList.toggle('is-loading', s.loading && s.results.length > 0);
  els.searchPanel.setAttribute('aria-busy', s.loading ? 'true' : 'false');
  updateScopeTab();

  // Summary line
  if (s.error) {
    els.searchSummary.textContent = '检索暂时不可用';
  } else if (s.loading && (s.results.length === 0 || term !== liveQuery)) {
    els.searchSummary.textContent = '正在检索…';
  } else if (term === '') {
    if (s.total > 0) {
      els.searchSummary.innerHTML = s.total > s.results.length
        ? `共 <strong>${s.total}</strong> 株菌株 · 最近更新 ${s.results.length} 条`
        : `最近登记的 <strong>${s.total}</strong> 株菌株`;
    } else {
      els.searchSummary.textContent = '最近登记的菌株';
    }
  } else if (s.matchedBoxes.length) {
    const more = s.total > s.results.length ? `，显示前 ${s.results.length} 株` : '';
    els.searchSummary.textContent = `${s.matchedBoxes.length} 个匹配盒 · ${s.total} 株菌株${more}`;
  } else if (s.total > 0) {
    const more = s.total > s.results.length ? `，显示前 ${s.results.length} 条` : '';
    els.searchSummary.innerHTML = `找到 <strong>${s.total}</strong> 株菌株${more}`;
  } else {
    els.searchSummary.textContent = `没有找到与「${term}」匹配的菌株`;
  }

  // Body
  if (s.error) {
    els.searchResults.innerHTML = searchEmptyHtml({
      icon: 'alert',
      title: '检索暂时不可用',
      text: escapeHtml(s.error),
      retry: true,
    });
    return;
  }

  if (s.loading && s.results.length === 0) {
    els.searchResults.innerHTML = `
      <div class="search-empty">
        <div class="mini-spinner" aria-hidden="true"></div>
        <p>正在检索菌株记录…</p>
      </div>`;
    return;
  }

  if (s.results.length === 0 && !s.matchedBoxes.length) {
    const scopedBox = state.search.scope === 'current' && state.box;
    if (liveQuery || term) {
      const text = scopedBox
        ? `当前只搜索「${escapeHtml(state.box.name)}」。可以换个关键词，或切到“全部保种盒”再找找。`
        : '试试菌株编号、盒名、盒位码（如 U1-B03-2）或“上层 B列”。';
      els.searchResults.innerHTML = searchEmptyHtml({
        icon: 'search',
        title: `没有找到「${liveQuery || term}」`,
        text,
      });
    } else if (scopedBox) {
      els.searchResults.innerHTML = searchEmptyHtml({
        icon: 'search',
        title: `「${state.box.name}」里还没有菌株记录`,
        text: '点击 9×9 网格里的空位，开始登记第一株菌。',
      });
    } else {
      els.searchResults.innerHTML = searchEmptyHtml({
        icon: 'search',
        title: '还没有菌株记录',
        text: '打开任意保种盒，点击格子登记第一株菌，之后就能在这里搜索到它。',
      });
    }
    return;
  }

  const groups = new Map();
  for (const r of s.results) {
    if (!groups.has(r.boxId)) groups.set(r.boxId, { name: r.boxName, location: r.location, items: [] });
    groups.get(r.boxId).items.push(r);
  }
  for (const box of s.matchedBoxes) {
    if (!groups.has(box.id)) groups.set(box.id, { ...box, items: [] });
  }

  let html = '';
  for (const [groupId, group] of groups) {
    html += `
      <div class="result-group">
        <div class="result-group-head">
          <button type="button" class="result-group-name fz-result" data-open-box="${escapeHtml(groupId)}"><i></i><span>${highlightText(group.name, term)}</span> ›</button>
          <span class="result-group-count">${group.items.length ? group.items.length + ' 株' : group.occupied ? '打开查看' : '空盒'}</span>
        </div>
        <button type="button" class="fz-result-path" data-show-position="${escapeHtml(groupId)}">
          ${group.location ? escapeHtml(Freezer.address(group.location, s.freezers)) : '未定位 · 选择冰箱位置'}
          <b>${group.location ? '查看地图' : '去定位'}</b>
        </button>`;
    for (const r of group.items) {
      const metaParts = [];
      if (r.species) metaParts.push(`<span class="m-species">${highlightText(r.species, term)}</span>`);
      if (r.storageDate) metaParts.push(`<span>${escapeHtml(r.storageDate)}</span>`);
      if (r.notes) metaParts.push(`<span class="m-notes">${highlightText(truncate(r.notes, 34), term)}</span>`);
      if (!metaParts.length) metaParts.push('<span>仅登记名称</span>');
      const metaHtml = metaParts
        .map((part, i) => (i ? '<span class="m-sep">·</span>' : '') + part)
        .join('');
      html += `
        <button type="button" class="result-row" data-result-box="${escapeHtml(r.boxId)}" data-result-slot="${r.slot}" aria-label="打开「${escapeHtml(group.name)}」第 ${r.slot} 格，${escapeHtml(r.strainName)}">
          <span class="result-slot">${pad2(r.slot)}</span>
          <span class="result-body">
            <span class="result-name">${highlightText(r.strainName, term)}</span>
            <span class="result-meta">${metaHtml}</span>
          </span>
          ${ICONS.resultArrow}
        </button>`;
    }
    html += '</div>';
  }
  els.searchResults.innerHTML = html;
}

function jumpToResult(boxId, slot) {
  if (state.savingSlot) {
    toast('正在保存菌株记录，请稍候', 'error');
    return;
  }
  if (!boxId || !slot) return;
  const expected = state.search.results.find(r => r.boxId === boxId && r.slot === slot);
  closeSearchPanel({ clear: true });
  if (expected) selectBox(boxId, { slot, fromSearch: true, expected });
}

/* --------------------------------------------------------------------------
   Backup export / import
   -------------------------------------------------------------------------- */

async function exportBackup() {
  if (state.savingSlot) {
    toast('正在保存菌株记录，请稍候', 'error');
    return;
  }
  beginSync();
  try {
    const data = await api('/api/export');
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json;charset=utf-8' });
    const now = new Date();
    const filename = `菌藏备份-${now.getFullYear()}${pad2(now.getMonth() + 1)}${pad2(now.getDate())}-${pad2(now.getHours())}${pad2(now.getMinutes())}.json`;
    triggerDownload(blob, filename);
    toast('备份文件已导出');
  } catch (err) {
    toast(friendlyError(err), 'error');
  } finally {
    endSync();
  }
}

async function handleImportFile() {
  const file = els.importFile.files && els.importFile.files[0];
  els.importFile.value = '';
  if (!file) return;

  if (file.size > 19 * 1024 * 1024) {
    toast('备份文件过大，请选择小于 20MB 的备份文件', 'error');
    return;
  }

  let parsed;
  try {
    parsed = JSON.parse(await file.text());
  } catch (err) {
    toast('无法读取备份文件：它不是有效的 JSON 文件', 'error');
    return;
  }
  if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.boxes)) {
    toast('备份文件格式不正确：缺少 boxes 列表', 'error');
    return;
  }

  const counts = parsed.boxes.reduce((acc, b) => {
    acc.boxes += 1;
    if (b && Array.isArray(b.slots)) acc.strains += b.slots.length;
    return acc;
  }, { boxes: 0, strains: 0 });

  openConfirm({
    title: '导入备份并替换现有数据？',
    desc: `备份文件包含 ${counts.boxes} 个保种盒、${counts.strains} 株菌株。${parsed.freezers || parsed.layout ? '现有冰箱和布局将替换为备份中的 ' + (parsed.freezers?.length || 1) + ' 台冰箱及其盒位。' : '保留现有冰箱布局，缺少位置的盒会标为未定位。'}导入后会替换当前的 ${state.stats.boxes} 个保种盒、${state.stats.strains} 株菌株，且无法撤销。`,
    okLabel: '替换并导入',
    busyLabel: '正在导入…',
    onConfirm: async () => {
      beginSync();
      try {
        const data = await api('/api/import', { method: 'POST', body: { data: parsed } });
        applyOverview(data);
        closeConfirm(true);
        if (state.drawerSlot) closeDrawer({ skipHistory: true, force: true });
        state.box = null;
        state.activeBoxId = null;
        state.highlight = null;
        if (state.search.scope === 'current') state.search.scope = 'all';
        await loadInitial();
        toast(`已导入 ${state.stats.boxes} 个保种盒、${state.stats.strains} 株菌株`);
        refreshSearchIfOpen();
      } finally {
        endSync();
      }
    },
  });
}

/* --------------------------------------------------------------------------
   Event wiring
   -------------------------------------------------------------------------- */

function bindEvents() {
  const smallScreen = window.matchMedia('(max-width: 560px)');
  const fullPlaceholder = els.searchInput.placeholder;
  const sizeSearch = () => { els.searchInput.placeholder = smallScreen.matches ? '搜索菌株' : fullPlaceholder; };
  smallScreen.addEventListener('change', sizeSearch);
  sizeSearch();
  $('plateMode').onclick = () => {
    const detailed = $('plate').classList.toggle('show-names');
    $('plateMode').textContent = detailed ? '仅看格号' : '显示名称';
    $('plateMode').setAttribute('aria-pressed', String(detailed));
    els.plateScroll.scrollLeft = 0;
    requestAnimationFrame(updateScrollHint);
  };
  Freezer.bind();
  SmartSearch.bind();
  // Sidebar / mobile navigation
  els.menuBtn.addEventListener('click', () => {
    if (isSidebarOpen()) closeSidebar();
    else openSidebar();
  });
  els.sidebarClose.addEventListener('click', () => closeSidebar());
  els.sidebarBackdrop.addEventListener('click', () => closeSidebar());
  els.boxList.addEventListener('click', (event) => {
    const item = event.target.closest('.box-item');
    if (!item) return;
    closeSidebar({ restoreFocus: false });
    selectBox(item.dataset.boxId);
  });
  els.navInventory.addEventListener('click', () => selectInventory());

  // Inventory view
  els.invSearch.addEventListener('input', () => {
    state.inventory.q = els.invSearch.value;
    renderInventoryRows();
  });
  els.invFreezerFilter.addEventListener('change', () => {
    state.inventory.freezerFilter = els.invFreezerFilter.value;
    state.inventory.boxFilter = '';
    syncInventoryBoxOptions();
    renderInventoryRows();
  });
  els.invBoxFilter.addEventListener('change', () => {
    state.inventory.boxFilter = els.invBoxFilter.value;
    renderInventoryRows();
  });
  els.invSort.addEventListener('change', () => {
    state.inventory.sort = els.invSort.value;
    renderInventoryRows();
  });
  els.invExportBtn.addEventListener('click', exportInventoryCsv);
  els.invTbody.addEventListener('click', (event) => {
    if (event.target.closest('[data-inv-retry]')) {
      loadInventory();
      return;
    }
    if (event.target.closest('[data-inv-add]')) {
      openBoxModal('create');
      return;
    }
    if (event.target.closest('[data-inv-clear]')) {
      clearInventoryFilters();
      return;
    }
    const row = event.target.closest('.inv-row');
    if (row) openInventoryRow(row.dataset.invBox, Number(row.dataset.invSlot));
  });
  els.invTbody.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    const row = event.target.closest('.inv-row');
    if (!row) return;
    event.preventDefault();
    openInventoryRow(row.dataset.invBox, Number(row.dataset.invSlot));
  });

  // Add box
  [els.addBoxSide, els.addBoxTop, els.welcomeAddBtn].forEach((btn) => {
    btn.addEventListener('click', () => {
      closeSidebar({ restoreFocus: false });
      openBoxModal('create');
    });
  });

  // Hero actions
  els.editBoxBtn.addEventListener('click', () => openBoxModal('edit'));
  els.deleteBoxBtn.addEventListener('click', requestDeleteBox);

  // Plate cells
  els.plateGrid.addEventListener('click', (event) => {
    const cell = event.target.closest('.slot');
    if (!cell) return;
    const slot = Number(cell.dataset.slot);
    if (Number.isInteger(slot)) openDrawer(slot);
  });

  // Drawer
  els.drawerClose.addEventListener('click', () => closeDrawer());
  els.cancelSlotBtn.addEventListener('click', () => closeDrawer());
  els.drawerOverlay.addEventListener('click', () => closeDrawer());
  els.slotForm.addEventListener('submit', submitSlotForm);
  els.clearSlotBtn.addEventListener('click', requestClearSlot);
  els.moveSlotBtn.addEventListener('click', () => openTransferModal('move'));
  els.copySlotBtn.addEventListener('click', () => openTransferModal('copy'));
  els.strainName.addEventListener('input', () => {
    if (els.strainNameField.classList.contains('has-error')) setStrainError('');
  });
  els.notes.addEventListener('input', () => {
    els.notesCount.textContent = String(els.notes.value.length);
  });

  // Species combobox
  els.species.addEventListener('click', () => {
    if (!state.speciesCombo.open) openSpeciesMenu();
  });
  els.species.addEventListener('input', () => {
    updateSpeciesAlias();
    openSpeciesMenu({ filter: true });
  });
  els.species.addEventListener('blur', () => {
    normalizeSpeciesInput();
  });
  els.species.addEventListener('keydown', (event) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const combo = state.speciesCombo;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (!combo.open) openSpeciesMenu();
      moveSpeciesActive(event.key === 'ArrowDown' ? 1 : -1);
      return;
    }
    if (event.key === 'Enter' && combo.open) {
      event.preventDefault();
      if (combo.activeIndex >= 0) selectSpeciesIndex(combo.activeIndex);
      else closeSpeciesMenu();
      return;
    }
    if (event.key === 'Escape' && combo.open) {
      event.preventDefault();
      event.stopPropagation();
      closeSpeciesMenu();
      return;
    }
    if (event.key === 'Tab' && combo.open) {
      closeSpeciesMenu();
    }
  });
  els.speciesToggle.addEventListener('click', () => {
    if (state.speciesCombo.open) {
      closeSpeciesMenu();
      return;
    }
    openSpeciesMenu();
    try {
      els.species.focus({ preventScroll: true });
    } catch (err) {
      els.species.focus();
    }
  });
  els.speciesMenu.addEventListener('click', (event) => {
    const option = event.target.closest('[data-species-index]');
    if (!option || !els.speciesMenu.contains(option)) return;
    selectSpeciesIndex(Number(option.dataset.speciesIndex));
  });

  // Box modal
  els.boxModalClose.addEventListener('click', () => closeBoxModal());
  els.boxCancelBtn.addEventListener('click', () => closeBoxModal());
  els.boxModal.addEventListener('pointerdown', (event) => {
    if (event.target === els.boxModal) closeBoxModal();
  });
  els.boxForm.addEventListener('submit', submitBoxForm);
  els.boxNameInput.addEventListener('input', () => {
    if (els.boxNameField.classList.contains('has-error')) setBoxNameError('');
  });

  // Transfer modal (move / copy)
  els.transferModalClose.addEventListener('click', () => closeTransferModal());
  els.transferCancelBtn.addEventListener('click', () => closeTransferModal());
  els.transferModal.addEventListener('pointerdown', (event) => {
    if (event.target === els.transferModal && !state.transfer.busy) closeTransferModal();
  });
  els.transferBoxSelect.addEventListener('change', () => {
    if (!state.transfer.busy) loadTransferTarget(els.transferBoxSelect.value);
  });
  els.transferGrid.addEventListener('click', handleTransferGridClick);
  els.transferForm.addEventListener('submit', submitTransfer);

  // Confirm dialog
  els.confirmCancel.addEventListener('click', () => closeConfirm());
  els.confirmOk.addEventListener('click', handleConfirmOk);
  els.confirmModal.addEventListener('pointerdown', (event) => {
    if (event.target === els.confirmModal && !state.confirmBusy) closeConfirm();
  });

  // Reload
  els.retryLoadBtn.addEventListener('click', () => loadInitial());

  // Backup
  els.exportBtn.addEventListener('click', () => {
    closeSidebar({ restoreFocus: false });
    exportBackup();
  });
  els.importBtn.addEventListener('click', () => {
    closeSidebar({ restoreFocus: false });
    els.importFile.value = '';
    els.importFile.click();
  });
  els.importFile.addEventListener('change', handleImportFile);

  // Search input & panel
  els.searchInput.addEventListener('focus', () => openSearchPanel(true));
  els.searchInput.addEventListener('input', () => {
    updateSearchClear();
    if (!state.search.open) openSearchPanel(false);
    clearTimeout(state.search.timer);
    markSearchPending();
    scheduleSearch(160);
  });
  els.searchInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      const first = els.searchResults.querySelector('.result-row') || els.searchResults.querySelector('[data-open-box]');
      if (first) {
        event.preventDefault();
        first.click();
      }
    } else if (event.key === 'ArrowDown') {
      const first = els.searchResults.querySelector('.result-row,[data-open-box]');
      if (first) {
        event.preventDefault();
        first.focus();
      }
    }
  });
  els.searchBox.addEventListener('click', (event) => {
    if (event.target.closest('#searchClear')) return;
    els.searchInput.focus();
    openSearchPanel(true);
  });
  els.searchClear.addEventListener('click', (event) => {
    event.stopPropagation();
    els.searchInput.value = '';
    state.search.results = [];
    state.search.matchedBoxes = [];
    state.search.total = 0;
    state.search.shownQuery = '';
    state.search.shownKey = '';
    state.search.error = '';
    updateSearchClear();
    openSearchPanel(false);
    els.searchInput.focus();
    runSearch();
  });
  document.querySelectorAll('.scope-tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      const scope = tab.dataset.scope;
      if (tab.disabled || state.search.scope === scope) return;
      state.search.scope = scope;
      updateScopeTab();
      clearTimeout(state.search.timer);
      runSearch();
    });
  });
  els.searchResults.addEventListener('click', (event) => {
    const box = event.target.closest('[data-open-box],[data-show-position]');
    if (box) {
      closeSearchPanel({ clear: true, blur: true });
      if (box.dataset.openBox) selectBox(box.dataset.openBox);
      else Freezer.navigate(box.dataset.showPosition);
      return;
    }
    if (event.target.closest('[data-search-retry]')) {
      runSearch();
      return;
    }
    const row = event.target.closest('.result-row');
    if (!row) return;
    jumpToResult(row.dataset.resultBox, Number(row.dataset.resultSlot));
  });
  els.searchResults.addEventListener('keydown', (event) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    const rows = Array.from(els.searchResults.querySelectorAll('.result-row,[data-open-box],[data-show-position]'));
    if (!rows.length) return;
    const current = rows.indexOf(document.activeElement);
    let next;
    if (event.key === 'ArrowDown') next = Math.min(rows.length - 1, current + 1);
    else next = Math.max(0, current - 1);
    event.preventDefault();
    rows[next].focus();
  });

  document.addEventListener('pointerdown', (event) => {
    if (state.search.open && !els.searchArea.contains(event.target)) {
      closeSearchPanel();
    }
    if (state.speciesCombo.open && !els.speciesCombo.contains(event.target)) {
      closeSpeciesMenu();
    }
  });

  document.addEventListener('keydown', (event) => {
    if (document.querySelector('.fz-dialog[open]')) return;
    if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'k') {
      const modalOpen = els.confirmModal.classList.contains('open')
        || els.boxModal.classList.contains('open')
        || els.transferModal.classList.contains('open');
      if (!modalOpen) {
        event.preventDefault();
        if (els.slotDrawer.classList.contains('open') && !state.savingSlot) closeDrawer();
        closeSidebar({ restoreFocus: false });
        els.searchInput.focus();
        els.searchInput.select();
        openSearchPanel(true);
      }
      return;
    }

    if (event.key === 'Escape') {
      if (els.confirmModal.classList.contains('open')) {
        if (!state.confirmBusy) closeConfirm();
        return;
      }
      if (els.transferModal.classList.contains('open')) {
        if (!state.transfer.busy) closeTransferModal();
        return;
      }
      if (els.boxModal.classList.contains('open')) {
        if (!state.boxFormBusy) closeBoxModal();
        return;
      }
      if (closeSpeciesMenu()) {
        return;
      }
      if (els.slotDrawer.classList.contains('open')) {
        if (!state.savingSlot) closeDrawer();
        return;
      }
      if (state.search.open) {
        closeSearchPanel({ blur: true });
        return;
      }
      if (isSidebarOpen()) closeSidebar();
    }
  });

  window.addEventListener('resize', () => {
    if (window.innerWidth > 1160 && isSidebarOpen()) closeSidebar({ restoreFocus: false });
    updateScrollHint();
  });
}

/* --------------------------------------------------------------------------
   Boot
   -------------------------------------------------------------------------- */

function init() {
  const isMac = /Mac|iPhone|iPad/.test(navigator.platform || '');
  els.searchKbd.textContent = isMac ? '⌘ K' : 'Ctrl K';
  updateSearchClear();
  bindEvents();
  loadInitial();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init);
} else {
  init();
}
