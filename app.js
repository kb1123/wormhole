/* Wormhole: QR-paired, peer-to-peer link / text / file sharing.
 * Everything lives in memory. Closing the wormhole (or the tab) erases it.
 * Signaling: PeerJS public broker (only exchanges connection setup, never content).
 * Content: WebRTC data channel, encrypted end to end by DTLS.
 */
(() => {
  'use strict';

  const BASE = location.origin + location.pathname;
  const CHUNK = 64 * 1024;              // file slice size
  const HIGH_WATER = 4 * 1024 * 1024;   // pause sending above this many buffered bytes
  const JOIN_TIMEOUT = 20000;
  const IS_TOUCH = matchMedia('(pointer: coarse)').matches;
  const ME = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent) ? 'phone' : 'desktop';

  const $ = (s) => document.querySelector(s);
  const views = ['host', 'wait', 'hole', 'closed'];

  let peer = null;
  let conn = null;
  let other = 'other device';
  let closing = false;
  let wakeLock = null;
  let sendQueue = Promise.resolve();
  const incoming = new Map();   // id -> { meta, parts, got, el }
  const blobUrls = new Set();

  /* ---------- helpers ---------- */
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const uid = () => Math.random().toString(36).slice(2, 10);

  function randomId() {
    const b = new Uint8Array(16);
    crypto.getRandomValues(b);
    return 'wh' + Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  }

  function show(name) {
    views.forEach((v) => { $('#view-' + v).hidden = v !== name; });
  }

  function setStatus(text, live = false) {
    const s = $('#status');
    s.hidden = !text;
    s.classList.toggle('live', live);
    $('#status-text').textContent = text || '';
  }

  let toastTimer;
  function toast(msg) {
    const t = $('#toast');
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.hidden = true; }, 1600);
  }

  function fmtSize(n) {
    if (n < 1024) return n + ' B';
    const u = ['KB', 'MB', 'GB', 'TB'];
    let i = -1;
    do { n /= 1024; i++; } while (n >= 1024 && i < u.length - 1);
    return n.toFixed(n < 10 ? 1 : 0) + ' ' + u[i];
  }

  function asUrl(text) {
    const t = text.trim();
    if (/\s/.test(t)) return null;
    const candidate = /^www\./i.test(t) ? 'https://' + t : t;
    try {
      const u = new URL(candidate);
      return (u.protocol === 'http:' || u.protocol === 'https:') ? u.href : null;
    } catch { return null; }
  }

  async function copy(text) {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text; document.body.appendChild(ta); ta.select();
      document.execCommand('copy'); ta.remove();
    }
    toast('Copied');
  }

  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  function button(label, cls, onClick) {
    const b = el('button', 'btn small ' + cls, label);
    b.type = 'button';
    b.addEventListener('click', onClick);
    return b;
  }

  /* ---------- relay config ---------- */
  const STUN = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun.cloudflare.com:3478'] }];
  let iceCache = null;
  let hasRelay = false;
  async function iceServers() {
    if (iceCache) return iceCache;
    const cfg = window.WORMHOLE_CONFIG || {};
    let relay = Array.isArray(cfg.iceServers) ? cfg.iceServers.filter(Boolean) : [];
    if (cfg.meteredApp && cfg.meteredApiKey) {
      try {
        const r = await fetch(`https://${cfg.meteredApp}.metered.live/api/v1/turn/credentials?apiKey=${encodeURIComponent(cfg.meteredApiKey)}`);
        if (r.ok) relay = relay.concat(await r.json());
      } catch (e) { console.warn('Relay credentials failed', e); }
    }
    hasRelay = relay.some((s) => /turns?:/.test([].concat(s.urls || s.url).join(' ')));
    iceCache = STUN.concat(relay);
    return iceCache;
  }
  // Ask the relay for an address on its own. No relay candidate means the
  // relay rejected the login or is unreachable from this network.
  async function relayWorks() {
    const relays = (iceCache || []).filter((s) => /turns?:/.test([].concat(s.urls || s.url).join(' ')));
    if (!relays.length) return null;
    const pc = new RTCPeerConnection({ iceServers: relays, iceTransportPolicy: 'relay' });
    pc.createDataChannel('probe');
    const found = new Promise((res) => {
      pc.onicecandidate = (e) => { if (e.candidate && / relay /.test(e.candidate.candidate)) res(true); if (!e.candidate) res(false); };
      setTimeout(() => res(false), 6000);
    });
    await pc.setLocalDescription(await pc.createOffer());
    const ok = await found;
    pc.close();
    return ok;
  }
  async function explainFailure() {
    const ok = await relayWorks().catch(() => null);
    const t = $('#closed-text');
    if (ok === false) t.textContent = 'The relay server refused this device or could not be reached. Its login in config.js may have changed or expired.';
    else if (ok === true) t.textContent = 'Your network may be blocking devices from reaching each other.';
  }
  const NO_PATH = () => hasRelay
    ? 'Your devices could not reach each other.'
    : 'Your phone and computer could not reach each other directly. Switch your phone to mobile data, or set up a relay (see README).';

  /* ---------- same-Wi-Fi help ---------- */
  // Browsers hide local IP addresses (behind random .local names) unless the
  // page has camera/mic permission. With it, devices on one Wi-Fi can connect directly.
  let lastJoinId = null;
  async function revealLocalAddress(ask) {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return false;
    if (!ask) {
      // Only reuse a permission the user already gave; never prompt unasked.
      try {
        const st = await navigator.permissions.query({ name: 'camera' });
        if (st.state !== 'granted') return false;
      } catch { return false; }
    }
    try {
      const s = await navigator.mediaDevices.getUserMedia({ video: true });
      s.getTracks().forEach((t) => t.stop());
      return true;
    } catch { return false; }
  }
  const CAMERA_TEXT = $('#local-help-text').textContent;
  function offerLocalHelp() {
    if (!lastJoinId) return;
    $('#opt-camera').hidden = !(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
    $('#local-help').hidden = false;
  }

  /* ---------- QR ---------- */
  function renderQR(text) {
    const qr = qrcode(0, 'M');
    qr.addData(text);
    qr.make();
    const n = qr.getModuleCount();
    const q = 2; // quiet zone
    let path = '';
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        if (qr.isDark(r, c)) path += `M${c + q},${r + q}h1v1h-1z`;
      }
    }
    const size = n + q * 2;
    $('#qr').innerHTML =
      `<svg viewBox="0 0 ${size} ${size}" shape-rendering="crispEdges" xmlns="http://www.w3.org/2000/svg">` +
      `<rect width="${size}" height="${size}" fill="#fff" rx="1"/>` +
      `<path d="${path}" fill="#111"/></svg>`;
  }

  /* ---------- feed ---------- */
  function addCard(dir) {
    $('#empty').hidden = true;
    const li = el('li', 'item ' + dir);
    const meta = el('div', 'meta');
    meta.append(el('span', '', dir === 'in' ? 'From ' + other : 'You sent'),
                el('span', '', new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })));
    li.append(meta);
    $('#feed').prepend(li);
    return li;
  }

  function renderText(dir, body) {
    const li = addCard(dir);
    const link = asUrl(body);
    const actions = el('div', 'actions');
    if (link) {
      li.append(el('div', 'body link', body.trim()));
      actions.append(
        button('Open', 'primary', () => window.open(link, '_blank', 'noopener')),
        button('Copy', 'ghost', () => copy(link)),
      );
    } else {
      li.append(el('div', 'body', body));
      actions.append(button('Copy', 'ghost', () => copy(body)));
    }
    li.append(actions);
  }

  function renderFile(dir, meta) {
    const li = addCard(dir);
    const row = el('div', 'file-row');
    const ext = (meta.name.split('.').pop() || '').slice(0, 4);
    const info = el('div', 'file-info');
    info.append(el('div', 'file-name', meta.name), el('div', 'file-size', fmtSize(meta.size)));
    row.append(el('div', 'file-icon', ext.length < meta.name.length ? ext : 'file'), info);
    const bar = el('div', 'progress');
    const fill = el('i');
    bar.append(fill);
    li.append(row, bar);
    return {
      li,
      progress(p) { fill.style.width = Math.round(p * 100) + '%'; },
      done(blob) {
        bar.remove();
        const url = URL.createObjectURL(blob);
        blobUrls.add(url);
        if (/^image\//.test(meta.mime)) {
          const img = el('img', 'preview');
          img.src = url; img.alt = meta.name;
          li.append(img);
        }
        const actions = el('div', 'actions');
        if (dir === 'in') {
          const a = el('a', 'btn small primary', 'Save');
          a.href = url; a.download = meta.name;
          actions.append(a);
        }
        actions.append(button('Open', 'ghost', () => window.open(url, '_blank', 'noopener')));
        li.append(actions);
      },
      fail(msg) { bar.remove(); info.querySelector('.file-size').textContent = msg; },
    };
  }

  /* ---------- sending ---------- */
  function send(msg) {
    if (conn && conn.open) conn.send(msg);
  }

  async function drain() {
    while (conn && conn.open &&
           ((conn.dataChannel && conn.dataChannel.bufferedAmount > HIGH_WATER) || (conn.bufferSize || 0) > 32)) {
      await sleep(15);
    }
  }

  function sendText(text) {
    if (!text.trim()) return;
    send({ t: 'text', body: text });
    renderText('out', text);
  }

  function sendFile(file) {
    sendQueue = sendQueue.then(async () => {
      if (!conn || !conn.open) return;
      const id = uid();
      const meta = { name: file.name || 'pasted-file', size: file.size, mime: file.type || 'application/octet-stream' };
      const card = renderFile('out', meta);
      send({ t: 'file-start', id, ...meta });
      let off = 0;
      while (off < file.size) {
        if (!conn || !conn.open) return card.fail('Stopped');
        const buf = await file.slice(off, off + CHUNK).arrayBuffer();
        await drain();
        send({ t: 'chunk', id, data: buf });
        off += buf.byteLength;
        card.progress(off / file.size);
      }
      await drain();
      send({ t: 'file-end', id });
      card.done(file);
    }).catch((e) => { console.error(e); toast('Could not send ' + file.name); });
  }

  /* ---------- receiving ---------- */
  function onData(m) {
    if (!m || typeof m !== 'object') return;
    switch (m.t) {
      case 'hello':
        other = m.device === 'phone' ? 'phone' : m.device === 'desktop' ? 'desktop' : 'other device';
        setStatus('Connected to ' + other, true);
        break;
      case 'text':
        if (typeof m.body === 'string') renderText('in', m.body);
        break;
      case 'file-start': {
        const meta = { name: String(m.name || 'file'), size: Number(m.size) || 0, mime: String(m.mime || '') };
        incoming.set(m.id, { meta, parts: [], got: 0, card: renderFile('in', meta) });
        break;
      }
      case 'chunk': {
        const f = incoming.get(m.id);
        if (!f) return;
        f.parts.push(m.data);
        f.got += m.data.byteLength;
        if (f.meta.size) f.card.progress(f.got / f.meta.size);
        break;
      }
      case 'file-end': {
        const f = incoming.get(m.id);
        if (!f) return;
        incoming.delete(m.id);
        f.card.done(new Blob(f.parts, { type: f.meta.mime }));
        break;
      }
      case 'bye':
        teardown('The ' + other + ' closed the wormhole.');
        break;
    }
  }

  /* ---------- connection lifecycle ---------- */
  function attach(c, joiner = false) {
    c.on('open', () => {
      if (conn) { c.close(); return; }
      if (closing || !peer) { c.close(); return; }
      conn = c;
      // The link is single-use: drop off the broker so nobody else can find this peer.
      try { peer.disconnect(); } catch {}
      c.send({ t: 'hello', device: ME });
      setStatus('Connected', true);
      show('hole');
      keepAwake();
    });
    c.on('iceStateChanged', (st) => {
      if (st !== 'failed' || conn) return;
      if (joiner) { teardown(NO_PATH(), 'No connection'); offerLocalHelp(); if (hasRelay) explainFailure(); }
      else { c.close(); toast('A device tried to connect but could not get through'); }
    });
    c.on('data', onData);
    c.on('close', () => { if (c === conn) teardown('The connection was lost.'); });
    c.on('error', (e) => { console.warn(e); if (c === conn) teardown('The connection was lost.'); });
  }

  let hostRetries = 0;
  async function host(retry = false) {
    if (!retry) hostRetries = 0;
    reset();
    show('wait');
    $('#wait-text').textContent = 'Opening a wormhole…';
    const id = randomId();
    const config = { iceServers: await iceServers() };
    const p = peer = new Peer(id, { debug: 1, config });
    p.on('open', () => {
      if (p !== peer) return;
      const link = BASE + '#' + id;
      renderQR(link);
      $('#copy-link').textContent = link.replace(/^https?:\/\//, '');
      $('#copy-link').onclick = () => copy(link);
      setStatus('Waiting for phone');
      show('host');
    });
    p.on('connection', (c) => { if (p !== peer || conn) c.close(); else attach(c); });
    // Keep the QR code alive if the broker drops us while we wait.
    p.on('disconnected', () => { if (p === peer && !conn) try { p.reconnect(); } catch {} });
    p.on('error', (e) => {
      console.warn(e);
      if (p !== peer || conn) return;
      if (e.type === 'unavailable-id') return host(true);
      if (['network', 'server-error', 'socket-error', 'socket-closed'].includes(e.type) && hostRetries++ < 3) {
        try { p.destroy(); } catch {}
        peer = null;
        return setTimeout(() => host(true), 1500 * hostRetries);
      }
      teardown('Could not reach the pairing service. Check your connection and try again.', 'Something went wrong');
    });
  }

  async function join(id) {
    reset();
    history.replaceState(null, '', BASE);   // a refresh shouldn't try a dead link
    show('wait');
    $('#wait-text').textContent = 'Opening the wormhole…';
    lastJoinId = id;
    await revealLocalAddress(false);
    const config = { iceServers: await iceServers() };
    const p = peer = new Peer({ debug: 1, config });
    const timer = setTimeout(() => {
      if (p === peer && !conn) { teardown(NO_PATH(), 'No connection'); offerLocalHelp(); if (hasRelay) explainFailure(); }
    }, JOIN_TIMEOUT);
    p.on('open', () => { if (p === peer) attach(p.connect(id, { reliable: true }), true); });
    p.on('error', (e) => {
      console.warn(e);
      if (p !== peer || conn) return;
      clearTimeout(timer);
      teardown(e.type === 'peer-unavailable'
        ? 'This wormhole has already closed or been used. Scan a fresh QR code.'
        : 'Could not connect. Check your connection and try again.', 'No connection');
    });
  }

  function reset() {
    closing = false;
    conn = null;
    other = 'other device';
    incoming.clear();
    $('#feed').replaceChildren();
    $('#empty').hidden = false;
    $('#input').value = '';
  }

  function teardown(text, title = 'Wormhole closed') {
    if (closing) return;
    closing = true;
    if (conn && conn.open) { try { conn.send({ t: 'bye' }); } catch {} }
    const c = conn, p = peer;
    conn = null; peer = null;
    setTimeout(() => { try { c && c.close(); } catch {} try { p && p.destroy(); } catch {} }, 150);
    // Erase everything.
    blobUrls.forEach((u) => URL.revokeObjectURL(u));
    blobUrls.clear();
    incoming.clear();
    $('#feed').replaceChildren();
    $('#qr').replaceChildren();
    sendQueue = Promise.resolve();
    if (wakeLock) { wakeLock.release().catch(() => {}); wakeLock = null; }
    setStatus('');
    $('#local-help').hidden = true;
    $('#local-retry').hidden = false;
    $('#local-help-text').textContent = CAMERA_TEXT;
    $('#closed-title').textContent = title;
    $('#closed-text').textContent = (text ? text + ' ' : '') + 'Everything that went through it is gone.';
    show('closed');
  }

  async function keepAwake() {
    try { if ('wakeLock' in navigator) wakeLock = await navigator.wakeLock.request('screen'); } catch {}
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && conn && !wakeLock) keepAwake();
  });

  /* ---------- UI wiring ---------- */
  const input = $('#input');
  const autosize = () => { input.style.height = 'auto'; input.style.height = input.scrollHeight + 'px'; };
  input.addEventListener('input', autosize);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !IS_TOUCH && !e.isComposing) {
      e.preventDefault();
      $('#composer').requestSubmit();
    }
  });
  $('#composer').addEventListener('submit', (e) => {
    e.preventDefault();
    sendText(input.value);
    input.value = '';
    autosize();
    if (!IS_TOUCH) input.focus();
  });
  $('#file-input').addEventListener('change', (e) => {
    [...e.target.files].forEach(sendFile);
    e.target.value = '';
  });
  $('#close').addEventListener('click', () => teardown('You closed the wormhole.'));
  $('#restart').addEventListener('click', () => host());
  $('#local-retry').addEventListener('click', async () => {
    if (await revealLocalAddress(true)) return join(lastJoinId);
    $('#local-help-text').textContent = "Camera access wasn't allowed, so connecting over Wi-Fi isn't possible. Switching to mobile data still works.";
    $('#local-retry').hidden = true;
  });
  $('#retry-data').addEventListener('click', () => join(lastJoinId));

  // Paste files from clipboard.
  document.addEventListener('paste', (e) => {
    if (!conn) return;
    const files = [...(e.clipboardData?.files || [])];
    if (files.length) { e.preventDefault(); files.forEach(sendFile); }
  });

  // Drag and drop anywhere.
  let dragDepth = 0;
  const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
  window.addEventListener('dragenter', (e) => {
    if (!conn || !hasFiles(e)) return;
    e.preventDefault(); dragDepth++; $('#drop').hidden = false;
  });
  window.addEventListener('dragover', (e) => { if (conn && hasFiles(e)) e.preventDefault(); });
  window.addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; $('#drop').hidden = true; } });
  window.addEventListener('drop', (e) => {
    dragDepth = 0; $('#drop').hidden = true;
    if (!conn || !hasFiles(e)) return;
    e.preventDefault();
    [...e.dataTransfer.files].forEach(sendFile);
  });

  // Best-effort goodbye when the tab goes away.
  window.addEventListener('pagehide', () => { if (conn && conn.open) try { conn.send({ t: 'bye' }); } catch {} });

  /* ---------- start ---------- */
  if (!window.Peer || !window.qrcode) {
    teardown('Could not load the page fully. Check your connection and reload.', 'Something went wrong');
    $('#restart').textContent = 'Reload';
    $('#restart').onclick = () => location.reload();
    return;
  }
  const id = location.hash.slice(1);
  if (/^wh[0-9a-f]{32}$/.test(id)) join(id); else host();
})();
