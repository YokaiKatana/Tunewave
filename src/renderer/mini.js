// Mini player window. Gets playback state from the main window (via the main process) and sends
// control commands back. Two layouts share this file: the modern widget and the authentic Winamp
// skin (main VFD unit + fold-out graphic EQ + fold-out playlist), selectable in three colourways.
(() => {
  const $ = (s) => document.querySelector(s);
  const $$ = (s) => [...document.querySelectorAll(s)];
  const api = window.tunewave || {};
  const C = window.TW_COLOR;

  const setIcon = (el, name) => { if (el && el.dataset.iconNow !== name) { el.innerHTML = window.twIcon(name); el.dataset.iconNow = name; } };
  $$('[data-icon]').forEach((el) => setIcon(el, el.dataset.icon));

  const root = $('#mini-root');
  const bigArt = (u) => u ? u.replace(/=w\d+-h\d+[^&]*$/, '=w800-h800-l90-rj').replace(/\/(hq|mq|sd)?default\.jpg/, '/maxresdefault.jpg') : '';
  const esc = (s) => String(s || '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const fmt = (x) => { x = Math.max(0, Math.floor(x || 0)); const m = Math.floor(x / 60), s = x % 60; return `${m}:${String(s).padStart(2, '0')}`; };

  // Apply theme from saved settings at startup so first paint is themed.
  try {
    const s = JSON.parse(localStorage.getItem('tw-settings') || '{}');
    const t = (window.TW_THEMES || []).find((x) => x.id === s.theme);
    if (t) {
      const r = document.documentElement.style;
      r.setProperty('--bg', t.bg); r.setProperty('--surface', t.surface); r.setProperty('--elevated', t.elevated);
      r.setProperty('--hover', t.hover); r.setProperty('--text', t.text); r.setProperty('--subtext', t.subtext);
      const a = s.customAccent || t.accent;
      r.setProperty('--accent', a); r.setProperty('--on-accent', C.onColor(a));
      r.setProperty('--tint-strong', C.rgba(t.elevated, 0.9));
    }
  } catch {}

  let st = { playing: false, hasTrack: false, time: 0, duration: 0, volume: 100, balance: 0, eq: null, queue: [] };
  let stamp = performance.now();
  let lastArt = '', lastKey = '', lastQueueJSON = '';

  function applyColors(c) {
    if (!c) return;
    const r = document.documentElement.style;
    for (const k of ['bg', 'surface', 'elevated', 'hover', 'text', 'subtext', 'accent', 'onAccent', 'tint', 'tintStrong']) {
      if (c[k]) r.setProperty('--' + k.replace(/([A-Z])/g, '-$1').toLowerCase(), c[k]);
    }
  }

  // ---------------- skin / mode ----------------
  const WA_COLORWAY = { 'winamp': '', 'winamp-blue': 'wa-blue', 'winamp-theme': 'wa-theme' };
  let curSkin = null, waMode = false, waBuilt = false;
  let panels = (() => { try { return JSON.parse(localStorage.getItem('tw-mini-panels') || '{}'); } catch { return {}; } })();

  function applySkin(skin) {
    skin = skin || 'modern';
    if (skin === curSkin) return;
    const prev = curSkin;
    if (prev && prev !== 'modern' && !prev.startsWith('winamp')) root.classList.remove('skin-' + prev);
    root.classList.remove('mode-winamp', 'wa-blue', 'wa-theme');
    curSkin = skin;
    waMode = skin.startsWith('winamp');
    if (waMode) {
      root.classList.add('mode-winamp');
      const cw = WA_COLORWAY[skin]; if (cw) root.classList.add(cw);
      buildWinamp();
      syncWinamp();
      layoutWinamp();
    } else {
      if (skin !== 'modern') root.classList.add('skin-' + skin);
      if (api.miniGeometry) api.miniGeometry({ mode: 'modern', width: 300, height: 392 });
    }
  }

  function layoutWinamp() {
    if (!waMode) return;
    requestAnimationFrame(() => {
      const el = $('#winamp'); if (!el) return;
      if (api.miniGeometry) api.miniGeometry({ mode: 'winamp', width: 275, height: el.offsetHeight });
    });
  }

  // ---------------- build Winamp controls (once) ----------------
  function makeHoriz(el, { onInput, onCommit }) {
    let drag = false;
    const frac = (e) => { const r = el.getBoundingClientRect(); return Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)); };
    el.addEventListener('pointerdown', (e) => { if (e.button !== 0) return; drag = true; el.setPointerCapture(e.pointerId); onInput && onInput(frac(e)); });
    el.addEventListener('pointermove', (e) => { if (drag) onInput && onInput(frac(e)); });
    const end = (e) => { if (!drag) return; drag = false; onCommit && onCommit(frac(e)); };
    el.addEventListener('pointerup', end); el.addEventListener('pointercancel', end);
    return { dragging: () => drag };
  }
  let eqDragCount = 0;
  function makeVert(el, onChange) {
    let drag = false, lastV = null;
    const val = (e) => { const r = el.getBoundingClientRect(); const f = Math.max(0, Math.min(1, 1 - (e.clientY - r.top) / r.height)); return Math.round(f * 24 - 12); };
    el.addEventListener('pointerdown', (e) => { if (e.button !== 0) return; drag = true; eqDragCount++; el.setPointerCapture(e.pointerId); lastV = val(e); onChange(lastV, false); });
    el.addEventListener('pointermove', (e) => { if (!drag) return; lastV = val(e); onChange(lastV, false); });
    const end = () => { if (!drag) return; drag = false; eqDragCount = Math.max(0, eqDragCount - 1); if (lastV != null) onChange(lastV, true); };
    el.addEventListener('pointerup', end); el.addEventListener('pointercancel', end);
    return el;
  }
  const _tgate = {};
  const throttled = (key, fn, ms = 70) => { const n = performance.now(); if (n - (_tgate[key] || 0) < ms) return; _tgate[key] = n; fn(); };

  const EQ_FLABELS = ['31', '62', '125', '250', '500', '1k', '2k', '4k', '8k', '16k'];
  const EQ_PRESETS = {
    flat: [0,0,0,0,0,0,0,0,0,0], bass: [6,5,4,2,0,0,0,0,0,0], treble: [0,0,0,0,0,2,4,5,6,6],
    vocal: [-2,-1,0,2,4,4,3,1,0,-1], rock: [4,3,1,-1,-1,0,2,3,4,4], pop: [-1,0,2,3,3,2,0,-1,-1,-1],
    electronic: [5,4,1,0,-1,1,0,1,4,5], classical: [4,3,2,1,-1,-1,0,2,3,4], loudness: [6,4,0,0,-2,0,2,4,6,6],
  };
  const PRESET_NAMES = { flat: 'Flat', bass: 'Bass', treble: 'Treble', vocal: 'Vocal', rock: 'Rock', pop: 'Pop', electronic: 'Electro', classical: 'Classic', loudness: 'Loud' };
  let volS, balS, seekS, eqSliders = [], preS;

  function buildWinamp() {
    if (waBuilt) return; waBuilt = true;

    // sliders
    volS = makeHoriz($('#wa-vol'), { onInput: (f) => { setVolUI(f); throttled('vol', () => cmdObj('volume', f)); }, onCommit: (f) => cmdObj('volume', f) });
    balS = makeHoriz($('#wa-bal'), { onInput: (f) => { setBalUI(f * 2 - 1); }, onCommit: (f) => cmdObj('balance', f * 2 - 1) });
    seekS = makeHoriz($('#wa-seek'), { onInput: (f) => setSeekUI(f), onCommit: (f) => { cmdObj('seek', f); } });

    // EQ sliders: preamp + 10 bands
    const wrap = $('#wa-eq-sliders');
    let html = '<div class="wa-eqband"><div class="wa-vslider" id="wa-pre"><div class="wa-vthumb"></div></div><span>PRE</span></div>';
    for (let i = 0; i < 10; i++) html += `<div class="wa-eqband"><div class="wa-vslider" data-band="${i}"><div class="wa-vthumb"></div></div><span>${EQ_FLABELS[i]}</span></div>`;
    wrap.innerHTML = html;
    preS = makeVert($('#wa-pre'), (v, fin) => { const boost = Math.round(((v + 12) / 24) * 200 + 100); fin ? cmdObj('eqPreamp', boost) : throttled('pre', () => cmdObj('eqPreamp', boost)); }); // -12..12 -> 100..300
    eqSliders = $$('#wa-eq-sliders .wa-vslider[data-band]').map((el) => makeVert(el, (v, fin) => { const a = { band: Number(el.dataset.band), val: v }; fin ? cmdObj('eqGain', a) : throttled('b' + el.dataset.band, () => cmdObj('eqGain', a)); }));

    // presets menu
    const menu = $('#wa-eq-menu');
    menu.innerHTML = Object.keys(PRESET_NAMES).map((k) => `<button data-preset="${k}">${PRESET_NAMES[k]}</button>`).join('');

    // panel toggles
    const setPanel = (id, on) => { $('#wa-' + id).hidden = !on; $('#wa-' + id + '-toggle').classList.toggle('on', on); };
    setPanel('eq', !!panels.eq); setPanel('pl', !!panels.pl);
    const togglePanel = (id) => { panels[id] = !$('#wa-' + id).hidden ? false : true; setPanel(id, panels[id]); try { localStorage.setItem('tw-mini-panels', JSON.stringify(panels)); } catch {} layoutWinamp(); };

    $('#wa-eq-toggle').addEventListener('click', () => togglePanel('eq'));
    $('#wa-pl-toggle').addEventListener('click', () => togglePanel('pl'));
    $('#wa-eq-on').addEventListener('click', () => { const on = st.eq && st.eq.enabled; cmdObj('eqEnable', !on); });
    $('#wa-eq-presets').addEventListener('click', (e) => { e.stopPropagation(); menu.hidden = !menu.hidden; });
    menu.addEventListener('click', (e) => { const b = e.target.closest('[data-preset]'); if (b) { cmdObj('eqPreset', b.dataset.preset); menu.hidden = true; } });
    document.addEventListener('mousedown', (e) => { if (!menu.hidden && !e.target.closest('#wa-eq-menu') && e.target.id !== 'wa-eq-presets') menu.hidden = true; });

    // transport + window buttons
    $('#winamp').addEventListener('click', (e) => {
      const b = e.target.closest('button'); if (!b) return;
      if (b.dataset.mcmd) { api.miniCmd && api.miniCmd(b.dataset.mcmd); return; }
      if (b.id === 'wa-min') { api.miniMinimize && api.miniMinimize(); return; }
      if (b.id === 'wa-exit') { api.miniBackToFull && api.miniBackToFull(); return; }
      if (b.id === 'wa-eject') { api.miniCmd && api.miniCmd('togglePlayerPage'); return; }
    });
  }
  const cmdObj = (cmd, arg) => api.miniCmd && api.miniCmd({ cmd, arg });

  // ---------------- Winamp UI updates ----------------
  function setVolUI(f) { const el = $('#wa-vol'); if (!el) return; el.querySelector('.wa-fill').style.width = (f * 100) + '%'; el.querySelector('.wa-thumb').style.left = (f * 100) + '%'; }
  function setBalUI(bal) { const el = $('#wa-bal'); if (!el) return; el.querySelector('.wa-thumb').style.left = (((bal + 1) / 2) * 100) + '%'; }
  function setSeekUI(f) { const el = $('#wa-seek'); if (!el) return; el.querySelector('.wa-fill').style.width = (f * 100) + '%'; el.querySelector('.wa-thumb').style.left = (f * 100) + '%'; }
  function setEqThumb(el, val) { el.querySelector('.wa-vthumb').style.top = `calc(${(1 - (val + 12) / 24) * 100}% - 3px)`; }

  function syncWinamp() {
    if (!waMode || !waBuilt) return;
    if (!volS || !volS.dragging()) setVolUI((st.volume || 0) / 100);
    if (!balS || !balS.dragging()) setBalUI((st.balance || 0) / 100);
    // EQ state
    const eq = st.eq || { enabled: false, gains: [], boost: 100 };
    $('#wa-eq-on').classList.toggle('on', !!eq.enabled);
    if (preS && !eqDragging()) {
      setEqThumb($('#wa-pre'), ((eq.boost || 100) - 100) / 200 * 24 - 12);
      eqSliders.forEach((el, i) => setEqThumb(el, eq.gains && eq.gains[i] != null ? eq.gains[i] : 0));
    }
    drawEqGraph(eq.gains || []);
    renderPlaylist();
  }
  function eqDragging() { return eqDragCount > 0; }

  function renderPlaylist() {
    const box = $('#wa-pl-list'); if (!box) return;
    const q = st.queue || [];
    const json = JSON.stringify(q);
    if (json === lastQueueJSON) return; lastQueueJSON = json;
    const cur = q.findIndex((x) => x.current);
    const list = (cur >= 0 ? q.slice(cur) : q).slice(0, 40);
    $('#wa-pl-count').textContent = q.length ? `${list.length}` : '';
    if (!list.length) { box.innerHTML = `<div class="wa-pl-empty">— empty —</div>`; return; }
    box.innerHTML = list.map((x) => `
      <div class="wa-pl-item${x.current ? ' cur' : ''}" data-qi="${x.i}">
        <span class="wa-pl-num">${x.i + 1}.</span>
        <span class="wa-pl-ttl">${esc(x.title)}${x.artist ? ' — ' + esc(x.artist) : ''}</span>
        <span class="wa-pl-dur">${esc(x.duration)}</span>
      </div>`).join('');
  }
  $('#winamp') && $('#winamp').addEventListener('click', (e) => {
    const it = e.target.closest('.wa-pl-item'); if (it) cmdObj('playQueueItem', Number(it.dataset.qi));
  });

  // EQ response curve
  function drawEqGraph(gains) {
    const cv = $('#wa-eq-graph'); if (!cv) return; const ctx = cv.getContext('2d');
    const w = cv.width, h = cv.height; ctx.clearRect(0, 0, w, h);
    const vfd = getComputedStyle(root).getPropertyValue('--wa-vfd').trim() || '#36e000';
    ctx.strokeStyle = vfd; ctx.lineWidth = 1.5; ctx.beginPath();
    for (let i = 0; i < 10; i++) {
      const g = gains[i] != null ? gains[i] : 0;
      const x = (i / 9) * (w - 2) + 1;
      const y = h / 2 - (g / 12) * (h / 2 - 2);
      i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
    }
    ctx.stroke();
  }

  // ---------------- spectrum ----------------
  let spectrum = null; const peaks = new Array(19).fill(0);
  if (api.onMiniSpectrum) api.onMiniSpectrum((a) => { spectrum = a; });
  function drawViz() {
    const cv = $('#wa-viz'); if (!cv) return; const ctx = cv.getContext('2d');
    const w = cv.width, h = cv.height; ctx.clearRect(0, 0, w, h);
    const vfd = getComputedStyle(root).getPropertyValue('--wa-vfd').trim() || '#36e000';
    const dim = getComputedStyle(root).getPropertyValue('--wa-vfd-dim').trim() || '#1c9112';
    const n = 19, bw = w / n;
    for (let i = 0; i < n; i++) {
      const v = spectrum && spectrum[i] != null ? spectrum[i] / 255 : 0;
      const bh = Math.max(0, v * h);
      peaks[i] = Math.max(bh, peaks[i] - 0.6);
      ctx.fillStyle = vfd;
      ctx.fillRect(i * bw + 0.5, h - bh, bw - 1, bh);
      if (peaks[i] > 1) { ctx.fillStyle = dim; ctx.fillRect(i * bw + 0.5, h - peaks[i] - 1, bw - 1, 1); }
    }
  }

  // ---------------- marquee ----------------
  let marqX = 0;
  function tickMarquee() {
    const span = $('#wa-song'); if (!span) return;
    const cont = span.parentElement; const tw = span.scrollWidth, cw = cont.clientWidth;
    if (tw <= cw) { span.style.transform = 'translateX(0)'; marqX = 0; return; }
    marqX -= 0.4; if (marqX < -(tw + 24)) marqX = cw;
    span.style.transform = `translateX(${marqX}px)`;
  }

  // ---------------- shared state ----------------
  function onState(s) {
    st = s; stamp = performance.now();
    applySkin(s.skin);
    applyColors(s.css);
    root.classList.toggle('no-track', !s.hasTrack);

    const key = `${s.title}|${s.artist}|${s.art}`;
    if (key !== lastKey) {
      lastKey = key;
      // modern
      $('#m-title').textContent = s.hasTrack ? s.title : 'Nothing playing';
      $('#m-artist').textContent = s.hasTrack ? s.artist : '';
      $('#m-artist').classList.toggle('linkable', !!(s.hasTrack && s.artistId));
      // winamp VFD title
      const song = $('#wa-song'); if (song) { song.textContent = s.hasTrack ? `${s.title}${s.artist ? '  —  ' + s.artist : ''}` : "TUNEWAVE  ·  it really whips the llama's ass"; marqX = 0; }
      if (s.art !== lastArt) {
        lastArt = s.art;
        const img = $('#m-art'), wrap = $('.m-art-wrap');
        if (s.art) { img.onload = () => wrap.classList.add('has-art'); img.onerror = () => { if (img.src !== s.art) img.src = s.art; }; img.src = bigArt(s.art); }
        else { img.removeAttribute('src'); wrap.classList.remove('has-art'); }
      }
    }
    // modern play/like
    setIcon($('#m-play'), s.playing ? 'pause' : 'play');
    const likeBtn = $('#m-like'); setIcon(likeBtn, s.liked ? 'heart' : 'heartOutline'); likeBtn.classList.toggle('liked', !!s.liked);
    // winamp play/like/indicators
    if (waMode) {
      const ps = $('#wa-play-svg'); if (ps) ps.innerHTML = s.playing ? '<path d="M3 1h3v10H3zM10 1h3v10h-3z"/>' : '<path d="M3 1l10 5L3 11z"/>';
      const wl = $('#wa-like'); if (wl) wl.classList.toggle('liked', !!s.liked);
      const stereo = $('#wa-stereo'); if (stereo) stereo.classList.toggle('off', !s.hasTrack);
      $('#wa-kbps').textContent = s.hasTrack ? '320 kbps' : '--- kbps';
      syncWinamp();
    }
  }

  function tick() {
    const d = st.duration || 0;
    const t = st.playing ? Math.min(d || Infinity, st.time + (performance.now() - stamp) / 1000) : st.time;
    const frac = d ? Math.min(1, t / d) : 0;
    $('.m-fill').style.width = (frac * 100) + '%';
    if (waMode) {
      $('#wa-time').textContent = st.hasTrack ? fmt(t) : '--:--';
      if (!seekS || !seekS.dragging()) setSeekUI(frac);
      drawViz();
      tickMarquee();
    }
    requestAnimationFrame(tick);
  }

  // modern click handlers
  document.addEventListener('click', (e) => {
    const b = e.target.closest('.modern button'); if (!b) return;
    if (b.dataset.mcmd) { api.miniCmd && api.miniCmd(b.dataset.mcmd); return; }
    if (b.id === 'mini-min') { api.miniMinimize && api.miniMinimize(); return; }
    if (b.id === 'mini-back' || b.id === 'mini-exit') { api.miniBackToFull && api.miniBackToFull(); return; }
  });
  $('#m-artist').addEventListener('click', () => { if ($('#m-artist').classList.contains('linkable')) api.miniCmd && api.miniCmd('artist'); });

  // Keyboard escape hatch: Esc always returns to the full player (works in either layout).
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') api.miniBackToFull && api.miniBackToFull(); });

  // apply saved skin immediately so first paint is correct
  try { const s0 = JSON.parse(localStorage.getItem('tw-settings') || '{}'); if (s0.skin) applySkin(s0.skin); } catch {}

  if (api.onMiniState) api.onMiniState(onState);
  requestAnimationFrame(tick);
})();
