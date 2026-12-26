'use strict';

// Edits stay in a private draft until the server accepts the entire structure.
const FreezerSettings = (() => {
  const limits = { rows: 20, columns: 12, depth: 10 };
  const labels = { rows: '排数', columns: '列数', depth: '每屉盒数' };
  const clone = data => JSON.parse(JSON.stringify(data));
  let editing;
  let layers;
  let templates;
  let placed;
  let saved;

  function measure(layout) {
    let drawers = 0, capacity = 0;
    for (const layer of layout.layers) {
      for (const rack of layer.racks) {
        drawers += rack.rows * rack.columns;
        capacity += rack.rows * rack.columns * rack.depth;
      }
    }
    return { drawers, capacity };
  }

  function preset(n) {
    return { layers: Array.from({length: n}, (_, i) => ({
      name: `第${i + 1}层`,
      racks: [{name: '1号架', rows: n === 1 ? 9 : 5, columns: 3, depth: 4}],
    })) };
  }

  function open(freezers, selectedId, create) {
    editing = create ? null : freezers.find(f => f.id === selectedId);
    placed = editing ? state.boxes.filter(b => b.location?.freezerId === selectedId) : [];
    $('layoutTitle').textContent = create ? '新增 −80 °C 冰箱' : '冰箱设置';
    $('saveFreezerBtn').textContent = create ? '创建冰箱' : '保存设置';
    $('freezerName').value = editing?.name || '';
    $('templateField').hidden = !create;
    $('deleteFreezerBtn').hidden = create;
    const blocked = placed.length ? '请先移出全部保种盒' : freezers.length === 1 ? '至少保留一台冰箱' : '';
    $('deleteFreezerBtn').disabled = !!blocked;
    $('deleteFreezerBtn').title = blocked;
    templates = freezers.map(f => ({label: '复制布局 · ' + f.name, layout: f.layout}));
    for (const n of [1, 2, 3, 4]) templates.push({label: `${n} 层 · 每层一个架`, layout: preset(n)});
    const select = $('freezerTemplate');
    select.replaceChildren(...templates.map((f, i) => new Option(f.label, i)));
    select.selectedIndex = freezers.findIndex(f => f.id === selectedId);
    layers = clone(templates[select.selectedIndex].layout.layers);
    $('layoutDialog').querySelector('.field-error').hidden = true;
    $('saveFreezerBtn').disabled = false;
    renderFields();
    $('layoutDialog').showModal();
    $('layoutDialog').scrollTop = 0;
    $('layoutDialog').querySelector('.fz-settings-body').scrollTop = 0;
  }

  function renderFields() {
    $('addLayerBtn').disabled = layers.length >= 8;
    $('layerFields').innerHTML = layers.map((l, i) => {
      const racks = l.racks.map((r, j) => {
        const desc = `第${i + 1}层第${j + 1}架`;
        return `<div class="fz-rack-fields" data-rack="${j}">
          <input data-layout-field="name" value="${escapeHtml(r.name)}" aria-label="${desc}名称" maxlength="12" required>
          ${Object.entries(limits).map(([field, max]) =>
            `<input type="number" data-layout-field="${field}" min="1" max="${max}" value="${r[field] ?? ''}" aria-label="${desc}${labels[field]}" inputmode="numeric" required>`).join('')}
        </div>`;
      }).join('');
      return `<section data-level="${i}" class="fz-level">
        <div class="fz-level-head">
          <label>第 ${i + 1} 层<input data-layout-field="name" value="${escapeHtml(l.name)}" aria-label="第${i + 1}层名称" maxlength="12" required></label>
          ${i && i === layers.length - 1 ? '<button type="button" class="fz-text" data-action="remove-layer">移除此层</button>' : ''}
        </div>
        <div class="fz-rack-fields fz-rack-head"><span>架名</span><span>排数</span><span>列数</span><span>每屉盒数</span></div>
        ${racks}
        <div class="fz-rack-actions">
          <button type="button" class="fz-text" data-action="add-rack" ${l.racks.length >= 6 ? 'disabled' : ''}>＋ 添加架</button>
          ${l.racks.length > 1 ? '<button type="button" class="fz-text" data-action="remove-rack">移除末架</button>' : ''}
        </div>
      </section>`;
    }).join('');
    preview();
  }

  function preview() {
    const error = $('layoutDialog').querySelector('.field-error');
    error.hidden = true;
    const valid = layers.every(l => l.racks.every(r => Object.entries(limits)
      .every(([key, max]) => Number.isInteger(r[key]) && r[key] >= 1 && r[key] <= max)));
    const invalidBoxes = placed.filter(({location: p}) => {
      const r = layers[p.layer - 1]?.racks[p.rack - 1];
      return !r || p.row > r.rows || p.column > r.columns || p.depth > r.depth;
    });
    $('saveFreezerBtn').disabled = valid && !!invalidBoxes.length;
    if (valid && invalidBoxes.length) {
      const first = invalidBoxes[0];
      error.textContent = `新布局会移除 ${invalidBoxes.length} 个已用盒位。请先移出「${first.name}」所在的 ${Freezer.code(first.location)} 等盒位，或恢复原尺寸。`;
      error.hidden = false;
    }
    $('layoutPreview').innerHTML = valid ? layers.map((l, i) => `
      <div class="fz-preview-layer">
        <span>${escapeHtml(l.name) || '第' + (i + 1) + '层'}</span>
        ${l.racks.map(r => `<div style="--rows:${r.rows};--cols:${r.columns}"></div>`).join('')}
      </div>`).join('') : '';
    const { drawers, capacity } = measure({layers});
    $('capacityPreview').innerHTML = valid
      ? `<span>${layers.length} 层 · ${drawers} 个抽屉</span><strong>${capacity} 个盒位</strong>
        <span>${editing ? '已放 ' + placed.length + ' 盒' : '仅复制结构，不复制保种盒'}</span>`
      : '请检查排数、列数和每屉盒数。';
  }

  function changeStructure(event) {
    const action = event.target.closest('[data-action]')?.dataset.action;
    const i = Number(event.target.closest('[data-level]')?.dataset.level);
    const racks = layers[i]?.racks;
    if (event.target.closest('#addLayerBtn') && layers.length < 8) {
      layers.push({name: `第${layers.length + 1}层`, racks: clone(layers[layers.length - 1].racks)});
    } else if (action === 'remove-layer' && layers.length > 1 && i === layers.length - 1) {
      layers.pop();
    } else if (action === 'add-rack' && racks.length < 6) {
      racks.push({...racks[racks.length - 1], name: `${racks.length + 1}号架`});
    } else if (action === 'remove-rack' && racks.length > 1) {
      racks.pop();
    } else return;
    renderFields();
    const levelIndex = action === 'add-rack' || action === 'remove-rack' ? i : layers.length - 1;
    $('layerFields').children[levelIndex].scrollIntoView({block:'nearest'});
  }

  function submit(dialogId, request) {
    const dialog = $(dialogId);
    const form = dialog.querySelector('form');
    const error = form.querySelector('.field-error');
    form.querySelector('[data-cancel]').onclick = () => dialog.close();
    dialog.addEventListener('cancel', event => { if (form.inert) event.preventDefault(); });
    form.onsubmit = async event => {
      event.preventDefault();
      if (form.inert) return;
      form.inert = true;
      beginSync();
      try {
        const result = await request();
        dialog.close();
        $('layoutDialog').close();
        saved(result);
        toast(result.freezer ? `已保存「${result.freezer.name}」` : '已删除空冰箱');
      } catch (err) {
        if (['freezer_changed', 'freezer_not_found', 'layout_occupied', 'freezer_occupied', 'last_freezer'].includes(err.code)) {
          await Freezer.refresh().catch(() => {});
          if (editing) placed = state.boxes.filter(b => b.location?.freezerId === editing.id);
        }
        error.textContent = friendlyError(err);
        error.hidden = false;
      } finally {
        form.inert = false;
        endSync();
      }
    };
  }

  function bind(onSaved) {
    saved = onSaved;
    $('settingsClose').onclick = () => $('layoutDialog').close();
    $('freezerTemplate').onchange = e => {
      layers = clone(templates[e.target.selectedIndex].layout.layers);
      renderFields();
    };
    $('layoutForm').addEventListener('click', changeStructure);
    $('layerFields').oninput = e => {
      const input = e.target;
      const layer = layers[input.closest('[data-level]').dataset.level];
      const row = input.closest('[data-rack]');
      const target = row ? layer.racks[row.dataset.rack] : layer;
      const field = input.dataset.layoutField;
      target[field] = field === 'name' ? input.value : (input.value === '' ? null : input.valueAsNumber);
      preview();
    };
    $('deleteFreezerBtn').onclick = () => {
      if (!editing || placed.length) return;
      $('removeFreezerText').textContent = `将删除「${editing.name}」及其布局。此操作无法撤销。`;
      $('removeFreezerDialog').querySelector('.field-error').hidden = true;
      $('removeFreezerDialog').showModal();
    };
    submit('layoutDialog', () => {
      const body = { name: $('freezerName').value.trim(), layout: {layers} };
      if (editing) body.revision = editing.revision;
      return api('/api/freezers' + (editing ? '/' + encodeURIComponent(editing.id) : ''), {
        method: editing ? 'PATCH' : 'POST', body,
      });
    });
    submit('removeFreezerDialog', () => api('/api/freezers/' + encodeURIComponent(editing.id) +
      '?revision=' + editing.revision, {method: 'DELETE'}));
  }

  return {open, bind, measure};
})();
