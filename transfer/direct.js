(() => {
  'use strict';

  const MAX_SDP = 36 * 1024;
  const ICE_SERVERS = [
    { urls: 'stun:stun.cloudflare.com:3478' },
    { urls: 'stun:stun.l.google.com:19302' },
  ];

  function create({ host, signal, sendSignal, onData, onOpen, onClose }) {
    if (typeof RTCPeerConnection !== 'function') return null;
    let pc;
    try {
      pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
    } catch {
      return null;
    }
    let channel;
    let timer;
    let closed = false;
    let offered = false;
    let answered = false;
    let incoming = Promise.resolve();

    function close() {
      if (closed) return;
      closed = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', close);
      pc.close();
      onClose();
    }

    function keepRunning() {
      clearTimeout(timer);
      timer = setTimeout(close, 20000);
    }

    function bind(next) {
      if (closed || channel || next.label !== 'feidi-files-v1') {
        next.close();
        return;
      }
      channel = next;
      channel.binaryType = 'arraybuffer';
      channel.onopen = () => { clearTimeout(timer); onOpen(); };
      channel.onclose = close;
      channel.onerror = close;
      channel.onmessage = ({ data }) => {
        incoming = incoming.then(() => {
          if (!closed) return onData(data);
        }).catch(close);
      };
    }

    async function publish(description) {
      await pc.setLocalDescription(description);
      if (pc.iceGatheringState !== 'complete' && !closed) {
        await new Promise((resolve) => {
          let deadline;
          function finish() {
            clearTimeout(deadline);
            pc.removeEventListener('icegatheringstatechange', checkGathering);
            signal.removeEventListener('abort', finish);
            resolve();
          }
          function checkGathering() {
            if (pc.iceGatheringState === 'complete') finish();
          }
          pc.addEventListener('icegatheringstatechange', checkGathering);
          signal.addEventListener('abort', finish, { once: true });
          deadline = setTimeout(finish, 2200);
        });
      }
      if (!closed) sendSignal(pc.localDescription.toJSON());
    }

    async function offer() {
      if (!host || offered || closed) return;
      offered = true;
      keepRunning();
      try {
        bind(pc.createDataChannel('feidi-files-v1', { ordered: true }));
        await publish(await pc.createOffer());
      } catch {
        close();
      }
    }

    async function apply(description) {
      if (closed || answered || (host && !offered)) return;
      if (description?.type !== (host ? 'answer' : 'offer') || typeof description.sdp !== 'string'
          || description.sdp.length > MAX_SDP) return;
      answered = true;
      if (!host) keepRunning();
      try {
        await pc.setRemoteDescription(description);
        if (!host) await publish(await pc.createAnswer());
      } catch {
        close();
      }
    }

    function send(frames) {
      if (closed || channel?.readyState !== 'open') throw new Error('Direct connection closed');
      try {
        for (const frame of frames) channel.send(frame);
      } catch (error) {
        close();
        throw error;
      }
    }

    pc.ondatachannel = ({ channel: next }) => bind(next);
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed') close();
    };
    signal.addEventListener('abort', close, { once: true });
    return { begin: offer, apply, send, close, get open() { return !closed && channel?.readyState === 'open'; } };
  }

  window.FlightDirect = { create };
})();
