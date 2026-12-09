// Configuration loaded from HTML data attributes
const CONFIG = (() => {
  return {
    GAMES_PER_PAGE: 48,
    MAX_DESCRIPTION_LENGTH: 400,
    GAUGE_RADIUS: 10,
    COMPLEXITY_THRESHOLDS: [1.5, 2.5, 3.5, 4.5],
    COMPLEXITY_NAMES: ['Light', 'Light Medium', 'Medium', 'Medium Heavy', 'Heavy'],
    PLAYING_TIMES: ['< 30min', '30min - 1h', '1-2h', '2-3h', '3-4h', '> 4h'],
    SORT_OPTIONS: [
      { value: 'name', text: 'Name (A-Z)' },
      { value: 'rank', text: 'BGG Rank' },
      { value: 'rating', text: 'Rating' },
      { value: 'numowned', text: 'Most Owned' },
      { value: 'numrated', text: 'Most Rated' }
    ]
  };
})();

// Legacy constants for compatibility
let GAMES_PER_PAGE = CONFIG.GAMES_PER_PAGE;
const MAX_DESCRIPTION_LENGTH = CONFIG.MAX_DESCRIPTION_LENGTH;
const GAUGE_RADIUS = CONFIG.GAUGE_RADIUS;

// Expansions shown in a game's details before the "show all" toggle kicks in
const VISIBLE_EXPANSIONS = 6;

// Global state
let db = null;
let allGames = [];
let filteredGames = [];
let currentPage = 1;

// Utility functions
function showError(message) {
  const container = document.getElementById('hits');
  const template = document.getElementById('error-template');
  const clone = template.content.cloneNode(true);
  clone.querySelector('.error-message').textContent = message;
  container.innerHTML = '';
  container.appendChild(clone);
}

function createElement(tag, attributes = {}, textContent = '') {
  const element = document.createElement(tag);
  Object.entries(attributes).forEach(([key, value]) => {
    if (key === 'className') {
      element.className = value;
    } else {
      element.setAttribute(key, value);
    }
  });
  if (textContent) element.textContent = textContent;
  return element;
}

function createTagChipsContainer(chips) {
  if (!chips || chips.length === 0) return '';
  const template = document.getElementById('tag-chips-container-template');
  const clone = template.content.cloneNode(true);
  const container = clone.querySelector('.tag-chips');
  container.innerHTML = chips;
  return container.outerHTML;
}

// Core application functions
function loadINI(path, callback) {
  fetch(path)
    .then(response => response.text())
    .then(text => {
      const config = {};
      const lines = text.split('\n');

      for (const line of lines) {
        const trimmed = line.trim();
        // Skip empty lines and comments
        if (!trimmed || trimmed.startsWith('#')) continue;

        // Parse key = value pairs
        const equalIndex = trimmed.indexOf('=');
        if (equalIndex > 0) {
          const key = trimmed.substring(0, equalIndex).trim();
          let value = trimmed.substring(equalIndex + 1).trim();

          // Remove quotes if present
          if ((value.startsWith('"') && value.endsWith('"')) ||
              (value.startsWith("'") && value.endsWith("'"))) {
            value = value.slice(1, -1);
          }

          config[key] = value;
        }
      }

      // Transform flat config into nested structure expected by the app
      const settings = {
        title: config.title || "Meplay",
        games_per_page: config.games_per_page,
        bgg: {
          username: config.bgg_username
        },
        github: {
          repo: config.github_repo,
        }
      };

      callback(settings);
    })
    .catch(error => console.error('Error loading config:', error));
}

async function initializeDatabase(settings) {
  try {
    const SQL = await initSqlJs({
      locateFile: file => `https://cdn.jsdelivr.net/npm/sql.js@1.10.3/dist/${file}`
    });

    const isDev = /^(localhost|127\\.0\\.0\\.1)$/.test(location.hostname);
    // Use existing CORS proxy host
    const dbUrl = isDev ? './gamecache.sqlite.gz' :
      `https://cors-proxy.mybgg.workers.dev/${settings.github.repo}`;

    console.log(`Loading database from: ${dbUrl}`);

    let response = await fetch(dbUrl);
    if (!response.ok && isDev) {
      // In development, fall back to the legacy local artifact name
      const legacyDbUrl = './mybgg.sqlite.gz';
      console.warn(`Primary database URL failed (${dbUrl}), trying legacy local file: ${legacyDbUrl}`);
      response = await fetch(legacyDbUrl);
    }
    if (!response.ok) {
      throw new Error(`Failed to fetch database: ${response.status} ${response.statusText}`);
    }

    const arrayBuffer = await response.arrayBuffer();
    const bytes = new Uint8Array(arrayBuffer);

    const dbData = fflate.gunzipSync(bytes);

    db = new SQL.Database(dbData);
    console.log('Database loaded successfully');

    await loadMyTags();
    readActivePeople();   // my-tags.js: who is ticked in the strip (URL, then browser storage)
    loadAllGames();
    initializeUI();

  } catch (error) {
    console.error('Error initializing database:', error);

    let userMessage = 'Failed to load your board game database. ';

    if (error.message.includes('404') || error.message.includes('Failed to fetch')) {
      userMessage += 'This usually means:\n\n' +
        '• You haven\'t run the setup script yet (python scripts/download_and_index.py --cache_bgg)\n' +
        '• The database upload failed\n' +
        '• GitHub Pages isn\'t enabled or is still setting up (can take 10-15 minutes)\n\n' +
        'Try running the script again, and make sure GitHub Pages is enabled in your repository settings.';
    } else if (error.message.includes('gzip')) {
      userMessage += 'The database file appears to be corrupted. Try running the setup script again.';
    } else {
      userMessage += `Technical error: ${error.message}`;
    }

    showError(userMessage);
  }
}

function parsePlayerCount(countStr) {
  if (!countStr) return { min: 0, max: 0, open: false };
  let s = String(countStr).trim();

  if (s.endsWith('+')) {
    const numPart = s.slice(0, -1);
    const min = parseInt(numPart, 10);
    if (String(min) === numPart) {
      return { min: min, max: Infinity, open: true };
    }
  }

  const rangeMatch = s.match(/^(\d+)[–-](\d+)$/);
  if (rangeMatch) {
    const min = parseInt(rangeMatch[1], 10);
    const max = parseInt(rangeMatch[2], 10);
    return { min: min, max: max, open: false };
  }

  const num = parseInt(s, 10);
  if (!isNaN(num)) {
    if (String(num) === s) {
      return { min: num, max: num, open: false };
    }
  }

  return { min: 0, max: 0, open: false };
}

function loadAllGames() {
  const stmt = db.prepare(`
    SELECT id, name, description, categories, mechanics, players, weight,
           playing_time, min_age, rank, usersrated, numowned, rating,
           numplays, image, tags, previous_players, expansions, color
    FROM games
    ORDER BY name
  `);

  allGames = [];
  while (stmt.step()) {
    const row = stmt.getAsObject();

    row.weight = parseFloat(row.weight);

    try {
      row.categories = JSON.parse(row.categories || '[]');
      row.mechanics = JSON.parse(row.mechanics || '[]');
      row.players = JSON.parse(row.players || '[]');
      row.tags = JSON.parse(row.tags || '[]');
      row.previous_players = JSON.parse(row.previous_players || '[]');
      row.expansions = JSON.parse(row.expansions || '[]');
    } catch (e) {
      console.warn('Error parsing JSON for game:', row.id, e);
    }

    applyMyTags(row);

    allGames.push(row);
  }
  stmt.free();

  filteredGames = [...allGames];
  console.log(`Loaded ${allGames.length} games.`);
}

function initializeUI() {
  enableListButton();   // my-list.js: allGames is ready
  enableExtractButton();   // my-extract.js: allGames is ready
  setupSearchBox();
  setupFilters();
  setupPeopleStrip();         // my-tags.js: the bubbles (after the filters exist)
  applyPeopleVisibility();
  setupSorting();

  let initialState = getFiltersFromURL();
  updateUIFromState(initialState);
  // a link may carry selections of people who are not visible: drop them
  if (clearHiddenSelections()) {
    initialState = getFiltersFromUI();
    updateURLWithFilters(initialState);
  }
  applyFiltersAndSort(initialState);
  updateResults();
  updateStats();

  window.addEventListener('popstate', (event) => {
    let state = (event.state && event.state.tri) ? event.state : getFiltersFromURL();
    syncActivePeopleFromURL();
    updateUIFromState(state);
    if (clearHiddenSelections()) state = getFiltersFromUI();
    applyFiltersAndSort(state);
    updateResults();
    updateStats();
  });

  window.addEventListener('resize', function () {
    const openDetails = document.querySelector('details[open] .game-details');
    if (openDetails) {
      const trigger = openDetails.closest('details').querySelector('summary');
      if (trigger) {
        positionPopupInViewport(openDetails, trigger);
      }
    }
  });
}

function handleMoreButtonClick(button) {
  const teaserText = button.closest('.teaser-text');
  if (!teaserText) return;

  const fullText = teaserText.getAttribute('data-full-text');

  if (button.textContent === 'more') {
    const template = document.getElementById('less-button-template');
    const clone = template.content.cloneNode(true);
    teaserText.innerHTML = escapeHtml(fullText) + ' ' + clone.querySelector('button').outerHTML;
  } else {
    teaserText.innerHTML = getTeaserText(fullText, true);
  }
}

function setupSearchBox() {
  const searchBox = document.getElementById('search-box');
  const input = createElement('input', {
    type: 'text',
    id: 'search-input',
    placeholder: 'Search games...'
  });
  searchBox.appendChild(input);
  input.addEventListener('input', debounce(onFilterChange, 300));
}

function setupSorting() {
  const sortContainer = document.getElementById('sort-by');
  const select = createElement('select', {
    id: 'sort-select',
    name: 'sort-by'
  });

  const options = [
    { value: 'name', text: 'Name (A-Z)' },
    { value: 'rank', text: 'BGG Rank' },
    { value: 'rating', text: 'Rating' },
    { value: 'numowned', text: 'Most Owned' },
    { value: 'numrated', text: 'Most Rated' }
  ];

  options.forEach(({ value, text }) => {
    const option = createElement('option', { value }, text);
    select.appendChild(option);
  });

  sortContainer.appendChild(select);
  select.addEventListener('change', onFilterChange);
}

function setupFilters() {
  setupMyTagFilters();
  setupCategoriesFilter();
  setupMechanicsFilter();
  setupPlayersFilter();
  setupWeightFilter();
  setupPlayingTimeFilter();
  setupMinAgeFilter();
  setupPreviousPlayersFilter();
  setupNumPlaysFilter();
  setupClearAllButton();
  setupFilterTools();   // Clear link + search box inside the dropdowns
  setupQuickBar();      // the slim sticky bar
}

function setupCategoriesFilter() {
  const categoryCounts = {};
  allGames.forEach(game => {
    game.categories.forEach(cat => {
      categoryCounts[cat] = (categoryCounts[cat] || 0) + 1;
    });
  });

  const sortedCategories = Object.keys(categoryCounts).sort();
  const items = sortedCategories.map(cat => ({
    label: cat,
    value: cat,
    count: categoryCounts[cat]
  }));

  // Only create the filter if there are categories
  if (items.length > 0) {
    createRefinementFilter('facet-categories', 'Categories', items, 'categories');
  } else {
    // Hide the filter container if no items
    const container = document.getElementById('facet-categories');
    if (container) {
      container.style.display = 'none';
    }
  }
}

function setupMechanicsFilter() {
  const mechanicCounts = {};
  allGames.forEach(game => {
    game.mechanics.forEach(mech => {
      mechanicCounts[mech] = (mechanicCounts[mech] || 0) + 1;
    });
  });

  const sortedMechanics = Object.keys(mechanicCounts).sort();
  const items = sortedMechanics.map(mech => ({
    label: mech,
    value: mech,
    count: mechanicCounts[mech]
  }));

  // Only create the filter if there are mechanics
  if (items.length > 0) {
    createRefinementFilter('facet-mechanics', 'Mechanics', items, 'mechanics');
  } else {
    // Hide the filter container if no items
    const container = document.getElementById('facet-mechanics');
    if (container) {
      container.style.display = 'none';
    }
  }
}

// Recommendation types shown as sub-options of each player count
const PLAYER_REC_TYPES = [
  { type: 'best',        label: 'Best with' },
  { type: 'recommended', label: 'Recommended with' },
  { type: 'expansion',   label: 'Expansions allow' }
];

// Does one entry of game.players ([count, type]) cover N players?
// Open ranges ("5+") only cover their minimum.
function playerEntryCovers(count, n) {
  const parsed = parsePlayerCount(count);
  if (parsed.open) return n === parsed.min;
  return n >= parsed.min && n <= parsed.max;
}

// All the values of the "players" filter that a game has: "2", "2-best", ...
// Computed once per game and cached on the game object.
function playerValuesOfGame(game) {
  if (game._playerValues) return game._playerValues;
  const values = new Set();
  (game.players || []).forEach(([count, type]) => {
    if (!count || type === 'not recommended') return;
    const parsed = parsePlayerCount(count);
    if (parsed.min <= 0) return;
    const upper = parsed.open ? parsed.min : parsed.max;
    for (let n = parsed.min; n <= upper; n++) {
      values.add(String(n));
      values.add(`${n}-${type}`);
    }
  });
  game._playerValues = values;
  return values;
}

function setupPlayersFilter() {
  const playerCounts = new Set();
  const typeCounts = {};   // "2-best" -> number of games
  allGames.forEach(game => {
    playerValuesOfGame(game).forEach(value => {
      if (value.includes('-')) typeCounts[value] = (typeCounts[value] || 0) + 1;
      else playerCounts.add(Number(value));
    });
  });

  const sortedPlayers = Array.from(playerCounts).sort((a, b) => a - b);
  const playerItems = [];

  // Main player count options and their sub-options
  sortedPlayers.forEach(p => {
    const plural = p === 1 ? '' : 's';
    const mainCount = allGames.filter(game => playerValuesOfGame(game).has(String(p))).length;
    playerItems.push({
      label: `${p} player${plural}`,
      value: String(p),
      count: mainCount,
      level: 0
    });

    PLAYER_REC_TYPES.forEach(({ type, label }) => {
      const value = `${p}-${type}`;
      if (!typeCounts[value]) return;
      playerItems.push({
        label: `${label} ${p} player${plural}`,
        value,
        count: typeCounts[value],
        level: 1,
        parentValue: String(p)
      });
    });
  });

  createRefinementFilter('facet-players', 'Number of players', playerItems, 'players');
  setupPlayerGroups();
}

// ---------- players: open / close the sub-options of one player count ----------

const playerGroupsOpen = new Set();   // parent values opened by hand (UI only, not in the URL)

// Wraps each player count and its sub-options in a group, and adds the chevron
function setupPlayerGroups() {
  const content = document.querySelector('#facet-players .filter-dropdown-content');
  if (!content) return;

  content.querySelectorAll('label.filter-item:not([data-level])').forEach(parentLabel => {
    const parentValue = parentLabel.querySelector('input').value;
    const subs = Array.from(content.querySelectorAll(
      `label.filter-item[data-parent-value="${CSS.escape(parentValue)}"]`));

    const group = document.createElement('div');
    group.className = 'player-group';
    group.dataset.parentValue = parentValue;

    const row = document.createElement('div');
    row.className = 'player-row';

    if (subs.length) {
      const chevron = document.createElement('button');
      chevron.type = 'button';
      chevron.className = 'player-chevron';
      chevron.textContent = '\u25B8';
      chevron.setAttribute('aria-expanded', 'false');
      chevron.setAttribute('aria-label', `Show options for ${parentValue} players`);
      chevron.addEventListener('click', event => {
        event.stopPropagation();   // a click on the page closes dropdowns (closeAll)
        event.preventDefault();
        if (playerGroupIsActive(group)) return;   // an active option is never hidden
        if (playerGroupsOpen.has(parentValue)) playerGroupsOpen.delete(parentValue);
        else playerGroupsOpen.add(parentValue);
        refreshPlayerGroups();
      });
      row.appendChild(chevron);
    } else {
      const spacer = document.createElement('span');
      spacer.className = 'player-chevron-spacer';
      row.appendChild(spacer);
    }

    parentLabel.replaceWith(group);
    row.appendChild(parentLabel);
    group.appendChild(row);

    if (subs.length) {
      const subBox = document.createElement('div');
      subBox.className = 'player-subs';
      subs.forEach(sub => subBox.appendChild(sub));
      group.appendChild(subBox);
    }
  });
  refreshPlayerGroups();
}

function playerGroupIsActive(group) {
  return Array.from(group.querySelectorAll('input[type="checkbox"][data-state]'))
    .some(input => Number(input.dataset.state) > 0);
}

// A group is open when it was opened by hand OR any of its options is active
function refreshPlayerGroups() {
  document.querySelectorAll('#facet-players .player-group').forEach(group => {
    const chevron = group.querySelector('.player-chevron');
    const subs = group.querySelector('.player-subs');
    if (!chevron || !subs) return;
    const active = playerGroupIsActive(group);
    const open = active || playerGroupsOpen.has(group.dataset.parentValue);
    subs.hidden = !open;
    chevron.setAttribute('aria-expanded', String(open));
    chevron.classList.toggle('open', open);
    chevron.classList.toggle('locked', active);
    chevron.setAttribute('aria-disabled', String(active));
    const n = group.dataset.parentValue;
    chevron.setAttribute('aria-label', `${open ? 'Hide' : 'Show'} options for ${n} players`);
  });
}

function setupWeightFilter() {
  const weightCounts = {};
  allGames.forEach(game => {
    if (game.weight) {
      const name = getComplexityName(game.weight);
      if (name) {
        weightCounts[name] = (weightCounts[name] || 0) + 1;
      }
    }
  });

  const items = CONFIG.COMPLEXITY_NAMES.map(name => ({
    label: name,
    value: name,
    count: weightCounts[name] || 0
  }));

  // Check if all items have zero count (effectively empty filter)
  const hasAnyItems = items.some(item => item.count > 0);
  if (hasAnyItems) {
    createRefinementFilter('facet-weight', 'Complexity', items, 'weight');
  } else {
    // Hide the filter container if no items have counts
    const container = document.getElementById('facet-weight');
    if (container) {
      container.style.display = 'none';
    }
  }
}

function setupPlayingTimeFilter() {
  const timeCounts = {};
  allGames.forEach(game => {
    if (game.playing_time) {
      timeCounts[game.playing_time] = (timeCounts[game.playing_time] || 0) + 1;
    }
  });

  const items = CONFIG.PLAYING_TIMES.map(time => ({
    label: time,
    value: time,
    count: timeCounts[time] || 0
  }));

  // Check if all items have zero count (effectively empty filter)
  const hasAnyItems = items.some(item => item.count > 0);
  if (hasAnyItems) {
    createRefinementFilter('facet-playing-time', 'Playing time', items, 'playing_time');
  } else {
    // Hide the filter container if no items have counts
    const container = document.getElementById('facet-playing-time');
    if (container) {
      container.style.display = 'none';
    }
  }
}

function setupMinAgeFilter() {
  const ageRanges = [{
    label: 'Any age',
    min: 0,
    max: 100,
    default: true
  }, {
    label: '< 5 years',
    min: 0,
    max: 4
  }, {
    label: '< 7 years',
    min: 0,
    max: 6
  }, {
    label: '< 9 years',
    min: 0,
    max: 8
  }, {
    label: '< 11 years',
    min: 0,
    max: 10
  }, {
    label: '< 13 years',
    min: 0,
    max: 12
  }, {
    label: '< 15 years',
    min: 0,
    max: 14
  }, {
    label: '15+',
    min: 15,
    max: 100
  }];

  const items = ageRanges.map(range => {
    const count = allGames.filter(game => {
      if (range.default) return true;
      return game.min_age >= range.min && game.min_age <= range.max;
    }).length;
    return {
      ...range,
      count: range.default ? allGames.length : count
    };
  });

  createRefinementFilter('facet-min-age', 'Min age', items, 'min_age', true);
}

function setupPreviousPlayersFilter() {
  const playerCounts = {};
  allGames.forEach(game => {
    game.previous_players.forEach(player => {
      playerCounts[player] = (playerCounts[player] || 0) + 1;
    });
  });

  const sortedPlayers = Object.keys(playerCounts).sort();
  const items = sortedPlayers.map(player => ({
    label: player,
    value: player,
    count: playerCounts[player]
  }));

  // Only create the filter if there are previous players
  if (items.length > 0) {
    createRefinementFilter('facet-previous-players', 'Previous players', items, 'previous_players');
  } else {
    // Hide the filter container if no items
    const container = document.getElementById('facet-previous-players');
    if (container) {
      container.style.display = 'none';
    }
  }
}

function setupNumPlaysFilter() {
  const playRanges = [{
    label: 'Any',
    min: 0,
    max: 9999,
    default: true
  }, {
    label: 'Unplayed (0)',
    min: 0,
    max: 0
  }, {
    label: '1-5 plays',
    min: 1,
    max: 5
  }, {
    label: '6-10 plays',
    min: 6,
    max: 10
  }, {
    label: '11+ plays',
    min: 11,
    max: 9999
  }];

  const items = playRanges.map(range => {
    const count = allGames.filter(game => {
      if (range.default) return true;
      return game.numplays >= range.min && game.numplays <= range.max;
    }).length;
    return {
      ...range,
      count: range.default ? allGames.length : count
    };
  });

  createRefinementFilter('facet-numplays', 'Number of plays', items, 'numplays', true);
}

// =====================================================================
// 4-state checkbox filters: Off / OR / AND / Exclude
// One checkbox cycles through the 4 states on each click.
//   state 0 = Off, 1 = OR (include), 2 = AND (must have), 3 = Exclude
// All the matching rules live in matchesTri() below (one single function).
// =====================================================================
const TRI_STATES = [
  { set: null,  label: 'Off' },
  { set: 'or',  label: 'Include (OR)' },
  { set: 'and', label: 'Must have (AND)' },
  { set: 'not', label: 'Exclude' }
];

// Filters that use the 4-state checkbox ("key" is the name used in the URL)
// noAnd: a game has only one value (one weight, one playing time), so AND would
// always give zero games: these filters skip the AND state.
const TRI_BASE_FILTERS = [
  { key: 'categories',       input: 'categories',       facet: 'facet-categories' },
  { key: 'mechanics',        input: 'mechanics',        facet: 'facet-mechanics' },
  { key: 'players',          input: 'players',          facet: 'facet-players' },
  { key: 'weight',           input: 'weight',           facet: 'facet-weight',       noAnd: true },
  { key: 'playing_time',     input: 'playing_time',     facet: 'facet-playing-time', noAnd: true },
  { key: 'previous_players', input: 'previous_players', facet: 'facet-previous-players' }
];

// The tri filter that owns an input name (e.g. "weight"), or undefined
function triFilterByInput(inputName) {
  return triFilterList().find(f => f.input === inputName);
}

// The states (0-3) that a filter allows, in click order
function triAllowedStates(filter) {
  return filter && filter.noAnd ? [0, 1, 3] : [0, 1, 2, 3];
}

function triFilterList() {
  const list = TRI_BASE_FILTERS.slice();
  // my tag groups (type / production / status) - input names are my_type etc.
  TAG_GROUPS.forEach(g => list.push({ key: g.id, input: `my_${g.id}`, facet: `facet-my-${g.id}` }));
  return list;
}

function emptyTriSel() {
  return { or: [], and: [], not: [] };
}

function emptyTri() {
  const tri = {};
  triFilterList().forEach(f => { tri[f.key] = emptyTriSel(); });
  return tri;
}

function triSelIsActive(sel) {
  return !!sel && (sel.or.length > 0 || sel.and.length > 0 || sel.not.length > 0);
}

function triAnyActive(tri) {
  return !!tri && triFilterList().some(f => triSelIsActive(tri[f.key]));
}

// THE rule, used by all the 4-state filters:
//  1. if "or" is not empty, the game needs at least one value from "or"
//  2. the game needs every value in "and"
//  3. the game must have no value from "not"
// An empty selection lets every game pass.
function matchesTri(gameValues, sel) {
  if (!sel) return true;
  const values = gameValues || [];
  const has = values instanceof Set ? (v => values.has(v)) : (v => values.includes(v));
  if (sel.not.some(has)) return false;
  if (!sel.and.every(has)) return false;
  if (sel.or.length > 0 && !sel.or.some(has)) return false;
  return true;
}

// The values a game has for one of the 4-state filters
function triGameValues(key, game) {
  switch (key) {
    case 'categories': return game.categories || [];
    case 'mechanics': return game.mechanics || [];
    case 'weight': {
      const name = game.weight ? getComplexityName(game.weight) : '';
      return name ? [name] : [];
    }
    case 'playing_time': return game.playing_time ? [game.playing_time] : [];
    case 'players': return playerValuesOfGame(game);
    case 'previous_players': return game.previous_players || [];
    // type and status use their own filter values (see applyMyFilterValues in my-tags.js)
    case 'type': return (game.my_filter && game.my_filter.type) || [];
    case 'status': return (game.my_filter && game.my_filter.status) || [];
    default: return (game.my_tags && game.my_tags[key]) || [];   // my tag groups
  }
}

function getTriFromURL(params) {
  const list = name => params.get(name)?.split(',').filter(Boolean) || [];
  const tri = {};
  triFilterList().forEach(f => {
    const not = list(`${f.key}_not`);
    let and = list(`${f.key}_and`).filter(v => !not.includes(v));
    let or = list(f.key).filter(v => !not.includes(v) && !and.includes(v));
    if (f.noAnd) {
      // old links with "_and" (weight, playing time): the values become OR
      or = or.concat(and.filter(v => !or.includes(v)));
      and = [];
    }
    tri[f.key] = { or, and, not };
  });
  return tri;
}

function setTriURLParams(params, tri) {
  triFilterList().forEach(f => {
    const sel = tri && tri[f.key];
    if (!sel) return;
    if (sel.or.length) params.set(f.key, sel.or.join(','));
    if (sel.and.length && !f.noAnd) params.set(`${f.key}_and`, sel.and.join(','));
    if (sel.not.length) params.set(`${f.key}_not`, sel.not.join(','));
  });
}

function getTriFromUI() {
  const tri = {};
  triFilterList().forEach(f => {
    const sel = emptyTriSel();
    document.querySelectorAll(`input[type="checkbox"][name="${f.input}"]`).forEach(cb => {
      const state = Number(cb.dataset.state) || 0;
      if (state > 0) sel[TRI_STATES[state].set].push(cb.value);
    });
    tri[f.key] = sel;
  });
  return tri;
}

// Puts one checkbox in a state (0-3): look, tooltip, aria-label
function setTriState(input, state) {
  const filter = triFilterByInput(input.name);
  state = Number(state) || 0;
  if (!triAllowedStates(filter).includes(state)) state = 0;   // e.g. no AND for weight
  input.dataset.state = String(state);
  input.checked = state !== 0;   // stays true for any active state, so the option is never hidden
  const name = input.closest('label')?.querySelector('.filter-label')?.textContent || input.value;
  const text = TRI_STATES[state].label;
  input.setAttribute('aria-label', `${name}: ${text}`);
  const row = input.closest('label');
  if (row) row.title = text;
}

function cycleTriState(input) {
  const allowed = triAllowedStates(triFilterByInput(input.name));
  const at = allowed.indexOf(Number(input.dataset.state) || 0);
  setTriState(input, allowed[(at + 1) % allowed.length]);
}

function restoreTriUI(tri) {
  document.querySelectorAll('input[type="checkbox"][data-state]').forEach(cb => setTriState(cb, 0));
  triFilterList().forEach(f => {
    const sel = tri && tri[f.key];
    if (!sel) return;
    [['or', 1], ['and', 2], ['not', 3]].forEach(([setName, state]) => {
      (sel[setName] || []).forEach(value => {
        const cb = document.querySelector(
          `input[type="checkbox"][name="${f.input}"][value="${CSS.escape(value)}"]`
        );
        if (cb) setTriState(cb, state);
      });
    });
  });
  refreshPlayerGroups();
  refreshStatusMainRows();   // my-tags.js
}

// Click / keyboard on the options of a dropdown (set up once per dropdown)
function setupTriStateEvents(container) {
  const triInputOf = target => {
    const row = target.closest && target.closest('label.filter-item');
    const input = row && row.querySelector('input[type="checkbox"][data-state]');
    return input || null;
  };

  container.addEventListener('click', event => {
    const input = triInputOf(event.target);
    if (!input) return;
    event.preventDefault();   // stop the native on/off toggle
    cycleTriState(input);
    onFilterChange();
    // the browser puts back the native "checked" after a cancelled click: set it again
    setTimeout(() => { input.checked = Number(input.dataset.state) !== 0; }, 0);
  });

  container.addEventListener('keydown', event => {
    if (event.key !== 'Enter') return;   // Space already produces a click
    const input = event.target.matches && event.target.matches('input[type="checkbox"][data-state]') ? event.target : null;
    if (!input) return;
    event.preventDefault();
    cycleTriState(input);
    onFilterChange();
  });
}

function createRefinementFilter(facetId, title, items, attributeName, isRadio = false) {
  const container = document.getElementById(facetId);
  if (!container) return;

  // Create filter dropdown structure manually
  const template = document.getElementById('filter-item-template');
  const filterItemsHtml = items.map(item => {
    const value = (typeof item === 'object' && item.value !== undefined) ? item.value : (typeof item === 'object' && item.min !== undefined ? `${item.min}-${item.max}` : item);
    const label = (typeof item === 'object' && item.label !== undefined) ? item.label : item;
    const count = (typeof item === 'object' && item.count !== undefined) ? item.count : null;
    const checked = (isRadio && typeof item === 'object' && item.default) ? 'checked' : '';
    const inputType = isRadio ? 'radio' : 'checkbox';
    const level = (typeof item === 'object' && item.level !== undefined) ? item.level : 0;
    const parentValue = (typeof item === 'object' && item.parentValue !== undefined) ? item.parentValue : '';

    const clone = template.content.cloneNode(true);
    const labelEl = clone.querySelector('.filter-item');
    const input = clone.querySelector('input');
    const span = clone.querySelector('.filter-label');
    const countEl = clone.querySelector('.facet-count');

    input.type = inputType;
    input.name = attributeName;
    input.value = value;
    if (checked) input.checked = true;
    if (!isRadio) input.setAttribute('data-state', '0');   // 4-state checkbox (Off / OR / AND / Exclude)
    span.textContent = label;

    // Add level and parent attributes for hierarchical structure (players)
    if (level > 0) {
      labelEl.setAttribute('data-level', level);
      labelEl.setAttribute('data-parent-value', parentValue);   // indent: see .player-subs in style.css
    }

    if (count !== null) {
      countEl.textContent = count;
      countEl.style.display = 'inline';
    } else {
      countEl.style.display = 'none';
    }

    return labelEl.outerHTML;
  }).join('');

  const dropdownTemplate = document.getElementById('filter-dropdown-template');
  const clone = dropdownTemplate.content.cloneNode(true);
  const details = clone.querySelector('details');
  details.id = facetId;
  clone.querySelector('.filter-title').textContent = title;
  clone.querySelector('.filter-dropdown-content').innerHTML = filterItemsHtml;

  // Wrap the dropdown: [ button ] with the chips of the active options just below it
  const group = document.createElement('div');
  group.className = 'filter-group';
  group.appendChild(clone);
  const chips = document.createElement('div');
  chips.className = 'filter-chips';
  group.appendChild(chips);
  container.replaceWith(group);

  const newContainer = document.getElementById(facetId);
  if (newContainer) {
    if (newContainer.tagName === 'DETAILS') {
      newContainer.open = false;
    }
    if (!isRadio) setupTriStateEvents(newContainer);

    newContainer.addEventListener('change', (event) => {
      if (event.target.tagName === 'INPUT' && event.target.type === 'radio') {
        onFilterChange();
      }
    });

    const scrollHandler = () => {
      if (!newContainer.open) {
        window.removeEventListener('scroll', scrollHandler);
        window.removeEventListener('resize', scrollHandler);
        return;
      }
      const dropdownContent = newContainer.querySelector('.filter-dropdown-content');
      const summaryElement = newContainer.querySelector('summary');
      if (!dropdownContent || !summaryElement) return;

      const rect = summaryElement.getBoundingClientRect();
      const availableHeight = window.innerHeight - rect.bottom - 10;
      dropdownContent.style.maxHeight = `${Math.min(availableHeight, 400)}px`;
    };

    newContainer.addEventListener('toggle', function (event) {
      const dropdownContent = this.querySelector('.filter-dropdown-content');
      const summaryElement = this.querySelector('summary');
      if (!dropdownContent || !summaryElement) return;

      if (this.open) {
        this.style.position = 'relative';
        dropdownContent.style.position = 'absolute';
        dropdownContent.style.top = `${summaryElement.offsetHeight}px`;
        dropdownContent.style.left = '0';
        dropdownContent.style.zIndex = '1050';
        dropdownContent.style.minWidth = `${summaryElement.offsetWidth}px`;
        dropdownContent.style.display = 'flex';
        dropdownContent.style.overflowY = 'auto';

        // clientWidth, not innerWidth: mobile viewports expand to fit
        // overflowing content, which would hide the very overflow we measure
        const viewportMargin = 8;
        const viewportWidth = document.documentElement.clientWidth;
        const contentRect = dropdownContent.getBoundingClientRect();
        const overflowRight = contentRect.right - (viewportWidth - viewportMargin);
        if (overflowRight > 0) {
          const maxShift = Math.max(contentRect.left - viewportMargin, 0);
          dropdownContent.style.left = `${-Math.min(overflowRight, maxShift)}px`;
        }

        scrollHandler();
        window.addEventListener('scroll', scrollHandler, {
          passive: true
        });
        window.addEventListener('resize', scrollHandler, {
          passive: true
        });

      } else {
        this.style.position = '';
        dropdownContent.style.position = '';
        dropdownContent.style.top = '';
        dropdownContent.style.left = '';
        dropdownContent.style.zIndex = '';
        dropdownContent.style.minWidth = '';
        dropdownContent.style.display = '';
        dropdownContent.style.maxHeight = '';
        dropdownContent.style.overflowY = '';

        window.removeEventListener('scroll', scrollHandler);
        window.removeEventListener('resize', scrollHandler);
      }
    });

    const summary = newContainer.querySelector('summary');
    if (summary) {
      summary.addEventListener('click', function (e) {
        const details = this.parentElement;
        if (details.open) {
          e.preventDefault();
          details.open = false;
        }
      });
    }
  }
}

function updateClearButtonVisibility(filters) {
  const clearContainer = document.getElementById('clear-all');
  if (!clearContainer) return;

  const {
    query,
    selectedMinAge,
    selectedNumPlays
  } = filters;

  const isAnyFilterActive =
    (query && query !== '') ||
    selectedMinAge !== null ||
    selectedNumPlays !== null ||
    getListFilterIds() !== null ||
    triAnyActive(filters.tri);

  clearContainer.style.display = isAnyFilterActive ? 'flex' : 'none';
}

function updateFilterActiveStates(filters) {
  const setActive = (facetId, active) => {
    const el = document.getElementById(facetId);
    if (el) el.classList.toggle('filter-active', !!active);
  };

  // 4-state filters
  triFilterList().forEach(f => setActive(f.facet, triSelIsActive(filters.tri && filters.tri[f.key])));

  // radio filters
  setActive('facet-min-age', filters.selectedMinAge !== null);
  setActive('facet-numplays', filters.selectedNumPlays !== null);

  // the selected options are shown as chips under each button
  updateFilterChips();
  refreshPlayerGroups();
}

function getFiltersFromURL() {
  const params = new URLSearchParams(window.location.search);
  const minAgeParam = params.get('min_age');
  const numPlaysParam = params.get('numplays');

  return {
    query: params.get('q') || '',
    selectedMinAge: minAgeParam ? { min: Number(minAgeParam.split('-')[0]), max: Number(minAgeParam.split('-')[1]) } : null,
    selectedNumPlays: numPlaysParam ? { min: Number(numPlaysParam.split('-')[0]), max: Number(numPlaysParam.split('-')[1]) } : null,
    tri: getTriFromURL(params),
    sortBy: params.get('sort') || 'name',
    page: Number(params.get('page')) || 1
  };
}

function getFiltersFromUI() {
  const query = document.getElementById('search-input')?.value.toLowerCase().trim() || '';
  const selectedMinAge = getSelectedRange('min_age');
  const selectedNumPlays = getSelectedRange('numplays');
  const sortBy = document.getElementById('sort-select')?.value || 'name';

  return {
    query,
    selectedMinAge,
    selectedNumPlays,
    tri: getTriFromUI(),
    sortBy,
    page: currentPage
  };
}

function updateURLWithFilters(filters) {
  const params = new URLSearchParams();

  if (filters.query) params.set('q', filters.query);
  if (filters.selectedMinAge) params.set('min_age', `${filters.selectedMinAge.min}-${filters.selectedMinAge.max}`);
  if (filters.selectedNumPlays) params.set('numplays', `${filters.selectedNumPlays.min}-${filters.selectedNumPlays.max}`);
  setTriURLParams(params, filters.tri);
  if (activePeople.length) params.set('people', activePeople.join(','));   // people = a viewing mode, kept in the link
  if (filters.sortBy && filters.sortBy !== 'name') params.set('sort', filters.sortBy);
  if (filters.page && filters.page > 1) params.set('page', filters.page);

  const newUrl = `${window.location.pathname}?${params.toString()}`;
  history.replaceState(filters, '', newUrl);
}

function updateUIFromState(state) {
  document.getElementById('search-input').value = state.query;

  // all 4-state checkboxes: reset to Off, then set the saved states
  restoreTriUI(state.tri);

  const minAgeValue = state.selectedMinAge ? `${state.selectedMinAge.min}-${state.selectedMinAge.max}` : '0-100';
  const minAgeRadio = document.querySelector(`input[name="min_age"][value="${minAgeValue}"]`);
  if (minAgeRadio) minAgeRadio.checked = true;

  const numPlaysValue = state.selectedNumPlays ? `${state.selectedNumPlays.min}-${state.selectedNumPlays.max}` : '0-9999';
  const numPlaysRadio = document.querySelector(`input[name="numplays"][value="${numPlaysValue}"]`);
  if (numPlaysRadio) numPlaysRadio.checked = true;

  document.getElementById('sort-select').value = state.sortBy;
  currentPage = state.page;
}

function onFilterChange(resetPage = true) {
  refreshStatusMainRows();   // my-tags.js: the four main rows of Status follow the real rows
  const state = getFiltersFromUI();
  if (resetPage) {
    state.page = 1;
    currentPage = 1;
  }
  updateURLWithFilters(state);
  applyFiltersAndSort(state);
  updateResults();
  updateStats();
}

function setupClearAllButton() {
  const clearContainer = document.getElementById('clear-all');
  const button = createElement('button', {
    id: 'clear-filters',
    className: 'clear-button'
  }, 'Clear filters');
  button.addEventListener('click', clearAllFilters);

  clearContainer.appendChild(button);
  clearContainer.style.display = 'none';
}

function filterGames(gamesToFilter, filters) {
  const {
    query,
    selectedMinAge,
    selectedNumPlays
  } = filters;
  const tri = filters.tri || {};
  const triFilters = triFilterList();
  const listIds = getListFilterIds();   // my-list.js: null when no list is shown

  return gamesToFilter.filter(game => {
    if (listIds && !listIds.has(String(game.id))) return false;

    // 4-state filters (categories, mechanics, complexity, playing time,
    // players, previous players, type, production, status): one shared rule
    for (const f of triFilters) {
      if (!matchesTri(triGameValues(f.key, game), tri[f.key])) return false;
    }

    if (query && !game.name.toLowerCase().includes(query) &&
      !game.description.toLowerCase().includes(query)) {
      return false;
    }

    if (selectedMinAge && (game.min_age < selectedMinAge.min || game.min_age > selectedMinAge.max)) {
      return false;
    }

    if (selectedNumPlays && (game.numplays < selectedNumPlays.min || game.numplays > selectedNumPlays.max)) {
      return false;
    }

    return true;
  });
}

function updateCountsInDOM(facetId, counts, showZero = false) {
  const facetContainer = document.getElementById(facetId);
  if (!facetContainer) return;

  const filterItems = facetContainer.querySelectorAll('.filter-item');
  filterItems.forEach(item => {
    const input = item.querySelector('input');
    if (!input) return;
    if (input.hasAttribute('data-all-state')) return;   // Status main rows: counted in updateAllFilterCounts

    const value = input.value;
    const countSpan = item.querySelector('.facet-count');

    if (countSpan) {
      const newCount = counts[value] || 0;
      countSpan.textContent = newCount;

      if (newCount === 0 && !input.checked && !showZero) {
        item.style.display = 'none';
      } else {
        item.style.display = 'flex';
      }
    }
  });
}

function updateAllFilterCounts(filters) {
  // 4-state filters: for each one, count the values among the games that pass
  // all the OTHER filters (its own selection is cleared first)
  triFilterList().forEach(f => {
    const without = {
      ...filters,
      tri: { ...(filters.tri || emptyTri()), [f.key]: emptyTriSel() }
    };
    const counts = {};
    const mainCounts = {};   // Status main rows: games where a visible person has the status
    const visible = visiblePeopleKeys(activePeople, PEOPLE);
    const mainKeys = f.key === 'status' ? TAG_GROUPS.find(g => g.id === 'status').sections[0].options.map(o => o.key) : [];
    filterGames(allGames, without).forEach(game => {
      const values = triGameValues(f.key, game);
      values.forEach(value => {
        counts[value] = (counts[value] || 0) + 1;
      });
      mainKeys.forEach(k => {
        if (gameHasStatusAmong(values, visible, k)) mainCounts[k] = (mainCounts[k] || 0) + 1;
      });
    });
    if (f.key === 'status') setStatusMainCounts(mainCounts);
    // my tag options and player counts are always listed, even with a count of 0
    updateCountsInDOM(f.facet, counts, f.key === 'players' || TAG_GROUPS.some(g => g.id === f.key));
  });

  const minAgeFilters = {
    ...filters,
    selectedMinAge: null
  };
  const gamesForMinAgeCount = filterGames(allGames, minAgeFilters);
  const minAgeCounts = {};
  document.querySelectorAll('#facet-min-age input[type="radio"]').forEach(radio => {
    const value = radio.value;
    const [min, max] = value.split('-').map(Number);
    if (value === '0-100') {
      minAgeCounts[value] = gamesForMinAgeCount.length;
    } else {
      const count = gamesForMinAgeCount.filter(game => game.min_age >= min && game.min_age <= max).length;
      minAgeCounts[value] = count;
    }
  });
  updateCountsInDOM('facet-min-age', minAgeCounts, true);

  const numPlaysFilters = {
    ...filters,
    selectedNumPlays: null
  };
  const gamesForNumPlaysCount = filterGames(allGames, numPlaysFilters);
  const numPlaysCounts = {};
  document.querySelectorAll('#facet-numplays input[type="radio"]').forEach(radio => {
    const value = radio.value;
    const [min, max] = value.split('-').map(Number);
    if (value === '0-9999') {
      numPlaysCounts[value] = gamesForNumPlaysCount.length;
    } else {
      const count = gamesForNumPlaysCount.filter(game => game.numplays >= min && game.numplays <= max).length;
      numPlaysCounts[value] = count;
    }
  });
  updateCountsInDOM('facet-numplays', numPlaysCounts, true);
}

function applyFiltersAndSort(filters) {
  updateClearButtonVisibility(filters);
  updateFilterActiveStates(filters);
  updateAllFilterCounts(filters);

  filteredGames = filterGames(allGames, filters);

  filteredGames.sort((a, b) => {
    switch (filters.sortBy) {
      case 'name':
        return a.name.localeCompare(b.name);
      case 'rank':
        return (a.rank || 999999) - (b.rank || 999999);
      case 'rating':
        return (b.rating || 0) - (a.rating || 0);
      case 'numowned':
        return (b.numowned || 0) - (a.numowned || 0);
      case 'numrated':
        return (b.usersrated || 0) - (a.usersrated || 0);
      default:
        return 0;
    }
  });

  refreshListBar();   // my-list.js: chip + "Tag all" need the final filteredGames
}

function getSelectedValues(name) {
  const checkboxes = document.querySelectorAll(`input[name="${name}"]:checked`);
  return Array.from(checkboxes).map(cb => cb.value);
}

function getSelectedRange(name) {
  const radio = document.querySelector(`input[name="${name}"]:checked`);
  if (!radio || radio.value === '0-100' || radio.value === '0-9999') return null;

  const [min, max] = radio.value.split('-').map(Number);
  return { min, max };
}

function clearAllFilters() {
  clearListFilter();   // my-list.js: the text and the review stay in memory
  // people are a viewing mode, not a filter: the link keeps them
  const peopleQuery = activePeople.length ? `?people=${encodeURIComponent(activePeople.join(','))}` : '';
  history.pushState({}, '', window.location.pathname + peopleQuery);
  const state = getFiltersFromURL();
  updateUIFromState(state);
  applyFiltersAndSort(state);
  updateResults();
  updateStats();
}

function updateResults() {
  const container = document.getElementById('hits');
  const startIdx = (currentPage - 1) * GAMES_PER_PAGE;
  const endIdx = startIdx + GAMES_PER_PAGE;
  const pageGames = filteredGames.slice(startIdx, endIdx);

  if (pageGames.length === 0) {
    const template = document.getElementById('no-results-template');
    const clone = template.content.cloneNode(true);
    container.innerHTML = '';
    container.appendChild(clone);
    updatePagination();
    return;
  }

  const gridTemplate = document.getElementById('game-grid-template');
  const gridClone = gridTemplate.content.cloneNode(true);
  const gameGrid = gridClone.querySelector('.game-grid');

  pageGames.forEach(game => {
    gameGrid.appendChild(renderGameCard(game));
  });

  container.innerHTML = '';
  container.appendChild(gridClone);

  on_render();
  updatePagination();
}

function renderGameCard(game) {
  const template = document.getElementById('game-card-template');
  const clone = template.content.cloneNode(true);
  const card = clone.querySelector('.game-card');

  // Set basic card data
  card.setAttribute('data-color', game.color || '255,255,255');

  // Set images
  const summaryImg = clone.querySelector('.game-image');
  const coverImg = clone.querySelector('.cover-image-img');
  summaryImg.src = game.image;
  summaryImg.alt = game.name;
  coverImg.src = game.image;
  coverImg.alt = game.name;

  // Set title
  const title = clone.querySelector('.game-title');
  title.innerHTML = highlightText(game.name, getCurrentSearchQuery());

  // Set category chips
  const categoryContainer = clone.querySelector('.category-chips-container');
  const categoryChips = formatCategoryChips(game);
  if (categoryChips) {
    categoryContainer.innerHTML = categoryChips;
  }

  // Set stats bar items
  const playingTimeStat = clone.querySelector('.playing-time-stat');
  if (game.playing_time) {
    playingTimeStat.style.display = 'flex';
    clone.querySelector('.playing-time-value').textContent = game.playing_time;
  }

  const playersStat = clone.querySelector('.players-stat');
  if (game.players.length > 0) {
    playersStat.style.display = 'flex';
    clone.querySelector('.players-value').textContent = formatPlayerCountShort(game.players);
  }

  const complexityStat = clone.querySelector('.complexity-stat');
  if (typeof game.weight === 'number' && !isNaN(game.weight)) {
    complexityStat.style.display = 'flex';
    clone.querySelector('.complexity-gauge-container').innerHTML = renderComplexityGauge(game.weight);
    clone.querySelector('.complexity-name').textContent = getComplexityName(game.weight);
  }

  const minAgeStat = clone.querySelector('.min-age-stat');
  if (game.min_age) {
    minAgeStat.style.display = 'flex';
    clone.querySelector('.min-age-value').textContent = game.min_age + "+";
  }

  // Set description
  const teaserText = clone.querySelector('.teaser-text');
  teaserText.setAttribute('data-full-text', game.description || '');   // raw text: it is escaped when shown
  teaserText.innerHTML = game.description ? getTeaserText(game.description, true) : 'No description available.';

  // Set mechanic chips
  const mechanicContainer = clone.querySelector('.mechanic-chips-container');
  const mechanicChips = formatMechanicChips(game);
  if (mechanicChips) {
    mechanicContainer.innerHTML = mechanicChips;
  }

  // Set expansions
  const expansionsSection = clone.querySelector('.expansions-section');
  if (game.expansions && game.expansions.length > 0) {
    expansionsSection.style.display = 'block';
    const container = clone.querySelector('.expansion-chips');
    const tileTemplate = document.getElementById('expansion-tile-template');
    const chipTemplate = document.getElementById('expansion-chip-template');

    // Databases indexed before expansion images were added have no image field
    if (game.expansions.some(exp => exp.image)) {
      container.classList.add('expansion-grid');
    }

    const expansionLinks = game.expansions.map((exp, index) => {
      const template = exp.image ? tileTemplate : chipTemplate;
      const expClone = template.content.cloneNode(true);
      const link = expClone.querySelector('a');
      link.href = `https://boardgamegeek.com/boardgame/${exp.id}`;
      if (exp.image) {
        const thumb = link.querySelector('.expansion-thumb');
        thumb.src = exp.image;
        thumb.alt = exp.name;
        link.querySelector('.expansion-tile-name').textContent = exp.name;
        link.title = exp.name;
      } else {
        link.textContent = exp.name;
      }
      if (index >= VISIBLE_EXPANSIONS) {
        link.classList.add('expansion-overflow');
      }
      return link.outerHTML;
    }).join('');
    container.innerHTML = expansionLinks;

    if (game.expansions.length > VISIBLE_EXPANSIONS) {
      const toggleClone = document.getElementById('expansions-toggle-template').content.cloneNode(true);
      const button = toggleClone.querySelector('button');
      button.dataset.total = game.expansions.length;
      button.textContent = `show all ${game.expansions.length}`;
      expansionsSection.appendChild(toggleClone);
    }
  }

  // Set rating
  const ratingSection = clone.querySelector('.rating-section');
  if (game.rating) {
    ratingSection.style.display = 'flex';
    clone.querySelector('.rating-gauge-container').innerHTML = renderRatingGauge(game.rating);
  }

  // Set rank
  const rankSection = clone.querySelector('.rank-section');
  if (game.rank) {
    rankSection.style.display = 'flex';
    clone.querySelector('.rank-value').textContent = game.rank;
  }

  // Set number of plays
  clone.querySelector('.numplays-value').textContent = game.numplays || "No";

  // Set BGG link
  const bggLink = clone.querySelector('.bgg-link');
  if (bggLink && game.id) {
    bggLink.href = `https://boardgamegeek.com/boardgame/${game.id}`;
  }

  renderMyTagsSection(clone, game);
  if (typeof decorateCardForEdit === 'function') decorateCardForEdit(clone, game);

  return clone;
}

function formatCategoryChips(game) {
  if (!game.categories || game.categories.length === 0) {
    return '';
  }
  const template = document.getElementById('category-chip-template');
  const categoriesHtml = game.categories.map(cat => {
    const clone = template.content.cloneNode(true);
    const chip = clone.querySelector('.tag-chip');
    chip.textContent = cat;
    return chip.outerHTML;
  }).join('');
  return createTagChipsContainer(categoriesHtml);
}

function formatMechanicChips(game) {
  if (!game.mechanics || game.mechanics.length === 0) {
    return '';
  }
  const template = document.getElementById('mechanic-chip-template');
  const mechanicsHtml = game.mechanics.map(mech => {
    const clone = template.content.cloneNode(true);
    const chip = clone.querySelector('.tag-chip');
    chip.textContent = mech;
    return chip.outerHTML;
  }).join('');
  return createTagChipsContainer(mechanicsHtml);
}

function formatPlayerCount(players) {
  return players.map(([count, type]) => {
    const suffix = type === 'best' ? ' (best)' : type === 'recommended' ? ' (rec.)' : '';
    return count + suffix;
  }).join(', ');
}

function formatPlayerCountShort(players) {
  if (players.length === 0) return '';
  if (players.length === 1) return players[0][0];

  const minPlayers = Math.min(...players.map(p => parseInt(p[0])));
  const maxPlayers = Math.max(...players.map(p => parseInt(p[0])));

  return `${minPlayers}${minPlayers !== maxPlayers ? `-${maxPlayers}` : ''}`;
}

function getTeaserText(description, hasMore = false) {
  if (!description) return '';

  if (description.length <= MAX_DESCRIPTION_LENGTH) {
    return escapeHtml(description);
  }

  let truncated = description.substring(0, MAX_DESCRIPTION_LENGTH);
  const lastSpace = truncated.lastIndexOf(' ');
  if (lastSpace > 0) {
    truncated = truncated.substring(0, lastSpace);
  }
  truncated = escapeHtml(truncated) + '...';

  if (hasMore) {
    const template = document.getElementById('more-button-template');
    const clone = template.content.cloneNode(true);
    return truncated + ' ' + clone.querySelector('button').outerHTML;
  }

  return truncated;
}

function escapeHtml(text) {
  const div = document.createElement('div');
  div.textContent = text;
  return div.innerHTML;
}

function renderComplexityGauge(score) {
  if (isNaN(score)) return '';

  const template = document.getElementById('complexity-gauge-template');
  const clone = template.content.cloneNode(true);
  const svg = clone.querySelector('.complexity-gauge');
  const fgCircle = clone.querySelector('.gauge-fg');
  const text = clone.querySelector('.gauge-text');

  const circumference = 2 * Math.PI * GAUGE_RADIUS;
  const offset = circumference - (score / 5) * circumference;

  fgCircle.setAttribute('stroke-dasharray', circumference);
  fgCircle.setAttribute('stroke-dashoffset', offset);
  text.textContent = score.toFixed(1);

  return svg.outerHTML;
}

function getComplexityName(score) {
  if (isNaN(score) || score <= 0) return '';
  if (score < CONFIG.COMPLEXITY_THRESHOLDS[0]) return CONFIG.COMPLEXITY_NAMES[0];
  if (score < CONFIG.COMPLEXITY_THRESHOLDS[1]) return CONFIG.COMPLEXITY_NAMES[1];
  if (score < CONFIG.COMPLEXITY_THRESHOLDS[2]) return CONFIG.COMPLEXITY_NAMES[2];
  if (score < CONFIG.COMPLEXITY_THRESHOLDS[3]) return CONFIG.COMPLEXITY_NAMES[3];
  return CONFIG.COMPLEXITY_NAMES[4];
}

function renderRatingGauge(score) {
  if (isNaN(score) || score === 0) return '';

  const template = document.getElementById('rating-gauge-template');
  const clone = template.content.cloneNode(true);
  const svg = clone.querySelector('.rating-gauge');
  const fgCircle = clone.querySelector('.gauge-fg');
  const text = clone.querySelector('.gauge-text');

  const circumference = 2 * Math.PI * GAUGE_RADIUS;
  const offset = circumference - (score / 10) * circumference;

  fgCircle.setAttribute('stroke-dasharray', circumference);
  fgCircle.setAttribute('stroke-dashoffset', offset);
  text.textContent = score.toFixed(1);

  return svg.outerHTML;
}

function highlightText(text, query) {
  if (!query || query.length < 2) return text;

  const safeQuery = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');   // typing ( or [ must not break the search
  const regex = new RegExp(`(${safeQuery})`, 'gi');
  return text.replace(regex, '<strong class="highlight">$1</strong>');
}

function truncateText(text, maxLength) {
  if (text.length <= maxLength) return text;

  const truncated = text.substring(0, maxLength);
  const lastSpace = truncated.lastIndexOf(' ');
  return (lastSpace > 0 ? truncated.substring(0, lastSpace) : truncated) + '...';
}

function getCurrentSearchQuery() {
  const searchInput = document.getElementById('search-input');
  return searchInput ? searchInput.value.toLowerCase().trim() : '';
}

function updateStats() {
  const statsContainer = document.getElementById('stats');
  const totalGames = filteredGames.length;
  const totalAllGames = allGames.length;

  let statsText = `${totalGames.toLocaleString()}`;
  if (totalGames !== totalAllGames) {
    statsText += ` of ${totalAllGames.toLocaleString()}`;
  }
  statsContainer.textContent = `${statsText} games`;
  refreshInterface();   // dropdown tools and quick bar follow every new result
}

function createPaginationButton(page, text, isCurrent = false) {
  const template = document.getElementById('pagination-button-template');
  const clone = template.content.cloneNode(true);
  const button = clone.querySelector('.pagination-btn');

  button.textContent = text || page;
  button.onclick = () => goToPage(page);

  if (isCurrent) {
    button.className += ' current';
  }

  return button;
}

function createPaginationEllipsis() {
  const template = document.getElementById('pagination-ellipsis-template');
  const clone = template.content.cloneNode(true);
  return clone.querySelector('span');
}

function updatePagination() {
  const container = document.getElementById('pagination');
  const totalPages = Math.ceil(filteredGames.length / GAMES_PER_PAGE);

  if (totalPages <= 1) {
    container.innerHTML = '';
    return;
  }

  const template = document.getElementById('pagination-template');
  const clone = template.content.cloneNode(true);
  const paginationDiv = clone.querySelector('.pagination');

  // Clear existing content
  paginationDiv.innerHTML = '';

  if (currentPage > 1) {
    paginationDiv.appendChild(createPaginationButton(currentPage - 1, '‹ Previous'));
  }

  const startPage = Math.max(1, currentPage - 2);
  const endPage = Math.min(totalPages, currentPage + 2);

  if (startPage > 1) {
    paginationDiv.appendChild(createPaginationButton(1));
    if (startPage > 2) paginationDiv.appendChild(createPaginationEllipsis());
  }

  for (let i = startPage; i <= endPage; i++) {
    const isCurrentPage = i === currentPage;
    paginationDiv.appendChild(createPaginationButton(i, i, isCurrentPage));
  }

  if (endPage < totalPages) {
    if (endPage < totalPages - 1) paginationDiv.appendChild(createPaginationEllipsis());
    paginationDiv.appendChild(createPaginationButton(totalPages));
  }

  if (currentPage < totalPages) {
    paginationDiv.appendChild(createPaginationButton(currentPage + 1, 'Next ›'));
  }

  container.innerHTML = '';
  container.appendChild(clone);
}

function goToPage(page) {
  currentPage = page;
  const state = getFiltersFromUI();
  updateURLWithFilters(state);
  updateResults();
  window.scrollTo({
    top: 0,
    behavior: 'smooth'
  });
}

function handleExpansionsToggle(button) {
  const section = button.closest('.expansions-section');
  const expanded = section.classList.toggle('expansions-expanded');
  button.textContent = expanded ? 'show fewer' : `show all ${button.dataset.total}`;
}

function debounce(func, wait) {
  let timeout;
  return function executedFunction(...args) {
    const later = () => {
      clearTimeout(timeout);
      func(...args);
    };
    clearTimeout(timeout);
    timeout = setTimeout(later, wait);
  };
}

function getTextColorForBg(rgbColor) {
  const [r, g, b] = rgbColor.split(',').map(Number);
  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return luminance > 0.5 ? '#000000' : '#FFFFFF';
}

function positionPopupInViewport(popup, trigger, clickEvent = null) {
  const triggerRect = trigger.getBoundingClientRect();
  const viewportWidth = document.documentElement.clientWidth;
  const viewportHeight = window.innerHeight;
  const margin = 8;

  popup.style.height = '';
  popup.style.overflowY = '';
  // Measure from a known baseline: left/top offset the popup from its offset
  // parent (the card), not from the trigger, so zero them before measuring and
  // apply the viewport-space delta afterwards.
  popup.style.left = '0px';
  popup.style.top = '0px';
  const popupRect = popup.getBoundingClientRect();

  let currentAbsoluteLeft = triggerRect.left + (triggerRect.width - popupRect.width) / 2;
  let currentAbsoluteTop = triggerRect.top + (triggerRect.height - popupRect.height) / 2;

  if (currentAbsoluteLeft < margin) {
    currentAbsoluteLeft = margin;
  } else if (currentAbsoluteLeft + popupRect.width > viewportWidth - margin) {
    currentAbsoluteLeft = viewportWidth - margin - popupRect.width;
    if (currentAbsoluteLeft < margin) {
      currentAbsoluteLeft = margin;
    }
  }

  if (currentAbsoluteTop < margin) {
    currentAbsoluteTop = margin;
  } else if (currentAbsoluteTop + popupRect.height > viewportHeight - margin) {
    currentAbsoluteTop = viewportHeight - margin - popupRect.height;
    if (currentAbsoluteTop < margin) {
      currentAbsoluteTop = margin;
    }
  }

  const availableViewportHeight = viewportHeight - 2 * margin;
  if (popupRect.height > availableViewportHeight) {
    popup.style.height = availableViewportHeight + 'px';
    popup.style.overflowY = 'auto';
    currentAbsoluteTop = margin;
  }

  popup.style.left = (currentAbsoluteLeft - popupRect.left) + 'px';
  popup.style.top = (currentAbsoluteTop - popupRect.top) + 'px';
}

function on_render() {
  const gameCards = document.querySelectorAll(".game-card");
  gameCards.forEach(function (card) {
    const color = card.getAttribute("data-color") || "255,255,255";
    const textColor = getTextColorForBg(color);

    const gameDetails = card.querySelector(".game-details");
    if (gameDetails) {
      gameDetails.style.backgroundColor = '#FFFFFF';

      const cardHeader = card.querySelector(".card-header");
      if (cardHeader) {
        cardHeader.style.backgroundColor = `rgb(${color})`;
        cardHeader.style.color = textColor;
      }

      const statsBar = card.querySelector(".stats-bar");
      if (statsBar) {
        statsBar.style.backgroundColor = `rgba(${color}, 0.1)`;

        const gaugeFg = statsBar.querySelector(".gauge-fg");
        if (gaugeFg) {
          gaugeFg.style.stroke = `rgb(${color})`;
        }
      }

      const bottomInfo = card.querySelector(".bottom-info");
      if (bottomInfo) {
        const ratingGaugeFg = bottomInfo.querySelector(".rating-gauge .gauge-fg");
        if (ratingGaugeFg) {
          ratingGaugeFg.style.stroke = `rgb(${color})`;
        }
      }

      const gameDetailsIcons = gameDetails.querySelectorAll(".icon-themed");
      gameDetailsIcons.forEach(function (icon) {
        icon.style.color = `rgb(${color})`;
      });
    }
  });

  setupGameDetails();
}

function setupGameDetails() {
  const summaries = document.querySelectorAll("summary");
  summaries.forEach(function (elem) {
    function conditionalClose(event) {
      closeAllDetails();
      if (!elem.parentElement.hasAttribute("open")) {
        const gameDetails = elem.parentElement.querySelector(".game-details");
        if (gameDetails) {
          gameDetails.focus();
          requestAnimationFrame(() => {
            positionPopupInViewport(gameDetails, elem, event);
          });
        }
      }
    }
    elem.addEventListener("click", conditionalClose);
  });

  const gameDetails = document.querySelectorAll(".game-details");
  gameDetails.forEach(function (elem) {
    let closeButton = elem.querySelector('.close-button');

    function closeDetails(event) {
      elem.parentElement.removeAttribute("open");
      event.stopPropagation();
    }

    if (closeButton) {
      closeButton.addEventListener("click", closeDetails);
      closeButton.addEventListener("keypress", closeDetails);
    }

    elem.addEventListener("click", function (event) {
      event.stopPropagation();
    });
  });

}

function closeAllDetails() {
  const openDetails = document.querySelectorAll("details[open]");
  openDetails.forEach(function (elem) {
    elem.removeAttribute("open");
  });
}

// =====================================================================
// Interface polish: presentation and interaction only.
// Nothing in here changes a filter, a count, the URL, sorting or paging.
// The small "pure" helpers (no DOM) are kept apart so they can be tested alone.
// =====================================================================

// ---------- dropdowns stay open ----------

// Which of the open <details> must close for a click on "target".
// A filter dropdown that contains the click stays open (so the user can pick
// several options); everything else closes, as before. The summary of an open
// dropdown closes it by its own handler (createRefinementFilter).
function detailsToClose(openList, target) {
  return Array.from(openList).filter(el => {
    const isFilter = !!(el.classList && el.classList.contains('filter-dropdown'));
    return !(isFilter && el.contains(target));
  });
}

function closeAll(event) {
  detailsToClose(document.querySelectorAll("details[open]"), event.target)
    .forEach(function (elem) {
      elem.removeAttribute("open");
    });
}

document.addEventListener("click", closeAll);

// What Escape does: 'none' (no dropdown open), 'clear-search' (text in the
// search box: clear it first) or 'close'
function escapeAction(dropdownOpen, inSearchBox, searchText) {
  if (!dropdownOpen) return 'none';
  if (inSearchBox && String(searchText || '') !== '') return 'clear-search';
  return 'close';
}

function onEscapeKey(event) {
  if (event.key !== 'Escape') return;
  const dropdown = document.querySelector('.filter-dropdown[open]');
  const box = dropdown && dropdown.querySelector('.filter-search');
  const inBox = !!box && event.target === box;
  const action = escapeAction(!!dropdown, inBox, box ? box.value : '');
  if (action === 'clear-search') {
    event.preventDefault();   // the browser would clear a search box by itself too
    box.value = '';
    const entry = filterToolsList.find(e => e.dropdown === dropdown);
    if (entry) applyFilterSearch(entry);
  } else if (action === 'close') {
    dropdown.removeAttribute('open');
    const summary = dropdown.querySelector('summary');
    if (summary) summary.focus();
  }
}

document.addEventListener("keydown", onEscapeKey);

// ---------- Clear link and search box inside the dropdowns ----------

// Long flat lists that get a search box (an explicit list, not "any long list")
const SEARCHABLE_FACETS = ['facet-categories', 'facet-mechanics'];

const filterToolsList = [];   // { dropdown, tools, clear, input, none, rows, searchable }

// True when any state of a list of states (0 = Off) is on
function anyStateActive(states) {
  return Array.from(states).some(state => (Number(state) || 0) !== 0);
}

// Case-insensitive substring match; empty / spaces-only query matches everything
function matchesFilterSearch(label, query) {
  const q = String(query == null ? '' : query).trim().toLowerCase();
  if (q === '') return true;
  return String(label == null ? '' : label).toLowerCase().includes(q);
}

// Shows / hides the rows by the text in the box. It never touches a selection.
// The hiding class has display:none !important because updateCountsInDOM
// writes an inline display itself.
function applyFilterSearch(entry) {
  if (!entry.input) return;
  const query = entry.input.value;
  let shown = 0;
  entry.rows.forEach(r => {
    const ok = matchesFilterSearch(r.text, query);
    r.row.classList.toggle('filter-item-nomatch', !ok);
    if (ok && r.row.style.display !== 'none') shown++;   // rows with count 0 are already hidden
  });
  entry.none.hidden = !(String(query).trim() !== '' && shown === 0);
}

function setupFilterTools() {
  // only the 4-state dropdowns: the radio ones (min age, number of plays) get no tools
  triFilterList().forEach(f => {
    const dropdown = document.getElementById(f.facet);
    if (!dropdown || dropdown.tagName !== 'DETAILS') return;
    const content = dropdown.querySelector('.filter-dropdown-content');
    if (!content || filterToolsList.some(e => e.dropdown === dropdown)) return;

    const searchable = SEARCHABLE_FACETS.includes(f.facet);
    const tools = document.createElement('div');
    tools.className = 'filter-tools';
    tools.hidden = true;

    let input = null;
    if (searchable) {
      const title = (dropdown.querySelector('.filter-title') || {}).textContent || '';
      input = document.createElement('input');
      input.type = 'search';
      input.className = 'filter-search';
      input.placeholder = 'Search...';
      input.setAttribute('autocomplete', 'off');
      input.setAttribute('aria-label', `Search ${title}`);
      tools.appendChild(input);
    }

    const clear = document.createElement('button');
    clear.type = 'button';
    clear.className = 'filter-clear-link';
    clear.textContent = 'Clear';
    clear.hidden = true;
    tools.appendChild(clear);

    const none = document.createElement('div');
    none.className = 'filter-nomatch';
    none.textContent = 'No matches';
    none.hidden = true;

    content.prepend(none);
    content.prepend(tools);

    const rows = searchable
      ? Array.from(content.querySelectorAll('label.filter-item')).map(row => ({
          row,
          text: (row.querySelector('.filter-label') || row).textContent
        }))
      : [];
    const entry = { dropdown, tools, clear, input, none, rows, searchable };
    filterToolsList.push(entry);

    clear.addEventListener('click', () => {
      dropdown.querySelectorAll('input[data-state]').forEach(i => setTriState(i, 0));
      onFilterChange();   // also refreshes the Status main rows; the dropdown stays open
      if (document.activeElement === clear) {   // the link hides itself: keep the focus
        const summary = dropdown.querySelector('summary');
        if (summary) summary.focus();
      }
    });

    if (input) {
      input.addEventListener('input', () => applyFilterSearch(entry));
      dropdown.addEventListener('toggle', () => {
        if (!dropdown.open && input.value !== '') {   // the text is cleared when the dropdown closes
          input.value = '';
          applyFilterSearch(entry);
        }
      });
    }
  });
}

function refreshFilterTools() {
  filterToolsList.forEach(entry => {
    const states = Array.from(entry.dropdown.querySelectorAll('input[data-state]')).map(i => i.dataset.state);
    const active = anyStateActive(states);
    entry.clear.hidden = !active;
    entry.tools.hidden = !(entry.searchable || active);
    if (entry.input && entry.input.value !== '') applyFilterSearch(entry);   // counts may have changed
  });
}

// ---------- the quick bar ----------

// Number of selected values (OR + AND + Exclude) over all 4-state filters.
// The people strip is not a filter and is not in "tri".
function triSelectionCount(tri) {
  let total = 0;
  Object.values(tri || {}).forEach(sel => {
    if (!sel) return;
    ['or', 'and', 'not'].forEach(k => { total += (sel[k] || []).length; });
  });
  return total;
}

// What the Filters button does: on a phone it folds / unfolds the filter panel
// (and scrolls up when it opens); elsewhere the filters are always visible,
// so it only scrolls up.
function quickFiltersAction(isPhone, panelOpen) {
  if (!isPhone) return { open: panelOpen, scroll: true };
  return { open: !panelOpen, scroll: !panelOpen };
}

function isPhoneLayout() {
  try { return window.matchMedia('(max-width: 640px)').matches; } catch (e) { return false; }
}

function scrollPageToTop() {
  try { window.scrollTo({ top: 0, behavior: 'smooth' }); } catch (e) { window.scrollTo(0, 0); }
}

function onQuickFiltersClick() {
  const action = quickFiltersAction(isPhoneLayout(), document.body.classList.contains('filters-open'));
  document.body.classList.toggle('filters-open', action.open);
  if (action.scroll) scrollPageToTop();
  refreshQuickBar();
}

function setupQuickBar() {
  const filtersBtn = document.getElementById('quick-filters');
  const clearBtn = document.getElementById('quick-clear');
  if (filtersBtn) filtersBtn.addEventListener('click', onQuickFiltersClick);
  if (clearBtn) clearBtn.addEventListener('click', () => clearAllFilters());   // same as "Clear filters"; people stay
}

function refreshQuickBar() {
  const bar = document.getElementById('quick-bar');
  if (!bar) return;
  const count = triSelectionCount(getTriFromUI());

  const badge = document.getElementById('quick-badge');
  if (badge) {
    badge.textContent = String(count);
    badge.hidden = count === 0;
  }
  const clearBtn = document.getElementById('quick-clear');
  if (clearBtn) clearBtn.hidden = count === 0;

  const filtersBtn = document.getElementById('quick-filters');
  if (filtersBtn) {
    filtersBtn.setAttribute('aria-label', count ? `Filters, ${count} active` : 'Filters');
    if (isPhoneLayout()) {
      filtersBtn.setAttribute('aria-expanded', String(document.body.classList.contains('filters-open')));
    } else {
      filtersBtn.removeAttribute('aria-expanded');
    }
  }

  // the active people as tiny colored dots (names only through textContent / setAttribute)
  const dots = document.getElementById('quick-dots');
  if (dots) {
    dots.textContent = '';
    activePeople.forEach(key => {
      const person = personByKey(key);
      if (!person) return;
      const dot = document.createElement('span');
      dot.className = 'qb-dot';
      dot.style.background = person.color;
      dot.setAttribute('title', person.name);
      dots.appendChild(dot);
    });
  }

  const games = document.getElementById('quick-count');
  if (games) games.textContent = `${filteredGames.length.toLocaleString()} games`;
}

// One call from updateStats. A problem in one part never stops the other.
function refreshInterface() {
  try { refreshFilterTools(); } catch (e) { console.warn('Filter tools:', e); }
  try { refreshQuickBar(); } catch (e) { console.warn('Quick bar:', e); }
}

// ---------- card size slider ----------

const CARD_SIZE = { min: 80, max: 300, step: 10, def: 150, smallBelow: 110, key: 'meplay_card_size' };

// Any value (number, text, null, rubbish) -> a size in the range; broken = default
function clampCardSize(value) {
  let n = NaN;
  if (typeof value === 'number') n = value;
  else if (typeof value === 'string' && value.trim() !== '') n = Number(value);
  if (!Number.isFinite(n)) return CARD_SIZE.def;
  n = Math.round(n / CARD_SIZE.step) * CARD_SIZE.step;
  return Math.min(CARD_SIZE.max, Math.max(CARD_SIZE.min, n));
}

function readCardSize() {
  try { return clampCardSize(localStorage.getItem(CARD_SIZE.key)); } catch (e) { return CARD_SIZE.def; }
}

function writeCardSize(size) {
  try { localStorage.setItem(CARD_SIZE.key, String(size)); } catch (e) { /* blocked storage: the slider still works */ }
}

// The grid reads --card-min; small tiles get a class so the overlay can shrink
function applyCardSize(size) {
  document.documentElement.style.setProperty('--card-min', `${size}px`);
  const hits = document.getElementById('hits');
  if (hits) hits.classList.toggle('cards-small', size < CARD_SIZE.smallBelow);
}

function setupCardSize() {
  const size = readCardSize();
  applyCardSize(size);   // before the first render
  const slider = document.getElementById('card-size');
  if (!slider) return;
  slider.min = String(CARD_SIZE.min);
  slider.max = String(CARD_SIZE.max);
  slider.step = String(CARD_SIZE.step);
  slider.value = String(size);
  slider.addEventListener('input', () => {   // live while dragging
    const next = clampCardSize(slider.value);
    applyCardSize(next);
    writeCardSize(next);
  });
}

function init(settings) {
  console.log('Initializing Meplay...');
  // One source of truth for the repository: config.ini (github_repo)
  if (settings.github && settings.github.repo) MYTAGS_REPO = settings.github.repo;
  const gamesPerPage = parseInt(settings.games_per_page, 10);
  if (gamesPerPage > 0) {
    GAMES_PER_PAGE = gamesPerPage;
  }
  initializeDatabase(settings);
}

try { setupCardSize(); } catch (e) { console.warn('Card size:', e); }

loadINI('./config.ini', function (settings) {
  console.log('Settings loaded:', settings);
  init(settings);
});
