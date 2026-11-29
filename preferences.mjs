import os from 'node:os';
import path from 'node:path';
import {mkdirSync,openSync,readFileSync,readSync,closeSync,statSync,writeFileSync,appendFileSync,renameSync,rmSync} from 'node:fs';
import {randomUUID} from 'node:crypto';

export const root = path.join(process.platform === 'win32' && process.env.LOCALAPPDATA || os.homedir(), process.platform === 'win32' ? 'Duet' : '.duet');
const ensuredDirs = new Set();
function ensureDir(dir) {
  if (ensuredDirs.has(dir)) return;
  mkdirSync(dir, {recursive:true, mode:0o700});
  ensuredDirs.add(dir);
}

function read(file, fallback) {
  try { return readFileSync(file, 'utf8'); } catch (error) { if (error.code === 'ENOENT') return fallback; throw error; }
}
function fileStamp(file) {
  try {
    const s = statSync(file);
    return s.size + ':' + s.mtimeMs;
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

const activePointerFile = path.join(root, 'active-workspace');
let rootCache = {stamp: undefined, value: root};
let prefsCache = {dir: null, legacyStamp: undefined, apiStamp: undefined, value: null};
let activityCache = null;

export function invalidateWorkspaceCache() {
  rootCache.stamp = undefined;
  prefsCache = {dir: null, legacyStamp: undefined, apiStamp: undefined, value: null};
  activityCache = null;
}

// Restores activate a fully written workspace with one atomic pointer change.
export function dataRoot() {
  const stamp = fileStamp(activePointerFile);
  if (stamp === rootCache.stamp) return rootCache.value;
  const id = stamp === null ? '' : read(activePointerFile, '');
  if (!id) {
    rootCache = {stamp, value: root};
    return root;
  }
  if (!/^[a-f0-9-]{36}$/.test(id)) throw Error('Invalid workspace selection.');
  const value = path.join(root, 'restored', id);
  rootCache = {stamp, value};
  return value;
}

export function preferences() {
  const dir = dataRoot();
  const legacyFile = path.join(dir, 'models.json');
  const apiFile = path.join(dir, 'api-models.json');
  const legacyStamp = fileStamp(legacyFile);
  const apiStamp = fileStamp(apiFile);
  if (prefsCache.value && prefsCache.dir === dir && prefsCache.legacyStamp === legacyStamp && prefsCache.apiStamp === apiStamp) {
    return {...prefsCache.value, disabledProviders: prefsCache.value.disabledProviders.slice()};
  }
  const legacy = legacyStamp === null ? {} : JSON.parse(read(legacyFile, '{}'));
  const api = apiStamp === null ? {} : JSON.parse(read(apiFile, '{}'));
  const value = {openai:'', google:'', claude:'', disabledProviders:['claude'], workflow:legacy.workflow||'blend', ...api};
  prefsCache = {dir, legacyStamp, apiStamp, value};
  return {...value, disabledProviders: value.disabledProviders.slice()};
}

export function validModels(v) {
  return v && ['openai','google','claude'].every(k => typeof v[k] === 'string' && (v[k] === '' || /^[a-z0-9][a-z0-9_.-]{0,127}$/i.test(v[k]))) && (!v.google || v.google.startsWith('gemini-'));
}

export function saveModels(updates) {
  const dir = dataRoot();
  const {openai, google, claude, workflow, disabledProviders} = Object.assign(preferences(), updates);
  const next = {openai, google, claude, workflow, disabledProviders};
  ensureDir(dir);
  const prefs = path.join(dir, 'api-models.json');
  const temp = prefs + '.' + randomUUID();
  try {
    writeFileSync(temp, JSON.stringify(next), {mode:0o600});
    renameSync(temp, prefs);
  } finally { rmSync(temp, {force:true}); }
  prefsCache = {
    dir,
    legacyStamp: prefsCache.dir === dir ? prefsCache.legacyStamp : fileStamp(path.join(dir, 'models.json')),
    apiStamp: fileStamp(prefs),
    value: {...next, disabledProviders: next.disabledProviders.slice()}
  };
}

function periodBounds() {
  const now = new Date();
  return {
    today: new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime(),
    month: new Date(now.getFullYear(), now.getMonth(), 1).getTime()
  };
}

function providerBucket(provider) {
  return provider === 'openai' ? 0 : provider === 'google' ? 1 : provider === 'claude' ? 3 : 4;
}

function applyRowToCache(cache, value) {
  if (Array.isArray(value) && Number.isFinite(value[0])) {
    const [time, provider, action, id, model] = value;
    const entry = {time, provider, action, model, sent: null, received: null};
    cache.rowsById.set(id, entry);
    cache.requests.push(entry);
    cache.totals.incomplete++;
    const bucket = providerBucket(provider);
    cache.periods.all[bucket]++;
    if (action === 'blend') cache.periods.all[2]++;
    if (time >= cache.monthStart) {
      cache.periods.month[bucket]++;
      if (action === 'blend') cache.periods.month[2]++;
    }
    if (time >= cache.todayStart) {
      cache.periods.today[bucket]++;
      if (action === 'blend') cache.periods.today[2]++;
    }
  } else if (value?.id) {
    const entry = cache.rowsById.get(value.id);
    if (!entry) return;
    const prevIncomplete = entry.sent === null || entry.received === null;
    cache.totals.sent -= entry.sent ?? 0;
    cache.totals.received -= entry.received ?? 0;
    entry.sent = value.sent ?? null;
    entry.received = value.received ?? null;
    cache.totals.sent += entry.sent ?? 0;
    cache.totals.received += entry.received ?? 0;
    const nextIncomplete = entry.sent === null || entry.received === null;
    if (prevIncomplete && !nextIncomplete) cache.totals.incomplete--;
    else if (!prevIncomplete && nextIncomplete) cache.totals.incomplete++;
  }
}

function parseNdjsonChunk(cache, text) {
  const full = cache.partial + text;
  const lines = full.split('\n');
  cache.partial = lines.pop() ?? '';
  for (const line of lines) {
    if (!line) continue;
    let value;
    try { value = JSON.parse(line); } catch { continue; }
    applyRowToCache(cache, value);
  }
}

function recomputePeriods(cache, todayStart, monthStart) {
  cache.todayStart = todayStart;
  cache.monthStart = monthStart;
  const today = [0, 0, 0, 0, 0];
  const month = [0, 0, 0, 0, 0];
  const all = [0, 0, 0, 0, 0];
  for (const r of cache.requests) {
    const bucket = providerBucket(r.provider);
    const isBlend = r.action === 'blend';
    all[bucket]++;
    if (isBlend) all[2]++;
    if (r.time >= monthStart) {
      month[bucket]++;
      if (isBlend) month[2]++;
    }
    if (r.time >= todayStart) {
      today[bucket]++;
      if (isBlend) today[2]++;
    }
  }
  cache.periods = {today, month, all};
}

function loadActivityCache(dir) {
  const file = path.join(dir, 'requests.ndjson');
  let stat = null;
  try { stat = statSync(file); } catch (err) { if (err.code !== 'ENOENT') throw err; }
  const {today: todayStart, month: monthStart} = periodBounds();

  if (!stat) {
    activityCache = {
      dir, size: 0, mtimeMs: 0, partial: '',
      rowsById: new Map(), requests: [],
      todayStart, monthStart,
      periods: {today:[0,0,0,0,0], month:[0,0,0,0,0], all:[0,0,0,0,0]},
      totals: {sent:0, received:0, incomplete:0}
    };
    return activityCache;
  }

  if (activityCache && activityCache.dir === dir) {
    if (stat.size === activityCache.size && stat.mtimeMs === activityCache.mtimeMs) {
      if (activityCache.todayStart !== todayStart || activityCache.monthStart !== monthStart) {
        recomputePeriods(activityCache, todayStart, monthStart);
      }
      return activityCache;
    }
    // Fast incremental read if file grew (typical append case).
    if (stat.size > activityCache.size) {
      const delta = stat.size - activityCache.size;
      const buf = Buffer.allocUnsafe(delta);
      const fd = openSync(file, 'r');
      let bytesRead = 0;
      try {
        while (bytesRead < delta) {
          const n = readSync(fd, buf, bytesRead, delta - bytesRead, activityCache.size + bytesRead);
          if (n <= 0) break;
          bytesRead += n;
        }
      } finally { closeSync(fd); }
      if (activityCache.todayStart !== todayStart || activityCache.monthStart !== monthStart) {
        recomputePeriods(activityCache, todayStart, monthStart);
      }
      parseNdjsonChunk(activityCache, buf.toString('utf8', 0, bytesRead));
      activityCache.size = activityCache.size + bytesRead;
      activityCache.mtimeMs = stat.mtimeMs;
      return activityCache;
    }
  }

  // Full build (first load or file truncated/replaced).
  const cache = {
    dir, size: stat.size, mtimeMs: stat.mtimeMs, partial: '',
    rowsById: new Map(), requests: [],
    todayStart, monthStart,
    periods: {today:[0,0,0,0,0], month:[0,0,0,0,0], all:[0,0,0,0,0]},
    totals: {sent:0, received:0, incomplete:0}
  };
  const content = readFileSync(file, 'utf8');
  parseNdjsonChunk(cache, content.endsWith('\n') ? content : content + '\n');
  cache.partial = '';
  activityCache = cache;
  return cache;
}

function append(row) {
  const dir = dataRoot();
  ensureDir(dir);
  const file = path.join(dir, 'requests.ndjson');
  const line = JSON.stringify(row) + '\n';
  appendFileSync(file, line, {mode:0o600});
  if (activityCache && activityCache.dir === dir) {
    const {today: todayStart, month: monthStart} = periodBounds();
    if (activityCache.todayStart !== todayStart || activityCache.monthStart !== monthStart) {
      recomputePeriods(activityCache, todayStart, monthStart);
    }
    applyRowToCache(activityCache, row);
    activityCache.size += Buffer.byteLength(line, 'utf8');
    try { activityCache.mtimeMs = statSync(file).mtimeMs; } catch {}
  }
}

export function tracker(provider, action, model) {
  let id;
  return {
    start(actualModel = model) {
      if (id) return;
      id = randomUUID();
      append([Date.now(), provider, action, id, actualModel]);
    },
    usage(sent, received) {
      if (!id) return;
      const valid = n => Number.isSafeInteger(n) && n >= 0 ? n : null;
      append({id, sent: valid(sent), received: valid(received)});
    }
  };
}

export function activity() {
  const cache = loadActivityCache(dataRoot());
  const requests = new Array(cache.requests.length);
  for (let i = 0, len = cache.requests.length; i < len; i++) {
    requests[i] = cache.requests[len - 1 - i];
  }
  return {
    periods: {
      today: cache.periods.today.slice(),
      month: cache.periods.month.slice(),
      all: cache.periods.all.slice()
    },
    totals: {...cache.totals},
    requests
  };
}
