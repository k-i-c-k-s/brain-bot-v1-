const el = id => document.getElementById(id);
const claudeModelRe = /(?:^|[./:_-])(?:claude(?:$|[./:_-]|[0-9])|anthropic[/:.])/i;

export function disabledFor(disabled, provider, model = '') {
  return disabled.includes(provider) || (disabled.includes('claude') && claudeModelRe.test(model));
}

export function setupAgents(api, showCounts, addSwitch) {
  const list = el('extraList'), filter = el('providerFilter'), notice = el('extraNotice');
  let loading;
  function filterCards() {
    const term = filter.value.trim().toLowerCase();
    let visible = 0;
    for (const card of list.children) {
      const hidden = term ? !card.dataset.search.includes(term) : false;
      card.hidden = hidden;
      if (!hidden) visible++;
    }
    notice.textContent = list.children.length && !visible ? 'No matching providers.' : '';
  }
  filter.oninput = filterCards;
  function buildCard(row) {
    const card = el('extraTemplate').content.firstElementChild.cloneNode(true);
    card.dataset.provider = row.id;
    card.dataset.search = row.name.toLowerCase();
    const title = card.querySelector('h3'); title.textContent = row.name; title.id = 'extra-' + row.id;
    card.setAttribute('aria-labelledby', title.id);
    const form = card.querySelector('form'), {key, account, models} = form.elements;
    const status = card.querySelector('.connectionState'), message = form.querySelector('[role=status]');
    const note = card.querySelector('.providerNote'), link = card.querySelector('a');
    note.textContent = [row.host, row.note].filter(Boolean).join(' · ');
    link.hidden = !row.link; if (row.link) link.href = row.link;
    card.querySelector('.envName').textContent = row.env;
    card.querySelector('.cf').hidden = row.id !== 'cloudflare-workers-ai';
    function display(state) {
      models.value = state.models.join('\n'); key.value = ''; account.value = state.account;
      key.placeholder = state.hasKey ? 'Key available' : state.requiresKey ? 'Enter API key' : 'Optional for anonymous access';
      const enabled = state.models.length > 0;
      const missingKey = state.requiresKey && !state.hasKey;
      status.classList.toggle('connected', state.supported && enabled && !missingKey);
      const access = row.id === 'ovhcloud-ai-endpoints' ? (state.hasKey ? ' · using API key' : ' · anonymous') : '';
      status.textContent = enabled ? state.models.length + ' enabled' + (missingKey ? ' · key needed' : access) : 'Not enabled';
    }
    display(row);
    if (!row.supported) { form.hidden = true; status.textContent = 'Unavailable'; return card; }
    addSwitch(card, row.id, row.name);
    function values() { return models.value.trim().split(/\s+/).filter(Boolean); }
    form.querySelector('.examples').onclick = () => { models.value = [...new Set([...values(), ...row.examples])].join('\n'); };
    async function save(remove) {
      const selected = remove ? [] : values();
      if (!remove && !selected.length) { message.textContent = 'Enter a text model ID.'; models.focus(); return; }
      const controls = [...form.elements]; controls.forEach(item => item.disabled = true);
      try {
        const result = await api('set-agent', {id:row.id, models:selected, key: remove ? '' : key.value.trim(), account:account.value.trim(), forget:remove});
        display(result.provider); message.textContent = remove ? 'Disconnected.' : 'Provider saved.';
      } catch (err) { message.textContent = err.message; }
      finally { controls.forEach(item => item.disabled = false); }
    }
    form.onsubmit = e => { e.preventDefault(); save(false); };
    form.querySelector('.disconnect').onclick = () => save(true);
    return card;
  }
  return async function load() {
    if (list.children.length || loading) return;
    loading = true;
    try {
      const state = await api('agents');
      const frag = document.createDocumentFragment();
      for (const row of state.providers) frag.append(buildCard(row));
      list.append(frag);
      filterCards(); showCounts();
    } catch (err) { notice.textContent = err.message; } finally { loading = false; }
  };
}

export async function askAll({question, history, call, signal, session, turn, cardFor}) {
  const res = await fetch('/api/agents', {method:'POST', headers:{'Content-Type':'application/json','X-BrainBot-Session':session}, body:'{}', signal});
  if (!res.ok) throw Error('Could not load the recipient list.');
  const state = await res.json();
  const queue = [
    {id:'openai', label:'ChatGPT', provider:'openai', action:'answer'},
    {id:'google', label:'Gemini', provider:'google', action:'answer'},
    {id:'claude', label:'Claude', provider:'claude', action:'answer'}
  ].filter(item => state.connected[item.id] && !state.disabledProviders.includes(item.id));
  for (const row of state.providers) for (const model of row.models) {
    if (disabledFor(state.disabledProviders, row.id, model)) continue;
    queue.push({id:'api:' + row.id + ':' + model, label:row.name + ' · ' + model, provider:row.id, model, action:'agent'});
  }
  if (!queue.length) throw Error('Enable and connect a provider in Settings first.');
  for (const item of queue) {
    item.card = cardFor(item.id, item.label);
    item.card.progress('Queued');
  }
  let index = 0, completed = 0;
  async function worker() {
    while (index < queue.length) {
      const item = queue[index++];
      try {
        if (signal.aborted) throw Error('Stopped.');
        const text = await call({action:item.action, provider:item.provider, model:item.model, question, history:history(item.id)}, signal, item.card.progress, item.label);
        item.card.finish(text); turn[item.id] = text; completed++;
      } catch (err) { item.card.finish(signal.aborted ? 'Stopped.' : err.message, true); }
    }
  }
  await Promise.all(Array.from({length: Math.min(4, queue.length)}, worker));
  return completed;
}
