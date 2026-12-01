/* global document */
// Wall spike list code, the same in all three versions: a store that changes synchronously and a
// virtualised list with fixed row heights that renders the store in the same event.
(function defineWallList() {
  const ROW_HEIGHT = 28;
  const OVERSCAN = 4;

  function createStore(rows) {
    return { rows, focus: 0, errors: new Map() };
  }

  function move(store, delta) {
    const last = store.rows.length - 1;
    store.focus = Math.max(0, Math.min(last, store.focus + delta));
  }

  function removeFocused(store) {
    if (store.rows.length === 0) return null;
    const index = store.focus;
    const [row] = store.rows.splice(index, 1);
    store.errors.delete(row.id);
    store.focus = Math.min(index, store.rows.length - 1);
    return { row, index };
  }

  function removeById(store, id) {
    const index = store.rows.findIndex(row => row.id === id);
    if (index < 0) return null;
    store.focus = index;
    return removeFocused(store);
  }

  function restore(store, removed, message) {
    store.rows.splice(removed.index, 0, removed.row);
    store.errors.set(removed.row.id, message);
    store.focus = removed.index;
  }

  function makeCell(className) {
    const cell = document.createElement('span');
    cell.className = className;
    return cell;
  }

  function makeRow(onRetry) {
    const element = document.createElement('div');
    element.className = 'row';
    const cells = {
      from: makeCell('from'),
      subject: makeCell('subject'),
      error: makeCell('error'),
      retry: document.createElement('button'),
      date: makeCell('date'),
    };
    cells.retry.textContent = 'Retry';
    cells.retry.dataset.retry = '';
    cells.retry.addEventListener('click', () => onRetry(element.dataset.id));
    element.append(cells.from, cells.subject, cells.error, cells.retry, cells.date);
    return { element, cells };
  }

  function fillRow(slot, store, index) {
    const row = store.rows[index];
    const error = store.errors.get(row.id);
    slot.element.hidden = false;
    slot.element.dataset.id = row.id;
    slot.element.style.transform = `translateY(${index * ROW_HEIGHT}px)`;
    slot.element.classList.toggle('focused', index === store.focus);
    slot.cells.from.textContent = row.from;
    slot.cells.subject.textContent = row.subject;
    slot.cells.error.textContent = error ?? '';
    slot.cells.retry.hidden = !error;
    slot.cells.date.textContent = row.date;
  }

  function keepFocusVisible(scroller, focus) {
    const top = focus * ROW_HEIGHT;
    const bottom = top + ROW_HEIGHT;
    if (top < scroller.scrollTop) scroller.scrollTop = top;
    else if (bottom > scroller.scrollTop + scroller.clientHeight) {
      scroller.scrollTop = bottom - scroller.clientHeight;
    }
  }

  function createListView(scroller, store, onRetry) {
    const track = document.createElement('div');
    track.className = 'track';
    scroller.append(track);
    const poolSize = Math.ceil(scroller.clientHeight / ROW_HEIGHT) + OVERSCAN * 2;
    const pool = Array.from({ length: poolSize }, () => makeRow(onRetry));
    for (const slot of pool) track.append(slot.element);

    function render() {
      track.style.height = `${store.rows.length * ROW_HEIGHT}px`;
      keepFocusVisible(scroller, store.focus);
      const first = Math.max(0, Math.floor(scroller.scrollTop / ROW_HEIGHT) - OVERSCAN);
      pool.forEach((slot, offset) => {
        const index = first + offset;
        if (index < store.rows.length) fillRow(slot, store, index);
        else slot.element.hidden = true;
      });
    }

    scroller.addEventListener('scroll', render, { passive: true });
    return { render };
  }

  globalThis.WallList = { createStore, move, removeFocused, removeById, restore, createListView };
})();
