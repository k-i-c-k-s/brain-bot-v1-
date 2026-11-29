export function setupPlugins({api, onSendToChat, onCloseMenu}) {
  const $ = id => document.getElementById(id);
  const tabBtn = $('pluginsTab');
  const tabMeta = $('pluginsTabMeta');
  const badge = $('pluginsBadge');
  const backBtn = $('pluginsBackBtn');
  const importBtn = $('importPluginBtn');
  const importInput = $('importPluginInput');
  const statusEl = $('pluginsStatus');
  const searchEl = $('pluginSearch');
  const categoryEl = $('pluginCategory');
  const gridEl = $('pluginGrid');
  const filterButtons = [...document.querySelectorAll('.pluginFilterTabs button[data-filter]')];

  const runnerEl = $('pluginRunner');
  const runnerTitle = $('runnerTitle');
  const runnerDesc = $('runnerDesc');
  const runnerClose = $('runnerClose');
  const runnerForm = $('runnerForm');
  const runnerFields = $('runnerFields');
  const runnerSubmit = $('runnerSubmit');
  const runnerMeta = $('runnerMeta');
  const runnerResultWrap = $('runnerResultWrap');
  const runnerOutput = $('runnerOutput');
  const runnerSendChat = $('runnerSendChat');
  const runnerCopy = $('runnerCopy');
  const runnerDownload = $('runnerDownload');

  let plugins = [];
  let loaded = false;
  let filter = 'all';
  let activePlugin = null;
  let lastResult = null;
  const busyIds = new Set();

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function triggerDownload(filename, content, mime = 'text/plain; charset=utf-8') {
    const blob = new Blob([content], {type: mime});
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }

  function syncTabBadge() {
    const installed = plugins.filter(p => p.installed).length;
    const available = plugins.length - installed;
    badge.textContent = String(installed);
    badge.hidden = plugins.length === 0;
    badge.title = `${installed} ready to run · ${available} available to download`;
    tabMeta.textContent = installed
      ? `${installed} ready · ${available} to download`
      : `${available} available to download`;
    $('pluginCountAll').textContent = `(${plugins.length})`;
    $('pluginCountInstalled').textContent = `(${installed})`;
    $('pluginCountAvailable').textContent = `(${available})`;
  }

  function syncCategories() {
    const prev = categoryEl.value || 'all';
    const cats = [...new Set(plugins.map(p => p.category || 'Utilities'))].sort((a, b) => a.localeCompare(b));
    const frag = document.createDocumentFragment();
    const allOpt = el('option', '', 'All categories');
    allOpt.value = 'all';
    frag.append(allOpt);
    for (const c of cats) {
      const opt = el('option', '', c);
      opt.value = c;
      frag.append(opt);
    }
    categoryEl.replaceChildren(frag);
    categoryEl.value = cats.includes(prev) ? prev : 'all';
  }

  function applyState(data) {
    plugins = Array.isArray(data.plugins) ? data.plugins : [];
    loaded = true;
    syncTabBadge();
    syncCategories();
    if (activePlugin) {
      const updated = plugins.find(p => p.id === activePlugin.id);
      if (!updated || !updated.installed) closeRunner();
      else activePlugin = updated;
    }
    renderGrid();
  }

  async function refresh(silent = false) {
    if (!silent) statusEl.textContent = 'Loading plugins…';
    try {
      const data = await api('plugins', {action: 'list'});
      applyState(data);
      if (!silent) statusEl.textContent = '';
    } catch (err) {
      if (!silent) statusEl.textContent = err.message || 'Could not load plugins.';
    }
  }

  function closeRunner() {
    activePlugin = null;
    lastResult = null;
    runnerEl.hidden = true;
    runnerResultWrap.hidden = true;
    runnerOutput.textContent = '';
    runnerMeta.textContent = '';
  }

  function openRunner(plugin) {
    activePlugin = plugin;
    lastResult = null;
    runnerTitle.textContent = plugin.name;
    runnerDesc.textContent = plugin.description || plugin.summary;
    runnerMeta.textContent = '';
    runnerResultWrap.hidden = true;
    runnerOutput.textContent = '';

    const frag = document.createDocumentFragment();
    const fields = Array.isArray(plugin.fields) ? plugin.fields : [];
    if (!fields.length) {
      frag.append(el('p', 'hint', 'No configuration needed. Click Run plugin to execute.'));
    } else {
      for (const field of fields) {
        if (field.type === 'checkbox') {
          const label = el('label', 'runnerCheck');
          const input = document.createElement('input');
          input.type = 'checkbox';
          input.name = field.name;
          input.checked = Boolean(field.defaultValue);
          label.append(input, document.createTextNode(field.label));
          frag.append(label);
          continue;
        }
        const label = el('label', '', field.label);
        let control;
        if (field.type === 'textarea') {
          control = document.createElement('textarea');
          control.rows = 3;
          control.value = field.defaultValue ?? '';
          if (field.placeholder) control.placeholder = field.placeholder;
        } else if (field.type === 'select') {
          control = document.createElement('select');
          for (const opt of field.options || []) {
            const o = el('option', '', opt.label);
            o.value = opt.value;
            if (opt.value === field.defaultValue) o.selected = true;
            control.append(o);
          }
        } else {
          control = document.createElement('input');
          control.type = field.type === 'number' ? 'number' : 'text';
          control.value = field.defaultValue ?? '';
          if (field.placeholder) control.placeholder = field.placeholder;
          if (field.min !== undefined) control.min = String(field.min);
          if (field.max !== undefined) control.max = String(field.max);
        }
        control.name = field.name;
        label.append(control);
        frag.append(label);
      }
    }
    runnerFields.replaceChildren(frag);
    runnerEl.hidden = false;
    runnerEl.scrollIntoView({behavior: 'smooth', block: 'nearest'});
  }

  async function installPlugin(plugin, autoRun = false) {
    busyIds.add(plugin.id);
    statusEl.textContent = `Downloading & installing ${plugin.name}…`;
    renderGrid();
    try {
      const data = await api('plugins', {action: 'install', id: plugin.id});
      applyState(data);
      statusEl.textContent = `${plugin.name} installed and ready to run.`;
      if (autoRun) {
        const fresh = plugins.find(p => p.id === plugin.id);
        if (fresh) openRunner(fresh);
      }
    } catch (err) {
      statusEl.textContent = err.message || `Could not install ${plugin.name}.`;
    } finally {
      busyIds.delete(plugin.id);
      renderGrid();
    }
  }

  async function uninstallPlugin(plugin) {
    busyIds.add(plugin.id);
    statusEl.textContent = `Removing ${plugin.name}…`;
    renderGrid();
    try {
      const data = await api('plugins', {action: 'uninstall', id: plugin.id});
      applyState(data);
      statusEl.textContent = `${plugin.name} removed.`;
    } catch (err) {
      statusEl.textContent = err.message || `Could not remove ${plugin.name}.`;
    } finally {
      busyIds.delete(plugin.id);
      renderGrid();
    }
  }

  async function downloadPluginFile(plugin) {
    try {
      const pkg = await api('plugins', {action: 'export', id: plugin.id});
      triggerDownload(pkg.filename, pkg.content, 'application/json; charset=utf-8');
      statusEl.textContent = `Downloaded ${pkg.filename}.`;
    } catch (err) {
      statusEl.textContent = err.message || `Could not download ${plugin.name}.`;
    }
  }

  function renderGrid() {
    const query = searchEl.value.trim().toLowerCase();
    const cat = categoryEl.value || 'all';
    const visible = plugins.filter(p => {
      if (filter === 'installed' && !p.installed) return false;
      if (filter === 'available' && p.installed) return false;
      if (cat !== 'all' && p.category !== cat) return false;
      if (query) {
        const hay = `${p.name} ${p.summary} ${p.description} ${p.category} ${p.id}`.toLowerCase();
        if (!hay.includes(query)) return false;
      }
      return true;
    });

    const frag = document.createDocumentFragment();
    if (!visible.length) {
      const empty = el('p', 'hint', loaded
        ? 'No plugins match this filter. Try switching to All or clearing the search.'
        : 'Loading plugins…');
      frag.append(empty);
      gridEl.replaceChildren(frag);
      return;
    }

    for (const plugin of visible) {
      const card = el('article', 'pluginCard' + (plugin.installed ? ' installed' : ''));
      const head = el('div', 'pluginCardHead');
      head.append(el('h3', '', plugin.name));
      const state = el('span', 'connectionState' + (plugin.installed ? ' connected' : ''), plugin.installed ? 'Ready to run' : 'Available');
      head.append(state);

      const meta = el('div', 'pluginMeta');
      meta.append(
        el('span', 'pluginTag', plugin.category),
        el('span', '', `v${plugin.version}`),
        el('span', '', plugin.size),
        ...(plugin.source === 'custom' ? [el('span', 'pluginTag', 'Imported')] : [])
      );

      const actions = el('div', 'pluginCardActions');
      const isBusy = busyIds.has(plugin.id);

      if (plugin.installed) {
        const runBtn = el('button', 'pluginPrimary', '▶ Run');
        runBtn.type = 'button';
        runBtn.disabled = isBusy;
        runBtn.onclick = () => openRunner(plugin);

        const dlBtn = el('button', '', '↓ Download');
        dlBtn.type = 'button';
        dlBtn.disabled = isBusy;
        dlBtn.title = 'Download plugin package (.bbplugin.json)';
        dlBtn.onclick = () => downloadPluginFile(plugin);

        const removeBtn = el('button', 'pluginRemove', 'Uninstall');
        removeBtn.type = 'button';
        removeBtn.disabled = isBusy;
        removeBtn.onclick = () => uninstallPlugin(plugin);

        actions.append(runBtn, dlBtn, removeBtn);
      } else {
        const installBtn = el('button', 'pluginPrimary', isBusy ? 'Installing…' : '↓ Download & install');
        installBtn.type = 'button';
        installBtn.disabled = isBusy;
        installBtn.onclick = () => installPlugin(plugin, false);

        const dlBtn = el('button', '', 'Save file');
        dlBtn.type = 'button';
        dlBtn.disabled = isBusy;
        dlBtn.title = 'Download plugin package (.bbplugin.json)';
        dlBtn.onclick = () => downloadPluginFile(plugin);

        actions.append(installBtn, dlBtn);
      }

      card.append(head, meta, el('p', 'pluginSummary', plugin.summary), el('p', 'pluginDesc', plugin.description), actions);
      frag.append(card);
    }
    gridEl.replaceChildren(frag);
  }

  runnerForm.onsubmit = async event => {
    event.preventDefault();
    if (!activePlugin) return;
    const inputs = {};
    for (const field of activePlugin.fields || []) {
      const control = runnerForm.elements[field.name];
      if (!control) continue;
      if (field.type === 'checkbox') inputs[field.name] = control.checked;
      else if (field.type === 'number') inputs[field.name] = Number(control.value);
      else inputs[field.name] = control.value;
    }
    runnerSubmit.disabled = true;
    runnerMeta.textContent = 'Running…';
    try {
      const res = await api('plugins', {action: 'run', id: activePlugin.id, inputs});
      lastResult = res;
      runnerOutput.textContent = res.output;
      runnerResultWrap.hidden = false;
      runnerMeta.textContent = `Finished in ${res.durationMs} ms.`;
    } catch (err) {
      runnerMeta.textContent = err.message || 'Plugin failed to run.';
    } finally {
      runnerSubmit.disabled = false;
    }
  };

  runnerClose.onclick = closeRunner;

  runnerCopy.onclick = async () => {
    if (!lastResult) return;
    try {
      await navigator.clipboard.writeText(lastResult.output);
      runnerCopy.textContent = 'Copied';
      setTimeout(() => { runnerCopy.textContent = 'Copy output'; }, 1600);
    } catch {
      runnerMeta.textContent = 'Clipboard unavailable. Select text in the output box.';
    }
  };

  runnerDownload.onclick = () => {
    if (!lastResult) return;
    const mime = lastResult.format === 'json' ? 'application/json; charset=utf-8' : 'text/markdown; charset=utf-8';
    triggerDownload(lastResult.filename || (lastResult.id + '-output.txt'), lastResult.output, mime);
  };

  runnerSendChat.onclick = () => {
    if (!lastResult) return;
    onSendToChat(lastResult.output, lastResult.suggestedPreset || 'chat');
  };

  for (const btn of filterButtons) {
    btn.onclick = () => {
      filter = btn.dataset.filter;
      for (const b of filterButtons) b.setAttribute('aria-selected', String(b === btn));
      renderGrid();
    };
  }
  searchEl.oninput = renderGrid;
  categoryEl.onchange = renderGrid;

  importBtn.onclick = () => importInput.click();
  importInput.onchange = async () => {
    const file = importInput.files?.[0];
    importInput.value = '';
    if (!file) return;
    if (file.size > 256 * 1024) { statusEl.textContent = 'Plugin file must be under 256 KB.'; return; }
    statusEl.textContent = `Importing ${file.name}…`;
    try {
      const manifest = JSON.parse(await file.text());
      const data = await api('plugins', {action: 'import', manifest});
      applyState(data);
      statusEl.textContent = `Imported ${manifest.name || manifest.id} and ready to run.`;
    } catch (err) {
      statusEl.textContent = err.message || 'Could not import plugin file.';
    }
  };

  tabBtn.onclick = () => {
    location.hash = location.hash === '#plugins' ? 'workspace' : 'plugins';
    onCloseMenu?.();
  };
  backBtn.onclick = () => { location.hash = 'workspace'; };

  window.addEventListener('plugins-opened', () => refresh(false));
  refresh(true);
}
