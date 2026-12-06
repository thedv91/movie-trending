# movie-trending

`trending.json` lists the titles of Netflix's weekly Top 10 in Vietnam, each with its slug on the
catalogues the Android TV app reads (KKPhim, VSMov, NguonC). The app reads it from
`https://raw.githubusercontent.com/thedv91/movie-trending/main/trending.json`.

## Update

```sh
./update.sh
```

The script downloads Netflix's `all-weeks-countries.tsv` (about 16 MB), keeps the latest week for
`VN`, searches each title on the three catalogues, writes `trending.json`, and commits and pushes
it when it changed. Netflix publishes a new week every Tuesday. A run takes about a minute and
needs Node 18 or later, with no dependencies.

## How a title is matched

Netflix gives only the English title and, for a series, the season. A catalogue record matches
when its original name equals the title after folding case, accents, punctuation and any
"(Season N)" suffix, its `tmdb.type` is `movie` or `tv` as the chart category says, and for a
series its season matches. The newest such record across the three catalogues fixes the TMDB id,
and every catalogue's slug is then taken from its record with that id. Catalogues give one title
different slugs ("the-body" on KKPhim is "the-xac" on VSMov), so each slug is stored per catalogue.

A title no catalogue carries keeps an empty `slugs` object, and the app skips it.

## Format

```json
{
  "country": "VN",
  "week": "2026-11-29",
  "source": "https://www.netflix.com/tudum/top10",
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
```

`category` is `films` or `tv`, and `rank` runs from 1 to 10 within it. `season` is null for films.
The keys of `slugs` are the app's `SourceId.id` values.
