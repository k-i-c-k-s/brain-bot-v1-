const el = id => document.getElementById(id);

export function chatFiles({api, restore, setReady}) {
  let folder, chat, folders = [], chats = [], locked = true, pending = null;
  let rememberedFolder = null, rememberedChat = undefined;
  const folderListEl = el('folderList'), chatListEl = el('chatList'), findChatEl = el('findChat');
  const folderCountEl = el('folderCount'), chatCountEl = el('chatCount'), chatFilterHintEl = el('chatFilterHint');
  const fileNoticeEl = el('fileNotice'), exportChatEl = el('exportChat'), deleteChatEl = el('deleteChat');
  const folderPathEl = el('folderPath'), chatTitleEl = el('chatTitle'), retrySaveEl = el('retrySave');
  const linkFolderEl = el('linkFolder'), newBtnEl = el('new'), clearChatsEl = el('clearChats');

  function notice(text) { fileNoticeEl.textContent = text; }

  function renderFolders() {
    folderCountEl.textContent = String(folders.length);
    const frag = document.createDocumentFragment();
    const disabled = locked || !!pending;
    for (const f of folders) {
      const b = document.createElement('button');
      b.type = 'button'; b.textContent = f.name; b.title = f.path || f.name;
      b.dataset.folderId = f.id;
      if (f.id === folder?.id) b.setAttribute('aria-current', 'true');
      b.disabled = disabled;
      frag.append(b);
    }
    folderListEl.replaceChildren(frag);
  }

  function renderChats() {
    const term = findChatEl.value.trim().toLowerCase();
    const frag = document.createDocumentFragment();
    const disabled = locked || !!pending;
    let visible = 0;
    for (const c of chats) {
      if (term && !(c._lower || (c._lower = c.title.toLowerCase())).includes(term)) continue;
      const b = document.createElement('button');
      b.type = 'button'; b.textContent = c.title; b.title = c.title;
      b.dataset.chatId = c.id;
      if (c.id === chat) b.setAttribute('aria-current', 'true');
      b.disabled = disabled;
      frag.append(b);
      visible++;
    }
    chatListEl.replaceChildren(frag);
    chatFilterHintEl.textContent = visible ? '' : chats.length ? 'No matching chats.' : 'No saved chats yet.';
    chatCountEl.textContent = String(chats.length);
    findChatEl.hidden = !chats.length;
  }

  function syncControls() {
    const disabled = locked || !!pending;
    for (const b of folderListEl.children) {
      b.disabled = disabled;
      if (b.dataset.folderId === folder?.id) b.setAttribute('aria-current', 'true');
      else b.removeAttribute('aria-current');
    }
    for (const b of chatListEl.children) {
      b.disabled = disabled;
      if (b.dataset.chatId === chat) b.setAttribute('aria-current', 'true');
      else b.removeAttribute('aria-current');
    }
    linkFolderEl.disabled = disabled;
    newBtnEl.disabled = disabled;
    clearChatsEl.disabled = disabled;
    const currentChat = chats.find(c => c.id === chat);
    const hasChat = Boolean(currentChat);
    exportChatEl.disabled = disabled;
    exportChatEl.hidden = !hasChat;
    deleteChatEl.disabled = disabled;
    deleteChatEl.hidden = !hasChat;
    folderPathEl.textContent = folder ? 'Saving to ' + folder.path : '';
    chatTitleEl.textContent = currentChat?.title || 'New chat';
    retrySaveEl.hidden = !pending;
    retrySaveEl.disabled = locked;
    setReady(!locked && !pending && !!folder);
  }

  // Event delegation eliminates per-item closure allocation on folder & chat lists.
  folderListEl.onclick = e => {
    const btn = e.target.closest('button[data-folder-id]');
    if (!btn || btn.disabled) return;
    const target = folders.find(f => f.id === btn.dataset.folderId);
    if (target) task(async () => { await selectFolder(target); await remember(); });
  };
  chatListEl.onclick = e => {
    const btn = e.target.closest('button[data-chat-id]');
    if (!btn || btn.disabled) return;
    const id = btn.dataset.chatId;
    if (id) task(async () => { await selectChat(id); await remember(); });
  };
  findChatEl.oninput = renderChats;

  function lock(value) { locked = value; syncControls(); }
  async function task(fn) {
    if (locked) return;
    lock(true); notice('');
    try { await fn(); }
    catch (e) { notice(e.message); }
    finally { lock(false); }
  }
  function blank() {
    findChatEl.value = ''; chat = crypto.randomUUID(); restore([]); notice('');
    renderChats(); syncControls();
  }
  async function selectFolder(target) {
    const data = await api('workspace', {action:'list', folder:target.id});
    folder = target;
    chats = data.chats.map(c => ({...c, _lower: c.title.toLowerCase()}));
    blank();
    renderFolders();
  }
  async function selectChat(id) {
    const data = await api('workspace', {action:'load', folder:folder.id, chat:id});
    chat = id; restore(data.turns); notice('');
    syncControls();
  }
  async function load() {
    const data = await api('workspace', {action:'folders'});
    folders = data.folders;
    const target = folders.find(f => f.id === data.selection?.folder) || folders[0];
    rememberedFolder = data.selection?.folder || null;
    rememberedChat = data.selection?.chat ?? null;
    try {
      await selectFolder(target);
      if (chats.some(c => c.id === data.selection?.chat)) await selectChat(data.selection.chat);
    } catch (e) {
      if (target.id === 'home') throw e;
      await selectFolder(folders[0]); notice('Could not reopen ' + target.name + '. ' + e.message);
    }
  }
  async function remember() {
    const nextChat = chats.some(c => c.id === chat) ? chat : null;
    if (folder.id === rememberedFolder && nextChat === rememberedChat) return;
    await api('workspace', {action:'select', folder:folder.id, chat:nextChat});
    rememberedFolder = folder.id;
    rememberedChat = nextChat;
  }

  clearChatsEl.onclick = () => task(async () => {
    const status = el('clearStatus');
    status.textContent = 'Checking saved chats…';
    try {
      const {count, stamp, hasData} = await api('workspace', {action:'inspect-clear'});
      if (!hasData) { status.textContent = 'There are no saved chats to clear.'; return; }
      const label = count === 1 ? '1 saved chat' : count + ' saved chats';
      if (!window.confirm('Permanently clear ' + label + ' and saved chat remnants from this workspace and its linked folders? An enabled auto backup will update too.')) {
        status.textContent = 'Cancelled.'; return;
      }
      const {cleared} = await api('workspace', {action:'clear-chats', stamp});
      await load();
      status.textContent = cleared === 1 ? 'Cleared 1 chat.' : 'Cleared ' + cleared + ' chats.';
    } catch (error) {
      status.textContent = error.message;
      try { await load(); } catch {}
    }
  });

  deleteChatEl.onclick = () => task(async () => {
    const current = chats.find(c => c.id === chat);
    if (!current || !window.confirm('Delete “' + current.title + '” and all its messages?')) return;
    await api('workspace', {action:'delete', folder:folder.id, chat});
    if (rememberedFolder === folder.id && rememberedChat === chat) rememberedChat = null;
    chats = chats.filter(c => c.id !== chat);
    blank(); notice('Chat deleted.');
  });

  newBtnEl.onclick = () => task(async () => { blank(); await remember(); });
  linkFolderEl.onclick = () => task(async () => {
    notice('Choose a save folder in the system window.');
    const {folder:next} = await api('workspace', {action:'link'});
    if (!next) { notice(''); return; }
    folders = (await api('workspace', {action:'folders'})).folders;
    await selectFolder(next); await remember();
  });

  async function persist(record) {
    pending = record; syncControls();
    try {
      const saved = await api('workspace', {action:'save', folder:folder.id, chat, turn:record});
      if (saved.chat) {
        const entry = {...saved.chat, _lower: saved.chat.title.toLowerCase()};
        const existingIdx = chats.findIndex(c => c.id === entry.id);
        if (existingIdx > 0) {
          chats.splice(existingIdx, 1);
          chats.unshift(entry);
          renderChats();
        } else if (existingIdx === 0) {
          chats[0] = entry;
        } else {
          chats.unshift(entry);
          renderChats();
        }
      } else {
        chats = (await api('workspace', {action:'list', folder:folder.id})).chats.map(c => ({...c, _lower: c.title.toLowerCase()}));
        renderChats();
      }
      await remember(); pending = null; notice('');
    } catch (e) { notice('Chat save failed. ' + e.message); throw e; }
    finally { syncControls(); }
  }

  retrySaveEl.onclick = () => task(() => persist(pending));
  async function exportFile(turn, reply) {
    if (locked || pending) return;
    await task(async () => {
      const saved = await api('workspace', {action:'export', folder:folder.id, chat, turn, reply});
      notice('Saved to ' + saved.path);
    });
  }
  exportChatEl.onclick = () => exportFile();
  async function init() {
    try { await load(); }
    catch (e) { notice('Could not open chat folders. ' + e.message + ' Refresh to retry.'); }
    finally { lock(false); }
  }
  return {init, lock, persist, exportFile, canSend: () => !locked && !pending && !!folder};
}
