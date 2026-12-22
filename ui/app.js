const $ = selector => document.querySelector(selector);
const {
  types,
  colors,
  tapes,
  stickers,
  dateKey,
  lastNDays,
  isOverdue,
  matches,
  parseQuickCapture
} = window.model;

const tauriInvoke = window.__TAURI__?.core?.invoke;
const tauriListen = window.__TAURI__?.event?.listen;

(() => {
  const qs = new URLSearchParams(location.search).get('scheme');
  if (qs === 'light' || qs === 'dark') {
    document.documentElement.dataset.theme = qs;
  } else if (!tauriInvoke) {
    try {
      const saved = localStorage.getItem('daydesk.theme');
      if (saved === 'light' || saved === 'dark') document.documentElement.dataset.theme = saved;
    } catch {}
  }
})();

const api = {
  load: () =>
    tauriInvoke
      ? tauriInvoke('load_state')
      : Promise.resolve({
          notes: [],
          storageError: '',
          glass: true,
          startup: true,
          panelMode: 'compact',
          locked: false,
          layoutMode: 'stream',
          theme: (() => {
            const qs = new URLSearchParams(location.search).get('scheme');
            if (qs === 'light' || qs === 'dark' || qs === 'auto') return qs;
            try { return localStorage.getItem('daydesk.theme') || 'auto'; } catch { return 'auto'; }
          })(),
          accent: 'default',
          fontStyle: 'editorial',
          edgeDock: false,
          version: '3.1.0'
        }),
  save: data => (tauriInvoke ? tauriInvoke('save_notes', { payload: data }) : Promise.resolve(data.notes)),
  saveMedia: (noteId, slot, ext, dataUrlStr) =>
    tauriInvoke
      ? tauriInvoke('save_media', { noteId, slot, ext, dataB64: dataUrlStr })
      : Promise.resolve(dataUrlStr),
  loadMedia: async refStr => {
    if (!refStr || !refStr.startsWith('media://') || !tauriInvoke) return refStr;
    const buf = await tauriInvoke('load_media', { refStr });
    const ext = refStr.split('.').pop()?.toLowerCase() || '';
    const mime =
      ext === 'webm'
        ? 'audio/webm'
        : ext === 'ogg'
          ? 'audio/ogg'
          : ext === 'jpg' || ext === 'jpeg'
            ? 'image/jpeg'
            : ext === 'webp'
              ? 'image/webp'
              : 'image/png';
    return URL.createObjectURL(new Blob([buf], { type: mime }));
  },
  panelMode: mode => (tauriInvoke ? tauriInvoke('set_panel_mode', { mode }) : Promise.resolve(mode)),
  setLocked: locked => (tauriInvoke ? tauriInvoke('set_locked', { locked }) : Promise.resolve(locked)),
  setEdgeDock: enabled => (tauriInvoke ? tauriInvoke('set_edge_dock', { enabled }) : Promise.resolve(enabled)),
  setRibbonOpen: open => (tauriInvoke ? tauriInvoke('set_ribbon_open', { open }) : undefined),
  startup: enabled => (tauriInvoke ? tauriInvoke('set_startup', { enabled }) : Promise.resolve()),
  setUiPrefs: (layoutMode, theme, accent, fontStyle) =>
    tauriInvoke
      ? tauriInvoke('set_ui_prefs', { prefs: { layoutMode, theme, accent, fontStyle } })
      : (() => {
          try { localStorage.setItem('daydesk.theme', theme); } catch {}
          return Promise.resolve();
        })(),
  minimize: () => (tauriInvoke ? tauriInvoke('minimize_to_tray') : undefined),
  backup: mode =>
    tauriInvoke
      ? tauriInvoke(mode === 'export' ? 'backup_export' : 'backup_restore')
      : Promise.resolve({ canceled: true }),
  exportPng: (filename, dataB64) =>
    tauriInvoke ? tauriInvoke('export_png', { filename, dataB64 }) : Promise.resolve(false),
  checkUpdates: () => (tauriInvoke ? tauriInvoke('check_updates') : undefined),
  finishUpdate: () => (tauriInvoke ? tauriInvoke('finish_update') : undefined),
  finishClose: () => (tauriInvoke ? tauriInvoke('finish_close') : undefined),
  listen: (name, fn) => {
    if (tauriListen) tauriListen(name, event => fn(event.payload));
  }
};

const mediaUrls = new Map();
async function resolveMedia(refStr) {
  if (!refStr) return '';
  if (refStr.startsWith('data:') || refStr.startsWith('blob:')) return refStr;
  if (mediaUrls.has(refStr)) return mediaUrls.get(refStr);
  const url = await api.loadMedia(refStr);
  mediaUrls.set(refStr, url);
  return url;
}

let notes = [];
let view = 'Today';
let current;
let recorder;
let recording;
let busy = false;
let loading = true;
let dirty = false;
let timer;
let saving = Promise.resolve(true);
let enter = true;
let toastTimer;
let panelMode = 'compact';
let layoutMode = 'stream';
let locked = false;
let edgeDock = false;
let ribbonCollapseTimer;
let activeTheme = 'auto';
let activeAccent = 'default';
let activeFont = 'editorial';
let zenNoteId = null;

const focusTimers = new Map();
const home = $('#home');
const editor = $('#editor');
const preferences = $('#preferences');

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function button(text, click, className) {
  const node = element('button', text, className);
  node.type = 'button';
  node.addEventListener('click', click);
  return node;
}

function status(text, error = false) {
  const el = $('#status');
  if (el) {
    el.textContent = text;
    el.classList.toggle('error', error);
  }
  if (error) toast(text, null, true);
}

function setSwitch(el, checked) {
  if (!el) return;
  el.setAttribute('aria-checked', String(Boolean(checked)));
}
function getSwitch(el) {
  return el?.getAttribute('aria-checked') === 'true';
}

// ===== Apple Liquid Glass Spring Slider Physics Engine & Live Clock =====
const reduceMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const activeSliders = [];

function createGlassSlider(container, extraClass = '') {
  if (!container) return null;
  const el = element('span', '', `glass-slider ${extraClass}`.trim());
  el.setAttribute('aria-hidden', 'true');
  container.prepend(el);

  const state = {
    cx: 0, cy: 0, cw: 0, ch: 0,
    tx: 0, ty: 0, tw: 0, th: 0,
    vx: 0, vy: 0, vw: 0, vh: 0,
    initialized: false,
    raf: 0,
    lastTarget: null
  };

  function paint(stretchX = 1, stretchY = 1) {
    el.style.setProperty('--sx', state.cx.toFixed(2) + 'px');
    el.style.setProperty('--sy', state.cy.toFixed(2) + 'px');
    el.style.setProperty('--sw', Math.max(0, state.cw).toFixed(2) + 'px');
    el.style.setProperty('--sh', Math.max(0, state.ch).toFixed(2) + 'px');
    el.style.setProperty('--stretch-x', stretchX.toFixed(4));
    el.style.setProperty('--stretch-y', stretchY.toFixed(4));
    el.style.setProperty('--so', state.cw > 1 ? '1' : '0');
  }

  function moveTo(targetEl, immediate = false) {
    if (!targetEl) return;
    state.lastTarget = targetEl;
    const tw = targetEl.offsetWidth;
    const th = targetEl.offsetHeight;
    if (tw <= 0 || th <= 0) return;

    const tx = targetEl.offsetLeft;
    const ty = targetEl.offsetTop;
    state.tx = tx;
    state.ty = ty;
    state.tw = tw;
    state.th = th;

    if (!state.initialized || immediate || reduceMotion()) {
      cancelAnimationFrame(state.raf);
      state.raf = 0;
      state.cx = tx; state.cy = ty; state.cw = tw; state.ch = th;
      state.vx = 0; state.vy = 0; state.vw = 0; state.vh = 0;
      state.initialized = true;
      el.classList.remove('is-sliding');
      paint(1, 1);
      return;
    }

    if (state.raf) return;
    let last = performance.now();
    const stiffness = 350;
    const damping = 26;
    el.classList.add('is-sliding');

    const step = now => {
      const dt = Math.min(0.032, Math.max(0.004, (now - last) / 1000));
      last = now;

      const ax = (state.tx - state.cx) * stiffness - state.vx * damping;
      const ay = (state.ty - state.cy) * stiffness - state.vy * damping;
      const aw = (state.tw - state.cw) * stiffness - state.vw * damping;
      const ah = (state.th - state.ch) * stiffness - state.vh * damping;

      state.vx += ax * dt; state.cx += state.vx * dt;
      state.vy += ay * dt; state.cy += state.vy * dt;
      state.vw += aw * dt; state.cw += state.vw * dt;
      state.vh += ah * dt; state.ch += state.vh * dt;

      const dist =
        Math.abs(state.tx - state.cx) +
        Math.abs(state.ty - state.cy) +
        Math.abs(state.tw - state.cw) +
        Math.abs(state.th - state.ch);
      const speed = Math.abs(state.vx) + Math.abs(state.vy) + Math.abs(state.vw) + Math.abs(state.vh);

      if (dist < 0.25 && speed < 2.2) {
        state.cx = state.tx; state.cy = state.ty; state.cw = state.tw; state.ch = state.th;
        state.vx = 0; state.vy = 0; state.vw = 0; state.vh = 0;
        state.raf = 0;
        el.classList.remove('is-sliding');
        paint(1, 1);
        return;
      }

      const stretchX = 1 + Math.min(0.18, Math.abs(state.vx) / 1500);
      const stretchY = 1 / Math.sqrt(stretchX);
      paint(stretchX, stretchY);
      state.raf = requestAnimationFrame(step);
    };
    state.raf = requestAnimationFrame(step);
  }

  function sync(immediate = true) {
    if (state.lastTarget) moveTo(state.lastTarget, immediate);
  }

  const ctrl = { el, moveTo, sync };
  activeSliders.push(ctrl);
  return ctrl;
}

function syncAllSliders(immediate = true) {
  for (const s of activeSliders) s.sync(immediate);
}

function updateClock() {
  const now = new Date();
  const h24 = now.getHours();
  const mins = String(now.getMinutes()).padStart(2, '0');
  const secs = String(now.getSeconds()).padStart(2, '0');
  const ampm = h24 >= 12 ? 'PM' : 'AM';
  const h12 = h24 % 12 || 12;

  if ($('#bar-clock')) $('#bar-clock').textContent = `${h12}:${mins} ${ampm}`;
  if ($('#sidebar-clock')) $('#sidebar-clock').textContent = `${h12}:${mins} ${ampm}`;
  if ($('#clock-hm')) $('#clock-hm').textContent = `${h12}:${mins}`;
  if ($('#clock-sec')) $('#clock-sec').textContent = `:${secs}`;
  if ($('#clock-ampm')) $('#clock-ampm').textContent = ampm;
}

const scrollEl = $('#main-scroll');
scrollEl?.addEventListener('scroll', () => {
  document.body.classList.toggle('is-scrolled', scrollEl.scrollTop > 8);
}, { passive: true });

window.addEventListener('resize', () => syncAllSliders(true));

let cardSlideDir = '';
let navSlider;
let sidebarSlider;
let ambientSlider;
let layoutSlider;

// Real-time Liquid Glass Pointer Specular Caustics (.interactive())
(() => {
  let activeEl = null;
  let rafId = 0;
  let lastX = 0;
  let lastY = 0;

  function paintGlint() {
    rafId = 0;
    if (!activeEl || reduceMotion()) return;
    const rect = activeEl.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const x = ((lastX - rect.left) / rect.width) * 100;
    const y = ((lastY - rect.top) / rect.height) * 100;
    activeEl.style.setProperty('--gx', x.toFixed(1) + '%');
    activeEl.style.setProperty('--gy', y.toFixed(1) + '%');
    activeEl.style.setProperty('--glint-o', '1');
  }

  document.addEventListener(
    'pointermove',
    e => {
      if (reduceMotion()) return;
      const target = e.target?.closest?.('.glass-interactive');
      if (target !== activeEl) {
        activeEl?.style.setProperty('--glint-o', '0');
        activeEl = target || null;
      }
      if (!activeEl) return;
      lastX = e.clientX;
      lastY = e.clientY;
      if (!rafId) rafId = requestAnimationFrame(paintGlint);
    },
    { passive: true }
  );

  document.addEventListener('pointerleave', () => {
    activeEl?.style.setProperty('--glint-o', '0');
    activeEl = null;
  });
})();

// ===== Offline Procedural Cozy Focus Audio Engine =====
const ambient = {
  mode: 'off',
  volume: 0.38,
  ctx: null,
  gain: null,
  source: null,
  lfo: null
};

function stopAmbient() {
  try {
    ambient.source?.stop();
    ambient.lfo?.stop();
  } catch {}
  ambient.source = null;
  ambient.lfo = null;
}

ambientSlider = createGlassSlider($('#ambient-modes'), 'mode-slider');
function setAmbientMode(mode) {
  ambient.mode = mode;
  let activeBtn = null;
  for (const b of $('#ambient-modes').querySelectorAll('button[data-sound]')) {
    const match = b.dataset.sound === mode;
    b.setAttribute('aria-pressed', String(match));
    if (match) activeBtn = b;
  }
  ambientSlider?.moveTo(activeBtn, false);
  const btn = $('#ambient-btn');
  const active = mode !== 'off';
  btn.setAttribute('aria-pressed', String(active));
  btn.classList.toggle('spinning', active);
  stopAmbient();
  if (!active) return;

  try {
    if (!ambient.ctx) {
      ambient.ctx = new AudioContext();
      ambient.gain = ambient.ctx.createGain();
      ambient.gain.gain.value = ambient.volume * 0.42;
      ambient.gain.connect(ambient.ctx.destination);
    }
    if (ambient.ctx.state === 'suspended') ambient.ctx.resume();

    const ctx = ambient.ctx;
    const len = ctx.sampleRate * 3;
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);

    if (mode === 'brown') {
      let last = 0;
      for (let i = 0; i < len; i++) {
        const white = Math.random() * 2 - 1;
        last = (last + 0.02 * white) / 1.02;
        data[i] = last * 3.2;
      }
    } else if (mode === 'rain') {
      let b0 = 0, b1 = 0, b2 = 0;
      for (let i = 0; i < len; i++) {
        const w = Math.random() * 2 - 1;
        b0 = 0.997 * b0 + w * 0.029;
        b1 = 0.985 * b1 + w * 0.032;
        b2 = 0.95 * b2 + w * 0.048;
        data[i] = (b0 + b1 + b2 + w * 0.12) * 0.36;
      }
    } else if (mode === 'fire') {
      let low = 0;
      for (let i = 0; i < len; i++) {
        const w = Math.random() * 2 - 1;
        low = (low + 0.015 * w) / 1.015;
        const crackle = Math.random() < 0.0018 ? (Math.random() * 2 - 1) * 0.85 : 0;
        data[i] = low * 2.5 + crackle;
      }
    }

    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.loop = true;

    const filter = ctx.createBiquadFilter();
    if (mode === 'brown') {
      filter.type = 'lowpass';
      filter.frequency.value = 320;
      src.connect(filter);
      filter.connect(ambient.gain);
    } else if (mode === 'rain') {
      filter.type = 'bandpass';
      filter.frequency.value = 1150;
      filter.Q.value = 0.55;
      const lfo = ctx.createOscillator();
      const lfoGain = ctx.createGain();
      lfo.frequency.value = 0.16;
      lfoGain.gain.value = 260;
      lfo.connect(lfoGain);
      lfoGain.connect(filter.frequency);
      lfo.start();
      ambient.lfo = lfo;
      src.connect(filter);
      filter.connect(ambient.gain);
    } else {
      filter.type = 'lowpass';
      filter.frequency.value = 1900;
      src.connect(filter);
      filter.connect(ambient.gain);
    }
    src.start();
    ambient.source = src;
  } catch {
    status('Could not initialize cozy audio.', true);
  }
}

$('#ambient-btn').onclick = e => {
  e.stopPropagation();
  const pop = $('#ambient-pop');
  pop.hidden = !pop.hidden;
  if (!pop.hidden) {
    const active = $('#ambient-modes').querySelector('button[aria-pressed="true"]');
    requestAnimationFrame(() => ambientSlider?.moveTo(active, true));
  }
};
$('#ambient-modes').onclick = e => {
  const btn = e.target.closest('button[data-sound]');
  if (btn) setAmbientMode(btn.dataset.sound);
};
$('#ambient-vol').oninput = e => {
  ambient.volume = Number(e.target.value) / 100;
  if (ambient.gain && ambient.ctx) {
    ambient.gain.gain.setTargetAtTime(ambient.volume * 0.42, ambient.ctx.currentTime, 0.05);
  }
};
document.addEventListener('click', e => {
  const pop = $('#ambient-pop');
  if (!pop.hidden && !pop.contains(e.target) && !$('#ambient-btn').contains(e.target)) {
    pop.hidden = true;
  }
});

// ===== Harmonic Chime & Accessibility Audio Cue =====
function playBellChime() {
  try {
    const ctx = new AudioContext();
    const now = ctx.currentTime;
    for (const [freq, gainVal, dur] of [
      [528, 0.14, 1.3],
      [1056, 0.06, 0.9]
    ]) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now);
      gain.gain.setValueAtTime(0.001, now);
      gain.gain.exponentialRampToValueAtTime(gainVal, now + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + dur);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + dur + 0.05);
    }
    setTimeout(() => ctx.close(), 1600);
  } catch {}
}

function flush() {
  clearTimeout(timer);
  if (!dirty) return saving;
  dirty = false;
  const data = structuredClone({ version: 1, notes });
  saving = saving.then(async () => {
    try {
      await api.save(data);
      if (!dirty && !recording) status('Saved on this device');
      return true;
    } catch (error) {
      dirty = true;
      status(error?.message || String(error), true);
      return false;
    }
  });
  return saving;
}

function changed(note) {
  if (note) note.updated = Date.now();
  dirty = true;
  if (!recording) status('Saving…');
  clearTimeout(timer);
  timer = setTimeout(flush, 240);
}

function show(section) {
  for (const panel of [home, editor, preferences]) panel.hidden = panel !== section;
  if (scrollEl) scrollEl.scrollTop = 0;
  document.body.classList.remove('is-scrolled');
  const dockShell = $('#dock-shell');
  if (dockShell) dockShell.hidden = section === editor || section === preferences || panelMode === 'peek';
  requestAnimationFrame(() => syncAllSliders(true));
}

function homeView() {
  if (recording || busy) return;
  current = undefined;
  show(home);
  enter = true;
  renderHome();
}

function formatClock(secs) {
  const m = String(Math.floor(secs / 60)).padStart(2, '0');
  const s = String(secs % 60).padStart(2, '0');
  return `${m}:${s}`;
}

function calcStreak(habitDates, today) {
  const set = new Set(habitDates || []);
  let streak = 0;
  const d = new Date();
  if (!set.has(today)) d.setDate(d.getDate() - 1);
  for (let i = 0; i < 60; i++) {
    const key = dateKey(d);
    if (!set.has(key)) break;
    streak++;
    d.setDate(d.getDate() - 1);
  }
  return streak;
}

function sortNotes(list) {
  return list.sort((a, b) => {
    if (Number(b.pinned) !== Number(a.pinned)) return Number(b.pinned) - Number(a.pinned);
    if (layoutMode === 'pinboard' && (a.order != null || b.order != null)) {
      return (a.order ?? Number.MAX_SAFE_INTEGER) - (b.order ?? Number.MAX_SAFE_INTEGER) || b.updated - a.updated;
    }
    return b.updated - a.updated;
  });
}

function formatMetaDate() {
  return new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric' }).format(new Date());
}

function updateHero(entries, today) {
  $('#date').textContent = formatMetaDate(today);
  $('#heading').textContent = view;

  const tasks = entries.flatMap(note => note.items);
  const doneCount = tasks.filter(item => item.done).length;
  const pct = tasks.length ? Math.round((doneCount / tasks.length) * 100) : entries.length ? 100 : 0;
  const circumference = 106.8;
  $('#ring-fill').style.strokeDashoffset = String(circumference - (circumference * pct) / 100);
  $('#ring-pct').textContent = tasks.length ? pct + '%' : String(entries.length);

  const allDone = view === 'Today' && tasks.length > 0 && doneCount === tasks.length;
  $('#summary').textContent =
    view === 'Today' && tasks.length
      ? `${doneCount} of ${tasks.length} tasks complete`
      : `${entries.length} ${entries.length === 1 ? 'note' : 'notes'}`;
  $('#done-stamp').hidden = !allDone;

  const peek = $('#peek-next');
  if (panelMode === 'peek') {
    const todayEntries = notes.filter(n => matches(n, 'Today', '', today));
    const nextNote = sortNotes([...todayEntries])[0];
    if (nextNote) {
      const nextTask = nextNote.items.find(i => !i.done && i.text.trim());
      peek.textContent = nextTask
        ? `Next: ${nextTask.text} (${nextNote.title || 'Checklist'})`
        : `Next: ${nextNote.title || 'Untitled ' + nextNote.type.toLowerCase()}`;
    } else {
      peek.textContent = 'All caught up for today — add a reminder above';
    }
    peek.hidden = false;
  } else {
    peek.hidden = true;
  }
}

function renderRollover(today) {
  const banner = $('#rollover-banner');
  const overdue = notes.filter(n => isOverdue(n, today));
  if (view !== 'Today' || !overdue.length) {
    banner.hidden = true;
    banner.replaceChildren();
    return;
  }
  banner.hidden = false;
  banner.replaceChildren(
    element('span', `${overdue.length} unfinished from earlier`),
    button('Move to Today', () => {
      const prev = overdue.map(n => [n, n.due]);
      for (const n of overdue) {
        n.due = today;
        n.updated = Date.now();
      }
      changed();
      renderHome();
      toast(`Moved ${overdue.length} to Today`, () => {
        for (const [n, d] of prev) n.due = d;
        changed();
        renderHome();
      });
    }, 'btn btn--tinted btn--glass glass-interactive btn--sm')
  );
}

const navSpecs = [
  ['Today', '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="17" rx="3"/><path d="M8 2v4M16 2v4M3 10h18"/><circle cx="12" cy="15" r="2"/></svg>'],
  ['Notes', '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 3h9l5 5v13a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z"/><path d="M14 3v5h5M9 13h6M9 17h4"/></svg>'],
  ['Archive', '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="5" rx="1.5"/><path d="M5 9v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V9M10 13h4"/></svg>'],
  ['Trash', '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6h16M10 6V4h4v2M7 6v14a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2V6"/></svg>']
];
const viewNames = navSpecs.map(([n]) => n);
const navEl = $('#nav');
const sideNavEl = $('#sidebar-nav');
navSlider = createGlassSlider(navEl, 'tab-slider');
sidebarSlider = createGlassSlider(sideNavEl, 'sidebar-slider');

for (const [name, iconSvg] of navSpecs) {
  const tab = button('', () => selectView(name), 'tab');
  tab.dataset.view = name;
  tab.innerHTML = iconSvg;
  tab.append(element('span', name));
  navEl.append(tab);

  if (sideNavEl) {
    const sItem = button('', () => selectView(name), 'sidebar-item');
    sItem.dataset.view = name;
    sItem.innerHTML = iconSvg;
    sItem.append(element('span', name));
    sideNavEl.append(sItem);
  }
}

navEl.addEventListener('pointermove', e => {
  if ((e.buttons & 1) === 0) return;
  const hit = document.elementFromPoint(e.clientX, e.clientY)?.closest('#nav button[data-view]');
  if (hit && hit.dataset.view !== view) selectView(hit.dataset.view);
});

function selectView(nextView) {
  const prevIdx = viewNames.indexOf(view);
  const nextIdx = viewNames.indexOf(nextView);
  if (prevIdx !== -1 && nextIdx !== -1 && nextIdx !== prevIdx) {
    cardSlideDir = nextIdx > prevIdx ? 'slide-next' : 'slide-prev';
  }
  view = nextView;
  $('#search').value = '';
  enter = true;
  if (home.hidden) show(home);
  renderHome();
}

function renderHome() {
  const today = dateKey(new Date());
  const weekDays = lastNDays(7);
  const query = $('#search').value;
  const entries = sortNotes(notes.filter(note => matches(note, view, query, today)));
  updateHero(entries, today);
  renderRollover(today);

  let activeTab = null;
  for (const tab of navEl.querySelectorAll('button[data-view]')) {
    const active = tab.dataset.view === view;
    if (active) {
      tab.setAttribute('aria-current', 'page');
      activeTab = tab;
    } else {
      tab.removeAttribute('aria-current');
    }
  }
  let activeSideItem = null;
  for (const sItem of document.querySelectorAll('#sidebar-nav .sidebar-item')) {
    const active = sItem.dataset.view === view;
    if (active) {
      sItem.setAttribute('aria-current', 'page');
      activeSideItem = sItem;
    } else {
      sItem.removeAttribute('aria-current');
    }
  }
  if (activeTab) navSlider?.moveTo(activeTab, false);
  if (activeSideItem) sidebarSlider?.moveTo(activeSideItem, false);

  $('#layout-badge').hidden = !(panelMode === 'expanded' && layoutMode === 'pinboard');
  const cards = $('#cards');
  cards.classList.remove('slide-next', 'slide-prev');
  cards.replaceChildren();
  if (cardSlideDir) {
    void cards.offsetWidth;
    cards.classList.add(cardSlideDir);
    cardSlideDir = '';
  }
  $('#collection').textContent = query.trim() ? 'Search Results' : view === 'Today' ? 'Scheduled' : view;

  if (!entries.length) {
    const emptyWrap = element('div', '', 'empty-state');
    const message = query.trim()
      ? 'No matching notes found.'
      : {
          Today: 'Nothing scheduled for today.',
          Notes: 'No notes yet.',
          Archive: 'No archived notes.',
          Trash: 'Trash is empty.'
        }[view];
    emptyWrap.append(element('p', message, 't-subhead t-secondary'));
    if (!query.trim() && (view === 'Today' || view === 'Notes')) {
      emptyWrap.append(button('New Note', () => create('Text'), 'btn btn--tinted btn--glass glass-interactive btn--sm'));
    }
    cards.append(emptyWrap);
    enter = false;
    return;
  }

  for (const [index, note] of entries.entries()) {
    const entry = element('article', '', 'note-entry glass-interactive');
    entry.dataset.color = note.color || 'cream';

    const card = button('', () => openNote(note, entry), 'card-main');
    card.dataset.noteId = note.id;

    const head = element('div', '', 'card-head');
    const titleWrap = element('div', '', 'card-title-wrap');
    titleWrap.append(element('span', '', 'color-dot'), element('strong', note.title || 'Untitled ' + note.type.toLowerCase(), 'card-title'));
    head.append(titleWrap);
    if (note.pinned) {
      const pinEl = element('span', 'Pinned', 'pin-indicator');
      head.append(pinEl);
    }
    card.append(head);

    const details = [note.type];
    if (note.due) details.push(isOverdue(note, today) ? 'Overdue · ' + note.due : note.due);
    if (note.items.length) {
      details.push(`${note.items.filter(item => item.done).length}/${note.items.length} done`);
    }
    card.append(element('small', details.join(' · '), 'card-meta'));

    const snippet = note.body || (view !== 'Today' ? note.items.find(item => item.text)?.text : '');
    if (snippet) card.append(element('div', snippet, 'card-snippet'));

    if (note.priority || note.labels.length || note.sticker) {
      const badges = element('div', '', 'card-badges');
      if (note.priority) {
        const prioText = note.priority === 'high' ? '! High' : note.priority === 'med' ? 'Medium' : 'Low';
        badges.append(element('span', prioText, `pill prio-${note.priority}`));
      }
      if (note.sticker) badges.append(element('span', note.sticker, 'pill'));
      for (const lbl of note.labels.slice(0, 4)) badges.append(element('span', '#' + lbl, 'pill'));
      card.append(badges);
    }

    if (note.image) {
      const frame = element('div', '', 'polaroid');
      const img = element('img');
      img.alt = 'Drawing preview';
      resolveMedia(note.image).then(src => { if (src) img.src = src; }).catch(() => {});
      frame.append(img);
      card.append(frame);
    }

    entry.append(card);

    // Accessible 7-Day Habit Row (>= 20px Desktop Targets)
    if (note.habitEnabled) {
      note.habitDates ||= [];
      const row = element('div', '', 'habit-chain');
      const streak = calcStreak(note.habitDates, today);
      row.append(element('span', streak ? `${streak}d streak` : '7-day habit', 'habit-label'));
      const pearls = element('div', '', 'habit-pearls');
      for (const dKey of weekDays) {
        const lit = note.habitDates.includes(dKey);
        const pearl = button('', e => {
          e.stopPropagation();
          if (note.habitDates.includes(dKey)) {
            note.habitDates = note.habitDates.filter(d => d !== dKey);
          } else {
            note.habitDates.push(dKey);
          }
          changed(note);
          renderHome();
        }, `pearl${lit ? ' lit' : ''}${dKey === today ? ' today' : ''}`);
        pearl.title = dKey === today ? 'Today' : dKey;
        pearl.setAttribute('aria-pressed', String(lit));
        pearl.setAttribute('aria-label', `Mark habit ${dKey}`);
        pearls.append(pearl);
      }
      row.append(pearls);
      entry.append(row);
    }

    // Inline Today Checkboxes
    if (view === 'Today' && note.items.length) {
      const active = note.items.filter(item => item.text.trim() && !item.done);
      const preview = element('div', '', 'widget-tasks');
      for (const item of active.slice(0, 3)) {
        const checkbox = element('input');
        checkbox.type = 'checkbox';
        const task = field(item.text, checkbox);
        checkbox.onchange = () => {
          item.done = checkbox.checked;
          changed(note);
          task.classList.add('completing');
          setTimeout(() => {
            renderHome();
            cards.querySelector('[data-note-id="' + note.id + '"]')?.focus();
          }, 210);
        };
        preview.append(task);
      }
      if (active.length > 3) preview.append(element('small', active.length - 3 + ' more remaining', 't-caption-1 t-secondary'));
      if (preview.childElementCount) entry.append(preview);
    }

    // Focus Timer
    if (note.status === 'active') {
      const ft = focusTimers.get(note.id) || { remainingSec: 25 * 60, totalSec: 25 * 60, running: false };
      const focusRow = element('div', '', 'card-focus');
      focusRow.dataset.focusNoteId = note.id;
      const clock = element('span', (ft.running ? 'Focusing · ' : 'Focus · ') + formatClock(ft.remainingSec), 'focus-clock');
      const btns = element('div', '', 'focus-btns');
      const toggle = button(ft.running ? 'Pause' : 'Start', e => {
        e.stopPropagation();
        const cur = focusTimers.get(note.id) || { remainingSec: 25 * 60, totalSec: 25 * 60, running: false };
        if (cur.remainingSec <= 0) cur.remainingSec = cur.totalSec;
        cur.running = !cur.running;
        focusTimers.set(note.id, cur);
        renderHome();
      }, 'btn btn--tinted btn--sm');
      const zenBtn = button('Focus', e => {
        e.stopPropagation();
        openZen(note);
      }, 'btn btn--plain btn--sm');
      zenBtn.title = 'Open focus timer view';
      const reset = button('Reset', e => {
        e.stopPropagation();
        focusTimers.delete(note.id);
        renderHome();
      }, 'btn btn--plain btn--sm');
      btns.append(toggle, zenBtn);
      if (ft.remainingSec < ft.totalSec || ft.running) btns.append(reset);
      const bar = element('div', '', 'focus-bar');
      const fill = element('div', '', 'focus-fill');
      fill.style.width = (((ft.totalSec - ft.remainingSec) / ft.totalSec) * 100).toFixed(1) + '%';
      bar.append(fill);
      focusRow.append(clock, btns, bar);
      entry.append(focusRow);
    }

    // Accessible Non-Gesture Action Alternatives (accessibility.md › Mobility)
    const footerActions = element('div', '', 'card-footer-actions');
    if (note.status === 'active') {
      footerActions.append(
        button('Archive', e => { e.stopPropagation(); moveNote(note, 'archive', 'Archived'); }, 'card-action-btn'),
        button('Trash', e => { e.stopPropagation(); moveNote(note, 'trash', 'Moved to Trash'); }, 'card-action-btn danger')
      );
    } else if (note.status === 'archive') {
      footerActions.append(
        button('Restore', e => { e.stopPropagation(); moveNote(note, 'active', 'Restored'); }, 'card-action-btn'),
        button('Trash', e => { e.stopPropagation(); moveNote(note, 'trash', 'Moved to Trash'); }, 'card-action-btn danger')
      );
    } else {
      footerActions.append(
        button('Restore', e => { e.stopPropagation(); moveNote(note, 'active', 'Restored'); }, 'card-action-btn'),
        button('Delete', e => {
          e.stopPropagation();
          if (busy || recording || !confirm('Delete this note permanently?')) return;
          notes = notes.filter(entry => entry.id !== note.id);
          changed();
          renderHome();
        }, 'card-action-btn danger')
      );
    }
    entry.append(footerActions);

    const wrap = swipable(entry, note, index);
    if (panelMode === 'expanded' && layoutMode === 'pinboard' && note.status === 'active') {
      entry.draggable = true;
      entry.ondragstart = e => {
        e.dataTransfer.setData('text/plain', note.id);
        e.dataTransfer.effectAllowed = 'move';
      };
      entry.ondragover = e => {
        e.preventDefault();
        entry.classList.add('drag-over');
      };
      entry.ondragleave = () => entry.classList.remove('drag-over');
      entry.ondrop = e => {
        e.preventDefault();
        entry.classList.remove('drag-over');
        const fromId = e.dataTransfer.getData('text/plain');
        if (!fromId || fromId === note.id) return;
        const activeIds = entries.map(n => n.id);
        const fromIdx = activeIds.indexOf(fromId);
        const toIdx = activeIds.indexOf(note.id);
        if (fromIdx < 0 || toIdx < 0) return;
        activeIds.splice(toIdx, 0, activeIds.splice(fromIdx, 1)[0]);
        activeIds.forEach((id, i) => {
          const found = notes.find(n => n.id === id);
          if (found) found.order = i;
        });
        changed();
        renderHome();
      };
    }
    cards.append(wrap);
  }
  enter = false;
}

// ===== Zen Spotlight Mode =====
function syncZen() {
  if (!zenNoteId) return;
  const note = notes.find(n => n.id === zenNoteId);
  if (!note) return closeZen();
  const ft = focusTimers.get(zenNoteId) || { remainingSec: 25 * 60, totalSec: 25 * 60, running: true };
  $('#zen-title').textContent = note.title || 'Untitled ' + note.type.toLowerCase();
  $('#zen-time').textContent = formatClock(ft.remainingSec);
  $('#zen-toggle').textContent = ft.running ? 'Pause' : 'Resume';
  const circ = 314.16;
  const prog = circ * (1 - ft.remainingSec / ft.totalSec);
  $('#zen-progress').style.strokeDashoffset = String(prog);
}

function openZen(note) {
  zenNoteId = note.id;
  const cur = focusTimers.get(note.id) || { remainingSec: 25 * 60, totalSec: 25 * 60, running: true };
  if (cur.remainingSec <= 0) cur.remainingSec = cur.totalSec;
  cur.running = true;
  focusTimers.set(note.id, cur);
  $('#zen-overlay').hidden = false;
  syncZen();
}

function closeZen() {
  zenNoteId = null;
  $('#zen-overlay').hidden = true;
  if (!home.hidden) renderHome();
}

$('#zen-toggle').onclick = () => {
  if (!zenNoteId) return;
  const cur = focusTimers.get(zenNoteId);
  if (cur) cur.running = !cur.running;
  syncZen();
};
$('#zen-exit').onclick = closeZen;
$('#zen-complete').onclick = () => {
  if (!zenNoteId) return;
  const note = notes.find(n => n.id === zenNoteId);
  if (note) {
    if (note.items.length) note.items.forEach(i => { i.done = true; });
    if (note.habitEnabled) {
      const t = dateKey(new Date());
      note.habitDates ||= [];
      if (!note.habitDates.includes(t)) note.habitDates.push(t);
    }
    changed(note);
  }
  focusTimers.delete(zenNoteId);
  playBellChime();
  closeZen();
  toast('Focus task completed');
};

function create(type) {
  if (loading || recording || busy) return;
  closeComposeMenu();
  if (view === 'Trash' || view === 'Archive') view = 'Notes';
  $('#search').value = '';
  const note = {
    id: crypto.randomUUID(),
    type,
    title: '',
    body: '',
    items: [],
    labels: [],
    color: 'cream',
    due: view === 'Today' ? dateKey(new Date()) : '',
    pinned: false,
    status: 'active',
    image: '',
    imageBase: '',
    audio: '',
    updated: Date.now(),
    priority: '',
    backdrop: 'vellum',
    sticker: '',
    tape: '',
    habitEnabled: false,
    habitDates: []
  };
  notes.push(note);
  changed(note);
  openNote(note);
  if (type === 'List') $('.checklist-add')?.click();
  else $('.editor-title')?.focus();
}

function openNote(note, sourceEl) {
  current = note;
  if (sourceEl) {
    const r = sourceEl.getBoundingClientRect();
    const pct = Math.max(15, Math.min(85, ((r.top + r.height / 2) / window.innerHeight) * 100));
    editor.style.setProperty('--unfold-y', pct.toFixed(0) + '%');
  } else {
    editor.style.setProperty('--unfold-y', '35%');
  }
  renderEditor();
  editor.classList.remove('unfolding');
  void editor.offsetWidth;
  editor.classList.add('unfolding');
  show(editor);
}

function field(label, node) {
  const wrapper = element('label', label);
  wrapper.append(node);
  return wrapper;
}

function input(type, value, onInput) {
  const node = element('input');
  node.type = type;
  node.value = value;
  node.addEventListener('input', () => onInput(node.value));
  return node;
}

function renderEditor() {
  const note = current;
  editor.onkeydown = null;
  editor.onpaste = null;
  const headerBar = element('div', '', 'editor-header');
  const back = button('', homeView, 'btn btn--plain back-btn back');
  back.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m15 18-6-6 6-6"/></svg><span>Back</span>';
  back.disabled = Boolean(recording);
  const doneBtn = button('Done', () => flush().then(homeView), 'btn btn--prominent btn--sm');
  headerBar.append(back, element('span', note.type + ' Note', 't-headline'), doneBtn);

  const card = element('div', '', 'card editor-card');
  card.dataset.color = note.color;
  editor.replaceChildren(headerBar, card);

  const title = input('text', note.title, value => {
    note.title = value;
    changed(note);
  });
  title.className = 'editor-title';
  title.placeholder = 'Title';

  const body = element('textarea');
  body.value = note.body;
  body.placeholder = 'Write a note… (type #tags to organize)';
  body.addEventListener('input', () => {
    note.body = body.value;
    const foundTags = [...body.value.matchAll(/(?:^|\s)#([a-z0-9_-]+)/gi)].map(m => m[1].toLowerCase());
    if (foundTags.length) note.labels = [...new Set([...note.labels, ...foundTags])];
    changed(note);
  });

  const titleLbl = element('label', 'Title', 'editor-field-label');
  titleLbl.append(title);
  const bodyLbl = element('label', note.type === 'Text' ? 'Note' : 'Details', 'editor-field-label');
  bodyLbl.append(body);
  card.append(titleLbl, bodyLbl);

  if (note.type === 'List') checklist(card, note);
  if (note.type === 'Drawing') drawing(card, note);
  if (note.type === 'Audio') audio(card, note);

  const metaGrid = element('div', '', 'editor-grid2');
  const prioSelect = element('select');
  for (const [val, lbl] of [['', 'None'], ['high', 'High'], ['med', 'Medium'], ['low', 'Low']]) {
    const opt = element('option', lbl);
    opt.value = val;
    prioSelect.append(opt);
  }
  prioSelect.value = note.priority || '';
  prioSelect.onchange = () => { note.priority = prioSelect.value; changed(note); };

  const dueField = element('label', 'Due Date', 'editor-field-label');
  dueField.append(input('date', note.due, value => { note.due = value; changed(note); }));
  const prioField = element('label', 'Priority', 'editor-field-label');
  prioField.append(prioSelect);
  metaGrid.append(dueField, prioField);

  const habitRow = element('div', '', 'list-row');
  habitRow.style.padding = '8px 0';
  const habitCopy = element('span', 'Track 7-Day Habit', 't-subhead');
  const habitSwitch = button('', () => {
    note.habitEnabled = !note.habitEnabled;
    note.habitDates ||= [];
    setSwitch(habitSwitch, note.habitEnabled);
    changed(note);
  }, 'switch');
  habitSwitch.setAttribute('role', 'switch');
  habitSwitch.setAttribute('aria-label', 'Track 7-Day Habit');
  setSwitch(habitSwitch, Boolean(note.habitEnabled));
  habitRow.append(habitCopy, habitSwitch);

  const tagsField = element('label', 'Tags (comma-separated)', 'editor-field-label');
  tagsField.append(
    input('text', note.labels.join(', '), value => {
      note.labels = [...new Set(value.split(',').map(label => label.trim().toLowerCase()).filter(Boolean))];
      changed(note);
    })
  );

  card.append(metaGrid, habitRow, tagsField);

  const swatchColors = {
    cream: '#8e8e93',
    mint: '#34c759',
    lavender: '#af52de',
    peach: '#ff9500',
    blue: '#007aff',
    sage: '#30b0c7',
    rose: '#ff3b30'
  };
  const palette = element('div', '', 'palette');
  palette.setAttribute('aria-label', 'Note category color');
  for (const color of colors) {
    const choice = button('', () => {
      note.color = color;
      card.dataset.color = color;
      for (const entry of palette.children) entry.setAttribute('aria-pressed', entry.dataset.color === color);
      changed(note);
    });
    choice.dataset.color = color;
    choice.style.background = swatchColors[color] || '#8e8e93';
    choice.title = color;
    choice.setAttribute('aria-label', color);
    choice.setAttribute('aria-pressed', color === note.color);
    palette.append(choice);
  }
  card.append(palette);

  const actions = element('div', '', 'actions');
  const move = destination => {
    if (recording || busy) return;
    note.status = destination;
    changed(note);
    homeView();
  };
  if (note.status === 'active') {
    const pin = button(note.pinned ? 'Unpin Note' : 'Pin Note', () => {
      note.pinned = !note.pinned;
      pin.textContent = note.pinned ? 'Unpin Note' : 'Pin Note';
      changed(note);
    }, 'btn btn--tinted btn--sm');
    actions.append(pin, button('Archive', () => move('archive'), 'btn btn--tinted btn--sm'));
  } else {
    actions.append(button('Restore Note', () => { view = 'Notes'; move('active'); }, 'btn btn--tinted btn--sm'));
  }
  actions.append(button('Export Image…', () => exportArtwork(note), 'btn btn--tinted btn--sm'));
  if (note.status !== 'trash') actions.append(button('Move to Trash', () => move('trash'), 'btn btn--tinted btn--sm'));
  else {
    actions.append(
      button('Delete Permanently', () => {
        if (busy || recording || !confirm('Delete this note permanently?')) return;
        notes = notes.filter(entry => entry.id !== note.id);
        changed();
        homeView();
      }, 'btn btn--destructive btn--sm')
    );
  }
  editor.append(actions);
}

function checklist(card, note) {
  const region = element('section');
  let expanded = false;
  card.append(region);

  const add = () => {
    const item = { text: '', done: false };
    note.items.push(item);
    changed(note);
    draw(item);
  };

  function draw(focusItem) {
    region.replaceChildren(element('h2', 'Checklist'));
    const complete = element('details');
    complete.open = expanded;
    complete.addEventListener('toggle', () => { expanded = complete.open; });
    const doneCount = note.items.filter(item => item.done).length;
    complete.append(element('summary', `Completed (${doneCount})`));
    const active = element('div');
    let focus;

    note.items.forEach((item, index) => {
      const row = element('div', '', item.done ? 'item done' : 'item');
      row.draggable = true;
      row.ondragstart = e => e.dataTransfer.setData('text/plain', String(index));
      row.ondragover = e => { e.preventDefault(); row.classList.add('drag-over'); };
      row.ondragleave = () => row.classList.remove('drag-over');
      row.ondrop = e => {
        e.preventDefault();
        row.classList.remove('drag-over');
        const from = Number(e.dataTransfer.getData('text/plain'));
        if (!Number.isFinite(from) || from === index || !note.items[from]) return;
        const [moved] = note.items.splice(from, 1);
        note.items.splice(index, 0, moved);
        changed(note);
        draw(moved);
      };

      const grip = element('span', '⋮⋮', 'drag-grip');
      grip.title = 'Drag to reorder';
      const check = element('input');
      check.type = 'checkbox';
      check.checked = item.done;
      check.setAttribute('aria-label', 'Mark item ' + (item.done ? 'incomplete' : 'complete'));
      check.onchange = () => {
        item.done = check.checked;
        changed(note);
        draw();
      };

      const text = input('text', item.text, value => { item.text = value; changed(note); });
      text.setAttribute('aria-label', 'Checklist item');
      text.placeholder = 'New task';
      text.onkeydown = event => {
        if (event.key === 'Enter') {
          event.preventDefault();
          add();
        } else if (event.key === 'Backspace' && !text.value && note.items.length > 1) {
          event.preventDefault();
          const prev = note.items[Math.max(0, index - 1)];
          note.items.splice(index, 1);
          changed(note);
          draw(prev);
        }
      };
      if (item === focusItem) focus = text;

      const remove = button('×', () => { note.items.splice(index, 1); changed(note); draw(); }, 'btn btn--plain btn--sm');
      remove.title = 'Remove task';
      row.append(grip, check, text, remove);
      (item.done ? complete : active).append(row);
    });

    region.append(active, button('Add Item', add, 'btn btn--tinted btn--sm checklist-add'));
    if (doneCount) region.append(complete);
    focus?.focus();
  }
  draw();
}

function dataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

function drawing(card, note) {
  const stage = element('div', '', `canvas-stage bg-${note.backdrop || 'vellum'}`);
  const canvas = element('canvas');
  canvas.width = 900;
  canvas.height = 560;
  canvas.setAttribute('aria-label', 'Calligraphic drawing surface');
  stage.append(canvas);

  const context = canvas.getContext('2d');
  const background = document.createElement('canvas');
  background.width = canvas.width;
  background.height = canvas.height;
  const base = background.getContext('2d');

  const history = [];
  const redoStack = [];
  let drawingNow = false;
  let point;
  let lastTime = 0;
  let lastWidth = 5;
  let loadingImage = true;

  const controls = element('div', '', 'draw-tools');
  const color = input('color', '#007aff', () => {});
  color.setAttribute('aria-label', 'Ink color');

  const tool = element('select');
  tool.setAttribute('aria-label', 'Drawing tool');
  for (const mode of ['Calligraphy', 'Fine Pen', 'Highlighter', 'Eraser']) tool.append(element('option', mode));

  const sizeSlider = element('input');
  sizeSlider.type = 'range';
  sizeSlider.min = '2';
  sizeSlider.max = '24';
  sizeSlider.value = '6';

  const bgSelect = element('select');
  bgSelect.setAttribute('aria-label', 'Canvas paper style');
  for (const [val, lbl] of [['vellum', 'Vellum'], ['dots', 'Dot Grid'], ['ruled', 'Ruled'], ['blueprint', 'Blueprint']]) {
    const opt = element('option', lbl);
    opt.value = val;
    bgSelect.append(opt);
  }
  bgSelect.value = note.backdrop || 'vellum';
  bgSelect.onchange = () => {
    note.backdrop = bgSelect.value;
    stage.className = `canvas-stage bg-${note.backdrop}`;
    changed(note);
  };

  const snapshot = () => ({ pixels: context.getImageData(0, 0, canvas.width, canvas.height), base: note.imageBase || '' });
  const remember = () => {
    redoStack.length = 0;
    history.push(snapshot());
    if (history.length > 25) history.shift();
  };

  const save = async () => {
    const pngData = canvas.toDataURL('image/png');
    try {
      const refStr = await api.saveMedia(note.id, 'image', 'png', pngData);
      mediaUrls.set(refStr, pngData);
      note.image = refStr;
    } catch {
      note.image = pngData;
    }
    changed(note);
  };

  const loadImage = source =>
    new Promise((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = reject;
      image.src = source;
    });

  async function restoreBase(source) {
    base.clearRect(0, 0, canvas.width, canvas.height);
    if (source) {
      const resolved = await resolveMedia(source);
      if (resolved) base.drawImage(await loadImage(resolved), 0, 0);
    }
  }

  const applyStep = async (fromStack, toStack) => {
    if (loadingImage || !fromStack.length) return;
    toStack.push(snapshot());
    const step = fromStack.pop();
    loadingImage = true;
    try {
      await restoreBase(step.base);
      context.putImageData(step.pixels, 0, 0);
      note.imageBase = step.base;
      await save();
    } catch {
      status('Could not update drawing history.', true);
    } finally {
      loadingImage = false;
    }
  };

  const importImage = async file => {
    if (!file || !file.type.startsWith('image/') || loadingImage) return;
    try {
      loadingImage = true;
      const image = await loadImage(await dataUrl(file));
      const scale = Math.min(canvas.width / image.width, canvas.height / image.height);
      remember();
      context.clearRect(0, 0, canvas.width, canvas.height);
      context.drawImage(
        image,
        (canvas.width - image.width * scale) / 2,
        (canvas.height - image.height * scale) / 2,
        image.width * scale,
        image.height * scale
      );
      base.clearRect(0, 0, canvas.width, canvas.height);
      base.drawImage(canvas, 0, 0);
      const basePng = background.toDataURL('image/png');
      try {
        const refStr = await api.saveMedia(note.id, 'base', 'png', basePng);
        mediaUrls.set(refStr, basePng);
        note.imageBase = refStr;
      } catch {
        note.imageBase = basePng;
      }
      await save();
    } catch {
      status('Could not open this image.', true);
    } finally {
      loadingImage = false;
    }
  };

  const file = element('input');
  file.type = 'file';
  file.accept = 'image/*';
  file.hidden = true;
  file.onchange = () => { importImage(file.files[0]); file.value = ''; };

  editor.onpaste = event => {
    if (current !== note) return;
    const image = [...event.clipboardData.files].find(entry => entry.type.startsWith('image/'));
    if (image) { event.preventDefault(); importImage(image); }
  };

  controls.append(
    tool,
    color,
    sizeSlider,
    bgSelect,
    button('Undo', () => applyStep(history, redoStack)),
    button('Redo', () => applyStep(redoStack, history)),
    button('Import', () => file.click()),
    button('Clear ink', () => {
      if (loadingImage) return;
      remember();
      context.clearRect(0, 0, canvas.width, canvas.height);
      if (note.imageBase) context.drawImage(background, 0, 0);
      save();
    }),
    file
  );
  card.append(element('h2', 'Calligraphic sketch & studio canvas'), controls, stage);

  canvas.tabIndex = 0;
  editor.onkeydown = e => {
    if (current !== note) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      if (e.shiftKey) applyStep(redoStack, history);
      else applyStep(history, redoStack);
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
      e.preventDefault();
      applyStep(redoStack, history);
    }
  };

  const coords = event => {
    const bounds = canvas.getBoundingClientRect();
    return [((event.clientX - bounds.left) * canvas.width) / bounds.width, ((event.clientY - bounds.top) * canvas.height) / bounds.height];
  };

  function stroke(from, to, dtMs) {
    const mode = tool.value;
    const baseSize = Number(sizeSlider.value);
    const erasing = mode === 'Eraser';
    const highlighting = mode === 'Highlighter';
    let width = baseSize;
    if (mode === 'Calligraphy') {
      const dist = Math.hypot(to[0] - from[0], to[1] - from[1]);
      const vel = dist / Math.max(dtMs, 4);
      const target = Math.max(baseSize * 0.36, Math.min(baseSize * 1.45, baseSize * (1.35 - vel * 0.28)));
      width = lastWidth * 0.65 + target * 0.35;
      lastWidth = width;
    } else if (erasing) width = baseSize * 4;
    else if (highlighting) width = baseSize * 3.5;

    context.save();
    context.lineCap = 'round';
    context.lineJoin = 'round';
    context.lineWidth = width;
    if (erasing) context.globalCompositeOperation = 'destination-out';
    else { context.strokeStyle = color.value; context.globalAlpha = highlighting ? 0.24 : 1; }
    context.beginPath();
    context.moveTo(...from);
    context.lineTo(to[0] + 0.01, to[1]);
    context.stroke();
    context.restore();

    if (erasing && note.imageBase) {
      context.save();
      context.globalCompositeOperation = 'destination-over';
      context.drawImage(background, 0, 0);
      context.restore();
    }
  }

  canvas.onpointerdown = event => {
    if (event.button !== 0 || loadingImage || drawingNow) return;
    remember();
    canvas.setPointerCapture(event.pointerId);
    drawingNow = true;
    point = coords(event);
    lastTime = performance.now();
    lastWidth = Number(sizeSlider.value);
    stroke(point, point, 16);
  };
  canvas.onpointermove = event => {
    if (!drawingNow || !canvas.hasPointerCapture(event.pointerId)) return;
    const now = performance.now();
    const next = coords(event);
    stroke(point, next, now - lastTime);
    point = next;
    lastTime = now;
  };
  canvas.onlostpointercapture = () => { if (drawingNow) { drawingNow = false; save(); } };

  if (note.image) {
    Promise.all([resolveMedia(note.image).then(loadImage), restoreBase(note.imageBase)])
      .then(([image]) => context.drawImage(image, 0, 0))
      .catch(() => status('Could not load this drawing.', true))
      .finally(() => { loadingImage = false; });
  } else loadingImage = false;
}

function makeReelSvg() {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', 'reel');
  const outer = document.createElementNS(ns, 'circle');
  outer.setAttribute('cx', '12'); outer.setAttribute('cy', '12'); outer.setAttribute('r', '10');
  outer.setAttribute('fill', 'none'); outer.setAttribute('stroke', 'currentColor'); outer.setAttribute('stroke-width', '1.8');
  const hub = document.createElementNS(ns, 'circle');
  hub.setAttribute('cx', '12'); hub.setAttribute('cy', '12'); hub.setAttribute('r', '3');
  hub.setAttribute('fill', 'currentColor');
  const spokes = document.createElementNS(ns, 'path');
  spokes.setAttribute('d', 'M12 2v5M12 17v5M2 12h5M17 12h5');
  spokes.setAttribute('stroke', 'currentColor'); spokes.setAttribute('stroke-width', '1.8');
  svg.append(outer, hub, spokes);
  return svg;
}

function drawWaveformBars(canvas, peaks, progress = 0) {
  const ctx = canvas.getContext('2d');
  const w = canvas.width;
  const h = canvas.height;
  ctx.clearRect(0, 0, w, h);
  const count = peaks.length;
  const gap = w / count;
  const barW = Math.max(2, gap * 0.58);
  const accent = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#007aff';
  const muted = getComputedStyle(document.documentElement).getPropertyValue('--label-2').trim() || '#8e8e93';

  for (let i = 0; i < count; i++) {
    const amp = Math.max(0.1, peaks[i]);
    const barH = amp * (h - 10);
    const x = i * gap + (gap - barW) / 2;
    const y = (h - barH) / 2;
    ctx.fillStyle = i / count <= progress ? accent : muted;
    ctx.globalAlpha = i / count <= progress ? 0.95 : 0.35;
    ctx.beginPath();
    ctx.roundRect(x, y, barW, barH, 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
}

function audio(card, note) {
  const region = element('section');
  card.append(region);

  async function render() {
    region.replaceChildren(element('h2', 'Studio tape deck'));

    if (note.audio) {
      const deck = element('div', '', 'tape-deck');
      const head = element('div', '', 'tape-head');
      head.append(element('span', 'CASSETTE STUDIO'), element('span', 'audio/webm'));

      const win = element('div', '', 'cassette-window');
      const reels = element('div', '', 'cassette-reels');
      reels.append(makeReelSvg(), makeReelSvg());
      const wave = element('canvas', '', 'wave-canvas');
      wave.width = 400;
      wave.height = 50;
      win.append(reels, wave);

      const player = new Audio();
      const src = await resolveMedia(note.audio);
      player.src = src;

      const ctrl = element('div', '', 'tape-controls');
      const playBtn = button('▶ Play', () => {
        if (player.paused) {
          player.play();
          playBtn.textContent = '❚❚ Pause';
          deck.classList.add('playing');
        } else {
          player.pause();
          playBtn.textContent = '▶ Play';
          deck.classList.remove('playing');
        }
      });
      const speedBtn = button('1x', () => {
        const rates = [1, 1.5, 2];
        const next = rates[(rates.indexOf(player.playbackRate) + 1) % rates.length];
        player.playbackRate = next;
        speedBtn.textContent = next + 'x';
        deck.style.setProperty('--reel-dur', (2.2 / next).toFixed(2) + 's');
      });
      const timeLabel = element('span', '00:00', 'tape-time');
      const delBtn = button('Remove', () => {
        if (!confirm('Remove this audio recording?')) return;
        player.pause();
        note.audio = '';
        changed(note);
        render();
      });

      let peaks = Array.from({ length: 44 }, (_, i) => 0.2 + 0.45 * Math.abs(Math.sin(i * 0.42)));
      drawWaveformBars(wave, peaks, 0);

      fetch(src)
        .then(r => r.arrayBuffer())
        .then(buf => {
          const ac = new AudioContext();
          return ac.decodeAudioData(buf).finally(() => ac.close());
        })
        .then(decoded => {
          const ch = decoded.getChannelData(0);
          const bins = 48;
          const step = Math.max(1, Math.floor(ch.length / bins));
          peaks = [];
          for (let i = 0; i < bins; i++) {
            let max = 0;
            for (let j = 0; j < step; j++) {
              const v = Math.abs(ch[i * step + j] || 0);
              if (v > max) max = v;
            }
            peaks.push(Math.min(1, max * 1.35));
          }
          drawWaveformBars(wave, peaks, 0);
          if (Number.isFinite(decoded.duration)) timeLabel.textContent = formatClock(Math.round(decoded.duration));
        })
        .catch(() => {});

      player.ontimeupdate = () => {
        const dur = Number.isFinite(player.duration) && player.duration > 0 ? player.duration : 1;
        drawWaveformBars(wave, peaks, player.currentTime / dur);
        timeLabel.textContent = `${formatClock(Math.floor(player.currentTime))} / ${formatClock(Math.floor(dur))}`;
      };
      player.onended = () => {
        playBtn.textContent = '▶ Play';
        deck.classList.remove('playing');
        drawWaveformBars(wave, peaks, 0);
      };
      wave.onclick = e => {
        if (!Number.isFinite(player.duration) || player.duration <= 0) return;
        const rect = wave.getBoundingClientRect();
        player.currentTime = ((e.clientX - rect.left) / rect.width) * player.duration;
      };

      ctrl.append(playBtn, speedBtn, delBtn, timeLabel);
      deck.append(head, win, ctrl);
      region.append(deck);
    }

    const start = button(
      note.audio ? 'Replace recording' : '● Record voice tape',
      async () => {
        if (note.audio && !confirm('Replace the current recording?')) return;
        if (recording) return;
        let finish, stream, oscCtx, rafId;
        recording = new Promise(resolve => { finish = resolve; });
        start.disabled = true;
        editor.querySelector('.back').disabled = true;

        const recDeck = element('div', '', 'tape-deck recording');
        const win = element('div', '', 'cassette-window');
        const reels = element('div', '', 'cassette-reels');
        reels.append(makeReelSvg(), makeReelSvg());
        const liveWave = element('canvas', '', 'wave-canvas');
        liveWave.width = 400;
        liveWave.height = 50;
        win.append(reels, liveWave);
        recDeck.append(win);
        region.append(recDeck);

        const release = () => {
          cancelAnimationFrame(rafId);
          oscCtx?.close().catch(() => {});
          stream?.getTracks().forEach(track => track.stop());
          recorder = undefined;
          recording = undefined;
          editor.querySelector('.back').disabled = false;
          render();
          finish();
        };

        try {
          stream = await navigator.mediaDevices.getUserMedia({ audio: true });
          const chunks = [];
          recorder = new MediaRecorder(stream, { mimeType: 'audio/webm' });

          oscCtx = new AudioContext();
          const source = oscCtx.createMediaStreamSource(stream);
          const analyser = oscCtx.createAnalyser();
          analyser.fftSize = 128;
          source.connect(analyser);
          const dataArr = new Uint8Array(analyser.frequencyBinCount);
          const drawLive = () => {
            analyser.getByteFrequencyData(dataArr);
            drawWaveformBars(liveWave, Array.from(dataArr.slice(0, 40), v => v / 255), 1);
            rafId = requestAnimationFrame(drawLive);
          };
          drawLive();

          recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
          recorder.onstop = async () => {
            try {
              if (chunks.length) {
                const audioUrl = await dataUrl(new Blob(chunks, { type: 'audio/webm' }));
                try {
                  const refStr = await api.saveMedia(note.id, 'audio', 'webm', audioUrl);
                  mediaUrls.set(refStr, audioUrl);
                  note.audio = refStr;
                } catch {
                  note.audio = audioUrl;
                }
                changed(note);
              }
              status(chunks.length ? 'Saving voice tape…' : 'No audio was recorded.');
            } catch {
              status('Could not save this recording.', true);
            } finally {
              release();
            }
          };
          recorder.start();
          status('Recording voice tape…');
          start.replaceWith(button('Stop Recording', () => { if (recorder?.state === 'recording') recorder.stop(); }, 'btn btn--destructive'));
        } catch {
          release();
          status('Microphone unavailable. Check Windows microphone access.', true);
        }
      },
      'btn btn--prominent'
    );
    region.append(start);
  }
  render();
}

async function exportArtwork(note) {
  const c = document.createElement('canvas');
  c.width = 1080;
  c.height = 1350;
  const ctx = c.getContext('2d');
  const tintMap = { cream: '#fbf7f2', mint: '#ecf3e7', lavender: '#f1ebf8', peach: '#fbece3', blue: '#e8f0f8', sage: '#e4efe9', rose: '#fae8ee' };
  ctx.fillStyle = tintMap[note.color] || '#fbf7f2';
  ctx.fillRect(0, 0, c.width, c.height);

  ctx.strokeStyle = 'rgba(0, 122, 255, 0.22)';
  ctx.lineWidth = 4;
  ctx.strokeRect(42, 42, c.width - 84, c.height - 84);

  ctx.fillStyle = '#0062ce';
  ctx.font = '700 26px "Segoe UI", sans-serif';
  ctx.fillText((note.type + (note.due ? '  ·  ' + note.due : '')).toUpperCase(), 92, 128);

  if (note.pinned) {
    ctx.beginPath();
    ctx.arc(c.width - 122, 122, 26, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.font = '700 26px "Segoe UI", sans-serif';
    ctx.fillText('✦', c.width - 134, 131);
  }

  ctx.fillStyle = '#200d15';
  ctx.font = '400 58px Georgia, serif';
  ctx.fillText((note.title || 'Untitled ' + note.type.toLowerCase()).slice(0, 32), 92, 214);

  let y = 285;
  if (note.body) {
    ctx.fillStyle = '#3a222c';
    ctx.font = '400 30px "Segoe UI", sans-serif';
    let line = '';
    for (const w of note.body.split(/\s+/)) {
      const test = line ? line + ' ' + w : w;
      if (ctx.measureText(test).width > c.width - 184) {
        ctx.fillText(line, 92, y);
        y += 44;
        line = w;
        if (y > 820) break;
      } else line = test;
    }
    if (line && y <= 820) { ctx.fillText(line, 92, y); y += 56; }
  }

  if (note.items.length) {
    ctx.font = '500 28px "Segoe UI", sans-serif';
    for (const item of note.items.slice(0, 10)) {
      ctx.fillStyle = item.done ? '#8a727b' : '#241019';
      ctx.fillText(`${item.done ? '☑' : '☐'}  ${item.text.slice(0, 56)}`, 92, y);
      y += 46;
      if (y > 1080) break;
    }
  }

  if (note.image) {
    try {
      const src = await resolveMedia(note.image);
      const img = await new Promise((res, rej) => { const im = new Image(); im.onload = () => res(im); im.onerror = rej; im.src = src; });
      const sc = Math.min((c.width - 184) / img.width, Math.max(260, 1140 - y) / img.height);
      const w = img.width * sc, h = img.height * sc;
      ctx.fillStyle = '#fff';
      ctx.fillRect(92, y, w + 20, h + 20);
      ctx.drawImage(img, 102, y + 10, w, h);
    } catch {}
  }

  ctx.fillStyle = '#705561';
  ctx.font = '600 22px "Cascadia Mono", Consolas, monospace';
  ctx.fillText('DAYDESK  ·  ' + [note.sticker, ...note.labels.map(l => '#' + l)].filter(Boolean).join(' '), 92, c.height - 92);

  const slug = (note.title || 'daydesk-note').toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 32);
  try {
    if (await api.exportPng(`${slug}.png`, c.toDataURL('image/png'))) status('Postcard artwork exported');
  } catch (err) {
    status(err?.message || String(err), true);
  }
}

function toast(text, undo, isError = false) {
  const node = $('#toast');
  clearTimeout(toastTimer);
  node.classList.toggle('error', Boolean(isError));
  node.replaceChildren(element('span', text));
  if (undo) node.append(button('Undo', () => { undo(); node.hidden = true; }, 'btn btn--tinted btn--sm'));
  const dismiss = button('✕', () => { node.hidden = true; }, 'toast-dismiss');
  dismiss.setAttribute('aria-label', 'Dismiss notification');
  node.append(dismiss);
  node.hidden = false;
  node.classList.remove('show');
  void node.offsetWidth;
  node.classList.add('show');
  toastTimer = setTimeout(() => { node.hidden = true; }, undo || isError ? 8000 : 4500);
}

function moveNote(note, next, label) {
  const previous = note.status;
  note.status = next;
  changed(note);
  renderHome();
  toast(label, () => { note.status = previous; changed(note); renderHome(); });
}

function swipable(entry, note, index) {
  const wrap = element('div', '', 'swipe');
  if (enter) { wrap.classList.add('enter'); wrap.style.setProperty('--i', Math.min(index, 8)); }
  const active = note.status === 'active';
  const bg = element('div', '', 'swipe-bg');
  bg.append(element('span', active ? 'Archive' : 'Restore'), element('span', active ? 'Trash' : 'Restore'));
  wrap.append(bg, entry);

  const limit = 90;
  let x0, y0, id, drag = false, dx = 0;

  const finish = event => {
    if (event.pointerId !== id) return;
    id = undefined;
    entry.classList.remove('dragging');
    if (!drag) return;
    drag = false;
    if (Math.abs(dx) >= limit && event.type === 'pointerup') {
      entry.style.transform = `translateX(${dx > 0 ? 110 : -110}%)`;
      entry.style.opacity = '0';
      setTimeout(() => {
        if (dx > 0) moveNote(note, active ? 'archive' : 'active', active ? 'Archived' : 'Restored');
        else moveNote(note, active ? 'trash' : 'active', active ? 'Moved to Trash' : 'Restored');
      }, 170);
    } else {
      entry.style.transform = '';
      wrap.classList.remove('armed', 'right', 'left');
    }
  };

  entry.addEventListener('pointerdown', event => {
    if (event.button !== 0 || busy || recording || event.target.closest('input, label, .card-focus, .habit-chain, .card-footer-actions')) return;
    x0 = event.clientX;
    y0 = event.clientY;
    id = event.pointerId;
    drag = false;
    dx = 0;
  });

  entry.addEventListener('pointermove', event => {
    if (event.pointerId !== id) return;
    const mx = event.clientX - x0, my = event.clientY - y0;
    if (!drag) {
      if (Math.abs(mx) < 8 || Math.abs(my) > Math.abs(mx)) return;
      drag = true;
      entry.setPointerCapture(id);
      entry.classList.add('dragging');
    }
    dx = mx;
    entry.style.transform = `translateX(${dx}px)`;
    wrap.style.setProperty('--dx', Math.abs(dx) + 'px');
    wrap.classList.toggle('right', dx > 0);
    wrap.classList.toggle('left', dx < 0);
    wrap.classList.toggle('armed', Math.abs(dx) >= limit);
  });

  entry.addEventListener('pointerup', finish);
  entry.addEventListener('pointercancel', finish);
  return wrap;
}

function addTask(rawText) {
  if (loading || recording || busy) return;
  const { title, due, labels, priority } = parseQuickCapture(rawText);
  if (!title) return;
  const finalDue = due || (view === 'Today' ? dateKey(new Date()) : '');
  const note = {
    id: crypto.randomUUID(),
    type: 'List',
    title,
    body: '',
    items: [],
    labels,
    color: 'cream',
    due: finalDue,
    pinned: false,
    status: 'active',
    image: '',
    imageBase: '',
    audio: '',
    updated: Date.now(),
    priority,
    backdrop: 'vellum',
    sticker: '',
    tape: '',
    habitEnabled: false,
    habitDates: []
  };
  notes.push(note);
  changed(note);
  view = finalDue && finalDue === dateKey(new Date()) ? 'Today' : 'Notes';
  $('#search').value = '';
  homeView();
  toast(`Added “${title}”${finalDue ? ' · ' + finalDue : ''}`, () => {
    notes = notes.filter(entry => entry !== note);
    changed();
    renderHome();
  });
}

$('#quick-form').onsubmit = e => {
  e.preventDefault();
  const q = $('#quick-input');
  if (!q.value.trim()) return;
  addTask(q.value);
  q.value = '';
};

// ===== Compose Menu & Sidebar Create Items =====
const composeDefs = [
  ['New Note', 'Text', '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 7h14M5 12h14M5 17h9"/></svg>'],
  ['New Checklist', 'List', '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="4" width="16" height="16" rx="4"/><path d="m9 12 2 2 4-4"/></svg>'],
  ['New Sketch', 'Drawing', '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>'],
  ['New Voice Memo', 'Audio', '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2M12 19v3"/></svg>']
];
const composeBtn = $('#compose-btn');
const composeMenu = $('#compose-menu');
const sideCreateEl = $('#sidebar-create');

for (const [idx, [label, type, iconSvg]] of composeDefs.entries()) {
  const mItem = button('', () => create(type), 'compose-item glass glass-interactive');
  mItem.setAttribute('role', 'menuitem');
  mItem.style.setProperty('--ci', String(composeDefs.length - 1 - idx));
  mItem.innerHTML = iconSvg;
  mItem.append(element('span', label));
  composeMenu?.append(mItem);

  if (sideCreateEl) {
    const sItem = button('', () => create(type), 'sidebar-item glass-interactive');
    sItem.innerHTML = iconSvg;
    sItem.append(element('span', label));
    sideCreateEl.append(sItem);
  }
}

function closeComposeMenu() {
  if (!composeMenu) return;
  composeMenu.hidden = true;
  composeBtn?.setAttribute('aria-expanded', 'false');
}

composeBtn?.addEventListener('click', e => {
  e.stopPropagation();
  const nextHidden = !composeMenu.hidden;
  composeMenu.hidden = nextHidden;
  composeBtn.setAttribute('aria-expanded', String(!nextHidden));
});
document.addEventListener('click', e => {
  if (composeMenu && !composeMenu.hidden && !composeMenu.contains(e.target) && !composeBtn?.contains(e.target)) {
    closeComposeMenu();
  }
});

// ===== Command Palette (Ctrl+K) =====
const palette = $('#palette');
const cmd = $('#cmd');
const results = $('#cmd-list');
let choices = [];
let picked = 0;

const go = name => () => selectView(name);
async function applyPanelMode(mode) { if (!loading && !busy) displayPanel(await api.panelMode(mode)); }

const commands = [
  ['New Note', () => create('Text')],
  ['New Checklist', () => create('List')],
  ['New Sketch', () => create('Drawing')],
  ['New Voice Memo', () => create('Audio')],
  ['Show Today', go('Today')],
  ['Show Notes', go('Notes')],
  ['Show Archive', go('Archive')],
  ['Show Trash', go('Trash')],
  ['Window Size: Peek', () => applyPanelMode('peek')],
  ['Window Size: Compact', () => applyPanelMode('compact')],
  ['Window Size: Expanded', () => applyPanelMode('expanded')],
  ['Toggle Stream / Pinboard', () => $('#layout-toggle').click()],
  ['Toggle Dark / Light Mode', () => $('#theme-btn')?.click()],
  ['Appearance: Auto (System)', () => applyTheme('auto', true)],
  ['Appearance: Light Mode', () => applyTheme('light', true)],
  ['Appearance: Dark Mode', () => applyTheme('dark', true)],
  ['Toggle Screen-Edge Hide', () => $('#ribbon-pref').click()],
  ['Lock / Unlock Position', () => $('#lock-pref').click()],
  ['Focus Audio: Rain', () => setAmbientMode('rain')],
  ['Focus Audio: Fire', () => setAmbientMode('fire')],
  ['Focus Audio: Off', () => setAmbientMode('off')],
  ['Open Settings', () => { if (!loading && !recording && !busy) show(preferences); }],
  ['Export Backup…', () => $('#export').click()],
  ['Restore Backup…', () => $('#restore').click()],
  ['Check for Updates…', () => api.checkUpdates()]
];

function paintChoices() {
  const q = cmd.value.trim();
  const lower = q.toLowerCase();
  choices = [];
  const matched = commands
    .filter(([label]) => !lower || label.toLowerCase().includes(lower))
    .map(([label, run]) => ({ label, hint: 'command', run }));
  const task = q ? parseQuickCapture(q) : undefined;
  const add = task && {
    label: 'Add task: ' + task.title,
    hint: [task.due || 'no date', ...task.labels.map(l => '#' + l)].join(' · '),
    run: () => addTask(q)
  };
  choices.push(...(add && !matched.length ? [add] : []), ...matched, ...(add && matched.length ? [add] : []));
  if (q) {
    const found = notes.filter(
      note =>
        note.status === 'active' &&
        [note.title, note.body, note.sticker || '', ...note.labels, ...note.items.map(i => i.text)]
          .join(' ')
          .toLowerCase()
          .includes(lower)
    );
    for (const note of found.slice(0, 5)) {
      choices.push({ label: note.title || 'Untitled ' + note.type.toLowerCase(), hint: note.type, run: () => openNote(note) });
    }
  }
  picked = Math.max(0, Math.min(picked, choices.length - 1));
  results.replaceChildren(
    ...choices.map((choice, i) => {
      const row = element('li', '', i === picked ? 'on' : '');
      row.setAttribute('role', 'option');
      row.append(element('span', choice.label), element('small', choice.hint));
      row.onmousedown = event => { event.preventDefault(); runChoice(i); };
      return row;
    })
  );
  results.children[picked]?.scrollIntoView({ block: 'nearest' });
}

function openPalette() {
  if (loading) return;
  closeComposeMenu();
  palette.hidden = false;
  cmd.value = '';
  picked = 0;
  paintChoices();
  cmd.focus();
}
function closePalette() { palette.hidden = true; }
function runChoice(i) { const choice = choices[i]; closePalette(); choice?.run(); }

cmd.oninput = () => { picked = 0; paintChoices(); };
cmd.onkeydown = event => {
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault();
    picked = (picked + (event.key === 'ArrowDown' ? 1 : -1) + choices.length) % choices.length;
    paintChoices();
  } else if (event.key === 'Enter') { event.preventDefault(); runChoice(picked); }
  else if (event.key === 'Escape') closePalette();
};
palette.onmousedown = event => { if (event.target === palette) closePalette(); };
$('#cmdk').onclick = openPalette;

window.addEventListener('keydown', event => {
  const mod = event.ctrlKey || event.metaKey;
  if (mod && event.key.toLowerCase() === 'k') {
    event.preventDefault();
    if (palette.hidden) openPalette(); else closePalette();
  } else if (mod && ['1', '2', '3', '4'].includes(event.key) && palette.hidden) {
    event.preventDefault();
    selectView(viewNames[Number(event.key) - 1]);
  } else if (mod && event.key.toLowerCase() === 'n' && palette.hidden && !recording && !busy) {
    event.preventDefault();
    create('Text');
  } else if (event.key === 'Escape' && palette.hidden) {
    if (zenNoteId) closeZen();
    else if (composeMenu && !composeMenu.hidden) closeComposeMenu();
    else if (!editor.hidden || !preferences.hidden) homeView();
  } else if (mod && event.key === 'Enter' && !editor.hidden) {
    event.preventDefault();
    flush().then(homeView);
  }
});

$('#search').oninput = renderHome;
const openPrefs = () => { if (!loading && !recording && !busy) { closeComposeMenu(); show(preferences); } };
$('#settings').onclick = openPrefs;
$('#sidebar-settings')?.addEventListener('click', openPrefs);
$('[data-home]').onclick = homeView;
$('#minimize-btn').onclick = () => api.minimize();

const panelSize = $('#panel-size');
const panelIcons = {
  peek: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 17 17 7M8 7h9v9"/></svg>',
  compact: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/></svg>',
  expanded: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 14h6v6M20 10h-6V4M14 10l7-7M10 14l-7 7"/></svg>'
};
function displayPanel(mode) {
  panelMode = mode;
  document.body.dataset.panel = mode;
  const labels = { peek: 'Compact size', compact: 'Expanded size', expanded: 'Peek strip' };
  panelSize.innerHTML = panelIcons[mode] || panelIcons.compact;
  panelSize.title = 'Switch to ' + (labels[mode] || 'next size');
  panelSize.setAttribute('aria-label', panelSize.title);
  $('#layout-toggle').hidden = mode !== 'expanded';
  const dockShell = $('#dock-shell');
  if (dockShell) dockShell.hidden = home.hidden || mode === 'peek';
  if (!loading && !home.hidden) renderHome();
  requestAnimationFrame(() => syncAllSliders(true));
}

panelSize.onclick = async () => {
  if (loading || busy) return;
  panelSize.disabled = true;
  try {
    const order = ['peek', 'compact', 'expanded'];
    displayPanel(await api.panelMode(order[(order.indexOf(panelMode) + 1) % order.length]));
  } catch (error) {
    status(error?.message || String(error), true);
  } finally {
    panelSize.disabled = false;
  }
};

function displayLock(next) {
  locked = Boolean(next);
  document.body.dataset.locked = String(locked);
  setSwitch($('#lock-pref'), locked);
  for (const el of document.querySelectorAll('.toolbar, .toolbar-brand, .toolbar-brand > *, .sidebar-brand, .sidebar-brand-copy')) {
    if (locked) el.removeAttribute('data-tauri-drag-region');
    else el.setAttribute('data-tauri-drag-region', '');
  }
}

$('#lock-pref').onclick = async () => {
  const next = !locked;
  try { displayLock(await api.setLocked(next)); }
  catch (error) { setSwitch($('#lock-pref'), locked); status(error?.message || String(error), true); }
};

// ===== Screen-Edge Ribbon Hover Behavior =====
function displayEdgeDock(enabled) {
  edgeDock = Boolean(enabled);
  setSwitch($('#ribbon-pref'), edgeDock);
  if (!edgeDock) {
    document.body.dataset.ribbon = 'open';
    $('#ribbon-handle').hidden = true;
  }
}

$('#ribbon-pref').onclick = async () => {
  const next = !edgeDock;
  try { displayEdgeDock(await api.setEdgeDock(next)); }
  catch (err) { setSwitch($('#ribbon-pref'), edgeDock); status(err?.message || String(err), true); }
};
$('#ribbon-handle').onclick = () => api.setRibbonOpen(true);

document.documentElement.addEventListener('pointerenter', () => {
  clearTimeout(ribbonCollapseTimer);
  if (edgeDock) api.setRibbonOpen(true);
});
document.documentElement.addEventListener('pointerleave', () => {
  if (!edgeDock) return;
  clearTimeout(ribbonCollapseTimer);
  ribbonCollapseTimer = setTimeout(() => {
    const activeTag = document.activeElement?.tagName;
    if (!recording && !busy && palette.hidden && $('#ambient-pop').hidden && composeMenu.hidden && !zenNoteId && activeTag !== 'INPUT' && activeTag !== 'TEXTAREA') {
      api.setRibbonOpen(false);
    }
  }, 450);
});

const themeBtn = $('#theme-btn');
const themeSeg = $('#theme-seg');
const themeHint = $('#theme-hint');
const themeSlider = createGlassSlider(themeSeg, 'seg-slider');
const darkMedia = window.matchMedia('(prefers-color-scheme: dark)');
const themeIcons = {
  moon: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>',
  sun: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41"/></svg>'
};

function normalizeTheme(mode) {
  return mode === 'light' || mode === 'dark' ? mode : 'auto';
}
function isResolvedDark(mode = activeTheme) {
  return mode === 'dark' || (mode === 'auto' && darkMedia.matches);
}
function applyTheme(mode, persist = false) {
  activeTheme = normalizeTheme(mode);
  if (activeTheme === 'light' || activeTheme === 'dark') {
    document.documentElement.dataset.theme = activeTheme;
  } else {
    delete document.documentElement.dataset.theme;
  }
  const resolvedDark = isResolvedDark(activeTheme);
  if (themeBtn) {
    themeBtn.innerHTML = resolvedDark ? themeIcons.sun : themeIcons.moon;
    themeBtn.setAttribute('aria-pressed', String(resolvedDark));
    const label = resolvedDark ? 'Switch to Light Mode' : 'Switch to Dark Mode';
    themeBtn.title = label;
    themeBtn.setAttribute('aria-label', label);
  }
  if (themeHint) {
    themeHint.textContent =
      activeTheme === 'dark'
        ? 'Always Dark'
        : activeTheme === 'light'
          ? 'Always Light'
          : `Auto (${resolvedDark ? 'Dark' : 'Light'} via system)`;
  }
  let activeSeg = null;
  for (const btn of themeSeg?.querySelectorAll('button[data-theme-opt]') || []) {
    const match = btn.dataset.themeOpt === activeTheme;
    btn.setAttribute('aria-pressed', String(match));
    if (match) activeSeg = btn;
  }
  themeSlider?.moveTo(activeSeg, false);
  if (persist) api.setUiPrefs(layoutMode, activeTheme, activeAccent, activeFont);
}

themeBtn?.addEventListener('click', () => {
  applyTheme(isResolvedDark(activeTheme) ? 'light' : 'dark', true);
});
themeSeg?.addEventListener('click', e => {
  const btn = e.target.closest('button[data-theme-opt]');
  if (!btn) return;
  applyTheme(btn.dataset.themeOpt, true);
});
darkMedia.addEventListener?.('change', () => {
  if (activeTheme === 'auto') applyTheme('auto', false);
});

const layoutSeg = $('#layout-seg');
layoutSlider = createGlassSlider(layoutSeg, 'seg-slider');
function displayLayout(mode) {
  layoutMode = mode === 'pinboard' ? 'pinboard' : 'stream';
  document.body.dataset.layout = layoutMode;
  $('#layout-toggle').setAttribute('aria-pressed', String(layoutMode === 'pinboard'));
  $('#layout-toggle').textContent = layoutMode === 'pinboard' ? 'Stream' : 'Pinboard';
  let activeSeg = null;
  for (const btn of layoutSeg?.querySelectorAll('button[data-layout-opt]') || []) {
    const match = btn.dataset.layoutOpt === layoutMode;
    btn.setAttribute('aria-pressed', String(match));
    if (match) activeSeg = btn;
  }
  layoutSlider?.moveTo(activeSeg, false);
  if (!loading && !home.hidden) renderHome();
}

layoutSeg?.addEventListener('click', e => {
  const btn = e.target.closest('button[data-layout-opt]');
  if (!btn) return;
  displayLayout(btn.dataset.layoutOpt);
  api.setUiPrefs(layoutMode, activeTheme, activeAccent, activeFont);
});
$('#layout-toggle').onclick = () => {
  const next = layoutMode === 'pinboard' ? 'stream' : 'pinboard';
  displayLayout(next);
  api.setUiPrefs(next, activeTheme, activeAccent, activeFont);
};

$('#startup').onclick = async () => {
  const next = !getSwitch($('#startup'));
  setSwitch($('#startup'), next);
  try { await api.startup(next); status('Launch setting saved'); }
  catch (error) { setSwitch($('#startup'), !next); status(error?.message || String(error), true); }
};

for (const mode of ['export', 'restore']) {
  $('#' + mode).onclick = async () => {
    if (busy) return;
    busy = true;
    try {
      const saved = await flush();
      if (!saved && mode === 'export') return;
      const result = await api.backup(mode);
      if (result.notes) {
        notes = result.notes;
        dirty = false;
        saving = Promise.resolve(true);
        current = undefined;
        mediaUrls.clear();
        renderHome();
        status('Backup restored');
      } else if (!result.canceled) {
        status('Backup exported');
      }
    } catch (error) { status(error?.message || String(error), true); }
    finally { busy = false; }
  };
}

$('#check-updates').onclick = () => api.checkUpdates();

api.listen('quick-note', () => create('Text'));
api.listen('lock-changed', next => displayLock(next));
api.listen('edge-dock-changed', next => displayEdgeDock(next));
api.listen('ribbon-state', open => {
  const isOpen = Boolean(open) || !edgeDock;
  document.body.dataset.ribbon = isOpen ? 'open' : 'collapsed';
  $('#ribbon-handle').hidden = isOpen;
});
api.listen('update-ready', ver => toast(`Update v${ver} ready — check tray to install`));
api.listen('prepare-update', async () => {
  if (loading || busy || recording) {
    status('Finish the current action, then install the update from the tray.', true);
    return;
  }
  busy = true;
  document.body.inert = true;
  try { if (await flush()) api.finishUpdate(); }
  finally { document.body.inert = false; busy = false; }
});
api.listen('prepare-close', async () => {
  if (busy) return;
  if (recorder?.state === 'recording') recorder.stop();
  if (recording) await recording;
  if (await flush()) api.finishClose();
  else if (confirm('Some changes could not be saved. Close anyway?')) api.finishClose();
});

api
  .load()
  .then(data => {
    notes = data.notes || [];
    if (data.glass) document.documentElement.dataset.glass = 'true';
    $('#ver-pill').textContent = 'v' + (data.version || '3.1.0');
    applyTheme(data.theme || 'auto', false);
    displayLayout(data.layoutMode || 'stream');
    displayLock(Boolean(data.locked));
    displayEdgeDock(Boolean(data.edgeDock));
    displayPanel(data.panelMode || 'compact');
    setSwitch($('#startup'), data.startup !== false);
    loading = false;
    updateClock();
    renderHome();
    requestAnimationFrame(() => syncAllSliders(true));
    status(data.storageError || 'Saved on this device', Boolean(data.storageError));
  })
  .catch(error => status(error?.message || String(error), true));

// 1-second timer tick for live clock, card focus & Zen Spotlight + 30s date refresh
updateClock();
let tickCount = 0;
setInterval(() => {
  tickCount++;
  updateClock();
  let anyCompleted = false;
  let anyRunning = false;
  for (const [id, ft] of focusTimers.entries()) {
    if (!ft.running) continue;
    anyRunning = true;
    ft.remainingSec = Math.max(0, ft.remainingSec - 1);
    if (ft.remainingSec === 0) {
      ft.running = false;
      anyCompleted = true;
      playBellChime();
      toast('Focus session complete!');
    } else if (!home.hidden) {
      const row = document.querySelector(`[data-focus-note-id="${id}"]`);
      if (row) {
        const clk = row.querySelector('.focus-clock');
        const fill = row.querySelector('.focus-fill');
        if (clk) clk.textContent = 'Focusing · ' + formatClock(ft.remainingSec);
        if (fill) fill.style.width = (((ft.totalSec - ft.remainingSec) / ft.totalSec) * 100).toFixed(1) + '%';
      }
    }
  }
  if (zenNoteId) syncZen();
  if (anyCompleted && !home.hidden) renderHome();
  if (!anyRunning && tickCount % 30 === 0 && !home.hidden && !loading) renderHome();
}, 1000);
