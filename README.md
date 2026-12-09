# Meplay

A personal, searchable website for a BoardGameGeek collection, with my own tags
(type, production, status per person), friends, list search and text/CSV export.

Meplay is built on top of the open-source project
[GameCache](https://github.com/EmilStenstrom/gamecache) by Emil Stenstrom (MIT license).
The BGG download, the database and the base website come from GameCache; the files
named `my-*.js` and `my_tags.json` are the Meplay additions.

## How it works

1. A GitHub Action (`.github/workflows/index.yml`) runs every hour, downloads the
   collection from BoardGameGeek and publishes a database (`gamecache.sqlite.gz`)
   as a GitHub Release.
2. The website (`index.html` + `app-sqlite.js`) is served by GitHub Pages. It loads
   the database in the browser and shows the games.
3. My own tags live in `my_tags.json`. In Edit mode the owner saves them straight to
   GitHub (needs a personal access token that is kept only in that browser).

## Settings

Everything personal is in `config.ini`:

```ini
title = "My Boardgames"
bgg_username = YOUR_BGG_USERNAME
github_repo = YOUR_GITHUB_USERNAME/YOUR_REPOSITORY
```

`github_repo` is the only place the repository name is written for the website.

## Files

| File | What it does |
| --- | --- |
| `index.html`, `style.css` | The page and its look |
| `app-sqlite.js` | Base app: loads the database, filters, cards, paging |
| `my-tags.js` | My tags and the people list (also holds `OWNER_KEY`, the owner of the shelf) |
| `my-edit.js` | Edit mode, Friends, sending and importing changes, Update button |
| `my-select.js` | Select mode |
| `my-list.js` | Find a whole list of game names at once |
| `my-extract.js` | Export games as text, Markdown or CSV (also holds the one `copyText`) |
| `my_tags.json` | The tag data |
| `scripts/` | Python code that downloads from BGG and builds the database |

The `my-*.js` files are loaded in a fixed order (see the bottom of `index.html`).
Do not change that order: each file lists what it needs from the others in its header.

## Updating the database

* Automatically: every hour (needs the secrets set in the repository settings).
* By hand: the **Update** button in the top bar, or run the workflow from the
  **Actions** tab.

## Setup from zero

Follow the setup guide of GameCache:
https://github.com/EmilStenstrom/gamecache#readme
(create the repository, edit `config.ini`, get a BGG token, enable GitHub Pages,
run `python scripts/enable_hourly_updates.py`). Use `scripts/validate_setup.py` and
`scripts/check_website.py` to check that everything works.

## License

MIT, see `LICENSE`. GameCache code is © its authors.
