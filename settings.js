import {setupBackup} from './backup.js';
import {setupAgents} from './all.js';

const byId = id => document.getElementById(id);
const names = {openai:'ChatGPT · OpenAI', google:'Gemini · Google', claude:'Claude · Anthropic'};
const token = document.querySelector('meta[name="duet-session"]').content;
const cards = new Map();
let requests = [], usageReady = false, refreshId = 0;

async function api(route, payload = {}) {
  const res = await fetch('/api/' + route, {method:'POST', headers:{'Content-Type':'application/json','X-BrainBot-Session':token}, body:JSON.stringify(payload)});
  const data = await res.json();
  if (!res.ok) throw Error(data.error || 'Brain Bot is unavailable.');
  if (['connect','account-action','set-agent'].includes(route)) window.dispatchEvent(new Event('agent-list-changed'));
  return data;
}

function showCounts() {
  const periodEl = byId('period');
  const period = periodEl.value;
  const periodText = periodEl.selectedOptions[0].textContent;
  const now = new Date();
  const start = period === 'all' ? 0 : new Date(now.getFullYear(), now.getMonth(), period === 'today' ? now.getDate() : 1).getTime();
  const totals = new Map();
  for (const request of requests) {
    if (request.time >= start) totals.set(request.provider, (totals.get(request.provider) || 0) + 1);
  }
  for (const card of document.querySelectorAll('.providerCard')) {
    const count = totals.get(card.dataset.provider) || 0;
    const el = card._countEl || (card._countEl = card.querySelector('.requestCount'));
    el.textContent = usageReady ? count.toLocaleString() + ' ' + (count === 1 ? 'request' : 'requests') + ' · ' + periodText : 'Usage unavailable';
  }
}

const loginDialog = byId('signInDialog');
let loginView = 0, loginTimer;
byId('signInClose').onclick = () => loginDialog.close();
loginDialog.addEventListener('close', () => {
  ++loginView; clearTimeout(loginTimer);
  byId('signInLink').removeAttribute('href'); byId('signInLink').hidden = true;
});

async function startSignIn(id, guide, changed) {
  clearTimeout(loginTimer);
  const view = ++loginView, chat = id === 'openai', status = byId('signInStatus'), link = byId('signInLink');
  const current = () => loginDialog.open && view === loginView;
  byId('signInTitle').textContent = chat ? 'Sign in with ChatGPT' : 'Sign in with Google';
  status.textContent = chat ? 'Asking Codex for your sign-in link…' : 'Starting Antigravity…';
  link.hidden = true; link.removeAttribute('href'); byId('signInRecovery').hidden = false;
  byId('signInInstall').href = guide.href; byId('signInInstall').textContent = guide.textContent;
  byId('signInHelp').textContent = chat ? 'For an npm installation, run the command below in PowerShell. For a standalone installation, run codex.exe login.' : 'If no window opens, run this in PowerShell or double-click GoogleSignIn.cmd in the extracted folder. If the file is missing on your PC, install the Windows CLI using the guide below.';
  byId('signInCommand').textContent = chat ? 'codex.cmd login' : String.raw`& "$env:LOCALAPPDATA\agy\bin\agy.exe"`;
  const check = byId('signInVerify');
  check.disabled = true; check.hidden = false;
  function connected() {
    clearTimeout(loginTimer); status.textContent = 'Account connected. You can close this window and send a message.';
    link.hidden = true; link.removeAttribute('href'); check.hidden = true; byId('signInRecovery').hidden = true; changed();
  }
  check.onclick = async () => {
    check.disabled = true; status.textContent = 'Checking your account…';
    try { await api('account-action', {provider:id, action:'verify'}); if (current()) connected(); }
    catch (err) { if (current()) status.textContent = err.message; }
    finally { if (current()) check.disabled = false; }
  };
  async function poll() {
    if (!current()) return;
    try {
      const state = await api('accounts');
      if (!current()) return;
      if (state.authMethods[id] === 'account') { connected(); return; }
      if (state.loginMessage) { status.textContent = state.loginMessage; link.hidden = true; return; }
    } catch { if (current()) status.textContent = 'Could not check sign-in. Click Use signed-in account after signing in.'; return; }
    loginTimer = setTimeout(poll, 1500);
  }
  if (!loginDialog.open) loginDialog.showModal();
  try {
    const state = await api('account-action', {provider:id, action:'signin'});
    if (!current()) return;
    if (chat && state.login?.url) {
      link.href = state.login.url; link.hidden = false;
      status.textContent = 'Finish sign-in in your browser. If it did not open, click Continue with ChatGPT.';
      loginTimer = setTimeout(poll, 1000);
    } else status.textContent = 'Complete the setup prompts in the Google sign-in console. If Antigravity opens straight to its prompt, click Use signed-in account here.';
  } catch (err) {
    if (current()) {
      status.textContent = err.message;
      if (chat && err.message.startsWith('Install Codex')) {
        byId('signInHelp').textContent = 'Open PowerShell and run these commands in order. Finish signing in, then click Use signed-in account here.';
        byId('signInCommand').textContent = 'npm.cmd install -g @openai/codex\ncodex.cmd login';
      }
    }
  } finally { if (current()) check.disabled = false; }
}

let disabledProviders = null;
const switches = new Map();
function paintSwitches() {
  const disabledSet = disabledProviders ? new Set(disabledProviders) : null;
  for (const [id, input] of switches) {
    input.disabled = disabledSet === null || input.dataset.saving === 'true';
    input.checked = disabledSet !== null && !disabledSet.has(id);
  }
}
function addSwitch(card, id, name) {
  const label = document.createElement('label'), input = document.createElement('input');
  label.className = 'providerSwitch'; input.type = 'checkbox'; input.setAttribute('role', 'switch');
  input.setAttribute('aria-label', 'Use ' + name + ' in Brain Bot');
  label.append(input, 'Use in Brain Bot');
  const notice = document.createElement('small'); notice.setAttribute('role', 'status');
  card.querySelector('.providerHead').after(label, notice);
  switches.set(id, input); paintSwitches();
  input.onchange = async () => {
    const enabled = input.checked; input.dataset.saving = 'true'; input.disabled = true;
    try {
      const state = await api('provider-enabled', {provider:id, enabled});
      disabledProviders = state.disabledProviders;
      window.dispatchEvent(new CustomEvent('providers-changed', {detail:disabledProviders}));
      notice.textContent = enabled ? 'Enabled.' : 'Switched off.';
    } catch (err) { notice.textContent = err.message; }
    finally { delete input.dataset.saving; paintSwitches(); refresh(true); }
  };
}

function primaryCard(id, name) {
  const card = byId('primaryTemplate').content.firstElementChild.cloneNode(true);
  card.dataset.provider = id;
  const heading = card.querySelector('h3');
  heading.id = 'heading-' + id; heading.textContent = name; card.setAttribute('aria-labelledby', heading.id);
  byId('primaryList').append(card); addSwitch(card, id, name);
  const account = card.querySelector('.accountForm'), form = card.querySelector('.modelForm');
  const key = account.elements.key, model = form.elements.model, connect = account.querySelector('.connect');
  const disconnect = account.querySelector('.disconnect'), save = form.querySelector('.saveModel');
  const accountNote = account.querySelector('[role=status]'), modelNote = form.querySelector('[role=status]');
  const choices = form.querySelector('.modelChoices');
  const statusEl = card.querySelector('.connectionState');
  let accountVersion = 0, savedModel, editing = false, lastChoicesKey = null;
  const supportsAccount = id === 'openai' || id === 'google';
  const panel = document.createElement('div');
  const alternative = document.createElement('details'), summary = document.createElement('summary');
  summary.textContent = 'API key connection'; alternative.append(summary); account.before(panel, alternative); alternative.append(account);
  const guide = document.createElement('a'); guide.target = '_blank'; guide.rel = 'noreferrer';
  const help = document.createElement('p'); help.className = 'hint';
  const actions = document.createElement('div'); actions.className = 'agentButtons';
  const accountMessage = document.createElement('p'); accountMessage.setAttribute('role', 'status');
  panel.className = 'accountLogin'; panel.append(help, guide, actions, accountMessage);
  const sign = document.createElement('button'), verify = document.createElement('button'), leave = document.createElement('button');
  if (supportsAccount) {
    const chat = id === 'openai';
    help.textContent = chat ? 'Install Codex, sign in with your ChatGPT account, then verify.' : 'Install Antigravity CLI, sign in with your personal Google account, then verify.';
    guide.href = chat ? 'https://developers.openai.com/codex/cli' : 'https://antigravity.google/docs/getting-started?tab=cli';
    guide.textContent = chat ? 'Get Codex ↗' : 'Get Antigravity CLI ↗';
    sign.textContent = 'Sign in'; verify.textContent = 'Use signed-in account'; leave.textContent = 'Disconnect account'; leave.hidden = true;
    actions.append(sign, verify, leave);
    sign.onclick = () => startSignIn(id, guide, () => { editing = false; lastChoicesKey = null; refresh(true); });
    for (const [button, action] of [[verify, 'verify'], [leave, 'disconnect']]) button.onclick = async () => {
      const controls = [sign, verify, leave, ...account.elements];
      controls.forEach(c => c.disabled = true);
      accountMessage.textContent = action === 'verify' ? 'Checking your account…' : '';
      try {
        await api('account-action', {provider:id, action});
        editing = false; lastChoicesKey = null;
        accountMessage.textContent = action === 'verify' ? 'Account connected.' : 'Account disconnected.';
      } catch (err) { accountMessage.textContent = err.message; }
      finally { controls.forEach(c => c.disabled = false); await refresh(true); }
    };
  } else {
    help.textContent = 'Automatic routing can assign writing and review to Claude. Choose manual replies to copy each task into your Claude account and paste the answer here. Connect an Anthropic API key for hands-free replies using Console billing.';
    guide.href = 'https://claude.ai/new'; guide.textContent = 'Open Claude ↗';
    verify.textContent = 'Use Claude account manually'; leave.textContent = 'Disconnect account';
    actions.append(verify, leave);
    for (const [button, action] of [[verify, 'manual'], [leave, 'disconnect']]) button.onclick = async () => {
      verify.disabled = leave.disabled = true;
      try { await api('account-action', {provider:id, action}); lastChoicesKey = null; accountMessage.textContent = action === 'manual' ? 'Copy and paste enabled.' : 'Disconnected.'; }
      catch (err) { accountMessage.textContent = err.message; }
      finally { verify.disabled = leave.disabled = false; await refresh(true); }
    };
  }
  function connection(connected, method) {
    const viaAccount = method === 'account' || method === 'manual';
    form.hidden = method === 'manual';
    statusEl.classList.toggle('connected', Boolean(connected) && method !== 'manual');
    statusEl.textContent = method === 'manual' ? 'Manual replies' : viaAccount ? 'Account connected' : connected ? 'API key connected' : method === 'pending' ? 'Awaiting sign-in' : 'Disconnected';
    connect.textContent = connected && !viaAccount ? 'Replace key' : 'Connect API key'; disconnect.hidden = !connected || viaAccount;
    leave.hidden = !viaAccount && method !== 'pending';
  }
  async function loadChoices() {
    const version = ++accountVersion;
    try {
      const info = await api('provider', {provider:id});
      if (version !== accountVersion) return;
      const frag = document.createDocumentFragment();
      for (const value of info.models) {
        const button = document.createElement('button');
        button.type = 'button'; button.textContent = value;
        button.onclick = () => { model.value = value; editing = true; modelNote.textContent = ''; };
        frag.append(button);
      }
      choices.replaceChildren(frag);
      if (!info.models.length && info.note && (!disconnect.hidden || !leave.hidden)) accountNote.textContent = info.note;
    } catch (err) { if (version === accountVersion) accountNote.textContent = err.message; }
  }
  async function changeKey(remove) {
    const elements = [...account.elements];
    elements.forEach(item => item.disabled = true); ++accountVersion; lastChoicesKey = null;
    accountNote.textContent = remove ? 'Disconnecting…' : 'Checking key…';
    try {
      const state = await api('connect', {provider:id, key: remove ? '' : key.value.trim(), remove});
      key.value = ''; connection(state.connected[id], state.authMethods[id]); await loadChoices();
      accountNote.textContent = remove ? 'Disconnected.' : 'Connected.';
    } catch (err) { accountNote.textContent = err.message; }
    finally { elements.forEach(item => item.disabled = false); }
  }
  account.onsubmit = e => { e.preventDefault(); changeKey(false); };
  disconnect.onclick = () => changeKey(true);
  model.oninput = () => { editing = true; modelNote.textContent = ''; };
  form.querySelector('.automatic').onclick = () => { model.value = ''; model.oninput(); model.focus(); };
  form.onsubmit = async e => {
    e.preventDefault(); const value = model.value.trim(); save.disabled = true;
    try {
      await api('settings', {provider:id, model:value});
      savedModel = value; editing = model.value.trim() !== value; modelNote.textContent = 'Model saved.';
    } catch (err) { modelNote.textContent = err.message; }
    finally { save.disabled = false; }
  };
  return {
    apply(state, forceChoices = false) {
      if (!editing && savedModel !== state.models[id]) model.value = state.models[id];
      savedModel = state.models[id];
      if (!key.disabled) {
        connection(state.connected[id], state.authMethods[id]);
        connect.disabled = false;
        const choicesKey = state.connected[id] + ':' + (state.authMethods[id] || '');
        if (!byId('agentManager').hidden && !disabledProviders?.includes(id) && (forceChoices || choicesKey !== lastChoicesKey)) {
          lastChoicesKey = choicesKey;
          loadChoices();
        }
      }
      save.disabled = false;
    }
  };
}

for (const [id, name] of Object.entries(names)) cards.set(id, primaryCard(id, name));
addSwitch(byId('localProvider'), 'ollm', 'local Qwen');
const loadExtras = setupAgents(api, showCounts, addSwitch);

async function refresh(forceChoices = false) {
  const revision = ++refreshId;
  byId('reloadUsage').disabled = true;
  try {
    const state = await api('status');
    if (revision !== refreshId) return;
    disabledProviders = state.models.disabledProviders; paintSwitches();
    requests = state.requests; usageReady = true;
    for (const card of cards.values()) card.apply(state, forceChoices);
    byId('keyStorage').textContent = 'ChatGPT and Gemini can use your signed-in accounts. Optional API key connections use separate API billing.';
    byId('updated').textContent = 'Updated ' + new Date().toLocaleTimeString();
  } catch (err) { if (revision === refreshId) { usageReady = false; byId('updated').textContent = err.message; } }
  finally { if (revision === refreshId) { showCounts(); byId('reloadUsage').disabled = false; } }
}

byId('reloadUsage').onclick = () => refresh(true);
byId('period').onchange = showCounts;
const backupPage = setupBackup(api);
const guide = byId('documentsPage');

for (const code of guide.querySelectorAll('pre code')) {
  const button = document.createElement('button');
  button.type = 'button'; button.textContent = 'Copy'; button.className = 'copyCommand';
  button.setAttribute('aria-label', 'Copy ' + code.textContent);
  code.after(button);
  button.onclick = async () => {
    try { await navigator.clipboard.writeText(code.textContent); button.textContent = 'Copied'; }
    catch {
      const range = document.createRange(); range.selectNodeContents(code);
      const selection = window.getSelection(); selection.removeAllRanges(); selection.addRange(range);
      button.textContent = 'Press Ctrl+C';
    }
    setTimeout(() => { button.textContent = 'Copy'; }, 2000);
  };
}

const extrasGuide = byId('guideExtras'), catalogue = byId('guideCatalogue');
let catalogueLoading = false;
extrasGuide.ontoggle = async () => {
  if (!extrasGuide.open || catalogueLoading || catalogue.childElementCount) return;
  catalogueLoading = true;
  const status = byId('guideCatalogueStatus');
  status.textContent = 'Loading provider guides…';
  try {
    const {providers} = await api('agents');
    const frag = document.createDocumentFragment();
    for (const row of providers) {
      const item = document.createElement('details'), name = document.createElement('summary');
      name.textContent = row.name; item.append(name);
      const note = document.createElement('p');
      note.textContent = !row.supported ? 'Unavailable in this build. ' + (row.note || '') :
        (row.requiresKey ? 'Enter your provider API key.' : 'The Brain Bot connector allows an empty key.') +
        (row.id === 'cloudflare-workers-ai' ? ' Also enter your 32-character Cloudflare account ID.' : '') +
        (row.note ? ' ' + row.note : '');
      item.append(note);
      if (row.supported && row.examples.length) {
        const caption = document.createElement('p'); caption.textContent = 'Example model IDs';
        const ids = document.createElement('ul');
        for (const model of row.examples) {
          const li = document.createElement('li'), code = document.createElement('code');
          code.textContent = model; li.append(code); ids.append(li);
        }
        item.append(caption, ids);
      }
      if (row.link) {
        const link = document.createElement('a'); link.href = row.link; link.target = '_blank'; link.rel = 'noreferrer';
        link.textContent = row.name + ' account ↗'; item.append(link);
      }
      frag.append(item);
    }
    catalogue.append(frag);
    status.textContent = '';
  } catch { status.textContent = 'Could not load the catalogue. Close and reopen this section to retry.'; }
  finally { catalogueLoading = false; }
};

function navigate() {
  const managing = location.hash === '#accounts';
  const settings = managing || location.hash === '#settings';
  byId('agentManager').hidden = !managing;
  byId('addAgents').setAttribute('aria-expanded', String(managing));
  const isBackup = location.hash === '#backup';
  const documents = location.hash === '#documents';
  const plugins = location.hash === '#plugins';
  const home = !location.hash || location.hash === '#home';
  byId('homePage').hidden = !home;
  if (home) window.scrollTo(0, 0);
  guide.hidden = !documents;
  for (const [link, current] of [[byId('homeTab'), home], [byId('workspaceTab'), !home && !documents && !settings && !isBackup], [document.querySelector('.settingsLink'), settings || isBackup]]) {
    if (current) link.setAttribute('aria-current', 'page'); else link.removeAttribute('aria-current');
  }
  if (documents) { byId('docsTab').setAttribute('aria-current', 'page'); window.scrollTo(0, 0); }
  else byId('docsTab').removeAttribute('aria-current');
  byId('backupPage').hidden = !isBackup; backupPage(isBackup);
  byId('settingsPage').hidden = !settings; byId('workspace').hidden = home || settings || isBackup || documents;
  byId('chatPane').hidden = plugins;
  byId('pluginsPane').hidden = !plugins;
  byId('pluginsTab').setAttribute('aria-pressed', String(plugins));
  if (plugins) { window.scrollTo(0, 0); window.dispatchEvent(new Event('plugins-opened')); }
  document.title = home ? 'Home · Brain Bot' : documents ? 'Documents · Brain Bot' : isBackup ? 'Auto backup · Brain Bot' : settings ? 'Settings · Brain Bot' : plugins ? 'Plugins · Brain Bot' : 'Brain Bot · AI workspace';
  if (settings) {
    if (managing) { byId('addAgents').focus({preventScroll:true}); byId('addAgents').scrollIntoView({block:'start'}); loadExtras(); }
    else window.scrollTo(0, 0);
    refresh();
  } else for (const key of document.querySelectorAll('#settingsPage input[type=password]')) key.value = '';
}
byId('addAgents').onclick = () => { location.hash = location.hash === '#accounts' ? 'settings' : 'accounts'; };
window.addEventListener('hashchange', navigate); navigate();
