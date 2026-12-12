import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { PanelsGroupView, REVOKE_FAILED } from './PanelsGroup';

// A made-up panel you added, as Settings → Blocks lists it.

const ROW = { name: 'triage', title: 'Triage board', access: 'The soccer section, record only.' };
const noop = () => undefined;

test('each panel you added shows what you granted it and Revoke', () => {
  const html = renderToStaticMarkup(<PanelsGroupView rows={[ROW]} failed={null} onRevoke={noop} />);
  assert.match(html, /Panels/);
  assert.match(html, /Triage board/);
  assert.match(html, /The soccer section, record only\./);
  assert.match(html, /aria-label="Revoke Triage board"/);
  assert.doesNotMatch(html, new RegExp(REVOKE_FAILED));
});

test('a failed Revoke says so under its row; no panels, no group', () => {
  const html = renderToStaticMarkup(
    <PanelsGroupView rows={[ROW]} failed="triage" onRevoke={noop} />,
  );
  assert.match(html, /could not revoke it/);
  assert.equal(
    renderToStaticMarkup(<PanelsGroupView rows={[]} failed={null} onRevoke={noop} />),
    '',
  );
});
