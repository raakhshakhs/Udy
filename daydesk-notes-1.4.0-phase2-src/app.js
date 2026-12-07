const $ = selector => document.querySelector(selector);
const { types, colors, dateKey, matches } = window.model;
const api = window.daydesk;
let notes = [], view = 'Today', current, recorder, recording, busy = false, loading = true;
let dirty = false, timer, saving = Promise.resolve(true);
let enter = true, toastTimer;
const home = $('#home'), editor = $('#editor'), preferences = $('#preferences');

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
  $('#status').textContent = text;
  $('#status').classList.toggle('error', error);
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
      status(error.message, true);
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
  timer = setTimeout(flush, 260);
}
function show(section) {
  for (const panel of [home, editor, preferences]) panel.hidden = panel !== section;
  $('main').scrollTop = 0;
}
function homeView() {
  if (recording || busy) return;
  current = undefined;
  show(home);
  enter = true;
  renderHome();
}
function renderHome() {
  const now = new Date();
  const today = dateKey(now);
  $('#date').textContent = new Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'long', day: 'numeric' }).format(now);
  $('#heading').textContent = view;
  const entries = notes.filter(note => matches(note, view, $('#search').value, today))
    .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updated - a.updated);
  const tasks = entries.flatMap(note => note.items);
  $('#summary').textContent = view === 'Today' && tasks.length
    ? `${tasks.filter(item => item.done).length} of ${tasks.length} tasks complete`
    : `${entries.length} ${entries.length === 1 ? 'note' : 'notes'}`;
  $('#summary').classList.toggle('all-done', view === 'Today' && tasks.length > 0 && tasks.every(item => item.done));
  $('#nav').replaceChildren(...['Today', 'Notes', 'Archive', 'Trash'].map(name => {
    const tab = button(name, () => { view = name; $('#search').value = ''; enter = true; renderHome(); });
    if (name === view) tab.setAttribute('aria-current', 'page');
    return tab;
  }));
  const cards = $('#cards');
  cards.replaceChildren();
  $('#collection').textContent = $('#search').value.trim() ? 'Search results' : 'Your notes';
  if (!entries.length) {
    const message = $('#search').value.trim() ? 'No matching notes.' : {
      Today: 'Nothing scheduled for today.',
      Notes: 'Your notes will appear here.',
      Archive: 'No archived notes.',
      Trash: 'Trash is empty.'
    }[view];
    cards.append(element('p', message, 'empty'));
  }
  for (const [index, note] of entries.entries()) {
    const card = button('', () => openNote(note), 'card');
    card.dataset.color = note.color;
    const details = [note.type];
    if (note.pinned) details.push('Pinned');
    if (note.due) details.push(note.due < today && !note.items.every(item => item.done) ? 'Overdue · ' + note.due : note.due);
    if (note.items.length) details.push(`${note.items.filter(item => item.done).length}/${note.items.length} done`);
    details.push(...note.labels);
    card.append(element('strong', note.title || 'Untitled ' + note.type.toLowerCase()),
      element('small', details.join('  ·  ')));
    const snippet = note.body || (view !== 'Today' ? note.items.find(item => item.text)?.text : '');
    if (snippet) card.append(element('span', snippet));
    const entry = element('article', '', 'note-entry');
    entry.dataset.color = note.color;
    entry.append(card);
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
          }, 240);
        };
        preview.append(task);
      }
      if (active.length > 3) preview.append(element('small', (active.length - 3) + ' more in this list'));
      if (preview.childElementCount) entry.append(preview);
    }
    card.dataset.noteId = note.id;
    cards.append(swipable(entry, note, index));
  }
  enter = false;
}
function create(type) {
  if (loading || recording || busy) return;
  if (view === 'Trash' || view === 'Archive') view = 'Notes';
  $('#search').value = '';
  const note = {
    id: crypto.randomUUID(), type, title: '', body: '', items: [], labels: [], color: 'cream',
    due: view === 'Today' ? dateKey(new Date()) : '', pinned: false, status: 'active',
    image: '', imageBase: '', audio: '', updated: Date.now()
  };
  notes.push(note);
  changed(note);
  openNote(note);
  $('.editor-title').focus();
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
  const back = button('← Back to notes', homeView, 'back');
  back.disabled = Boolean(recording);
  editor.replaceChildren(back, element('h2', note.type + ' note'));
  const card = element('div', '', 'editor-card');
  card.dataset.color = note.color;
  editor.append(card);
  const title = input('text', note.title, value => { note.title = value; changed(note); });
  title.className = 'editor-title';
  title.placeholder = 'Untitled note';
  const body = element('textarea');
  body.value = note.body;
  body.placeholder = 'Write something…';
  body.addEventListener('input', () => { note.body = body.value; changed(note); });
  card.append(field('Title', title), field(note.type === 'Text' ? 'Note' : 'Details', body));
  if (note.type === 'List') checklist(card, note);
  if (note.type === 'Drawing') drawing(card, note);
  if (note.type === 'Audio') audio(card, note);
  card.append(field('Date', input('date', note.due, value => { note.due = value; changed(note); })),
    field('Labels (comma-separated)', input('text', note.labels.join(', '), value => {
      note.labels = [...new Set(value.split(',').map(label => label.trim()).filter(Boolean))];
      changed(note);
    })));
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
  if (note.status !== 'trash') actions.append(button('Move to Trash', () => move('trash')));
  else actions.append(button('Delete permanently', () => {
    if (busy || recording || !confirm('Permanently delete this note?')) return;
    notes = notes.filter(entry => entry.id !== note.id);
    changed();
    homeView();
  }));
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
      const check = element('input');
      check.type = 'checkbox';
      check.checked = item.done;
      check.setAttribute('aria-label', 'Mark item ' + (item.done ? 'incomplete' : 'complete'));
      check.onchange = () => { item.done = check.checked; changed(note); draw(); };
      const text = input('text', item.text, value => { item.text = value; changed(note); });
      text.setAttribute('aria-label', 'Checklist item');
      text.placeholder = 'New task';
      text.onkeydown = event => { if (event.key === 'Enter') { event.preventDefault(); add(); } };
      if (item === focusItem) focus = text;
      const move = direction => {
        let next = index + direction;
        while (note.items[next] && note.items[next].done !== item.done) next += direction;
        if (!note.items[next]) return;
        [note.items[next], note.items[index]] = [note.items[index], note.items[next]];
        changed(note);
        draw(item);
      };
      const up = button('↑', () => move(-1)), down = button('↓', () => move(1));
      const remove = button('×', () => { note.items.splice(index, 1); changed(note); draw(); });
      up.title = 'Move task up'; down.title = 'Move task down'; remove.title = 'Remove task';
      row.append(check, text, up, down, remove);
      (item.done ? complete : active).append(row);
    });
    region.append(active, button('+ Add task', add));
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
  const canvas = element('canvas');
  canvas.width = 900;
  canvas.height = 560;
  canvas.setAttribute('aria-label', 'Drawing surface');
  const context = canvas.getContext('2d');
  const background = document.createElement('canvas');
  background.width = canvas.width;
  background.height = canvas.height;
  const base = background.getContext('2d');
  const history = [];
  let drawingNow = false, point, loadingImage = true;
  const controls = element('div', '', 'actions');
  const color = input('color', '#6d001a', () => {});
  color.setAttribute('aria-label', 'Ink color');
  const tool = element('select');
  tool.setAttribute('aria-label', 'Drawing tool');
  for (const mode of ['Pen', 'Highlighter', 'Eraser']) tool.append(element('option', mode));
  const remember = () => {
    history.push({ pixels: context.getImageData(0, 0, canvas.width, canvas.height),
      base: note.imageBase || '' });
    if (history.length > 15) history.shift();
  };
  const save = () => { note.image = canvas.toDataURL('image/png'); changed(note); };
  const loadImage = source => new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = reject;
    image.src = source;
  });
  async function restoreBase(source) {
    base.clearRect(0, 0, canvas.width, canvas.height);
    if (source) base.drawImage(await loadImage(source), 0, 0);
  }
  const importImage = async file => {
    if (!file || !file.type.startsWith('image/') || loadingImage) return;
    try {
      loadingImage = true;
      const image = await loadImage(await dataUrl(file));
      const scale = Math.min(canvas.width / image.width, canvas.height / image.height);
      remember();
      context.clearRect(0, 0, canvas.width, canvas.height);
      context.drawImage(image, (canvas.width - image.width * scale) / 2,
        (canvas.height - image.height * scale) / 2, image.width * scale, image.height * scale);
      base.clearRect(0, 0, canvas.width, canvas.height);
      base.drawImage(canvas, 0, 0);
      note.imageBase = background.toDataURL('image/png');
      save();
    } catch { status('Could not open this image.', true); }
    finally { loadingImage = false; }
  };
  const file = element('input');
  file.type = 'file'; file.accept = 'image/*'; file.hidden = true;
  file.onchange = () => { importImage(file.files[0]); file.value = ''; };
  editor.onpaste = event => {
    if (current !== note) return;
    const image = [...event.clipboardData.files].find(entry => entry.type.startsWith('image/'));
    if (image) { event.preventDefault(); importImage(image); }
  };
  controls.append(tool, color, button('Undo', async () => {
    if (loadingImage || !history.length) return;
    const previous = history.pop();
    loadingImage = true;
    try {
      await restoreBase(previous.base);
      context.putImageData(previous.pixels, 0, 0);
      note.imageBase = previous.base;
      save();
    } catch { status('Could not undo this change.', true); }
    finally { loadingImage = false; }
  }), button('Import image', () => file.click()), file);
  card.append(element('h2', 'Sketch or paste an image'), controls, canvas);
  const coords = event => {
    const bounds = canvas.getBoundingClientRect();
    return [(event.clientX - bounds.left) * canvas.width / bounds.width,
      (event.clientY - bounds.top) * canvas.height / bounds.height];
  };
  function stroke(from, to) {
    const erasing = tool.value === 'Eraser';
    const highlighting = tool.value === 'Highlighter';
    context.save();
    context.lineCap = 'round';
    context.lineWidth = erasing ? 28 : highlighting ? 24 : 5;
    if (erasing) {
      context.globalCompositeOperation = 'destination-out';
    } else {
      context.strokeStyle = color.value;
      context.globalAlpha = highlighting ? .23 : 1;
    }
    context.beginPath();
    context.moveTo(...from);
    context.lineTo(to[0] + .01, to[1]);
    context.stroke();
    context.restore();
    if (erasing) {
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
    stroke(point, point);
  };
  canvas.onpointermove = event => {
    if (!drawingNow || !canvas.hasPointerCapture(event.pointerId)) return;
    const next = coords(event);
    stroke(point, next);
    point = next;
  };
  canvas.onlostpointercapture = () => {
    if (drawingNow) { drawingNow = false; save(); }
  };
  if (note.image) Promise.all([loadImage(note.image), restoreBase(note.imageBase)])
    .then(([image]) => context.drawImage(image, 0, 0))
    .catch(() => status('Could not load this drawing.', true)).finally(() => { loadingImage = false; });
  else loadingImage = false;
}
function audio(card, note) {
  const region = element('section');
  card.append(region);
  function render() {
    region.replaceChildren(element('h2', 'Audio'));
    if (note.audio) {
      const player = element('audio');
      player.controls = true;
      player.src = note.audio;
      region.append(player);
    }
    const start = button(note.audio ? 'Replace recording' : 'Record audio', async () => {
      if (note.audio && !confirm('Replace the current recording?')) return;
      if (recording) return;
      let finish, stream;
      recording = new Promise(resolve => { finish = resolve; });
      start.disabled = true;
      editor.querySelector('.back').disabled = true;
      const release = () => {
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
        recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
        recorder.onstop = async () => {
          try {
            if (chunks.length) {
              note.audio = await dataUrl(new Blob(chunks, { type: 'audio/webm' }));
              changed(note);
            }
            status(chunks.length ? 'Saving recording…' : 'No audio was recorded.');
          } catch { status('Could not save this recording.', true); }
          finally { release(); }
        };
        recorder.start();
        status('Recording audio…');
        start.replaceWith(button('■ Stop recording', () => {
          if (recorder?.state === 'recording') recorder.stop();
        }, 'primary'));
      } catch {
        release();
        status('Microphone unavailable. Check Windows microphone access.', true);
      }
    }, 'primary');
    region.append(start);
  }
  render();
}
function toast(text, undo) {
  const node = $('#toast');
  clearTimeout(toastTimer);
  node.replaceChildren(element('span', text));
  if (undo) node.append(button('Undo', () => { undo(); node.hidden = true; }));
  node.hidden = false;
  node.classList.remove('show');
  void node.offsetWidth;
  node.classList.add('show');
  toastTimer = setTimeout(() => { node.hidden = true; }, 5000);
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
    if (event.button !== 0 || busy || recording || event.target.closest('input, label')) return;
    x0 = event.clientX; y0 = event.clientY; id = event.pointerId; drag = false; dx = 0;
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
function dueFrom(word) {
  const date = new Date(), w = word.toLowerCase();
  if (w === 'today') return dateKey(date);
  if (w === 'tomorrow' || w === 'tmrw') { date.setDate(date.getDate() + 1); return dateKey(date); }
  const target = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'].indexOf(w.slice(0, 3));
  date.setDate(date.getDate() + ((target - date.getDay() + 6) % 7) + 1);
  return dateKey(date);
}
function quickTask(text) {
  const clean = text.trim();
  const match = clean.match(/^(.*?)\s*\b(today|tomorrow|tmrw|(?:mon|tue|wed|thu|fri|sat|sun)(?:day|sday|nesday|rsday|urday)?)\s*$/i);
  return match && match[1].trim() ? { title: match[1].trim(), due: dueFrom(match[2]) } : { title: clean, due: '' };
}
function addTask(text) {
  if (loading || recording || busy) return;
  const { title, due } = quickTask(text);
  const note = {
    id: crypto.randomUUID(), type: 'List', title, body: '', items: [], labels: [], color: 'cream',
    due, pinned: false, status: 'active', image: '', imageBase: '', audio: '', updated: Date.now()
  };
  notes.push(note);
  changed(note);
  view = due && due === dateKey(new Date()) ? 'Today' : 'Notes';
  $('#search').value = '';
  homeView();
  toast(`Added “${title}”${due ? ' · ' + due : ''}`, () => {
    notes = notes.filter(entry => entry !== note);
    changed();
    renderHome();
  });
}
const palette = $('#palette'), cmd = $('#cmd'), results = $('#cmd-list');
let choices = [], picked = 0;
const go = name => () => { view = name; $('#search').value = ''; homeView(); };
const commands = [
  ['New text note', () => create('Text')], ['New checklist', () => create('List')],
  ['New drawing', () => create('Drawing')], ['New audio note', () => create('Audio')],
  ['Go to Today', go('Today')], ['Go to Notes', go('Notes')],
  ['Go to Archive', go('Archive')], ['Go to Trash', go('Trash')],
  ['Open settings', () => { if (!loading && !recording && !busy) show(preferences); }],
  ['Toggle dark theme', () => { theme.value = theme.value === 'dark' ? 'light' : 'dark'; theme.onchange(); }],
  ['Expand or compact panel', () => panelSize.click()],
  ['Export backup', () => $('#export').click()], ['Restore backup', () => $('#restore').click()]
];
function paintChoices() {
  const q = cmd.value.trim(), lower = q.toLowerCase();
  choices = [];
  const matched = commands.filter(([label]) => !lower || label.toLowerCase().includes(lower))
    .map(([label, run]) => ({ label, hint: 'command', run }));
  const task = q ? quickTask(q) : undefined;
  const add = task && { label: 'Add task: ' + task.title, hint: task.due ? 'due ' + task.due : 'no date', run: () => addTask(q) };
  choices.push(...(add && !matched.length ? [add] : []), ...matched, ...(add && matched.length ? [add] : []));
  if (q) {
    const found = notes.filter(note => note.status === 'active' && (note.title + ' ' + note.body).toLowerCase().includes(lower));
    for (const note of found.slice(0, 5)) {
      choices.push({ label: note.title || 'Untitled ' + note.type.toLowerCase(), hint: note.type, run: () => openNote(note) });
    }
  }
  picked = Math.max(0, Math.min(picked, choices.length - 1));
  results.replaceChildren(...choices.map((choice, i) => {
    const row = element('li', '', i === picked ? 'on' : '');
    row.setAttribute('role', 'option');
    row.append(element('span', choice.label), element('small', choice.hint));
    row.onmousedown = event => { event.preventDefault(); runChoice(i); };
    return row;
  }));
  results.children[picked]?.scrollIntoView({ block: 'nearest' });
}
function openPalette() {
  if (loading) return;
  palette.hidden = false;
  cmd.value = '';
  picked = 0;
  paintChoices();
  cmd.focus();
}
function closePalette() { palette.hidden = true; }
function runChoice(i) {
  const choice = choices[i];
  closePalette();
  choice?.run();
}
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
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
    event.preventDefault();
    if (palette.hidden) openPalette(); else closePalette();
  }
});
$('#search').oninput = renderHome;
$('#settings').onclick = () => { if (!loading && !recording && !busy) show(preferences); };
$('[data-home]').onclick = homeView;
for (const [index, type] of types.entries()) {
  const capture = button('', () => create(type));
  const glyph = element('b', ['≡', '✓', '✎', '◉'][index]);
  glyph.setAttribute('aria-hidden', 'true');
  capture.append(glyph, document.createTextNode(type));
  $('#types').append(capture);
}
const panelSize = $('#panel-size');
function displayPanel(mode) {
  document.body.dataset.panel = mode;
  const label = mode === 'compact' ? 'Expand panel' : 'Compact panel';
  panelSize.textContent = mode === 'compact' ? '↗' : '↙';
  panelSize.title = label;
  panelSize.setAttribute('aria-label', label);
}
panelSize.onclick = async () => {
  if (loading || busy) return;
  panelSize.disabled = true;
  try {
    const next = document.body.dataset.panel === 'compact' ? 'expanded' : 'compact';
    displayPanel(await api.panelMode(next));
  } catch (error) { status(error.message, true); }
  finally { panelSize.disabled = false; }
};
const theme = $('#theme');
theme.value = localStorage.getItem('appearance') === 'dark' ? 'dark' : 'light';
document.documentElement.dataset.theme = theme.value;
theme.onchange = () => {
  document.documentElement.dataset.theme = theme.value;
  localStorage.setItem('appearance', theme.value);
};
$('#startup').onchange = async event => {
  const checked = event.target.checked;
  try { await api.startup(checked); status('Startup preference saved'); }
  catch (error) { event.target.checked = !checked; status(error.message, true); }
};
for (const mode of ['export', 'restore']) {
  $('#' + mode).onclick = async () => {
    if (busy) return;
    busy = true;
    try {
      const saved = await flush();
      if (!saved && mode === 'export') return;
      const result = await api.backup(mode);
      if (result.notes) { notes = result.notes; dirty = false; saving = Promise.resolve(true); current = undefined; status('Backup restored'); }
      else if (!result.canceled) status('Backup exported');
    } catch (error) { status(error.message, true); }
    finally { busy = false; }
  };
}
api.onQuickNote(() => create('Text'));
api.onUpdate(async () => {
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
api.onClose(async () => {
  if (busy) return;
  if (recorder?.state === 'recording') recorder.stop();
  if (recording) await recording;
  if (await flush()) api.finishClose();
  else if (confirm('Some changes could not be saved. Close anyway?')) api.finishClose();
});
api.load().then(data => {
  notes = data.notes;
  if (data.glass) document.documentElement.dataset.glass = 'true';
  displayPanel(data.panelMode || 'compact');
  $('#startup').checked = data.startup;
  loading = false;
  renderHome();
  status(data.storageError || 'Saved on this device', Boolean(data.storageError));
}).catch(error => status(error.message, true));
setInterval(() => { if (!home.hidden && !loading) renderHome(); }, 30000);
