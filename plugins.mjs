import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createHash, randomUUID} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {dataRoot} from './preferences.mjs';
import {snapshotFoldersAsync} from './workspace.mjs';

const execFileAsync = promisify(execFile);
const ID_RE = /^[a-z0-9][a-z0-9-]{1,47}$/;
const MAX_SCAN_FILES = 2000;
const SKIP_DIRS = new Set(['node_modules', '.git', '.svn', '.hg', 'dist', 'build', '.next', '.cache', '__pycache__', 'venv', '.venv', 'target', 'bin', 'obj']);

const pluginsRoot = () => path.join(dataRoot(), 'plugins');

const BUILTIN_CATALOG = [
  {
    id: 'sys-diagnostics',
    name: 'System & AI Check',
    version: '1.0.0',
    category: 'Diagnostics',
    author: 'Brain Bot',
    size: '4 KB',
    summary: 'Inspect Node.js, hardware, Ollama, Codex, and Antigravity CLI readiness.',
    description: 'Runs a quick local health check for Brain Bot dependencies, memory, CPU, local Ollama server status, and installed AI CLIs without sending any data off your PC.',
    recommendedPreset: 'chat',
    fields: [
      {name: 'checkCli', label: 'Check Codex & Antigravity CLIs', type: 'checkbox', defaultValue: true},
      {name: 'checkOllama', label: 'Ping local Ollama server (127.0.0.1:11434)', type: 'checkbox', defaultValue: true}
    ]
  },
  {
    id: 'ollama-manager',
    name: 'Ollama Model Inspector',
    version: '1.0.0',
    category: 'Local AI',
    author: 'Brain Bot',
    size: '5 KB',
    summary: 'List locally installed Ollama models, active memory usage, and pull commands.',
    description: 'Connects to your local Ollama daemon to report downloaded models, sizes, parameter counts, currently loaded models, and copy-ready pull commands for recommended local models.',
    recommendedPreset: 'chat',
    fields: [
      {name: 'host', label: 'Ollama host URL', type: 'text', defaultValue: 'http://127.0.0.1:11434', placeholder: 'http://127.0.0.1:11434'}
    ]
  },
  {
    id: 'prompt-studio',
    name: 'Prompt Template Studio',
    version: '1.0.0',
    category: 'Workflows',
    author: 'Brain Bot',
    size: '6 KB',
    summary: 'Build structured prompts for code audits, architecture plans, bug triage, or summaries.',
    description: 'Generates clean, high-signal prompts from curated templates and sends them straight into Brain Bot chat with the matching preset.',
    recommendedPreset: 'plan',
    fields: [
      {
        name: 'template',
        label: 'Template',
        type: 'select',
        defaultValue: 'code-audit',
        options: [
          {value: 'code-audit', label: 'Code Audit & Security Review'},
          {value: 'architecture', label: 'Architecture & Implementation Plan'},
          {value: 'bug-triage', label: 'Root-Cause Bug Triage'},
          {value: 'summary', label: 'Executive Summary & Action Items'},
          {value: 'test-plan', label: 'Test Matrix & Edge Cases'}
        ]
      },
      {name: 'subject', label: 'Project / topic / code context', type: 'textarea', defaultValue: '', placeholder: 'Describe what you want analyzed or paste key details…'},
      {name: 'constraints', label: 'Constraints or focus areas (optional)', type: 'text', defaultValue: '', placeholder: 'e.g. Windows compatibility, zero dependencies, performance'}
    ]
  },
  {
    id: 'folder-scanner',
    name: 'Project Folder Scanner',
    version: '1.0.0',
    category: 'Developer',
    author: 'Brain Bot',
    size: '7 KB',
    summary: 'Scan a local project folder for tree layout, language breakdown, and largest files.',
    description: 'Walks a local directory safely (skipping node_modules, .git, and build folders) to create a compact project overview you can send straight to Chat.',
    recommendedPreset: 'review',
    fields: [
      {name: 'folderPath', label: 'Local folder path', type: 'text', defaultValue: '', placeholder: 'Leave blank for current working folder, or enter e.g. C:\\Projects\\MyApp'},
      {name: 'maxDepth', label: 'Max depth (1-6)', type: 'number', defaultValue: 3, min: 1, max: 6}
    ]
  },
  {
    id: 'data-converter',
    name: 'JSON / CSV / Markdown Converter',
    version: '1.0.0',
    category: 'Utilities',
    author: 'Brain Bot',
    size: '5 KB',
    summary: 'Convert locally between JSON, CSV, and Markdown tables with instant validation.',
    description: 'Transforms structured text entirely offline on your machine. Useful for formatting model outputs or preparing clean tables before sending a prompt.',
    recommendedPreset: 'chat',
    fields: [
      {
        name: 'mode',
        label: 'Conversion',
        type: 'select',
        defaultValue: 'json-pretty',
        options: [
          {value: 'json-pretty', label: 'Format & validate JSON'},
          {value: 'json-to-csv', label: 'JSON array → CSV'},
          {value: 'json-to-md', label: 'JSON array → Markdown table'},
          {value: 'csv-to-json', label: 'CSV → JSON array'},
          {value: 'csv-to-md', label: 'CSV → Markdown table'}
        ]
      },
      {name: 'input', label: 'Input data', type: 'textarea', defaultValue: '[{"name":"Qwen3","type":"Local"},{"name":"Gemini","type":"Cloud"}]', placeholder: 'Paste JSON or CSV here…'}
    ]
  },
  {
    id: 'text-diff',
    name: 'Text Diff & Token Estimator',
    version: '1.0.0',
    category: 'Utilities',
    author: 'Brain Bot',
    size: '4 KB',
    summary: 'Compare two drafts line-by-line and estimate word, line, and token counts.',
    description: 'Compare two AI replies or document revisions locally. Produces a clean line diff plus word, character, and approximate token metrics.',
    recommendedPreset: 'review',
    fields: [
      {name: 'original', label: 'Original text', type: 'textarea', defaultValue: '', placeholder: 'Paste original text…'},
      {name: 'revised', label: 'Revised text', type: 'textarea', defaultValue: '', placeholder: 'Paste revised text…'}
    ]
  },
  {
    id: 'chat-digest',
    name: 'Workspace Chat Exporter',
    version: '1.0.0',
    category: 'Workspace',
    author: 'Brain Bot',
    size: '6 KB',
    summary: 'Compile saved Brain Bot chats into a single downloadable Markdown digest.',
    description: 'Reads your local Brain Bot workspace folders and turns matching conversations into a clean Markdown archive you can save or reuse.',
    recommendedPreset: 'chat',
    fields: [
      {name: 'filter', label: 'Filter by folder or title (optional)', type: 'text', defaultValue: '', placeholder: 'Leave empty to export all chats'},
      {name: 'maxChats', label: 'Maximum chats to include (1-50)', type: 'number', defaultValue: 15, min: 1, max: 50}
    ]
  }
];

const catalogMap = new Map(BUILTIN_CATALOG.map(p => [p.id, p]));

async function atomicWriteJson(file, data) {
  await fsp.mkdir(path.dirname(file), {recursive: true, mode: 0o700});
  const tmp = file + '.' + randomUUID() + '.tmp';
  const raw = JSON.stringify(data, null, 2);
  try {
    await fsp.writeFile(tmp, raw, {mode: 0o600, flag: 'wx'});
    await fsp.rename(tmp, file);
  } finally {
    await fsp.rm(tmp, {force: true}).catch(() => {});
  }
}

async function readInstalledMap() {
  const dir = pluginsRoot();
  const map = new Map();
  let entries;
  try {
    entries = await fsp.readdir(dir, {withFileTypes: true});
  } catch (err) {
    if (err.code === 'ENOENT') return map;
    throw err;
  }
  for (const entry of entries) {
    if (!entry.isDirectory() || !ID_RE.test(entry.name)) continue;
    const manifestPath = path.join(dir, entry.name, 'plugin.json');
    try {
      const parsed = JSON.parse(await fsp.readFile(manifestPath, 'utf8'));
      if (parsed && parsed.id === entry.name) map.set(entry.name, parsed);
    } catch {}
  }
  return map;
}

function buildPackageManifest(plugin) {
  const base = {
    format: 'Brain Bot plugin',
    formatVersion: 1,
    id: plugin.id,
    name: plugin.name,
    version: plugin.version || '1.0.0',
    category: plugin.category || 'Utilities',
    author: plugin.author || 'Brain Bot',
    size: plugin.size || '4 KB',
    summary: plugin.summary || '',
    description: plugin.description || '',
    source: plugin.source || 'catalog',
    recommendedPreset: plugin.recommendedPreset || 'chat',
    fields: Array.isArray(plugin.fields) ? plugin.fields : []
  };
  if (plugin.template) base.template = plugin.template;
  base.checksum = createHash('sha256').update(JSON.stringify(base)).digest('hex').slice(0, 16);
  return base;
}

export async function listPlugins() {
  const installed = await readInstalledMap();
  const list = [];
  for (const item of BUILTIN_CATALOG) {
    const inst = installed.get(item.id);
    list.push({
      ...item,
      source: 'catalog',
      installed: Boolean(inst),
      installedAt: inst?.installedAt || null
    });
  }
  for (const [id, inst] of installed) {
    if (catalogMap.has(id)) continue;
    list.push({
      id: inst.id,
      name: inst.name || id,
      version: inst.version || '1.0.0',
      category: inst.category || 'Custom',
      author: inst.author || 'Custom',
      size: inst.size || '2 KB',
      summary: inst.summary || 'Custom declarative workflow plugin.',
      description: inst.description || '',
      recommendedPreset: inst.recommendedPreset || 'chat',
      fields: Array.isArray(inst.fields) ? inst.fields : [],
      template: inst.template || '',
      source: 'custom',
      installed: true,
      installedAt: inst.installedAt || null
    });
  }
  const installedCount = list.filter(p => p.installed).length;
  return {
    plugins: list,
    installedCount,
    totalCount: list.length,
    pluginsDir: pluginsRoot()
  };
}

export async function installPlugin(id) {
  if (typeof id !== 'string' || !ID_RE.test(id)) throw Error('Invalid plugin ID.');
  const spec = catalogMap.get(id);
  if (!spec) throw Error('Plugin not found in catalog.');
  const manifest = {
    ...buildPackageManifest({...spec, source: 'catalog'}),
    installedAt: Date.now()
  };
  await atomicWriteJson(path.join(pluginsRoot(), id, 'plugin.json'), manifest);
  return {installed: id, ...(await listPlugins())};
}

export async function uninstallPlugin(id) {
  if (typeof id !== 'string' || !ID_RE.test(id)) throw Error('Invalid plugin ID.');
  const target = path.join(pluginsRoot(), id);
  await fsp.rm(target, {recursive: true, force: true});
  return {uninstalled: id, ...(await listPlugins())};
}

export async function exportPluginPackage(id) {
  if (typeof id !== 'string' || !ID_RE.test(id)) throw Error('Invalid plugin ID.');
  const installed = await readInstalledMap();
  const item = installed.get(id) || catalogMap.get(id);
  if (!item) throw Error('Plugin not found.');
  const pkg = buildPackageManifest(item);
  return {
    filename: id + '.bbplugin.json',
    content: JSON.stringify(pkg, null, 2)
  };
}

function sanitizeFields(fields) {
  if (!Array.isArray(fields)) return [];
  const out = [];
  for (const raw of fields.slice(0, 12)) {
    if (!raw || typeof raw.name !== 'string' || !/^[a-zA-Z0-9_-]{1,32}$/.test(raw.name)) continue;
    const type = ['text', 'textarea', 'select', 'checkbox', 'number'].includes(raw.type) ? raw.type : 'text';
    const field = {
      name: raw.name,
      label: typeof raw.label === 'string' && raw.label.trim() ? raw.label.trim().slice(0, 80) : raw.name,
      type,
      defaultValue: raw.defaultValue ?? (type === 'checkbox' ? false : ''),
      placeholder: typeof raw.placeholder === 'string' ? raw.placeholder.slice(0, 160) : ''
    };
    if (type === 'select' && Array.isArray(raw.options)) {
      field.options = raw.options
        .filter(o => o && typeof o.value === 'string' && typeof o.label === 'string')
        .slice(0, 20)
        .map(o => ({value: o.value.slice(0, 64), label: o.label.slice(0, 80)}));
    }
    out.push(field);
  }
  return out;
}

export async function importPluginPackage(manifest) {
  if (!manifest || typeof manifest !== 'object') throw Error('Upload a valid .bbplugin.json file.');
  if (manifest.format !== 'Brain Bot plugin') throw Error('Unsupported plugin file format. Expected "Brain Bot plugin".');
  const id = typeof manifest.id === 'string' ? manifest.id.trim().toLowerCase() : '';
  if (!ID_RE.test(id)) throw Error('Plugin ID must be 2-48 lowercase letters, numbers, or hyphens.');
  if (catalogMap.has(id)) {
    return installPlugin(id);
  }
  const name = typeof manifest.name === 'string' ? manifest.name.trim().slice(0, 64) : '';
  if (!name) throw Error('Plugin manifest must include a name.');
  const template = typeof manifest.template === 'string' ? manifest.template.slice(0, 16000) : '';
  if (!template.trim()) throw Error('Custom plugins must include a prompt template string.');
  const preset = ['chat', 'goal', 'build', 'plan', 'review'].includes(manifest.recommendedPreset) ? manifest.recommendedPreset : 'chat';
  const rawSize = Math.max(1, Math.ceil(Buffer.byteLength(JSON.stringify(manifest), 'utf8') / 1024));
  const record = {
    ...buildPackageManifest({
      id,
      name,
      version: typeof manifest.version === 'string' ? manifest.version.trim().slice(0, 20) : '1.0.0',
      category: typeof manifest.category === 'string' && manifest.category.trim() ? manifest.category.trim().slice(0, 24) : 'Custom',
      author: typeof manifest.author === 'string' && manifest.author.trim() ? manifest.author.trim().slice(0, 40) : 'Custom',
      size: rawSize + ' KB',
      summary: typeof manifest.summary === 'string' ? manifest.summary.trim().slice(0, 160) : 'Imported workflow plugin.',
      description: typeof manifest.description === 'string' ? manifest.description.trim().slice(0, 600) : '',
      recommendedPreset: preset,
      fields: sanitizeFields(manifest.fields),
      template,
      source: 'custom'
    }),
    installedAt: Date.now()
  };
  await atomicWriteJson(path.join(pluginsRoot(), id, 'plugin.json'), record);
  return {installed: id, ...(await listPlugins())};
}

// --- Plugin runners ---

async function probeCommand(cmd, args) {
  try {
    const {stdout, stderr} = await execFileAsync(cmd, args, {timeout: 4000, windowsHide: true});
    const line = (stdout || stderr || '').trim().split(/\r?\n/)[0] || 'available';
    return {ok: true, detail: line.slice(0, 100)};
  } catch (err) {
    return {ok: false, detail: err.code === 'ENOENT' ? 'Not installed / not on PATH' : (err.message || 'Unavailable').slice(0, 100)};
  }
}

async function fetchLocalOllama(baseUrl, endpoint) {
  let parsed;
  try { parsed = new URL(baseUrl || 'http://127.0.0.1:11434'); } catch { throw Error('Enter a valid local Ollama URL (e.g. http://127.0.0.1:11434).'); }
  if (!['http:', 'https:'].includes(parsed.protocol) || !['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname)) {
    throw Error('For safety, Ollama Inspector only connects to localhost / 127.0.0.1.');
  }
  const url = parsed.origin + endpoint;
  const res = await fetch(url, {signal: AbortSignal.timeout(4000)});
  if (!res.ok) throw Error('Ollama returned HTTP ' + res.status);
  return res.json();
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let n = bytes, i = 0;
  while (n >= 1024 && i < units.length - 1) { n /= 1024; i++; }
  return (i === 0 ? n : n.toFixed(1)) + ' ' + units[i];
}

async function runSysDiagnostics(inputs) {
  const lines = [];
  lines.push('# Brain Bot System & Environment Report');
  lines.push('Generated: ' + new Date().toLocaleString());
  lines.push('');
  lines.push('## Runtime & Hardware');
  lines.push('- Node.js: ' + process.version);
  lines.push('- OS: ' + os.type() + ' ' + os.release() + ' (' + os.arch() + ')');
  lines.push('- CPUs: ' + os.cpus().length + ' logical cores');
  lines.push('- Memory: ' + formatBytes(os.freemem()) + ' free / ' + formatBytes(os.totalmem()) + ' total');
  lines.push('- Brain Bot data folder: ' + dataRoot());
  lines.push('- Plugins folder: ' + pluginsRoot());

  if (inputs.checkOllama !== false) {
    lines.push('');
    lines.push('## Local Ollama Status');
    try {
      const ver = await fetchLocalOllama('http://127.0.0.1:11434', '/api/version');
      const tags = await fetchLocalOllama('http://127.0.0.1:11434', '/api/tags');
      const count = Array.isArray(tags.models) ? tags.models.length : 0;
      lines.push('- Status: Running (v' + (ver.version || 'unknown') + ')');
      lines.push('- Installed models: ' + count);
    } catch {
      lines.push('- Status: Not reachable at http://127.0.0.1:11434 (start Ollama to use local Qwen)');
    }
  }

  if (inputs.checkCli !== false) {
    lines.push('');
    lines.push('## AI CLI Tools');
    const isWin = process.platform === 'win32';
    const [codex, agy, ollama] = await Promise.all([
      probeCommand(isWin ? 'codex.cmd' : 'codex', ['--version']),
      probeCommand(isWin ? 'agy.exe' : 'agy', ['--version']),
      probeCommand('ollama', ['--version'])
    ]);
    lines.push('- Codex CLI (ChatGPT): ' + (codex.ok ? 'OK · ' + codex.detail : codex.detail));
    lines.push('- Antigravity CLI (Gemini): ' + (agy.ok ? 'OK · ' + agy.detail : agy.detail));
    lines.push('- Ollama CLI: ' + (ollama.ok ? 'OK · ' + ollama.detail : ollama.detail));
  }

  return {output: lines.join('\n'), format: 'markdown', filename: 'brain-bot-diagnostics.md'};
}

async function runOllamaManager(inputs) {
  const host = typeof inputs.host === 'string' && inputs.host.trim() ? inputs.host.trim() : 'http://127.0.0.1:11434';
  const lines = ['# Local Ollama Models', 'Host: ' + host, ''];
  try {
    const [ver, tags, running] = await Promise.all([
      fetchLocalOllama(host, '/api/version'),
      fetchLocalOllama(host, '/api/tags'),
      fetchLocalOllama(host, '/api/ps').catch(() => ({models: []}))
    ]);
    lines.push('Ollama version: ' + (ver.version || 'unknown'));
    const models = Array.isArray(tags.models) ? tags.models : [];
    const active = Array.isArray(running.models) ? running.models : [];
    lines.push('Downloaded models: ' + models.length + ' · Loaded in memory: ' + active.length);
    lines.push('');
    if (models.length) {
      lines.push('| Model | Size | Parameters | Quantization |');
      lines.push('| --- | ---: | --- | --- |');
      for (const m of models) {
        const param = m.details?.parameter_size || '—';
        const quant = m.details?.quantization_level || '—';
        lines.push(`| ${m.name} | ${formatBytes(m.size)} | ${param} | ${quant} |`);
      }
    } else {
      lines.push('No Ollama models downloaded yet.');
    }
    if (active.length) {
      lines.push('');
      lines.push('## Currently Loaded');
      for (const m of active) {
        lines.push(`- ${m.name} (${formatBytes(m.size_vram || m.size)} VRAM/RAM)`);
      }
    }
  } catch (err) {
    lines.push('Could not connect to Ollama: ' + err.message);
    lines.push('Make sure Ollama is installed and running on this PC.');
  }
  lines.push('');
  lines.push('## Recommended Pull Commands');
  lines.push('- `ollama pull qwen3:4b-instruct` (Default Brain Bot local planner, ~2.5 GB)');
  lines.push('- `ollama pull qwen2.5-coder:7b` (Fast local coding assistant, ~4.7 GB)');
  lines.push('- `ollama pull llama3.2:3b` (Lightweight general chat, ~2.0 GB)');
  return {output: lines.join('\n'), format: 'markdown', filename: 'ollama-models.md'};
}

function runPromptStudio(inputs) {
  const tpl = String(inputs.template || 'code-audit');
  const subject = String(inputs.subject || '').trim() || '[Describe your project, code, or topic here]';
  const constraints = String(inputs.constraints || '').trim();
  const extra = constraints ? '\n\nConstraints & focus areas:\n' + constraints : '';
  const map = {
    'code-audit': {
      preset: 'review',
      text: `Perform a thorough code audit and security review of the following:\n\n${subject}${extra}\n\nOrganize your response into:\n1. Critical bugs or security risks (with exact fixes)\n2. Performance or reliability bottlenecks\n3. Maintainability improvements\n4. Concrete next steps ordered by impact`
    },
    'architecture': {
      preset: 'plan',
      text: `Design a practical architecture and step-by-step implementation plan for:\n\n${subject}${extra}\n\nInclude:\n1. Core components and data flow\n2. File/module structure\n3. Key trade-offs and edge cases\n4. Sequenced milestones starting with the smallest working vertical slice`
    },
    'bug-triage': {
      preset: 'review',
      text: `Help diagnose the root cause of this issue:\n\n${subject}${extra}\n\nProvide:\n1. Most likely root causes ranked by probability\n2. Exact checks or logs to confirm each hypothesis\n3. Recommended minimal fix and regression test`
    },
    'summary': {
      preset: 'chat',
      text: `Create a crisp executive summary from the material below:\n\n${subject}${extra}\n\nFormat with:\n- TL;DR (2-3 sentences)\n- Key decisions or findings\n- Action items with owners/open questions`
    },
    'test-plan': {
      preset: 'plan',
      text: `Create a focused test matrix and edge-case checklist for:\n\n${subject}${extra}\n\nCover happy paths, boundary conditions, failure recovery, and security/input validation.`
    }
  };
  const chosen = map[tpl] || map['code-audit'];
  return {output: chosen.text, format: 'markdown', filename: tpl + '-prompt.md', suggestedPreset: chosen.preset};
}

async function runFolderScanner(inputs) {
  const rawPath = typeof inputs.folderPath === 'string' && inputs.folderPath.trim() ? inputs.folderPath.trim() : process.cwd();
  const rootDir = path.resolve(rawPath);
  const maxDepth = Math.min(6, Math.max(1, Number(inputs.maxDepth) || 3));
  let stat;
  try { stat = await fsp.stat(rootDir); } catch { throw Error('Folder not found: ' + rootDir); }
  if (!stat.isDirectory()) throw Error('Path is not a folder: ' + rootDir);

  let fileCount = 0, dirCount = 0, totalBytes = 0, truncated = false;
  const byExt = new Map();
  const largest = [];
  const treeLines = [path.basename(rootDir) + '/'];

  async function walk(dir, depth, prefix) {
    if (depth > maxDepth || fileCount >= MAX_SCAN_FILES) { truncated = true; return; }
    let entries;
    try { entries = await fsp.readdir(dir, {withFileTypes: true}); } catch { return; }
    entries.sort((a, b) => (a.isDirectory() === b.isDirectory() ? a.name.localeCompare(b.name) : a.isDirectory() ? -1 : 1));
    for (const entry of entries) {
      if (fileCount >= MAX_SCAN_FILES) { truncated = true; break; }
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) continue;
        dirCount++;
        if (treeLines.length < 180) treeLines.push(prefix + '├── ' + entry.name + '/');
        if (depth < maxDepth) await walk(path.join(dir, entry.name), depth + 1, prefix + '│   ');
      } else if (entry.isFile()) {
        fileCount++;
        const full = path.join(dir, entry.name);
        let size = 0;
        try { size = (await fsp.stat(full)).size; } catch {}
        totalBytes += size;
        const ext = (path.extname(entry.name).toLowerCase() || '(no ext)');
        byExt.set(ext, (byExt.get(ext) || 0) + 1);
        largest.push({rel: path.relative(rootDir, full), size});
        if (treeLines.length < 180) treeLines.push(prefix + '├── ' + entry.name + ' (' + formatBytes(size) + ')');
      }
    }
  }
  await walk(rootDir, 1, '');
  largest.sort((a, b) => b.size - a.size);
  const extSummary = [...byExt.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12);

  const lines = [
    '# Folder Scan: ' + rootDir,
    `Files: ${fileCount.toLocaleString()}${truncated ? '+' : ''} · Folders: ${dirCount.toLocaleString()} · Total size: ${formatBytes(totalBytes)}`,
    '',
    '## File Types',
    ...extSummary.map(([ext, count]) => `- ${ext}: ${count}`),
    '',
    '## Largest Files',
    ...largest.slice(0, 10).map(f => `- ${f.rel} (${formatBytes(f.size)})`),
    '',
    '## Folder Tree (depth ' + maxDepth + ')',
    '```',
    ...treeLines,
    ...(treeLines.length >= 180 ? ['... (tree preview truncated)'] : []),
    '```'
  ];
  return {output: lines.join('\n'), format: 'markdown', filename: 'folder-scan.md'};
}

function parseCsv(text) {
  const rows = [];
  let row = [], cell = '', inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') inQuotes = false;
      else cell += ch;
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cell); cell = '';
    } else if (ch === '\r') {
      continue;
    } else if (ch === '\n') {
      row.push(cell); rows.push(row); row = []; cell = '';
    } else {
      cell += ch;
    }
  }
  if (cell.length || row.length) { row.push(cell); rows.push(row); }
  return rows.filter(r => r.some(c => c.trim() !== ''));
}

function csvEscape(v) {
  const s = v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
  return /[",\r\n]/.test(s) ? '"' + s.replaceAll('"', '""') + '"' : s;
}

function mdEscape(v) {
  const s = v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
  return s.replaceAll('|', '\\|').replace(/\r?\n/g, ' ');
}

function runDataConverter(inputs) {
  const mode = String(inputs.mode || 'json-pretty');
  const raw = String(inputs.input || '').trim();
  if (!raw) throw Error('Paste JSON or CSV input first.');

  if (mode === 'json-pretty') {
    const parsed = JSON.parse(raw);
    return {output: JSON.stringify(parsed, null, 2), format: 'json', filename: 'formatted.json'};
  }
  if (mode === 'json-to-csv' || mode === 'json-to-md') {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed) || !parsed.length) throw Error('Provide a non-empty JSON array of objects.');
    const cols = [...new Set(parsed.flatMap(item => item && typeof item === 'object' ? Object.keys(item) : ['value']))];
    if (mode === 'json-to-csv') {
      const lines = [cols.map(csvEscape).join(',')];
      for (const item of parsed) {
        lines.push(cols.map(c => csvEscape(item && typeof item === 'object' ? item[c] : item)).join(','));
      }
      return {output: lines.join('\n'), format: 'text', filename: 'converted.csv'};
    }
    const lines = [
      '| ' + cols.map(mdEscape).join(' | ') + ' |',
      '| ' + cols.map(() => '---').join(' | ') + ' |',
      ...parsed.map(item => '| ' + cols.map(c => mdEscape(item && typeof item === 'object' ? item[c] : item)).join(' | ') + ' |')
    ];
    return {output: lines.join('\n'), format: 'markdown', filename: 'table.md'};
  }
  if (mode === 'csv-to-json' || mode === 'csv-to-md') {
    const rows = parseCsv(raw);
    if (rows.length < 2) throw Error('CSV needs at least a header row and one data row.');
    const headers = rows[0].map((h, i) => h.trim() || 'col' + (i + 1));
    if (mode === 'csv-to-json') {
      const objs = rows.slice(1).map(r => Object.fromEntries(headers.map((h, i) => [h, r[i] ?? ''])));
      return {output: JSON.stringify(objs, null, 2), format: 'json', filename: 'converted.json'};
    }
    const lines = [
      '| ' + headers.map(mdEscape).join(' | ') + ' |',
      '| ' + headers.map(() => '---').join(' | ') + ' |',
      ...rows.slice(1).map(r => '| ' + headers.map((_, i) => mdEscape(r[i] ?? '')).join(' | ') + ' |')
    ];
    return {output: lines.join('\n'), format: 'markdown', filename: 'table.md'};
  }
  throw Error('Unknown conversion mode.');
}

function runTextDiff(inputs) {
  const aText = String(inputs.original ?? '');
  const bText = String(inputs.revised ?? '');
  const aLines = aText ? aText.split(/\r?\n/) : [];
  const bLines = bText ? bText.split(/\r?\n/) : [];
  const words = s => (s.trim() ? s.trim().split(/\s+/).length : 0);
  const estTokens = s => Math.ceil(s.length / 4);

  // Simple LCS diff capped for responsiveness.
  const maxLines = 400;
  const aSlice = aLines.slice(0, maxLines);
  const bSlice = bLines.slice(0, maxLines);
  const m = aSlice.length, n = bSlice.length;
  const dp = Array.from({length: m + 1}, () => new Int32Array(n + 1));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      dp[i][j] = aSlice[i] === bSlice[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const diff = [];
  let i = 0, j = 0, added = 0, removed = 0, same = 0;
  while (i < m && j < n) {
    if (aSlice[i] === bSlice[j]) { diff.push('  ' + aSlice[i]); same++; i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) { diff.push('- ' + aSlice[i]); removed++; i++; }
    else { diff.push('+ ' + bSlice[j]); added++; j++; }
  }
  while (i < m) { diff.push('- ' + aSlice[i++]); removed++; }
  while (j < n) { diff.push('+ ' + bSlice[j++]); added++; }

  const out = [
    '# Text Diff & Metrics',
    `- Original: ${words(aText).toLocaleString()} words · ${aLines.length} lines · ~${estTokens(aText).toLocaleString()} tokens`,
    `- Revised:  ${words(bText).toLocaleString()} words · ${bLines.length} lines · ~${estTokens(bText).toLocaleString()} tokens`,
    `- Changes:  +${added} added, -${removed} removed, ${same} unchanged`,
    '',
    '```diff',
    ...(diff.length ? diff : ['(Both texts are empty)']),
    ...(aLines.length > maxLines || bLines.length > maxLines ? ['... (diff capped at 400 lines per side)'] : []),
    '```'
  ];
  return {output: out.join('\n'), format: 'markdown', filename: 'text-diff.md'};
}

async function runChatDigest(inputs) {
  const filter = String(inputs.filter || '').trim().toLowerCase();
  const maxChats = Math.min(50, Math.max(1, Number(inputs.maxChats) || 15));
  let folders;
  try {
    folders = await snapshotFoldersAsync();
  } catch (err) {
    throw Error('Could not read workspace chats: ' + (err.message || err.code));
  }
  const lines = ['# Brain Bot Workspace Digest', 'Exported: ' + new Date().toLocaleString(), ''];
  let included = 0;
  for (const folder of folders) {
    const folderMatches = !filter || folder.name.toLowerCase().includes(filter);
    for (const chat of folder.chats) {
      if (included >= maxChats) break;
      if (!folderMatches && !chat.title.toLowerCase().includes(filter)) continue;
      included++;
      lines.push(`## ${chat.title} (${folder.name})`);
      for (const turn of chat.turns) {
        lines.push(`**Prompt:** ${turn.question}`);
        for (const reply of turn.replies || []) {
          if (reply.error) continue;
          const snippet = reply.text.length > 1500 ? reply.text.slice(0, 1500) + '\n…(truncated)' : reply.text;
          lines.push(`\n*${reply.label}:*\n${snippet}\n`);
        }
      }
      lines.push('---', '');
    }
  }
  if (!included) lines.push('No saved chats matched your filter.');
  return {output: lines.join('\n'), format: 'markdown', filename: 'brain-bot-chat-digest.md'};
}

function runCustomTemplate(plugin, inputs) {
  const output = String(plugin.template || '').replace(/\{\{\s*([a-zA-Z0-9_-]+)\s*\}\}/g, (_, key) => {
    const val = inputs[key];
    return val === undefined || val === null ? '' : String(val);
  });
  return {
    output,
    format: 'markdown',
    filename: plugin.id + '-output.md',
    suggestedPreset: plugin.recommendedPreset || 'chat'
  };
}

export async function runPlugin(id, inputs = {}) {
  if (typeof id !== 'string' || !ID_RE.test(id)) throw Error('Invalid plugin ID.');
  const installed = await readInstalledMap();
  const record = installed.get(id);
  if (!record) throw Error('Download and install this plugin before running it.');
  const safeInputs = inputs && typeof inputs === 'object' ? inputs : {};
  const started = Date.now();
  let result;
  switch (id) {
    case 'sys-diagnostics': result = await runSysDiagnostics(safeInputs); break;
    case 'ollama-manager': result = await runOllamaManager(safeInputs); break;
    case 'prompt-studio': result = runPromptStudio(safeInputs); break;
    case 'folder-scanner': result = await runFolderScanner(safeInputs); break;
    case 'data-converter': result = runDataConverter(safeInputs); break;
    case 'text-diff': result = runTextDiff(safeInputs); break;
    case 'chat-digest': result = await runChatDigest(safeInputs); break;
    default:
      if (record.source === 'custom' && record.template) result = runCustomTemplate(record, safeInputs);
      else throw Error('This plugin does not have an executable runner.');
  }
  return {
    ok: true,
    id: record.id,
    name: record.name,
    durationMs: Date.now() - started,
    suggestedPreset: result.suggestedPreset || record.recommendedPreset || 'chat',
    ...result
  };
}

export async function handlePluginsApi(payload) {
  const action = payload?.action;
  switch (action) {
    case 'list': return listPlugins();
    case 'install': return installPlugin(payload.id);
    case 'uninstall': return uninstallPlugin(payload.id);
    case 'export': return exportPluginPackage(payload.id);
    case 'import': return importPluginPackage(payload.manifest);
    case 'run': return runPlugin(payload.id, payload.inputs);
    default: throw Error('Unknown plugin action.');
  }
}
