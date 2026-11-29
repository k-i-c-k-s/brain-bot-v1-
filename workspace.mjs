import {parsePlan} from './public/routing.js';
import {validAttachments} from './public/attachment-data.mjs';
import {presets,validPreset} from './public/presets.mjs';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {randomUUID,createHash} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {root,dataRoot} from './preferences.mjs';

const run = promisify(execFile);
const registry = () => path.join(dataRoot(), 'folders');
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const folderID = /^[0-9a-f]{64}$/;
const IO_CONCURRENCY = 16;

// Bounded concurrency helper to avoid exhausting file descriptors while keeping I/O parallel.
async function mapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i], i);
    }
  }
  await Promise.all(Array.from({length: Math.min(limit, items.length)}, worker));
  return results;
}

// Metadata cache for chat.json files (keyed by file path -> { mtimeMs, size, data }).
const metaCache = new Map();
const MAX_META_CACHE = 4000;
function cacheMeta(file, mtimeMs, size, data) {
  if (metaCache.size >= MAX_META_CACHE) metaCache.clear();
  metaCache.set(file, {mtimeMs, size, data});
}

const readSync = file => JSON.parse(fs.readFileSync(file, 'utf8'));
function dirSync(p, create = false) {
  if (create) { try { fs.mkdirSync(p, {mode:0o700}); } catch (err) { if (err.code !== 'EEXIST') throw err; } }
  if (!fs.lstatSync(p).isDirectory()) throw Error('The save folder is unavailable.');
  return p;
}
function writeSync(file, obj) {
  const tmp = file + '.' + randomUUID() + '.tmp';
  try { fs.writeFileSync(tmp, JSON.stringify(obj), {mode:0o600, flag:'wx'}); fs.renameSync(tmp, file); }
  finally { fs.rmSync(tmp, {force:true}); }
}
function checkedFileSync(file) {
  if (!fs.lstatSync(file).isFile()) throw Error('This chat file could not be opened.');
  return readSync(file);
}

async function dirAsync(p, create = false) {
  if (create) { try { await fsp.mkdir(p, {mode:0o700}); } catch (err) { if (err.code !== 'EEXIST') throw err; } }
  if (!(await fsp.lstat(p)).isDirectory()) throw Error('The save folder is unavailable.');
  return p;
}
async function writeAsync(file, obj) {
  const tmp = file + '.' + randomUUID() + '.tmp';
  try {
    await fsp.writeFile(tmp, JSON.stringify(obj), {mode:0o600, flag:'wx'});
    await fsp.rename(tmp, file);
  } finally { await fsp.rm(tmp, {force:true}); }
}
async function checkedFileAsync(file, useMetaCache = false) {
  const st = await fsp.lstat(file);
  if (!st.isFile()) throw Error('This chat file could not be opened.');
  if (useMetaCache) {
    const cached = metaCache.get(file);
    if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) return cached.data;
  }
  const data = JSON.parse(await fsp.readFile(file, 'utf8'));
  if (useMetaCache) cacheMeta(file, st.mtimeMs, st.size, data);
  return data;
}
async function existsAsync(p) {
  try { await fsp.access(p); return true; } catch { return false; }
}

function chatFolderNameSync(parent, name) {
  const previous = path.join(parent, name.replace('Brain Bot', 'BrainBop'));
  return fs.existsSync(previous) ? previous : path.join(parent, name);
}
async function chatFolderNameAsync(parent, name) {
  const previous = path.join(parent, name.replace('Brain Bot', 'BrainBop'));
  return (await existsAsync(previous)) ? previous : path.join(parent, name);
}

function homeFolderSync() {
  return {id:'home', name:'My chats', path: dataRoot() === root ? chatFolderNameSync(os.homedir(), 'Brain Bot') : path.join(dataRoot(), 'My chats')};
}
async function homeFolderAsync() {
  const dr = dataRoot();
  return {id:'home', name:'My chats', path: dr === root ? await chatFolderNameAsync(os.homedir(), 'Brain Bot') : path.join(dr, 'My chats')};
}

function folderSync(id) {
  if (id === 'home') return homeFolderSync();
  if (!folderID.test(id)) throw Error('Choose a linked folder.');
  return checkedFileSync(path.join(registry(), id + '.json'));
}
async function folderAsync(id) {
  if (id === 'home') return homeFolderAsync();
  if (!folderID.test(id)) throw Error('Choose a linked folder.');
  return checkedFileAsync(path.join(registry(), id + '.json'), true);
}

function baseForSync(f) {
  const base = dirSync(f.path, f.id === 'home');
  return dirSync(chatFolderNameSync(base, 'Brain Bot Chats'), true);
}
async function baseForAsync(f) {
  const base = await dirAsync(f.path, f.id === 'home');
  return dirAsync(await chatFolderNameAsync(base, 'Brain Bot Chats'), true);
}

export function linkFolder(chosen) {
  const real = fs.realpathSync(chosen);
  const home = folderSync('home');
  const canonical = p => process.platform === 'win32' ? p.toLowerCase() : p;
  if (canonical(real) === canonical(home.path)) return home;
  const id = createHash('sha256').update(canonical(real)).digest('hex');
  const item = {id, name: path.basename(real) || real, path: real};
  baseForSync(item);
  fs.mkdirSync(registry(), {recursive:true, mode:0o700});
  writeSync(path.join(registry(), id + '.json'), item);
  return item;
}

let picking = false;
async function pickFolder() {
  if (picking) throw Error('A folder picker is already open.');
  picking = true;
  try {
    let result;
    if (process.platform === 'win32') {
      const exe = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
      const script = `$ErrorActionPreference='Stop'
[Console]::OutputEncoding=New-Object System.Text.UTF8Encoding($false)
Add-Type -AssemblyName System.Windows.Forms
$d=New-Object System.Windows.Forms.FolderBrowserDialog
$d.Description='Choose where Brain Bot saves chats and exported work'
$d.ShowNewFolderButton=$true
$owner=New-Object System.Windows.Forms.Form
$owner.TopMost=$true
try { if ($d.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::Write($d.SelectedPath) } } finally { $owner.Dispose(); $d.Dispose() }`;
      result = await run(exe, ['-NoProfile','-STA','-Command',script], {windowsHide:true});
    } else if (process.platform === 'darwin') {
      result = await run('osascript', ['-e','try','-e','return POSIX path of (choose folder with prompt "Choose a Brain Bot save folder")','-e','on error number -128','-e','return ""','-e','end try']);
    } else {
      try { result = await run('zenity', ['--file-selection','--directory','--title=Choose a Brain Bot save folder']); }
      catch (e) { if (e.code === 1) return null; throw e; }
    }
    const location = result.stdout.replace(/[\r\n]+$/, '');
    return location ? linkFolder(location) : null;
  } catch (err) { if (err.code === 'ENOENT') throw Error('The system folder picker is unavailable.'); throw err; }
  finally { picking = false; }
}

function listFoldersSync() {
  let names = [];
  try { names = fs.readdirSync(registry()); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  return [folderSync('home'), ...names.filter(n => folderID.test(n.slice(0, -5)) && n.endsWith('.json')).map(n => folderSync(n.slice(0, -5))).sort((a, b) => a.name.localeCompare(b.name))];
}
async function listFoldersAsync() {
  let names = [];
  try { names = await fsp.readdir(registry()); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  const home = await homeFolderAsync();
  const validIds = names.filter(n => n.endsWith('.json') && folderID.test(n.slice(0, -5))).map(n => n.slice(0, -5));
  const linked = await mapLimit(validIds, IO_CONCURRENCY, id => folderAsync(id));
  linked.sort((a, b) => a.name.localeCompare(b.name));
  return [home, ...linked];
}

function chatPathSync(f, id, create = false) {
  if (typeof id !== 'string' || !uuid.test(id)) throw Error('Choose a chat.');
  return dirSync(path.join(baseForSync(f), id), create);
}
async function chatPathAsync(f, id, create = false, base) {
  if (typeof id !== 'string' || !uuid.test(id)) throw Error('Choose a chat.');
  return dirAsync(path.join(base || await baseForAsync(f), id), create);
}
function turnPath(chat, id) {
  if (typeof id !== 'string' || !uuid.test(id)) throw Error('Choose a message.');
  return path.join(chat, id + '.json');
}

function turnsForSync(chat) {
  return fs.readdirSync(chat).filter(n => n.endsWith('.json') && uuid.test(n.slice(0, -5))).map(n => checkedFileSync(path.join(chat, n))).sort((a, b) => a.time - b.time || a.id.localeCompare(b.id));
}
async function turnsForAsync(chat) {
  const names = (await fsp.readdir(chat)).filter(n => n.endsWith('.json') && uuid.test(n.slice(0, -5)));
  const turns = await mapLimit(names, IO_CONCURRENCY, n => checkedFileAsync(path.join(chat, n)));
  return turns.sort((a, b) => a.time - b.time || a.id.localeCompare(b.id));
}

function chatsSync(f) {
  const base = baseForSync(f), result = [];
  for (const entry of fs.readdirSync(base, {withFileTypes:true})) {
    if (!entry.isDirectory() || !uuid.test(entry.name)) continue;
    const chatDir = path.join(base, entry.name);
    const meta = path.join(chatDir, 'chat.json');
    try {
      const data = checkedFileSync(meta);
      result.push({...data, updated: fs.statSync(chatDir).mtimeMs});
    } catch (err) { if (err.code !== 'ENOENT') throw err; }
  }
  return result.sort((a, b) => b.updated - a.updated);
}
async function chatsAsync(f) {
  const base = await baseForAsync(f);
  const entries = (await fsp.readdir(base, {withFileTypes:true})).filter(e => e.isDirectory() && uuid.test(e.name));
  const items = await mapLimit(entries, IO_CONCURRENCY, async entry => {
    const chatDir = path.join(base, entry.name);
    const meta = path.join(chatDir, 'chat.json');
    try {
      const [data, dirStat] = await Promise.all([checkedFileAsync(meta, true), fsp.stat(chatDir)]);
      return {...data, updated: dirStat.mtimeMs};
    } catch (err) {
      if (err.code === 'ENOENT') return null;
      throw err;
    }
  });
  return items.filter(Boolean).sort((a, b) => b.updated - a.updated);
}

export function validTurn(turn) {
  if (!turn || !validAttachments(turn.attachments) || !validPreset(turn.preset) || typeof turn.question !== 'string' || !turn.question.trim() || turn.question.length > 8000 || !Array.isArray(turn.replies) || turn.replies.length > 2048) return false;
  if (turn.proposal) {
    const {mode, words, outline, steps} = turn.proposal;
    if (!['workflow','ollm'].includes(turn.target) || (turn.target === 'ollm' && mode !== 'route') || !['blend','route','compare','all'].includes(mode)) return false;
    if (words !== undefined) {
      if (mode !== 'route' || !Number.isInteger(words) || words < 2000 || words > 32000 || typeof outline !== 'string' || !outline.trim() || outline.length > 64000 || steps !== undefined) return false;
    } else {
      try { parsePlan(JSON.stringify({steps})); } catch { return false; }
    }
  }
  return turn.replies.every(r => r && typeof r.key === 'string' && r.key.length <= 500 && typeof r.label === 'string' && r.label.length <= 10000 && typeof r.text === 'string' && typeof r.error === 'boolean');
}

async function saveTurn(f, p) {
  if (!validTurn(p.turn)) throw Error('Invalid chat content.');
  if (!uuid.test(p.chat)) throw Error('Choose a chat.');
  const base = await baseForAsync(f);
  if (await existsAsync(path.join(base, '.deleted-' + p.chat))) throw Error('This chat was deleted. Open a new chat.');
  const chat = await chatPathAsync(f, p.chat, true, base), file = turnPath(chat, p.turn.id);
  let previous = null;
  try { previous = await checkedFileAsync(file); } catch (err) { if (err.code !== 'ENOENT') throw err; }
  if (previous && previous.question !== p.turn.question) throw Error('This message already exists.');
  const record = {id:p.turn.id, time:previous?.time ?? Date.now(), question:p.turn.question, replies:p.turn.replies};
  if (['workflow','openai','google','claude','ollm'].includes(p.turn.target) || (typeof p.turn.target === 'string' && /^api:[a-z0-9-]{1,80}:[a-z0-9@][a-z0-9_.:/@+-]{0,199}$/i.test(p.turn.target))) record.target = p.turn.target;
  if (p.turn.proposal) record.proposal = p.turn.proposal;
  if (p.turn.preset) record.preset = p.turn.preset;
  if (p.turn.attachments) record.attachments = p.turn.attachments;
  await writeAsync(file, record);
  const metaFile = path.join(chat, 'chat.json');
  let metaData = null;
  try { metaData = await checkedFileAsync(metaFile, true); } catch (err) { if (err.code !== 'ENOENT') throw err; }
  if (!metaData) {
    metaData = {id:p.chat, title:record.question.trim().replace(/\s+/g, ' ').slice(0, 80)};
    await writeAsync(metaFile, metaData);
    try {
      const st = await fsp.lstat(metaFile);
      cacheMeta(metaFile, st.mtimeMs, st.size, metaData);
    } catch {}
  }
  const dirStat = await fsp.stat(chat).catch(() => null);
  return {saved:true, chat:{...metaData, updated: dirStat ? dirStat.mtimeMs : Date.now()}};
}

async function exportWork(f, p) {
  const chat = await chatPathAsync(f, p.chat);
  let title, body;
  if (p.turn) {
    const turn = await checkedFileAsync(turnPath(chat, p.turn));
    const reply = turn.replies.find(r => r.key === p.reply && !r.error);
    if (!reply) throw Error('Save the chat before exporting this reply.');
    title = turn.question + ' - ' + reply.label; body = reply.text;
  } else {
    const [meta, turns] = await Promise.all([checkedFileAsync(path.join(chat, 'chat.json'), true), turnsForAsync(chat)]);
    title = meta.title;
    body = turns.map(t => '## You' + (t.preset && t.preset !== 'chat' ? ' · ' + presets[t.preset].label : '') + '\n\n' + t.question + (t.attachments?.length ? '\n\nAttached files: ' + t.attachments.map(file => file.name).join(', ') : '') + '\n\n' + t.replies.map(r => '## ' + r.label + '\n\n' + r.text).join('\n\n')).join('\n\n---\n\n');
  }
  const stem = 'Brain Bot - ' + title.replace(/[<>:"/\\|?*\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').slice(0, 70).trim().replace(/[. ]+$/, '');
  for (let i = 1; ; i++) {
    const target = path.join(f.path, stem + (i === 1 ? '' : ' (' + i + ')') + '.md');
    let handle;
    try { handle = await fsp.open(target, 'wx', 0o600); } catch (e) { if (e.code === 'EEXIST') continue; throw e; }
    try { await handle.writeFile(body + '\n'); }
    catch (err) { await handle.close(); await fsp.unlink(target).catch(() => {}); throw err; }
    await handle.close();
    return {path:target};
  }
}

// Limit cleanup to the files written by saveTurn and its atomic writer.
async function chatFilesToClear(directory) {
  return (await fsp.readdir(directory, {withFileTypes:true})).filter(entry => {
    if (!entry.isFile()) return false;
    const filename = entry.name.replace(/\.([a-f0-9-]{36})\.tmp$/, (suffix, id) => uuid.test(id) ? '' : suffix);
    return filename === 'chat.json' || (filename.endsWith('.json') && uuid.test(filename.slice(0, -5)));
  }).map(entry => entry.name).sort();
}

async function cleanupInventory() {
  const items = [];
  for (const f of await listFoldersAsync()) {
    const base = await baseForAsync(f);
    const entries = await fsp.readdir(base, {withFileTypes:true});
    const folderItems = await mapLimit(entries, IO_CONCURRENCY, async entry => {
      if (!entry.isDirectory()) return null;
      const retired = entry.name.startsWith('.deleted-');
      const id = retired ? entry.name.slice(9) : entry.name;
      if (!uuid.test(id)) return null;
      const directory = path.join(base, entry.name);
      const files = await chatFilesToClear(directory);
      if (!files.length) return null;
      if (files.includes('chat.json')) {
        const meta = await checkedFileAsync(path.join(directory, 'chat.json'), true);
        if (meta.id !== id || typeof meta.title !== 'string') throw Error('Unrecognised chat data in ' + directory + '. Cleanup stopped.');
      } else if (!retired && !(await existsAsync(path.join(base, '.deleted-' + id)))) {
        // A first save can be interrupted before chat.json is written.
        const turnFile = files.find(name => name.endsWith('.json') && uuid.test(name.slice(0, -5)));
        if (!turnFile) return null;
        const turn = await checkedFileAsync(path.join(directory, turnFile));
        if (turn.id !== turnFile.slice(0, -5) || !validTurn(turn)) return null;
      }
      return {base, directory, id, retired, files};
    });
    for (const item of folderItems) if (item) items.push(item);
  }
  items.sort((a, b) => a.directory.localeCompare(b.directory));
  const stamp = createHash('sha256').update(JSON.stringify([dataRoot(), items])).digest('hex');
  return {items, stamp, count: items.filter(item => !item.retired).length};
}

async function clearSavedChats(stamp) {
  const snapshot = await cleanupInventory();
  if (stamp !== snapshot.stamp) throw Error('Chat history changed. Review the cleanup again.');
  for (const {base, directory, id, files, retired} of snapshot.items) {
    // The marker also blocks stale saves from another open Brain Bot window.
    if (!retired) await dirAsync(path.join(base, '.deleted-' + id), true);
    await mapLimit(files.filter(name => name !== 'chat.json'), IO_CONCURRENCY, name => fsp.unlink(path.join(directory, name)));
    if (files.includes('chat.json')) {
      const metaPath = path.join(directory, 'chat.json');
      await fsp.unlink(metaPath);
      metaCache.delete(metaPath);
    }
    if (!retired && (await fsp.readdir(directory)).length === 0) await fsp.rmdir(directory);
  }
  const selection = path.join(dataRoot(), 'last-chat.json');
  if (await existsAsync(selection)) await writeAsync(selection, {folder:'home', chat:null});
  return {cleared:snapshot.count};
}

export async function workspace(p) {
  switch (p?.action) {
    case 'folders': {
      let selection = {folder:'home'};
      try { selection = await checkedFileAsync(path.join(dataRoot(), 'last-chat.json')); }
      catch (e) { if (e.code !== 'ENOENT') throw e; }
      return {folders: await listFoldersAsync(), selection};
    }
    case 'inspect-clear': {
      const {stamp, count, items} = await cleanupInventory();
      return {stamp, count, hasData: items.length > 0};
    }
    case 'clear-chats': return clearSavedChats(p.stamp);
    case 'link': return {folder: await pickFolder()};
  }
  const f = await folderAsync(p?.folder);
  switch (p?.action) {
    case 'list': return {chats: await chatsAsync(f)};
    case 'load': return {turns: await turnsForAsync(await chatPathAsync(f, p.chat))};
    case 'select': {
      if (p.chat) await chatPathAsync(f, p.chat);
      await fsp.mkdir(dataRoot(), {recursive:true, mode:0o700});
      await writeAsync(path.join(dataRoot(), 'last-chat.json'), {folder:f.id, chat:p.chat || null});
      return {saved:true};
    }
    case 'delete': {
      const base = await baseForAsync(f);
      const chat = await chatPathAsync(f, p.chat, false, base);
      const metaFile = path.join(chat, 'chat.json');
      await checkedFileAsync(metaFile, true);
      const removed = path.join(base, '.deleted-' + p.chat);
      await fsp.rename(chat, removed);
      metaCache.delete(metaFile);
      const removedNames = (await fsp.readdir(removed)).filter(name => name === 'chat.json' || (name.endsWith('.json') && uuid.test(name.slice(0, -5))));
      await mapLimit(removedNames, IO_CONCURRENCY, name => fsp.unlink(path.join(removed, name)));
      const selected = path.join(dataRoot(), 'last-chat.json');
      try {
        const current = await checkedFileAsync(selected);
        if (current.folder === f.id && current.chat === p.chat) await writeAsync(selected, {folder:f.id, chat:null});
      } catch (err) { if (err.code !== 'ENOENT') throw err; }
      return {deleted:true};
    }
    case 'save': return saveTurn(f, p);
    case 'export': return exportWork(f, p);
    default: throw Error('Unknown workspace action.');
  }
}

export function snapshotFolders() {
  return listFoldersSync().map(f => ({
    id:f.id, name:f.name,
    chats: chatsSync(f).map(c => ({id:c.id, title:c.title, turns:turnsForSync(chatPathSync(f, c.id)), updated:c.updated}))
  }));
}

export async function snapshotFoldersAsync() {
  const folders = await listFoldersAsync();
  return Promise.all(folders.map(async f => {
    const base = await baseForAsync(f);
    const list = await chatsAsync(f);
    const chats = await mapLimit(list, IO_CONCURRENCY, async c => ({
      id:c.id, title:c.title,
      turns: await turnsForAsync(await chatPathAsync(f, c.id, false, base)),
      updated:c.updated
    }));
    return {id:f.id, name:f.name, chats};
  }));
}
