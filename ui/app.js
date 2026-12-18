const $ = selector => document.querySelector(selector);
const {
  types,
  colors,
  priorities,
  backdrops,
  dateKey,
  isOverdue,
  matches,
  parseQuickCapture
} = window.model;

const tauriInvoke = window.__TAURI__?.core?.invoke;
const tauriListen = window.__TAURI__?.event?.listen;

const api = {
  load: () =>
    tauriInvoke
      ? tauriInvoke('load_state')
      : Promise.resolve({
          notes: [],
          storageError: '',
          glass: false,
          startup: true,
          panelMode: 'compact',
          locked: false,
          layoutMode: 'stream',
          theme: localStorage.getItem('appearance') || 'circadian',
          version: '2.0.0'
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
  startup: enabled => (tauriInvoke ? tauriInvoke('set_startup', { enabled }) : Promise.resolve()),
  setUiPrefs: (layoutMode, theme) =>
    tauriInvoke ? tauriInvoke('set_ui_prefs', { prefs: { layoutMode, theme } }) : Promise.resolve(),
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

const focusTimers = new Map(); // noteId -> { remainingSec, totalSec, running }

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
  el.textContent = text;
  el.classList.toggle('error', error);
}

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
  } catch {
    // Ignore audio context restriction
  }
}

function syncCircadian() {
  const now = new Date();
  const h = now.getHours() + now.getMinutes() / 60;
  let tod = 'velvet';
  if (h >= 5 && h < 9.5) tod = 'dawn';
  else if (h >= 9.5 && h < 17) tod = 'daylight';
  else if (h >= 17 && h < 20.5) tod = 'golden';
  document.documentElement.dataset.tod = tod;

  // Map 6:00..21:00 along quadratic Bezier M 14 48 Q 140 -6 266 48
  const t = Math.max(0, Math.min(1, (h - 6) / 15));
  const mt = 1 - t;
  const x = mt * mt * 14 + 2 * mt * t * 140 + t * t * 266;
  const y = mt * mt * 48 + 2 * mt * t * -6 + t * t * 48;
  $('#solar-orb')?.setAttribute('cx', x.toFixed(1));
  $('#solar-orb')?.setAttribute('cy', y.toFixed(1));
  $('#solar-halo')?.setAttribute('cx', x.toFixed(1));
  $('#solar-halo')?.setAttribute('cy', y.toFixed(1));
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
  $('#radial-orb').hidden = section !== home || panelMode === 'peek';
  $('main').scrollTop = 0;
}

function homeView() {
  if (recording || busy) return;
  current = undefined;
  show(home);
  enter = true;
  renderHome();
}

function seededTilt(id) {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) | 0;
  return (((Math.abs(h) % 24) - 12) / 10).toFixed(2) + 'deg';
}

function formatClock(secs) {
  const m = String(Math.floor(secs / 60)).padStart(2, '0');
  const s = String(secs % 60).padStart(2, '0');
  return `${m}:${s}`;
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

function updateHero(entries, today) {
  const now = new Date();
  $('#date').textContent = new Intl.DateTimeFormat(undefined, {
    weekday: 'long',
    month: 'long',
    day: 'numeric'
  }).format(now);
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

  // Peek next open task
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
      peek.textContent = 'All clear for today — capture a quick thought above';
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
    button('Carry all to today', () => {
      const prev = overdue.map(n => [n, n.due]);
      for (const n of overdue) {
        n.due = today;
        n.updated = Date.now();
      }
      changed();
      renderHome();
      toast(`Carried ${overdue.length} to today`, () => {
        for (const [n, d] of prev) n.due = d;
        changed();
        renderHome();
      });
    })
  );
}

function renderHome() {
  syncCircadian();
  const today = dateKey(new Date());
  const query = $('#search').value;
  const entries = sortNotes(notes.filter(note => matches(note, view, query, today)));
  updateHero(entries, today);
  renderRollover(today);

  $('#nav').replaceChildren(
    ...['Today', 'Notes', 'Archive', 'Trash'].map(name => {
      const tab = button(name, () => {
        view = name;
        $('#search').value = '';
        enter = true;
        renderHome();
      });
      if (name === view) tab.setAttribute('aria-current', 'page');
      return tab;
    })
  );

  $('#layout-badge').hidden = !(panelMode === 'expanded' && layoutMode === 'pinboard');
  const cards = $('#cards');
  cards.replaceChildren();
  $('#collection').textContent = query.trim() ? 'Search results' : 'Your notes';

  if (!entries.length) {
    const message = query.trim()
      ? 'No matching notes.'
      : {
          Today: 'Nothing scheduled for today.',
          Notes: 'Your notes will appear here.',
          Archive: 'No archived notes.',
          Trash: 'Trash is empty.'
        }[view];
    cards.append(element('p', message, 'empty'));
    enter = false;
    return;
  }

  for (const [index, note] of entries.entries()) {
    const card = button('', () => openNote(note), 'card');
    card.dataset.noteId = note.id;

    const head = element('div', '', 'card-head');
    head.append(element('strong', note.title || 'Untitled ' + note.type.toLowerCase()));
    if (note.pinned) head.append(element('span', '✦', 'wax-pin'));
    card.append(head);

    const details = [note.type];
    if (note.due) details.push(isOverdue(note, today) ? 'Overdue · ' + note.due : note.due);
    if (note.items.length) {
      details.push(`${note.items.filter(item => item.done).length}/${note.items.length} done`);
    }
    card.append(element('small', details.join('  ·  ')));

    const snippet = note.body || (view !== 'Today' ? note.items.find(item => item.text)?.text : '');
    if (snippet) card.append(element('div', snippet, 'card-snippet'));

    if (note.priority || note.labels.length) {
      const badges = element('div', '', 'card-badges');
      if (note.priority) {
        const pr = element('span', note.priority.toUpperCase(), `pill prio-${note.priority}`);
        badges.append(pr);
      }
      for (const lbl of note.labels.slice(0, 4)) {
        badges.append(element('span', '#' + lbl, 'pill'));
      }
      card.append(badges);
    }

    if (note.image) {
      const frame = element('div', '', 'polaroid');
      const img = element('img');
      img.alt = 'Drawing preview';
      resolveMedia(note.image)
        .then(src => {
          if (src) img.src = src;
        })
        .catch(() => {});
      frame.append(img);
      card.append(frame);
    }

    const entry = element('article', '', 'note-entry');
    entry.dataset.color = note.color;
    entry.append(card);

    // Ambient cursor sheen tracking
    entry.addEventListener('pointermove', e => {
      const rect = entry.getBoundingClientRect();
      entry.style.setProperty('--mx', e.clientX - rect.left + 'px');
      entry.style.setProperty('--my', e.clientY - rect.top + 'px');
    });

    // Inline Today checklist completion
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
          }, 220);
        };
        preview.append(task);
      }
      if (active.length > 3) preview.append(element('small', active.length - 3 + ' more in this list'));
      if (preview.childElementCount) entry.append(preview);
    }

    // Inline Focus Timer Strip on active Today/Notes cards
    if (note.status === 'active') {
      const ft = focusTimers.get(note.id) || { remainingSec: 25 * 60, totalSec: 25 * 60, running: false };
      const focusRow = element('div', '', 'card-focus');
      focusRow.dataset.focusNoteId = note.id;
      const clock = element('span', (ft.running ? 'Focusing · ' : 'Focus · ') + formatClock(ft.remainingSec), 'focus-clock');
      const btns = element('div', '', 'focus-btns');
      const toggle = button(ft.running ? '❚❚' : '▶', e => {
        e.stopPropagation();
        const cur = focusTimers.get(note.id) || { remainingSec: 25 * 60, totalSec: 25 * 60, running: false };
        if (cur.remainingSec <= 0) cur.remainingSec = cur.totalSec;
        cur.running = !cur.running;
        focusTimers.set(note.id, cur);
        renderHome();
      });
      toggle.title = ft.running ? 'Pause focus timer' : 'Start 25m focus session';
      const reset = button('↺', e => {
        e.stopPropagation();
        focusTimers.delete(note.id);
        renderHome();
      });
      reset.title = 'Reset timer';
      btns.append(toggle);
      if (ft.remainingSec < ft.totalSec || ft.running) btns.append(reset);
      const bar = element('div', '', 'focus-bar');
      const fill = element('div', '', 'focus-fill');
      const pct = ((ft.totalSec - ft.remainingSec) / ft.totalSec) * 100;
      fill.style.width = pct.toFixed(1) + '%';
      bar.append(fill);
      focusRow.append(clock, btns, bar);
      entry.append(focusRow);
    }

    const wrap = swipable(entry, note, index);
    wrap.style.setProperty('--tilt', seededTilt(note.id));

    // Pinboard drag-to-reorder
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

function create(type) {
  if (loading || recording || busy) return;
  closeOrb();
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
    backdrop: 'vellum'
  };
  notes.push(note);
  changed(note);
  openNote(note);
  if (type === 'List') $('.checklist-add')?.click();
  else $('.editor-title')?.focus();
}

function openNote(note) {
  current = note;
  renderEditor();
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
  const back = button('← Back to notes', homeView, 'back');
  back.disabled = Boolean(recording);
  editor.replaceChildren(back, element('h2', note.type + ' studio'));

  const card = element('div', '', 'editor-card');
  card.dataset.color = note.color;
  editor.append(card);

  const title = input('text', note.title, value => {
    note.title = value;
    changed(note);
  });
  title.className = 'editor-title';
  title.placeholder = 'Untitled note';

  const body = element('textarea');
  body.value = note.body;
  body.placeholder = 'Write something… (Tip: type #tags anywhere)';
  body.addEventListener('input', () => {
    note.body = body.value;
    // Sync inline #tags seamlessly
    const foundTags = [...body.value.matchAll(/(?:^|\s)#([a-z0-9_-]+)/gi)].map(m => m[1].toLowerCase());
    if (foundTags.length) {
      note.labels = [...new Set([...note.labels, ...foundTags])];
    }
    changed(note);
  });

  card.append(field('Title', title), field(note.type === 'Text' ? 'Note' : 'Details', body));

  if (note.type === 'List') checklist(card, note);
  if (note.type === 'Drawing') drawing(card, note);
  if (note.type === 'Audio') audio(card, note);

  const metaGrid = element('div', '', 'editor-grid2');
  const prioSelect = element('select');
  for (const [val, lbl] of [
    ['', 'Normal'],
    ['high', 'High priority'],
    ['med', 'Medium priority'],
    ['low', 'Low priority']
  ]) {
    const opt = element('option', lbl);
    opt.value = val;
    prioSelect.append(opt);
  }
  prioSelect.value = note.priority || '';
  prioSelect.onchange = () => {
    note.priority = prioSelect.value;
    changed(note);
  };
  metaGrid.append(
    field('Date', input('date', note.due, value => { note.due = value; changed(note); })),
    field('Priority', prioSelect)
  );

  card.append(
    metaGrid,
    field(
      'Labels (comma-separated)',
      input('text', note.labels.join(', '), value => {
        note.labels = [...new Set(value.split(',').map(label => label.trim().toLowerCase()).filter(Boolean))];
        changed(note);
      })
    )
  );

  const palette = element('div', '', 'palette');
  palette.setAttribute('aria-label', 'Note color');
  for (const color of colors) {
    const choice = button('', () => {
      note.color = color;
      card.dataset.color = color;
      for (const entry of palette.children) entry.setAttribute('aria-pressed', entry.dataset.color === color);
      changed(note);
    });
    choice.dataset.color = color;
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
    const pin = button(note.pinned ? 'Unpin' : 'Pin note', () => {
      note.pinned = !note.pinned;
      pin.textContent = note.pinned ? 'Unpin' : 'Pin note';
      changed(note);
    });
    actions.append(pin, button('Archive', () => move('archive')));
  } else {
    actions.append(button('Restore to Notes', () => { view = 'Notes'; move('active'); }));
  }

  actions.append(
    button('Export artwork', () => exportArtwork(note))
  );

  if (note.status !== 'trash') {
    actions.append(button('Move to Trash', () => move('trash')));
  } else {
    actions.append(
      button('Delete permanently', () => {
        if (busy || recording || !confirm('Permanently delete this note?')) return;
        notes = notes.filter(entry => entry.id !== note.id);
        changed();
        homeView();
      })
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
    complete.addEventListener('toggle', () => {
      expanded = complete.open;
    });
    const doneCount = note.items.filter(item => item.done).length;
    complete.append(element('summary', `Completed (${doneCount})`));
    const active = element('div');
    let focus;

    note.items.forEach((item, index) => {
      const row = element('div', '', item.done ? 'item done' : 'item');
      row.draggable = true;
      row.ondragstart = e => e.dataTransfer.setData('text/plain', String(index));
      row.ondragover = e => {
        e.preventDefault();
        row.classList.add('drag-over');
      };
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

      const text = input('text', item.text, value => {
        item.text = value;
        changed(note);
      });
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

      const remove = button('×', () => {
        note.items.splice(index, 1);
        changed(note);
        draw();
      });
      remove.title = 'Remove task';
      row.append(grip, check, text, remove);
      (item.done ? complete : active).append(row);
    });

    const addBtn = button('+ Add task', add, 'checklist-add');
    region.append(active, addBtn);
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
  const color = input('color', '#740b27', () => {});
  color.setAttribute('aria-label', 'Ink color');

  const tool = element('select');
  tool.setAttribute('aria-label', 'Drawing tool');
  for (const mode of ['Calligraphy', 'Fine Pen', 'Highlighter', 'Eraser']) {
    tool.append(element('option', mode));
  }

  const sizeSlider = element('input');
  sizeSlider.type = 'range';
  sizeSlider.min = '2';
  sizeSlider.max = '24';
  sizeSlider.value = '6';
  sizeSlider.title = 'Brush size';

  const bgSelect = element('select');
  bgSelect.setAttribute('aria-label', 'Canvas paper style');
  for (const [val, lbl] of [
    ['vellum', 'Vellum'],
    ['dots', 'Dot Grid'],
    ['ruled', 'Ruled'],
    ['blueprint', 'Blueprint']
  ]) {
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

  const snapshot = () => ({
    pixels: context.getImageData(0, 0, canvas.width, canvas.height),
    base: note.imageBase || ''
  });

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
  file.onchange = () => {
    importImage(file.files[0]);
    file.value = '';
  };

  editor.onpaste = event => {
    if (current !== note) return;
    const image = [...event.clipboardData.files].find(entry => entry.type.startsWith('image/'));
    if (image) {
      event.preventDefault();
      importImage(image);
    }
  };

  const undoBtn = button('Undo', () => applyStep(history, redoStack));
  const redoBtn = button('Redo', () => applyStep(redoStack, history));
  const clearBtn = button('Clear ink', () => {
    if (loadingImage) return;
    remember();
    context.clearRect(0, 0, canvas.width, canvas.height);
    if (note.imageBase) context.drawImage(background, 0, 0);
    save();
  });

  controls.append(
    tool,
    color,
    sizeSlider,
    bgSelect,
    undoBtn,
    redoBtn,
    button('Import', () => file.click()),
    clearBtn,
    file
  );
  card.append(element('h2', 'Calligraphic sketch & studio canvas'), controls, stage);

  // Canvas keyboard shortcuts (Ctrl+Z / Ctrl+Y)
  canvas.tabIndex = 0;
  const onDrawKey = e => {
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
  editor.onkeydown = onDrawKey;

  const coords = event => {
    const bounds = canvas.getBoundingClientRect();
    return [
      ((event.clientX - bounds.left) * canvas.width) / bounds.width,
      ((event.clientY - bounds.top) * canvas.height) / bounds.height
    ];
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
    } else if (erasing) {
      width = baseSize * 4;
    } else if (highlighting) {
      width = baseSize * 3.5;
    }

    context.save();
    context.lineCap = 'round';
    context.lineJoin = 'round';
    context.lineWidth = width;
    if (erasing) {
      context.globalCompositeOperation = 'destination-out';
    } else {
      context.strokeStyle = color.value;
      context.globalAlpha = highlighting ? 0.24 : 1;
    }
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
  canvas.onlostpointercapture = () => {
    if (drawingNow) {
      drawingNow = false;
      save();
    }
  };

  if (note.image) {
    Promise.all([resolveMedia(note.image).then(loadImage), restoreBase(note.imageBase)])
      .then(([image]) => context.drawImage(image, 0, 0))
      .catch(() => status('Could not load this drawing.', true))
      .finally(() => {
        loadingImage = false;
      });
  } else {
    loadingImage = false;
  }
}

function drawWaveformBars(canvas, peaks, progress = 0) {
  const ctx = canvas.getContext('2d');
  const w = canvas.width;
  const h = canvas.height;
  ctx.clearRect(0, 0, w, h);
  const count = peaks.length;
  const gap = w / count;
  const barW = Math.max(2, gap * 0.58);
  const accent = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#740b27';
  const muted = getComputedStyle(document.documentElement).getPropertyValue('--muted').trim() || '#886';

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
      head.append(element('span', 'VOICE TAPE'), element('span', 'audio/webm'));
      const wave = element('canvas', '', 'wave-canvas');
      wave.width = 480;
      wave.height = 54;

      const player = new Audio();
      const src = await resolveMedia(note.audio);
      player.src = src;

      const ctrl = element('div', '', 'tape-controls');
      const playBtn = button('▶ Play', () => {
        if (player.paused) {
          player.play();
          playBtn.textContent = '❚❚ Pause';
        } else {
          player.pause();
          playBtn.textContent = '▶ Play';
        }
      });
      const speedBtn = button('1x', () => {
        const rates = [1, 1.5, 2];
        const next = rates[(rates.indexOf(player.playbackRate) + 1) % rates.length];
        player.playbackRate = next;
        speedBtn.textContent = next + 'x';
      });
      const timeLabel = element('span', '00:00', 'tape-time');
      const delBtn = button('Remove', () => {
        if (!confirm('Remove this audio recording?')) return;
        note.audio = '';
        changed(note);
        render();
      });

      let peaks = Array.from({ length: 48 }, (_, i) => 0.2 + 0.45 * Math.abs(Math.sin(i * 0.42)));
      drawWaveformBars(wave, peaks, 0);

      // Decode audio for crisp static waveform peaks
      fetch(src)
        .then(r => r.arrayBuffer())
        .then(buf => {
          const ac = new AudioContext();
          return ac.decodeAudioData(buf).finally(() => ac.close());
        })
        .then(decoded => {
          const ch = decoded.getChannelData(0);
          const bins = 56;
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
          if (Number.isFinite(decoded.duration)) {
            timeLabel.textContent = formatClock(Math.round(decoded.duration));
          }
        })
        .catch(() => {});

      player.ontimeupdate = () => {
        const dur = Number.isFinite(player.duration) && player.duration > 0 ? player.duration : 1;
        const prog = player.currentTime / dur;
        drawWaveformBars(wave, peaks, prog);
        timeLabel.textContent = `${formatClock(Math.floor(player.currentTime))} / ${formatClock(Math.floor(dur))}`;
      };
      player.onended = () => {
        playBtn.textContent = '▶ Play';
        drawWaveformBars(wave, peaks, 0);
      };
      wave.onclick = e => {
        if (!Number.isFinite(player.duration) || player.duration <= 0) return;
        const rect = wave.getBoundingClientRect();
        player.currentTime = ((e.clientX - rect.left) / rect.width) * player.duration;
      };

      ctrl.append(playBtn, speedBtn, delBtn, timeLabel);
      deck.append(head, wave, ctrl);
      region.append(deck);
    }

    const start = button(
      note.audio ? 'Replace recording' : '● Record voice tape',
      async () => {
        if (note.audio && !confirm('Replace the current recording?')) return;
        if (recording) return;
        let finish;
        let stream;
        let oscCtx;
        let rafId;
        recording = new Promise(resolve => {
          finish = resolve;
        });
        start.disabled = true;
        editor.querySelector('.back').disabled = true;

        const liveWave = element('canvas', '', 'wave-canvas');
        liveWave.width = 480;
        liveWave.height = 54;
        region.append(liveWave);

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

          // Live Web Audio AnalyserNode oscilloscope
          oscCtx = new AudioContext();
          const source = oscCtx.createMediaStreamSource(stream);
          const analyser = oscCtx.createAnalyser();
          analyser.fftSize = 128;
          source.connect(analyser);
          const dataArr = new Uint8Array(analyser.frequencyBinCount);
          const drawLive = () => {
            analyser.getByteFrequencyData(dataArr);
            const livePeaks = Array.from(dataArr.slice(0, 44), v => v / 255);
            drawWaveformBars(liveWave, livePeaks, 1);
            rafId = requestAnimationFrame(drawLive);
          };
          drawLive();

          recorder.ondataavailable = event => {
            if (event.data.size) chunks.push(event.data);
          };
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
          start.replaceWith(
            button(
              '■ Stop recording',
              () => {
                if (recorder?.state === 'recording') recorder.stop();
              },
              'primary'
            )
          );
        } catch {
          release();
          status('Microphone unavailable. Check Windows microphone access.', true);
        }
      },
      'primary'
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

  const tintMap = {
    cream: '#fbf7f2',
    mint: '#ecf3e7',
    lavender: '#f1ebf8',
    peach: '#fbece3',
    blue: '#e8f0f8',
    sage: '#e4efe9',
    rose: '#fae8ee'
  };
  ctx.fillStyle = tintMap[note.color] || '#fbf7f2';
  ctx.fillRect(0, 0, c.width, c.height);

  // Subtle stationery dot border
  ctx.strokeStyle = 'rgba(116, 11, 39, 0.18)';
  ctx.lineWidth = 4;
  ctx.strokeRect(42, 42, c.width - 84, c.height - 84);

  // Header
  ctx.fillStyle = '#740b27';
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

  // Title
  ctx.fillStyle = '#200d15';
  ctx.font = '400 58px Georgia, serif';
  ctx.fillText((note.title || 'Untitled ' + note.type.toLowerCase()).slice(0, 32), 92, 214);

  let y = 285;
  if (note.body) {
    ctx.fillStyle = '#3a222c';
    ctx.font = '400 30px "Segoe UI", sans-serif';
    const words = note.body.split(/\s+/);
    let line = '';
    for (const w of words) {
      const test = line ? line + ' ' + w : w;
      if (ctx.measureText(test).width > c.width - 184) {
        ctx.fillText(line, 92, y);
        y += 44;
        line = w;
        if (y > 820) break;
      } else {
        line = test;
      }
    }
    if (line && y <= 820) {
      ctx.fillText(line, 92, y);
      y += 56;
    }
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
      const img = await new Promise((res, rej) => {
        const im = new Image();
        im.onload = () => res(im);
        im.onerror = rej;
        im.src = src;
      });
      const maxW = c.width - 184;
      const maxH = Math.max(260, 1140 - y);
      const sc = Math.min(maxW / img.width, maxH / img.height);
      const w = img.width * sc;
      const h = img.height * sc;
      ctx.fillStyle = '#fff';
      ctx.fillRect(92, y, w + 20, h + 20);
      ctx.drawImage(img, 102, y + 10, w, h);
    } catch {
      // Ignore broken image on postcard
    }
  }

  ctx.fillStyle = '#705561';
  ctx.font = '600 22px "Cascadia Mono", Consolas, monospace';
  ctx.fillText('DAYDESK ATELIER  ·  ' + note.labels.map(l => '#' + l).join(' '), 92, c.height - 92);

  const png = c.toDataURL('image/png');
  const slug = (note.title || 'daydesk-note').toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 32);
  try {
    const saved = await api.exportPng(`${slug}.png`, png);
    if (saved) status('Postcard artwork exported');
  } catch (err) {
    status(err?.message || String(err), true);
  }
}

function toast(text, undo) {
  const node = $('#toast');
  clearTimeout(toastTimer);
  node.replaceChildren(element('span', text));
  if (undo) {
    node.append(
      button('Undo', () => {
        undo();
        node.hidden = true;
      })
    );
  }
  node.hidden = false;
  node.classList.remove('show');
  void node.offsetWidth;
  node.classList.add('show');
  toastTimer = setTimeout(() => {
    node.hidden = true;
  }, 5000);
}

function moveNote(note, next, label) {
  const previous = note.status;
  note.status = next;
  changed(note);
  renderHome();
  toast(label, () => {
    note.status = previous;
    changed(note);
    renderHome();
  });
}

function swipable(entry, note, index) {
  const wrap = element('div', '', 'swipe');
  if (enter) {
    wrap.classList.add('enter');
    wrap.style.setProperty('--i', Math.min(index, 8));
  }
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
    if (event.button !== 0 || busy || recording || event.target.closest('input, label, .card-focus')) return;
    x0 = event.clientX;
    y0 = event.clientY;
    id = event.pointerId;
    drag = false;
    dx = 0;
  });

  entry.addEventListener('pointermove', event => {
    if (event.pointerId !== id) return;
    const mx = event.clientX - x0;
    const my = event.clientY - y0;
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
    backdrop: 'vellum'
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

// 4-Petal Radial Capture Orb
const orb = $('#radial-orb');
const petalsWrap = $('#radial-petals');
const petalSpecs = [
  ['≡ Text', 'Text', -8, -46],
  ['✓ List', 'List', -64, -36],
  ['✎ Ink', 'Drawing', -86, 2],
  ['◉ Voice', 'Audio', -60, 42]
];
for (const [i, [label, type, tx, ty]] of petalSpecs.entries()) {
  const p = button(label, () => create(type), 'petal');
  p.style.setProperty('--pi', String(i));
  p.style.setProperty('--tx', tx + 'px');
  p.style.setProperty('--ty', ty + 'px');
  petalsWrap.append(p);
}
function closeOrb() {
  orb.classList.remove('open');
  $('#orb-trigger').setAttribute('aria-expanded', 'false');
}
$('#orb-trigger').onclick = e => {
  e.stopPropagation();
  const next = !orb.classList.contains('open');
  orb.classList.toggle('open', next);
  $('#orb-trigger').setAttribute('aria-expanded', String(next));
};
document.addEventListener('click', e => {
  if (!orb.contains(e.target)) closeOrb();
});

// Command Palette (Ctrl+K)
const palette = $('#palette');
const cmd = $('#cmd');
const results = $('#cmd-list');
let choices = [];
let picked = 0;

const go = name => () => {
  view = name;
  $('#search').value = '';
  homeView();
};

async function applyPanelMode(mode) {
  if (loading || busy) return;
  const actual = await api.panelMode(mode);
  displayPanel(actual);
}

function applyTheme(val) {
  document.documentElement.dataset.theme = val;
  localStorage.setItem('appearance', val);
  $('#theme').value = val;
  api.setUiPrefs(layoutMode, val);
}

const commands = [
  ['New text note', () => create('Text')],
  ['New checklist', () => create('List')],
  ['New calligraphic drawing', () => create('Drawing')],
  ['New voice tape', () => create('Audio')],
  ['Go to Today', go('Today')],
  ['Go to Notes', go('Notes')],
  ['Go to Archive', go('Archive')],
  ['Go to Trash', go('Trash')],
  ['Panel: Peek strip', () => applyPanelMode('peek')],
  ['Panel: Compact widget', () => applyPanelMode('compact')],
  ['Panel: Expanded studio', () => applyPanelMode('expanded')],
  ['Toggle Pinboard / Stream layout', () => $('#layout-toggle').click()],
  ['Lock / unlock position', () => $('#lock-pos').click()],
  ['Theme: Circadian Atelier', () => applyTheme('circadian')],
  ['Theme: Crimson Parchment', () => applyTheme('burgundy-light')],
  ['Theme: Velvet Nocturne', () => applyTheme('velvet-dark')],
  ['Theme: Botanical Blueprint', () => applyTheme('botanical')],
  ['Open settings', () => { if (!loading && !recording && !busy) show(preferences); }],
  ['Export backup', () => $('#export').click()],
  ['Restore backup', () => $('#restore').click()],
  ['Check for updates', () => api.checkUpdates()]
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
        [note.title, note.body, ...note.labels, ...note.items.map(i => i.text)]
          .join(' ')
          .toLowerCase()
          .includes(lower)
    );
    for (const note of found.slice(0, 5)) {
      choices.push({
        label: note.title || 'Untitled ' + note.type.toLowerCase(),
        hint: note.type,
        run: () => openNote(note)
      });
    }
  }
  picked = Math.max(0, Math.min(picked, choices.length - 1));
  results.replaceChildren(
    ...choices.map((choice, i) => {
      const row = element('li', '', i === picked ? 'on' : '');
      row.setAttribute('role', 'option');
      row.append(element('span', choice.label), element('small', choice.hint));
      row.onmousedown = event => {
        event.preventDefault();
        runChoice(i);
      };
      return row;
    })
  );
  results.children[picked]?.scrollIntoView({ block: 'nearest' });
}

function openPalette() {
  if (loading) return;
  closeOrb();
  palette.hidden = false;
  cmd.value = '';
  picked = 0;
  paintChoices();
  cmd.focus();
}

function closePalette() {
  palette.hidden = true;
}

function runChoice(i) {
  const choice = choices[i];
  closePalette();
  choice?.run();
}

cmd.oninput = () => {
  picked = 0;
  paintChoices();
};
cmd.onkeydown = event => {
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault();
    picked = (picked + (event.key === 'ArrowDown' ? 1 : -1) + choices.length) % choices.length;
    paintChoices();
  } else if (event.key === 'Enter') {
    event.preventDefault();
    runChoice(picked);
  } else if (event.key === 'Escape') {
    closePalette();
  }
};
palette.onmousedown = event => {
  if (event.target === palette) closePalette();
};
$('#cmdk').onclick = openPalette;

window.addEventListener('keydown', event => {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
    event.preventDefault();
    if (palette.hidden) openPalette();
    else closePalette();
  } else if (event.key === 'Escape' && palette.hidden) {
    if (orb.classList.contains('open')) closeOrb();
    else if (!editor.hidden || !preferences.hidden) homeView();
  } else if ((event.ctrlKey || event.metaKey) && event.key === 'Enter' && !editor.hidden) {
    event.preventDefault();
    flush().then(homeView);
  }
});

$('#search').oninput = renderHome;
$('#settings').onclick = () => {
  if (!loading && !recording && !busy) {
    closeOrb();
    show(preferences);
  }
};
$('[data-home]').onclick = homeView;
$('#minimize-btn').onclick = () => api.minimize();

for (const [index, type] of types.entries()) {
  const capture = button('', () => create(type));
  const glyph = element('b', ['≡', '✓', '✎', '◉'][index]);
  glyph.setAttribute('aria-hidden', 'true');
  capture.append(glyph, document.createTextNode(type));
  $('#types').append(capture);
}

// Panel Modes: peek -> compact -> expanded -> peek
const panelSize = $('#panel-size');
function displayPanel(mode) {
  panelMode = mode;
  document.body.dataset.panel = mode;
  const glyphs = { peek: '⤢', compact: '↗', expanded: '↙' };
  const labels = {
    peek: 'Compact mode',
    compact: 'Expand studio',
    expanded: 'Peek strip'
  };
  panelSize.textContent = glyphs[mode] || '↗';
  panelSize.title = 'Switch to ' + (labels[mode] || 'next size');
  panelSize.setAttribute('aria-label', panelSize.title);
  $('#layout-toggle').hidden = mode !== 'expanded';
  $('#radial-orb').hidden = !home.hidden || mode === 'peek';
  if (!loading && !home.hidden) renderHome();
}

panelSize.onclick = async () => {
  if (loading || busy) return;
  panelSize.disabled = true;
  try {
    const order = ['peek', 'compact', 'expanded'];
    const next = order[(order.indexOf(panelMode) + 1) % order.length];
    displayPanel(await api.panelMode(next));
  } catch (error) {
    status(error?.message || String(error), true);
  } finally {
    panelSize.disabled = false;
  }
};

function displayLock(next) {
  locked = Boolean(next);
  document.body.dataset.locked = String(locked);
  const btn = $('#lock-pos');
  btn.setAttribute('aria-pressed', String(locked));
  btn.title = locked ? 'Unlock widget position' : 'Lock widget position';
  $('#lock-pref').checked = locked;
  const dragNodes = document.querySelectorAll('.bar, .brand, .brand > *');
  for (const el of dragNodes) {
    if (locked) el.removeAttribute('data-tauri-drag-region');
    else el.setAttribute('data-tauri-drag-region', '');
  }
}

$('#lock-pos').onclick = async () => {
  try {
    displayLock(await api.setLocked(!locked));
    status(locked ? 'Widget position locked' : 'Widget unlocked');
  } catch (error) {
    status(error?.message || String(error), true);
  }
};
$('#lock-pref').onchange = async e => {
  try {
    displayLock(await api.setLocked(e.target.checked));
  } catch (error) {
    e.target.checked = locked;
    status(error?.message || String(error), true);
  }
};

function displayLayout(mode) {
  layoutMode = mode === 'pinboard' ? 'pinboard' : 'stream';
  document.body.dataset.layout = layoutMode;
  $('#layout-mode').value = layoutMode;
  const btn = $('#layout-toggle');
  btn.setAttribute('aria-pressed', String(layoutMode === 'pinboard'));
  if (!loading && !home.hidden) renderHome();
}

$('#layout-toggle').onclick = () => {
  const next = layoutMode === 'pinboard' ? 'stream' : 'pinboard';
  displayLayout(next);
  api.setUiPrefs(next, $('#theme').value);
};
$('#layout-mode').onchange = e => {
  displayLayout(e.target.value);
  api.setUiPrefs(layoutMode, $('#theme').value);
};

const theme = $('#theme');
theme.onchange = () => applyTheme(theme.value);

$('#startup').onchange = async event => {
  const checked = event.target.checked;
  try {
    await api.startup(checked);
    status('Startup preference saved');
  } catch (error) {
    event.target.checked = !checked;
    status(error?.message || String(error), true);
  }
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
    } catch (error) {
      status(error?.message || String(error), true);
    } finally {
      busy = false;
    }
  };
}

$('#check-updates').onclick = () => api.checkUpdates();

api.listen('quick-note', () => create('Text'));
api.listen('lock-changed', next => displayLock(next));
api.listen('update-ready', ver => toast(`Update v${ver} ready — check tray to install`));
api.listen('prepare-update', async () => {
  if (loading || busy || recording) {
    status('Finish the current action, then install the update from the tray.', true);
    return;
  }
  busy = true;
  document.body.inert = true;
  try {
    if (await flush()) api.finishUpdate();
  } finally {
    document.body.inert = false;
    busy = false;
  }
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
    $('#ver-pill').textContent = 'v' + (data.version || '2.0.0');
    const chosenTheme = data.theme || localStorage.getItem('appearance') || 'circadian';
    document.documentElement.dataset.theme = chosenTheme;
    theme.value = chosenTheme;
    displayLayout(data.layoutMode || 'stream');
    displayLock(Boolean(data.locked));
    displayPanel(data.panelMode || 'compact');
    $('#startup').checked = data.startup !== false;
    loading = false;
    renderHome();
    status(data.storageError || 'Saved on this device', Boolean(data.storageError));
  })
  .catch(error => status(error?.message || String(error), true));

// 1-second focus timer tick + 30-second date/circadian refresh
let tickCount = 0;
setInterval(() => {
  tickCount++;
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
  if (anyCompleted && !home.hidden) renderHome();
  if (!anyRunning && tickCount % 30 === 0 && !home.hidden && !loading) renderHome();
}, 1000);
