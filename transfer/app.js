(() => {
  'use strict';

  const CHUNK = 32 * 1024;
  const WINDOW = 512 * 1024;
  const MAX_BATCH = 2 * 1024 ** 3;
  const MAX_MEMORY = 256 * 1024 ** 2;
  const MAX_FILES = 100;
  const ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  const PROTOCOL = 'ruanyi-transfer-1';
  const $ = (id) => document.getElementById(id);
  const views = { idle: '未连接', waiting: '等待对方', connecting: '连接中', connected: '已连接' };
  const encoder = new TextEncoder();

  let peer = null;
  let connection = null;
  let state = 'idle';
  let connectionTimer;
  let queue = [];
  let upload = null;
  let download = null;
  let downloads = [];

  function byteLabel(bytes) {
    const units = ['B', 'KiB', 'MiB', 'GiB'];
    const tier = bytes ? Math.min(3, Math.floor(Math.log(bytes) / Math.log(1024))) : 0;
    return `${(bytes / 1024 ** tier).toLocaleString('zh-CN', { maximumFractionDigits: 2 })} ${units[tier]}`;
  }

  function notice(id, text = '', tone = '') {
    const node = $(id);
    node.textContent = text;
    node.dataset.tone = tone;
    node.hidden = !text;
  }

  function setView(next) {
    state = next;
    for (const view of Object.keys(views)) $(`${view}-view`).hidden = next !== view;
    $('connection-state').dataset.state = next;
    $('status-text').textContent = views[next];
    renderQueue();
  }

  function makeCode() {
    return Array.from(crypto.getRandomValues(new Uint8Array(16)), (n) => ALPHABET[n % 32]).join('');
  }

  function parseCode(text) {
    const input = text.trim();
    let code = input;
    try { code = new URL(input).hash.slice(1); } catch { /* Input can also be a plain code. */ }
    code = code.toUpperCase().replace(/[\s·-]/g, '');
    return code.length === 16 && [...code].every((char) => ALPHABET.includes(char)) ? code : '';
  }

  function shareUrl(code) {
    const url = new URL(location.href);
    url.search = '';
    url.hash = code.match(/.{4}/g).join('-');
    return url.href;
  }

  function closeLink(message = '') {
    clearTimeout(connectionTimer);
    const old = peer;
    peer = null;
    connection = null;
    if (upload) stopUpload(upload, '连接已断开，发送未完成。');
    if (download) stopDownload(download, '连接已断开，接收未完成。');
    old?.destroy();
    $('share-link').hidden = true;
    setView('idle');
    notice('notice', message);
  }

  function armConnectionTimeout() {
    clearTimeout(connectionTimer);
    connectionTimer = setTimeout(() => closeLink('连接超时。确认两边页面都已打开，然后重试。'), 25000);
  }

  function startPairing(host, code) {
    if (!window.Peer || !crypto.getRandomValues) {
      notice('notice', '无法启动连接。请用 HTTPS 地址和较新版本的浏览器打开页面。');
      return;
    }
    notice('notice');
    setView('connecting');
    armConnectionTimeout();
    const id = `ruanyi-flight-v1-${code.toLowerCase()}`;
    const current = host ? new Peer(id, { secure: true }) : new Peer({ secure: true });
    peer = current;
    current.on('open', () => {
      if (peer !== current) return;
      if (host) {
        if (connection) return;
        clearTimeout(connectionTimer);
        $('my-code').textContent = code.match(/.{4}/g).join(' · ');
        $('share-link').value = shareUrl(code);
        setView('waiting');
      } else {
        attach(current.connect(id, { reliable: true, serialization: 'raw', label: PROTOCOL }));
      }
    });
    current.on('connection', (candidate) => {
      if (peer !== current || !host || connection || candidate.label !== PROTOCOL || candidate.serialization !== 'raw') {
        candidate.close();
        return;
      }
      notice('notice');
      setView('connecting');
      armConnectionTimeout();
      attach(candidate);
    });
    current.on('error', (error) => {
      if (peer !== current) return;
      if (connection?.open && ['network', 'disconnected', 'socket-error', 'socket-closed'].includes(error.type)) return;
      const message = error.type === 'peer-unavailable'
        ? '找不到对方。请确认配对码正确，并让生成链接的设备保持页面打开。'
        : '暂时无法建立连接。请检查网络，然后重新配对。';
      closeLink(message);
    });
    current.on('disconnected', () => {
      if (peer === current && !connection?.open) closeLink('配对服务连接已断开，请重试。');
    });
  }

  function attach(candidate) {
    if (!candidate) return closeLink('无法开始配对，请重试。');
    connection = candidate;
    let incomingMessages = Promise.resolve();
    candidate.on('open', () => {
      if (connection !== candidate) return;
      clearTimeout(connectionTimer);
      setView('connected');
      notice('notice');
      notice('file-notice');
      if (location.hash) history.replaceState(null, '', `${location.pathname}${location.search}`);
    });
    candidate.on('data', (data) => {
      if (connection !== candidate) return;
      incomingMessages = incomingMessages.then(async () => {
        if (connection !== candidate) return;
        try { await receiveMessage(data); } catch {
          if (connection === candidate) closeLink('传输协议出错，请重新配对并重试。');
        }
      });
    });
    candidate.on('close', () => {
      if (connection === candidate) closeLink('对方已断开连接。');
    });
    candidate.on('error', () => {
      if (connection === candidate) closeLink('连接已中断，请重新配对。');
    });
  }

  function control(type, id, fields = {}) {
    const channel = connection?.dataChannel;
    if (channel?.readyState !== 'open') throw new Error('Connection closed');
    const message = JSON.stringify({ type, id, ...fields });
    channel.send(`.${message}`);
  }

  function fileRow(file, action = null) {
    const li = document.createElement('li');
    const name = document.createElement('span');
    const size = document.createElement('span');
    name.className = 'filename';
    name.textContent = file.name;
    size.className = 'file-size';
    size.textContent = byteLabel(file.size);
    li.append(name, size);
    if (action) li.append(action);
    return li;
  }

  function renderQueue() {
    $('queue').hidden = !queue.length;
    $('choose').disabled = !!upload;
    $('send').disabled = state !== 'connected' || !queue.length || !!upload;
    $('queue-summary').textContent = `${queue.length} 个文件 · ${byteLabel(queue.reduce((sum, file) => sum + file.size, 0))}`;
    $('file-list').replaceChildren(...queue.map((file, index) => {
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'remove';
      remove.textContent = '×';
      remove.setAttribute('aria-label', `移除 ${file.name}`);
      remove.disabled = !!upload;
      remove.onclick = () => { queue.splice(index, 1); renderQueue(); };
      return fileRow(file, remove);
    }));
  }

  function addFiles(list) {
    if (upload) return;
    const added = Array.from(list);
    if (!added.length) return;
    const combined = [...queue, ...added];
    if (combined.length > MAX_FILES || combined.reduce((sum, file) => sum + file.size, 0) > MAX_BATCH) {
      notice('file-notice', '每批最多 100 个文件，总大小不得超过 2 GiB。请分批发送。');
      return;
    }
    if (added.some((file) => !isValidName(file.name))) {
      notice('file-notice', '有文件的名称无法用于保存。请重命名后重试。');
      return;
    }
    queue = combined;
    renderQueue();
    notice('file-notice', state === 'connected' ? '' : '文件已选好，配对后即可发送。', 'success');
  }

  function isValidName(name) {
    return typeof name === 'string' && name.length > 0 && encoder.encode(name).length <= 255
      && !/[\u0000-\u001f/\\<>:"|?*]/.test(name) && !/[ .]$/.test(name)
      && !/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(name);
  }

  function makeId() {
    return crypto.getRandomValues(new Uint32Array(1))[0];
  }

  function progress(prefix, node, moved, total, index, count) {
    const percent = total ? Math.min(100, Math.floor(moved * 100 / total)) : 0;
    $(`${node}-text`).textContent = `${prefix} ${Math.min(index + 1, count)}/${count} · ${byteLabel(moved)} / ${byteLabel(total)} · ${percent}%`;
  }

  function waitFor(job, type, timeout) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        job.wait = null;
        reject(new Error('timeout'));
      }, timeout);
      job.wait = {
        type,
        finish(accepted) {
          clearTimeout(timer);
          job.wait = null;
          if (accepted) resolve();
          else reject(new Error('cancelled'));
        },
      };
    });
  }

  function stopUpload(job, text, success = false) {
    if (upload !== job) return;
    upload = null;
    job.wait?.finish(false);
    $('abort-send').hidden = true;
    $('outgoing-text').textContent = text;
    if (success) {
      $('send-progress').value = 100;
      queue = [];
    }
    renderQueue();
  }

  async function startUpload() {
    if (upload || !connection?.open || !queue.length) return;
    const files = queue.slice();
    const metadata = files.map(({ name, size }) => ({ name, size }));
    const total = files.reduce((sum, file) => sum + file.size, 0);
    // Use a different ID if simultaneous offers ever choose the same value.
    let id = makeId();
    while (id === download?.id) id = makeId();
    const job = { id, wait: null };
    upload = job;
    renderQueue();
    notice('file-notice');
    $('outgoing').hidden = false;
    $('abort-send').hidden = false;
    $('send-progress').value = 0;
    $('outgoing-text').textContent = '等待对方确认接收…';
    try {
      control('offer', id, { files: metadata });
      await waitFor(job, 'accept', 180000);
      let moved = 0;
      for (const [index, file] of files.entries()) {
        if (upload !== job) return;
        progress('正在发送', 'outgoing', moved, total, index, files.length);
        for (let windowStart = 0; windowStart < file.size; windowStart += WINDOW) {
          const end = Math.min(file.size, windowStart + WINDOW);
          for (let offset = windowStart; offset < end; offset += CHUNK) {
            const part = new Uint8Array(await file.slice(offset, Math.min(end, offset + CHUNK)).arrayBuffer());
            if (upload !== job) return;
            const frame = new Uint8Array(4 + part.byteLength);
            new DataView(frame.buffer).setUint32(0, id);
            frame.set(part, 4);
            connection.dataChannel.send(frame);
          }
          await waitFor(job, 'ack', 45000);
          moved += end - windowStart;
          progress('正在发送', 'outgoing', moved, total, index, files.length);
          $('send-progress').value = 100 * moved / total;
        }
        if (upload !== job) return;
        control('end-file', id);
        await waitFor(job, 'file-ok', 45000);
      }
      stopUpload(job, `已送达对方 · ${files.length} 个文件`, true);
    } catch (error) {
      if (upload !== job) return;
      try { control('abort-send', id); } catch { /* The connection can already be closed. */ }
      const reason = error.message === 'timeout' ? '等待对方响应超时，请重试。' : '发送中断，请重试。';
      stopUpload(job, reason);
    }
  }

  function setOffer(id, files) {
    const total = Array.isArray(files) ? files.reduce((sum, file) => sum + (file?.size ?? NaN), 0) : NaN;
    if (download || upload?.id === id || !Number.isSafeInteger(total) || total > MAX_BATCH || files.length > MAX_FILES
        || !files.length || files.some((f) => !isValidName(f?.name) || !Number.isSafeInteger(f.size) || f.size < 0)) {
      control('reject', id);
      return;
    }
    download = { id, files, total, index: 0, offset: 0, moved: 0, batch: 0, chunks: [], writer: null, mode: null, selecting: false };
    $('incoming').hidden = false;
    $('incoming-text').textContent = `对方发送了 ${files.length} 个文件，共 ${byteLabel(total)}。`;
    $('incoming-list').replaceChildren(...files.map((file) => fileRow(file)));
    $('incoming-list').hidden = false;
    $('incoming-actions').hidden = false;
    $('reject').hidden = false;
    $('reject').textContent = '拒绝';
    $('save-disk').hidden = files.length === 1 ? !window.showSaveFilePicker : !window.showDirectoryPicker;
    $('save-disk').disabled = false;
    const memoryFull = total + downloads.reduce((sum, file) => sum + file.size, 0) > MAX_MEMORY;
    $('save-memory').disabled = memoryFull;
    if (memoryFull) $('incoming-text').textContent += ' 网页下载的可用空间不足，请选择保存位置，或清空已有下载后重试。';
    $('receive-progress').hidden = true;
  }

  async function acceptOffer(mode) {
    const job = download;
    if (!job || job.mode || job.selecting) return;
    job.selecting = true;
    $('save-disk').disabled = true;
    const memoryDisabled = $('save-memory').disabled;
    $('save-memory').disabled = true;
    try {
      if (mode === 'disk') {
        if (job.files.length === 1) {
          job.handle = await window.showSaveFilePicker({ suggestedName: job.files[0].name });
        } else {
          const dir = await window.showDirectoryPicker({ mode: 'readwrite' });
          if (download !== job) return;
          const name = `飞递-${new Date().toISOString().slice(0, 10)}-${crypto.randomUUID().slice(0, 8)}`;
          job.directory = await dir.getDirectoryHandle(name, { create: true });
          job.usedNames = new Set();
        }
      }
      if (download !== job) return;
      job.mode = mode;
      control('accept', job.id);
      $('incoming-actions').hidden = true;
      $('incoming-list').hidden = true;
      $('receive-progress').hidden = false;
      $('receive-progress').value = 0;
      $('reject').textContent = '取消接收';
      progress('正在接收', 'incoming', 0, job.total, 0, job.files.length);
    } catch (error) {
      if (download === job) {
        if (job.mode) stopDownload(job, '无法开始接收，请重试。');
        else if (error.name !== 'AbortError') $('incoming-text').textContent = '无法使用所选位置，请重新选择。';
      }
    } finally {
      job.selecting = false;
      if (download === job && !job.mode) {
        $('save-disk').disabled = false;
        $('save-memory').disabled = memoryDisabled;
      }
    }
  }

  async function openWriter(job) {
    if (job.writer) return true;
    let handle = job.handle;
    if (job.directory) {
      const original = job.files[job.index].name;
      let name = original;
      let suffix = 2;
      while (job.usedNames.has(name.toLowerCase())) {
        const dot = original.lastIndexOf('.');
        const tag = ` (${suffix++})`;
        name = dot > 0 ? `${original.slice(0, dot)}${tag}${original.slice(dot)}` : `${original}${tag}`;
        if (encoder.encode(name).length > 255) name = `${crypto.randomUUID()}-${job.index + 1}`;
      }
      job.usedNames.add(name.toLowerCase());
      handle = await job.directory.getFileHandle(name, { create: true });
    }
    if (download !== job) return false;
    const writer = await handle.createWritable();
    if (download !== job) {
      await writer.abort();
      return false;
    }
    job.writer = writer;
    return true;
  }

  function refreshDownloads() {
    $('downloads').hidden = !downloads.length;
    $('download-list').replaceChildren(...downloads.map((file) => {
      const link = document.createElement('a');
      link.href = file.url;
      link.download = file.name;
      link.textContent = '下载';
      link.setAttribute('aria-label', `下载 ${file.name}`);
      return fileRow(file, link);
    }));
  }

  function stopDownload(job, text, success = false) {
    if (download !== job) return;
    download = null;
    if (job.writer) job.writer.abort().catch(() => {});
    job.chunks = [];
    $('reject').hidden = true;
    $('incoming-list').hidden = true;
    $('incoming-actions').hidden = true;
    $('incoming-text').textContent = text;
    if (success) $('receive-progress').value = 100;
  }

  async function saveChunk(job, chunk) {
    const file = job.files[job.index];
    if (!job.mode || !file || !chunk.length || chunk.length > CHUNK || job.offset + chunk.length > file.size
        || job.batch + chunk.length > WINDOW) throw new Error('Unexpected chunk');
    if (job.mode === 'disk') {
      if (!await openWriter(job)) return;
      await job.writer.write(chunk);
    } else {
      job.chunks.push(chunk);
    }
    if (download !== job) return;
    job.offset += chunk.length;
    job.moved += chunk.length;
    job.batch += chunk.length;
    if (job.batch === WINDOW || job.offset === file.size) {
      job.batch = 0;
      control('ack', job.id);
      progress('正在接收', 'incoming', job.moved, job.total, job.index, job.files.length);
      $('receive-progress').value = 100 * job.moved / job.total;
    }
  }

  async function finishFile(job) {
    const file = job.files[job.index];
    if (!job.mode || !file || job.offset !== file.size) throw new Error('Incorrect file length');
    if (job.mode === 'disk') {
      if (!await openWriter(job)) return;
      await job.writer.close();
      job.writer = null;
    } else {
      downloads.push({ ...file, url: URL.createObjectURL(new Blob(job.chunks, { type: 'application/octet-stream' })) });
      job.chunks = [];
      refreshDownloads();
    }
    if (download !== job) return;
    job.index++;
    job.offset = 0;
    control('file-ok', job.id);
    if (job.index === job.files.length) {
      const text = job.mode === 'disk' ? '已保存到所选位置' : '已接收，请在下方下载';
      stopDownload(job, `${text} · ${job.files.length} 个文件`, true);
    }
  }

  async function receiveMessage(data) {
    if (data instanceof ArrayBuffer) {
      if (data.byteLength < 5 || data.byteLength > CHUNK + 4) throw new Error('Invalid data message');
      const job = download;
      if (!job || job.id !== new DataView(data).getUint32(0)) return;
      await handleStorage(job, () => saveChunk(job, new Uint8Array(data, 4)));
      return;
    }
    if (typeof data !== 'string' || data[0] !== '.' || data.length > 60000) throw new Error('Invalid control message');
    const msg = JSON.parse(data.slice(1));
    if (!Number.isInteger(msg?.id) || msg.id < 0 || msg.id > 0xffffffff) throw new Error('Invalid transfer ID');
    if (msg.type === 'offer') return setOffer(msg.id, msg.files);
    if (msg.id === upload?.id) {
      if (msg.type === 'reject') return stopUpload(upload, '对方拒绝或取消了接收。');
      if (msg.type === 'save-error') return stopUpload(upload, '对方无法保存文件，请确认保存位置后重试。');
      if (msg.type === upload.wait?.type) upload.wait.finish(true);
    }
    const job = download;
    if (msg.id === job?.id) {
      if (msg.type === 'abort-send') return stopDownload(job, '对方已取消发送。');
      if (msg.type === 'end-file') await handleStorage(job, () => finishFile(job));
    }
  }

  async function handleStorage(job, operation) {
    try { await operation(); } catch {
      if (download !== job) return;
      try { control('save-error', job.id); } catch { /* The sender may already be offline. */ }
      stopDownload(job, '无法保存当前文件。请检查磁盘空间、保存权限和网络后重试。');
    }
  }

  $('create').onclick = () => startPairing(true, makeCode());
  $('join-form').onsubmit = (event) => {
    event.preventDefault();
    const code = parseCode($('code').value);
    if (code) startPairing(false, code);
    else notice('notice', '配对码格式有误。请输入 16 位配对码，或粘贴完整配对链接。');
  };
  $('copy').onclick = async () => {
    try {
      await navigator.clipboard.writeText($('share-link').value);
      notice('notice', '链接已复制。', 'success');
    } catch {
      $('share-link').hidden = false;
      $('share-link').focus();
      $('share-link').select();
      notice('notice', '请手动复制此链接。');
    }
  };
  for (const id of ['cancel-pair', 'cancel-connect', 'disconnect']) $(id).onclick = () => closeLink();
  $('choose').onclick = () => $('files').click();
  $('files').onchange = () => { addFiles($('files').files); $('files').value = ''; };
  $('send').onclick = startUpload;
  $('abort-send').onclick = () => {
    if (!upload) return;
    try { control('abort-send', upload.id); } catch { /* Connection may have closed. */ }
    stopUpload(upload, '已取消发送。');
  };
  $('reject').onclick = () => {
    if (!download) return;
    try { control('reject', download.id); } catch { /* Connection may have closed. */ }
    stopDownload(download, '已取消接收。');
  };
  $('save-disk').onclick = () => acceptOffer('disk');
  $('save-memory').onclick = () => acceptOffer('memory');
  $('clear-downloads').onclick = () => {
    for (const file of downloads) URL.revokeObjectURL(file.url);
    downloads = [];
    refreshDownloads();
    if (download && !download.mode && !download.selecting && download.total <= MAX_MEMORY) $('save-memory').disabled = false;
  };
  const drop = $('drop');
  drop.ondragover = (event) => {
    event.preventDefault();
    event.dataTransfer.dropEffect = upload ? 'none' : 'copy';
    if (!upload) drop.classList.add('dragging');
  };
  drop.ondragleave = (event) => {
    if (!drop.contains(event.relatedTarget)) drop.classList.remove('dragging');
  };
  drop.ondrop = (event) => {
    event.preventDefault();
    drop.classList.remove('dragging');
    addFiles(event.dataTransfer.files);
  };
  window.addEventListener('dragover', (event) => {
    if (event.dataTransfer.types.includes('Files')) event.preventDefault();
  });
  window.addEventListener('drop', (event) => {
    if (event.dataTransfer.types.includes('Files')) event.preventDefault();
  });
  window.addEventListener('pagehide', () => { peer?.destroy(); });

  const initialCode = parseCode(location.hash.slice(1));
  if (initialCode) {
    $('code').value = initialCode.match(/.{4}/g).join('-');
    notice('notice', '配对码已填入，点击“连接”继续。', 'success');
  }
  setView('idle');
})();
