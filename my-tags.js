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
//  * Status is stored PER PERSON. The Status filter matches a game when ANY
//    person has that status (game.my_tags.status is the union).
//  * Old files (status as a plain array, "mine" as a shelf) are read fine:
//    they are converted in memory and only rewritten when saved.
//
// TO ADD A NEW FRIEND: use the Friends button in Edit mode (my-edit.js).
// No code change is needed: the shelf options are built from the people list.
// =====================================================================

// Where my_tags.json lives (used by edit mode, see my-edit.js)
const MYTAGS_REPO = 'Picome88/Meplay';
const MYTAGS_FILE = 'my_tags.json';
const MYTAGS_TOKEN_KEY = 'meplay_gh_token';

// ---------------------------------------------------------------------
// PEOPLE
// ---------------------------------------------------------------------

// Every color keeps a contrast of at least 4.5:1 with white text
const PERSON_PALETTE = ['#C62828', '#8D6E00', '#00796B', '#3949AB', '#8E24AA', '#455A64', '#5D7A00', '#6D4C41'];

const DEFAULT_PEOPLE = [
  { key: 'pico', name: 'Pico', color: '#C62828' },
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
  if (!out.some(p => p.key === 'pico')) {
    let name = 'Pico';
    for (let n = 2; names.has(name.toLowerCase()); n++) name = `Pico ${n}`;
    out.unshift({ key: 'pico', name, color: '' });
    dropped++;
  } else if (out[0].key !== 'pico') {
    out.unshift(out.splice(out.findIndex(p => p.key === 'pico'), 1)[0]);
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
        const key = t === 'mine' ? 'pico' : t;
        if (!(key === 'pico' && list.includes('pico'))) list.push(key);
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
}

// ---------- building the sidebar dropdowns ----------

function setupMyTagFilters() {
  TAG_GROUPS.forEach(group => {
    const items = [];
    group.sections.forEach(section => {
      if (section.key) {
        items.push({ label: section.label, value: section.key, count: 0, indent: false });
      }
      section.options.forEach(opt => {
        items.push({ label: opt.label, value: opt.key, count: 0, indent: !!section.key });
      });
    });

    createRefinementFilter(`facet-my-${group.id}`, group.title, items, `my_${group.id}`);

    // Indent the options that sit under a heading
    const indented = new Set(items.filter(i => i.indent).map(i => i.value));
    document.querySelectorAll(`#facet-my-${group.id} input`).forEach(input => {
      if (indented.has(input.value)) {
        const label = input.closest('label.filter-item');
        if (label) label.style.paddingLeft = '20px';
      }
    });
  });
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
