/**
 * The flag tile of the find-style games: a small 4:3 flag in a
 * `<li class="find-tile hover-tip">` (styles in findFlag/index.css and
 * common.css), named by a hover bubble, opening the flag zoom dialog on click.
 *
 * Extracted from findFlag on its second consumer (Connect). The daily builds
 * its own tiles because they carry extra corner pills (rank, metric value,
 * find rate).
 *
 * Registered with `bindTileCountry`, so `refreshTileNames()` re-translates the
 * name, hover bubble and alt text on a soft language switch.
 */

import { countryName } from '../i18n.js';
import { bindTileCountry } from '../langRefresh.js';
import { openFlagZoom } from './flagZoom.js';

/**
 * @param {import('./group.js').Country} country
 * @param {{ svgBase: string, zoom?: import('./flagZoom.js').ZoomDialog | null }} options
 *   `svgBase` is the page-relative path to `flags/svg/`; `zoom` is the page's
 *   `<dialog id="zoom">` (omit it for a tile that doesn't open anything).
 * @returns {HTMLLIElement}
 */
export function createFlagTile(country, { svgBase, zoom = null }) {
  const displayName = countryName(country);
  const li = document.createElement('li');
  li.className = 'find-tile hover-tip';
  // `data-name` is the site-wide "this tile's country" attribute other rules
  // and tests read; `data-tip` feeds the hover bubble.
  li.dataset.name = displayName;
  li.dataset.tip = displayName;
  bindTileCountry(li, country);
  if (zoom) {
    // Read the name at click time so a language switch since is honoured.
    li.addEventListener('click', () => openFlagZoom(zoom, {
      code: country.code,
      displayName: countryName(country),
      svgBase,
    }));
  }
  const img = document.createElement('img');
  img.src = `${svgBase}${country.code}.svg`;
  img.alt = displayName;
  img.loading = 'lazy';
  li.appendChild(img);
  return li;
}
