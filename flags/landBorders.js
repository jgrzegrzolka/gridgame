/**
 * Land-border adjacency: for every place that shares a land border, the
 * codes of the places it touches. The graph the Connect mode walks.
 *
 * `flags/metrics/borders.json` already carries the neighbour COUNT per place
 * ("Poland borders 7 countries"); this is the matching LIST. Same definition
 * as that file (see authoring/build-borders.mjs): distinct sovereign /
 * territorial neighbours sharing a land border, metropolitan only (France's 8
 * do not include Brazil, because French Guiana is its own entry here and
 * carries its own borders). landBorders.test.js pins that every list is
 * symmetric and that its length matches borders.json, so the two files can't
 * drift apart.
 *
 * A few facts worth knowing because they shape puzzles:
 *   - Spain and Morocco touch (Ceuta, Melilla), so Europe connects to Africa.
 *   - Russia touches Poland and Lithuania through Kaliningrad.
 *   - Azerbaijan touches Türkiye through Nakhchivan.
 *   - Hong Kong and Macau each touch China. China's standard count (14) leaves
 *     its own SARs out, which is the one place this list is longer than
 *     borders.json; the test names that exception explicitly.
 *
 * Sub-national entries (Catalonia, Northern Ireland, ...) are left out on
 * purpose: in this game the United Kingdom and Spain are the units you type.
 * Places absent from this table (islands, isolated territories) have no land
 * neighbours.
 *
 * Plain JS module rather than a JSON file because browser modules here never
 * import JSON statically (see tooling/browserImportGraph.test.js), and the
 * table is small enough that a fetch would only add a round trip.
 *
 * @type {Readonly<Record<string, readonly string[]>>}
 */
export const LAND_BORDERS = Object.freeze({
  // ---- Europe ----
  ad: ['es', 'fr'],
  al: ['gr', 'me', 'mk', 'xk'],
  at: ['ch', 'cz', 'de', 'hu', 'it', 'li', 'si', 'sk'],
  ba: ['hr', 'me', 'rs'],
  be: ['de', 'fr', 'lu', 'nl'],
  bg: ['gr', 'mk', 'ro', 'rs', 'tr'],
  by: ['lt', 'lv', 'pl', 'ru', 'ua'],
  ch: ['at', 'de', 'fr', 'it', 'li'],
  cz: ['at', 'de', 'pl', 'sk'],
  de: ['at', 'be', 'ch', 'cz', 'dk', 'fr', 'lu', 'nl', 'pl'],
  dk: ['de'],
  ee: ['lv', 'ru'],
  es: ['ad', 'fr', 'gi', 'ma', 'pt'],
  fi: ['no', 'ru', 'se'],
  fr: ['ad', 'be', 'ch', 'de', 'es', 'it', 'lu', 'mc'],
  gb: ['ie'],
  gi: ['es'],
  gr: ['al', 'bg', 'mk', 'tr'],
  hr: ['ba', 'hu', 'me', 'rs', 'si'],
  hu: ['at', 'hr', 'ro', 'rs', 'si', 'sk', 'ua'],
  ie: ['gb'],
  it: ['at', 'ch', 'fr', 'si', 'sm', 'va'],
  li: ['at', 'ch'],
  lt: ['by', 'lv', 'pl', 'ru'],
  lu: ['be', 'de', 'fr'],
  lv: ['by', 'ee', 'lt', 'ru'],
  mc: ['fr'],
  md: ['ro', 'ua'],
  me: ['al', 'ba', 'hr', 'rs', 'xk'],
  mk: ['al', 'bg', 'gr', 'rs', 'xk'],
  nl: ['be', 'de'],
  no: ['fi', 'ru', 'se'],
  pl: ['by', 'cz', 'de', 'lt', 'ru', 'sk', 'ua'],
  pt: ['es'],
  ro: ['bg', 'hu', 'md', 'rs', 'ua'],
  rs: ['ba', 'bg', 'hr', 'hu', 'me', 'mk', 'ro', 'xk'],
  ru: ['az', 'by', 'cn', 'ee', 'fi', 'ge', 'kp', 'kz', 'lt', 'lv', 'mn', 'no', 'pl', 'ua'],
  se: ['fi', 'no'],
  si: ['at', 'hr', 'hu', 'it'],
  sk: ['at', 'cz', 'hu', 'pl', 'ua'],
  sm: ['it'],
  ua: ['by', 'hu', 'md', 'pl', 'ro', 'ru', 'sk'],
  va: ['it'],
  xk: ['al', 'me', 'mk', 'rs'],

  // ---- Asia / Middle East ----
  ae: ['om', 'sa'],
  af: ['cn', 'ir', 'pk', 'tj', 'tm', 'uz'],
  am: ['az', 'ge', 'ir', 'tr'],
  az: ['am', 'ge', 'ir', 'ru', 'tr'],
  bd: ['in', 'mm'],
  bn: ['my'],
  bt: ['cn', 'in'],
  cn: ['af', 'bt', 'hk', 'in', 'kg', 'kp', 'kz', 'la', 'mm', 'mn', 'mo', 'np', 'pk', 'ru', 'tj', 'vn'],
  ge: ['am', 'az', 'ru', 'tr'],
  hk: ['cn'],
  id: ['my', 'pg', 'tl'],
  il: ['eg', 'jo', 'lb', 'ps', 'sy'],
  in: ['bd', 'bt', 'cn', 'mm', 'np', 'pk'],
  iq: ['ir', 'jo', 'kw', 'sa', 'sy', 'tr'],
  ir: ['af', 'am', 'az', 'iq', 'pk', 'tm', 'tr'],
  jo: ['il', 'iq', 'ps', 'sa', 'sy'],
  kg: ['cn', 'kz', 'tj', 'uz'],
  kh: ['la', 'th', 'vn'],
  kp: ['cn', 'kr', 'ru'],
  kr: ['kp'],
  kw: ['iq', 'sa'],
  kz: ['cn', 'kg', 'ru', 'tm', 'uz'],
  la: ['cn', 'kh', 'mm', 'th', 'vn'],
  lb: ['il', 'sy'],
  mm: ['bd', 'cn', 'in', 'la', 'th'],
  mn: ['cn', 'ru'],
  mo: ['cn'],
  my: ['bn', 'id', 'th'],
  np: ['cn', 'in'],
  om: ['ae', 'sa', 'ye'],
  pk: ['af', 'cn', 'in', 'ir'],
  ps: ['eg', 'il', 'jo'],
  qa: ['sa'],
  sa: ['ae', 'iq', 'jo', 'kw', 'om', 'qa', 'ye'],
  sy: ['il', 'iq', 'jo', 'lb', 'tr'],
  th: ['kh', 'la', 'mm', 'my'],
  tj: ['af', 'cn', 'kg', 'uz'],
  tl: ['id'],
  tm: ['af', 'ir', 'kz', 'uz'],
  tr: ['am', 'az', 'bg', 'ge', 'gr', 'iq', 'ir', 'sy'],
  uz: ['af', 'kg', 'kz', 'tj', 'tm'],
  vn: ['cn', 'kh', 'la'],
  ye: ['om', 'sa'],

  // ---- Africa ----
  ao: ['cd', 'cg', 'na', 'zm'],
  bf: ['bj', 'ci', 'gh', 'ml', 'ne', 'tg'],
  bi: ['cd', 'rw', 'tz'],
  bj: ['bf', 'ne', 'ng', 'tg'],
  bw: ['na', 'za', 'zm', 'zw'],
  cd: ['ao', 'bi', 'cf', 'cg', 'rw', 'ss', 'tz', 'ug', 'zm'],
  cf: ['cd', 'cg', 'cm', 'sd', 'ss', 'td'],
  cg: ['ao', 'cd', 'cf', 'cm', 'ga'],
  ci: ['bf', 'gh', 'gn', 'lr', 'ml'],
  cm: ['cf', 'cg', 'ga', 'gq', 'ng', 'td'],
  dj: ['er', 'et', 'so'],
  dz: ['eh', 'ly', 'ma', 'ml', 'mr', 'ne', 'tn'],
  eg: ['il', 'ly', 'ps', 'sd'],
  eh: ['dz', 'ma', 'mr'],
  er: ['dj', 'et', 'sd'],
  et: ['dj', 'er', 'ke', 'sd', 'so', 'ss'],
  ga: ['cg', 'cm', 'gq'],
  gh: ['bf', 'ci', 'tg'],
  gm: ['sn'],
  gn: ['ci', 'gw', 'lr', 'ml', 'sl', 'sn'],
  gq: ['cm', 'ga'],
  gw: ['gn', 'sn'],
  ke: ['et', 'so', 'ss', 'tz', 'ug'],
  lr: ['ci', 'gn', 'sl'],
  ls: ['za'],
  ly: ['dz', 'eg', 'ne', 'sd', 'td', 'tn'],
  ma: ['dz', 'eh', 'es'],
  ml: ['bf', 'ci', 'dz', 'gn', 'mr', 'ne', 'sn'],
  mr: ['dz', 'eh', 'ml', 'sn'],
  mw: ['mz', 'tz', 'zm'],
  mz: ['mw', 'sz', 'tz', 'za', 'zm', 'zw'],
  na: ['ao', 'bw', 'za', 'zm'],
  ne: ['bf', 'bj', 'dz', 'ly', 'ml', 'ng', 'td'],
  ng: ['bj', 'cm', 'ne', 'td'],
  rw: ['bi', 'cd', 'tz', 'ug'],
  sd: ['cf', 'eg', 'er', 'et', 'ly', 'ss', 'td'],
  sl: ['gn', 'lr'],
  sn: ['gm', 'gn', 'gw', 'ml', 'mr'],
  so: ['dj', 'et', 'ke'],
  ss: ['cd', 'cf', 'et', 'ke', 'sd', 'ug'],
  sz: ['mz', 'za'],
  td: ['cf', 'cm', 'ly', 'ne', 'ng', 'sd'],
  tg: ['bf', 'bj', 'gh'],
  tn: ['dz', 'ly'],
  tz: ['bi', 'cd', 'ke', 'mw', 'mz', 'rw', 'ug', 'zm'],
  ug: ['cd', 'ke', 'rw', 'ss', 'tz'],
  za: ['bw', 'ls', 'mz', 'na', 'sz', 'zw'],
  zm: ['ao', 'bw', 'cd', 'mw', 'mz', 'na', 'tz', 'zw'],
  zw: ['bw', 'mz', 'za', 'zm'],

  // ---- Americas ----
  ar: ['bo', 'br', 'cl', 'py', 'uy'],
  bo: ['ar', 'br', 'cl', 'pe', 'py'],
  br: ['ar', 'bo', 'co', 'gf', 'gy', 'pe', 'py', 'sr', 'uy', 've'],
  bz: ['gt', 'mx'],
  ca: ['us'],
  cl: ['ar', 'bo', 'pe'],
  co: ['br', 'ec', 'pa', 'pe', 've'],
  cr: ['ni', 'pa'],
  do: ['ht'],
  ec: ['co', 'pe'],
  gf: ['br', 'sr'],
  gt: ['bz', 'hn', 'mx', 'sv'],
  gy: ['br', 'sr', 've'],
  hn: ['gt', 'ni', 'sv'],
  ht: ['do'],
  mf: ['sx'],
  mx: ['bz', 'gt', 'us'],
  ni: ['cr', 'hn'],
  pa: ['co', 'cr'],
  pe: ['bo', 'br', 'cl', 'co', 'ec'],
  py: ['ar', 'bo', 'br'],
  sr: ['br', 'gf', 'gy'],
  sv: ['gt', 'hn'],
  sx: ['mf'],
  us: ['ca', 'mx'],
  uy: ['ar', 'br'],
  ve: ['br', 'co', 'gy'],

  // ---- Oceania ----
  pg: ['id'],
});
