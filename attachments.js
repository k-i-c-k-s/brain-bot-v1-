import {maxFiles,maxCharacters} from './attachment-data.mjs';

const textExtensions = new Set(['txt','md','csv','tsv','json','log','yaml','yml','xml','html','css','js','ts','py']);
const tooLong = () => new Error('Choose a smaller excerpt. One message can include up to 64,000 characters of file text.');
const maxBytes = 12 * 1024 * 1024;

let pdfjsPromise = null, jszipPromise = null;
function loadPdfjs() {
  if (!pdfjsPromise) {
    pdfjsPromise = import('./pdf.min.mjs').then(mod => {
      mod.GlobalWorkerOptions.workerSrc = '/pdf.worker.min.mjs';
      return mod;
    });
  }
  return pdfjsPromise;
}
function loadJSZip() {
  if (!jszipPromise) jszipPromise = import('./jszip.min.js').then(() => globalThis.JSZip);
  return jszipPromise;
}

async function pdfText(bytes) {
  const pdfjs = await loadPdfjs();
  const task = pdfjs.getDocument({data:bytes, isEvalSupported:false, useSystemFonts:true, useWasm:false});
  const chunks = [];
  let totalLen = 0;
  try {
    const pdf = await task.promise;
    for (let i = 1; i <= pdf.numPages; i++) {
      const page = await pdf.getPage(i);
      const content = await page.getTextContent();
      const parts = [];
      for (const item of content.items) {
        if (item.str) parts.push(item.str, item.hasEOL ? '\n' : ' ');
      }
      const body = parts.join('').trim();
      page.cleanup();
      if (body) {
        const block = '[Page ' + i + ']\n' + body + '\n\n';
        chunks.push(block);
        totalLen += block.length;
        if (totalLen > maxCharacters) throw tooLong();
      }
    }
    const result = chunks.join('').trim();
    if (!result) throw Error('This PDF has no readable text. Use a searchable PDF or paste the text.');
    return result;
  } catch (error) {
    if (error.name === 'PasswordException') throw Error('Choose an unlocked copy of this PDF.');
    throw error;
  } finally { await task.destroy(); }
}

async function officeText(bytes, ext) {
  const JSZip = await loadJSZip();
  const zip = await JSZip.loadAsync(bytes);
  const parts = ext === 'docx' ? ['word/document.xml'] : Object.keys(zip.files)
    .filter(name => /^ppt\/slides\/slide\d+\.xml$/.test(name))
    .sort((a, b) => Number(a.match(/(\d+)\.xml$/)[1]) - Number(b.match(/(\d+)\.xml$/)[1]));
  if (!parts.length) throw Error('No slides were found in this presentation.');
  const chunks = [];
  let totalLen = 0, expanded = 0;
  const parser = new DOMParser();
  for (const [i, name] of parts.entries()) {
    const entry = zip.file(name);
    if (!entry) throw Error('This Office file is missing its document text.');
    const xml = await new Promise((resolve, reject) => {
      const decoder = new TextDecoder();
      const xmlParts = [];
      const stream = entry.internalStream('uint8array').on('data', chunk => {
        expanded += chunk.length;
        if (expanded > 24 * 1024 * 1024) { stream.pause(); reject(Error('The expanded document is too large. Choose a shorter excerpt.')); return; }
        xmlParts.push(decoder.decode(chunk, {stream:true}));
      }).on('end', () => { xmlParts.push(decoder.decode()); resolve(xmlParts.join('')); }).on('error', reject);
      stream.resume();
    });
    const doc = parser.parseFromString(xml, 'application/xml');
    if (doc.getElementsByTagName('parsererror').length) throw Error('The document XML could not be read.');
    const lines = [];
    // Single TreeWalker pass avoids allocating a live HTMLCollection per paragraph.
    for (const p of doc.getElementsByTagNameNS('*', 'p')) {
      const lineParts = [];
      const walker = doc.createTreeWalker(p, NodeFilter.SHOW_ELEMENT);
      let node;
      while ((node = walker.nextNode())) {
        const tag = node.localName;
        if (tag === 't') lineParts.push(node.textContent);
        else if (tag === 'tab') lineParts.push('\t');
        else if (tag === 'br') lineParts.push('\n');
      }
      const line = lineParts.join('');
      if (line.trim()) lines.push(line);
    }
    if (lines.length) {
      const block = (ext === 'pptx' ? '[Slide ' + (i + 1) + ']\n' : '') + lines.join('\n') + '\n\n';
      chunks.push(block);
      totalLen += block.length;
      if (totalLen > maxCharacters) throw tooLong();
    }
  }
  return chunks.join('').trim();
}

export async function readAttachment(file) {
  const ext = file.name.toLowerCase().split('.').pop();
  if (!textExtensions.has(ext) && !['docx','pptx','pdf'].includes(ext))
    throw Error('Choose a Word document (.docx), PowerPoint (.pptx), searchable PDF or text file.');
  if (file.size > maxBytes) throw Error('Choose a file under 12 MB.');
  const bytes = new Uint8Array(await file.arrayBuffer());
  let text;
  if (ext === 'pdf') text = await pdfText(bytes);
  else if (ext === 'pptx' || ext === 'docx') text = await officeText(bytes, ext);
  else {
    const encoding = bytes[0] === 255 && bytes[1] === 254 ? 'utf-16le' : bytes[0] === 254 && bytes[1] === 255 ? 'utf-16be' : 'utf-8';
    try { text = new TextDecoder(encoding, {fatal:true}).decode(bytes).trim(); }
    catch { throw Error('Save this text file as UTF-8 and try again.'); }
    if (text.includes('\u0000')) throw Error('This file contains binary data. Choose a text document.');
  }
  if (!text) throw Error('No readable text was found.');
  if (text.length > maxCharacters) throw tooLong();
  return {name:file.name, text};
}

export function attachmentPicker() {
  const input = document.getElementById('attachmentInput'), button = document.getElementById('attach');
  const list = document.getElementById('attachmentList'), status = document.getElementById('attachmentStatus');
  let items = [], generation = 0, reading = false, locked = false;
  function paint() {
    button.disabled = locked || reading;
    const frag = document.createDocumentFragment();
    for (const item of items) {
      const row = document.createElement('div'), name = document.createElement('span'), remove = document.createElement('button');
      name.textContent = item.name; remove.type = 'button'; remove.textContent = '×'; remove.disabled = locked || reading;
      remove.setAttribute('aria-label', 'Remove ' + item.name);
      remove.onclick = () => { items = items.filter(file => file !== item); status.textContent = ''; paint(); };
      row.append(name, remove); frag.append(row);
    }
    list.replaceChildren(frag);
  }
  button.onclick = () => input.click();
  input.onchange = async () => {
    const files = [...input.files]; input.value = '';
    if (locked || reading || !files.length) return;
    const current = generation, added = []; reading = true; paint();
    try {
      if (items.length + files.length > maxFiles) throw Error('Attach up to five files at a time.');
      for (const file of files) {
        status.textContent = 'Reading ' + file.name + '…';
        try { added.push(await readAttachment(file)); } catch (error) { throw Error(file.name + ' — ' + error.message); }
        if (current !== generation) return;
      }
      const next = [...items, ...added];
      if (next.reduce((n, file) => n + file.text.length, 0) > maxCharacters) throw tooLong();
      items = next; status.textContent = 'Ready. File text goes to the agents handling your messages until you remove it.';
    } catch (error) { if (current === generation) status.textContent = error.message; }
    finally { if (current === generation) { reading = false; paint(); } }
  };
  return {
    get files() { return items.slice(); }, get reading() { return reading; },
    lock(value) { locked = value; paint(); },
    restore(files) { generation++; reading = false; items = files || []; status.textContent = items.length ? 'Attached for follow-up messages.' : ''; paint(); }
  };
}
