'use strict';

// The map and the location picker use the same coordinates and occupancy index.
// Only the layer and drawer are selected while browsing. A box also has a depth.
const Freezer = (() => {
  const layers = { upper: '上层', lower: '下层' };
  const racks = ['', '上架', '下架'];
  const depths = [1, 2, 3, 4];
  const column = n => String.fromCharCode(64 + n);
  const drawerKey = p => `${p.rack}-${column(p.column)}${pad2(p.row)}`;
  const drawerCode = p => (p.layer === 'upper' ? 'U' : 'L') + drawerKey(p);
  const code = p => p ? `${drawerCode(p)}-${p.depth}` : '未定位';
  const drawerLabel = p => `${layers[p.layer]} · ${racks[p.rack]} · 第${p.row}排 ${column(p.column)}列`;
  const side = d => d === 1 ? '最外侧' : d === 4 ? '最内侧' : '';
  const address = p => p ? `${drawerLabel(p)} · 外起第${p.depth}盒${side(p.depth) ? '（' + side(p.depth) + '）' : ''}` : '未定位';
  function matches(p, query) {
    if (/^\d+$/.test(query)) return false;
    const alias = p?.depth === 4 ? '最里侧最里面靠内壁' : p?.depth === 1 ? '靠门' : '';
    const text = (code(p) + address(p) + alias).toLowerCase().replace(/[\s·（）]/g, '');
    const terms = query.split(/[\s·›/→（）()]+/).filter(Boolean);
    return terms.length > 0 && terms.every(term => text.includes(term));
  }

  function compare(a, b) {
    if (!a || !b) return Number(!a) - Number(!b);
    return (a.layer !== b.layer ? (a.layer === 'upper' ? -1 : 1) : 0)
      || a.rack - b.rack || a.row - b.row || a.column - b.column || a.depth - b.depth;
  }
  const pin = '<svg viewBox="0 0 24 24" width="17" height="17" aria-hidden="true"><path d="M20 10c0 5-8 12-8 12S4 15 4 10a8 8 0 1 1 16 0Z"/><circle cx="12" cy="10" r="2.7"/></svg>';
  const arrow = '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg>';
  const plus = '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M5 12h14M12 5v14"/></svg>';

  let layout;
  let positions = new Map();
  let current = null;
  let draft = null;     // Pending selection in the create/edit form.
  let picker = null;    // Temporary selection, discarded when the dialog closes.
  let destination = null;

  function start(layer = 'upper') {
    return { layer, rack: layout[layer][0] ? 1 : 2, row: 1, column: 1 };
  }

  function inside(p) {
    return p && p.row <= layout[p.layer][p.rack - 1] && p.column <= layout.columns;
  }

  function update(data) {
    if (data.layout) layout = data.layout;
    if (!layout) return;
    if (data.boxes) positions = new Map(data.boxes.filter(b => b.location).map(b => [code(b.location), b]));
    if (!inside(current)) current = start(current?.layer);
  }

  function locationButton(loc, emptyLabel) {
    return `${pin}<span>${loc ? address(loc) : emptyLabel}</span>${arrow}`;
  }

  function renderNavigation() {
    const active = state.view === 'freezer';
    $('navFreezer').classList.toggle('active', active);
    $('navFreezer').setAttribute('aria-pressed', String(active));
    $('navFreezerSub').textContent = `−80 °C · ${positions.size} 个盒已定位`;
    $('freezerView').hidden = !active || state.initialLoading || !layout;
    $('navFreezer').disabled = !layout;
    $('boxLocationPick').disabled = !layout;
    if (!layout) $('boxLocationPick').textContent = '冰箱布局尚未加载';
    else if (els.boxModal.classList.contains('open')) {
      $('boxLocationPick').innerHTML = locationButton(draft, '在冰箱图上选择位置');
    }
    if (!$('freezerView').hidden) {
      document.title = '冰箱定位 · 菌藏';
      renderMap();
    }
  }

  // Store a box id instead of a physical coordinate so a bookmark follows moves.
  function focusBox(boxId) {
    const box = state.boxes.find(b => b.id === boxId);
    if (box?.location) current = box.location;
    else if (current?.depth) current = { ...current, depth: null };
    setHash(box?.location ? boxId : null, null, 'freezer');
    return box;
  }

  async function navigate(boxId) {
    const seq = ++state.boxSeq;
    closeSearchPanel({ clear: true, blur: true });
    closeSidebar({ restoreFocus: false });
    beginSync();
    try {
      const data = await api('/api/boxes');
      if (seq !== state.boxSeq) return;
      applyOverview(data);
      const box = focusBox(boxId);
      if (boxId && !box) toast('这个保种盒已删除，冰箱地图已更新', 'error');
      state.view = 'freezer';
      state.activeBoxId = null;
      state.box = null;
      state.highlight = null;
      setPageError('');
      renderAll();
      els.content.scrollTop = 0;
      if (box?.location) reveal('freezerDetail');
      else if (box) openPicker(box);
    } catch (err) {
      toast(friendlyError(err), 'error');
    } finally {
      endSync();
    }
  }

  function reveal(id) {
    if (window.matchMedia('(max-width: 800px)').matches) {
      $(id).scrollIntoView({ block: 'start', behavior: reducedMotion.matches ? 'instant' : 'smooth' });
    }
  }

  // Shared front elevation. Each drawer shows four indicators in door-to-back order.
  function front(p) {
    const cols = Array.from({ length: layout.columns }, (_, i) => column(i + 1));
    const tabs = Object.entries(layers).map(([id, label]) =>
      `<button type="button" data-layer="${id}" aria-pressed="${id === p.layer}"><i aria-hidden="true"></i>${label}</button>`).join('');
    const shelves = layout[p.layer].map((rows, i) => {
      if (!rows) return '';
      const rack = i + 1;
      let html = '';
      for (let row = 1; row <= rows; row++) {
        for (let c = 1; c <= cols.length; c++) {
          const d = { layer: p.layer, rack, row, column: c };
          const items = depths.map(depth => positions.has(code({ ...d, depth })));
          const count = items.filter(Boolean).length;
          const label = `${drawerLabel(d)}，已放 ${count} 盒，剩余 ${4 - count} 个盒位`;
          html += `<button type="button" class="fz-drawer${count ? ' has-box' : ''}" data-drawer="${drawerKey(d)}"
            aria-pressed="${drawerKey(p) === drawerKey(d)}" aria-label="${label}" title="${label}">
            <span>${cols[c - 1]}${pad2(row)}</span>
            <i class="fz-marks" aria-hidden="true">${items.map(used => `<i class="${used ? 'filled' : ''}"></i>`).join('')}</i>
          </button>`;
        }
      }
      return `<div class="fz-shelf"><span>${racks[rack]}</span><div class="fz-grid">${html}</div></div>`;
    }).join('');
    return `<div class="fz-row"><h2>抽屉正视图</h2><div class="fz-tabs" role="group" aria-label="选择冰箱层">${tabs}</div></div>
      <p class="fz-note">面向冰箱，从左向右数列，每架从上向下数排。</p>
      <div class="fz-front-scroll" style="--cols:${cols.length}">
        <div class="fz-cabinet">
          <div class="fz-col-labels">${cols.map(c => `<b>${c}</b>`).join('')}</div>
          ${shelves}
        </div>
      </div>
      <div class="fz-key"><span><i></i>空抽屉</span><span><i></i>已放盒</span><span><i></i>当前抽屉</span></div>`;
  }

  // An oblique projection of the long tray. Each footprint is a separate hit area.
  function tray(p, boxes, prefix = 'fz') {
    const compartments = boxes.map((box, i) => {
      const depth = i + 1;
      const label = box ? escapeHtml(box.name) : '空盒位';
      return `<g transform="translate(${35 + i * 102} ${112 - i * 23})" data-tray="${depth}" class="fz-pocket${box ? ' occupied' : ''}${p.depth === depth ? ' selected' : ''}">
        <title>外起第${depth}盒 · ${label}</title>
        <path d="M0 0 96 -22 173 21 77 43Z" fill="transparent"/>
        <g class="fz-lid" transform="translate(0 ${box ? -21 : 0})">
          ${box ? '<path d="M0 0 77 43 173 21v23L77 66 0 23Z" fill="#0b6875"/><path d="m77 43 96-22v23L77 66Z" fill="#0f8792"/>' : ''}
          <path class="fz-face" d="M0 0 96 -22 173 21 77 43Z" stroke-linejoin="round"/>
          <path d="M14 1 95 -17 159 19 78 37Z" fill="none" class="fz-inset"/>
          <text x="87" y="18" text-anchor="middle">${depth}</text>
        </g>
      </g>`;
    }).reverse().join('');
    return `<div class="fz-illustration">
      <svg viewBox="0 0 552 204" aria-hidden="true">
        <defs>
          <linearGradient id="${prefix}Metal" x2="0.15" y2="1"><stop stop-color="#d8e8e9"/><stop offset="1" stop-color="#87a9ae"/></linearGradient>
          <linearGradient id="${prefix}Rail" x2="0.9" y2="0.3"><stop stop-color="#7799a0"/><stop offset="0.4" stop-color="#c1d9db"/><stop offset="1" stop-color="#93b4b9"/></linearGradient>
          <linearGradient id="${prefix}Cover" x2="0.3" y2="1"><stop stop-color="#40c2c5"/><stop offset="1" stop-color="#12939e"/></linearGradient>
        </defs>
        <path d="m17 133 420-95 95 54-420 95Z" fill="#13454e" opacity=".18" style="filter:blur(7px)"/>
        <path d="M21 97 442 2 531 52 531 90 111 185 21 134Z" fill="url(#${prefix}Metal)" stroke="#73969e" stroke-linejoin="round"/>
        <path d="M21 97 442 2 531 52 111 147Z" fill="#f6ffff" stroke="#bed4d6" stroke-width="2"/>
        <path d="M28 98 441 5 524 52 111 145Z" fill="#819fa5"/>
        <path d="M28 115 441 22 524 69 111 162Z" fill="#a0bcc1"/>
        ${compartments}
        <path d="M111 147 531 52V90L111 185Z" fill="url(#${prefix}Rail)" stroke="#75979f"/>
        <path d="m111 149 420-95" stroke="#e5f4f4" stroke-width="3"/>
        <path d="m111 178 420-95" stroke="#628b91"/>
        <path d="m111 180 420-95" stroke="#e2eff0"/>
        <path d="M21 97 111 147V185L21 134Z" fill="url(#${prefix}Metal)" stroke="#76969d"/>
        <path d="m22 99 87 49" stroke="#f5ffff" stroke-width="3"/>
        <g transform="matrix(1 .555 0 1 39 116)" stroke="#668990">
          <rect width="53" height="15" rx="3" fill="#6a8b92"/>
          <path d="M0 4 -5 7V0L0 -3H53V4Z" fill="#f3f9f9"/><rect x="-5" width="53" height="7" rx="1" fill="#c2d9dc"/>
        </g>
      </svg>
      <div class="fz-axis"><span>门口 · 最外侧</span><i></i><span>内壁 · 最内侧</span></div>
    </div>`;
  }

  function detail(p, picking) {
    const boxes = depths.map(depth => positions.get(code({ ...p, depth })));
    const count = boxes.filter(Boolean).length;
    const rows = boxes.map((box, i) => {
      const d = i + 1;
      const own = box && box.id === picker?.box?.id;
      const disabled = picking && box && !own;
      const label = side(d) || `外起第${d}盒`;
      const selected = p.depth === d;
      const action = box ? (picking ? (own ? '原位置' : '已占用') : arrow) : (picking ? '选择' : plus + '放入');
      return `<div class="fz-depth-row${selected ? ' selected' : ''}${box ? ' occupied' : ''}">
        <button type="button" data-depth="${d}" ${disabled ? 'disabled' : ''} aria-pressed="${selected}">
          <b>${d}</b><span class="fz-depth-label">${label}</span>
          <span class="fz-name">${box ? escapeHtml(box.name) : '空盒位'}</span>
          <span class="fz-action">${picking && selected ? ICONS.check + '已选' : action}</span>
        </button>
        ${!picking && box ? `<button type="button" class="fz-text fz-move" data-move="${escapeHtml(box.id)}" aria-label="移动保种盒${escapeHtml(box.name)}">移位</button>` : ''}
      </div>`;
    }).join('');
    return `<div class="fz-row">
        <h2>${drawerLabel(p)}</h2><span class="fz-serial">${drawerCode(p)}</span>
      </div>
      <p class="fz-note">从门口往里数，共 4 个盒位，已放 ${count} 盒。</p>
      ${picking ? '' : tray(p, boxes)}
      <div class="fz-depth-list">${rows}</div>
      <button type="button" class="fz-text fz-back" data-back>↑ 重新选择抽屉</button>`;
  }

  function renderMap() {
    const total = [...layout.upper, ...layout.lower].reduce((a, b) => a + b, 0) * layout.columns;
    const waiting = state.boxes.filter(b => !b.location);
    $('freezerStats').innerHTML = `<span>${total} 个抽屉</span><span>${positions.size} / ${total * 4} 个盒位已用</span>${waiting.length ? `<button type="button" class="fz-text" data-waiting>${waiting.length} 个盒未定位 ${arrow}</button>` : ''}`;
    $('freezerFront').innerHTML = front(current);
    $('freezerDetail').innerHTML = detail(current, false);
    revealColumn($('freezerFront'));
    $('unplacedBoxes').hidden = !waiting.length;
    $('unplacedBoxes').innerHTML = `<div class="fz-row"><h2>未定位的保种盒 <small>${waiting.length}</small></h2></div>
      <div class="fz-wait-list">${waiting.map(b => `<button type="button" data-move="${escapeHtml(b.id)}">
        ${pin}<span class="fz-name">${escapeHtml(b.name)}</span><span class="fz-action">选择位置 ${arrow}</span>
      </button>`).join('')}</div>`;
  }

  // Keep the selected column in sight even with a custom wide rack.
  function revealColumn(container) {
    const selected = container.querySelector('[data-drawer][aria-pressed=true]');
    const viewport = container.querySelector('.fz-front-scroll');
    if (!selected || viewport.scrollWidth <= viewport.clientWidth) return;
    const button = selected.getBoundingClientRect();
    const bounds = viewport.getBoundingClientRect();
    if (button.left < bounds.left || button.right > bounds.right) {
      viewport.scrollLeft += button.left - bounds.left + (button.width - bounds.width) / 2;
    }
  }

  // A read-only view for use at the freezer, leaving the open record untouched.
  async function showRoute() {
    const slot = state.drawerSlot;
    const id = state.box?.id;
    if (!id || !slot) return;
    const dialog = $('routeDialog');
    const content = $('routeContent');
    content.textContent = '正在核对冰箱位置…';
    dialog.showModal();
    dialog.scrollTop = 0;
    try {
      const data = await api('/api/boxes/' + encodeURIComponent(id) + '?overview=1');
      if (!dialog.open || state.box?.id !== id || state.drawerSlot !== slot) return;
      const box = data.box;
      const record = box.slots.find(s => s.slot === slot);
      if (record?.strainName !== state.box.slots.find(s => s.slot === slot)?.strainName) {
        throw new Error('该格记录已变更，请关闭记录并重新搜索。');
      }
      applyOverview(data);
      const p = box.location;
      state.box.location = p;
      renderSidebar();
      renderHero();
      renderNavigation();
      setDrawerPath(p, slot);
      const name = record?.strainName || '空格';
      const shelf = p ? layout[p.layer].map((rows, i) => {
        if (!rows) return '';
        const cells = Array.from({ length: rows * layout.columns }, (_, n) => {
          const col = n % layout.columns + 1;
          const row = Math.floor(n / layout.columns) + 1;
          const selected = i + 1 === p.rack && col === p.column && row === p.row;
          return `<i class="${selected ? 'hit' : ''}">${layout.columns <= 4 ? column(col) + pad2(row) : ''}</i>`;
        });
        return `<div class="fz-mini-shelf"><span>${racks[i + 1]}</span><div style="--cols:${layout.columns}">${cells.join('')}</div></div>`;
      }).join('') : '';
      const miniGrid = Array.from({length: 81}, (_, i) => `<i class="${i + 1 === slot ? 'hit' : ''}">${i + 1}</i>`).join('');
      content.innerHTML = `
        <h3>${escapeHtml(name)}</h3>
        <div class="fz-route-box">${escapeHtml(box.name)} · 第${slot}格</div>
        ${p ? `<p>${address(p)}</p>
          <div class="fz-route-maps">
            <div><strong>${layers[p.layer]}抽屉 · ${drawerCode(p)}</strong><div class="fz-mini-front">${shelf}</div></div>
            <div><strong>外起第${p.depth}盒 · ${code(p)}</strong>
              ${tray(p, depths.map(depth => positions.get(code({ ...p, depth }))), 'route')}
            </div>
          </div>` : '<p>保种盒未定位，可在保种盒详情中选择冰箱位置。</p>'}
        <strong>盒内第${slot}格 · 第${Math.ceil(slot / 9)}行 第${(slot - 1) % 9 + 1}列</strong>
        <div class="fz-mini-grid" aria-hidden="true">${miniGrid}</div>`;
    } catch (err) {
      content.textContent = friendlyError(err);
    }
  }

  function setDrawerPath(p, slot) {
    $('drawerLocation').textContent = `${p ? address(p) : '保种盒未定位'} · 第${slot}格`;
  }

  function setDraft(p) {
    draft = p || null;
    $('boxLocationPick').innerHTML = layout ? locationButton(draft, '在冰箱图上选择位置') : '冰箱布局尚未加载';
    $('boxLocationClear').hidden = !draft;
    $('boxLocationError').hidden = true;
  }

  function formFields() {
    if (state.boxFormMode === 'edit') {
      const previousLocation = state.editedBox.location;
      return code(previousLocation) === code(draft) ? {} : { location: draft, previousLocation };
    }
    return { location: draft };
  }

  function renderPicker() {
    $('pickFront').innerHTML = front(picker.p);
    $('pickDetail').innerHTML = detail(picker.p, true);
    $('pickSubmit').disabled = !picker.p.depth;
  }

  function openPicker(box, inForm = false) {
    const loc = inForm ? draft : box.location;
    const fallback = inside(current) ? current : start();
    const p = inside(loc) ? loc : { ...fallback, depth: null };
    picker = { p, box, inForm };
    $('pickIntro').textContent = inForm ? '选择抽屉和盒位，保存保种盒后生效。'
      : `「${box.name}」${loc ? '目前在 ' + address(loc) + '。' : '还未定位。'}请选择空盒位。`;
    $('pickSubmit').textContent = inForm ? '确认选择' : '保存位置';
    renderPicker();
    show('pickDialog');
    revealColumn($('pickFront'));
  }

  function openPlace(p) {
    destination = p;
    const boxes = state.boxes.filter(b => !b.location);
    $('placePath').textContent = address(p);
    $('placeBox').innerHTML = boxes.map(b => `<option value="${escapeHtml(b.id)}">${escapeHtml(b.name)}</option>`).join('');
    show('placeDialog');
  }

  function openLayout() {
    const fields = $('layoutForm').elements;
    fields.columns.value = layout.columns;
    for (const layer of Object.keys(layers)) {
      layout[layer].forEach((n, i) => { fields[layer + (i + 1)].value = n; });
    }
    show('layoutDialog');
  }

  function show(id) {
    const dialog = $(id);
    dialog.querySelector('.field-error').hidden = true;
    dialog.showModal();
    dialog.scrollTop = 0;
  }

  async function savePosition(id, previousLocation, p) {
    const data = await api('/api/boxes/' + encodeURIComponent(id), {
      method: 'PATCH', body: { location: p, previousLocation },
    });
    applyOverview(data);
    if (state.view === 'freezer') focusBox(id);
    else current = p;
    if (state.view === 'box' && state.box?.id === id) state.box = data.box;
    renderAll();
    toast(`已定位「${data.box.name}」 · ${code(p)}`);
  }

  async function saveLayout() {
    const fields = $('layoutForm').elements;
    const rows = layer => [1, 2].map(i => fields[layer + i].valueAsNumber);
    const body = { columns: fields.columns.valueAsNumber, upper: rows('upper'), lower: rows('lower') };
    applyOverview(await api('/api/layout', { method: 'PUT', body }));
    renderAll();
    toast('冰箱布局已更新');
  }

  async function refresh() {
    applyOverview(await api('/api/boxes'));
    renderAll();
  }

  function bindDialog(id, save) {
    const dialog = $(id);
    const form = dialog.querySelector('form');
    dialog.querySelector('[data-cancel]').onclick = () => dialog.close();
    dialog.addEventListener('cancel', event => { if (form.inert) event.preventDefault(); });
    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (form.inert) return;
      form.inert = true;
      beginSync();
      try {
        await save();
        dialog.close();
      } catch (err) {
        const error = dialog.querySelector('.field-error');
        error.textContent = friendlyError(err);
        error.hidden = false;
        if (err.status === 409 || err.code === 'invalid_location' || err.status === 404) {
          await refresh().catch(() => {});
          if (id !== 'layoutDialog' && (id === 'placeDialog' || err.code === 'location_changed' || err.status === 404)) {
            // Never reinterpret a failed placement as permission to move a box.
            const latest = state.boxes.find(b => b.id === state.box?.id);
            if (latest) {
              state.box.location = latest.location;
              if (state.view === 'box') renderHero();
            }
            dialog.close();
            toast(friendlyError(err), 'error');
            return;
          }
          if (id === 'pickDialog') {
            if (!inside(picker.p)) picker.p = start();
            picker.p = { ...picker.p, depth: null };
            renderPicker();
          }
        }
        error.scrollIntoView({ block: 'nearest' });
      } finally {
        form.inert = false;
        endSync();
      }
    });
  }

  function onMapClick(event, picking) {
    const el = event.target.closest('[data-layer],[data-drawer],[data-depth],[data-tray],[data-move],[data-back],[data-waiting]');
    if (!el) return;
    const d = el.dataset;
    const p = picking ? picker.p : current;
    if (d.move) {
      const box = state.boxes.find(b => b.id === d.move);
      if (box) openPicker(box);
    } else if ('waiting' in d) {
      $('unplacedBoxes').scrollIntoView({ block: 'center' });
    } else if ('back' in d) {
      reveal(picking ? 'pickFront' : 'freezerFront');
    } else if (d.layer || d.drawer) {
      let next = p;
      if (d.layer && d.layer !== p.layer) next = start(d.layer);
      if (d.drawer) {
        const [rack, key] = d.drawer.split('-');
        next = { layer: p.layer, rack: +rack, column: key.charCodeAt(0) - 64, row: +key.slice(1) };
      }
      if (picking) picker.p = next;
      else {
        current = next;
        if (!current.depth) setHash(null, null, 'freezer');
      }
      const face = $(picking ? 'pickFront' : 'freezerFront');
      if (d.layer) face.innerHTML = front(next);
      else face.querySelectorAll('[data-drawer]').forEach(b => b.setAttribute('aria-pressed', String(b === el)));
      const target = picking ? 'pickDetail' : 'freezerDetail';
      $(target).innerHTML = detail(next, picking);
      if (picking) $('pickSubmit').disabled = !next.depth;
      if (d.drawer) reveal(target);
      if (d.layer) face.querySelector('[aria-pressed="true"][data-layer]').focus({ preventScroll: true });
    } else if (d.depth || d.tray) {
      const next = { ...p, depth: Number(d.depth || d.tray) };
      const box = positions.get(code(next));
      if (picking) {
        if (box && box.id !== picker.box?.id) return;
        picker.p = next;
        $('pickDetail').innerHTML = detail(next, true);
        $('pickSubmit').disabled = false;
        $('pickDetail').querySelector('[aria-pressed="true"]').focus({ preventScroll: true });
      } else if (box) selectBox(box.id);
      else if (state.boxes.some(b => !b.location)) openPlace(next);
      else openBoxModal('create', next);
    }
  }

  function bind() {
    $('routeBtn').onclick = showRoute;
    $('routeClose').onclick = () => $('routeDialog').close();
    $('navFreezer').onclick = () => navigate(state.view === 'box' && state.box?.location ? state.box.id : null);
    $('boxLocation').onclick = () => state.box.location ? navigate(state.box.id) : openPicker(state.box);
    $('boxLocationPick').onclick = () => openPicker(state.editedBox, true);
    $('boxLocationClear').onclick = () => setDraft(null);
    $('freezerView').onclick = e => onMapClick(e, false);
    $('pickDialog').onclick = e => onMapClick(e, true);
    $('layoutBtn').onclick = openLayout;
    $('placeCreate').onclick = () => {
      $('placeDialog').close();
      openBoxModal('create', destination);
    };
    bindDialog('layoutDialog', saveLayout);
    bindDialog('placeDialog', () => savePosition($('placeBox').value, null, destination));
    bindDialog('pickDialog', () => {
      if (picker.inForm) setDraft(picker.p);
      else return savePosition(picker.box.id, picker.box.location, picker.p);
    });
  }

  return { code, address, compare, matches, locationButton, update, renderNavigation, focusBox, navigate, setDraft, setDrawerPath, formFields, bind, refresh };
})();
