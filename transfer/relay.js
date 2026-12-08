(() => {
  'use strict';

  const RELAY = 'https://ppng.io/';
  const MAX_PACKET = 2 * 1024 ** 2 + 64 * 1024;
  const text = new TextEncoder();
  const utf8 = new TextDecoder('utf-8', { fatal: true });
  const hex = (data) => Array.from(new Uint8Array(data), (n) => n.toString(16).padStart(2, '0')).join('');

  async function derive(code) {
    const key = await crypto.subtle.importKey('raw', text.encode(code), 'HKDF', false, ['deriveBits', 'deriveKey']);
    const salt = text.encode('ruanyi-transfer-relay-v1');
    function options(purpose) {
      return { name: 'HKDF', hash: 'SHA-256', salt, info: text.encode(purpose) };
    }
    return {
      async path(purpose) { return RELAY + 'ruanyi-' + hex(await crypto.subtle.deriveBits(options(purpose), key, 256)); },
      async cipher(purpose) {
        return crypto.subtle.deriveKey(options(purpose), key, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
      },
    };
  }

  async function encrypt(cipher, packet, context) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const sealed = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: text.encode(context) }, cipher, packet);
    const body = new Uint8Array(12 + sealed.byteLength);
    body.set(iv);
    body.set(new Uint8Array(sealed), 12);
    return body;
  }

  async function decrypt(cipher, body, context) {
    if (body.byteLength < 28) throw new Error('Invalid encrypted packet');
    return crypto.subtle.decrypt({ name: 'AES-GCM', iv: body.subarray(0, 12), additionalData: text.encode(context) }, cipher, body.subarray(12));
  }

  function readAbortable(signal, ms) {
    return AbortSignal.any([signal, AbortSignal.timeout(ms)]);
  }

  async function post(url, body, signal) {
    const response = await fetch(url, {
      method: 'POST', body, headers: { 'Content-Type': 'text/plain' }, signal,
      credentials: 'omit', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer',
    });
    if (!response.ok) throw new Error(`Relay POST ${response.status}`);
    const status = await response.text();
    if (!status.includes('Sent successfully!')) throw new Error('Relay delivery failed');
  }

  async function get(url, signal, max = MAX_PACKET + 28) {
    const response = await fetch(url, { signal, cache: 'no-store', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer' });
    if (!response.ok || !response.body) throw new Error(`Relay GET ${response.status}`);
    const reader = response.body.getReader();
    const blocks = [];
    let size = 0;
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > max) throw new Error('Relay packet exceeds the size limit');
        blocks.push(value);
      }
    } catch (error) {
      reader.cancel().catch(() => {});
      throw error;
    } finally {
      reader.releaseLock();
    }
    const body = new Uint8Array(size);
    let offset = 0;
    for (const block of blocks) {
      body.set(block, offset);
      offset += block.byteLength;
    }
    return body;
  }

  function pack(frames) {
    const blocks = frames.map((frame) => typeof frame === 'string' ? { kind: 1, data: text.encode(frame) } : { kind: 0, data: frame });
    const packet = new Uint8Array(blocks.reduce((size, block) => size + 5 + block.data.byteLength, 0));
    if (packet.byteLength > MAX_PACKET) throw new Error('Transfer packet exceeds the size limit');
    const view = new DataView(packet.buffer);
    let offset = 0;
    for (const { kind, data } of blocks) {
      view.setUint8(offset, kind);
      view.setUint32(offset + 1, data.byteLength);
      packet.set(data, offset + 5);
      offset += 5 + data.byteLength;
    }
    return packet;
  }

  async function unpack(packet, onFrame) {
    const view = new DataView(packet);
    for (let offset = 0; offset < packet.byteLength;) {
      if (packet.byteLength - offset < 5) throw new Error('Truncated relay frame');
      const kind = view.getUint8(offset);
      const size = view.getUint32(offset + 1);
      offset += 5;
      if (kind > 1 || !size || offset + size > packet.byteLength) throw new Error('Invalid relay frame');
      const frame = packet.slice(offset, offset + size);
      await onFrame(kind ? utf8.decode(frame) : frame);
      offset += size;
    }
  }

  async function connect({ code, host, signal, onWaiting, onData, onDisconnect }) {
    const keys = await derive(code);
    const helloPath = await keys.path('hello');
    const helloKey = await keys.cipher('hello-key');
    let session;
    if (host) {
      onWaiting();
      const body = await get(helloPath, readAbortable(signal, 15 * 60 * 1000), 100);
      const nonce = await decrypt(helloKey, body, 'hello');
      if (nonce.byteLength !== 16) throw new Error('Invalid pairing request');
      session = hex(nonce);
    } else {
      const nonce = crypto.getRandomValues(new Uint8Array(16));
      session = hex(nonce);
      await post(helloPath, await encrypt(helloKey, nonce, 'hello'), readAbortable(signal, 25000));
    }
    const cipher = await keys.cipher(`session-key:${session}`);
    const sendSide = host ? 'host' : 'guest';
    const receiveSide = host ? 'guest' : 'host';
    const messageContext = (side, index) => `${session}:${side}:${index}`;
    async function write(index, packet, writeSignal) {
      const context = messageContext(sendSide, index);
      await post(await keys.path(context), await encrypt(cipher, packet, context), writeSignal);
    }
    async function read(index, readSignal) {
      const context = messageContext(receiveSide, index);
      return decrypt(cipher, await get(await keys.path(context), readSignal), context);
    }
    if (host) {
      await write(0, text.encode('ready'), readAbortable(signal, 25000));
    } else {
      const ready = await read(0, readAbortable(signal, 25000));
      if (utf8.decode(ready) !== 'ready') throw new Error('Invalid pairing response');
    }
    let nextSend = host ? 1 : 0;
    let nextReceive = host ? 0 : 1;
    let closed = false;
    let lastSend = Date.now();
    let pending = Promise.resolve();
    let heartbeat;

    function stop(why) {
      if (closed) return;
      closed = true;
      clearInterval(heartbeat);
      if (why) onDisconnect(why);
    }

    function send(frames) {
      if (closed || signal.aborted) throw new Error('Relay closed');
      const packet = pack(frames);
      lastSend = Date.now();
      pending = pending.then(async () => {
        if (!closed) await write(nextSend++, packet, readAbortable(signal, 40000));
      }).catch(() => stop('连接已中断，请重新配对后重试。'));
      return pending;
    }

    function start() {
      heartbeat = setInterval(() => {
        if (!closed && Date.now() - lastSend > 10000) send([]);
      }, 4000);
      (async () => {
        try {
          while (!closed) {
            const packet = await read(nextReceive++, readAbortable(signal, 42000));
            if (!closed) await unpack(packet, onData);
          }
        } catch {
          stop('连接已中断，请重新配对后重试。');
        }
      })();
    }

    signal.addEventListener('abort', () => stop(), { once: true });
    return { start, send, get open() { return !closed && !signal.aborted; } };
  }

  window.FlightRelay = { connect };
})();
