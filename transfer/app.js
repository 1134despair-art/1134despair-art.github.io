(() => {
  'use strict';

  const CHUNK = 32 * 1024;
  const WINDOW = 512 * 1024;
  const DIRECT_WINDOW = 2 * 1024 ** 2;
  const MAX_BATCH = 2 * 1024 ** 3;
  const MAX_MEMORY = 256 * 1024 ** 2;
  const MAX_FILES = 100;
  const ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  const $ = (id) => document.getElementById(id);
  const views = { idle: '未连接', waiting: '等待对方', connecting: '连接中', connected: '已连接' };
  const encoder = new TextEncoder();

  let pairing = null;
  let connection = null;
  let direct = null;
  let state = 'idle';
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
    return Array.from(crypto.getRandomValues(new Uint8Array(24)), (n) => ALPHABET[n % 32]).join('');
  }

  function parseCode(text) {
    const input = text.trim();
    let code = input;
    try { code = new URL(input).hash.slice(1); } catch { /* Input can also be a plain code. */ }
    code = code.toUpperCase().replace(/[\s·-]/g, '');
    return code.length === 24 && [...code].every((char) => ALPHABET.includes(char)) ? code : '';
  }

  function shareUrl(code) {
    const url = new URL(location.href);
    url.search = '';
    url.hash = code.match(/.{4}/g).join('-');
    return url.href;
  }

  function closeLink(message = '') {
    const old = pairing;
    pairing = null;
    connection = null;
    direct?.close();
    direct = null;
    updateRoute();
    old?.abort();
    if (upload) stopUpload(upload, '连接已断开，发送未完成。');
    if (download) stopDownload(download, '连接已断开，接收未完成。');
    $('share-link').hidden = true;
    setView('idle');
    notice('notice', message);
  }

  async function startPairing(host, code) {
    if (pairing) return;
    if (!window.FlightRelay || !window.crypto?.subtle || !AbortSignal.any || !AbortSignal.timeout) {
      notice('notice', '无法启动连接。请用 HTTPS 地址和较新版本的浏览器打开页面。');
      return;
    }
    const controller = new AbortController();
    pairing = controller;
    notice('notice');
    setView('connecting');
    try {
      const link = await window.FlightRelay.connect({
        code, host, signal: controller.signal,
        onWaiting() {
          $('my-code').textContent = code.match(/.{4}/g).join(' · ');
          $('share-link').value = shareUrl(code);
          setView('waiting');
        },
        onData(data) { if (pairing === controller) return receiveMessage(data); },
        onDisconnect(message) { if (pairing === controller) closeLink(message); },
      });
      if (pairing !== controller) return;
      connection = link;
      direct = window.FlightDirect?.create({
        host,
        signal: controller.signal,
        sendSignal(description) { if (pairing === controller) control('rtc', 0, { description }); },
        onData(data) { if (pairing === controller) return receiveMessage(data, 'direct'); },
        onOpen() { if (pairing === controller) updateRoute(); },
        onClose() {
          if (pairing !== controller) return;
          updateRoute();
          if (upload?.route === 'direct') stopUpload(upload, '直连已中断，请点击发送文件重试。');
          if (download?.route === 'direct') stopDownload(download, '直连已中断，接收未完成。');
        },
      });
      link.start();
      if (direct) control('capabilities', 0, { direct: true });
      updateRoute();
      setView('connected');
      notice('notice');
      notice('file-notice');
      if (location.hash) history.replaceState(null, '', `${location.pathname}${location.search}`);
    } catch (error) {
      if (pairing !== controller) return;
      const message = error.name === 'TimeoutError'
        ? (host ? '配对链接已过期，请重新生成。' : '配对超时。请确认另一台设备页面还开着，并检查配对码。')
        : '无法连接到文件转发服务，请检查网络后重试。';
      closeLink(message);
    }
  }

  function control(type, id, fields = {}) {
    if (!connection?.open) throw new Error('Connection closed');
    return connection.send(['.' + JSON.stringify({ type, id, ...fields })]);
  }

  function updateRoute() {
    $('connection-route').textContent = direct?.open ? '设备直连已就绪' : '可通过公网中继传输';
  }

  function transferControl(type, job, fields = {}) {
    if (job.route === 'direct') {
      return direct.send(['.' + JSON.stringify({ type, id: job.id, ...fields })]);
    }
    return control(type, job.id, fields);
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

  function progress(prefix, node, moved, total, index, count, job) {
    const percent = total ? Math.min(100, Math.floor(moved * 100 / total)) : 0;
    const elapsed = (performance.now() - job.startedAt) / 1000;
    const route = job.route === 'direct' ? '设备直连' : '公网中继';
    const speed = moved && elapsed > 0 ? ` · ${byteLabel(moved / elapsed)}/s` : '';
    $(`${node}-text`).textContent = `${prefix} ${Math.min(index + 1, count)}/${count} · ${byteLabel(moved)} / ${byteLabel(total)} · ${percent}% · ${route}${speed}`;
  }

  function waitFor(job, type, timeout) {
    const waiting = new Promise((resolve, reject) => {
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
    waiting.catch(() => {});
    return waiting;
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
    let id = makeId();
    while (id === download?.id) id = makeId();
    const job = { id, wait: null, route: direct?.open ? 'direct' : 'relay' };
    upload = job;
    renderQueue();
    notice('file-notice');
    $('outgoing').hidden = false;
    $('abort-send').hidden = false;
    $('send-progress').value = 0;
    $('outgoing-text').textContent = '等待对方确认接收…';
    try {
      const accepted = waitFor(job, 'accept', 180000);
      transferControl('offer', job, { files: metadata });
      await accepted;
      job.startedAt = performance.now();
      const windowBytes = job.route === 'direct' ? DIRECT_WINDOW : WINDOW;
      let moved = 0;
      for (const [index, file] of files.entries()) {
        if (upload !== job) return;
        progress('正在发送', 'outgoing', moved, total, index, files.length, job);
        for (let windowStart = 0; windowStart < file.size; windowStart += windowBytes) {
          const end = Math.min(file.size, windowStart + windowBytes);
          const buffer = await file.slice(windowStart, end).arrayBuffer();
          if (upload !== job) return;
          const frames = [];
          for (let offset = 0; offset < buffer.byteLength; offset += CHUNK) {
            const part = new Uint8Array(buffer, offset, Math.min(CHUNK, buffer.byteLength - offset));
            const frame = new Uint8Array(4 + part.byteLength);
            new DataView(frame.buffer).setUint32(0, id);
            frame.set(part, 4);
            frames.push(frame);
          }
          if (upload !== job) return;
          const acknowledged = waitFor(job, 'ack', 125000);
          (job.route === 'direct' ? direct : connection).send(frames);
          await acknowledged;
          moved += end - windowStart;
          progress('正在发送', 'outgoing', moved, total, index, files.length, job);
          $('send-progress').value = 100 * moved / total;
        }
        if (upload !== job) return;
        const saved = waitFor(job, 'file-ok', 125000);
        transferControl('end-file', job);
        await saved;
      }
      stopUpload(job, `已送达对方 · ${files.length} 个文件`, true);
    } catch (error) {
      if (upload !== job) return;
      try { transferControl('abort-send', job); } catch { /* The connection can already be closed. */ }
      const reason = error.message === 'timeout' ? '等待对方响应超时，请重试。' : '发送中断，请重试。';
      stopUpload(job, reason);
    }
  }

  function setOffer(id, files, route) {
    const total = Array.isArray(files) ? files.reduce((sum, file) => sum + (file?.size ?? NaN), 0) : NaN;
    if (download || upload?.id === id || !Number.isSafeInteger(total) || total > MAX_BATCH || files.length > MAX_FILES
        || !files.length || files.some((f) => !isValidName(f?.name) || !Number.isSafeInteger(f.size) || f.size < 0)) {
      transferControl('reject', { id, route });
      return;
    }
    download = { id, route, files, total, index: 0, offset: 0, moved: 0, batch: 0, chunks: [], writer: null, mode: null, selecting: false };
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
      job.startedAt = performance.now();
      transferControl('accept', job);
      $('incoming-actions').hidden = true;
      $('incoming-list').hidden = true;
      $('receive-progress').hidden = false;
      $('receive-progress').value = 0;
      $('reject').textContent = '取消接收';
      progress('正在接收', 'incoming', 0, job.total, 0, job.files.length, job);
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
    const windowBytes = job.route === 'direct' ? DIRECT_WINDOW : WINDOW;
    if (!job.mode || !file || !chunk.length || chunk.length > CHUNK || job.offset + chunk.length > file.size
        || job.batch + chunk.length > windowBytes) throw new Error('Unexpected chunk');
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
    if (job.batch === windowBytes || job.offset === file.size) {
      job.batch = 0;
      transferControl('ack', job);
      progress('正在接收', 'incoming', job.moved, job.total, job.index, job.files.length, job);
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
    transferControl('file-ok', job);
    if (job.index === job.files.length) {
      const text = job.mode === 'disk' ? '已保存到所选位置' : '已接收，请在下方下载';
      stopDownload(job, `${text} · ${job.files.length} 个文件`, true);
    }
  }

  async function receiveMessage(data, route = 'relay') {
    if (data instanceof ArrayBuffer) {
      if (data.byteLength < 5 || data.byteLength > CHUNK + 4) throw new Error('Invalid data message');
      const job = download;
      if (!job || job.route !== route || job.id !== new DataView(data).getUint32(0)) return;
      await handleStorage(job, () => saveChunk(job, new Uint8Array(data, 4)));
      return;
    }
    if (typeof data !== 'string' || data[0] !== '.' || data.length > 60000) throw new Error('Invalid control message');
    const msg = JSON.parse(data.slice(1));
    if (!Number.isInteger(msg?.id) || msg.id < 0 || msg.id > 0xffffffff) throw new Error('Invalid transfer ID');
    if (msg.type === 'disconnect') return closeLink('对方已断开连接。');
    if (route === 'relay' && msg.type === 'capabilities' && msg.direct === true) { direct?.begin(); return; }
    if (route === 'relay' && msg.type === 'rtc') { direct?.apply(msg.description); return; }
    if (msg.type === 'offer') return setOffer(msg.id, msg.files, route);
    if (msg.id === upload?.id && upload.route === route) {
      if (msg.type === 'reject') return stopUpload(upload, '对方拒绝或取消了接收。');
      if (msg.type === 'save-error') return stopUpload(upload, '对方无法保存文件，请确认保存位置后重试。');
      if (msg.type === upload.wait?.type) upload.wait.finish(true);
    }
    const job = download;
    if (msg.id === job?.id && job.route === route) {
      if (msg.type === 'abort-send') return stopDownload(job, '对方已取消发送。');
      if (msg.type === 'end-file') await handleStorage(job, () => finishFile(job));
    }
  }

  async function handleStorage(job, operation) {
    try { await operation(); } catch {
      if (download !== job) return;
      try { transferControl('save-error', job); } catch { /* The sender may already be offline. */ }
      stopDownload(job, '无法保存当前文件。请检查磁盘空间、保存权限和网络后重试。');
    }
  }

  $('create').onclick = () => startPairing(true, makeCode());
  $('join-form').onsubmit = (event) => {
    event.preventDefault();
    const code = parseCode($('code').value);
    if (code) startPairing(false, code);
    else notice('notice', '配对码格式有误。请输入 24 位配对码，或粘贴完整配对链接。');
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
  for (const id of ['cancel-pair', 'cancel-connect']) $(id).onclick = () => closeLink();
  $('disconnect').onclick = async () => {
    const active = connection;
    if (active?.open) {
      $('disconnect').disabled = true;
      try {
        await Promise.race([transferControl('disconnect', { id: 0, route: direct?.open ? 'direct' : 'relay' }), new Promise((resolve) => setTimeout(resolve, 3200))]);
      } catch { /* The connection might already be closed. */ }
      $('disconnect').disabled = false;
    }
    if (connection === active) closeLink();
  };
  $('choose').onclick = () => $('files').click();
  $('files').onchange = () => { addFiles($('files').files); $('files').value = ''; };
  $('send').onclick = startUpload;
  $('abort-send').onclick = () => {
    if (!upload) return;
    try { transferControl('abort-send', upload); } catch { /* Connection may have closed. */ }
    stopUpload(upload, '已取消发送。');
  };
  $('reject').onclick = () => {
    if (!download) return;
    try { transferControl('reject', download); } catch { /* Connection may have closed. */ }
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
  window.addEventListener('pagehide', () => { if (pairing) closeLink(); });

  const initialCode = parseCode(location.hash.slice(1));
  if (initialCode) {
    $('code').value = initialCode.match(/.{4}/g).join('-');
    notice('notice', '配对码已填入，点击“连接”继续。', 'success');
  }
  setView('idle');
})();
