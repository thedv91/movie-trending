// Builds trending.json: the Netflix charts listed in LISTS, with each title resolved to its slug
// on every catalogue the app reads. Run through ./update.sh, which also commits and pushes.

import { writeFile } from "node:fs/promises";

const COUNTRY = "VN";
const TOP10_DATA = "https://www.netflix.com/tudum/top10/data";
const OUTPUT = new URL("./trending.json", import.meta.url);
// Netflix publishes 10 titles in each of its 4 global categories, so 40 is the most a list
// merged from them can hold.
const MERGED_LIST_LENGTH = 40;

/**
 * The app draws one row per list, in this order, so adding, removing or reordering an entry
 * here is all it takes to change the app's chart rows. `id` keys the app's caches and focus,
 * so it must stay unique and stable. `shortTitle` names the list's tab on the Top screen.
 * `badges` puts the list's ranks on movie cards and the detail page across the app.
 */
const LISTS = [
  {
    id: "vn-tv-weekly",
    title: "Top 10 phim bộ tuần này",
    shortTitle: "Phim bộ",
    description: "Top 10 Netflix tại Việt Nam, cập nhật mỗi tuần",
    badges: true,
    chart: () => countryWeekly("tv"),
  },
  {
    id: "vn-films-weekly",
    title: "Top 10 phim lẻ tuần này",
    shortTitle: "Phim lẻ",
    description: "Top 10 Netflix tại Việt Nam, cập nhật mỗi tuần",
    badges: true,
    chart: () => countryWeekly("films"),
  },
  {
    id: "global-weekly",
    title: "Thịnh hành toàn cầu",
    shortTitle: "Toàn cầu",
    description: "Top 40 Netflix toàn cầu tuần này, phim bộ và phim lẻ",
    badges: false,
    chart: globalWeekly,
  },
  {
    id: "all-time",
    title: "Hay nhất mọi thời đại",
    shortTitle: "Mọi thời đại",
    description: "Lượt xem cao nhất trong 91 ngày đầu trên Netflix",
    badges: false,
    chart: mostPopular,
  },
];

/**
 * Release years for charted titles whose name also belongs to an older film or series on the
 * catalogues, keyed by category and Netflix title. Netflix publishes no year, so without one the
 * matcher takes the newest namesake that has a TMDB id: VSMov's 1997 "Nowhere" for Netflix's
 * 2023 film, which KKPhim carries with no TMDB id. A year also lets a record without a TMDB id
 * match on its name, season and year. Catalogues date a late-December release by either year,
 * so a record one year off still matches.
 */
const RELEASE_YEARS = {
  "films|Nowhere": 2023,
};

// Keys match the app's SourceId.id values.
const SOURCES = {
  kkphim: {
    search: (keyword) => `https://phimapi.com/v1/api/tim-kiem?keyword=${encodeURIComponent(keyword)}&limit=20`,
    items: (body) => body?.data?.items,
    originalName: (item) => item.origin_name,
  },
  vsmov: {
    search: (keyword) => `https://vsmov.com/api/tim-kiem?keyword=${encodeURIComponent(keyword)}`,
    items: (body) => body?.items,
    originalName: (item) => item.origin_name,
  },
  nguonc: {
    search: (keyword) => `https://phim.nguonc.com/api/films/search?keyword=${encodeURIComponent(keyword)}`,
    items: (body) => body?.items,
    originalName: (item) => item.original_name,
  },
};

// NguonC answers an HTML error page when it receives about 20 searches at once; one round of
// three searches (one per source) every 700 ms stays under that.
const PAUSE_BETWEEN_TITLES_MS = 700;
const RETRY_DELAY_MS = 2000;

// The Netflix CDN rejects requests without a browser-like user agent.
const HEADERS = { "User-Agent": "Mozilla/5.0" };

const SEASON_IN_NAME = /(?:\(|-|:)\s*(?:season|phần)\s+(\d+)\s*\)?\s*$/i;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Folds case, accents and punctuation, so "Bunny!!" and "Bunny!" compare equal. */
function normalize(name) {
  return name
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/đ/gi, "d")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function withoutSeason(name) {
  return name.replace(SEASON_IN_NAME, "").trim();
}

/**
 * Netflix writes "Show: Season 3", "Show: Part 3" (Money Heist, Lupin), "Show 4" (Stranger
 * Things) or "Show: Limited Series". Parts are numbered as TMDB seasons, and a limited series
 * is TMDB season 1.
 */
function seasonOfNetflixTitle(seasonTitle, showTitle) {
  const match = /(?:Season|Part) (\d+)/i.exec(seasonTitle);
  if (match) return Number(match[1]);
  if (/Limited Series/i.test(seasonTitle)) return 1;
  const numbered = seasonTitle.startsWith(showTitle) ? /^\s+(\d+)$/.exec(seasonTitle.slice(showTitle.length)) : null;
  return numbered ? Number(numbered[1]) : null;
}

/** A source's season for a record: tmdb.season when filled, else a "(Season N)" suffix on its name. */
function seasonOfRecord(record) {
  if (record.tmdbSeason) return record.tmdbSeason;
  const match = SEASON_IN_NAME.exec(record.originalName);
  return match ? Number(match[1]) : null;
}

async function fetchText(url) {
  const response = await fetch(url, { headers: HEADERS });
  if (!response.ok) throw new Error(`HTTP ${response.status} for ${url}`);
  return response.text();
}

const tsvFiles = new Map();

/** A Top 10 data file as one object per row, keyed by its header; each file is downloaded once. */
function readTsv(name) {
  if (!tsvFiles.has(name)) {
    tsvFiles.set(name, fetchText(`${TOP10_DATA}/${name}`).then((text) => {
      const [header, ...lines] = text.trim().split("\n").map((line) => line.split("\t"));
      return lines.map((cells) => Object.fromEntries(header.map((column, index) => [column, cells[index]])));
    }));
  }
  return tsvFiles.get(name);
}

/** The countries file says "TV" and "Films"; the global files say "TV (English)", "Films (Non-English)" and so on. */
function categoryOf(row) {
  return row.category.startsWith("TV") ? "tv" : "films";
}

function entryOf(row, rank) {
  const category = categoryOf(row);
  return {
    category,
    rank,
    title: row.show_title,
    season: category === "tv" ? seasonOfNetflixTitle(row.season_title, row.show_title) : null,
  };
}

const latestWeek = (rows) => rows.map((row) => row.week).sort().at(-1);

/**
 * Netflix ranks each of its four global categories (films and series, English and not)
 * separately. A list here holds both films and series, so the four are merged by views
 * (hours viewed divided by runtime, which Netflix publishes to compare titles of any length)
 * and ranked again, keeping the first MERGED_LIST_LENGTH.
 */
function topByViews(rows, viewsColumn) {
  return [...rows]
    .sort((a, b) => Number(b[viewsColumn]) - Number(a[viewsColumn]))
    .slice(0, MERGED_LIST_LENGTH)
    .map((row, index) => entryOf(row, index + 1));
}

/** One category of a country's latest weekly Top 10, in Netflix's order. */
async function countryWeekly(category) {
  const rows = (await readTsv("all-weeks-countries.tsv")).filter((row) => row.country_iso2 === COUNTRY);
  if (rows.length === 0) throw new Error(`No rows for country ${COUNTRY}`);
  const week = latestWeek(rows);
  const entries = rows
    .filter((row) => row.week === week && categoryOf(row) === category)
    .map((row) => entryOf(row, Number(row.weekly_rank)))
    .sort((a, b) => a.rank - b.rank);
  return { period: week, entries };
}

/** The latest week's most viewed titles worldwide, films and series together. */
async function globalWeekly() {
  const rows = await readTsv("all-weeks-global.tsv");
  const week = latestWeek(rows);
  return { period: week, entries: topByViews(rows.filter((row) => row.week === week), "weekly_views") };
}

/** Netflix's all-time most viewed titles over their first 91 days, films and series together. */
async function mostPopular() {
  return { period: null, entries: topByViews(await readTsv("most-popular.tsv"), "views_first_91_days") };
}

async function search(sourceId, keyword) {
  const source = SOURCES[sourceId];
  for (let attempt = 0; ; attempt++) {
    try {
      const body = JSON.parse(await fetchText(source.search(keyword)));
      return (source.items(body) ?? []).map((item) => ({
        slug: item.slug,
        originalName: source.originalName(item) ?? "",
        year: Number(item.year) || 0,
        tmdbType: item.tmdb?.type ?? null,
        tmdbId: item.tmdb?.id != null ? String(item.tmdb.id) : null,
        tmdbSeason: Number(item.tmdb?.season) || null,
      }));
    } catch (error) {
      if (attempt >= 1) {
        console.warn(`  ${sourceId}: search failed for "${keyword}": ${error.message}`);
        return [];
      }
      await sleep(RETRY_DELAY_MS);
    }
  }
}

function isNearYear(record, releaseYear) {
  return Math.abs(record.year - releaseYear) <= 1;
}

function hasSameName(entry, record) {
  return normalize(withoutSeason(record.originalName)) === normalize(entry.title);
}

function isSameTitle(entry, record) {
  const kind = entry.category === "tv" ? "tv" : "movie";
  return record.tmdbId && record.tmdbType === kind && hasSameName(entry, record);
}

/**
 * The TMDB id every source is matched on. Short titles collide ("Steps" names a 2026 film and a
 * 2021 one), and a weekly chart is led by recent releases, so the newest exact match wins.
 */
function anchorTmdbId(entry, recordsBySource, releaseYear) {
  const candidates = Object.values(recordsBySource)
    .flat()
    .filter((record) => isSameTitle(entry, record))
    .filter((record) => releaseYear == null || isNearYear(record, releaseYear))
    .filter((record) => entry.season == null || [entry.season, null].includes(seasonOfRecord(record)));
  candidates.sort((a, b) => b.year - a.year);
  return candidates[0]?.tmdbId ?? null;
}

/**
 * One source's record for the anchored title. Each season is its own record, so a series needs
 * the right season; a record that names no season is taken only when it is the source's sole
 * record for that TMDB id.
 */
function pickRecord(entry, records, tmdbId) {
  const sameTitle = records.filter((record) => record.tmdbId === tmdbId && isSameTitle(entry, record));
  if (entry.season == null) {
    // A film has a single record; a series whose chart row names no season gets its newest one.
    return sameTitle.sort((a, b) => (seasonOfRecord(b) ?? 0) - (seasonOfRecord(a) ?? 0))[0] ?? null;
  }
  const sameSeason = sameTitle.find((record) => seasonOfRecord(record) === entry.season);
  if (sameSeason) return sameSeason;
  return sameTitle.length === 1 && seasonOfRecord(sameTitle[0]) == null ? sameTitle[0] : null;
}

async function resolve(entry) {
  const sourceIds = Object.keys(SOURCES);
  const results = await Promise.all(sourceIds.map((id) => search(id, entry.title)));
  const recordsBySource = Object.fromEntries(sourceIds.map((id, index) => [id, results[index]]));
  const releaseYear = RELEASE_YEARS[`${entry.category}|${entry.title}`];
  const tmdbId = anchorTmdbId(entry, recordsBySource, releaseYear);
  const slugs = {};
  let tmdbType = null;
  if (tmdbId) {
    for (const id of sourceIds) {
      const record = pickRecord(entry, recordsBySource[id], tmdbId);
      if (record) {
        slugs[id] = record.slug;
        tmdbType = record.tmdbType;
      }
    }
  } else if (releaseYear) {
    for (const id of sourceIds) {
      const record = recordsBySource[id].find(
        (record) => hasSameName(entry, record) && isNearYear(record, releaseYear) && seasonOfRecord(record) === entry.season,
      );
      if (record) slugs[id] = record.slug;
    }
  }
  return { ...entry, tmdb: tmdbId ? { type: tmdbType, id: tmdbId } : null, slugs };
}

const resolved = new Map();

/** Resolves each title once, however many lists chart it, so the catalogues see one round of searches per title. */
async function resolveOnce(entry) {
  const key = `${entry.category}|${entry.title}|${entry.season}`;
  if (!resolved.has(key)) {
    const item = await resolve(entry);
    const found = Object.keys(item.slugs);
    console.log(`  ${item.category} ${item.title}${item.season ? ` S${item.season}` : ""}: ${found.length ? `${found.join(", ")} (tmdb ${item.tmdb?.id ?? "none, matched by year"})` : "not found"}`);
    resolved.set(key, { tmdb: item.tmdb, slugs: item.slugs });
    await sleep(PAUSE_BETWEEN_TITLES_MS);
  }
  return { ...entry, ...resolved.get(key) };
}

async function resolveAll(entries) {
  const items = [];
  for (const entry of entries) items.push(await resolveOnce(entry));
  return items;
}

// Every data file downloads up front, so none waits behind the throttled catalogue searches.
const charts = await Promise.all(LISTS.map(({ chart }) => chart()));
const lists = [];
for (const [index, { chart, ...list }] of LISTS.entries()) {
  const { period, entries } = charts[index];
  console.log(`${list.id}${period ? `, ${period}` : ""}: ${entries.length} titles`);
  const items = await resolveAll(entries);
  console.log(`  ${items.filter((item) => Object.keys(item.slugs).length).length}/${items.length} found on at least one source`);
  lists.push({ ...list, period, items });
}

// `country`, `week` and `items` keep the Vietnam weekly chart in the shape app builds without
// `lists` require, so a push never breaks an install that has not updated; update.sh reads `week`.
const vnTv = await countryWeekly("tv");
const vnFilms = await countryWeekly("films");
const legacyItems = await resolveAll([...vnFilms.entries, ...vnTv.entries]);

const feed = {
  country: COUNTRY,
  week: vnTv.period,
  source: "https://www.netflix.com/tudum/top10",
  items: legacyItems,
  lists,
};
await writeFile(OUTPUT, JSON.stringify(feed, null, 2) + "\n");
console.log(`Wrote trending.json: ${lists.length} lists, ${resolved.size} distinct titles`);
