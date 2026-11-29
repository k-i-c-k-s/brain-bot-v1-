import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {randomUUID} from 'node:crypto';
import {gzip,gunzip,gzipSync} from 'node:zlib';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {root,dataRoot,preferences,validModels,invalidateWorkspaceCache} from './preferences.mjs';
import {agents} from './agents.mjs';
import {snapshotFolders,snapshotFoldersAsync,validTurn} from './workspace.mjs';

const run = promisify(execFile);
const gzipAsync = promisify(gzip);
const gunzipAsync = promisify(gunzip);
const configFile = () => path.join(dataRoot(), 'backup-config.json');
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const folderID = /^[a-f0-9]{64}$/;
const limit = 256 * 1024 * 1024;

function atomicSync(file, bytes) {
  const tmp = file + '.' + randomUUID() + '.tmp';
  try {
    fs.writeFileSync(tmp, bytes, {flag:'wx', mode:0o600, flush:true});
    fs.renameSync(tmp, file);
  } finally { fs.rmSync(tmp, {force:true}); }
}

async function atomicAsync(file, bytes) {
  const tmp = file + '.' + randomUUID() + '.tmp';
  let handle;
  try {
    handle = await fsp.open(tmp, 'wx', 0o600);
    await handle.writeFile(bytes);
    await handle.sync();
    await handle.close();
    handle = null;
    await fsp.rename(tmp, file);
  } finally {
    if (handle) await handle.close().catch(() => {});
    await fsp.rm(tmp, {force:true}).catch(() => {});
  }
}

function getSync(file, fallback) {
  try { return fs.readFileSync(file, 'utf8'); } catch (err) { if (err.code === 'ENOENT') return fallback; throw err; }
}
async function getAsync(file, fallback) {
  try { return await fsp.readFile(file, 'utf8'); } catch (err) { if (err.code === 'ENOENT') return fallback; throw err; }
}

function settings() { return JSON.parse(getSync(configFile(), '{"file":"","enabled":false}')); }
function saveSettingsSync(s) {
  fs.mkdirSync(dataRoot(), {recursive:true, mode:0o700});
  atomicSync(configFile(), JSON.stringify(s));
}
async function saveSettingsAsync(s) {
  await fsp.mkdir(dataRoot(), {recursive:true, mode:0o700});
  await atomicAsync(configFile(), JSON.stringify(s));
}

function makeSnapshotSync() {
  const extra = agents().providers.filter(r => r.supported && r.models.length).map(r => ({id:r.id, models:r.models, account:r.account}));
  return {
    format:'Brain Bot workspace', version:1, time:Date.now(), folders:snapshotFolders(),
    selection: JSON.parse(getSync(path.join(dataRoot(), 'last-chat.json'), '{"folder":"home","chat":null}')),
    models: preferences(), agents: extra, usage: getSync(path.join(dataRoot(), 'requests.ndjson'), '')
  };
}

async function makeSnapshotAsync() {
  const dr = dataRoot();
  const extra = agents().providers.filter(r => r.supported && r.models.length).map(r => ({id:r.id, models:r.models, account:r.account}));
  const [folders, selectionRaw, usage] = await Promise.all([
    snapshotFoldersAsync(),
    getAsync(path.join(dr, 'last-chat.json'), '{"folder":"home","chat":null}'),
    getAsync(path.join(dr, 'requests.ndjson'), '')
  ]);
  return {
    format:'Brain Bot workspace', version:1, time:Date.now(), folders,
    selection: JSON.parse(selectionRaw), models: preferences(), agents: extra, usage
  };
}

function valid(ok) { if (!ok) throw Error('The backup contains invalid or unsupported workspace data.'); }
function check(s) {
  valid(s?.format === 'Brain Bot workspace' && s.version === 1 && Number.isFinite(s.time) && validModels(s.models));
  valid(['all','route','compare','blend'].includes(s.models.workflow) && Array.isArray(s.folders) && Array.isArray(s.agents));
  const disabled = s.models.disabledProviders;
  valid(disabled === undefined || (Array.isArray(disabled) && disabled.every(id => typeof id === 'string' && /^[a-z0-9-]{1,100}$/.test(id))));
  const folders = new Map();
  for (const f of s.folders) {
    valid(f && (f.id === 'home' || folderID.test(f.id)) && !folders.has(f.id) && typeof f.name === 'string' && Array.isArray(f.chats));
    const chats = new Set(); folders.set(f.id, chats);
    for (const c of f.chats) {
      valid(c && uuid.test(c.id) && !chats.has(c.id) && typeof c.title === 'string' && Array.isArray(c.turns)); chats.add(c.id);
      const turns = new Set();
      for (const t of c.turns) { valid(t && uuid.test(t.id) && !turns.has(t.id) && Number.isFinite(t.time) && validTurn(t)); turns.add(t.id); }
    }
  }
  valid(folders.has('home') && folders.has(s.selection?.folder) && (!s.selection.chat || folders.get(s.selection.folder).has(s.selection.chat)));
  const allowed = new Set(agents().providers.filter(r => r.supported).map(r => r.id));
  for (const a of s.agents) {
    valid(a && allowed.has(a.id) && Array.isArray(a.models) && a.models.length <= 512 && a.models.every(m => typeof m === 'string' && /^[a-zA-Z0-9@][a-zA-Z0-9_.:/@+-]{0,199}$/.test(m)));
    valid(a.id !== 'cloudflare-workers-ai' || /^[a-f0-9]{32}$/i.test(a.account));
  }
  valid(typeof s.usage === 'string');
  for (const line of s.usage.split('\n')) {
    if (!line) continue;
    const v = JSON.parse(line);
    valid(Array.isArray(v) ? Number.isFinite(v[0]) && typeof v[1] === 'string' && typeof v[2] === 'string' :
      v && typeof v.id === 'string' && [v.sent, v.received].every(n => n === null || (Number.isSafeInteger(n) && n >= 0)));
  }
}

function checkedPath(file) {
  if (typeof file !== 'string' || !path.isAbsolute(file) || path.extname(file).toLowerCase() !== '.brainbot')
    throw Error('Choose an absolute file path ending in .brainbot.');
  return path.normalize(file);
}

async function decode(file) {
  const stat = await fsp.lstat(file);
  valid(stat.isFile() && stat.size <= limit + 1024 * 1024);
  const raw = await fsp.readFile(file);
  const unzipped = await gunzipAsync(raw, {maxOutputLength:limit});
  const parsed = JSON.parse(unzipped.toString('utf8'));
  check(parsed);
  return parsed;
}

let lastError = '', timer = null, inFlight = null, dirty = false;

async function writeBackupAsync(config, newTarget = false) {
  const file = checkedPath(config.file);
  const snap = await makeSnapshotAsync(); check(snap);
  const bytes = Buffer.from(JSON.stringify(snap));
  if (bytes.length > limit) throw Error('Workspace exceeds the 256 MB backup limit.');
  const packed = await gzipAsync(bytes, {level:1});
  if (newTarget) {
    let exists = false;
    try { await fsp.access(file); exists = true; } catch {}
    if (exists) throw Error('That file already exists. Choose a new backup name or restore the existing file.');
    const tmp = file + '.' + randomUUID() + '.tmp';
    let handle;
    try {
      handle = await fsp.open(tmp, 'wx', 0o600);
      await handle.writeFile(packed);
      await handle.sync();
      await handle.close();
      handle = null;
      await fsp.link(tmp, file);
    } catch (e) {
      if (e.code === 'EPERM' || e.code === 'ENOTSUP' || e.code === 'EOPNOTSUPP') {
        await fsp.copyFile(tmp, file, fs.constants.COPYFILE_EXCL);
      } else throw e;
    } finally {
      if (handle) await handle.close().catch(() => {});
      await fsp.rm(tmp, {force:true}).catch(() => {});
    }
  } else {
    await atomicAsync(file, packed);
  }
  await saveSettingsAsync({...config, lastSaved:snap.time});
  lastError = '';
}

function writeBackupSync(config) {
  const file = checkedPath(config.file);
  const snap = makeSnapshotSync(); check(snap);
  const bytes = Buffer.from(JSON.stringify(snap));
  if (bytes.length > limit) throw Error('Workspace exceeds the 256 MB backup limit.');
  const packed = gzipSync(bytes, {level:1});
  atomicSync(file, packed);
  saveSettingsSync({...config, lastSaved:snap.time});
  lastError = '';
}

async function flushAsync() {
  clearTimeout(timer); timer = null;
  if (inFlight) { dirty = true; return inFlight; }
  const runFlush = (async () => {
    try {
      const config = settings();
      if (config.enabled) await writeBackupAsync(config);
    } catch (err) {
      lastError = err.message;
      timer = setTimeout(flushAsync, 60000); timer.unref();
    } finally {
      inFlight = null;
      if (dirty) {
        dirty = false;
        changed();
      }
    }
  })();
  inFlight = runFlush;
  return runFlush;
}

export function changed() {
  if (inFlight) { dirty = true; return; }
  if (timer) return;
  timer = setTimeout(flushAsync, 1200); timer.unref();
}

export function finishBackups() {
  const pending = Boolean(timer || dirty);
  clearTimeout(timer); timer = null; dirty = false;
  if (pending) {
    try {
      const config = settings();
      if (config.enabled) writeBackupSync(config);
    } catch (err) { lastError = err.message; }
  }
}

async function restore(s) {
  const id = randomUUID(), dest = path.join(root, 'restored', id);
  await fsp.mkdir(dest, {recursive:true, mode:0o700});
  const put = (name, value) => fsp.writeFile(path.join(dest, name), JSON.stringify(value), {mode:0o600});
  try {
    await fsp.mkdir(path.join(dest, 'folders'));
    for (const f of s.folders) {
      const base = f.id === 'home' ? path.join(dest, 'My chats') : path.join(dest, 'linked', f.id);
      if (f.id !== 'home') await put(path.join('folders', f.id + '.json'), {id:f.id, name:f.name, path:base});
      const chats = path.join(base, 'Brain Bot Chats');
      await fsp.mkdir(chats, {recursive:true});
      for (const c of f.chats) {
        const folder = path.join(chats, c.id);
        await fsp.mkdir(folder);
        await Promise.all([
          fsp.writeFile(path.join(folder, 'chat.json'), JSON.stringify({id:c.id, title:c.title})),
          ...c.turns.map(turn => fsp.writeFile(path.join(folder, turn.id + '.json'), JSON.stringify(turn)))
        ]);
        if (Number.isSafeInteger(Math.floor(c.updated)) && c.updated > 0 && c.updated <= Date.now()) {
          await fsp.utimes(folder, c.updated / 1000, c.updated / 1000);
        }
      }
    }
    const {openai, google, claude, workflow, disabledProviders} = s.models;
    await Promise.all([
      put('api-models.json', {openai, google, claude, workflow, disabledProviders}),
      put('agents.json', Object.fromEntries(s.agents.map(a => [a.id, {models:a.models, account:a.id === 'cloudflare-workers-ai' ? a.account : ''}]))),
      put('last-chat.json', s.selection),
      fsp.writeFile(path.join(dest, 'requests.ndjson'), s.usage, {mode:0o600})
    ]);
    await atomicAsync(path.join(root, 'active-workspace'), id);
    invalidateWorkspaceCache();
  } catch (err) { await fsp.rm(dest, {recursive:true, force:true}); throw err; }
  lastError = '';
}

async function pick(mode) {
  if (process.platform !== 'win32') throw Error('Enter the full file path in the field.');
  const save = mode === 'save';
  const script = `Add-Type -AssemblyName System.Windows.Forms
[Console]::OutputEncoding=New-Object System.Text.UTF8Encoding($false)
$d=New-Object System.Windows.Forms.${save ? 'SaveFileDialog' : 'OpenFileDialog'}
$d.Filter='Brain Bot backup (*.brainbot)|*.brainbot'
$d.DefaultExt='brainbot'
${save ? "$d.FileName='Brain Bot workspace.brainbot'" : ''}
$owner=New-Object System.Windows.Forms.Form
$owner.TopMost=$true
try {if($d.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK){[Console]::Write($d.FileName)}}finally{$owner.Dispose();$d.Dispose()}`;
  const exe = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  return (await run(exe, ['-NoProfile','-STA','-Command',script], {windowsHide:true})).stdout;
}

export async function backup(p) {
  const config = settings();
  switch (p?.action) {
    case 'status': return {...config, error:lastError, defaultFile:path.join(os.homedir(), 'Brain Bot workspace.brainbot')};
    case 'pick': return {file: await pick(p.mode)};
    case 'enable': {
      const file = checkedPath(p.file);
      if (inFlight) await inFlight;
      await writeBackupAsync({file, enabled:true}, file !== config.file);
      break;
    }
    case 'pause': {
      clearTimeout(timer); timer = null; dirty = false;
      if (inFlight) await inFlight;
      await saveSettingsAsync({...settings(), enabled:false});
      break;
    }
    case 'now': {
      if (!config.file) throw Error('Choose a backup file first.');
      if (inFlight) await inFlight;
      await writeBackupAsync(config);
      break;
    }
    case 'restore': {
      clearTimeout(timer); timer = null; dirty = false;
      if (inFlight) await inFlight;
      const snapshot = await decode(checkedPath(p.file));
      await restore(snapshot);
      return {restored:true};
    }
    default: throw Error('Unknown backup action.');
  }
  return backup({action:'status'});
}
