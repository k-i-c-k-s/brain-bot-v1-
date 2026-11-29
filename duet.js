import {attachmentPicker} from './attachments.js';
import {presets} from './presets.mjs';
import {followGoal} from './goal.mjs';
import {chatFiles} from './chat-files.js';
import {showProjectFiles} from './project-files.js';
import {askAll} from './all.js';
import {localPlan,runRoute,draftTarget,draftOutline,longDraft} from './routing.js';
import {setupPlugins} from './plugins.js';

const $ = id => document.getElementById(id);
const names = {openai:'ChatGPT', google:'Gemini', claude:'Claude', ollm:'OLLM'};
const session = document.querySelector('meta[name="duet-session"]').content;
const turns = [];
const uploads = attachmentPicker();
let savedSources = [];
let mode = 'blend', active = null;

// Cached hot DOM references.
const workspaceEl = $('workspace');
const turnsEl = $('turns');
const questionEl = $('question');
const formEl = $('form');
const sendBtn = $('send');
const stopBtn = $('stop');
const stopGoalBtn = $('stopGoal');
const activityEl = $('activity');
const activityTextEl = $('activityText');
const activityTimeEl = $('activityTime');
const issueEl = $('issue');
const recipientHintEl = $('recipientHint');
const cooldownNoteEl = $('cooldownNote');
const useLocalBtn = $('useLocalWhileWaiting');
const mobileTargetEl = $('mobileTarget');
const providerTabsEl = $('providerTabs');
const chatSidebarEl = $('chatSidebar');
const ledgerDetailsEl = $('ledgerDetails');
const requestRowsEl = $('requestRows');
const moreRowsBtn = $('moreRows');
const workflow = $('workflow');

function node(tag, className, value) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (value !== undefined) el.textContent = value;
  return el;
}

{
  const frag = document.createDocumentFragment();
  for (const [id, preset] of Object.entries(presets)) {
    const label = node('label'), input = node('input');
    input.type = 'radio'; input.name = 'preset'; input.value = id; input.checked = id === 'chat';
    input.onchange = () => { questionEl.placeholder = preset.hint; };
    label.title = preset.hint; label.append(input, node('span', '', preset.label)); frag.append(label);
  }
  $('presets').append(frag);
}

function turnHeading(record) {
  const heading = node('h2');
  if (record.preset && record.preset !== 'chat') heading.append(node('span', 'presetName', presets[record.preset].label));
  heading.append(record.question);
  if (record.attachments?.length) heading.append(node('small', 'messageSources', 'Attached · ' + record.attachments.map(f => f.name).join(', ')));
  return heading;
}

const workflows = {blend:'ChatGPT + Gemini', compare:'ChatGPT + Gemini', route:'Automatic routing', all:'All configured providers'};
let connected = {}, disabledProviders = ['claude'], disabledSet = new Set(disabledProviders);
let target = 'workflow';
const tabButtons = providerTabsEl.getElementsByTagName('button');
let extraTargets = new Map();

function setDisabledProviders(list) {
  disabledProviders = list;
  disabledSet = new Set(list);
}

function targetLabel(id) {
  return names[id] || extraTargets.get(id)?.label || (id === 'workflow' ? 'Workflow' : 'Unavailable agent');
}

function syncAgentMenu(skipModeSync = false) {
  const entries = ['openai','google','claude','ollm']
    .filter(id => !disabledSet.has(id) && (id === 'ollm' || connected[id]))
    .map(id => [id, names[id]]);
  for (const [id, agent] of extraTargets) entries.push([id, agent.label]);
  const existing = new Map([...tabButtons].map(button => [button.dataset.target, button]));
  const keep = new Set(['workflow', ...entries.map(([id]) => id)]);
  for (const [id, button] of existing) if (!keep.has(id)) button.remove();
  let previous = tabButtons[0];
  for (const [id, label] of entries) {
    let button = existing.get(id);
    if (!button) {
      button = node('button'); button.type = 'button'; button.dataset.target = id;
      const icon = node('i', 'agentMark'); icon.setAttribute('aria-hidden', 'true');
      button.append(icon, node('span', 'agentLabel', label)); button.title = label;
    }
    if (previous.nextElementSibling !== button) previous.after(button);
    previous = button;
  }
  selectTarget(target, skipModeSync);
}

function selectTarget(value, skipModeSync = false) {
  target = value;
  workspaceEl.dataset.target = value;
  mobileTargetEl.textContent = location.hash === '#plugins' ? 'Plugins' : targetLabel(value);
  for (const button of tabButtons) button.setAttribute('aria-pressed', String(button.dataset.target === target));
  if (!skipModeSync) setMode(mode);
}

const compactMenu = window.matchMedia('(max-width: 760px)');
const menuButton = $('menuToggle');
function setMenu(open) {
  menuButton.setAttribute('aria-expanded', String(open));
  workspaceEl.classList.toggle('menuExpanded', open);
}
function resetMenu() { setMenu(false); }
compactMenu.addEventListener('change', resetMenu);
resetMenu();
menuButton.onclick = () => setMenu(menuButton.getAttribute('aria-expanded') !== 'true');
function closeCompactMenu() {
  if (!compactMenu.matches) return;
  setMenu(false);
  if (chatSidebarEl.contains(document.activeElement)) menuButton.focus();
}
chatSidebarEl.addEventListener('keydown', event => {
  if (event.key === 'Escape' && compactMenu.matches) { closeCompactMenu(); menuButton.focus(); }
});
chatSidebarEl.addEventListener('click', event => {
  if (event.target.closest('#new,#chatList button,#folderList button')) {
    if (location.hash === '#plugins') location.hash = 'workspace';
    closeCompactMenu();
  }
}, true);
providerTabsEl.onclick = event => {
  const button = event.target.closest('button[data-target]');
  if (button && !button.disabled) {
    if (location.hash === '#plugins') location.hash = 'workspace';
    selectTarget(button.dataset.target);
    closeCompactMenu();
  }
};
window.addEventListener('hashchange', () => {
  resetMenu();
  mobileTargetEl.textContent = location.hash === '#plugins' ? 'Plugins' : targetLabel(target);
});

function recipients(destination = target, workflowMode = mode) {
  if (disabledSet.has(destination)) return [];
  if (destination === 'ollm' || extraTargets.has(destination)) return [destination];
  if (destination !== 'workflow') return connected[destination] ? [destination] : [];
  if (workflowMode === 'route') {
    const writers = ['openai','google','claude'].filter(id => connected[id] && !disabledSet.has(id));
    return writers.length || disabledSet.has('ollm') ? writers : ['ollm'];
  }
  const pair = ['openai','google'].filter(id => connected[id] && !disabledSet.has(id));
  return pair.length ? pair : (connected.claude && !disabledSet.has('claude') ? ['claude'] : []);
}

let cooldownTimer, filesReady = false, savingWorkflow = false;
const retryDate = new Intl.DateTimeFormat(undefined, {
  year:'numeric', month:'short', day:'numeric', hour:'numeric', minute:'2-digit', timeZoneName:'short'
});
function retryLabel(seconds, deadline) {
  if (seconds < 60) return 'Retry in ' + seconds + 's';
  if (seconds < 3600) return 'Retry in ' + Math.floor(seconds / 60) + 'm ' + seconds % 60 + 's';
  const days = Math.floor(seconds / 86400), hours = Math.floor(seconds % 86400 / 3600);
  const remaining = days ? days + 'd ' + hours + 'h' : hours + 'h ' + Math.floor(seconds % 3600 / 60) + 'm';
  return 'OVHcloud retry time: ' + retryDate.format(deadline) + ' (' + remaining + ' left)';
}
useLocalBtn.onclick = () => {
  if (active || disabledSet.has('ollm')) return;
  selectTarget('ollm');
  questionEl.focus();
};

function renderCooldown() {
  clearTimeout(cooldownTimer);
  const entries = target === 'workflow' && mode === 'all' ? [...extraTargets.values()] : [extraTargets.get(target)];
  const waiting = [];
  let expired = false, soonest = Infinity;
  const now = Date.now();
  for (const agent of entries) {
    if (!agent?.retryAt) continue;
    const seconds = Math.ceil((agent.retryAt - now) / 1000);
    if (seconds > 0) {
      const label = retryLabel(seconds, agent.retryAt);
      waiting.push(target === 'workflow' ? agent.label + ' · ' + label : label);
      soonest = Math.min(soonest, seconds);
    } else expired = true;
  }
  cooldownNoteEl.hidden = !waiting.length && !expired;
  cooldownNoteEl.textContent = waiting.length ? waiting.join(' · ') : expired ? 'Wait finished. You can send again.' : '';
  sendBtn.disabled = !initialized || !filesReady || savingWorkflow || (target !== 'workflow' && waiting.length > 0);
  useLocalBtn.hidden = target === 'workflow' || soonest < 3600 || !waiting.length || disabledSet.has('ollm');
  useLocalBtn.disabled = Boolean(active);
  if (waiting.length) cooldownTimer = setTimeout(renderCooldown, soonest >= 3660 ? 60000 : 1000);
}

workflow.disabled = true;
sendBtn.disabled = true;
function setMode(value) {
  mode = value;
  workflow.value = value;
  renderCooldown();
  for (const button of tabButtons) button.disabled = Boolean(active) || disabledSet.has(button.dataset.target);
  let hint;
  if (disabledSet.has(target)) hint = 'Provider switched off in Settings';
  else if (target === 'ollm') hint = 'Qwen3 4B Instruct · local';
  else if (target !== 'workflow') hint = (connected[target] || extraTargets.has(target)) ? targetLabel(target) : 'Select an available agent or open Settings';
  else if (value === 'all') hint = workflows.all;
  else {
    const activeRecipients = recipients();
    hint = activeRecipients.length === 0 ? 'Enable and connect a provider in Settings' : activeRecipients.length === 1 ? names[activeRecipients[0]] : workflows[value];
  }
  recipientHintEl.textContent = hint;
}

let requests = [], visible = 20, renderedCount = 0, rowsDirty = true, loadId = 0, initialized = false;
const format = n => n == null ? '—' : n.toLocaleString();
const actionLabels = {answer:'reply', agent:'reply', blend:'combined reply', plan:'plan', routed:'step'};

function buildRow(r) {
  const row = node('tr'), first = node('td');
  first.append(
    node('span', '', (names[r.provider] || (r.provider === 'claude' ? 'Claude' : r.provider)) + ' · ' + (actionLabels[r.action] || r.action)),
    node('small', '', new Date(r.time).toLocaleString() + (r.model ? ' · ' + r.model : ''))
  );
  row.append(first);
  const total = r.sent == null || r.received == null ? null : r.sent + r.received;
  row.append(node('td', '', format(r.sent)), node('td', '', format(r.received)), node('td', '', format(total)));
  return row;
}

function showRows(appendOnly = false) {
  if (!ledgerDetailsEl.open) {
    rowsDirty = true;
    return;
  }
  const limit = Math.min(requests.length, visible);
  const frag = document.createDocumentFragment();
  if (appendOnly && !rowsDirty) {
    for (let i = renderedCount; i < limit; i++) frag.append(buildRow(requests[i]));
    requestRowsEl.append(frag);
  } else {
    for (let i = 0; i < limit; i++) frag.append(buildRow(requests[i]));
    requestRowsEl.replaceChildren(frag);
  }
  renderedCount = limit;
  rowsDirty = false;
  moreRowsBtn.hidden = requests.length <= visible;
}

ledgerDetailsEl.addEventListener('toggle', () => {
  if (ledgerDetailsEl.open && rowsDirty) showRows(false);
});
moreRowsBtn.onclick = () => { visible += 20; showRows(true); };

let ledgerTimer = null;
function scheduleRefreshLedger(delayMs = 150) {
  clearTimeout(ledgerTimer);
  ledgerTimer = setTimeout(() => { ledgerTimer = null; refreshLedger(); }, delayMs);
}

async function refreshLedger() {
  clearTimeout(ledgerTimer); ledgerTimer = null;
  const id = ++loadId;
  try {
    const res = await fetch('/api/status', {method:'POST', headers:{'Content-Type':'application/json','X-BrainBot-Session':session}, body:'{}'});
    if (!res.ok) throw Error();
    const state = await res.json();
    if (id !== loadId) return;
    connected = state.connected;
    setDisabledProviders(state.models.disabledProviders);
    extraTargets = new Map(state.extraTargets.map(agent => ['api:' + agent.provider + ':' + agent.model, {...agent, label: agent.name + ' · ' + agent.model}]));
    const nextMode = initialized ? mode : (state.models.workflow || 'blend');
    if (!initialized) {
      initialized = true;
      workflow.disabled = false;
    }
    syncAgentMenu(true);
    setMode(nextMode);
    const t = state.totals;
    requests = state.requests;
    $('sumSent').textContent = format(t.sent);
    $('sumReceived').textContent = format(t.received);
    $('sumTotal').textContent = format(t.sent + t.received);
    $('coverage').textContent = t.incomplete ? 'Reported tokens only. Full counts unavailable for ' + format(t.incomplete) + (t.incomplete === 1 ? ' request.' : ' requests.') : '';
    $('historyCount').textContent = '(' + format(requests.length) + ')';
    rowsDirty = true;
    showRows(false);
  } catch { if (id === loadId) $('coverage').textContent = 'Could not load usage. Reopen the workspace to retry.'; }
}

workflow.onchange = async () => {
  const next = workflow.value;
  savingWorkflow = true;
  workflow.disabled = true;
  sendBtn.disabled = true;
  try {
    const res = await fetch('/api/workflow', {method:'POST', headers:{'Content-Type':'application/json','X-BrainBot-Session':session}, body:JSON.stringify({workflow:next})});
    if (!res.ok) throw Error();
    setMode(next); $('workflowNote').textContent = 'Saved.';
  } catch { workflow.value = mode; $('workflowNote').textContent = 'Could not save the workflow.'; }
  finally { savingWorkflow = false; workflow.disabled = false; renderCooldown(); }
};

const files = chatFiles({api:accountPost, restore:restoreChat, setReady(ready) { filesReady = ready; renderCooldown(); }});
files.init();
setupPlugins({
  api: accountPost,
  onCloseMenu: closeCompactMenu,
  onSendToChat(text, preset = 'chat') {
    if (presets[preset]) {
      formEl.elements.preset.value = preset;
      questionEl.placeholder = presets[preset].hint;
    }
    questionEl.value = String(text || '').slice(0, 8000);
    location.hash = 'workspace';
    requestAnimationFrame(() => {
      questionEl.focus();
      questionEl.scrollIntoView({behavior: 'smooth', block: 'center'});
    });
  }
});
refreshLedger();
window.addEventListener('hashchange', () => {
  if (location.hash === '#workspace') refreshLedger();
});
window.addEventListener('agent-list-changed', refreshLedger);
window.addEventListener('providers-changed', event => {
  ++loadId; setDisabledProviders(event.detail); setMode(mode); refreshLedger();
});

async function accountPost(route, payload) {
  const res = await fetch('/api/' + route, {method:'POST', headers:{'Content-Type':'application/json','X-BrainBot-Session':session}, body:JSON.stringify(payload)});
  const data = await res.json();
  if (!res.ok) throw Error(data.error || 'Could not update Accounts.');
  return data;
}
function openAccounts() { location.hash = 'accounts'; }
$('accounts').onclick = openAccounts;

function busy(value) {
  uploads.lock(value);
  sendBtn.hidden = value; stopBtn.hidden = !value;
  for (const button of tabButtons) button.disabled = value || disabledSet.has(button.dataset.target);
  files.lock(value); workflow.disabled = value;
}
stopGoalBtn.onclick = stopBtn.onclick = () => active?.abort();

function restoreChat(records) {
  savedSources = [];
  for (const record of records) if (record.attachments) savedSources = record.attachments;
  uploads.restore(savedSources);
  if (records.length) selectTarget(records[records.length - 1].target || 'workflow');
  const presetID = records[records.length - 1]?.preset || 'chat';
  formEl.elements.preset.value = presetID; questionEl.placeholder = presets[presetID].hint;
  activityEl.hidden = true;
  turns.length = 0; questionEl.value = ''; issueEl.hidden = true;
  let sources = [];
  const frag = document.createDocumentFragment();
  for (const record of records) {
    if (record.attachments) sources = record.attachments;
    const turn = {question:record.question}, section = node('article', 'turn'), head = node('div', 'turnHead');
    head.append(turnHeading(record)); section.append(head);
    for (const reply of record.replies) {
      const view = card(reply.key, reply.label, record.id);
      view.finish(reply.text, reply.error);
      if (reply.error && reply.text.includes('OVHcloud AI Endpoints returned HTTP 429. Check quota and rate limits.'))
        view.outer.append(node('small', 'hint', 'Saved error from an earlier request.'));
      section.append(view.outer);
      if (!reply.error && reply.key.startsWith('step:goal-draft:')) {
        const id = reply.key.split(':').slice(3).join(':');
        turn[id] = reply.text;
      } else if (!reply.error && !reply.key.startsWith('step:')) turn[reply.key] = reply.text;
    }
    if (!record.replies.length) section.append(node('p', 'hint', 'No reply was saved for this message.'));
    if (record.proposal) offerPlan(record, section, sources, conversationContext());
    if (Object.keys(turn).length === 1 && !record.proposal) {
      const plan = record.replies.find(r => r.key === 'step:plan' && !r.error);
      if (plan) { turn.ollm = plan.text; section.append(node('p', 'hint', 'Plan kept.')); }
    }
    if (Object.keys(turn).length > 1) turns.push(turn);
    frag.append(section);
  }
  turnsEl.replaceChildren(frag);
  document.body.classList.toggle('working', !!records.length);
  $('label').textContent = records.length ? 'Follow-up message' : 'Your message';
  if (!workspaceEl.hidden && !$('chatPane').hidden) questionEl.focus({preventScroll:true});
}

questionEl.addEventListener('keydown', e => {
  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && !active) { e.preventDefault(); formEl.requestSubmit(); }
});

async function call(payload, signal, onManual, manualHost) {
  const res = await fetch('/api/ask', {method:'POST', headers:{'Content-Type':'application/json','X-BrainBot-Session':session}, body:JSON.stringify(payload), signal});
  const body = await res.json();
  scheduleRefreshLedger(200);
  if (!res.ok) {
    if (body.code === 'ovh_rate_limit' && Number.isFinite(body.retryAt)) {
      const agent = extraTargets.get('api:' + payload.provider + ':' + payload.model);
      if (agent) { agent.retryAt = body.retryAt; renderCooldown(); }
    }
    const error = new Error(body.error || 'Request failed.');
    error.code = body.code;
    error.retryAt = body.retryAt;
    throw error;
  }
  if (body.manual && payload.provider === 'claude') {
    onManual();
    return manualClaude(payload, signal, manualHost, body.prompt);
  }
  return body.answer;
}

function manualClaude(payload, signal, host, taskPrompt) {
  const result = host || turnsEl.lastElementChild.querySelector('[data-key="claude"]');
  if (!result || signal.aborted) throw Error('Stopped.');
  const box = node('div', 'manualReply'), label = node('label', '', 'Prompt for Claude'), prompt = node('textarea');
  const prior = payload.history.map(t => 'Previous question: ' + t.question + '\nClaude reply: ' + t.answer);
  prompt.value = taskPrompt || [...prior, payload.question].join('\n\n'); prompt.readOnly = true; label.append(prompt);
  const copy = node('button', '', 'Copy prompt'), link = node('a', '', 'Open Claude ↗');
  link.href = 'https://claude.ai/new'; link.target = '_blank'; link.rel = 'noreferrer';
  copy.onclick = async () => { try { await navigator.clipboard.writeText(prompt.value); copy.textContent = 'Copied'; } catch { prompt.select(); } };
  const paste = node('label', '', 'Paste Claude’s reply'), reply = node('textarea'), use = node('button', '', 'Save reply to chat'), skip = node('button', '', 'Skip Claude');
  paste.append(reply); use.disabled = true; reply.maxLength = 500000; reply.oninput = () => { use.disabled = !reply.value.trim(); };
  const links = node('div', 'agentButtons'); links.append(copy, link);
  const buttons = node('div', 'agentButtons'); buttons.append(use, skip);
  box.append(label, links, paste, buttons); result.append(box);
  return new Promise((resolve, reject) => {
    function finish(error, code) {
      signal.removeEventListener('abort', stop); window.removeEventListener('providers-changed', checkEnabled);
      box.remove();
      if (error) reject(Object.assign(Error(error), {code})); else resolve(reply.value.trim());
    }
    function checkEnabled() {
      if (disabledSet.has('claude')) finish('Claude was switched off in Settings.', 'provider_disabled');
    }
    window.addEventListener('providers-changed', checkEnabled);
    const stop = () => finish('Stopped.'); signal.addEventListener('abort', stop, {once:true});
    use.onclick = () => { if (reply.value.trim()) finish(); }; skip.onclick = () => finish('Claude skipped.'); checkEnabled();
  });
}

function card(id, label = names[id], recordID) {
  const outer = node('article', 'result' + (id === 'blend' ? ' blended' : ''));
  const header = node('div', 'resultHead'), title = node('h3');
  outer.dataset.key = id; outer.dataset.label = label || 'Combined reply';
  if (id !== 'blend') title.append(node('i', 'dot ' + id));
  title.append(id === 'blend' ? 'Blended answer' : label);
  const copy = node('button', 'textbtn copy', 'Copy'); copy.hidden = true;
  const body = node('p', 'resultText pending', id === 'blend' ? 'Waiting for both replies…' : 'Waiting for ' + label + '…');
  copy.onclick = async () => {
    try { await navigator.clipboard.writeText(body.textContent); copy.textContent = 'Copied'; }
    catch { copy.textContent = 'Select text to copy'; }
    setTimeout(() => { copy.textContent = 'Copy'; }, 1800);
  };
  const save = node('button', 'textbtn', 'Save reply'); save.type = 'button'; save.hidden = true;
  save.onclick = () => files.exportFile(recordID, outer.dataset.key);
  const actions = node('div', 'replyActions'); actions.append(copy, save);
  header.append(title, actions); outer.append(header, body);
  return {
    outer,
    finish(text, error = false) {
      body.className = 'resultText' + (error ? ' errorText' : ''); body.textContent = text; copy.hidden = error; save.hidden = error;
      if (!error) showProjectFiles(outer, body, text);
    },
    progress(text) { body.textContent = text; }
  };
}

function history(key) {
  return turns.filter(t => t[key]).slice(-4).map(t => ({question:t.question, answer:t[key].slice(0, 6000)}));
}
function errorText(err, signal) {
  if (signal.aborted) return 'Stopped.';
  if (err instanceof TypeError) return 'Lost contact with Brain Bot. Check that the launcher is still open.';
  return err.message;
}

function trackActivity(signal, preset, attachments) {
  const pending = new Map(), started = performance.now();
  let completed = 0, failed = 0;
  function say(text) { activityTextEl.textContent = text; }
  function tick() {
    const seconds = Math.floor((performance.now() - started) / 1000);
    activityTimeEl.textContent = seconds < 60 ? seconds + 's' : Math.floor(seconds / 60) + 'm ' + seconds % 60 + 's';
  }
  function render() {
    if (signal.aborted) { say('Stopping…'); return; }
    const labels = [...pending.values()];
    const parts = labels.slice(0, 3);
    if (labels.length > 1) parts.unshift(labels.length + ' pending requests');
    if (labels.length > 3) parts.push('+' + (labels.length - 3) + ' more active');
    if (completed) parts.push(completed + ' completed');
    if (failed) parts.push(failed + ' failed or skipped');
    say(parts.join(' · '));
  }
  stopGoalBtn.hidden = preset !== 'goal';
  activityEl.hidden = false; activityEl.classList.add('active'); say('Saving your message…'); tick();
  const timer = setInterval(tick, 1000);
  signal.addEventListener('abort', render, {once:true});
  return {
    say,
    async request(payload, signal, updateCard, label, manualHost, stepTitle) {
      const name = label || names[payload.provider] || payload.provider;
      const phase = payload.goalPass ? name + ' · ' + stepTitle : payload.action === 'blend' ? 'ChatGPT is combining the replies' :
        payload.action === 'plan' ? name + ' is planning the steps' :
        payload.action === 'routed' && stepTitle ? name + ' · ' + stepTitle : payload.action === 'routed' ? name + ' is working on “' + payload.task + '”' : 'Waiting for ' + name;
      function update(text) { pending.set(payload, text); updateCard?.(text); render(); }
      update(phase);
      try {
        const answer = await call({preset, ...payload, attachments}, signal, () => update('Waiting for you to paste Claude’s reply'), manualHost);
        completed++; return answer;
      } catch (err) { failed++; throw err; }
      finally { pending.delete(payload); render(); }
    },
    finish(text) {
      stopGoalBtn.hidden = true;
      clearInterval(timer); signal.removeEventListener('abort', render); activityEl.classList.remove('active'); tick(); say(text);
    }
  };
}

function conversationContext() {
  return turns.slice(-4).map(t => ({question:t.question, answer:(t.blend || t.openai || t.google || t.ollm || t.claude || Object.entries(t).find(([k]) => k.startsWith('api:'))?.[1] || '').slice(0, 6000)}));
}

function offerPlan(record, section, attachments, context) {
  const box = node('div', 'planChoice');
  box.dataset.target = record.target;
  const question = node('p', '', 'Would you like me to make it?');
  const yes = node('button', '', 'Yes, make it'), no = node('button', '', 'Keep the plan');
  yes.type = no.type = 'button';
  yes.onclick = () => submitTurn({record, section, attachments, context});
  no.onclick = async () => {
    if (active || !files.canSend()) return;
    files.lock(true);
    const plan = record.replies.find(reply => reply.key === 'step:plan');
    if (plan) turns.push({question:record.question, ollm:plan.text});
    delete record.proposal;
    box.replaceChildren(node('p', 'hint', 'Plan kept.'));
    try { await files.persist(record); }
    catch { $('fileNotice').textContent = 'Could not save your choice. Use Retry save.'; }
    finally { files.lock(false); }
  };
  box.append(question, yes, no); section.append(box);
}

formEl.onsubmit = e => { e.preventDefault(); submitTurn(); };

function waitForGoalRetry(until, signal, update) {
  return new Promise((resolve, reject) => {
    let timer;
    function finish() {
      clearTimeout(timer);
      signal.removeEventListener('abort', finish);
      if (signal.aborted) reject(Error('Stopped.'));
      else resolve();
    }
    function tick() {
      const remaining = until - Date.now();
      if (signal.aborted || remaining <= 0) { finish(); return; }
      update('Goal waiting for OVHcloud · ' + Math.ceil(remaining / 1000) + 's');
      timer = setTimeout(tick, Math.min(1000, remaining));
    }
    signal.addEventListener('abort', finish, {once:true}); tick();
  });
}

async function submitTurn(resume) {
  if (uploads.reading || active || sendBtn.disabled || !files.canSend()) return;
  if (!resume) {
    const offer = turnsEl.lastElementChild?.querySelector('.planChoice button');
    const reply = questionEl.value.trim().toLowerCase().replace(/[.!]+$/, '');
    const accept = /^(?:yes(?: please|,? (?:make|do|write) it)?|go ahead|make it|do it|write it)$/.test(reply);
    const decline = /^(?:no(?: thanks)?|keep (?:the|this) plan|just the plan)$/.test(reply);
    if (offer && offer.parentElement.dataset.target === target && (accept || decline)) {
      questionEl.value = '';
      (accept ? offer : offer.nextElementSibling).click();
      return;
    }
  }
  const attachments = resume?.attachments || uploads.files;
  const question = resume?.record.question || questionEl.value.trim() || (attachments.length ? 'Summarise the attached files.' : '');
  if (!question) return;
  const destination = resume?.record.target || target;
  const workflowMode = resume?.record.proposal?.mode || mode;
  const runMode = (resume || destination === 'workflow') ? workflowMode : 'single';
  const ids = recipients(destination, workflowMode);
  if ((resume || destination !== 'workflow') && runMode !== 'all' && !ids.length) { openAccounts(); return; }
  const controller = new AbortController(), signal = controller.signal;
  active = controller; busy(true); issueEl.hidden = true;
  const preset = resume?.record.preset || formEl.elements.preset.value;
  const selected = runMode === 'blend' && ids.length === 1 ? 'single' : runMode, turn = {question};
  const record = resume?.record || {id:crypto.randomUUID(), question, preset, target:destination, replies:[]};
  const approved = record.proposal;
  if (resume) {
    delete record.proposal;
    resume.section.querySelector('.planChoice')?.remove();
  }
  if (!resume && (attachments.length !== savedSources.length || attachments.some((file, i) => file !== savedSources[i]))) record.attachments = attachments;
  const activity = trackActivity(signal, approved && preset === 'plan' ? 'build' : preset, attachments);
  let workPlan, goalStatus;
  const request = (payload, ...args) => activity.request({...payload, workPlan}, ...args);
  try { await files.persist(record); }
  catch {
    if (resume) {
      record.proposal = approved;
      offerPlan(record, resume.section, attachments, resume.context);
    }
    activity.finish('Could not save your message.'); active = null; busy(false); return;
  }
  if (!resume) savedSources = attachments;
  const section = resume?.section || node('article', 'turn'), head = node('div', 'turnHead'), grid = node('div', 'cards');
  section.tabIndex = -1; if (!resume) { head.append(turnHeading(record)); section.append(head); }
  const responses = Object.fromEntries((selected === 'all' ? [] : ids).map(id => [id, card(id, targetLabel(id), record.id)]));
  grid.append(...Object.values(responses).map(v => v.outer));
  let merged, details;
  if (selected === 'blend') {
    merged = card('blend', 'Combined reply', record.id); details = node('details'); details.open = true;
    details.append(node('summary', '', 'Individual replies'), grid);
  }
  if (!resume) turnsEl.append(section); document.body.classList.add('working');
  $('label').textContent = 'Follow-up question';
  if (!resume) questionEl.value = ''; section.focus(); section.scrollIntoView({block:'start'});
  function collectReplies() {
    record.replies = [...section.querySelectorAll('.result[data-key]')].map(view => {
      const body = view.querySelector('.resultText');
      return {key:view.dataset.key, label:view.dataset.label, text:body.textContent, error:body.classList.contains('errorText') || body.classList.contains('pending')};
    });
    if (!record.replies.length && !issueEl.hidden) record.replies.push({key:'step:error', label:'Request status', text:issueEl.textContent, error:true});
  }
  async function saveReplies() { collectReplies(); await files.persist(record); }

  const context = resume?.context || conversationContext();
  function show(title, description) {
    const block = node('div', 'result routedStep'); block.dataset.key = 'step:' + section.querySelectorAll('.result').length; block.dataset.label = title + ' · ' + description;
    const heading = node('h3', '', title), note = node('p', 'hint', description), output = node('p', 'resultText pending', 'Waiting…');
    block.append(heading, note, output); section.append(block);
    return {
      outer:block,
      progress(text) { output.textContent = text; },
      finish(text, error = false) {
        output.className = 'resultText' + (error ? ' errorText' : ''); output.textContent = text;
        if (!error) showProjectFiles(block, output, text);
      }
    };
  }
  async function completeTurn(key) {
    if (!key || !turn[key]) return;
    turns.push(turn);
    if (preset !== 'goal' || signal.aborted) return;
    const writer = key === 'blend' ? 'openai' : key;
    const reviewer = destination === 'workflow' ? 'ollm' : writer;
    const roles = {review:reviewer, revise:writer};
    await saveReplies();
    goalStatus = await followGoal({
      question, draft:turn[key], signal,
      display(phase, pass) {
        const id = roles[phase], label = phase === 'review' ? 'Goal check' : 'Goal revision';
        const title = label + ' ' + pass + ' · ' + targetLabel(id);
        const view = show(title, phase === 'review' ? 'Checking the latest result against your goal.' : 'Updating the deliverable from the review.');
        return {...view, title};
      },
      async ask(phase, goalPass, view) {
        const id = roles[phase], agent = extraTargets.get(id);
        if (goalPass.draft.length > 400000) throw Error('The saved draft is too large for a single goal check. Split the goal into smaller deliverables.');
        const address = agent ? {action:'agent', provider:agent.provider, model:agent.model} : {action:'answer', provider:id};
        const send = () => activity.request({...address, question, history:context, preset:'goal', workPlan, goalPass}, signal, view.progress, targetLabel(id), view.outer, view.title);
        for (;;) {
          if (signal.aborted) throw Error('Stopped.');
          try { return await send(); }
          catch (error) {
            const delay = error.retryAt - Date.now();
            if (error.code !== 'ovh_rate_limit' || !(delay > 0 && delay <= 120000)) throw error;
            await waitForGoalRetry(error.retryAt, signal, text => { view.progress(text); activity.say(text); });
          }
        }
      },
      updated(text, view) {
        turn[key] = text;
        view.outer.dataset.key = 'step:goal-draft:' + view.outer.dataset.key.slice(5) + ':' + key;
      },
      save:saveReplies
    });
  }
  try {
    const localPlanRequest = destination === 'ollm' && (preset === 'plan' || /^(?:(?:please|can you|could you)\s+)?(?:plan|outline|(?:make|write|give) (?:me )?(?:a plan|an outline))\b/i.test(question));
    if ((destination === 'workflow' || localPlanRequest) && !approved) {
      const localPlanner = !disabledSet.has('ollm');
      const words = draftTarget(question, preset, context[context.length - 1]);
      const planOptions = {question, history:context, signal, call:activity.request, show, localPlanner};
      if (words) {
        const outline = await draftOutline({...planOptions, words});
        record.proposal = {mode:'route', words, outline};
      } else {
        const steps = await localPlan({...planOptions, call:(payload, ...args) => activity.request({...payload, preset: preset === 'plan' ? 'build' : preset, planningForApproval:true}, ...args)});
        record.proposal = {mode: localPlanRequest ? 'route' : workflowMode, steps};
      }
      if (signal.aborted) { delete record.proposal; throw Error('Stopped.'); }
      section.querySelector('.routedStep').dataset.key = 'step:plan';
      offerPlan(record, section, attachments, context);
      return;
    }
    if (approved?.steps) workPlan = approved.steps.map((step, i) => (i + 1) + '. ' + step.task).join('\n');
    if (selected === 'blend') section.append(merged.outer, details);
    else if (selected === 'single' || selected === 'compare' || selected === 'all') section.append(grid);
    if (selected === 'all') {
      try {
        activity.say('Loading the list of agents…');
        const completed = await askAll({
          question, history, call:request, signal, session, turn,
          cardFor(id, label) {
            if (responses[id]) return responses[id];
            const view = card(id, label, record.id); grid.append(view.outer); return view;
          }
        });
        if (completed) await completeTurn(['openai','google','ollm','claude',...Object.keys(turn).filter(id => id.startsWith('api:'))].find(id => turn[id]));
        else if (!questionEl.value) questionEl.value = question;
      } catch (err) { issueEl.hidden = false; issueEl.textContent = errorText(err, signal); if (!questionEl.value) questionEl.value = question; }
      return;
    }
    if (selected === 'route') {
      try {
        const words = approved.words;
        if (words) {
          const draft = await longDraft({question, history:context, words, outline:approved.outline, providers:ids, isEnabled:id => !disabledSet.has(id), call:activity.request, signal, show, checkpoint:saveReplies});
          const result = card(draft.provider, 'Full draft · ' + draft.written.toLocaleString() + ' words · ' + draft.authors.join(' + '), record.id);
          result.finish(draft.answer); section.append(result.outer);
          turn[draft.provider] = draft.answer; await completeTurn(draft.provider);
          return;
        }
        activity.say('Checking the selected models…');
        const state = await fetch('/api/status', {method:'POST', headers:{'Content-Type':'application/json','X-BrainBot-Session':session}, body:'{}', signal});
        if (!state.ok) throw Error('Could not read the selected models.');
        const result = await runRoute({question, available:ids, steps:approved.steps, history:context, models:(await state.json()).models, call:activity.request, signal, show});
        const last = section.querySelector('.routedStep:last-child'); if (last) last.dataset.key = result.provider;
        turn[result.provider] = result.answer; await completeTurn(result.provider);
      } catch (err) {
        issueEl.textContent = errorText(err, signal); issueEl.hidden = false;
        if (!questionEl.value) questionEl.value = question;
      }
      return;
    }
    const participants = Object.keys(responses);
    await Promise.all(participants.map(async provider => {
      try {
        const agent = extraTargets.get(provider);
        const dest = agent ? {action:'agent', provider:agent.provider, model:agent.model} : {action:'answer', provider, model:''};
        turn[provider] = await request({...dest, question, history:history(provider)}, signal, responses[provider].progress, targetLabel(provider), responses[provider].outer);
        responses[provider].finish(turn[provider]);
      } catch (err) { responses[provider].finish(errorText(err, signal), true); }
    }));
    if (merged) {
      if (signal.aborted || participants.some(id => !turn[id])) {
        merged.finish(signal.aborted ? 'Stopped.' : 'A blend needs both replies. Check the provider messages below.', true);
      } else if (participants.some(id => turn[id].length > 64000)) {
        merged.finish('The replies are too long to blend in full. The original replies are below. Ask for a shorter answer.', true);
      } else {
        merged.progress('ChatGPT is combining the replies…');
        try {
          turn.blend = await request({action:'blend', question, history:history('blend'), drafts:Object.fromEntries(participants.map(id => [id, turn[id]]))}, signal);
          merged.finish(turn.blend); details.open = false;
        } catch (err) { merged.finish(errorText(err, signal), true); }
      }
    }
    if (participants.some(id => turn[id])) {
      if (merged && !turn.blend) turns.push(turn);
      else await completeTurn(turn.blend ? 'blend' : participants.find(id => turn[id]));
    } else {
      if (!questionEl.value) questionEl.value = question;
      if (!turns.length) $('label').textContent = 'Your message';
    }
  } catch (err) {
    issueEl.textContent = errorText(err, signal); issueEl.hidden = false;
    if (!questionEl.value) questionEl.value = question;
  } finally {
    collectReplies();
    const errors = !issueEl.hidden || record.replies.some(reply => reply.error);
    const finished = signal.aborted ? 'Stopped.' : errors ? 'Finished with issues. See the messages above.' : record.proposal ? 'Plan ready. Waiting for your choice.' : goalStatus || 'Finished.';
    activity.say('Saving the chat…');
    try { await files.persist(record); activity.finish(finished); }
    catch { activity.finish('Chat save failed. Use Retry save.'); }
    active = null; busy(false); refreshLedger();
  }
}
