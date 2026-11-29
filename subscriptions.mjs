import {codexLogin} from './codex-login.mjs';
import {mkdirSync,readFileSync,statSync,writeFileSync,renameSync,rmSync,constants} from 'node:fs';
import {root} from './preferences.mjs';
import {randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import {access, mkdtemp, readFile, rm, stat} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';

const windows = process.platform === 'win32';
const labels = {openai: 'ChatGPT', google: 'Gemini'};
const setup = {
  openai: 'Install Codex and run codex.cmd login with your ChatGPT account.',
  google: 'Install Antigravity CLI, run agy and choose your personal Google account.'
};

// Caches to eliminate redundant subprocess spawns & PATH scans on every prompt.
const locatedCache = new Map(); // provider -> { command, checkedAt }
const LOCATE_TTL = 60_000;
let openAIVerifiedAt = 0;
const VERIFY_TTL = 5 * 60_000;
let googleModelsCache = {models: null, fetchedAt: 0};
let googleModelsInFlight = null;
const GOOGLE_MODELS_TTL = 5 * 60_000;
let googleSettingsCache = {stamp: undefined, ok: true, error: null};
const googleSettingsPath = path.join(os.homedir(), '.gemini', 'antigravity-cli', 'settings.json');

export function clearSubscriptionCache(provider) {
  if (!provider || provider === 'openai') {
    openAIVerifiedAt = 0;
    locatedCache.delete('openai');
  }
  if (!provider || provider === 'google') {
    googleModelsCache = {models: null, fetchedAt: 0};
    googleSettingsCache = {stamp: undefined, ok: true, error: null};
    locatedCache.delete('google');
  }
}

async function executable(file) {
  try { await access(file, windows ? constants.F_OK : constants.X_OK); return true; }
  catch { return false; }
}

export async function locate(provider) {
  const cached = locatedCache.get(provider);
  if (cached) {
    if (Date.now() - cached.checkedAt < LOCATE_TTL) return cached.command;
    const target = cached.command[cached.command.length - 1];
    if (await executable(target)) {
      cached.checkedAt = Date.now();
      return cached.command;
    }
    locatedCache.delete(provider);
  }
  const name = provider === 'openai' ? 'codex' : 'agy';
  const rawDirs = (process.env.PATH ?? '').split(path.delimiter).map(d => d.replace(/^"|"$/g, '')).filter(d => path.isAbsolute(d));
  if (windows) {
    if (process.env.LOCALAPPDATA) rawDirs.push(path.join(process.env.LOCALAPPDATA, 'agy', 'bin'), path.join(process.env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links'));
    rawDirs.push(path.join(os.homedir(), '.codex', 'bin'));
    if (process.env.APPDATA) rawDirs.push(path.join(process.env.APPDATA, 'npm'));
    rawDirs.push(path.join(os.homedir(), '.local', 'bin'));
  } else rawDirs.push(path.join(os.homedir(), '.local', 'bin'));
  const seen = new Set();
  const dirs = [];
  for (const dir of rawDirs) {
    const key = windows ? dir.toLowerCase() : dir;
    if (!seen.has(key)) { seen.add(key); dirs.push(dir); }
  }
  for (const dir of dirs) {
    const binary = path.join(dir, name + (windows ? '.exe' : ''));
    if (await executable(binary)) {
      const command = [binary];
      locatedCache.set(provider, {command, checkedAt: Date.now()});
      return command;
    }
    // npm's Windows shell shim is unnecessary. Run the official JS entry with Node.
    if (windows && provider === 'openai') {
      const script = path.join(dir, 'node_modules', '@openai', 'codex', 'bin', 'codex.js');
      if (await executable(script)) {
        const command = [process.execPath, script];
        locatedCache.set(provider, {command, checkedAt: Date.now()});
        return command;
      }
    }
  }
  return null;
}

const stripEnvRe = /^(?:ANTHROPIC_|BRAINB(?:OP|OT)_KEY_|CLAUDE_CODE_USE_|CLAUDE_CODE_OAUTH_TOKEN|CLAUDE_CONFIG_DIR|OPENAI_(?:API_KEY|BASE_URL)$|CODEX_API_KEY$|GEMINI_API_KEY$|GOOGLE_API_KEY$|AGY_ADC_AUTH$|GOOGLE_GENAI_USE_VERTEXAI$|GOOGLE_APPLICATION_CREDENTIALS$|GOOGLE_CLOUD_(?:PROJECT|QUOTA_PROJECT|LOCATION)$|CLOUDSDK_AUTH_ACCESS_TOKEN$)/i;
function accountEnvironment() {
  const env = {NO_COLOR: '1'};
  for (const [key, val] of Object.entries(process.env)) {
    if (!stripEnvRe.test(key)) env[key] = val;
  }
  return env;
}

// Some account tools stay silent while composing, then emit a single final answer.
const replyIdleMinutes = 15;
const accountCheckMs = 45000;
function replyDeadline(id) {
  return {
    ms: replyIdleMinutes * 60000, idle: true,
    message: labels[id] + ' produced no new output for ' + replyIdleMinutes + ' minutes. Check the connection in Settings and retry.'
  };
}

function invoke(command, args, input, cwd, externalSignal, deadline) {
  return new Promise((resolve, reject) => {
    function abortMessage() {
      return externalSignal.reason?.name === 'TimeoutError' ? deadline.message : 'Request stopped.';
    }
    if (externalSignal.aborted) return reject(new Error(abortMessage()));
    const child = spawn(command[0], [...command.slice(1), ...args], {
      cwd, env: accountEnvironment(), shell: false, windowsHide: true,
      detached: !windows, stdio: ['pipe', 'pipe', 'pipe']
    });
    let stopped = '', stdoutLen = 0, stderr = '';
    const stdoutChunks = [];
    function stop(reason) {
      if (stopped) return;
      stopped = reason;
      if (!child.pid) return;
      if (windows) {
        // npm can wrap a native binary in a second Node process.
        const taskkill = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe');
        const killer = spawn(taskkill, ['/pid', String(child.pid), '/T', '/F'], {windowsHide:true, stdio:'ignore'});
        killer.on('error', () => child.kill());
      } else {
        try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill(); }
      }
    }
    const onAbort = () => stop(abortMessage());
    const timer = setTimeout(() => stop(deadline.message), deadline.ms);
    externalSignal.addEventListener('abort', onAbort, {once:true});
    child.stdout.setEncoding('utf8').on('data', part => {
      if (stdoutLen + part.length > 4_000_000) stop('The provider returned too much output. Try a smaller question.');
      else {
        stdoutLen += part.length;
        stdoutChunks.push(part);
        if (deadline.idle && !stopped) timer.refresh();
      }
    });
    child.stderr.setEncoding('utf8').on('data', part => {
      stderr += part;
      if (stderr.length > 48000) stderr = stderr.slice(-24000);
    });
    child.stdin.on('error', () => {}); // An auth error may close stdin before the write.
    child.stdin.end(input);
    child.on('error', () => { stopped ||= 'The provider tool could not start. Reopen Accounts and check the installation.'; });
    child.once('close', code => {
      clearTimeout(timer);
      externalSignal.removeEventListener('abort', onAbort);
      if (stopped) reject(new Error(stopped));
      else resolve({code, stdout: stdoutChunks.join(''), stderr: stderr.length > 24000 ? stderr.slice(-24000) : stderr});
    });
  });
}

function failure(provider, detail) {
  const name = labels[provider];
  if (/quota|rate.limit|capacity|usage.limit|429|credits exhausted/i.test(detail))
    return new Error(name + ' reached a usage or capacity limit. Check your plan and try again later.');
  if (/unauth|not logged|sign.in|authenticat|credential|token.expired|401|permission.denied|403/i.test(detail)) {
    if (provider === 'openai') openAIVerifiedAt = 0;
    return new Error(name + ' needs account access. ' + setup[provider]);
  }
  if (/unknown (flag|option)|unexpected argument|unrecognized|unknown model|invalid model/i.test(detail)) {
    if (provider === 'google') googleModelsCache = {models: null, fetchedAt: 0};
    return new Error('Update the ' + name + ' command-line tool, then check its model selection in Settings.');
  }
  if (/network|socket|connection|fetch failed|dns|tls/i.test(detail))
    return new Error(name + ' could not reach its service. Check your internet connection and try again.');
  return new Error(name + ' could not complete the request. Open Accounts and test the official tool in a terminal.');
}

const policy = ['-c','forced_login_method="chatgpt"'];
async function verifyOpenAI(command, cwd, signal, force = false) {
  if (!force && Date.now() - openAIVerifiedAt < VERIFY_TTL) return;
  const result = await invoke(command, [...policy,'login','status'], '', cwd, signal, {
    ms: accountCheckMs, message: 'Codex took too long to check your sign-in. Open Settings → ChatGPT and check the account connection.'
  });
  if (result.code || !/logged in (?:with|using) (?:a |your )?chatgpt/i.test(result.stdout + ' ' + result.stderr)) {
    openAIVerifiedAt = 0;
    throw Error('Sign in with ChatGPT in Codex, then click Use signed-in account.');
  }
  openAIVerifiedAt = Date.now();
}

async function openAI(command, prompt, cwd, signal, selected, meter) {
  await verifyOpenAI(command, cwd, signal);
  const flags = ['exec','--json', '--ignore-user-config', '--ephemeral', '--skip-git-repo-check', '--sandbox', 'read-only',
    ...policy, '-c', 'model_provider="openai"', '-c', 'approval_policy="never"', '-c', 'web_search="disabled"',
    '--disable', 'shell_tool', '--disable', 'unified_exec', '--disable', 'apps', '--disable', 'plugins',
    '--disable', 'hooks', '--disable', 'multi_agent_v2', '--color', 'never', '-'];
  if (selected) flags.splice(-1, 0, '--model', selected);
  signal.throwIfAborted(); meter.start(selected);
  const r = await invoke(command, flags, prompt, cwd, signal, replyDeadline('openai'));
  if (r.code || !r.stdout.trim()) throw failure('openai', r.stderr);
  let answer = '';
  for (const line of r.stdout.split('\n')) {
    if (!line) continue;
    let event; try { event = JSON.parse(line); } catch { continue; }
    if (event.type === 'item.completed' && event.item?.type === 'agent_message') answer = event.item.text;
    if (event.type === 'turn.completed') meter.usage(event.usage?.input_tokens, event.usage?.output_tokens);
    if (event.type === 'turn.failed') throw failure('openai', event.error?.message || '');
  }
  if (!answer?.trim()) throw Error('Codex returned no answer.');
  return answer.trim();
}

async function checkGoogleAccount() {
  // Do not run against a configured API-key or Cloud-billed project.
  let stamp = null;
  try {
    const s = await stat(googleSettingsPath);
    stamp = s.size + ':' + s.mtimeMs;
  } catch (err) {
    if (err.code === 'ENOENT') {
      googleSettingsCache = {stamp: null, ok: true, error: null};
      return;
    }
    throw new Error('Could not read Antigravity settings. Check your personal Google sign-in in agy.');
  }
  if (googleSettingsCache.stamp === stamp) {
    if (!googleSettingsCache.ok) throw googleSettingsCache.error;
    return;
  }
  try {
    const settings = JSON.parse((await readFile(googleSettingsPath, 'utf8')).replace(/^\uFEFF/, ''));
    if (settings.modelProvider === 'gemini' || (settings.auth?.type && settings.auth.type !== 'oauth-personal') || settings.gcp?.project) {
      const err = new Error('Choose a personal Google account in Antigravity. Brain Bot requires personal account mode.');
      googleSettingsCache = {stamp, ok: false, error: err};
      throw err;
    }
    googleSettingsCache = {stamp, ok: true, error: null};
  } catch (err) {
    if (err.message.startsWith('Choose a personal')) throw err;
    const wrapped = new Error('Could not read Antigravity settings. Check your personal Google sign-in in agy.');
    googleSettingsCache = {stamp, ok: false, error: wrapped};
    throw wrapped;
  }
}

async function googleModels(command, cwd, signal, force = false) {
  if (!force && googleModelsCache.models && Date.now() - googleModelsCache.fetchedAt < GOOGLE_MODELS_TTL) {
    return googleModelsCache.models;
  }
  if (!googleModelsInFlight) {
    googleModelsInFlight = (async () => {
      const list = await invoke(command, ['models'], '', cwd, signal, {
        ms: accountCheckMs, message: 'Gemini took too long to list its models. Run agy models in a terminal to check the connection.'
      });
      if (list.code) throw failure('google', list.stderr + list.stdout);
      const models = [...new Set([...list.stdout.matchAll(/(?:^|\s)(gemini-[\w.-]+)(?=\s|$)/gim)].map(m => m[1]))];
      googleModelsCache = {models, fetchedAt: Date.now()};
      return models;
    })().finally(() => { googleModelsInFlight = null; });
  }
  return googleModelsInFlight;
}

async function google(command, prompt, cwd, signal, selected, meter) {
  await checkGoogleAccount();
  let models = await googleModels(command, cwd, signal);
  const saved = selected;
  let model = saved || models.find(m => /-medium$/.test(m)) || models[0];
  if (!model || !models.includes(model)) {
    // Refresh once in case the model list changed since it was cached.
    models = await googleModels(command, cwd, signal, true);
    model = saved || models.find(m => /-medium$/.test(m)) || models[0];
  }
  if (!model || !models.includes(model))
    throw new Error('Gemini model unavailable. Run agy models and check the model selection in Settings.');
  const event = JSON.stringify({event:'user', message:{content:prompt}}) + '\n';
  const flags = ['--input-format', 'stream-json', '--output-format', 'stream-json', '--disable-slash-commands',
    '--mode', 'plan', '--sandbox', '--model', model];
  signal.throwIfAborted(); meter.start(model);
  const r = await invoke(command, flags, event, cwd, signal, replyDeadline('google'));
  let result;
  for (const line of r.stdout.split('\n')) {
    if (!line) continue;
    try { const item = JSON.parse(line); if (item.event === 'result') result = item.result; } catch {}
  }
  if (r.code || result?.status !== 'SUCCESS' || !result.response?.trim())
    throw failure('google', (result?.error || '') + r.stderr);
  const u = result.usage;
  meter.usage(u?.input_tokens, u?.output_tokens);
  return result.response.trim();
}

const file = path.join(root, 'account-connections.json');
let methodsCache = {stamp: undefined, value: null};
let rootEnsured = false;

export function methods() {
  let stamp = null;
  try {
    const s = statSync(file);
    stamp = s.size + ':' + s.mtimeMs;
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
  if (methodsCache.stamp === stamp && methodsCache.value) return {...methodsCache.value};
  let value = {};
  if (stamp !== null) {
    try { value = JSON.parse(readFileSync(file, 'utf8')); }
    catch (err) { if (err.code !== 'ENOENT') throw err; }
  }
  methodsCache = {stamp, value};
  return {...value};
}

export function setMethod(id, mode) {
  const state = methods(); state[id] = mode;
  if (!rootEnsured) {
    mkdirSync(root, {recursive:true, mode:0o700});
    rootEnsured = true;
  }
  const tmp = file + '.' + randomUUID();
  try { writeFileSync(tmp, JSON.stringify(state), {mode:0o600}); renameSync(tmp, file); }
  finally { rmSync(tmp, {force:true}); }
  try {
    const s = statSync(file);
    methodsCache = {stamp: s.size + ':' + s.mtimeMs, value: {...state}};
  } catch { methodsCache = {stamp: undefined, value: null}; }
  clearSubscriptionCache(id);
}

async function tool(id) {
  if (!Object.hasOwn(labels, id)) throw Error('Account mode is available for ChatGPT and Gemini.');
  const command = await locate(id);
  if (!command) throw Error(setup[id] + ' Then click Use signed-in account.');
  return command;
}

export async function subscriptionAnswer(id, prompt, signal, model, meter) {
  const command = await tool(id);
  const cwd = await mkdtemp(path.join(os.tmpdir(), 'brain-bot-'));
  try { return await (id === 'openai' ? openAI : google)(command, prompt, cwd, signal, model, meter); }
  finally { await rm(cwd, {recursive:true, force:true, maxRetries:3}); }
}

export async function verifySubscription(id) {
  const command = await tool(id), signal = AbortSignal.timeout(accountCheckMs);
  const cwd = await mkdtemp(path.join(os.tmpdir(), 'brain-bot-verify-'));
  try {
    if (id === 'openai') await verifyOpenAI(command, cwd, signal, true);
    else {
      await checkGoogleAccount();
      const status = await invoke(command, ['-p','/usage','--disable-slash-commands=false','--output-format','json'], '', cwd, signal, {
        ms: accountCheckMs, message: 'Gemini took too long to check account usage. Open agy and check your Google sign-in.'
      });
      let data; try { data = JSON.parse(status.stdout); } catch {}
      const report = data?.status === 'SUCCESS' ? data.response : !data && /quota|remaining|usage limit/i.test(status.stdout) ? status.stdout : '';
      if (status.code || typeof report !== 'string' || !report.trim() || /not (?:logged|signed) in|authentication required/i.test(report))
        throw Error('Sign in with your personal Google account in Antigravity, then click Use signed-in account.');
    }
  } finally { await rm(cwd, {recursive:true, force:true, maxRetries:3}); }
}

export async function subscriptionModels(id, signal) {
  if (id === 'openai') return {models:[], note:'Codex uses your signed-in account. Leave the model on Automatic or enter a Codex model ID.'};
  const command = await tool(id);
  await checkGoogleAccount();
  return {models: await googleModels(command, os.tmpdir(), signal), note:'Using your Google account in Antigravity.'};
}

export async function openSignIn(id, onComplete) {
  const command = await tool(id);
  if (id === 'openai') {
    const url = await codexLogin(command, accountEnvironment(), onComplete);
    if (windows) {
      // The same link stays visible in Brain Bot if the default browser does not open.
      const exe = path.join(process.env.SystemRoot, 'System32', 'rundll32.exe');
      const opener = spawn(exe, ['url.dll,FileProtocolHandler', url], {windowsHide:true, stdio:'ignore'});
      opener.on('error', () => {}); opener.unref();
    }
    return {url};
  }
  if (!windows) throw Error('Open a terminal, run agy and sign in with your personal Google account.');
  const exe = path.join(process.env.SystemRoot, 'System32', 'cmd.exe');
  const folder = await mkdtemp(path.join(os.tmpdir(), 'brain-bot-login-'));
  const marker = path.join(folder, 'started');
  try {
    // START gives the interactive CLI its own Windows console. The fixed helper
    // acknowledges startup before we report that the console opened.
    await new Promise((resolve, reject) => {
      const child = spawn(exe, ['/d','/c','start "Brain Bot - Google sign-in" "%BB_SYSTEM_CMD%" /d /c GoogleSignIn.cmd'], {
        cwd: fileURLToPath(new URL('.', import.meta.url)), windowsHide:true, windowsVerbatimArguments:true, stdio:'ignore',
        env: {...accountEnvironment(), BB_SYSTEM_CMD:exe, BB_SIGNIN_EXE:command[0], BB_SIGNIN_MARKER:marker}
      });
      child.once('error', reject);
      child.once('close', code => code ? reject(Error('Windows could not open the Google sign-in console. Use the PowerShell command below.')) : resolve());
    });
    for (let i = 0; i < 50; i++) {
      try { await access(marker); return {}; } catch (err) { if (err.code !== 'ENOENT') throw err; }
      await delay(100);
    }
    throw Error('The Google sign-in window did not start. Use the PowerShell command below or double-click GoogleSignIn.cmd.');
  } finally { await rm(folder, {recursive:true, force:true, maxRetries:3}); }
}
