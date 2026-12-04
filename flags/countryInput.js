/**
 * The "type a country" text box shared by the find-style games: an
 * `<input class="find-input">` plus its `<ul class="find-suggestions">`
 * dropdown (styles in findFlag/index.css).
 *
 * Behaviour, identical on every page that uses it:
 *   - typing suggests matching countries (flags/engine.js `suggest`: English
 *     and localized names, aliases, diacritics folded), the first row
 *     keyboard-selected;
 *   - typing a full, unambiguous name picks it without Enter
 *     (`exactSingleMatch`);
 *   - Enter picks the selected row, or shakes the box when nothing matches;
 *   - ArrowDown / ArrowUp move the selection (wrapping), Escape clears;
 *   - a click (mousedown, so the input keeps focus) picks a row, and hovering
 *     a row selects it.
 *
 * What a pick MEANS is the page's business: `onPick` receives the country and
 * decides (accept it, reject it with `shake()` / `flashWrongInput()`, clear
 * the box with `clear()`). Extracted from findFlag on its second consumer
 * (Connect). The daily and tic-tac-toe keep their own variants because they
 * add per-row states (already-tried rows, blocked picks) this one doesn't have.
 */

import { suggest, exactSingleMatch, pulseShake } from './engine.js';
import { countryName } from '../i18n.js';

/** @typedef {import('./group.js').Country} Country */

/**
 * Wire an input + suggestion list. Returns the handful of controls a page
 * needs afterwards.
 *
 * @param {{
 *   input: HTMLInputElement,
 *   list: HTMLElement,
 *   getPool: () => Country[],
 *   getExcluded: () => Set<string>,
 *   onPick: (country: Country) => void,
 * }} options
 *   `getPool` / `getExcluded` are read on every keystroke, so a page can swap
 *   its pool on a language switch or grow its exclusions as the round goes.
 * @returns {{
 *   clear: () => void,
 *   refresh: () => void,
 *   shake: () => void,
 * }}
 *   `clear` empties the box and closes the dropdown; `refresh` re-renders the
 *   open dropdown (call it on a language switch so the names re-translate);
 *   `shake` is the "that didn't land" nudge.
 */
export function wireCountryInput({ input, list, getPool, getExcluded, onPick }) {
  const doc = list.ownerDocument;
  /** @type {Country[]} */
  let matches = [];
  let selected = 0;

  function render() {
    list.replaceChildren(...matches.map((country, i) => {
      const li = doc.createElement('li');
      if (i === selected) li.classList.add('selected');
      const name = doc.createElement('span');
      name.textContent = countryName(country);
      li.appendChild(name);
      li.addEventListener('mousedown', (e) => {
        e.preventDefault(); // keep focus in the input
        onPick(country);
      });
      li.addEventListener('mouseenter', () => {
        selected = i;
        markSelected();
      });
      return li;
    }));
    list.hidden = matches.length === 0;
  }

  function markSelected() {
    list.querySelectorAll('li').forEach((li, i) => li.classList.toggle('selected', i === selected));
  }

  function update() {
    matches = suggest(getPool(), input.value, { excludeCodes: getExcluded() });
    selected = 0;
    render();
    const exact = exactSingleMatch(matches, input.value);
    if (exact) onPick(exact);
  }

  function clear() {
    input.value = '';
    matches = [];
    render();
  }

  const shake = () => pulseShake(input);

  input.addEventListener('input', update);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      const picked = matches[selected];
      if (picked) onPick(picked);
      else shake();
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (matches.length === 0) return;
      const step = e.key === 'ArrowDown' ? 1 : -1;
      selected = (selected + step + matches.length) % matches.length;
      markSelected();
    } else if (e.key === 'Escape') {
      clear();
    }
  });

  return { clear, refresh: render, shake };
}

/**
 * The "wrong guess" flash: the box's border goes brand pink and shakes for
 * 700 ms, then settles (see `.find-input.wrong` in findFlag/index.css for why
 * it is pink and not the red answer colour).
 *
 * @param {HTMLInputElement} input
 */
export function flashWrongInput(input) {
  input.classList.remove('wrong', 'shake');
  void input.offsetWidth; // reflow, so re-adding the classes restarts the animation
  input.classList.add('wrong', 'shake');
  setTimeout(() => input.classList.remove('wrong', 'shake'), 700);
}
