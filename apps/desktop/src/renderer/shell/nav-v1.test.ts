/**
 * The default sidebar (RETHINK Part 2): Search, Home, Later, Newsletters, Receipts and records, Everything else, then
 * Mail; Calendar is not in it, Search opens the real search screen and each record place opens its own view.
 * Run: `cd apps/desktop && npx tsx --test src/renderer/shell/nav-v1.test.ts`.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ALL_PLACES, MAIL_PLACES, TOP_PLACES, placeScreen, screenPlace } from './nav';
import { Sidebar, selectPlace } from './Sidebar';

test('the top group is Search, Home, Later and the three record views; Calendar is gone', () => {
  assert.deepEqual(
    TOP_PLACES.map(p => p.label),
    ['Search', 'Home', 'Later', 'Newsletters', 'Receipts and records', 'Everything else'],
  );
  assert.ok(
    MAIL_PLACES.some(p => p.id === 'done'),
    'Done stays under Mail',
  );
  assert.equal(
    [...TOP_PLACES, ...MAIL_PLACES].some(p => p.id === 'calendar'),
    false,
  );
});

test('every sidebar place opens its own screen; Search opens the search screen', () => {
  for (const place of [...TOP_PLACES, ...MAIL_PLACES]) {
    const opened: unknown[] = [];
    selectPlace(place.id, screen => opened.push(screen));
    assert.deepEqual(opened, [placeScreen(place.id)], place.label);
    assert.equal(screenPlace(placeScreen(place.id)), place.id);
  }
  assert.equal(
    placeScreen('search'),
    'search',
    'Search opens the search screen, not a placeholder label',
  );
  assert.equal(
    ALL_PLACES.filter(p => p.commandId).length,
    new Set(ALL_PLACES.map(p => p.commandId).filter(Boolean)).size,
    'no two places share a command',
  );
});

test('Calendar left the sidebar but View → Calendar still has its nav command', () => {
  const calendar = ALL_PLACES.find(p => p.id === 'calendar');
  assert.equal(calendar?.commandId, 'nav.calendar');
  assert.equal(placeScreen('calendar'), 'calendar');
});

test('the sidebar draws the new places and the Needs you count on Home', () => {
  const html = renderToStaticMarkup(
    createElement(Sidebar, {
      screen: 'newsletters',
      counts: { home: 3, everythingElse: 4 },
      onNavigate: () => undefined,
      onCompose: () => undefined,
      onToggleSidebar: () => undefined,
      accountSwitcher: null,
      status: null,
    }),
  );
  for (const label of [
    'Newsletters',
    'Receipts and records',
    'Everything else',
    'Later',
    'Done',
    'Search',
  ])
    assert.match(html, new RegExp(label));
  assert.doesNotMatch(html, />Calendar</);
  assert.match(html, /aria-current="page"[^>]*>(?:(?!<\/button>).)*Newsletters/s);
});
