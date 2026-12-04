import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderRoute } from './resultView.js';

/** A heading + a flag list, just the surface renderRoute touches. */
function fakeSection() {
  const title = { hidden: false, textContent: 'stale' };
  const list = {
    /** @type {unknown[]} */
    children: ['stale tile'],
    /** @param {...unknown} nodes */
    replaceChildren(...nodes) { this.children = nodes; },
  };
  return { title, list };
}
const tileFor = (/** @type {string} */ code) => `tile:${code}`;

test('renderRoute: heading counts every country on the route, start and end included', () => {
  const { title, list } = fakeSection();
  renderRoute({ title, list, route: ['pt', 'es', 'fr', 'de', 'pl'], label: 'Shortest route: {n}', tileFor });
  assert.equal(title.hidden, false);
  assert.equal(title.textContent, 'Shortest route: 5');
});

test('renderRoute: one flag per country, in route order, from the start to the end', () => {
  const { title, list } = fakeSection();
  renderRoute({ title, list, route: ['pt', 'es', 'ma'], label: 'Your route: {n}', tileFor });
  assert.deepEqual(list.children, ['tile:pt', 'tile:es', 'tile:ma']);
});

test('renderRoute: no route (gave up) hides the heading and empties the list', () => {
  const { title, list } = fakeSection();
  renderRoute({ title, list, route: null, label: 'Your route: {n}', tileFor });
  assert.equal(title.hidden, true);
  assert.equal(title.textContent, '');
  assert.deepEqual(list.children, []);
});

test('renderRoute: re-rendering (language switch) replaces the old heading and tiles', () => {
  const { title, list } = fakeSection();
  renderRoute({ title, list, route: ['a', 'b', 'c'], label: 'Your route: {n}', tileFor });
  renderRoute({ title, list, route: ['a', 'b', 'c'], label: 'Twoja trasa: {n}', tileFor });
  assert.equal(title.textContent, 'Twoja trasa: 3');
  assert.deepEqual(list.children, ['tile:a', 'tile:b', 'tile:c']);
});
