// Shared logic for the desktop widgets (Now Playing + Playlist). Each widget window loads this
// with data-widget="np" or "pl" on <body>. State arrives on the same channel the mini player uses;
// controls are sent back through miniCmd (handled by the main shell).
(() => {
  const $ = (s) => document.querySelector(s);
  const $$ = (s) => [...document.querySelectorAll(s)];
  const api = window.tunewave || {};
  const C = window.TW_COLOR;
  const which = document.body.dataset.widget;

  const setIcon = (el, n) => { if (el) el.innerHTML = window.twIcon(n); };
  $$('[data-icon]').forEach((el) => setIcon(el, el.dataset.icon));

  const esc = (s) => String(s || '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const fmt = (x) => { x = Math.max(0, Math.floor(x || 0)); const m = Math.floor(x / 60), s = x % 60; return `${m}:${String(s).padStart(2, '0')}`; };
  const bigArt = (u) => u ? u.replace(/=w\d+-h\d+[^&]*$/, '=w544-h544-l90-rj').replace(/\/(hq|mq|sd)?default\.jpg/, '/maxresdefault.jpg') : '';

  // Theme from saved settings so first paint is correct.
  try {
    const s = JSON.parse(localStorage.getItem('tw-settings') || '{}');
    const t = (window.TW_THEMES || []).find((x) => x.id === s.theme);
    if (t) {
      const r = document.documentElement.style;
      r.setProperty('--bg', t.bg); r.setProperty('--surface', t.surface); r.setProperty('--elevated', t.elevated);
      r.setProperty('--hover', t.hover); r.setProperty('--text', t.text); r.setProperty('--subtext', t.subtext);
      const a = s.customAccent || t.accent;
      r.setProperty('--accent', a); r.setProperty('--on-accent', C.onColor(a));
    }
  } catch {}
  function applyColors(c) {
    if (!c) return;
    const r = document.documentElement.style;
    for (const k of ['bg', 'surface', 'elevated', 'hover', 'text', 'subtext', 'accent', 'onAccent', 'tint', 'tintStrong']) {
      if (c[k]) r.setProperty('--' + k.replace(/([A-Z])/g, '-$1').toLowerCase(), c[k]);
    }
  }

  let st = {}, stamp = performance.now(), lastKey = '', lastArt = '', lastQ = '';
  let seekDrag = false;

  const close = $('.w-close');
  if (close) close.addEventListener('click', () => api.widgetClose && api.widgetClose());

  function makeHoriz(el, onCommit, onInput) {
    const frac = (e) => { const r = el.getBoundingClientRect(); return Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)); };
    el.addEventListener('pointerdown', (e) => { if (e.button !== 0) return; seekDrag = true; el.setPointerCapture(e.pointerId); onInput && onInput(frac(e)); });
    el.addEventListener('pointermove', (e) => { if (seekDrag) onInput && onInput(frac(e)); });
    const end = (e) => { if (!seekDrag) return; seekDrag = false; onCommit && onCommit(frac(e)); };
    el.addEventListener('pointerup', end); el.addEventListener('pointercancel', end);
  }

  if (which === 'np') {
    document.addEventListener('click', (e) => { const b = e.target.closest('[data-cmd]'); if (b) api.miniCmd && api.miniCmd(b.dataset.cmd); });
    $('#np-artist').addEventListener('click', () => { if ($('#np-artist').classList.contains('linkable')) api.miniCmd && api.miniCmd('artist'); });
    makeHoriz($('.np-seek'), (f) => api.miniCmd && api.miniCmd({ cmd: 'seek', arg: f }), (f) => { $('.np-seek-fill').style.width = (f * 100) + '%'; });
  }
  if (which === 'pl') {
    $('#pl-list').addEventListener('click', (e) => { const it = e.target.closest('[data-qi]'); if (it) api.miniCmd && api.miniCmd({ cmd: 'playQueueItem', arg: Number(it.dataset.qi) }); });
  }

  function updateNp(s) {
    const key = `${s.title}|${s.artist}|${s.art}|${s.liked}`;
    if (key !== lastKey) {
      lastKey = key;
      $('#np-title').textContent = s.hasTrack ? s.title : 'Nothing playing';
      $('#np-artist').textContent = s.hasTrack ? s.artist : '';
      $('#np-artist').classList.toggle('linkable', !!(s.hasTrack && s.artistId));
      if (s.art !== lastArt) {
        lastArt = s.art;
        const img = $('#np-art'), wrap = $('.np-art');
        if (s.art) { img.onload = () => wrap.classList.add('has-art'); img.onerror = () => { if (img.src !== s.art) img.src = s.art; }; img.src = bigArt(s.art); }
        else { img.removeAttribute('src'); wrap.classList.remove('has-art'); }
      }
      setIcon($('#np-like'), s.liked ? 'heart' : 'heartOutline');
      $('#np-like').classList.toggle('liked', !!s.liked);
    }
    setIcon($('#np-play'), s.playing ? 'pause' : 'play');
    document.body.classList.toggle('no-track', !s.hasTrack);
  }

  function updatePl(s) {
    const q = s.queue || [];
    const json = JSON.stringify(q);
    if (json === lastQ) return; lastQ = json;
    const cur = q.findIndex((x) => x.current);
    const list = (cur >= 0 ? q.slice(cur) : q).slice(0, 100);
    $('#pl-count').textContent = q.length ? String(list.length) : '';
    const box = $('#pl-list');
    if (!list.length) { box.innerHTML = `<div class="pl-empty">Nothing queued</div>`; return; }
    box.innerHTML = list.map((x) => `
      <div class="pl-row${x.current ? ' cur' : ''}" data-qi="${x.i}">
        <div class="pl-thumb">${x.art ? `<img src="${esc(x.art)}" alt="">` : '<span class="pl-note" data-icon="note"></span>'}</div>
        <div class="pl-meta"><div class="pl-t">${esc(x.title)}</div><div class="pl-a">${esc(x.artist || '')}</div></div>
        <div class="pl-d">${esc(x.duration || '')}</div>
      </div>`).join('');
    $$('#pl-list .pl-note').forEach((el) => setIcon(el, 'note'));
  }

  function onState(s) {
    st = s; stamp = performance.now();
    applyColors(s.css);
    if (which === 'np') updateNp(s); else updatePl(s);
  }

  function tick() {
    if (which === 'np') {
      const d = st.duration || 0;
      const t = st.playing ? Math.min(d || Infinity, (st.time || 0) + (performance.now() - stamp) / 1000) : (st.time || 0);
      const f = d ? Math.min(1, t / d) : 0;
      if (!seekDrag) { const sf = $('.np-seek-fill'); if (sf) sf.style.width = (f * 100) + '%'; }
      const cur = $('#np-cur'), dur = $('#np-dur');
      if (cur) cur.textContent = fmt(t);
      if (dur) dur.textContent = fmt(d);
    }
    requestAnimationFrame(tick);
  }

  if (api.onMiniState) api.onMiniState(onState);
  requestAnimationFrame(tick);
})();
