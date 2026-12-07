(function (root) {
  const types = ['Text', 'List', 'Drawing', 'Audio'];
  const colors = ['cream', 'mint', 'lavender', 'peach', 'blue'];
  function dateKey(date) {
    const pad = value => String(value).padStart(2, '0');
    return [date.getFullYear(), pad(date.getMonth() + 1), pad(date.getDate())].join('-');
  }
  function matches(note, view, query, today) {
    if (view === 'Archive' || view === 'Trash') {
      if (note.status !== view.toLowerCase()) return false;
    } else if (note.status !== 'active') return false;
    if (view === 'Today') {
      const openTask = note.type === 'List' && (!note.items.length || note.items.some(item => !item.done));
      if (!(note.due === today || (note.due && note.due < today && openTask))) return false;
    }
    return [note.title, note.body, ...note.labels, ...note.items.map(item => item.text)]
      .join(' ').toLowerCase().includes(query.trim().toLowerCase());
  }
  function validate(data) {
    const isText = value => typeof value === 'string';
    const isMedia = (value, type) => isText(value) &&
      (value === '' || new RegExp('^data:' + type + '/[a-z0-9.+-]+(?:;codecs=[a-z0-9.,-]+)?;base64,[a-z0-9+/=]+$', 'i').test(value));
    const valid = note => note && [note.id, note.title, note.body, note.due].every(isText) &&
      /^[a-z0-9-]+$/i.test(note.id) && types.includes(note.type) && colors.includes(note.color) &&
      ['active', 'archive', 'trash'].includes(note.status) && typeof note.pinned === 'boolean' &&
      Number.isFinite(note.updated) && (note.due === '' || /^\d{4}-\d{2}-\d{2}$/.test(note.due)) &&
      Array.isArray(note.labels) && note.labels.every(isText) &&
      Array.isArray(note.items) && note.items.every(item => item && isText(item.text) && typeof item.done === 'boolean') &&
      isMedia(note.image, 'image') && isMedia(note.imageBase ?? '', 'image') && isMedia(note.audio, 'audio');
    if (data?.version !== 1 || !Array.isArray(data.notes) || !data.notes.every(valid) ||
        new Set(data.notes.map(note => note.id)).size !== data.notes.length) {
      throw new Error('This file is not a valid Daydesk backup.');
    }
    return data;
  }
  const model = { types, colors, dateKey, matches, validate };
  if (typeof module !== 'undefined') module.exports = model;
  else root.model = model;
})(globalThis);
