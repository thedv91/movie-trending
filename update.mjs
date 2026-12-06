// Builds trending.json: Netflix's weekly Top 10 for one country, with each title resolved to
// its slug on every catalogue the app reads. Run through ./update.sh, which also commits and pushes.

import { writeFile } from "node:fs/promises";

const COUNTRY = "VN";
const TOP10_TSV = "https://www.netflix.com/tudum/top10/data/all-weeks-countries.tsv";
const OUTPUT = new URL("./trending.json", import.meta.url);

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

/** Netflix writes "Show: Season 3" or "Show: Limited Series"; a limited series is TMDB season 1. */
function seasonOfNetflixTitle(seasonTitle) {
  const match = /Season (\d+)/i.exec(seasonTitle);
  if (match) return Number(match[1]);
  return /Limited Series/i.test(seasonTitle) ? 1 : null;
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

async function latestWeekRows() {
  const lines = (await fetchText(TOP10_TSV)).trim().split("\n");
  const header = lines[0].split("\t");
  const column = (name) => header.indexOf(name);
  const rows = lines
    .slice(1)
    .map((line) => line.split("\t"))
    .filter((cells) => cells[column("country_iso2")] === COUNTRY);
  if (rows.length === 0) throw new Error(`No rows for country ${COUNTRY}`);
  const week = rows.map((cells) => cells[column("week")]).sort().at(-1);
  const entries = rows
    .filter((cells) => cells[column("week")] === week)
    .map((cells) => {
      const isTv = cells[column("category")] === "TV";
      return {
        category: isTv ? "tv" : "films",
        rank: Number(cells[column("weekly_rank")]),
        title: cells[column("show_title")],
        season: isTv ? seasonOfNetflixTitle(cells[column("season_title")]) : null,
      };
    })
    .sort((a, b) => a.category.localeCompare(b.category) || a.rank - b.rank);
  return { week, entries };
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

function isSameTitle(entry, record) {
  const kind = entry.category === "tv" ? "tv" : "movie";
  return record.tmdbId && record.tmdbType === kind && normalize(withoutSeason(record.originalName)) === normalize(entry.title);
}

/**
 * The TMDB id every source is matched on. Short titles collide ("Steps" names a 2026 film and a
 * 2021 one), and a weekly chart is led by recent releases, so the newest exact match wins.
 */
function anchorTmdbId(entry, recordsBySource) {
  const candidates = Object.values(recordsBySource)
    .flat()
    .filter((record) => isSameTitle(entry, record))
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
  const tmdbId = anchorTmdbId(entry, recordsBySource);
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
  }
  return { ...entry, tmdb: tmdbId ? { type: tmdbType, id: tmdbId } : null, slugs };
}

const { week, entries } = await latestWeekRows();
console.log(`Netflix Top 10, ${COUNTRY}, week of ${week}: ${entries.length} titles`);
const items = [];
for (const entry of entries) {
  const item = await resolve(entry);
  const found = Object.keys(item.slugs);
  console.log(`  ${item.category} #${item.rank} ${item.title}${item.season ? ` S${item.season}` : ""}: ${found.length ? found.join(", ") : "not found"}`);
  items.push(item);
  await sleep(PAUSE_BETWEEN_TITLES_MS);
}

const feed = {
  country: COUNTRY,
  week,
  source: "https://www.netflix.com/tudum/top10",
  items,
};
await writeFile(OUTPUT, JSON.stringify(feed, null, 2) + "\n");
console.log(`Wrote trending.json: ${items.filter((item) => Object.keys(item.slugs).length).length}/${items.length} titles found on at least one source`);
