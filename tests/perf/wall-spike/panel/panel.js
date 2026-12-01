/* global document, requestAnimationFrame, PerformanceObserver */
// Wall spike panel: reads its keys from the keys file the core hands it, changes its own copy at
// once, tells the core, and puts a refused change back with Retry. It never holds an email body.
(function startPanel() {
  const { createStore, move, removeFocused, removeById, restore, createListView } =
    globalThis.WallList;
  const scroller = document.getElementById('list');
  const state = { port: null, store: null, view: null, keymap: new Map(), seq: 0 };
  const pending = new Map();
  let phase = newPhase('idle');

  function newPhase(name) {
    return {
      name,
      samples: [],
      frames: [],
      loaf: [],
      slowEvents: [],
      handled: { next: 0, previous: 0, done: 0 },
      confirmed: 0,
      refused: 0,
      coreKeysSeen: 0,
    };
  }

  function observe(type, onEntry, extra) {
    try {
      new PerformanceObserver(list => list.getEntries().forEach(onEntry)).observe({
        type,
        ...extra,
      });
    } catch {
      // Not every runtime has every entry type; the report then shows zero entries.
    }
  }

  observe('long-animation-frame', entry => phase.loaf.push(entry.duration));
  observe(
    'event',
    entry => {
      if (entry.name === 'keydown') phase.slowEvents.push(entry.duration);
    },
    { durationThreshold: 16 },
  );

  function watchFrames(current) {
    let last = null;
    function frame(now) {
      if (phase !== current) return;
      if (last !== null) current.frames.push(now - last);
      last = now;
      requestAnimationFrame(frame);
    }
    requestAnimationFrame(frame);
  }

  function afterNextPaint(callback) {
    requestAnimationFrame(() => {
      const channel = new MessageChannel();
      channel.port1.onmessage = () => callback(performance.now());
      channel.port2.postMessage(0);
    });
  }

  function send(message) {
    state.port.postMessage(message);
  }

  function sendDone(removed, sample) {
    state.seq += 1;
    pending.set(state.seq, { removed, sample });
    send({ type: 'change', seq: state.seq, op: 'done', id: removed.row.id });
  }

  // Changes the panel's own copy and returns the removed row for E, so the core is told only
  // after key-to-state is taken.
  function runCommand(command) {
    phase.handled[command] += 1;
    if (command === 'next') move(state.store, 1);
    else if (command === 'previous') move(state.store, -1);
    else if (command === 'done') return removeFocused(state.store);
    return null;
  }

  function isCoreKey(event) {
    const k = event.key.toLowerCase() === 'k' && (event.metaKey || event.ctrlKey);
    return event.key === 'Escape' || k;
  }

  function onKeydown(event) {
    if (event.isComposing || !state.store) return;
    if (isCoreKey(event)) {
      phase.coreKeysSeen += 1;
      return;
    }
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const command = state.keymap.get(event.key.toLowerCase());
    if (!command) return;
    event.preventDefault();
    const start = event.timeStamp;
    const sample = { key: command, start, state: 0, paint: 0, confirm: null };
    const removed = runCommand(command);
    sample.state = performance.now() - start;
    if (removed) sendDone(removed, sample);
    state.view.render();
    phase.samples.push(sample);
    afterNextPaint(now => {
      sample.paint = now - start;
    });
  }

  function onConfirm(message) {
    const entry = pending.get(message.seq);
    if (!entry) return;
    pending.delete(message.seq);
    if (entry.sample) entry.sample.confirm = performance.now() - entry.sample.start;
    if (message.ok) {
      phase.confirmed += 1;
      return;
    }
    phase.refused += 1;
    restore(state.store, entry.removed, message.error);
    state.view.render();
  }

  function onRetry(id) {
    const removed = removeById(state.store, id);
    if (!removed) return;
    sendDone(removed, null);
    state.view.render();
  }

  function canReachCoreDom() {
    if (window.parent === window) return location.protocol === 'aplos-core:';
    try {
      return Boolean(window.parent.document);
    } catch {
      return false;
    }
  }

  function snapshot() {
    const store = state.store;
    const focused = store.rows[store.focus];
    const errorIds = [...store.errors.keys()];
    const retryShown = document.querySelectorAll('[data-retry]:not([hidden])').length;
    return {
      focus: store.focus,
      focusedId: focused?.id,
      rowCount: store.rows.length,
      errorIds,
      retryShown,
    };
  }

  function report() {
    const { samples, ...rest } = phase;
    const clean = samples.map(({ start: _start, ...sample }) => sample);
    return { ...rest, samples: clean, ...snapshot() };
  }

  function onInit(message) {
    const fields = new Set(message.rows.flatMap(row => Object.keys(row)));
    state.keymap = new Map(Object.entries(message.keys.bindings));
    state.store = createStore(message.rows);
    state.view = createListView(scroller, state.store, onRetry);
    state.view.render();
    scroller.focus();
    send({
      type: 'ready',
      fields: [...fields],
      origin: location.origin,
      canReachCoreDom: canReachCoreDom(),
    });
  }

  const handlers = {
    init: onInit,
    confirm: onConfirm,
    begin(message) {
      phase = newPhase(message.phase);
      watchFrames(phase);
      send({ type: 'begun' });
    },
    end() {
      const done = report();
      phase = newPhase('idle');
      send({ type: 'report', report: done });
    },
    snapshot() {
      send({ type: 'snapshot', snapshot: snapshot() });
    },
  };

  window.addEventListener('keydown', onKeydown, true);
  window.addEventListener('message', event => {
    const fromCore = event.source === window || event.source === window.parent;
    if (!fromCore || event.data !== 'wall-port' || state.port) return;
    state.port = event.ports[0];
    state.port.onmessage = ({ data }) => handlers[data.type]?.(data);
    send({ type: 'hello' });
  });
})();
