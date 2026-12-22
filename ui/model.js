(function (root) {
  const types = ['Text', 'List', 'Drawing', 'Audio'];
  const colors = ['cream', 'mint', 'lavender', 'peach', 'blue', 'sage', 'rose'];
  const priorities = ['', 'low', 'med', 'high'];
  const backdrops = ['vellum', 'dots', 'ruled', 'blueprint'];
  const tapes = ['', 'washi-gold', 'washi-rose', 'washi-sage', 'washi-ink'];
  const stickers = ['', '💡 Idea', '🔥 Urgent', '☕ Break', '✦ Win', '🎨 Art', '📌 Note'];

  function dateKey(date) {
    const pad = value => String(value).padStart(2, '0');
    return [date.getFullYear(), pad(date.getMonth() + 1), pad(date.getDate())].join('-');
  }

  function lastNDays(count, now = new Date()) {
    const days = [];
    for (let i = count - 1; i >= 0; i--) {
      const d = new Date(now.getTime());
      d.setDate(d.getDate() - i);
      days.push(dateKey(d));
    }
    return days;
  }

  function isOverdue(note, today) {
    if (note.status !== 'active' || !note.due || note.due >= today) return false;
    return note.type === 'List' && (!note.items.length || note.items.some(item => !item.done));
  }

  function matches(note, view, query, today) {
    if (view === 'Archive' || view === 'Trash') {
      if (note.status !== view.toLowerCase()) return false;
    } else if (note.status !== 'active') {
      return false;
    }
    if (view === 'Today') {
      if (!(note.due === today || isOverdue(note, today))) return false;
    }
    const q = query.trim().toLowerCase();
    if (!q) return true;
    return [
      note.title,
      note.body,
      note.priority || '',
      note.sticker || '',
      ...note.labels,
      ...note.items.map(item => item.text)
    ]
      .join(' ')
      .toLowerCase()
      .includes(q);
  }

  function dueFrom(word, now = new Date()) {
    const date = new Date(now.getTime());
    const w = word.toLowerCase();
    if (w === 'today') return dateKey(date);
    if (w === 'tomorrow' || w === 'tmrw') {
      date.setDate(date.getDate() + 1);
      return dateKey(date);
    }
    const target = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'].indexOf(w.slice(0, 3));
    if (target < 0) return '';
    date.setDate(date.getDate() + ((target - date.getDay() + 6) % 7) + 1);
    return dateKey(date);
  }

  function parseQuickCapture(raw, now = new Date()) {
    let text = String(raw || '').trim();
    const labels = [];
    text = text.replace(/(?:^|\s)#([a-z0-9_-]+)/gi, (_, tag) => {
      const clean = tag.trim().toLowerCase();
      if (clean && !labels.includes(clean)) labels.push(clean);
      return ' ';
    });

    let priority = '';
    text = text.replace(/(?:^|\s)(!high|!med|!medium|!low|!1|!2|!3|!!)(?=\s|$)/gi, (_, tok) => {
      const t = tok.toLowerCase();
      if (t === '!high' || t === '!1' || t === '!!') priority = 'high';
      else if (t === '!med' || t === '!medium' || t === '!2') priority = 'med';
      else if (t === '!low' || t === '!3') priority = 'low';
      return ' ';
    });

    text = text.replace(/\s+/g, ' ').trim();
    let due = '';
    const dateMatch = text.match(
      /^(.*?)\s*\b(today|tomorrow|tmrw|(?:mon|tue|wed|thu|fri|sat|sun)(?:day|sday|nesday|rsday|urday)?)\s*$/i
    );
    if (dateMatch && dateMatch[1].trim()) {
      due = dueFrom(dateMatch[2], now);
      text = dateMatch[1].trim();
    }

    return {
      title: text || String(raw || '').trim(),
      due,
      labels,
      priority
    };
  }

  function validate(data) {
    const isText = value => typeof value === 'string';
    const isDate = value => isText(value) && (value === '' || /^\d{4}-\d{2}-\d{2}$/.test(value));
    const isMedia = (value, type) =>
      isText(value) &&
      (value === '' ||
        /^media:\/\/[a-z0-9._-]+$/i.test(value) ||
        new RegExp(
          '^data:' + type + '/[a-z0-9.+-]+(?:;codecs=[a-z0-9.,-]+)?;base64,[a-z0-9+/=]+$',
          'i'
        ).test(value));
    const valid = note =>
      note &&
      [note.id, note.title, note.body, note.due].every(isText) &&
      /^[a-z0-9-]+$/i.test(note.id) &&
      types.includes(note.type) &&
      colors.includes(note.color) &&
      ['active', 'archive', 'trash'].includes(note.status) &&
      typeof note.pinned === 'boolean' &&
      Number.isFinite(note.updated) &&
      isDate(note.due) &&
      Array.isArray(note.labels) &&
      note.labels.every(isText) &&
      Array.isArray(note.items) &&
      note.items.every(item => item && isText(item.text) && typeof item.done === 'boolean') &&
      (note.habitDates == null ||
        (Array.isArray(note.habitDates) && note.habitDates.every(d => isText(d) && /^\d{4}-\d{2}-\d{2}$/.test(d)))) &&
      isMedia(note.image, 'image') &&
      isMedia(note.imageBase ?? '', 'image') &&
      isMedia(note.audio, 'audio');

    if (
      data?.version !== 1 ||
      !Array.isArray(data.notes) ||
      !data.notes.every(valid) ||
      new Set(data.notes.map(note => note.id)).size !== data.notes.length
    ) {
      throw new Error('This file is not a valid Daydesk backup.');
    }
    return data;
  }

  const model = {
    types,
    colors,
    priorities,
    backdrops,
    tapes,
    stickers,
    dateKey,
    lastNDays,
    isOverdue,
    matches,
    dueFrom,
    parseQuickCapture,
    validate
  };
  if (typeof module !== 'undefined') module.exports = model;
  else root.model = model;
})(globalThis);
