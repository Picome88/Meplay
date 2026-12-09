// =====================================================================
// my-tags.js  -  My personal tag filters (Type + Production + Status)
//
// HOW IT WORKS
//  * my_tags.json holds the list of PEOPLE (me = "Pico" and my friends) and,
//    for every game I tagged, its "type", "production" and "status".
//  * Every option is a 4-state checkbox (Off / OR / AND / Exclude). The
//    matching rule is the shared matchesTri() in app-sqlite.js.
//  * Different filters (Type, Status, players, time, ...) combine with AND.
//  * The colors of the tags are all in ONE table: TAG_COLORS (below).
//
// DATA SHAPE (my_tags.json)
//   {
//     "people": [ {"key":"pico","name":"Pico","color":"#C62828"}, ... ],
//     "games": { "<bggId>": { "type": ["bga_ready","pico"],
//                             "production": ["pnp"],
//                             "status": { "pico": ["played"], "mohsen": ["learned"] } } }
//   }
//  * A person's key is also the shelf option under Type > Physical.
//  * Status is stored PER PERSON. game.my_tags.status is still the union of all
//    people (Extract and the panel use it). The Status FILTER works per person:
//    its values are "personKey:statusKey" (game.my_filter.status, see below).
//  * ACTIVE PEOPLE: a strip of checkbox bubbles at the top decides
//    which people are VISIBLE in the Type and Status lists. Nobody ticked =
//    everyone visible. It only changes what is shown, never the data.
//  * Old files (status as a plain array, "mine" as a shelf) are read fine:
//    they are converted in memory and only rewritten when saved.
//
// TO ADD A NEW FRIEND: use the Friends button in Edit mode (my-edit.js).
// No code change is needed: the shelf options are built from the people list.
// =====================================================================

// Where my_tags.json lives (used by edit mode, see my-edit.js)
// The repository comes from config.ini (github_repo): app-sqlite.js sets it when the
// settings are loaded. The value below is only a fallback.
let MYTAGS_REPO = 'Picome88/Meplay';
const MYTAGS_FILE = 'my_tags.json';
const MYTAGS_TOKEN_KEY = 'meplay_gh_token';

// The key of the owner (the shelf owner). The ONE place where it is written.
const OWNER_KEY = 'pico';

// ---------------------------------------------------------------------
// PEOPLE
// ---------------------------------------------------------------------

// Every color keeps a contrast of at least 4.5:1 with white text
const PERSON_PALETTE = ['#C62828', '#8D6E00', '#00796B', '#3949AB', '#8E24AA', '#455A64', '#5D7A00', '#6D4C41'];

const DEFAULT_PEOPLE = [
  { key: OWNER_KEY, name: 'Pico', color: '#C62828' },
  { key: 'mohsen', name: 'Mohsen', color: '#8D6E00' },
  { key: 'amirali', name: 'Amirali', color: '#00796B' }
];

// A person key shares its space with every other "type" option, so these are taken.
// ("mine" is the old name of Pico's shelf.)
const RESERVED_PERSON_KEYS = ['other', 'physical', 'digital', 'bga_ready', 'bga_beta', 'other_site',
  'pnp', 'produced_iran', 'produced_original', 'interested', 'learned', 'played', 'replay',
  'any', 'all', 'none', 'mine'];

const PERSON_NAME_MAX = 24;
const PERSON_KEY_MAX = 24;
const PEOPLE_MAX = 12;

// The cleaned list of people. Replaced when my_tags.json is loaded.
let PEOPLE = DEFAULT_PEOPLE.map(p => Object.assign({}, p));

function isValidPersonKey(key) {
  return typeof key === 'string' && /^[a-z0-9_]{1,24}$/.test(key) && !RESERVED_PERSON_KEYS.includes(key);
}

function isValidPersonColor(color) {
  if (typeof color !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(color)) return false;
  return contrastWithWhite(color) >= 4.5;
}

// WCAG contrast of a #RRGGBB color against white
function contrastWithWhite(hex) {
  const channel = i => {
    const v = parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  };
  const lum = 0.2126 * channel(0) + 0.7152 * channel(1) + 0.0722 * channel(2);
  return 1.05 / (lum + 0.05);
}

// Trimmed, inner spaces collapsed, no control characters. '' when not usable.
function cleanPersonName(name) {
  if (typeof name !== 'string') return '';
  const clean = name.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').replace(/\s+/g, ' ').trim();
  return Array.from(clean).length <= PERSON_NAME_MAX ? clean : '';
}

// The first palette color that no person uses (the first one when all are used)
function nextPersonColor(people) {
  const used = new Set((people || []).map(p => String(p.color).toUpperCase()));
  return PERSON_PALETTE.find(c => !used.has(c)) || PERSON_PALETTE[0];
}

// Makes a key from a name: "Sam Lee" -> "sam_lee". Keys never change later.
function makePersonKey(name, existingKeys) {
  const taken = new Set(existingKeys || []);
  const clip = text => text.slice(0, PERSON_KEY_MAX).replace(/_+$/, '');
  let base = clip(String(name || '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, ''));
  if (base.length < 2 || RESERVED_PERSON_KEYS.includes(base)) {
    do {
      base = 'p_' + Math.random().toString(36).slice(2, 6).padEnd(4, '0');
    } while (taken.has(base));
  }
  let key = base;
  for (let n = 2; taken.has(key); n++) {
    const suffix = `_${n}`;
    key = clip(base.slice(0, PERSON_KEY_MAX - suffix.length)) + suffix;
  }
  return key;
}

// Cleans a "people" list read from the file. Never throws.
// Missing / empty / unusable -> the three default people. Otherwise: bad entries
// are dropped, "pico" is added (and kept first) when it is missing.
function normalizePeople(raw) {
  const defaults = () => DEFAULT_PEOPLE.map(p => Object.assign({}, p));
  if (!Array.isArray(raw) || raw.length === 0) {
    if (raw !== undefined && raw !== null) console.warn('my_tags.json: "people" is empty or not a list, using the defaults');
    return defaults();
  }
  const out = [];
  const keys = new Set();
  const names = new Set();
  let dropped = 0;
  raw.forEach(p => {
    const name = p && typeof p === 'object' ? cleanPersonName(p.name) : '';
    if (!p || typeof p !== 'object' || !isValidPersonKey(p.key) || !name ||
        keys.has(p.key) || names.has(name.toLowerCase())) {
      dropped++;
      return;
    }
    keys.add(p.key);
    names.add(name.toLowerCase());
    out.push({ key: p.key, name, color: isValidPersonColor(p.color) ? p.color.toUpperCase() : '' });
  });
  if (!out.some(p => p.key === OWNER_KEY)) {
    let name = 'Pico';
    for (let n = 2; names.has(name.toLowerCase()); n++) name = `Pico ${n}`;
    out.unshift({ key: OWNER_KEY, name, color: '' });
    dropped++;
  } else if (out[0].key !== OWNER_KEY) {
    out.unshift(out.splice(out.findIndex(p => p.key === OWNER_KEY), 1)[0]);
  }
  // colors that are missing or bad: take the next free palette color
  out.forEach(p => {
    if (!p.color) p.color = nextPersonColor(out.filter(q => q.color));
  });
  if (dropped) console.warn(`my_tags.json: ${dropped} entry(ies) in "people" were fixed or ignored`);
  return out;
}

// Old shape -> new shape, for ONE game entry. Returns a new object, the key
// order and every unknown key are kept. Never throws.
function normalizeEntry(entry) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return {};
  const out = {};
  Object.keys(entry).forEach(k => {
    const v = entry[k];
    if (k === 'type' && Array.isArray(v)) {
      const list = [];
      v.forEach(t => {
        const key = t === 'mine' ? OWNER_KEY : t;
        if (!(key === OWNER_KEY && list.includes(OWNER_KEY))) list.push(key);
      });
      out.type = list;
    } else if (k === 'status') {
      if (Array.isArray(v)) out.status = { pico: v.slice() };
      else if (v && typeof v === 'object') out.status = Object.assign({}, v);
      else out.status = v;
    } else {
      out[k] = v;
    }
  });
  return out;
}

function personByKey(key) {
  return PEOPLE.find(p => p.key === key) || null;
}
function personName(key) {
  const p = personByKey(key);
  return p ? p.name : String(key);
}
function personColor(key) {
  const p = personByKey(key);
  return p ? p.color : '#555555';
}

// ---------------------------------------------------------------------
// TAG GROUPS (the filters). Other files read TAG_GROUPS, so it is rebuilt IN
// PLACE: the Physical options are one per person, then "Others".
// ---------------------------------------------------------------------
const TAG_GROUPS = [];

function buildTagGroups() {
  TAG_GROUPS.length = 0;
  TAG_GROUPS.push(
    {
      id: 'type',
      title: 'Type',
      sections: [
        {
          key: 'physical',
          label: 'Physical (any)',
          options: PEOPLE.map(p => ({ key: p.key, label: p.name })).concat([{ key: 'other', label: 'Others' }])
        },
        {
          key: 'digital',
          label: 'Digital (any)',
          options: [
            { key: 'bga_ready', label: 'BGA (Normal)' },
            { key: 'bga_beta', label: 'BGA (Alfa/Beta)' },
            { key: 'other_site', label: 'Elsewhere' }
          ]
        }
      ]
    },
    {
      id: 'production',
      title: 'Production',
      sections: [
        {
          key: null, // no parent heading: plain list
          options: [
            { key: 'pnp', label: 'PnP' },
            { key: 'produced_iran', label: 'Iranian' },
            { key: 'produced_original', label: 'Original' }
          ]
        }
      ]
    },
    {
      id: 'status',
      title: 'Status',
      sections: [
        {
          key: null, // no parent heading: plain list
          options: [
            { key: 'interested', label: 'Wanted' },
            { key: 'learned', label: 'Known' },
            { key: 'played', label: 'Played' },
            { key: 'replay', label: 'Revisit' }
          ]
        }
      ]
    }
  );
}
buildTagGroups();

// ---------------------------------------------------------------------
// TAG COLORS - the one and only place where tag colors are defined.
// Key = "group/option" (the same keys as in TAG_GROUPS above).
// Text on every tag is white. All colors keep a contrast of at least 4.5:1.
// An option without its own row uses the row of its parent heading
// (every person's shelf -> 'type/physical'), then grey.
// A person's own color (the dot) comes from the people list: colorForPerson().
// ---------------------------------------------------------------------
const TAG_TEXT_COLOR = '#ffffff';
const TAG_DEFAULT_COLOR = '#555555';
const TAG_COLORS = {
  // Type > Physical (brown family)
  'type/physical': '#9C6040',   // every person's shelf
  'type/other': '#7A6A60',

  // Type > Digital
  'type/bga_ready': '#4169E1',  // BGA (Normal)
  'type/bga_beta': '#A044D0',   // BGA (Alfa/Beta)
  'type/other_site': '#0B7FA8', // Elsewhere

  // Production (all the same)
  'production/pnp': '#587890',
  'production/produced_iran': '#587890',
  'production/produced_original': '#587890',

  // Status
  'status/interested': '#E0147A', // Wanted
  'status/learned': '#0B7F3C',    // Known
  'status/played': '#7D7269',     // Played
  'status/replay': '#C44409'      // Revisit
};

function colorForTag(groupId, optionKey) {
  const exact = TAG_COLORS[`${groupId}/${optionKey}`];
  if (exact) return exact;
  const group = TAG_GROUPS.find(g => g.id === groupId);
  const parent = group ? sectionKeyOf(group, optionKey) : null;
  return (parent && TAG_COLORS[`${groupId}/${parent}`]) || TAG_DEFAULT_COLOR;
}

function colorForPerson(key) {
  return personColor(key);
}

// myTagData = { "173346": { type: ["pico"], production: ["pnp"], status: { pico: ["played"] } }, ... }
let myTagData = {};

function myTagKey(x) {
  return String(x).trim().toLowerCase();
}

// Other files can ask to be called when the people are known (end of loadMyTags)
const myTagsLoadedHooks = [];
function onMyTagsLoaded(fn) {
  if (typeof fn === 'function') myTagsLoadedHooks.push(fn);
}

async function loadMyTags() {
  let data = null;

  // If a token is saved (edit mode), read straight from GitHub: always the
  // newest version, even before GitHub Pages has finished rebuilding.
  let token = '';
  try { token = localStorage.getItem(MYTAGS_TOKEN_KEY) || ''; } catch (e) { /* ignore */ }
  if (token) {
    try {
      const res = await fetch(
        `https://api.github.com/repos/${MYTAGS_REPO}/contents/${MYTAGS_FILE}?t=${Date.now()}`,
        { cache: 'no-store', headers: { 'Authorization': `Bearer ${token}`, 'Accept': 'application/vnd.github.raw+json' } }
      );
      if (res.ok) data = await res.json();
    } catch (e) {
      console.warn('Could not read tags from GitHub API, using the published file instead:', e);
    }
  }

  if (!data) {
    try {
      const response = await fetch('./my_tags.json?v=' + Date.now(), { cache: 'no-store' });
      if (!response.ok) throw new Error(response.status);
      data = await response.json();
    } catch (e) {
      console.warn('Could not load my_tags.json (tag filters will be empty):', e);
    }
  }

  const root = data && typeof data === 'object' && !Array.isArray(data) ? data : {};
  PEOPLE = normalizePeople(root.people);
  buildTagGroups();

  const games = root.games && typeof root.games === 'object' && !Array.isArray(root.games) ? root.games : {};
  myTagData = {};
  Object.keys(games).forEach(id => { myTagData[id] = normalizeEntry(games[id]); });
  console.log('Loaded my_tags.json:', Object.keys(myTagData).length, 'games tagged,', PEOPLE.length, 'people');

  myTagsLoadedHooks.forEach(fn => {
    try { fn(); } catch (e) { console.warn('A my_tags hook failed:', e); }
  });
}

// Which parent-heading key does an option belong to? (e.g. pico -> physical)
function sectionKeyOf(group, optionKey) {
  for (const s of group.sections) {
    if (s.key && s.options.some(o => o.key === optionKey)) return s.key;
  }
  return null;
}

// The status keys of one person on one game entry ([] when none or unusable)
function entryStatusOf(entry, personKey) {
  const st = entry && entry.status;
  const list = st && typeof st === 'object' && !Array.isArray(st) ? st[personKey] : null;
  return Array.isArray(list) ? list : [];
}

// Puts game.my_tags = { type: Set, production: Set, status: Set } on a game.
// Parent headings (physical/digital) are added automatically.
// status is the UNION of every person's statuses, so the Status filter matches
// a game when ANY person has that status.
// Also game.my_status = { personKey: Set } (only people with a status), used by
// the game panel and by Extract.
function applyMyTags(game) {
  const entry = myTagData[String(game.id)] || {};
  const result = {};
  TAG_GROUPS.forEach(group => {
    const keys = new Set();
    if (group.id === 'status') {
      PEOPLE.forEach(p => entryStatusOf(entry, p.key).forEach(k => keys.add(k)));
    } else {
      (Array.isArray(entry[group.id]) ? entry[group.id] : []).forEach(k => {
        keys.add(k);
        const parent = sectionKeyOf(group, k);
        if (parent) keys.add(parent);
      });
    }
    result[group.id] = keys;
  });
  game.my_tags = result;

  const perPerson = {};
  PEOPLE.forEach(p => {
    const list = entryStatusOf(entry, p.key);
    if (list.length) perPerson[p.key] = new Set(list);
  });
  game.my_status = perPerson;
  applyMyFilterValues(game);
}

// ---------------------------------------------------------------------
// ACTIVE PEOPLE
// The strip at the top decides which people are VISIBLE in the Type and
// Status lists. Nobody ticked = everyone visible. Data is never removed.
// The pure logic comes first (no DOM), so it can be tested on its own.
// ---------------------------------------------------------------------
const ACTIVE_PEOPLE_KEY = 'meplay_active_people';
let activePeople = [];   // person keys, in PEOPLE order, no duplicates

// Only keys that exist in PEOPLE, in PEOPLE order, each once
function sanitizePeopleKeys(keys, people) {
  const wanted = new Set(Array.isArray(keys) ? keys : []);
  return people.map(p => p.key).filter(k => wanted.has(k));
}

// A shared link (?people=...) wins; otherwise what the browser stored.
// Broken stored data means nobody is ticked.
function resolveActivePeople(search, storedRaw, people) {
  const params = new URLSearchParams(search || '');
  if (params.has('people')) {
    return sanitizePeopleKeys((params.get('people') || '').split(',').filter(Boolean), people);
  }
  let list = [];
  try {
    const parsed = JSON.parse(storedRaw);
    if (Array.isArray(parsed)) list = parsed;
  } catch (e) { /* broken data = nobody */ }
  return sanitizePeopleKeys(list, people);
}

// The one rule used everywhere: nobody ticked = everyone is visible
function visiblePeopleKeys(active, people) {
  return active.length ? active.slice() : people.map(p => p.key);
}

// Status values for the filter: "personKey:statusKey" (all people, visible or not)
function flatStatusValues(statusByPerson, peopleKeys) {
  const out = [];
  peopleKeys.forEach(k => {
    const set = statusByPerson && statusByPerson[k];
    if (set) set.forEach(s => out.push(`${k}:${s}`));
  });
  return out;
}

// Type values for the filter: like game.my_tags.type, but "physical" is only
// there when the game sits on the shelf of a VISIBLE person (or in Others)
function typeFilterValues(typeKeys, visibleKeys) {
  const out = [];
  let physical = false;
  typeKeys.forEach(k => {
    if (k === 'physical') return;   // recomputed below
    out.push(k);
    if (k === 'other' || visibleKeys.includes(k)) physical = true;
  });
  if (physical) out.push('physical');
  return out;
}

// Does one of the visible people have this status? (used for the main-row counts)
function gameHasStatusAmong(values, visibleKeys, statusKey) {
  return visibleKeys.some(k => values.includes(`${k}:${statusKey}`));
}

// State of a main row from the states (0-3) of the visible people's rows:
// the shared state, or "mixed" when they differ (no rows = Off)
function mainRowState(states) {
  if (!states.length) return 0;
  return states.every(s => s === states[0]) ? states[0] : 'mixed';
}

// What a click on a main row does: mixed -> OR, otherwise the next state in the cycle
function mainRowNext(state) {
  return state === 'mixed' ? 1 : (state + 1) % 4;
}

// game.my_filter is used ONLY by the filters. game.my_tags / game.my_status
// stay as they are (Extract, panel, tag modal and List read them).
function applyMyFilterValues(game) {
  const visible = visiblePeopleKeys(activePeople, PEOPLE);
  const types = game.my_tags && game.my_tags.type ? Array.from(game.my_tags.type) : [];
  game.my_filter = {
    type: typeFilterValues(types, visible),
    status: flatStatusValues(game.my_status || {}, PEOPLE.map(p => p.key))
  };
}

function rebuildMyFilterValues(games = allGames) {
  games.forEach(applyMyFilterValues);
}

function readActivePeople() {
  let raw = null;
  try { raw = localStorage.getItem(ACTIVE_PEOPLE_KEY); } catch (e) { /* ignore */ }
  activePeople = resolveActivePeople(window.location.search, raw, PEOPLE);
}

// Only called when the user toggles a bubble (a shared link must not overwrite it)
function storeActivePeople() {
  try { localStorage.setItem(ACTIVE_PEOPLE_KEY, JSON.stringify(activePeople)); } catch (e) { /* ignore */ }
}

function isPersonVisible(key) {
  return activePeople.length === 0 || activePeople.includes(key);
}

// ---------- the strip of people bubbles ----------

function setupPeopleStrip() {
  const strip = document.getElementById('people-strip');
  if (!strip) return;
  strip.textContent = '';

  PEOPLE.forEach(p => {
    const bubble = document.createElement('label');
    bubble.className = 'people-bubble';
    bubble.style.setProperty('--person-color', p.color);
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.className = 'people-bubble-input';
    input.value = p.key;
    input.checked = activePeople.includes(p.key);
    const tick = document.createElement('span');
    tick.className = 'people-bubble-tick';
    tick.setAttribute('aria-hidden', 'true');
    tick.textContent = '\u2713';
    const name = document.createElement('span');
    name.className = 'people-bubble-name';
    name.textContent = p.name;   // free text: never innerHTML
    bubble.append(input, tick, name);
    input.addEventListener('change', () => togglePerson(p.key, input.checked));
    strip.appendChild(bubble);
  });

  const caption = document.createElement('span');
  caption.className = 'people-caption';
  strip.appendChild(caption);

  // Edit mode only (the CSS hides it otherwise): opens the Friends window of my-edit.js
  const add = document.createElement('button');
  add.type = 'button';
  add.className = 'people-add';
  add.setAttribute('aria-label', 'Add friend');
  add.title = 'Add friend';
  add.textContent = '+';
  add.addEventListener('click', () => {
    if (typeof openFriendsModal === 'function') openFriendsModal();
  });
  strip.appendChild(add);
}

// A bubble was ticked / unticked. The order matters (see the brief, 3.2).
function togglePerson(key, on) {
  const next = new Set(activePeople);
  if (on) next.add(key); else next.delete(key);
  activePeople = sanitizePeopleKeys(Array.from(next), PEOPLE);
  storeActivePeople();
  clearHiddenSelections();     // selections of people who are no longer visible go back to Off
  rebuildMyFilterValues();     // the filter values of all games
  applyPeopleVisibility();     // which rows show
  onFilterChange();            // counts, chips, results and the URL
}

// Shows / hides the rows of people who are not visible, and updates the strip.
// The hiding class uses !important because updateCountsInDOM sets display itself.
function applyPeopleVisibility() {
  document.querySelectorAll('#facet-my-type [data-person], #facet-my-status [data-person]').forEach(el => {
    const row = el.closest('label.filter-item') || el;
    row.classList.toggle('people-hidden', !isPersonVisible(el.dataset.person));
  });

  document.querySelectorAll('#people-strip .people-bubble-input').forEach(input => {
    input.checked = activePeople.includes(input.value);
  });
  const caption = document.querySelector('#people-strip .people-caption');
  if (caption) {
    caption.textContent = activePeople.length ? `${activePeople.length} of ${PEOPLE.length}` : 'Everyone';
  }
  refreshStatusMainRows();
}

// Sets every selected state of a hidden person back to Off. True when something changed.
function clearHiddenSelections() {
  let changed = false;
  document.querySelectorAll('#facet-my-type input[data-person], #facet-my-status input[data-person]').forEach(input => {
    if (!isPersonVisible(input.dataset.person) && (Number(input.dataset.state) || 0) !== 0) {
      setTriState(input, 0);
      changed = true;
    }
  });
  return changed;
}

// Back / forward: take the people from the address again
function syncActivePeopleFromURL() {
  readActivePeople();
  rebuildMyFilterValues();
  applyPeopleVisibility();
}

// ---------- Status main rows (Wanted / Known / Played / Revisit on top) ----------
// They are controllers: they set the rows of all VISIBLE people at once and
// never become values themselves (no chip, no URL).

function visibleStatusRows(statusKey) {
  return Array.from(document.querySelectorAll('#facet-my-status input[name="my_status"]'))
    .filter(i => i.dataset.statusKey === statusKey && isPersonVisible(i.dataset.person));
}

function setMainRowState(input, state) {
  input.dataset.allState = String(state);
  input.checked = state !== 0;
  input.indeterminate = state === 'mixed';
  const name = input.closest('label')?.querySelector('.filter-label')?.textContent || input.value;
  const text = state === 'mixed' ? 'Mixed' : TRI_STATES[state].label;
  input.setAttribute('aria-label', `${name}: ${text}`);
  const row = input.closest('label');
  if (row) row.title = text;
}

// Recomputes the look of the four main rows from the real rows
function refreshStatusMainRows() {
  document.querySelectorAll('#facet-my-status input[data-all-state]').forEach(input => {
    const states = visibleStatusRows(input.dataset.statusKey).map(r => Number(r.dataset.state) || 0);
    setMainRowState(input, mainRowState(states));
  });
}

// Count on a main row: games where at least one visible person has the status
function setStatusMainCounts(counts) {
  document.querySelectorAll('#facet-my-status input[data-all-state]').forEach(input => {
    const span = input.closest('label')?.querySelector('.facet-count');
    if (span) span.textContent = counts[input.dataset.statusKey] || 0;
  });
}

function clickStatusMainRow(input) {
  const rows = visibleStatusRows(input.dataset.statusKey);
  const next = mainRowNext(mainRowState(rows.map(r => Number(r.dataset.state) || 0)));
  rows.forEach(r => setTriState(r, next));   // rows of hidden people are never touched
  onFilterChange();                          // also refreshes the main rows
}

function setupStatusMainRowEvents(container) {
  const mainInputOf = target => {
    const row = target.closest && target.closest('label.filter-item');
    return (row && row.querySelector('input[data-all-state]')) || null;
  };
  container.addEventListener('click', event => {
    const input = mainInputOf(event.target);
    if (!input) return;
    event.preventDefault();   // stop the native on/off toggle
    clickStatusMainRow(input);
    setTimeout(() => { input.checked = input.dataset.allState !== '0'; }, 0);
  });
  container.addEventListener('keydown', event => {
    if (event.key !== 'Enter') return;   // Space already produces a click
    const input = event.target.matches && event.target.matches('input[data-all-state]') ? event.target : null;
    if (!input) return;
    event.preventDefault();
    clickStatusMainRow(input);
  });
}

// ---------- building the sidebar dropdowns ----------

function setupMyTagFilters() {
  TAG_GROUPS.forEach(group => {
    const items = [];
    if (group.id === 'status') {
      // 4 main rows, then per person: a caption and that person's 4 rows
      const options = group.sections[0].options;
      options.forEach(opt => items.push({ label: opt.label, value: opt.key, count: 0, indent: false }));
      PEOPLE.forEach(p => {
        items.push({ label: p.name, value: `caption:${p.key}`, count: 0, indent: false });
        options.forEach(opt => items.push({ label: opt.label, value: `${p.key}:${opt.key}`, count: 0, indent: false }));
      });
    } else {
      group.sections.forEach(section => {
        if (section.key) {
          items.push({ label: section.label, value: section.key, count: 0, indent: false });
        }
        section.options.forEach(opt => {
          items.push({ label: opt.label, value: opt.key, count: 0, indent: !!section.key });
        });
      });
    }

    createRefinementFilter(`facet-my-${group.id}`, group.title, items, `my_${group.id}`);

    // Indent the options that sit under a heading
    const indented = new Set(items.filter(i => i.indent).map(i => i.value));
    document.querySelectorAll(`#facet-my-${group.id} input`).forEach(input => {
      if (indented.has(input.value)) {
        const label = input.closest('label.filter-item');
        if (label) label.style.paddingLeft = '20px';
      }
    });

    if (group.id === 'type') {
      // the shelf of a person hides when that person is not active
      document.querySelectorAll('#facet-my-type input').forEach(input => {
        if (PEOPLE.some(p => p.key === input.value)) input.dataset.person = input.value;
      });
    }
    if (group.id === 'status') decorateStatusFilter();
  });
}

// The Status dropdown was built from plain items: turn them into main rows,
// person captions and person rows. Names go in with textContent only.
function decorateStatusFilter() {
  const container = document.getElementById('facet-my-status');
  const content = container && container.querySelector('.filter-dropdown-content');
  if (!content) return;

  content.querySelectorAll('label.filter-item').forEach(row => {
    const input = row.querySelector('input');
    if (!input) return;
    const value = input.value;
    const at = value.indexOf(':');

    if (value.startsWith('caption:')) {
      const person = personByKey(value.slice('caption:'.length));
      if (!person) { row.remove(); return; }
      const caption = document.createElement('div');
      caption.className = 'status-caption';
      caption.setAttribute('data-person', person.key);
      const name = document.createElement('span');
      name.className = 'status-caption-name';
      name.textContent = person.name;
      caption.append(buildPersonDot(person), name);
      row.replaceWith(caption);
    } else if (at > 0) {
      // one status of one person: a normal 4-state row
      const personKey = value.slice(0, at);
      const statusKey = value.slice(at + 1);
      input.dataset.person = personKey;
      input.dataset.statusKey = statusKey;
      input.setAttribute('data-chip-label', `${personName(personKey)} \u00B7 ${labelForTag('status', statusKey)}`);
      row.classList.add('status-person-row');
    } else {
      // main row: not a value (own input name, no data-state)
      input.name = 'my_status_all';
      input.removeAttribute('data-state');
      input.dataset.statusKey = value;
      row.classList.add('status-main-row');
      setMainRowState(input, 0);
    }
  });

  setupStatusMainRowEvents(container);
}

// ---------- tag text for a game (shown in the game panel, see renderMyTagsSection) ----------

function labelForTag(groupId, key) {
  const group = TAG_GROUPS.find(g => g.id === groupId);
  if (!group) return key;
  for (const s of group.sections) {
    const opt = s.options.find(o => o.key === key);
    if (opt) return opt.label;
  }
  return key;
}

// A small round badge: first letter of the name, in the person's color.
// The name goes in with textContent / setAttribute only (it is free text).
function buildPersonDot(person) {
  const dot = document.createElement('span');
  dot.className = 'person-dot';
  dot.textContent = (Array.from(person.name)[0] || '?').toUpperCase();
  dot.style.background = person.color;
  dot.style.color = TAG_TEXT_COLOR;
  dot.setAttribute('title', person.name);
  return dot;
}

// One row per group that has tags: "Type  [Pico] [BGA (Normal)]".
// Status has one row per person: "Status  (P) Pico  [Known] [Played]".
function renderMyTagsRows(container, id) {
  container.textContent = '';
  const entry = myTagData[String(id)] || {};
  let total = 0;

  const addChips = (row, groupId, keys) => {
    keys.forEach(key => {
      const chip = document.createElement('span');
      chip.className = `my-chip my-chip-${groupId}`;
      chip.textContent = labelForTag(groupId, key);
      chip.style.background = colorForTag(groupId, key);
      chip.style.color = TAG_TEXT_COLOR;
      row.appendChild(chip);
      total++;
    });
  };

  TAG_GROUPS.forEach(g => {
    if (g.id === 'status') {
      PEOPLE.forEach(p => {
        const keys = entryStatusOf(entry, p.key);
        if (!keys.length) return;
        const row = document.createElement('div');
        row.className = 'my-tags-row my-tags-status-row';
        const name = document.createElement('span');
        name.className = 'my-tags-group';
        name.textContent = g.title;
        const who = document.createElement('span');
        who.className = 'my-tags-person';
        const label = document.createElement('span');
        label.className = 'my-tags-person-name';
        label.textContent = p.name;
        who.append(buildPersonDot(p), label);
        row.append(name, who);
        addChips(row, g.id, keys);
        container.appendChild(row);
      });
      return;
    }
    const keys = Array.isArray(entry[g.id]) ? entry[g.id] : [];
    if (!keys.length) return;
    const row = document.createElement('div');
    row.className = 'my-tags-row';
    const name = document.createElement('span');
    name.className = 'my-tags-group';
    name.textContent = g.title;
    row.appendChild(name);
    addChips(row, g.id, keys);
    container.appendChild(row);
  });
  if (!total) {
    const empty = document.createElement('span');
    empty.className = 'my-tags-empty';
    empty.textContent = 'Not tagged yet';
    container.appendChild(empty);
  }
}

// Adds a "My tags" block at the bottom of the opened game panel.
function renderMyTagsSection(fragment, game) {
  const panel = fragment.querySelector('.game-details');
  if (!panel) return;
  const section = document.createElement('div');
  section.className = 'my-tags-section';
  const heading = document.createElement('h2');
  heading.textContent = 'My tags';
  const body = document.createElement('div');
  body.className = 'my-tags-body';
  renderMyTagsRows(body, game.id);
  section.append(heading, body);
  panel.appendChild(section);
}

// ---------- show the chosen options as chips under each filter button ----------

// Radio filters use these values for "no filter"
const FILTER_NEUTRAL_VALUES = ['0-100', '0-9999'];

// Colors of the chips come from the CSS variables --state-or / --state-and / --state-not
// (the same ones that color the checkboxes).

// ONE builder for every chip (filter chips here, the "List" chip in my-list.js):
//   [ x ] [ label ] [ mark ]   - clicking anywhere on the chip removes it.
//   stateClass: "or" / "and" / "not" (state colors) or "neutral" (no state, e.g. List)
//   mark:       small extra sign after the label (the "&" of AND), optional
//   strike:     draw the label with a line through it (Exclude), optional
//   title / ariaLabel: tooltip and screen reader text
//   onRemove(event): called on click / Enter / Space
function buildFilterChip({ stateClass, label, mark, strike, title, ariaLabel, onRemove }) {
  const chip = document.createElement('button');
  chip.type = 'button';
  chip.className = `filter-chip filter-chip-${stateClass}`;
  if (title) chip.title = title;
  chip.setAttribute('aria-label', ariaLabel || label);

  const x = document.createElement('span');
  x.className = 'filter-chip-x';
  x.setAttribute('aria-hidden', 'true');
  x.textContent = '\u00D7';

  const text = document.createElement('span');
  text.className = strike ? 'filter-chip-label filter-chip-strike' : 'filter-chip-label';
  text.textContent = label;
  chip.append(x, text);

  if (mark) {
    const markEl = document.createElement('span');
    markEl.className = 'filter-chip-mark';
    markEl.setAttribute('aria-hidden', 'true');
    markEl.textContent = mark;
    chip.appendChild(markEl);
  }

  if (onRemove) chip.addEventListener('click', onRemove);
  return chip;
}

// Takes one option out of its filter (the chip was clicked)
function removeFilterOption(input) {
  if (input.type === 'radio') {
    // Min age / Num plays: back to the neutral option
    const neutral = Array.from(document.querySelectorAll(`input[type="radio"][name="${input.name}"]`))
      .find(r => FILTER_NEUTRAL_VALUES.includes(r.value));
    if (neutral) neutral.checked = true;
  } else {
    setTriState(input, 0);
  }
  onFilterChange();
}

// After a chip is removed with the keyboard the chips are rebuilt: put the focus
// on the chip that took its place, or on the filter button when none is left
function refocusAfterChipRemoval(groupIndex, chipIndex) {
  const group = document.querySelectorAll('.filter-group')[groupIndex];
  if (!group) return;
  const next = group.querySelectorAll('.filter-chip')[chipIndex];
  const target = next || group.querySelector('details.filter-dropdown > summary');
  if (target) target.focus();
}

// Builds the chips of every filter from the current state of its options.
function updateFilterChips() {
  document.querySelectorAll('.filter-group').forEach(group => {
    const details = group.querySelector('details.filter-dropdown');
    const chips = group.querySelector('.filter-chips');
    if (!details || !chips) return;
    chips.textContent = '';

    const labelOf = input => {
      if (input.dataset.chipLabel) return input.dataset.chipLabel;   // e.g. "Pico \u00B7 Known"
      const el = input.closest('label')?.querySelector('.filter-label');
      return (el ? el.textContent : input.value).replace(/\s*\(any\)\s*$/i, '').trim();
    };

    const addChip = (input, state) => {
      const st = TRI_STATES[state];
      const name = labelOf(input);
      const chip = buildFilterChip({
        stateClass: st.set,
        label: name,
        mark: state === 2 ? '&' : '',
        strike: state === 3,
        title: `Click to remove: ${name} (${st.label})`,
        ariaLabel: `Remove ${name} (${st.label})`,
        onRemove: event => {
          const groups = Array.from(document.querySelectorAll('.filter-group'));
          const groupIndex = groups.indexOf(group);
          const chipIndex = Array.from(chips.children).indexOf(chip);
          removeFilterOption(input);
          if (event.detail === 0) refocusAfterChipRemoval(groupIndex, chipIndex);   // keyboard
        }
      });
      chips.appendChild(chip);
    };

    details.querySelectorAll('input').forEach(input => {
      if (input.type === 'radio') {
        if (input.checked && !FILTER_NEUTRAL_VALUES.includes(input.value)) addChip(input, 1);
        return;
      }
      const state = Number(input.dataset.state) || 0;
      if (state > 0 && labelOf(input)) addChip(input, state);
    });
  });
}
