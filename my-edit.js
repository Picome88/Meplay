// =====================================================================
// my-edit.js  -  Edit mode for my tags (Type / Production / Status)
//
// HOW IT WORKS
//  * "Edit" button (top bar) turns edit mode on/off.
//  * In edit mode, clicking a game card selects it (red border + check).
//    The small "Tags" button on a card edits only that one game.
//  * The bottom bar lets you select all filtered games, tag the selection,
//    and Save. Save writes my_tags.json to GitHub using your token.
//  * Tag modal: Type and Production as before. Status is stored PER PERSON: pick
//    the person in "Status for:", tick the statuses. Changes for several people
//    are kept while the window is open.
//  * "Friends" button (bottom bar): add a friend, rename people, change their
//    colors. It saves the people list in my_tags.json (a person is never deleted,
//    the key of a person never changes) and reloads the page.
//  * Your token is stored only in this browser (localStorage), never in code.
//  * "Update" button (top bar, always visible): starts the GitHub Action that
//    refreshes the game list from BGG now, and tells you when it is finished.
//    It uses the same token (needs "Actions: Read and write" too).
//  * Select mode (my-select.js) shares the selection system of this file.
//
// FRIEND FLOW (update 5, an honor system and not real security)
//  * Edit mode asks "Who are you?" once (stored in localStorage "meplay_edit_as").
//    "pico" is the owner. Every other person is a FRIEND.
//  * A friend can only tag his OWN shelf and his OWN statuses (the tag window
//    greys out the rest, and applyTagChanges drops everything else in code).
//  * A friend never saves to GitHub. His changes show on his device at once and
//    are kept as a local draft (localStorage "meplay_draft_<person>").
//    "Send (n)" turns the draft into a readable text message (copy / share).
//    deliverChanges() is the one small function that delivers it (update 9 will
//    replace it).
//  * The owner opens "Import", pastes the message, checks the preview and applies
//    it. Import is strict: a message can only change the sender's own shelf and
//    own statuses. The applied changes are normal pending edits; the owner saves.
//  * When the owner has published the changes, the friend's draft cleans itself
//    at the next page load (entries equal to the published data are dropped).
//
// Needs from my-tags.js: TAG_GROUPS, PEOPLE, myTagData, applyMyTags, labelForTag, renderMyTagsRows,
//                        entryStatusOf, buildPersonDot, normalizePeople, normalizeEntry, makePersonKey,
//                        nextPersonColor, PERSON_PALETTE, PEOPLE_MAX, personByKey,
//                        MYTAGS_REPO, MYTAGS_FILE, MYTAGS_TOKEN_KEY, onMyTagsLoaded
// Needs from app-sqlite.js: allGames, filteredGames, onFilterChange
// =====================================================================

const editState = {
  on: false,
  selected: new Set(),   // game ids (strings) currently selected
  pending: new Set(),    // game ids changed but not saved yet
  saving: false
};

// ---------- token ----------

function getEditToken() {
  try { return localStorage.getItem(MYTAGS_TOKEN_KEY) || ''; } catch (e) { return ''; }
}
function setEditToken(value) {
  try {
    if (value) localStorage.setItem(MYTAGS_TOKEN_KEY, value);
    else localStorage.removeItem(MYTAGS_TOKEN_KEY);
  } catch (e) { /* ignore */ }
}

// ---------- small helpers ----------

function editEl(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

function gameById(id) {
  return allGames.find(g => String(g.id) === String(id));
}

let editToastTimer = null;
function editToast(message, isError = false) {
  let t = document.getElementById('edit-toast');
  if (!t) {
    t = editEl('div', 'edit-toast');
    t.id = 'edit-toast';
    document.body.appendChild(t);
  }
  t.textContent = message;
  t.classList.toggle('edit-toast-error', isError);
  t.classList.add('show');
  clearTimeout(editToastTimer);
  editToastTimer = setTimeout(() => t.classList.remove('show'), isError ? 8000 : 3500);
}

// ---------- friends: identity ("Editing as") ----------
// This is an honor system, not real security: anybody can pick any name. The
// real protection is the strict import (the owner decides what is kept).

const EDIT_AS_KEY = 'meplay_edit_as';
const OWNER_KEY = 'pico';
let editAsMemory = '';   // used only when localStorage is not usable

// The stored person key; '' when nothing is stored or the person no longer exists
function getEditAs() {
  let v = '';
  try { v = localStorage.getItem(EDIT_AS_KEY) || ''; } catch (e) { v = editAsMemory; }
  return v && personByKey(v) ? v : '';
}
function setEditAs(key) {
  editAsMemory = key;
  try { localStorage.setItem(EDIT_AS_KEY, key); } catch (e) { /* ignore */ }
}
function isFriendEdit() {
  const me = getEditAs();
  return !!me && me !== OWNER_KEY;
}
// The body class lets CSS hide the owner-only buttons (also outside Edit mode)
function refreshIdentityClass() {
  document.body.classList.toggle('edit-as-friend', isFriendEdit());
}

function openIdentityModal(onChosen) {
  openModal(modal => {
    modal.appendChild(editEl('h2', 'edit-modal-title', 'Who are you?'));
    modal.appendChild(editEl('p', 'edit-modal-sub', 'Pick your name. You can only tag your own shelf and your own statuses.'));
    const list = editEl('div', 'edit-who-list');
    PEOPLE.forEach(p => {
      const b = editEl('button', 'edit-who-btn');
      b.type = 'button';
      if (p.key === getEditAs()) b.classList.add('current');
      b.append(buildPersonDot(p), editEl('span', '', p.name));
      b.addEventListener('click', () => chooseIdentity(p.key, onChosen));
      list.appendChild(b);
    });
    modal.appendChild(list);
    const actions = editEl('div', 'edit-modal-actions');
    const cancel = editEl('button', 'edit-btn', 'Cancel');
    cancel.type = 'button';
    cancel.addEventListener('click', closeModal);
    actions.appendChild(cancel);
    modal.appendChild(actions);
  });
}

function chooseIdentity(key, onChosen) {
  const current = getEditAs();
  if (!current) {                       // first time: store it and go on
    setEditAs(key);
    closeModal();
    refreshIdentityClass();
    setupFriendDraft();
    if (onChosen) onChosen();
    return;
  }
  if (key === current) { closeModal(); return; }
  if (editState.pending.size > 0) { editToast('Save your changes first', true); return; }
  setEditAs(key);
  closeModal();
  location.reload();                    // the draft overlay is built at load time
}

// ---------- friends: the local draft ----------
// A friend's changes are applied in memory (so the whole page shows them) and
// written ONLY to localStorage, as "meplay_draft_<person>". They are never sent
// anywhere by the page. The draft holds the COMPLETE own state (shelf yes/no
// and own statuses) of every game that differs from the published data.

const DRAFT_KEY_PREFIX = 'meplay_draft_';
const DRAFT_MAX_CHARS = 2000000;
// op word <-> status key (the order is also the order of the ops in a message)
const STATUS_OPS = { wanted: 'interested', known: 'learned', played: 'played', revisit: 'replay' };
const STATUS_KEYS = ['interested', 'learned', 'played', 'replay'];
const STATUS_OP_OF = { interested: 'wanted', learned: 'known', played: 'played', replay: 'revisit' };

let publishedTagData = {};   // deep copy of the loaded data, before any draft is applied
let friendDraft = {};        // { gameId: { shelf: bool, status: [keys] } } of the current friend

function deepCopy(x) { return JSON.parse(JSON.stringify(x)); }

// P's own state on one game entry: { shelf, status } (status in a fixed order)
function friendFlags(entry, P) {
  const e = entry && typeof entry === 'object' ? entry : {};
  const have = entryStatusOf(e, P);
  return {
    shelf: Array.isArray(e.type) && e.type.includes(P),
    status: STATUS_KEYS.filter(k => have.includes(k))
  };
}
function sameFlags(a, b) {
  return a.shelf === b.shelf && a.status.join(',') === b.status.join(',');
}

// The draft entry of one game: null when it equals the published data
function draftEntryFor(current, base, P) {
  const c = friendFlags(current, P);
  return sameFlags(c, friendFlags(base, P)) ? null : c;
}

// New draft with the given games recomputed from the data in memory
function recomputeDraft(draft, data, base, P, ids) {
  const out = Object.assign({}, draft);
  ids.forEach(id => {
    const d = draftEntryFor(data[id], base[id], P);
    if (d) out[id] = d; else delete out[id];
  });
  return out;
}

// Reads a stored draft; anything unusable is dropped. Never throws.
function sanitizeDraft(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  Object.keys(raw).forEach(id => {
    const d = raw[id];
    if (!/^\d+$/.test(id) || !d || typeof d !== 'object' || typeof d.shelf !== 'boolean' || !Array.isArray(d.status)) return;
    out[id] = { shelf: d.shelf, status: STATUS_KEYS.filter(k => d.status.includes(k)) };
  });
  return out;
}

// Drops entries that equal the published data (the owner imported them) and,
// when exists() is given, entries of games that are not on the site any more
function pruneDraft(draft, base, P, exists) {
  const out = {};
  Object.keys(draft).forEach(id => {
    if (exists && !exists(id)) return;
    if (sameFlags(draft[id], friendFlags(base[id], P))) return;
    out[id] = draft[id];
  });
  return out;
}

// Puts the draft on top of data. Touches only P's own shelf and P's own status.
// Returns the ids that really changed.
function overlayDraft(data, draft, P) {
  const touched = [];
  Object.keys(draft).forEach(id => {
    const d = draft[id];
    const before = JSON.stringify(data[id] || null);
    const entry = Object.assign({}, data[id] || {});
    const type = Array.isArray(entry.type) ? entry.type.slice() : [];
    const at = type.indexOf(P);
    if (d.shelf && at < 0) type.push(P);
    if (!d.shelf && at >= 0) type.splice(at, 1);
    entry.type = type;
    const status = entry.status && typeof entry.status === 'object' && !Array.isArray(entry.status)
      ? Object.assign({}, entry.status) : {};
    const unknown = entryStatusOf(entry, P).filter(k => !STATUS_KEYS.includes(k));   // never lose what we do not understand
    status[P] = unknown.concat(d.status);
    entry.status = status;
    const clean = cleanEntry(entry);
    if (clean) data[id] = clean; else delete data[id];
    if (JSON.stringify(data[id] || null) !== before) touched.push(id);
  });
  return touched;
}

function draftStorageKey(P) { return DRAFT_KEY_PREFIX + P; }

function loadDraft(P) {
  try {
    const raw = localStorage.getItem(draftStorageKey(P));
    if (!raw || raw.length > DRAFT_MAX_CHARS) return {};
    return sanitizeDraft(JSON.parse(raw));
  } catch (e) { return {}; }
}
function saveDraft(P, draft) {
  try {
    if (Object.keys(draft).length) localStorage.setItem(draftStorageKey(P), JSON.stringify(draft));
    else localStorage.removeItem(draftStorageKey(P));
  } catch (e) { /* ignore */ }
}

// Builds the draft overlay for the stored identity (does nothing for the owner).
// Runs when the tags are loaded, i.e. BEFORE the games receive their tags.
function setupFriendDraft() {
  friendDraft = {};
  const P = getEditAs();
  if (!P || P === OWNER_KEY) return;
  const pruned = pruneDraft(loadDraft(P), publishedTagData, P);
  const touched = overlayDraft(myTagData, pruned, P);
  friendDraft = pruned;
  saveDraft(P, pruned);                       // writes the self-cleaned draft back
  touched.forEach(id => { const g = gameById(id); if (g) applyMyTags(g); });   // no-op while the games are not loaded yet
}

// Draft entries of games that are not on the site (any more) are dropped.
// Only possible once the games are loaded, so this runs when Edit mode starts.
function settleFriendDraft() {
  const P = getEditAs();
  if (!P || P === OWNER_KEY || !allGames.length) return;
  const missing = Object.keys(friendDraft).filter(id => !gameById(id));
  if (!missing.length) return;
  missing.forEach(id => {
    if (publishedTagData[id]) myTagData[id] = deepCopy(publishedTagData[id]); else delete myTagData[id];
  });
  friendDraft = pruneDraft(friendDraft, publishedTagData, P, id => !!gameById(id));
  saveDraft(P, friendDraft);
}

// The single changes of a draft versus the published data:
// [{ id, ops: ['+shelf', '-known', ...], name }], sorted by game id
function draftToItems(draft, base, P, nameOf, exists) {
  const items = [];
  Object.keys(draft).forEach(id => {
    if (exists && !exists(id)) return;
    const d = draft[id];
    const b = friendFlags(base[id], P);
    const ops = [];
    if (d.shelf !== b.shelf) ops.push((d.shelf ? '+' : '-') + 'shelf');
    STATUS_KEYS.forEach(k => {
      const now = d.status.includes(k);
      if (now !== b.status.includes(k)) ops.push((now ? '+' : '-') + STATUS_OP_OF[k]);
    });
    if (ops.length) items.push({ id, ops, name: nameOf ? nameOf(id) : '' });
  });
  return items.sort((a, b) => Number(a.id) - Number(b.id));
}
function countOps(items) {
  return items.reduce((n, it) => n + it.ops.length, 0);
}

function currentDraftItems() {
  const P = getEditAs();
  if (!P || P === OWNER_KEY) return [];
  const loaded = allGames.length > 0;
  return draftToItems(friendDraft, publishedTagData, P,
    id => { const g = gameById(id); return g ? g.name : `Game ${id}`; },
    loaded ? id => !!gameById(id) : null);
}

// What a friend may change: his own shelf and his own four statuses. Nothing else.
function filterFriendChanges(changes, P) {
  return changes.filter(c => c && (
    (c.gid === 'type' && c.key === P) ||
    (c.gid === 'status' && c.person === P && STATUS_KEYS.includes(c.key))
  ));
}

// ---------- friends: the message (pure functions, no DOM) ----------

const SYNC_HEADER = 'MEPLAY-SYNC v1';
const SYNC_PART_LIMIT = 3500;     // Telegram allows 4096; this keeps a safe distance
const SYNC_NAME_MAX = 60;
const SYNC_MAX_LINES = 5000;
const SYNC_MAX_CHARS = 500000;

// One line, no line breaks, cut to max characters (emoji count as one)
function cleanOneLine(s, max) {
  return Array.from(String(s == null ? '' : s).replace(/\s+/g, ' ').trim()).slice(0, max).join('');
}

function syncStamp(d) {
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

// items: [{ id, ops, name }]. Returns the message parts (strings); each part is a
// complete valid message on its own.
function buildSyncMessages(from, name, sent, items, limit) {
  limit = limit || SYNC_PART_LIMIT;
  const lines = items.slice()
    .sort((a, b) => Number(a.id) - Number(b.id))
    .map(it => `#${it.id} ${it.ops.join(' ')} | ${cleanOneLine(it.name, SYNC_NAME_MAX)}`);
  const head = (part, total, count) => [
    SYNC_HEADER, `from: ${from}`, `name: ${cleanOneLine(name, SYNC_NAME_MAX)}`,
    `sent: ${sent}`, `part: ${part}/${total}`, `count: ${count}`
  ];
  const reserve = head(9999, 9999, 9999).join('\n').length + 1;   // room for the longest header
  const groups = [];
  let cur = [];
  let size = reserve;
  lines.forEach(line => {
    if (cur.length && size + line.length + 1 > limit) { groups.push(cur); cur = []; size = reserve; }
    cur.push(line);
    size += line.length + 1;
  });
  if (cur.length) groups.push(cur);
  return groups.map((g, i) => head(i + 1, groups.length, g.length).concat(g).join('\n'));
}

// The ONE place that "delivers" the changes. Today it only returns the text
// parts (copy / share by hand). Update 9 replaces this with a real sender.
function deliverChanges(personKey, items) {
  return buildSyncMessages(personKey, personName(personKey), syncStamp(new Date()), items);
}

// Reads pasted text. Tolerant, never throws.
// Returns { error, messages: [{ version, from, name, sent, part, count, lines, ignoredLines, warnings }], ignoredLines }
// line = { id, name, ops: [{ raw, kind: 'flag'|'rating'|'bad', add, flag }] }   (flag: 'shelf' or a status key)
function parseSyncText(text) {
  const out = { error: '', messages: [], ignoredLines: 0 };
  const raw = String(text == null ? '' : text);
  if (!raw.trim()) { out.error = 'Paste a message first.'; return out; }
  if (raw.length > SYNC_MAX_CHARS) { out.error = 'The text is too long (more than 500 000 characters). Import it in smaller pieces.'; return out; }
  const rows = raw.split(/\r\n|\r|\n/);
  if (rows.length > SYNC_MAX_LINES) { out.error = 'The text has too many lines (more than 5000). Import it in smaller pieces.'; return out; }

  let cur = null;
  rows.forEach(row => {
    const t = row.trim();
    if (!t) return;
    if (/^meplay-sync\b/i.test(t)) {
      cur = { version: t, from: '', name: '', sent: '', part: '', count: null, lines: [], ignoredLines: 0, warnings: [] };
      out.messages.push(cur);
      return;
    }
    const ignore = () => { if (cur) cur.ignoredLines++; out.ignoredLines++; };
    if (!cur) { ignore(); return; }
    if (t[0] === '#') {
      const m = /^#(\d+)(?:\s+(.*))?$/.exec(t);
      if (!m) { ignore(); return; }                      // id is not digits
      const rest = ' ' + (m[2] || '');
      let opsText = rest;
      let name = '';
      const cut = rest.indexOf(' | ');
      if (cut >= 0) { opsText = rest.slice(0, cut); name = rest.slice(cut + 3); }
      else opsText = rest.replace(/\s*\|\s*$/, '');
      const ops = opsText.split(/\s+/).filter(Boolean).map(parseSyncOp);
      cur.lines.push({ id: m[1].replace(/^0+(?=\d)/, ''), name: name.trim(), ops });
      return;
    }
    const h = /^(from|name|sent|part|count)\s*:\s*(.*)$/i.exec(t);
    if (h && cur.lines.length === 0) {
      const key = h[1].toLowerCase();
      if (key === 'count') { const n = Number(h[2]); cur.count = /^\d+$/.test(h[2].trim()) ? n : null; }
      else cur[key] = h[2].trim();
      return;
    }
    ignore();
  });

  out.messages.forEach(msg => {
    if (msg.count !== null && msg.count !== msg.lines.length) {
      msg.warnings.push(`The message looks cut off (it says ${msg.count} games, ${msg.lines.length} found).`);
    }
  });
  if (!out.messages.length) out.error = 'No message found. It must start with the line "MEPLAY-SYNC v1".';
  return out;
}

function parseSyncOp(tok) {
  const lower = tok.toLowerCase();
  const m = /^([+-])(shelf|wanted|known|played|revisit)$/.exec(lower);
  if (m) {
    const word = m[2];
    return { raw: lower, kind: 'flag', add: m[1] === '+', flag: word === 'shelf' ? 'shelf' : STATUS_OPS[word] };
  }
  if (/^★(10|[1-9]|-)$/.test(tok)) return { raw: tok, kind: 'rating' };
  return { raw: tok, kind: 'bad' };
}

function normalizeNameForCompare(s) {
  return cleanOneLine(s, SYNC_NAME_MAX).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
}
function namesDiffer(siteName, msgName) {
  const a = normalizeNameForCompare(siteName);
  const b = normalizeNameForCompare(msgName);
  if (!b || !a) return false;
  return !(a.includes(b) || b.includes(a));
}

// Turns the parsed text into a plan: what would change, what is already so, what
// is ignored. STRICT: the only things that can ever be applied are the sender's
// own shelf and the sender's own four statuses, on games that exist on the site.
// ctx = { siteName(id) -> name or null, personKey(from) -> key or '' }
function planImport(parsed, data, ctx) {
  const plan = { messages: [], apply: [], stats: { messages: 0, senders: 0, games: 0, changes: 0, already: 0, ignored: parsed.ignoredLines || 0 } };
  const sim = {};            // 'person|id' -> { shelf, status } while the lines are walked in order
  const orig = {};
  const senders = new Set();
  const gamesTouched = new Set();

  parsed.messages.forEach(msg => {
    const block = { from: msg.from, name: msg.name, part: msg.part, person: '', rejected: '', warnings: msg.warnings.slice(), ignoredLines: msg.ignoredLines, rows: [] };
    plan.messages.push(block);
    plan.stats.messages++;
    if (!/^meplay-sync\s+v1$/i.test(msg.version.trim())) {
      block.rejected = 'Unknown message version. Only "MEPLAY-SYNC v1" can be read.';
    } else if (!msg.from) {
      block.rejected = 'The sender ("from") is missing.';
    } else {
      block.person = ctx.personKey(msg.from);
      if (!block.person) block.rejected = `Unknown sender "${cleanOneLine(msg.from, 40)}".`;
    }
    if (block.rejected) { plan.stats.ignored += msg.lines.length || 1; return; }

    const P = block.person;
    senders.add(P);
    msg.lines.forEach(line => {
      const siteName = ctx.siteName(line.id);
      if (siteName === null || siteName === undefined) {
        block.rows.push({ id: line.id, siteName: '', msgName: line.name, skipped: 'Game not found on this site - skipped.', chips: [] });
        plan.stats.ignored++;
        return;
      }
      const sk = P + '|' + line.id;
      if (!sim[sk]) {
        orig[sk] = friendFlags(data[line.id], P);
        sim[sk] = { shelf: orig[sk].shelf, status: orig[sk].status.slice() };
      }
      const st = sim[sk];
      const row = { id: line.id, siteName, msgName: line.name, differs: namesDiffer(siteName, line.name), skipped: '', chips: [] };
      line.ops.forEach(op => {
        if (op.kind === 'rating') {
          row.chips.push({ text: op.raw, state: 'ignored', reason: 'ratings are not applied yet' });
          plan.stats.ignored++;
        } else if (op.kind === 'bad') {
          row.chips.push({ text: cleanOneLine(op.raw, 40), state: 'ignored', reason: 'not allowed' });
          plan.stats.ignored++;
        } else {
          let now;
          if (op.flag === 'shelf') now = st.shelf;
          else now = st.status.includes(op.flag);
          if (now === op.add) {
            row.chips.push({ text: op.raw, state: 'already', reason: '' });
            plan.stats.already++;
          } else {
            row.chips.push({ text: op.raw, state: 'new', reason: '' });
            if (op.flag === 'shelf') st.shelf = op.add;
            else st.status = op.add ? st.status.concat(op.flag) : st.status.filter(k => k !== op.flag);   // a later line wins
          }
        }
      });
      block.rows.push(row);
    });
  });

  // Net result per sender and game (later lines already won in the walk above)
  Object.keys(sim).forEach(sk => {
    const cut = sk.indexOf('|');
    const P = sk.slice(0, cut);
    const id = sk.slice(cut + 1);
    const o = orig[sk];
    const n = sim[sk];
    const changes = [];
    if (o.shelf !== n.shelf) changes.push({ gid: 'type', key: P, add: n.shelf });
    STATUS_KEYS.forEach(k => {
      const was = o.status.includes(k);
      const is = n.status.includes(k);
      if (was !== is) changes.push({ gid: 'status', person: P, key: k, add: is });
    });
    if (changes.length) {
      plan.apply.push({ id, person: P, changes });
      plan.stats.changes += changes.length;
      gamesTouched.add(id);
    }
  });
  plan.stats.senders = senders.size;
  plan.stats.games = gamesTouched.size;
  return plan;
}

// ---------- friends: toolbar helpers, Send window ----------

function friendDraftCount() {
  return countOps(currentDraftItems());
}

function copyText(text) {
  const fallback = () => {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
    ta.remove();
    return ok;
  };
  const done = ok => editToast(ok ? 'Copied ✓' : 'Copy did not work - select the text and copy it by hand', !ok);
  if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    return navigator.clipboard.writeText(text).then(() => done(true), () => done(fallback()));
  }
  done(fallback());
  return Promise.resolve();
}

function shareText(text) {
  if (!navigator.share) return Promise.resolve();
  return Promise.resolve(navigator.share({ text })).catch(() => { /* cancelled */ });
}

function openSendModal() {
  const P = getEditAs();
  if (!P || P === OWNER_KEY) return;
  const items = currentDraftItems();
  openModal(modal => {
    modal.classList.add('edit-modal-wide');
    modal.appendChild(editEl('h2', 'edit-modal-title', 'Send your changes'));
    const n = countOps(items);
    modal.appendChild(editEl('p', 'edit-modal-sub', `${n} change${n === 1 ? '' : 's'} in ${items.length} game${items.length === 1 ? '' : 's'}`));
    modal.appendChild(editEl('p', 'edit-note', 'Your changes stay on this device until Pico adds them.'));
    const parts = n ? deliverChanges(P, items) : [];
    if (!parts.length) modal.appendChild(editEl('p', 'edit-modal-sub', 'Nothing to send.'));
    if (parts.length > 1) modal.appendChild(editEl('p', 'edit-modal-sub', `The message is long, so it comes in ${parts.length} parts. Send every part to Pico.`));
    parts.forEach((text, i) => {
      const box = editEl('div', 'edit-sync-part');
      const bar = editEl('div', 'edit-sync-bar');
      bar.appendChild(editEl('strong', '', parts.length > 1 ? `Part ${i + 1} of ${parts.length}` : 'Message'));
      const copy = editEl('button', 'edit-btn', 'Copy');
      copy.type = 'button';
      copy.addEventListener('click', () => copyText(text));
      bar.appendChild(copy);
      if (navigator.share) {
        const share = editEl('button', 'edit-btn', 'Share');
        share.type = 'button';
        share.addEventListener('click', () => shareText(text));
        bar.appendChild(share);
      }
      box.appendChild(bar);
      box.appendChild(editEl('pre', 'edit-sync-text', text));   // names are free text: textContent only
      modal.appendChild(box);
    });
    const actions = editEl('div', 'edit-modal-actions');
    const close = editEl('button', 'edit-btn', 'Close');
    close.type = 'button';
    close.addEventListener('click', closeModal);
    actions.appendChild(close);
    modal.appendChild(actions);
  });
}

function discardDraft() {
  const P = getEditAs();
  if (!P || P === OWNER_KEY || !Object.keys(friendDraft).length) return;
  if (!confirm('Discard all your changes on this device? This cannot be undone.')) return;
  saveDraft(P, {});
  friendDraft = {};
  location.reload();   // the page then shows the published data again
}

// ---------- owner: Import window ----------

function renderImportPreview(box, plan) {
  box.textContent = '';
  const s = plan.stats;
  const bits = [`${s.messages} message${s.messages === 1 ? '' : 's'}`, `${s.senders} sender${s.senders === 1 ? '' : 's'}`,
    `${s.games} game${s.games === 1 ? '' : 's'} to change`, `${s.changes} change${s.changes === 1 ? '' : 's'} will be applied`,
    `${s.already} already so`, `${s.ignored} ignored`];
  box.appendChild(editEl('p', 'edit-import-summary', bits.join(' · ')));

  const list = editEl('div', 'edit-import-list');
  plan.messages.forEach(block => {
    const head = editEl('div', 'edit-import-head');
    const person = block.person ? personByKey(block.person) : null;
    if (person) head.appendChild(buildPersonDot(person));
    head.appendChild(editEl('strong', '', person ? person.name : (block.from ? cleanOneLine(block.from, 40) : 'Unknown sender')));
    if (block.part) head.appendChild(editEl('span', 'edit-import-part', `part ${cleanOneLine(block.part, 12)}`));
    list.appendChild(head);
    if (block.rejected) list.appendChild(editEl('div', 'edit-import-bad', `Rejected: ${block.rejected}`));
    block.warnings.forEach(w => list.appendChild(editEl('div', 'edit-import-warn', w)));
    if (block.ignoredLines) list.appendChild(editEl('div', 'edit-import-note', `${block.ignoredLines} line${block.ignoredLines === 1 ? '' : 's'} ignored`));
    block.rows.forEach(row => {
      const r = editEl('div', 'edit-import-row');
      r.appendChild(editEl('span', 'edit-import-game', row.skipped ? `#${row.id} ${cleanOneLine(row.msgName, SYNC_NAME_MAX)}` : row.siteName));
      if (row.differs) r.appendChild(editEl('span', 'edit-import-warn-small', 'name differs'));
      if (row.skipped) r.appendChild(editEl('span', 'edit-import-bad-small', row.skipped));
      row.chips.forEach(c => {
        const chip = editEl('span', `edit-chip edit-chip-${c.state}`, c.state === 'already' ? `${c.text} (already)` : c.text);
        if (c.reason) chip.title = c.reason;
        r.appendChild(chip);
        if (c.reason) r.appendChild(editEl('span', 'edit-import-bad-small', c.reason));
      });
      list.appendChild(r);
    });
  });
  box.appendChild(list);
}

function openImportModal() {
  if (isFriendEdit()) return;
  openModal(modal => {
    modal.classList.add('edit-modal-wide');
    modal.appendChild(editEl('h2', 'edit-modal-title', 'Import'));
    modal.appendChild(editEl('p', 'edit-modal-sub', 'Paste the message(s) from your friend'));
    const ta = document.createElement('textarea');
    ta.className = 'edit-import-text';
    ta.id = 'edit-import-text';
    ta.placeholder = 'MEPLAY-SYNC v1 ...';
    ta.rows = 6;
    modal.appendChild(ta);
    const preview = editEl('div', 'edit-import-preview');
    modal.appendChild(preview);

    let plan = null;
    const actions = editEl('div', 'edit-modal-actions');
    const cancel = editEl('button', 'edit-btn', 'Cancel');
    cancel.type = 'button';
    cancel.addEventListener('click', closeModal);
    const check = editEl('button', 'edit-btn', 'Check');
    check.type = 'button';
    check.id = 'edit-import-check';
    const apply = editEl('button', 'edit-btn edit-btn-primary', 'Apply');
    apply.type = 'button';
    apply.id = 'edit-import-apply';
    apply.disabled = true;

    ta.addEventListener('input', () => { plan = null; apply.disabled = true; preview.textContent = ''; });   // no stale preview
    check.addEventListener('click', () => {
      const parsed = parseSyncText(ta.value);
      preview.textContent = '';
      plan = null;
      apply.disabled = true;
      if (parsed.error) { preview.appendChild(editEl('div', 'edit-import-bad', parsed.error)); return; }
      const names = new Map(allGames.map(g => [String(g.id), g.name]));
      plan = planImport(parsed, myTagData, {
        siteName: id => (names.has(id) ? names.get(id) : null),
        personKey: from => {
          const f = String(from).trim().toLowerCase();
          const p = PEOPLE.find(x => x.key === f || x.key.toLowerCase() === f);
          return p ? p.key : '';
        }
      });
      renderImportPreview(preview, plan);
      apply.disabled = plan.apply.length === 0;
    });
    apply.addEventListener('click', () => {
      if (!plan || !plan.apply.length) return;
      applyImportPlan(plan);
      closeModal();
    });
    actions.append(cancel, check, apply);
    modal.appendChild(actions);
    ta.focus();
  });
}

// Runs the applicable changes as normal owner edits: they become pending edits
// and nothing is written to GitHub until the owner presses Save.
function applyImportPlan(plan) {
  if (isFriendEdit()) return 0;
  const byId = {};
  plan.apply.forEach(a => { (byId[a.id] = byId[a.id] || []).push(...a.changes); });
  const touched = [];
  Object.keys(byId).forEach(id => {
    applyChangesCore([id], byId[id]).forEach(t => { editState.pending.add(t); touched.push(t); });
  });
  afterTagChange(touched, touched.length);
  return touched.length;
}

// Runs once the tags are loaded (before the games get their tags): remember the
// published data, set the body class and put a friend's draft on top.
onMyTagsLoaded(() => {
  publishedTagData = deepCopy(myTagData);
  refreshIdentityClass();
  setupFriendDraft();
});

// ---------- cards ----------

// Called by renderGameCard() for every card.
// True when clicking a card must select it (Edit mode or Select mode)
function isSelecting() {
  return editState.on || (typeof isSelectModeOn === 'function' && isSelectModeOn());
}

// One hook for every change of the selection: refreshes both toolbars
function onSelectionChanged() {
  refreshToolbar();
  if (typeof refreshSelectToolbar === 'function') refreshSelectToolbar();
}

function selectAllFiltered() {
  filteredGames.forEach(g => editState.selected.add(String(g.id)));
  document.querySelectorAll('.game-card[data-game-id]').forEach(c => {
    c.classList.toggle('edit-selected', editState.selected.has(c.dataset.gameId));
  });
  onSelectionChanged();
}

function clearSelection() {
  editState.selected.clear();
  document.querySelectorAll('.game-card.edit-selected').forEach(c => c.classList.remove('edit-selected'));
  onSelectionChanged();
}

function decorateCardForEdit(fragment, game) {
  const card = fragment.querySelector('.game-card');
  const summary = card && card.querySelector('.game-summary');
  if (!card || !summary) return;

  const id = String(game.id);
  card.dataset.gameId = id;
  if (editState.selected.has(id)) card.classList.add('edit-selected');

  const check = editEl('span', 'edit-check', '✓');
  const tagBtn = editEl('button', 'edit-tag-btn', 'Tags');
  tagBtn.type = 'button';
  tagBtn.addEventListener('click', e => {
    e.preventDefault();
    e.stopPropagation();
    openTagModal([id]);
  });

  const overlay = editEl('div', 'edit-overlay');
  overlay.append(check, tagBtn);
  summary.appendChild(overlay);

  summary.addEventListener('click', e => {
    if (!isSelecting()) return;
    e.preventDefault();           // do not open the details card in edit / select mode
    toggleSelected(id);
  });
}

function refreshCardChips(id) {
  const body = document.querySelector(`.game-card[data-game-id="${CSS.escape(id)}"] .my-tags-body`);
  if (body) renderMyTagsRows(body, id);
}

function toggleSelected(id) {
  if (editState.selected.has(id)) editState.selected.delete(id);
  else editState.selected.add(id);
  const card = document.querySelector(`.game-card[data-game-id="${CSS.escape(id)}"]`);
  if (card) card.classList.toggle('edit-selected', editState.selected.has(id));
  onSelectionChanged();
}

// ---------- toolbar ----------

let editToolbar = null;

function buildToolbar() {
  editToolbar = editEl('div', 'edit-toolbar');
  editToolbar.id = 'edit-toolbar';

  const info = editEl('span', 'edit-info');
  info.id = 'edit-info';

  const selectAll = editEl('button', 'edit-btn', 'Select all filtered');
  selectAll.id = 'edit-select-all';
  selectAll.type = 'button';
  selectAll.addEventListener('click', selectAllFiltered);

  const clearSel = editEl('button', 'edit-btn', 'Clear selection');
  clearSel.id = 'edit-clear-sel';
  clearSel.type = 'button';
  clearSel.addEventListener('click', clearSelection);

  const tagSel = editEl('button', 'edit-btn edit-btn-primary', 'Tag selected…');
  tagSel.id = 'edit-tag-selected';
  tagSel.type = 'button';
  tagSel.addEventListener('click', () => openTagModal([...editState.selected]));

  const save = editEl('button', 'edit-btn edit-btn-save', 'Save');
  save.id = 'edit-save';
  save.type = 'button';
  save.addEventListener('click', saveTags);

  const token = editEl('button', 'edit-btn edit-btn-ghost', 'Token');
  token.id = 'edit-token';
  token.type = 'button';
  token.addEventListener('click', () => openTokenModal());

  const asBtn = editEl('button', 'edit-btn edit-btn-ghost', 'As');
  asBtn.id = 'edit-as';
  asBtn.type = 'button';
  asBtn.title = 'Who is editing';
  asBtn.addEventListener('click', () => openIdentityModal());

  const send = editEl('button', 'edit-btn edit-btn-save', 'Send');
  send.id = 'edit-send';
  send.type = 'button';
  send.addEventListener('click', openSendModal);

  const discard = editEl('button', 'edit-btn edit-btn-ghost', 'Discard draft');
  discard.id = 'edit-discard';
  discard.type = 'button';
  discard.addEventListener('click', discardDraft);

  const importBtn = editEl('button', 'edit-btn edit-btn-ghost', 'Import');
  importBtn.id = 'edit-import';
  importBtn.type = 'button';
  importBtn.title = 'Paste a message from a friend';
  importBtn.addEventListener('click', openImportModal);

  const friends = editEl('button', 'edit-btn edit-btn-ghost', 'Friends');
  friends.id = 'edit-friends';
  friends.type = 'button';
  friends.title = 'Add a friend, rename people, change their colors';
  friends.addEventListener('click', () => openFriendsModal());

  editToolbar.append(info, selectAll, clearSel, tagSel, asBtn, save, send, discard, importBtn, friends, token);
  document.body.appendChild(editToolbar);
}

function refreshToolbar() {
  if (!editToolbar) return;
  const n = editState.selected.size;
  const p = editState.pending.size;
  document.getElementById('edit-info').textContent = `${n} selected`;
  document.getElementById('edit-tag-selected').disabled = n === 0;
  document.getElementById('edit-clear-sel').disabled = n === 0;
  const save = document.getElementById('edit-save');
  save.disabled = p === 0 || editState.saving;
  save.textContent = editState.saving ? 'Saving…' : (p ? `Save (${p})` : 'Save');

  // who is editing, and the friend-only / owner-only buttons
  const me = getEditAs();
  const friend = isFriendEdit();
  const asBtn = document.getElementById('edit-as');
  asBtn.textContent = '';
  const person = me ? personByKey(me) : null;
  if (person) asBtn.appendChild(buildPersonDot(person));
  asBtn.appendChild(editEl('span', '', `As: ${person ? person.name : '?'}`));
  const count = friend ? friendDraftCount() : 0;
  const send = document.getElementById('edit-send');
  send.hidden = !friend;
  send.disabled = count === 0;
  send.textContent = `Send (${count})`;
  const discard = document.getElementById('edit-discard');
  discard.hidden = !friend;
  discard.disabled = !Object.keys(friendDraft).length;
  document.getElementById('edit-import').hidden = friend;
  // the owner-only buttons are also hidden by CSS (body.edit-as-friend)
  ['edit-save', 'edit-token', 'edit-friends'].forEach(id => { document.getElementById(id).hidden = friend; });
}

// ---------- modal helpers ----------

function openModal(contentBuilder) {
  closeModal();
  const backdrop = editEl('div', 'edit-modal-backdrop');
  backdrop.id = 'edit-modal-backdrop';
  const modal = editEl('div', 'edit-modal');
  backdrop.appendChild(modal);
  backdrop.addEventListener('mousedown', e => { if (e.target === backdrop) closeModal(); });
  document.body.appendChild(backdrop);
  contentBuilder(modal);
}

function closeModal() {
  const m = document.getElementById('edit-modal-backdrop');
  if (m) m.remove();
}

document.addEventListener('keydown', e => {
  if (e.key === 'Escape') closeModal();
});

// ---------- tag modal ----------

// The person shown in "Status for:" is remembered between sessions
const STATUS_PERSON_PREF = 'meplay_status_person';

function getStatusPerson() {
  try {
    const v = localStorage.getItem(STATUS_PERSON_PREF);
    if (v && personByKey(v)) return v;
  } catch (e) { /* ignore */ }
  return 'pico';
}
function setStatusPerson(key) {
  try { localStorage.setItem(STATUS_PERSON_PREF, key); } catch (e) { /* ignore */ }
}

// The Status part of the tag modal: a person select and the four status boxes
// of that person. staging = { personKey: { statusKey: true|false } } keeps what
// was changed, so switching people does not lose it. A box that was not touched
// stays untouched (a mixed box stays mixed).
function buildStatusSection(modal, ids, group, staging, fixedPerson) {
  const n = ids.length;
  const options = [];
  group.sections.forEach(s => s.options.forEach(o => options.push(o)));

  const row = editEl('div', 'edit-status-for');
  const label = editEl('label', 'edit-status-for-label', 'Status for:');
  const select = document.createElement('select');
  select.className = 'edit-status-select';
  select.id = 'edit-status-person';
  label.htmlFor = select.id;
  PEOPLE.forEach(p => {
    const o = document.createElement('option');
    o.value = p.key;
    o.textContent = p.name;
    select.appendChild(o);
  });
  select.value = fixedPerson || getStatusPerson();
  if (fixedPerson) select.disabled = true;   // a friend always edits his own statuses
  row.append(label, select);
  modal.appendChild(row);

  const wrap = editEl('div', 'edit-options');
  modal.appendChild(wrap);

  function render() {
    const person = select.value;
    wrap.textContent = '';
    options.forEach(opt => {
      const staged = staging[person] && staging[person][opt.key];
      const have = ids.filter(id => entryStatusOf(myTagData[id], person).includes(opt.key)).length;
      const lbl = editEl('label', 'edit-option');
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      if (typeof staged === 'boolean') {
        cb.checked = staged;
      } else {
        cb.checked = have === n;
        cb.indeterminate = have > 0 && have < n;
      }
      cb.addEventListener('change', () => {
        (staging[person] = staging[person] || {})[opt.key] = cb.checked;
      });
      lbl.append(cb, editEl('span', '', opt.label));
      wrap.appendChild(lbl);
    });
  }
  select.addEventListener('change', () => {
    if (!fixedPerson) setStatusPerson(select.value);
    render();
  });
  render();
}

function openTagModal(ids) {
  if (!ids.length) return;
  const n = ids.length;
  const friendOf = isFriendEdit() ? getEditAs() : '';   // '' = owner

  openModal(modal => {
    const g1 = n === 1 ? gameById(ids[0]) : null;
    modal.appendChild(editEl('h2', 'edit-modal-title', n === 1 ? (g1 ? g1.name : `Game ${ids[0]}`) : `${n} games selected`));
    modal.appendChild(editEl('p', 'edit-modal-sub',
      n === 1 ? 'Tick the tags this game should have.'
              : 'Ticked = add to all. Unticked = remove from all. Dash = mixed, left untouched unless you change it.'));

    const boxes = [];
    const staging = {};
    TAG_GROUPS.forEach(group => {
      modal.appendChild(editEl('h3', 'edit-group-title', group.title));
      if (group.id === 'status') {
        buildStatusSection(modal, ids, group, staging, friendOf);
        return;
      }
      group.sections.forEach(section => {
        if (section.key && section.label) {
          modal.appendChild(editEl('div', 'edit-section-title', section.label.replace(/\s*\(any\)\s*$/i, '')));
        }
        const wrap = editEl('div', 'edit-options' + (section.key ? ' edit-indent' : ''));
        section.options.forEach(opt => {
          const have = ids.filter(id => ((myTagData[id] || {})[group.id] || []).includes(opt.key)).length;
          const label = editEl('label', 'edit-option');
          const cb = document.createElement('input');
          cb.type = 'checkbox';
          cb.checked = have === n;
          cb.indeterminate = have > 0 && have < n;
          if (friendOf && !(group.id === 'type' && opt.key === friendOf)) {
            cb.disabled = true;                      // read-only for a friend: same look, not editable
            label.classList.add('edit-option-disabled');
          }
          label.append(cb, editEl('span', '', opt.label));
          wrap.appendChild(label);
          boxes.push({ cb, gid: group.id, key: opt.key });
        });
        modal.appendChild(wrap);
      });
    });

    const actions = editEl('div', 'edit-modal-actions');
    const cancel = editEl('button', 'edit-btn', 'Cancel');
    cancel.type = 'button';
    cancel.addEventListener('click', closeModal);
    const apply = editEl('button', 'edit-btn edit-btn-primary', 'Apply');
    apply.type = 'button';
    apply.addEventListener('click', () => {
      const changes = boxes
        .filter(b => !b.cb.indeterminate && !b.cb.disabled)
        .map(b => ({ gid: b.gid, key: b.key, add: b.cb.checked }));
      Object.keys(staging).forEach(person => {
        Object.keys(staging[person]).forEach(key => {
          changes.push({ gid: 'status', person, key, add: staging[person][key] });
        });
      });
      applyTagChanges(ids, changes);
      closeModal();
    });
    actions.append(cancel, apply);
    modal.appendChild(actions);
  });
}

// Removes empty lists and an empty status object. The game's entry goes only
// when nothing is left (a "rating" or another key keeps it alive).
// Returns the entry, or null when nothing is left.
function cleanEntry(entry) {
  ['type', 'production'].forEach(g => {
    if (Array.isArray(entry[g]) && entry[g].length === 0) delete entry[g];
  });
  if (entry.status && typeof entry.status === 'object') {
    Object.keys(entry.status).forEach(p => {
      if (Array.isArray(entry.status[p]) && entry.status[p].length === 0) delete entry.status[p];
    });
    if (Object.keys(entry.status).length === 0) delete entry.status;
  }
  return Object.keys(entry).length === 0 ? null : entry;
}

// The work part: changes myTagData and the games in memory. No toolbar, no
// toast, no pending list. Returns the ids that really changed.
function applyChangesCore(ids, changes) {
  const touchedIds = [];
  ids.forEach(id => {
    const entry = Object.assign({}, myTagData[id] || {});
    if (entry.status && typeof entry.status === 'object' && !Array.isArray(entry.status)) {
      entry.status = Object.assign({}, entry.status);   // do not change the old object while working
    }
    let changed = false;
    changes.forEach(change => {
      const { gid, key, add } = change;
      if (gid === 'status') {
        if (!entry.status || typeof entry.status !== 'object' || Array.isArray(entry.status)) entry.status = {};
        const set = new Set(entryStatusOf(entry, change.person));
        const had = set.has(key);
        if (add && !had) { set.add(key); changed = true; }
        if (!add && had) { set.delete(key); changed = true; }
        entry.status[change.person] = [...set];
        return;
      }
      const set = new Set(Array.isArray(entry[gid]) ? entry[gid] : []);
      const had = set.has(key);
      if (add && !had) { set.add(key); changed = true; }
      if (!add && had) { set.delete(key); changed = true; }
      entry[gid] = [...set];
    });
    if (!changed) return;

    const clean = cleanEntry(entry);
    if (!clean) delete myTagData[id];
    else myTagData[id] = clean;

    const game = gameById(id);
    if (game) applyMyTags(game);
    touchedIds.push(id);
  });
  return touchedIds;
}

// Refresh after a change: toolbar, chips, filters, toast
function afterTagChange(ids, touched) {
  refreshToolbar();
  if (touched === 0) { editToast('No changes'); return; }

  // Re-run the current filters so lists and counters stay correct
  ids.forEach(refreshCardChips);
  if (typeof onFilterChange === 'function') onFilterChange(false);
  if (isFriendEdit()) editToast(`${touched} game${touched === 1 ? '' : 's'} changed - kept on this device, press Send to share them`);
  else editToast(`${touched} game${touched === 1 ? '' : 's'} changed - press Save to keep them`);
}

// changes: [{ gid: 'type' | 'production', key, add }  or  { gid: 'status', person, key, add }]
// A friend can only change his own shelf and his own statuses: everything else
// is dropped here, whatever the window offered. His changes go to the local
// draft, never to the pending (save) list.
function applyTagChanges(ids, changes) {
  const friend = isFriendEdit() ? getEditAs() : '';
  if (friend) changes = filterFriendChanges(changes, friend);
  const touchedIds = applyChangesCore(ids, changes);
  if (friend) {
    friendDraft = recomputeDraft(friendDraft, myTagData, publishedTagData, friend, touchedIds);
    saveDraft(friend, friendDraft);
  } else {
    touchedIds.forEach(id => editState.pending.add(id));
  }
  afterTagChange(ids, touchedIds.length);
}

// ---------- token modal ----------

function openTokenModal(afterSave) {
  openModal(modal => {
    modal.appendChild(editEl('h2', 'edit-modal-title', 'GitHub token'));
    const p = editEl('p', 'edit-modal-sub');
    p.append('Saving tags and the Update button need a token that can write to this repository only. ');
    const a = editEl('a', '', 'Create one here');
    a.href = 'https://github.com/settings/personal-access-tokens/new';
    a.target = '_blank';
    a.rel = 'noopener';
    p.append(a, '.');
    modal.appendChild(p);

    const steps = editEl('ol', 'edit-steps');
    [
      'Token name: anything (e.g. "Meplay tags"). Expiration: your choice.',
      `Repository access: "Only select repositories" → ${MYTAGS_REPO}.`,
      'Permissions → Repository permissions → Contents: "Read and write".',
      'Permissions → Repository permissions → Actions: "Read and write" (needed for the Update button).',
      'Generate token, copy it, paste it below.'
    ].forEach(t => steps.appendChild(editEl('li', '', t)));
    modal.appendChild(steps);

    const input = document.createElement('input');
    input.type = 'password';
    input.className = 'edit-token-input';
    input.placeholder = 'github_pat_...';
    input.autocomplete = 'off';
    input.value = getEditToken();
    modal.appendChild(input);

    const actions = editEl('div', 'edit-modal-actions');
    const remove = editEl('button', 'edit-btn edit-btn-ghost', 'Remove token');
    remove.type = 'button';
    remove.addEventListener('click', () => { setEditToken(''); closeModal(); editToast('Token removed'); });
    const cancel = editEl('button', 'edit-btn', 'Cancel');
    cancel.type = 'button';
    cancel.addEventListener('click', closeModal);
    const ok = editEl('button', 'edit-btn edit-btn-primary', 'Save token');
    ok.type = 'button';
    ok.addEventListener('click', () => {
      const v = input.value.trim();
      if (!v) { editToast('Paste a token first', true); return; }
      setEditToken(v);
      closeModal();
      editToast('Token saved in this browser');
      if (afterSave) afterSave();
    });
    actions.append(remove, cancel, ok);
    modal.appendChild(actions);
    input.focus();
  });
}

// ---------- GitHub API ----------

const GH_API = () => `https://api.github.com/repos/${MYTAGS_REPO}/contents/${MYTAGS_FILE}`;

function ghHeaders(token) {
  return {
    'Authorization': `Bearer ${token}`,
    'Accept': 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28'
  };
}

function b64ToUtf8(b64) {
  const bin = atob(b64.replace(/\s/g, ''));
  const bytes = Uint8Array.from(bin, c => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

function utf8ToB64(text) {
  const bytes = new TextEncoder().encode(text);
  let bin = '';
  bytes.forEach(b => { bin += String.fromCharCode(b); });
  return btoa(bin);
}

async function ghGetFile(token) {
  const res = await fetch(GH_API() + '?t=' + Date.now(), { headers: ghHeaders(token), cache: 'no-store' });
  if (res.status === 404) return { sha: undefined, data: { games: {} } };
  if (!res.ok) throw new GhError(res.status);
  const json = await res.json();
  return { sha: json.sha, data: JSON.parse(b64ToUtf8(json.content)) };
}

async function ghPutFile(token, text, sha, message) {
  const body = { message: message || 'Update game tags (edit mode)', content: utf8ToB64(text) };
  if (sha) body.sha = sha;
  const res = await fetch(GH_API(), {
    method: 'PUT',
    headers: Object.assign({ 'Content-Type': 'application/json' }, ghHeaders(token)),
    body: JSON.stringify(body)
  });
  if (!res.ok) throw new GhError(res.status);
  return res.json();
}

class GhError extends Error {
  constructor(status) { super('GitHub ' + status); this.status = status; }
}

// Layout: _help, people (one per line), games (one per line, sorted by id).
// Easy to read and to diff on GitHub. Unknown keys are written back unchanged.
function serializeTags(data) {
  const games = data.games || {};
  const byId = (a, b) => (Number(a) - Number(b)) || (a < b ? -1 : a > b ? 1 : 0);
  const ids = Object.keys(games).sort(byId);
  const people = Array.isArray(data.people) && data.people.length ? data.people : PEOPLE;
  const order = people.map(p => p.key);

  // fixed key order (type, production, status, then the others) so diffs stay small
  const ordered = entry => {
    const out = {};
    ['type', 'production'].forEach(k => {
      if (entry[k] !== undefined && !(Array.isArray(entry[k]) && entry[k].length === 0)) out[k] = entry[k];
    });
    const st = entry.status;
    if (st && typeof st === 'object' && !Array.isArray(st)) {
      const status = {};
      order.forEach(k => { if (k in st) status[k] = st[k]; });
      Object.keys(st).forEach(k => { if (!(k in status)) status[k] = st[k]; });
      if (Object.keys(status).length) out.status = status;
    } else if (st !== undefined) {
      out.status = st;
    }
    Object.keys(entry).forEach(k => { if (!(k in out) && !['type', 'production', 'status'].includes(k)) out[k] = entry[k]; });
    return out;
  };
  const gameLines = ids.map(id => `    ${JSON.stringify(id)}: ${JSON.stringify(ordered(games[id]))}`);
  const peopleLines = people.map(p => `    ${JSON.stringify(Object.assign({ key: p.key, name: p.name, color: p.color }, p))}`);
  const help = data._help || 'Each game id lists its tags. Edit mode and the Friends button update this file for you.';
  return `{\n  "_help": ${JSON.stringify(help)},\n  "people": [\n${peopleLines.join(',\n')}\n  ],\n  "games": {\n${gameLines.join(',\n')}\n  }\n}\n`;
}

function describeGhError(e) {
  if (e instanceof GhError) {
    if (e.status === 401) return 'GitHub rejected the token (expired or wrong). Open "Token" and paste a new one.';
    if (e.status === 403) return 'The token has no permission to write. It needs Contents: Read and write on this repo.';
    if (e.status === 404) return `Repository ${MYTAGS_REPO} not found for this token. Check the repository access of the token.`;
    if (e.status === 409 || e.status === 422) return 'The file changed on GitHub while saving. Press Save again.';
    return `GitHub error ${e.status}.`;
  }
  return 'Network problem. Check your connection and try again.';
}

// A file still in the old shape is written back in the new shape (same data)
function normalizeRemoteGames(data) {
  const games = data.games && typeof data.games === 'object' ? data.games : {};
  Object.keys(games).forEach(id => { games[id] = normalizeEntry(games[id]); });
  data.games = games;
}

async function saveTags() {
  if (editState.saving || editState.pending.size === 0) return;
  const token = getEditToken();
  if (!token) { openTokenModal(saveTags); return; }

  editState.saving = true;
  refreshToolbar();
  try {
    const ids = [...editState.pending];
    // Up to 2 tries: if someone changed the file meanwhile, re-read and re-apply
    for (let attempt = 0; attempt < 2; attempt++) {
      const { sha, data } = await ghGetFile(token);
      data.games = data.games || {};
      normalizeRemoteGames(data);
      // keep the people of the remote file (Friends saves them); only a file
      // without a usable list gets the people this page knows
      data.people = Array.isArray(data.people) && data.people.length ? normalizePeople(data.people) : PEOPLE;
      ids.forEach(id => {
        if (myTagData[id]) data.games[id] = myTagData[id];
        else delete data.games[id];
      });
      try {
        await ghPutFile(token, serializeTags(data), sha);
        break;
      } catch (e) {
        if (attempt === 0 && e instanceof GhError && (e.status === 409 || e.status === 422)) continue;
        throw e;
      }
    }
    editState.pending.clear();
    editToast('Saved ✓  (the public site updates in 1-2 minutes)');
  } catch (e) {
    editToast(describeGhError(e), true);
  } finally {
    editState.saving = false;
    refreshToolbar();
  }
}

// ---------- friends (people list) ----------

// Checks one name typed by the owner. Returns { name } or { error }.
function checkPersonName(raw) {
  const name = String(raw == null ? '' : raw).replace(/\s+/g, ' ').trim();
  if (!name) return { error: 'A name cannot be empty.' };
  if (/[\u0000-\u001f\u007f-\u009f]/.test(name)) return { error: 'A name cannot contain control characters.' };
  if (Array.from(name).length > PERSON_NAME_MAX) return { error: `A name can have at most ${PERSON_NAME_MAX} characters.` };
  return { name };
}

// rows: [{ key, name, color }] for the existing people (in order),
// extra: { name, color } for the "New friend" row (name may be empty = no new friend).
// Returns { people } or { error }. A new person gets a key from makePersonKey().
function validateFriends(rows, extra) {
  const people = [];
  const seen = new Set();
  const all = rows.slice();
  const addNew = extra && String(extra.name || '').trim() !== '';
  if (addNew) all.push({ key: null, name: extra.name, color: extra.color });
  if (all.length > PEOPLE_MAX) return { error: `The limit is ${PEOPLE_MAX} people. You cannot add more.` };

  for (const row of all) {
    const checked = checkPersonName(row.name);
    if (checked.error) return { error: checked.error };
    const lower = checked.name.toLowerCase();
    if (seen.has(lower)) return { error: `The name "${checked.name}" is used twice. Names must be different.` };
    seen.add(lower);
    people.push({ key: row.key, name: checked.name, color: row.color });
  }
  const keys = people.filter(p => p.key).map(p => p.key);
  people.forEach(p => {
    if (!p.key) {
      p.key = makePersonKey(p.name, keys);
      keys.push(p.key);
    }
  });
  return { people };
}

// Reads the remote file, replaces only "people", writes it back (one retry on 409/422)
async function savePeople(newPeople) {
  if (editState.saving) return false;
  const token = getEditToken();
  if (!token) { openTokenModal(() => savePeople(newPeople)); return false; }

  editState.saving = true;
  refreshToolbar();
  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      const { sha, data } = await ghGetFile(token);
      normalizeRemoteGames(data);
      data.people = newPeople;
      try {
        await ghPutFile(token, serializeTags(data), sha, 'Update people (friends)');
        break;
      } catch (e) {
        if (attempt === 0 && e instanceof GhError && (e.status === 409 || e.status === 422)) continue;
        throw e;
      }
    }
    closeModal();
    editToast('Saved. Reloading...');
    // the filters and menus are built once at start: a reload shows the new people
    setTimeout(() => location.reload(), 1000);
    return true;
  } catch (e) {
    editToast(describeGhError(e), true);
    return false;
  } finally {
    editState.saving = false;
    refreshToolbar();
  }
}

// One line of color buttons (the palette; the current color is marked).
// onPick(color) is called when one is chosen.
function buildSwatches(current, onPick) {
  const box = editEl('div', 'friend-swatches');
  box.setAttribute('role', 'group');
  box.setAttribute('aria-label', 'Color');
  const colors = PERSON_PALETTE.slice();
  if (current && !colors.some(c => c.toUpperCase() === String(current).toUpperCase())) colors.unshift(current);
  const buttons = colors.map(color => {
    const b = editEl('button', 'friend-swatch');
    b.type = 'button';
    b.style.background = color;
    b.dataset.color = color;
    b.setAttribute('aria-label', `Color ${color}`);
    b.addEventListener('click', () => {
      select(color);
      onPick(color);
    });
    box.appendChild(b);
    return b;
  });
  function select(color) {
    buttons.forEach(b => {
      const on = b.dataset.color.toUpperCase() === String(color).toUpperCase();
      b.classList.toggle('selected', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
  }
  select(current);
  return { el: box, select };
}

function openFriendsModal() {
  openModal(modal => {
    modal.classList.add('friends-modal');
    modal.appendChild(editEl('h2', 'edit-modal-title', 'Friends'));
    modal.appendChild(editEl('p', 'edit-modal-sub',
      'Rename people or change their colors. Nobody is deleted. Add a new friend at the bottom, then press Save.'));

    const list = editEl('div', 'friends-list');
    modal.appendChild(list);

    // one row: [dot] [name] [colors]. Names go in as values / text, never as HTML.
    function buildRow(state, dotPerson) {
      const row = editEl('div', 'friends-row');
      let dot = buildPersonDot(dotPerson);
      row.appendChild(dot);
      const input = document.createElement('input');
      input.type = 'text';
      input.className = 'friends-name';
      input.autocomplete = 'off';
      input.value = state.name;
      input.setAttribute('aria-label', state.key ? `Name of ${dotPerson.name}` : 'New friend name');
      if (!state.key) input.placeholder = 'New friend name';
      const redraw = () => {
        const next = buildPersonDot({ name: input.value.trim() || '?', color: state.color });
        dot.replaceWith(next);
        dot = next;
      };
      input.addEventListener('input', () => { state.name = input.value; redraw(); });
      const sw = buildSwatches(state.color, color => { state.color = color; redraw(); });
      row.append(input, sw.el);
      return row;
    }

    const rows = PEOPLE.map(p => ({ key: p.key, name: p.name, color: p.color }));
    rows.forEach(state => list.appendChild(buildRow(state, { name: state.name, color: state.color })));

    modal.appendChild(editEl('h3', 'edit-group-title', 'New friend'));
    const extra = { name: '', color: nextPersonColor(PEOPLE) };
    modal.appendChild(buildRow(extra, { name: '?', color: extra.color }));

    const error = editEl('p', 'friends-error');
    error.setAttribute('role', 'alert');
    error.hidden = true;
    modal.appendChild(error);

    const actions = editEl('div', 'edit-modal-actions');
    const cancel = editEl('button', 'edit-btn', 'Cancel');
    cancel.type = 'button';
    cancel.addEventListener('click', closeModal);
    const save = editEl('button', 'edit-btn edit-btn-primary', 'Save');
    save.type = 'button';
    save.addEventListener('click', async () => {
      const result = validateFriends(rows, extra);
      error.hidden = !result.error;
      error.textContent = result.error || '';
      if (result.error) return;
      if (editState.pending.size > 0) { editToast('Save your tag changes first', true); return; }
      save.disabled = true;
      await savePeople(result.people);
      save.disabled = false;
    });
    actions.append(cancel, save);
    modal.appendChild(actions);
  });
}

// ---------- on / off ----------

function setEditMode(on) {
  if (on && !getEditAs()) {                 // nobody picked a name yet: ask first, then go on
    openIdentityModal(() => setEditMode(true));
    return;
  }
  if (on) settleFriendDraft();
  if (on && typeof isSelectModeOn === 'function' && isSelectModeOn()) setSelectMode(false);   // only one mode at a time
  editState.on = on;
  document.body.classList.toggle('edit-mode', on);
  const btn = document.getElementById('edit-toggle');
  if (btn) {
    btn.classList.toggle('active', on);
    btn.textContent = on ? 'Done' : 'Edit';
  }
  if (!editToolbar) buildToolbar();
  editToolbar.classList.toggle('show', on);
  refreshToolbar();
}

// One box in the top bar that holds the buttons (Edit, Select, Update)
function getHeaderActions() {
  const header = document.querySelector('header.search');
  if (!header) return null;
  let box = document.getElementById('header-actions');
  if (!box) {
    box = editEl('div', 'header-actions');
    box.id = 'header-actions';
    header.appendChild(box);
  }
  return box;
}

function setupEditButton() {
  const box = getHeaderActions();
  if (!box || document.getElementById('edit-toggle')) return;
  const btn = editEl('button', 'edit-toggle', 'Edit');
  btn.id = 'edit-toggle';
  btn.type = 'button';
  btn.addEventListener('click', () => {
    if (editState.on && editState.pending.size &&
        !confirm('You have unsaved changes. Leave edit mode anyway? (they stay until you reload)')) return;
    setEditMode(!editState.on);
  });
  box.appendChild(btn);
}

// ---------- Update button (runs the GitHub Action that reads BGG) ----------

const WORKFLOW_FILE = 'index.yml';
const syncState = { busy: false, ready: false };

const GH_REPO_API = () => `https://api.github.com/repos/${MYTAGS_REPO}`;
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

function setSyncButton(text, opts = {}) {
  const btn = document.getElementById('sync-btn');
  if (!btn) return;
  btn.textContent = text;
  btn.disabled = !!opts.disabled;
  btn.classList.toggle('ready', !!opts.ready);
}

async function ghListRuns(token) {
  const res = await fetch(
    `${GH_REPO_API()}/actions/workflows/${WORKFLOW_FILE}/runs?per_page=5&t=${Date.now()}`,
    { headers: ghHeaders(token), cache: 'no-store' }
  );
  if (!res.ok) throw new GhError(res.status);
  const json = await res.json();
  return json.workflow_runs || [];
}

async function ghDefaultBranch(token) {
  try {
    const res = await fetch(GH_REPO_API(), { headers: ghHeaders(token), cache: 'no-store' });
    if (!res.ok) throw new GhError(res.status);
    const json = await res.json();
    return json.default_branch || 'master';
  } catch (e) {
    if (e instanceof GhError && (e.status === 401 || e.status === 403 || e.status === 404)) throw e;
    return 'master';
  }
}

async function ghDispatchWorkflow(token, branch) {
  const res = await fetch(`${GH_REPO_API()}/actions/workflows/${WORKFLOW_FILE}/dispatches`, {
    method: 'POST',
    headers: Object.assign({ 'Content-Type': 'application/json' }, ghHeaders(token)),
    body: JSON.stringify({ ref: branch })
  });
  if (!res.ok) throw new GhError(res.status);   // success is 204 without a body
}

function describeUpdateError(e) {
  if (e instanceof GhError) {
    if (e.status === 401) return 'GitHub rejected the token (expired or wrong). Open edit mode → "Token" and paste a new one.';
    if (e.status === 403) return 'The token cannot run workflows. It needs Actions: Read and write on this repo (edit the token on GitHub or create a new one).';
    if (e.status === 404) return `Workflow or repository ${MYTAGS_REPO} not found for this token. Check its repository access and that it has the Actions permission.`;
    if (e.status === 422) return 'GitHub refused to start the workflow. Check that it has "workflow_dispatch" and the branch exists.';
    if (e.status === 'run-not-found') return 'Update was requested, but its run did not show up yet. Check the Actions tab on GitHub.';
    if (e.status === 'watch-timeout') return 'The update is taking very long. Check the Actions tab on GitHub.';
    return `GitHub error ${e.status}.`;
  }
  return 'Network problem. Check your connection and try again.';
}

// Follows one run until it is completed (every 8 s, at most 15 minutes)
async function watchRun(token, runId) {
  const deadline = Date.now() + 15 * 60 * 1000;
  while (Date.now() < deadline) {
    const runs = await ghListRuns(token);
    let run = runs.find(r => r.id === runId);
    if (!run) {   // pushed out of the short list by newer runs: ask for it directly
      const res = await fetch(`${GH_REPO_API()}/actions/runs/${runId}?t=${Date.now()}`, { headers: ghHeaders(token), cache: 'no-store' });
      if (!res.ok) throw new GhError(res.status);
      run = await res.json();
    }
    if (run.status === 'completed') return run;
    setSyncButton(run.status === 'queued' ? 'Queued…' : 'Updating…', { disabled: true });
    await wait(8000);
  }
  throw new GhError('watch-timeout');
}

async function startUpdate() {
  const btn = document.getElementById('sync-btn');
  if (!btn || syncState.busy) return;                       // no double clicks
  if (syncState.ready) { location.reload(); return; }       // finished: this click reloads

  const token = getEditToken();
  if (!token) { openTokenModal(startUpdate); return; }      // after saving the token, run again

  syncState.busy = true;
  setSyncButton('Starting…', { disabled: true });
  try {
    const runs = await ghListRuns(token);
    const active = runs.find(r => r.status !== 'completed');
    let runId;

    if (active) {
      // an update (for example the hourly one) is already running: just follow it
      editToast('Update already started - it is still running');
      runId = active.id;
    } else {
      const baseline = runs.reduce((max, r) => Math.max(max, r.id), 0);
      const branch = await ghDefaultBranch(token);
      await ghDispatchWorkflow(token, branch);
      editToast('Update started - this can take a few minutes');

      for (let i = 0; i < 20 && !runId; i++) {
        await wait(3000);
        const now = await ghListRuns(token);
        const mine = now.find(r => r.id > baseline && r.event === 'workflow_dispatch');
        if (mine) runId = mine.id;
      }
      if (!runId) throw new GhError('run-not-found');
    }

    const run = await watchRun(token, runId);
    if (run.conclusion === 'success') {
      syncState.ready = true;
      setSyncButton('Reload ✓', { ready: true });
      editToast('Update finished ✓  Press "Reload ✓" to see the new games');
    } else {
      setSyncButton('Update');
      editToast(`The update ended with "${run.conclusion}". Check the Actions tab on GitHub.`, true);
    }
  } catch (e) {
    setSyncButton('Update');
    editToast(describeUpdateError(e), true);
  } finally {
    syncState.busy = false;
    const b = document.getElementById('sync-btn');
    if (b && !syncState.ready && b.textContent === 'Update') b.disabled = false;
  }
}

function setupUpdateButton() {
  const box = getHeaderActions();
  if (!box || document.getElementById('sync-btn')) return;
  const btn = editEl('button', 'edit-toggle sync-btn', 'Update');
  btn.id = 'sync-btn';
  btn.type = 'button';
  btn.title = 'Update the game list from BGG now (instead of waiting for the hourly update)';
  btn.addEventListener('click', startUpdate);
  box.appendChild(btn);
}

window.addEventListener('beforeunload', e => {
  if (editState.pending.size) { e.preventDefault(); e.returnValue = ''; }
});

setupEditButton();
setupUpdateButton();
