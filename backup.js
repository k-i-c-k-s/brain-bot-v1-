const el = id => document.getElementById(id);

export function setupBackup(api) {
  const call = (action, fields = {}) => api('backup', {action, ...fields});
  const destination = el('backupFile'), source = el('restoreFile');
  let last, busy = false, timer, visit = 0, isPageActive = false;

  function display(s, initial = false) {
    last = s;
    if (initial || !destination.value) destination.value = s.file || s.defaultFile;
    if (initial && !source.value) source.value = s.file || '';
    el('backupState').textContent = (s.enabled ? 'Auto backup on' : 'Auto backup off') +
      (s.file ? ' · ' + s.file : '') + (s.lastSaved ? ' · Last saved ' + new Date(s.lastSaved).toLocaleString() : '') +
      (s.error ? ' · Backup failed. ' + s.error : '');
    el('saveBackup').disabled = busy || !s.file;
    el('pauseBackup').disabled = busy || !s.enabled;
  }

  async function perform(fn, output) {
    if (busy) return;
    busy = true;
    const controls = [...el('backupPage').querySelectorAll('button,input')];
    controls.forEach(c => c.disabled = true); output.textContent = '';
    try { await fn(); } catch (err) { output.textContent = err.message; }
    finally { busy = false; controls.forEach(c => c.disabled = false); if (last) display(last); }
  }

  const saved = el('backupMessage'), restored = el('restoreMessage');
  for (const [button, mode, field, note] of [['chooseBackup', 'save', destination, saved], ['chooseRestore', 'open', source, restored]]) {
    el(button).onclick = () => perform(async () => { const result = await call('pick', {mode}); if (result.file) field.value = result.file; }, note);
  }
  el('backupForm').onsubmit = e => {
    e.preventDefault();
    perform(async () => {
      const s = await call('enable', {file: destination.value.trim()}); display(s); source.value = s.file; saved.textContent = 'Auto backup enabled.';
    }, saved);
  };
  el('saveBackup').onclick = () => perform(async () => { display(await call('now')); saved.textContent = 'Backup saved.'; }, saved);
  el('pauseBackup').onclick = () => perform(async () => { display(await call('pause')); saved.textContent = 'Auto backup paused.'; }, saved);
  el('restoreForm').onsubmit = e => {
    e.preventDefault();
    if (!el('stop').hidden || !el('retrySave').hidden) {
      restored.textContent = 'Finish the current reply or retry the pending chat save first.'; return;
    }
    if (!confirm('Open the workspace in this backup and switch to its last saved chat?')) return;
    perform(async () => {
      await call('restore', {file: source.value.trim()});
      location.replace(location.pathname + location.search + '#workspace');
      location.reload();
    }, restored);
  };

  async function read(current, initial) {
    if (busy || document.hidden) return;
    try {
      const s = await call('status');
      if (visit === current && !busy) display(s, initial);
    } catch (err) {
      if (visit === current) saved.textContent = err.message;
    }
  }

  function syncPolling() {
    clearInterval(timer); timer = null;
    if (!isPageActive || document.hidden) return;
    const current = visit;
    timer = setInterval(() => read(current, false), 5000);
  }

  document.addEventListener('visibilitychange', () => {
    if (!isPageActive) return;
    if (document.hidden) {
      clearInterval(timer); timer = null;
    } else {
      read(visit, false);
      syncPolling();
    }
  });

  return active => {
    isPageActive = active;
    const current = ++visit;
    clearInterval(timer); timer = null;
    if (!active) return;
    read(current, !last);
    syncPolling();
  };
}
