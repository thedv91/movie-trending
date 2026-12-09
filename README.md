# movie-trending

`trending.json` holds Netflix charts for the Android TV app, each title with its slug on the
catalogues the app reads (KKPhim, VSMov, NguonC). The app reads it from
`https://raw.githubusercontent.com/thedv91/movie-trending/main/trending.json` and draws one row
per chart, in the file's order.

## Charts

The `LISTS` array at the top of `update.mjs` decides which charts the file holds. Add, remove or
reorder an entry there and run `./update.sh`; the app picks up the change on its next feed refresh
(30 minutes at most), with no app release.

| id | Row title | Source |
| --- | --- | --- |
| `vn-tv-weekly` | Top 10 phim bộ tuần này | Latest week of `all-weeks-countries.tsv`, Vietnam, TV |
| `vn-films-weekly` | Top 10 phim lẻ tuần này | Latest week of `all-weeks-countries.tsv`, Vietnam, Films |
| `global-weekly` | Thịnh hành toàn cầu | Latest week of `all-weeks-global.tsv` |
| `all-time` | Hay nhất mọi thời đại | `most-popular.tsv` |

Netflix ranks its four global categories (films and TV, English and non-English) separately. The
global and all-time lists merge the four by views (hours viewed divided by runtime) and keep
all 40 titles (`MERGED_LIST_LENGTH`), so one row mixes films and series. The all-time list ranks views over a title's first 91
days, as Netflix's own "most popular" list does.

## Update

```sh
./update.sh
```

The script downloads the Netflix data files the lists read (`all-weeks-countries.tsv` is about
11 MB), searches each distinct title once on the three catalogues, writes `trending.json`, and
commits and pushes it when it changed. Netflix publishes a new week every Tuesday. A run takes
about a minute and needs Node 18 or later, with no dependencies. `node update.mjs` alone writes
the file without committing.

## How a title is matched

Netflix gives only the English title and, for a series, the season ("Season 3", "Part 3",
"Limited Series" as season 1, or a number after the title as in "Stranger Things 4"). A catalogue record matches
when its original name equals the title after folding case, accents, punctuation and any
"(Season N)" suffix, its `tmdb.type` is `movie` or `tv` as the chart category says, and for a
series its season matches. The newest such record across the three catalogues fixes the TMDB id,
and every catalogue's slug is then taken from its record with that id. Catalogues give one title
different slugs ("the-body" on KKPhim is "the-xac" on VSMov), so each slug is stored per catalogue.

Netflix publishes no release year, so the newest match can be an older namesake: VSMov's 1997
"Nowhere" for Netflix's 2023 film. `RELEASE_YEARS` in `update.mjs` gives such titles their year.
With a year, only records dated within a year of it match, and a record without a TMDB id matches
on its name, season and year (KKPhim's "Nowhere" has no TMDB id). Add an entry when a chart title opens the wrong film.

A title no catalogue carries keeps an empty `slugs` object, and the app skips it.

## Format

```json
{
  "country": "VN",
  "week": "2026-12-06",
  "source": "https://www.netflix.com/tudum/top10",
  "items": [ ... ],
  "lists": [
    {
      "id": "vn-tv-weekly",
      "title": "Top 10 phim bộ tuần này",
      "shortTitle": "Phim bộ",
      "description": "Top 10 Netflix tại Việt Nam, cập nhật mỗi tuần",
      "badges": true,
      "period": "2026-12-06",
      "items": [
        {
          "category": "tv",
          "rank": 1,
          "title": "The Blue Road",
          "season": 1,
          "tmdb": { "type": "tv", "id": "300523" },
          "slugs": { "kkphim": "con-duong-buon-dau", "vsmov": "con-duong-buon-dau", "nguonc": "con-duong-buon-dau" }
        }
      ]
    }
  ]
}
```

Each list is one row on the app's Home, one tab on its Xem nhiều page, and the first list also
fills the Search screen before a search.

- `id` keys the app's caches and focus. Keep it unique and unchanged while the chart stays; the
  app keeps only the first list with a given id.
- `title` heads the Home row and the focused title's label. `shortTitle` names the tab and, for
  a badge list, follows "#N xem nhiều ·" on the detail page; `title` is used when it is missing,
  so give every badge list a short one. `description` sits beside the tabs and the Search heading.
- `badges: true` puts the list's ranks on movie cards and the detail page everywhere in the app.
  A title in two badge lists shows its place in the first.
- `period` is the chart's week, or null for the all-time list. The app does not read it.
- In `items`, `category` is `films` or `tv`, `rank` is the place in the list, and `season` is
  null for films. The keys of `slugs` are the app's `SourceId.id` values.

`country`, `week` and the top-level `items` keep the Vietnam weekly chart in the format app builds
without `lists` read, so pushing the file never breaks an install that has not updated.
`update.sh` reads `week` for its commit message.
