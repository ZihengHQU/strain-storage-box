'use strict';

// The browser holds the API key only while the configuration form is edited.
const SmartSearch = (() => {
  const presets = {
    offline: { label: '本地模糊搜索', url: '', model: '' },
    qwen4: { label: '本机千问 4', url: 'http://127.0.0.1:8081/v1', model: 'qwen4:35b-a3b' },
    deepseek: { label: 'DeepSeek', url: 'https://api.deepseek.com', model: 'deepseek-flash' },
    doubao: { label: '豆包', url: 'https://ark.cn-beijing.volces.com/api/v3', model: '', placeholder: '填写方舟模型 ID 或 ep-… 接入点 ID' },
    ollama: { label: 'Ollama', url: 'http://127.0.0.1:11434', model: '', placeholder: '填写已下载的模型名称和标签' },
    lmstudio: { label: 'LM Studio', url: 'http://127.0.0.1:1234/v1', model: '', placeholder: '填写已加载的模型标识符' },
    llamacpp: { label: 'llama.cpp', url: 'http://127.0.0.1:8081/v1', model: 'local' },
    custom: { label: '兼容接口', url: '', model: '', placeholder: '填写服务支持的模型 ID' },
  };
  let config;
  let seq = 0;
  let openSeq = 0;
  let loading = false;
  let records = [];
  let discoverySeq = 0;
  let saving = false;
  const cloud = provider => ['deepseek','doubao'].includes(provider);
  const cloudTag = model => /(?:^|[:_-])cloud(?:$|[-:])/i.test(model);
  const ready = () => config?.canConfigure && config.provider !== 'offline';
  const local = url => /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/i.test(url);

  function privacy() {
    const use = ready() && $('smartUseModel').checked;
    $('smartModelToggle').hidden = !ready();
    $('aiSettingsBtn').hidden = !config?.canConfigure;
    if (ready()) {
      $('smartModelLabel').textContent = config.provider === 'qwen4'
        ? '使用本机千问 4' : '使用 ' + presets[config.provider].label + ' · ' + config.model;
      $('smartModelToggle').title = config.model + ' · ' + config.baseUrl;
    }
    $('smartPrivacy').textContent = !use
      ? (config?.canConfigure ? '本机模糊匹配，不调用模型。' : '本机模糊匹配。请在运行菌藏的电脑上配置和使用模型。')
      : config.provider === 'qwen4' ? '仅在本机处理，无需云端 API。'
      : (!local(config.baseUrl) ? '仅发送本次描述给 ' + new URL(config.baseUrl).host + '，请勿填写敏感信息。'
        : cloudTag(config.model) ? '此模型标记为云端，描述会转发到云端。' : '仅把描述发给本机服务，请确认所选模型在本地运行。');
  }

  function setConfig(value) {
    config = value;
    $('smartUseModel').checked = !!ready();
    privacy();
  }

  function clearResults() {
    seq++;
    records = [];
    $('smartSubmit').disabled = loading;
    $('smartSubmitLabel').textContent = '搜索';
    $('smartResults').replaceChildren();
    $('smartStatus').textContent = '';
    $('smartStatus').classList.remove('warning');
  }

  async function open() {
    const ticket = ++openSeq;
    loading = true;
    const text = els.searchInput.value.trim();
    closeSearchPanel({blur:true});
    clearResults();
    $('smartQuery').value = text;
    $('smartSearchDialog').showModal();
    $('smartSearchDialog').scrollTop = 0;
    const selected = $('smartFreezer').value;
    Freezer.setOptions($('smartFreezer'), selected, false, [new Option('全部冰箱', '')]);
    if (!selected || !$('smartFreezer').value) $('smartFreezer').value = '';
    $('smartQuery').focus();
    $('aiSettingsBtn').hidden = true;
    $('smartModelToggle').hidden = true;
    $('smartPrivacy').textContent = '正在读取本机设置…';
    $('smartSubmit').disabled = true;
    $('smartFreezer').disabled = true;
    try {
      const settings = await api('/api/ai/config');
      if (ticket === openSeq) setConfig(settings);
    } catch (err) {
      if (ticket !== openSeq) return;
      setConfig({ provider:'offline', canConfigure: ['127.0.0.1','localhost'].includes(location.hostname) });
      $('smartStatus').textContent = friendlyError(err);
    } finally {
      if (ticket === openSeq) {
        loading = false;
        $('smartSubmit').disabled = false;
        $('smartFreezer').disabled = false;
      }
    }
  }

  function showRecords(data) {
    records = data.results;
    const n = data.results.length;
    $('smartStatus').classList.toggle('warning', data.mode === 'fallback');
    const count = n ? (n === 30 ? '显示前 30 条匹配记录' : `找到 ${n} 条候选记录`) : '没有匹配的记录';
    $('smartStatus').textContent = `${data.message} ${count}`;
    const uniqueTerms = new Map();
    for (const term of data.terms) {
      const key = term.toLowerCase().replace(/[\s_-]+/g, '');
      if (key && !uniqueTerms.has(key)) uniqueTerms.set(key, term);
    }
    const terms = [...uniqueTerms.values()].slice(0, 6).map(t => `<span>${escapeHtml(t)}</span>`);
    const list = data.results.map(r => {
      const notes = [r.species, r.storageDate, truncate(r.notes, 65)].filter(Boolean).map(escapeHtml);
      return `<article class="smart-record">
        <button type="button" class="smart-open" data-smart-open="${escapeHtml(r.boxId)}" data-slot="${r.slot}">
          <span class="smart-slot"><b>${pad2(r.slot)}</b>格</span>
          <span class="smart-identity">
            <strong>${escapeHtml(r.strainName)}</strong>
            <span>${escapeHtml(r.boxName)} · 第${r.slot}格</span>
            ${notes.length ? `<small>${notes.join(' · ')}</small>` : ''}
          </span>
          ${ICONS.resultArrow}
        </button>
        <button type="button" class="fz-result-path" data-smart-map="${escapeHtml(r.boxId)}" data-slot="${r.slot}">
          <span>${escapeHtml(Freezer.address(r.location, data.freezers))}</span><b>${r.location ? '查看地图' : '去定位'}</b>
        </button>
        <div class="smart-reasons">${r.reasons.map(t => `<span>${escapeHtml(t)}</span>`).join('')}</div>
      </article>`;
    }).join('');
    $('smartResults').innerHTML = (terms.length ? `<div class="smart-terms">检索线索 ${terms.join('')}</div>` : '') +
      (list || '<p>可以试试编号片段、保存月份、物种别名或备注中的词，也可以改为搜索全部冰箱。</p>');
  }

  async function search(event) {
    event.preventDefault();
    const q = $('smartQuery').value.trim();
    if ($('smartSubmit').disabled) return;
    if (!q) {
      $('smartStatus').textContent = '请填写一条线索。';
      $('smartQuery').focus();
      return;
    }
    clearResults();
    const id = seq;
    const useModel = !!(ready() && $('smartUseModel').checked);
    const body = { q, freezerId: $('smartFreezer').value, useModel };
    if (useModel) {
      body.provider = config.provider;
      body.baseUrl = config.baseUrl;
      body.model = config.model;
    }
    $('smartSubmit').disabled = true;
    $('smartSubmitLabel').textContent = '查找中…';
    $('smartStatus').textContent = useModel ? '正在解析描述，并从本地台账查找匹配的记录…' : '正在检索本地记录…';
    try {
      const data = await api('/api/ai/search', { method:'POST', body });
      if (id !== seq) return;
      showRecords(data);
    } catch (err) {
      if (id !== seq) return;
      $('smartStatus').textContent = friendlyError(err);
      $('smartStatus').classList.add('warning');
    } finally {
      if (id === seq) {
        $('smartSubmit').disabled = false;
        $('smartSubmitLabel').textContent = '搜索';
      }
    }
  }

  function configStatus(text, error = false) {
    const status = $('aiConfigStatus');
    status.hidden = !text;
    status.classList.toggle('warning', error);
    status.textContent = text;
  }

  function resetDiscovery() {
    discoverySeq++;
    const provider = $('aiProvider').value;
    $('aiDiscover').hidden = !['ollama','lmstudio','llamacpp'].includes(provider) ||
      $('aiBaseUrl').value.trim().replace(/\/+$/, '') !== presets[provider].url;
    $('aiDiscover').disabled = false;
    $('aiLocalModels').hidden = true;
    $('aiLocalModels').replaceChildren();
    $('aiCloudHint').hidden = $('aiDiscover').hidden || !cloudTag($('aiModel').value);
  }

  async function discover() {
    const provider = $('aiProvider').value;
    const ticket = ++discoverySeq;
    $('aiDiscover').disabled = true;
    const list = $('aiLocalModels');
    list.hidden = true;
    configStatus('正在读取本机服务提供的模型列表…');
    try {
      const {models} = await api('/api/ai/models', {method:'POST', body:{provider}});
      if (ticket !== discoverySeq) return;
      if (!models.length) {
        configStatus('没有检测到可用模型，请确认已安装或加载模型。', true);
        return;
      }
      const options = models.sort((a, b) => Number(cloudTag(a)) - Number(cloudTag(b)))
        .map(id => new Option((cloudTag(id) ? '云端 · ' : '') + id, id));
      list.replaceChildren(new Option('选择模型，也可以在下方手动填写', ''), ...options);
      list.value = models.includes($('aiModel').value) ? $('aiModel').value : '';
      list.hidden = false;
      configStatus('');
      list.focus();
    } catch (err) {
      if (ticket === discoverySeq) configStatus(friendlyError(err), true);
    } finally {
      if (ticket === discoverySeq) $('aiDiscover').disabled = false;
    }
  }

  function configureFields() {
    const selected = $('aiProvider').value;
    const preset = presets[selected];
    const offline = selected === 'offline';
    const saved = selected === config.provider;
    const qwen = selected === 'qwen4';
    $('qwenInfo').hidden = !qwen;
    $('aiTestBtn').hidden = offline;
    $('aiModelFields').hidden = offline || qwen;
    $('aiBaseUrl').required = $('aiModel').required = !offline && !qwen;
    $('aiBaseUrl').disabled = $('aiModel').disabled = offline || qwen;
    $('aiBaseUrl').value = saved ? config.baseUrl : preset.url;
    $('aiModel').value = saved ? config.model : preset.model;
    $('aiModel').placeholder = preset.placeholder || '填写模型 ID';
    resetDiscovery();
    $('aiApiKey').value = '';
    $('aiApiKey').placeholder = saved && config.hasKey ? '已保存，留空沿用' : '输入密钥';
    $('aiKeyHint').textContent = cloud(selected) ? '必填' : '按服务要求填写，可留空';
    $('aiClearKey').checked = false;
    $('aiClearLabel').hidden = !config.hasKey || cloud(selected) || offline;
    $('aiHelp').textContent = qwen
      ? '优先使用本机已加载的千问 4，也可由 Ollama 加载同一模型。服务不可用时自动使用离线搜索，保留此设置。'
      : offline
      ? (config.provider !== 'offline' ? '保存后会清除本机模型配置和密钥，仍可使用本地模糊搜索。' : '无需 API Key。选择上方的模型服务即可启用 AI 解析。')
      : (selected === 'custom' ? '支持 OpenAI Chat Completions 兼容接口。' : '') +
        (['ollama','lmstudio','llamacpp'].includes(selected) ? '请先启动本机模型服务。' : '') +
        '保存并测试会发送一条固定测试语句。密钥不随台账备份导出。';
    configStatus('');
  }

  function openSettings() {
    $('aiProvider').value = config.provider;
    configureFields();
    $('aiConfigDialog').showModal();
    $('aiConfigDialog').scrollTop = 0;
  }

  async function saveSettings(test) {
    const form = $('aiConfigForm');
    if (saving || !form.reportValidity()) return;
    const provider = $('aiProvider').value;
    const body = {
      provider, baseUrl: $('aiBaseUrl').value.trim(), model: $('aiModel').value.trim(),
      apiKey: $('aiApiKey').value.trim(), clearKey: $('aiClearKey').checked,
    };
    if (body.apiKey && body.clearKey) {
      configStatus('要更新密钥，请取消勾选“清除已保存的密钥”。', true);
      return;
    }
    saving = true;
    form.inert = true;
    let saved = false;
    configStatus('正在保存…');
    try {
      setConfig(await api('/api/ai/config', { method:'PUT', body }));
      saved = true;
      clearResults();
      configureFields();
      if (test) {
        configStatus('设置已保存，正在测试模型…');
        await api('/api/ai/test', {method:'POST', body:{}});
        configStatus('连接成功，模型已返回有效检索条件。');
      } else {
        $('aiConfigDialog').close();
        $('smartStatus').textContent = '模型设置已保存。';
        $('smartQuery').focus();
      }
    } catch (err) {
      configStatus((saved ? '设置已保存。测试未通过，' : '') + friendlyError(err), true);
    } finally {
      saving = false;
      form.inert = false;
    }
  }

  function bind() {
    $('smartSearchBtn').onclick = open;
    $('smartClose').onclick = () => $('smartSearchDialog').close();
    $('smartSearchDialog').addEventListener('close', () => {
      openSeq++;
      loading = false;
      clearResults();
    });
    $('smartQuery').addEventListener('keydown', e => {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.isComposing) {
        e.preventDefault();
        $('smartForm').requestSubmit();
      }
    });
    $('smartUseModel').onchange = () => { privacy(); clearResults(); };
    $('smartFreezer').onchange = clearResults;
    $('smartQuery').oninput = clearResults;
    $('smartForm').onsubmit = search;
    $('smartResults').onclick = e => {
      const target = e.target.closest('[data-smart-open],[data-smart-map]');
      if (!target) return;
      const boxId = target.dataset.smartOpen || target.dataset.smartMap;
      const slot = Number(target.dataset.slot);
      const expected = records.find(r => r.boxId === boxId && r.slot === slot);
      if (!expected) return;
      $('smartSearchDialog').close();
      closeSearchPanel({clear:true, blur:true});
      if (target.dataset.smartMap) Freezer.navigate(boxId, expected);
      else selectBox(boxId, {slot, fromSearch:true, expected});
    };
    $('aiSettingsBtn').onclick = openSettings;
    $('aiProvider').onchange = configureFields;
    $('aiDiscover').onclick = discover;
    $('aiBaseUrl').oninput = () => { resetDiscovery(); configStatus(''); };
    $('aiModel').oninput = () => {
      $('aiLocalModels').value = $('aiModel').value;
      $('aiCloudHint').hidden = !local($('aiBaseUrl').value) || !cloudTag($('aiModel').value);
      configStatus('');
    };
    $('aiLocalModels').onchange = () => {
      $('aiModel').value = $('aiLocalModels').value;
      $('aiModel').oninput();
    };
    $('aiConfigForm').onsubmit = e => { e.preventDefault(); saveSettings(false); };
    $('aiTestBtn').onclick = () => saveSettings(true);
    $('aiConfigCancel').onclick = () => $('aiConfigDialog').close();
    $('aiConfigDialog').addEventListener('cancel', e => { if (saving) e.preventDefault(); });
    $('aiConfigDialog').addEventListener('close', () => { discoverySeq++; $('aiApiKey').value = ''; });
  }

  return {bind};
})();
