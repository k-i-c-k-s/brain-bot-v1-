// Build replies store source inline, so reopened chats and backups can recreate the downloads.
function labelPath(line) {
  const label = line.trim().replace(/^#{1,6}\s+/, '').replace(/^(?:\*\*|__)(.*)(?:\*\*|__)$/, '$1').trim();
  const explicit = label.match(/^file(?:name)?\s*:\s*(.+)$/i);
  const name = (explicit ? explicit[1] : label).trim().replace(/^`([^`]+)`$/, '$1');
  if (explicit) return name;
  return /^(?:[\w.@+-]+\/)*[\w.@+-]+\.[\w+-]+$/.test(name) ||
    /^(?:Makefile|Dockerfile|LICENSE|README)$/.test(name) ? name : null;
}

function portablePath(name) {
  return name.length <= 240 && name.split('/').every(part =>
    part && part !== '.' && part !== '..' && !/[. ]$/.test(part) &&
    !/[<>:"\\|?*\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(part) &&
    !/^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?:\.|$)/i.test(part));
}

const closeFenceRe = /^ {0,3}(`{3,}|~{3,})[ \t]*$/;
const openFenceRe = /^ {0,3}(`{3,}|~{3,})([^\r\n]*)$/;
let jszipPromise = null;

export function projectFiles(text) {
  const files = [], paths = new Set(), directories = new Set();
  let previous = '', block = null;
  function add(path, source) {
    if (!portablePath(path)) throw Error('The reply contains an invalid project path: ' + path);
    const key = path.normalize('NFC').toLowerCase();
    if (paths.has(key) || directories.has(key)) throw Error('Conflicting project paths: ' + path);
    let parent = '';
    const parts = key.split('/');
    for (let i = 0; i < parts.length - 1; i++) {
      parent = parent ? parent + '/' + parts[i] : parts[i];
      if (paths.has(parent)) throw Error('Conflicting project paths: ' + path);
      directories.add(parent);
    }
    paths.add(key); files.push({path, source});
  }

  // Fast indexOf line scanner avoids allocating tens of thousands of RegExp match arrays on long replies.
  const len = text.length;
  let pos = 0;
  while (pos < len) {
    const nl = text.indexOf('\n', pos);
    const lineEnd = nl === -1 ? len : nl;
    const nextPos = nl === -1 ? len : nl + 1;
    const stripEnd = lineEnd > pos && text.charCodeAt(lineEnd - 1) === 13 ? lineEnd - 1 : lineEnd;
    const line = text.slice(pos, stripEnd);

    if (block) {
      const close = closeFenceRe.exec(line);
      if (close && close[1][0] === block.fence[0] && close[1].length >= block.fence.length) {
        const source = text.slice(block.start, pos);
        if (block.path) add(block.path, source);
        else if (/^html$/i.test(block.language) && /^\s*(?:<!doctype html\b|<html\b)/i.test(source) && /<\/html>\s*$/i.test(source)) add('index.html', source);
        block = null; previous = '';
      }
      pos = nextPos;
      continue;
    }

    const opening = openFenceRe.exec(line);
    if (opening) {
      block = {fence:opening[1], language:opening[2].trim(), path:labelPath(previous), start:nextPos};
    } else if (line.trim()) {
      previous = line;
    }
    pos = nextPos;
  }
  if (block?.path) throw Error('The reply ended before the file was complete: ' + block.path);
  return files;
}

function download(name, blob) {
  const url = URL.createObjectURL(blob), link = document.createElement('a');
  link.href = url; link.download = name; document.body.append(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

function projectName(files) {
  const manifest = files.find(file => file.path === 'package.json');
  let name;
  if (manifest) { try { name = JSON.parse(manifest.source).name; } catch {} }
  if (!name) {
    const cargo = files.find(file => file.path === 'Cargo.toml');
    name = cargo?.source.match(/^\s*name\s*=\s*"([^"]+)"/m)?.[1];
  }
  return (typeof name === 'string' && name.replace(/[^a-z0-9_-]+/gi, '-').replace(/^-+|-+$/g, '').slice(0, 70)) || 'brain-bot-project';
}

export function showProjectFiles(host, body, text) {
  // Fast exit when reply cannot contain a fenced code block.
  if (!text.includes('```') && !text.includes('~~~')) return;
  let files;
  const box = document.createElement('div'); box.className = 'projectFiles';
  try { files = projectFiles(text); }
  catch (error) { box.textContent = 'Project download unavailable. ' + error.message; host.insertBefore(box, body); return; }
  if (!files.length) return;
  const zipButton = document.createElement('button'), list = document.createElement('details'), summary = document.createElement('summary');
  const status = document.createElement('small'); status.setAttribute('role', 'status');
  zipButton.type = 'button'; zipButton.textContent = 'Download project ZIP';
  zipButton.onclick = async () => {
    zipButton.disabled = true; status.textContent = 'Preparing ZIP…';
    try {
      if (!jszipPromise) jszipPromise = import('./jszip.min.js').then(() => globalThis.JSZip);
      const JSZip = await jszipPromise;
      const zip = new JSZip();
      for (const file of files) zip.file(file.path, file.source);
      const blob = await zip.generateAsync({type:'blob', compression:'DEFLATE'});
      download(projectName(files) + '.zip', blob); status.textContent = '';
    } catch { status.textContent = 'Could not create the ZIP. Download the individual files below.'; }
    finally { zipButton.disabled = false; }
  };
  summary.textContent = files.length + (files.length === 1 ? ' file' : ' files');
  const frag = document.createDocumentFragment();
  frag.append(summary);
  for (const file of files) {
    const button = document.createElement('button');
    button.type = 'button'; button.textContent = file.path; button.title = 'Download ' + file.path;
    button.onclick = () => download(file.path.split('/').pop(), new Blob([file.source], {type:'application/octet-stream'}));
    frag.append(button);
  }
  list.append(frag);
  box.append(zipButton, list, status); host.insertBefore(box, body);
}
