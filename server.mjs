import {validAttachments} from './public/attachment-data.mjs';
import {disabledFor} from './public/all.js';
import {validPreset} from './public/presets.mjs';
import {cancelCodexLogin} from './codex-login.mjs';
import {openWindow,reportWindowError} from './app-window.mjs';
import {backup,changed,finishBackups} from './backups.mjs';
import {workspace} from './workspace.mjs';
import {agents,setAgent,agentAnswer,agentRetryAt} from './agents.mjs';
import {handlePluginsApi} from './plugins.mjs';
import http from 'node:http';
import {createHash,randomBytes} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {gzip,gzipSync} from 'node:zlib';
import {promisify} from 'node:util';
import {spawn} from 'node:child_process';
import {ask, promptFor, accounts, accountAction, connect, providerInfo} from './providers.mjs';
import {preferences, validModels, saveModels, tracker, activity} from './preferences.mjs';

const gzipAsync = promisify(gzip);
const infoRequests = new Map();
let key = randomBytes(24).toString('hex');

const assets = new Map([
  ['/', ['index.html','text/html; charset=utf-8']],
  ['/duet.css', ['duet.css','text/css; charset=utf-8']],
  ['/presets.mjs', ['presets.mjs','text/javascript; charset=utf-8']],
  ['/routing.js', ['routing.js','text/javascript; charset=utf-8']],
  ['/all.js', ['all.js','text/javascript; charset=utf-8']],
  ['/backup.js', ['backup.js','text/javascript; charset=utf-8']],
  ['/chat-files.js', ['chat-files.js','text/javascript; charset=utf-8']],
  ['/settings.js', ['settings.js','text/javascript; charset=utf-8']],
  ['/plugins.js', ['plugins.js','text/javascript; charset=utf-8']],
  ['/home.js', ['home.js','text/javascript; charset=utf-8']],
  ['/brain-bot.ico', ['brain-bot.ico','image/x-icon']],
  ...['goal.mjs','project-files.js','attachment-data.mjs','attachments.js','pdf.min.mjs','pdf.worker.min.mjs','jszip.min.js'].map(name => ['/' + name, [name,'text/javascript; charset=utf-8']]),
  ['/duet.js', ['duet.js','text/javascript; charset=utf-8']]
]);

const postRoutes = new Set([
  '/api/provider-enabled','/api/account-action','/api/backup','/api/workspace',
  '/api/ask','/api/accounts','/api/connect','/api/settings','/api/status',
  '/api/provider','/api/agents','/api/set-agent','/api/workflow','/api/plugins'
]);

const appWindow = process.argv.includes('--app-window');
const legacyDesktop = process.argv.includes('--desktop');
const browserWindow = process.argv.includes('--browser-window');
const desktop = appWindow || browserWindow || legacyDesktop;
const windows = new Set();
let closeTimer;
function scheduleClose(delay) {
  clearTimeout(closeTimer);
  closeTimer = setTimeout(shutdown, delay);
}

// Lazy in-memory cache for static assets (with pre-compressed gzip buffers + ETag).
const assetCache = new Map();
const assetLoads = new Map();
let indexTemplate = null;
let renderedIndex = {key: null, raw: null, gzip: null};

async function loadStaticAsset(url) {
  if (assetCache.has(url)) return assetCache.get(url);
  if (assetLoads.has(url)) return assetLoads.get(url);
  const [file, type] = assets.get(url);
  const load = (async () => {
    const raw = await readFile(new URL('./public/' + file, import.meta.url));
    const etag = '"' + createHash('sha1').update(raw).digest('base64url').slice(0, 16) + '"';
    const compressible = raw.length >= 1024 && !type.startsWith('image/');
    const compressed = compressible ? await gzipAsync(raw, {level:6}) : null;
    const entry = {raw, gzip: compressed && compressed.length < raw.length ? compressed : null, etag, type};
    assetCache.set(url, entry);
    return entry;
  })().finally(() => assetLoads.delete(url));
  assetLoads.set(url, load);
  return load;
}

async function getIndexBuffers() {
  if (!indexTemplate) {
    let html = await readFile(new URL('./public/index.html', import.meta.url), 'utf8');
    if (desktop) html = html.replace('</head>', '<script defer src="/window.js"></script></head>');
    indexTemplate = html;
  }
  if (renderedIndex.key !== key) {
    const raw = Buffer.from(indexTemplate.replace('DUET_SESSION_TOKEN', key), 'utf8');
    const compressed = await gzipAsync(raw, {level:6});
    renderedIndex = {key, raw, gzip: compressed.length < raw.length ? compressed : null};
  }
  return renderedIndex;
}

const controllers = new Map();
let cachedHost = '', cachedOrigin = '';
const origin = () => cachedOrigin || ('http://127.0.0.1:' + server.address().port);

function acceptsGzip(req) {
  const enc = req.headers['accept-encoding'];
  return typeof enc === 'string' && enc.includes('gzip');
}

function json(req, res, code, value) {
  const raw = Buffer.from(JSON.stringify(value), 'utf8');
  if (raw.length >= 4096 && acceptsGzip(req)) {
    const compressed = gzipSync(raw, {level:1});
    if (compressed.length < raw.length) {
      res.writeHead(code, {
        'Content-Type':'application/json; charset=utf-8',
        'Content-Encoding':'gzip',
        'Vary':'Accept-Encoding',
        'Content-Length':compressed.length
      });
      return res.end(compressed);
    }
  }
  res.writeHead(code, {'Content-Type':'application/json; charset=utf-8', 'Content-Length':raw.length});
  res.end(raw);
}

function validText(v, max) { return typeof v === 'string' && v.trim().length > 0 && v.length <= max; }
function valid(v) {
  if (!v || (v.workPlan !== undefined && !validText(v.workPlan, 5000)) || !validAttachments(v.attachments) || !validPreset(v.preset) || !validText(v.question, 8000) || !Array.isArray(v.history) || v.history.length > 4) return false;
  if (!v.history.every(t => t && validText(t.question, 8000) && validText(t.answer, 6000))) return false;
  if (v.goalPass !== undefined) {
    const pass = v.goalPass;
    if (v.preset !== 'goal' || !['answer','agent'].includes(v.action) || !pass ||
      !validText(pass.draft, 400000) || !['review','revise'].includes(pass.phase) ||
      (pass.phase === 'revise' && !validText(pass.feedback, 6000))) return false;
  }
  if (v.action === 'agent') return typeof v.provider === 'string' && typeof v.model === 'string';
  if (v.action === 'blend') return v.drafts && validText(v.drafts.openai, 64000) && validText(v.drafts.google, 64000) && (!Object.hasOwn(v.drafts, 'claude') || validText(v.drafts.claude, 64000)) && Object.keys(v.drafts).every(k => ['openai','google','claude'].includes(k));
  if (v.action === 'plan') return ['openai','google','claude','ollm'].includes(v.provider);
  if (v.action === 'routed') return ['openai','google','claude','ollm'].includes(v.provider) && validText(v.task, 8000) && typeof v.final === 'boolean' && Array.isArray(v.inputs) && v.inputs.length <= 2 && v.inputs.every(x => x && validText(x.task, 1400) && validText(x.answer, 64000));
  return v.action === 'answer' && ['openai','google','claude','ollm'].includes(v.provider);
}

const CSP = "default-src 'none'; script-src 'self'; worker-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'";
const WINDOW_JS = Buffer.from("window.brainBotWindow=new EventSource('/window-events');", 'utf8');

const server = http.createServer(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Content-Security-Policy', CSP);
  const expectedHost = cachedHost || origin().slice(7);
  if (req.headers.host !== expectedHost) return json(req, res, 403, {error:'Use the local address printed in the Brain Bot window.'});

  try {
    if (req.method === 'GET') {
      if (desktop && req.url === '/window.js') {
        res.writeHead(200, {'Content-Type':'text/javascript; charset=utf-8', 'Content-Length':WINDOW_JS.length});
        return res.end(WINDOW_JS);
      }
      if (desktop && req.url === '/window-events') {
        clearTimeout(closeTimer); windows.add(res);
        res.writeHead(200, {'Content-Type':'text/event-stream', 'Connection':'keep-alive'});
        res.write(': window connected\n\n');
        const keepalive = setInterval(() => res.write(': open\n\n'), 20000);
        res.on('close', () => {
          clearInterval(keepalive); windows.delete(res);
          if (!windows.size && server.listening) scheduleClose(9000);
        });
        return;
      }
      if (req.url === '/') {
        const idx = await getIndexBuffers();
        if (idx.gzip && acceptsGzip(req)) {
          res.writeHead(200, {'Content-Type':'text/html; charset=utf-8', 'Content-Encoding':'gzip', 'Vary':'Accept-Encoding', 'Content-Length':idx.gzip.length});
          return res.end(idx.gzip);
        }
        res.writeHead(200, {'Content-Type':'text/html; charset=utf-8', 'Content-Length':idx.raw.length});
        return res.end(idx.raw);
      }
      if (assets.has(req.url)) {
        const asset = await loadStaticAsset(req.url);
        res.setHeader('Cache-Control', 'private, max-age=3600');
        res.setHeader('ETag', asset.etag);
        if (req.headers['if-none-match'] === asset.etag) {
          res.writeHead(304);
          return res.end();
        }
        if (asset.gzip && acceptsGzip(req)) {
          res.writeHead(200, {'Content-Type':asset.type, 'Content-Encoding':'gzip', 'Vary':'Accept-Encoding', 'Content-Length':asset.gzip.length});
          return res.end(asset.gzip);
        }
        res.writeHead(200, {'Content-Type':asset.type, 'Content-Length':asset.raw.length});
        return res.end(asset.raw);
      }
      return json(req, res, 404, {error:'Unknown route.'});
    }

    if (req.method !== 'POST' || !postRoutes.has(req.url)) return json(req, res, 404, {error:'Unknown route.'});
    if (req.headers.origin !== origin() || req.headers['x-brainbot-session'] !== key)
      return json(req, res, 403, {error:'Reopen Brain Bot from its local address.'});
    if (req.headers['content-type'] !== 'application/json') return json(req, res, 415, {error:'JSON required.'});

    const maxBytes = req.url === '/api/workspace' ? 32 * 1024 * 1024 : 800000;
    let bytes = 0;
    const parts = [];
    for await (const chunk of req) {
      bytes += chunk.length;
      if (bytes > maxBytes) return json(req, res, 413, {error:'This request is too large.'});
      parts.push(chunk);
    }
    let payload;
    try { payload = JSON.parse(parts.length === 1 ? parts[0].toString('utf8') : Buffer.concat(parts, bytes).toString('utf8')); } catch {}

    switch (req.url) {
      case '/api/backup': {
        if (payload?.action === 'restore' && controllers.size) return json(req, res, 409, {error:'Wait for the current reply to finish before restoring.'});
        try {
          const result = await backup(payload);
          if (result.restored) key = randomBytes(24).toString('hex');
          return json(req, res, 200, result);
        } catch (err) {
          return json(req, res, 400, {error: err.code === 'ENOENT' ? 'File or folder unavailable. Check the path and try again.' : err.message});
        }
      }
      case '/api/workspace': {
        if (payload?.action === 'clear-chats' && controllers.size) return json(req, res, 409, {error:'Wait for the current reply to finish before clearing chats.'});
        try {
          const result = await workspace(payload);
          if (['save','select','link','delete','clear-chats'].includes(payload?.action)) changed();
          return json(req, res, 200, result);
        } catch (err) {
          return json(req, res, 400, {error: err.code === 'ENOENT' ? 'Folder or chat unavailable. Check the folder is connected and try again.' : err.code === 'EACCES' || err.code === 'EPERM' ? 'Windows denied access to this folder. Choose a writable folder.' : err.message});
        }
      }
      case '/api/account-action': {
        try {
          const state = await accountAction(payload?.provider, payload?.action);
          infoRequests.delete(payload.provider); changed(); return json(req, res, 200, state);
        } catch (err) { return json(req, res, 400, {error:err.message}); }
      }
      case '/api/accounts':
        return json(req, res, 200, accounts());
      case '/api/connect': {
        try { return json(req, res, 200, await connect(payload?.provider, payload?.key, payload?.remove === true)); }
        catch (err) { return json(req, res, 400, {error:err.message}); }
      }
      case '/api/agents':
        return json(req, res, 200, {...agents(), ...accounts(), disabledProviders: preferences().disabledProviders});
      case '/api/provider-enabled': {
        const id = payload?.provider;
        if (typeof payload?.enabled !== 'boolean' || !(['openai','google','claude','ollm'].includes(id) || agents().providers.some(r => r.id === id && r.supported)))
          return json(req, res, 400, {error:'Invalid provider switch.'});
        const disabled = new Set(preferences().disabledProviders);
        if (payload.enabled) disabled.delete(id); else disabled.add(id);
        const disabledProviders = [...disabled];
        saveModels({disabledProviders}); changed();
        for (const [ctl, request] of controllers) if (disabledFor(disabledProviders, request.provider, request.model)) ctl.abort('provider_disabled');
        return json(req, res, 200, {disabledProviders});
      }
      case '/api/set-agent': {
        try { setAgent(payload); changed(); return json(req, res, 200, {saved:true, provider:agents().providers.find(row => row.id === payload.id)}); }
        catch (err) { return json(req, res, 400, {error:err.message}); }
      }
      case '/api/status': {
        const {periods, totals, requests} = activity();
        const models = preferences();
        const extraTargets = agents().providers
          .filter(row => row.supported && (!row.requiresKey || row.hasKey))
          .flatMap(row => row.models.filter(model => !disabledFor(models.disabledProviders, row.id, model))
            .map(model => ({provider:row.id, model, name:row.name, retryAt:agentRetryAt(row.id, model, row.hasKey)})));
        return json(req, res, 200, {...accounts(), models, extraTargets, activity:periods, totals, requests});
      }
      case '/api/workflow': {
        if (!['blend','compare','route','all'].includes(payload?.workflow)) return json(req, res, 400, {error:'Unknown workflow.'});
        saveModels({workflow:payload.workflow}); changed(); return json(req, res, 200, {saved:true});
      }
      case '/api/plugins': {
        try { return json(req, res, 200, await handlePluginsApi(payload)); }
        catch (err) { return json(req, res, 400, {error: err.message || 'Plugin request failed.'}); }
      }
      case '/api/settings': {
        if (payload && Object.hasOwn(payload, 'provider')) {
          if (!['openai','google','claude'].includes(payload.provider)) return json(req, res, 400, {error:'Unknown provider.'});
          const update = {[payload.provider]: payload.model};
          if (!validModels({...preferences(), ...update})) return json(req, res, 400, {error:'Enter a valid model ID or clear the field for automatic selection.'});
          saveModels(update); changed(); return json(req, res, 200, {saved:true});
        }
        if (!validModels(payload)) return json(req, res, 400, {error:'Enter valid model IDs or select Automatic.'});
        saveModels({openai:payload.openai, google:payload.google, claude:payload.claude}); changed(); return json(req, res, 200, {saved:true});
      }
      case '/api/provider': {
        const id = payload?.provider;
        if (!['openai','google','claude'].includes(id)) return json(req, res, 400, {error:'Unknown provider.'});
        if (preferences().disabledProviders.includes(id)) return json(req, res, 200, {models:[], note:'Provider switched off in Settings.'});
        if (!infoRequests.has(id)) infoRequests.set(id, providerInfo(id, AbortSignal.timeout(22000)).finally(() => infoRequests.delete(id)));
        return json(req, res, 200, await infoRequests.get(id));
      }
      case '/api/ask': {
        if (!valid(payload)) return json(req, res, 400, {error:'Check the question and reply lengths.'});
        const provider = payload.action === 'blend' ? 'openai' : payload.provider;
        const prefs = preferences();
        if (disabledFor(prefs.disabledProviders, provider, payload.model))
          return json(req, res, 409, {code:'provider_disabled', error:'This provider is switched off in Settings.'});
        if (['answer','routed','plan'].includes(payload.action) && payload.provider === 'claude' && accounts().authMethods.claude === 'manual') {
          if (payload.action === 'answer' && !payload.workPlan && !payload.attachments?.length && (!payload.preset || payload.preset === 'chat')) return json(req, res, 200, {manual:true});
          const {instructions, input} = promptFor(payload);
          return json(req, res, 200, {manual:true, prompt: instructions + '\n\n' + input});
        }
        if (controllers.size >= 4) return json(req, res, 429, {error:'Another request is running. Try again when it finishes.'});
        const ctl = new AbortController();
        controllers.set(ctl, {provider, model:payload.model});
        res.once('close', () => { if (!res.writableEnded) ctl.abort(); });
        try {
          const selected = prefs[provider];
          const meter = tracker(provider, payload.action, payload.model || selected || '');
          const answer = payload.action === 'agent' ? await agentAnswer(payload, ctl.signal, meter) : await ask(payload, ctl.signal, selected, meter);
          if (!res.destroyed) json(req, res, 200, {answer});
        } catch (err) {
          if (ctl.signal.reason === 'provider_disabled' && !res.destroyed) return json(req, res, 409, {code:'provider_disabled', error:'This provider was switched off in Settings.'});
          if (err.code === 'ovh_rate_limit' && !res.destroyed) return json(req, res, 429, {code:err.code, error:err.message, retryAt:err.retryAt});
          if (!res.destroyed) json(req, res, 502, {error:err.message, code: err.code === 'ollama_bad_request' ? err.code : undefined});
        } finally { controllers.delete(ctl); changed(); }
        return;
      }
    }
  } catch {
    if (!res.destroyed && !res.headersSent) json(req, res, 500, {error:'Brain Bot could not handle this request. Restart the launcher.'});
  }
});

server.listen(0, '127.0.0.1', () => {
  cachedHost = '127.0.0.1:' + server.address().port;
  cachedOrigin = 'http://' + cachedHost;
  if (desktop) scheduleClose(120000);
  if (legacyDesktop) { process.stdin.once('end', shutdown); process.stdin.resume(); }
  const url = origin();
  if (!appWindow && !browserWindow) console.log('Brain Bot is running at ' + url + '\nKeep this window open. Press Ctrl+C to stop.');
  if (appWindow) {
    openWindow(url).catch(() => { reportWindowError(); shutdown(); });
  } else if (!process.argv.includes('--no-browser')) {
    const [app, args] = process.platform === 'win32' ? ['rundll32.exe', ['url.dll,FileProtocolHandler', url]] :
      process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
    const browser = spawn(app, args, {stdio:'ignore', detached:true});
    browser.on('error', () => {
      if (browserWindow) { reportWindowError('Brain Bot could not open your default browser. Check your Windows default browser settings and try again.'); shutdown(); }
      else console.log('Open the local address above in your browser.');
    });
    browser.unref();
  }
});

function shutdown() {
  cancelCodexLogin();
  finishBackups();
  clearTimeout(closeTimer);
  if (legacyDesktop) process.stdin.destroy();
  for (const ctl of controllers.keys()) ctl.abort();
  server.close();
  server.closeAllConnections();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
