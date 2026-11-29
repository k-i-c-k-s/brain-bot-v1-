import {sourceRule} from './public/attachment-data.mjs';
import {presets,projectFormat,goalPrompt} from './public/presets.mjs';
import {readFileSync,statSync,writeFileSync,mkdirSync,renameSync,rmSync} from 'node:fs';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {dataRoot} from './preferences.mjs';

const rows = JSON.parse(readFileSync(new URL('./catalog.json', import.meta.url), 'utf8'));
const sessionKeys = new Map();
const configFile = () => path.join(dataRoot(), 'agents.json');
const modelOK = s => typeof s === 'string' && /^[a-zA-Z0-9@][a-zA-Z0-9_.:/@+-]{0,199}$/.test(s);
function envName(id) { return 'BRAINBOT_KEY_' + id.toUpperCase().replace(/-/g, '_'); }
function requiresKey(id) { return id !== 'ovhcloud-ai-endpoints'; }

// Precompute immutable catalog metadata & O(1) lookup maps once at startup.
const catalogById = new Map();
const catalogMeta = rows.map(row => {
  const {base, ...rest} = row;
  const supported = base !== '-';
  const env = envName(row.id);
  const legacyEnv = env.replace('BRAINBOT_', 'BRAINBOP_');
  const meta = {
    ...rest,
    supported,
    host: supported ? new URL(base).host : '',
    env,
    requiresKey: requiresKey(row.id)
  };
  catalogById.set(row.id, {...row, supported, env, legacyEnv, requiresKey: meta.requiresKey});
  return meta;
});

let savedCache = {file: null, stamp: undefined, value: null};
const ensuredDirs = new Set();

function saved() {
  const file = configFile();
  let stamp = null;
  try {
    const s = statSync(file);
    stamp = s.size + ':' + s.mtimeMs;
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
  if (savedCache.file === file && savedCache.stamp === stamp && savedCache.value) return savedCache.value;
  let value = {};
  if (stamp !== null) {
    try { value = JSON.parse(readFileSync(file, 'utf8')); }
    catch (err) { if (err.code !== 'ENOENT') throw err; }
  }
  savedCache = {file, stamp, value};
  return value;
}

function keyFor(id) {
  const entry = catalogById.get(id);
  const env = entry ? entry.env : envName(id);
  const legacy = entry ? entry.legacyEnv : env.replace('BRAINBOT_', 'BRAINBOP_');
  return sessionKeys.get(id) || process.env[env] || process.env[legacy] || '';
}

export function agents() {
  const config = saved();
  return {
    providers: catalogMeta.map(meta => {
      const cfg = config[meta.id];
      return {
        ...meta,
        hasKey: !!keyFor(meta.id),
        models: cfg?.models || [],
        account: cfg?.account || ''
      };
    })
  };
}

export function setAgent(v) {
  const state = {...saved()};
  const row = catalogById.get(v?.id);
  if (!row || !row.supported || !Array.isArray(v.models) || v.models.length > 512 || v.models.some(m => !modelOK(m)))
    throw Error('Enter valid text model IDs, one per line.');
  if (typeof v.key !== 'string' || v.key.length > 8192 || /[\r\n]/.test(v.key)) throw Error('Invalid API key.');
  if (v.models.length && row.id === 'cloudflare-workers-ai' && !/^[a-f0-9]{32}$/i.test(v.account || ''))
    throw Error('Enter your 32-character Cloudflare account ID.');
  state[row.id] = {models: [...new Set(v.models)], account: row.id === 'cloudflare-workers-ai' ? v.account : ''};
  const dir = dataRoot();
  if (!ensuredDirs.has(dir)) {
    mkdirSync(dir, {recursive:true, mode:0o700});
    ensuredDirs.add(dir);
  }
  const file = path.join(dir, 'agents.json'), tmp = file + '.' + randomUUID();
  try { writeFileSync(tmp, JSON.stringify(state), {mode:0o600}); renameSync(tmp, file); }
  finally { rmSync(tmp, {force:true}); }
  try {
    const s = statSync(file);
    savedCache = {file, stamp: s.size + ':' + s.mtimeMs, value: state};
  } catch { savedCache = {file: null, stamp: undefined, value: null}; }
  if (v.key) sessionKeys.set(v.id, v.key);
  if (v.forget || (v.models && !v.models.length)) sessionKeys.delete(v.id);
}

// OVHcloud limits anonymous requests across chats by client IP and model.
const ovhWindows = new Map();
const ovhExampleMap = new Map((catalogById.get('ovhcloud-ai-endpoints')?.examples || []).map(id => [id.toLowerCase(), id]));
function ovhModel(model) { return ovhExampleMap.get(model.toLowerCase()) || model; }
function ovhDeadline(entry) {
  return entry ? Math.max(entry.retryAt, entry.starts.length >= 2 ? entry.starts[0] + 60000 : 0) : 0;
}
export function agentRetryAt(provider, model, hasKey) {
  if (provider !== 'ovhcloud-ai-endpoints') return 0;
  const until = ovhDeadline(ovhWindows.get((hasKey ? 'project/' : 'anonymous/') + ovhModel(model)));
  return until > Date.now() ? until : 0;
}
function rateError(model, retryAt, upstream) {
  const reason = upstream ? 'OVHcloud returned HTTP 429 for ' : 'Brain Bot paused requests to ';
  return Object.assign(Error(reason + model + '.'), {code:'ovh_rate_limit', retryAt});
}
function reserveOvhCall(model, anonymous) {
  const now = Date.now();
  for (const [id, entry] of ovhWindows) {
    entry.starts = entry.starts.filter(time => time + 60000 > now);
    if (!entry.starts.length && entry.retryAt <= now) ovhWindows.delete(id);
  }
  const id = (anonymous ? 'anonymous/' : 'project/') + model;
  const entry = ovhWindows.get(id) || {starts:[], retryAt:0};
  const next = ovhDeadline(entry);
  if (next > now) throw rateError(model, next, false);
  if (anonymous) entry.starts.push(now);
  ovhWindows.set(id, entry);
  return id;
}
function ovhRateLimit(id, model, value) {
  const now = Date.now();
  // Retry-After is a delay in seconds or an HTTP date. Date.parse also accepts
  // unrelated inputs (such as "-1" and "1.5"), which aren't valid retry hints.
  let parsed;
  if (value && /^\d+$/.test(value)) parsed = now + Number(value) * 1000;
  else if (value && /^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)[a-z]*(?:,| )/i.test(value)) parsed = Date.parse(value);
  const next = Number.isFinite(new Date(parsed).getTime()) && parsed >= now ? parsed : now + 60000;
  const entry = ovhWindows.get(id) || {starts:[], retryAt:0};
  entry.retryAt = Math.max(next, entry.retryAt, entry.starts.length >= 2 ? entry.starts[0] + 60000 : 0);
  ovhWindows.set(id, entry);
  return rateError(model, entry.retryAt, true);
}
function windowsAnonymousRequest(url, body, signal) {
  const executable = path.join(process.env.SystemRoot, 'System32', 'curl.exe');
  const args = ['--disable','--silent','--show-error','--max-time','120','--write-out','\n%header{retry-after}\n%{http_code}',
    '--header','Content-Type: application/json','--data-binary','@-',url];
  return new Promise((resolve, reject) => {
    const child = execFile(executable, args, {windowsHide:true, signal, maxBuffer:4*1024*1024, encoding:'utf8'}, (error, stdout) => {
      if (error) { reject(error); return; }
      const boundary = stdout.lastIndexOf('\n');
      const status = Number(stdout.slice(boundary + 1));
      if (boundary < 0 || !Number.isInteger(status) || status < 200 || status > 599) {
        reject(Error('Invalid HTTP status from curl.')); return;
      }
      const headerStart = stdout.lastIndexOf('\n', boundary - 1);
      if (headerStart < 0) { reject(Error('Incomplete response from curl.')); return; }
      const retry = stdout.slice(headerStart + 1, boundary).trim();
      const text = stdout.slice(0, headerStart);
      resolve(new Response(text || null, {status, headers: retry ? {'Retry-After': retry} : {}}));
    });
    child.stdin.on('error', reject);
    child.stdin.end(body);
  });
}

export async function agentAnswer(p, signal, meter) {
  const state = saved();
  const row = catalogById.get(p.provider), cfg = state[p.provider];
  if (!row || !row.supported || !cfg?.models.includes(p.model)) throw Error('Enable this model in Settings first.');
  const key = keyFor(row.id);
  if (!key && row.requiresKey) throw Error('Add your API key in Settings.');
  let url = row.base.replace('{account_id}', cfg.account || '') + '/chat/completions';
  if (row.id === 'cohere' || row.id === 'ollama-cloud') url = row.base + '/chat';
  const headers = {'Content-Type': 'application/json'};
  if (key) headers.Authorization = 'Bearer ' + key;
  if (row.id === 'cline') headers['X-Response-Format'] = 'openai';
  const messages = [];
  if (p.goalPass) {
    const prompt = goalPrompt(p);
    messages.push({role:'system', content:prompt.instructions}, {role:'user', content:prompt.input});
  } else {
    if (p.attachments?.length) messages.push({role:'system', content:sourceRule});
    if (p.workPlan) messages.push({role:'system', content:'The user approved the work plan. Carry it out and deliver the result.'});
    for (const t of p.history) messages.push({role:'user', content:t.question}, {role:'assistant', content:t.answer});
    const question = (p.workPlan || p.attachments?.length) ? JSON.stringify({question:p.question, workPlan:p.workPlan, attachedFiles:p.attachments}) : p.question;
    const guidance = [presets[p.preset || 'chat'].instruction, projectFormat].filter(Boolean).join(' ');
    messages.push({role:'user', content: guidance ? guidance + '\n\n' + question : question});
  }
  // Older catalogues saved OVH's example IDs in lowercase. Keep existing chat selections usable.
  const isOvh = row.id === 'ovhcloud-ai-endpoints';
  const model = isOvh ? ovhModel(p.model) : p.model;
  const combined = AbortSignal.any([signal, AbortSignal.timeout(120000)]);
  combined.throwIfAborted();
  const limitId = isOvh ? reserveOvhCall(model, !key) : null;
  meter.start();
  const body = JSON.stringify(isOvh ? {model, messages, max_tokens:2048} : {model, messages, stream:false});
  let res;
  try {
    res = isOvh && !key && process.platform === 'win32'
      ? await windowsAnonymousRequest(url, body, combined)
      : await fetch(url, {method:'POST', redirect:'error', headers, body, signal:combined});
  } catch { throw Error(combined.aborted ? 'Request stopped or timed out.' : 'Could not reach ' + row.name + '.'); }
  if (isOvh && res.status === 429) {
    const error = ovhRateLimit(limitId, model, res.headers.get('retry-after'));
    await res.body?.cancel();
    throw error;
  }
  if (isOvh && (res.status === 403 || res.status === 401)) {
    await res.body?.cancel();
    const guidance = key
      ? 'Check the AI Endpoints access key and its Public Cloud project permissions in OVHcloud.'
      : 'The request was anonymous. Select OLLM in the sidebar to use local Qwen without a key, or add an OVHcloud AI Endpoints access key in Settings.';
    throw Error('OVHcloud refused access to ' + model + ' (HTTP ' + res.status + '). ' + guidance);
  }
  if (!res.ok) {
    await res.body?.cancel();
    throw Error(row.name + ' returned HTTP ' + res.status + '. ' + (res.status === 429 ? 'Check quota and rate limits.' : res.status === 401 || res.status === 403 ? 'Check your API key and model access.' : 'Check model availability and account billing.'));
  }
  let data; try { data = await res.json(); } catch { throw Error('Invalid provider response.'); }
  const u = data.usage;
  meter.usage(u?.prompt_tokens ?? u?.tokens?.input_tokens ?? data.prompt_eval_count,
    u?.completion_tokens ?? u?.tokens?.output_tokens ?? data.eval_count);
  const value = data.choices?.[0]?.message?.content ?? data.message?.content;
  const answer = Array.isArray(value) ? value.map(b => b.text || '').join('\n') : value;
  if (typeof answer !== 'string' || !answer.trim()) {
    if (isOvh && data.choices?.[0]?.finish_reason === 'length')
      throw Error('OVHcloud accepted the request. The model reached its output limit before returning a visible answer. Try a shorter task.');
    throw Error('The provider returned no text. Choose a chat model.');
  }
  return answer.trim();
}
