// Local server: serves the page and proxies the plane-count requests.
// The proxy is needed because the flight APIs don't allow requests straight from a browser (CORS),
// and the API key shouldn't end up in the page's code.

const http = require("http");
const fs = require("fs");
const path = require("path");

try {
  process.loadEnvFile(path.join(__dirname, ".env"));
} catch {
  // no .env file: run without a key
}

const PORT = process.env.PORT || 3000;
const API_KEY = process.env.FLYITALY_API_KEY;
const RADIUS_KM = 500;
const KM_PER_NAUTICAL_MILE = 1.852;
// adsb.fi doesn't accept a radius above 250 nautical miles (about 463 km)
const ADSB_FI_MAX_RADIUS_NM = 250;

// "Normal" temperature = the average temperature at a given hour of the day over 1991–2020 (the WMO climate
// normal period), within +/- 7 days of the given date, plus how much it usually varies (standard deviation).
// Open-Meteo has no ready-made normals, so we compute them from its historical archive: one small request
// per year (a single 30-year request would cost ~780 API calls). Hourly data costs the same as daily data.
const ARCHIVE_URL = "https://archive-api.open-meteo.com/v1/archive";
const NORMAL_FIRST_YEAR = 1991;
const NORMAL_LAST_YEAR = 2020;
const NORMAL_WINDOW_DAYS = 7;
const NORMAL_CONCURRENCY = 6;
const NORMAL_MIN_YEARS = 20;
const normalsCache = new Map();

// "Unusual weather right now": for a fixed list of big cities, compare the temperature right now with the
// normal for the same hour of the day and list the biggest differences. The normals for all cities take about
// 30 spaced-out requests (a few minutes); the result is valid for a few days around its date and is saved to
// disk, so neither a new day nor a server restart spends the API quota again.
const CITIES = require("./cities.js");
const { nearestCoast } = require("./coast.js");
const FORECAST_URL = "https://api.open-meteo.com/v1/forecast";
const CACHE_DIR = path.join(__dirname, ".cache");
const CITY_NORMALS_FILE = path.join(CACHE_DIR, "city-normals-hourly.json");
const CITY_NORMALS_SPACING_MS = 11000;
const ANCHOR_REUSE_DAYS = 5;
const CITY_NORMALS_RETRY_MS = 10 * 60 * 1000;
const ANOMALIES_TTL_MS = 10 * 60 * 1000;
const ANOMALY_LIST_SIZE = 5;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function readJsonFile(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

// "MM-DD" -> per city { m: mean temperature for each of the 24 hours, s: standard deviation per hour, b: seasonal drift per day }
const cityNormals = new Map(Object.entries(readJsonFile(CITY_NORMALS_FILE) ?? {}));
let cityNormalsJob = null;
let anomaliesCache = null;

const STATIC_FILES = {
  "/": ["index.html", "text/html"],
  "/index.html": ["index.html", "text/html"],
  "/style.css": ["style.css", "text/css"],
  "/app.js": ["app.js", "text/javascript"],
  // the three RNBO patches that make the sound: MIDIControl (the data in, MIDI out), AirSynth (MIDI and data in, sound out)
  // and the "various" synth (data in, sound out), which plays the two recordings below
  "/261112/MIDIControl261112_2.json": ["261112/MIDIControl261112_2.json", "application/json"],
  "/261110/AirSynth261110.json": ["261110/AirSynth261110.json", "application/json"],
  "/261110/various261110.json": ["261110/various261110.json", "application/json"],
  // the patch of the title page: it plays notes when a letter of the title is touched
  "/261110/nowwarming261111.json": ["261110/nowwarming261111.json", "application/json"],
  "/261110/media/forest.mp3": ["261110/media/forest.mp3", "audio/mpeg"],
  "/261110/media/sea.mp3": ["261110/media/sea.mp3", "audio/mpeg"],
};

// The site exists in three versions. The main version is at / (the files in the root of the project); it is left as it is for
// now and is to be made again later. The other two are copies of it, each in a folder of its own that answers every address under
// its name with its own page, files and patches, so that nothing done to one reaches the others: the first version,
// /firstversion, the site as it was when it was submitted (commit 65be5da), which is never changed; and the final version,
// /finalversion, a copy made on 7 December 2026 (commit 01e2e91), which gets all the changes until 12 December 2026. Only this
// server is shared, with its /api/ (/firstversion/api/ and /finalversion/api/ are the same /api/: keep it as it is for the old
// page, add things and do not change what it answers).
const COPIES = ["firstversion", "finalversion"];

// The addresses of the pages of the site (ROUTES in app.js of every version: keep the lists the same). The same page, the
// index.html of the version, answers all of them, and the page opens what the address names.
const PAGE_NAMES = ["/info", "/menu", "/session", "/tryme", "/city", "/cruise", "/thanks"];
const PAGES = new Map(); // address -> the file that answers it
for (const [prefix, file] of [["", "index.html"], ...COPIES.map((name) => [`/${name}`, `${name}/index.html`])]) {
  const names = prefix ? [...PAGE_NAMES, "/list"] : PAGE_NAMES; // "the list" is in the menu of the copies, not of the main version
  for (const name of ["", ...names]) PAGES.set(prefix + name || "/", file);
}

// The files of a copy are found in its folder when the server starts, and only they are served (no address can reach anything
// else)
const COPY_TYPES = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".json": "application/json", ".mp3": "audio/mpeg" };
function addCopyFiles(name) {
  const dir = path.join(__dirname, name);
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { recursive: true, withFileTypes: true });
  } catch {
    return; // this copy is not here
  }
  for (const entry of entries) {
    const type = COPY_TYPES[path.extname(entry.name).toLowerCase()];
    if (!entry.isFile() || !type) continue;
    const relative = path.relative(dir, path.join(entry.parentPath ?? entry.path, entry.name)).split(path.sep).join("/");
    STATIC_FILES[`/${name}/${relative}`] = [`${name}/${relative}`, type];
  }
}
COPIES.forEach(addCopyFiles);

function planesRequest(lat, lon) {
  if (API_KEY) {
    return {
      source: "FlyItalyADSB",
      radiusKm: RADIUS_KM,
      url: `https://api.flyitalyadsb.com/v2/lat/${lat}/lon/${lon}/dist/${RADIUS_KM}`,
      headers: { "X-Api-Key": API_KEY },
    };
  }
  // Without a key we use the open adsb.fi (same data format, radius in nautical miles, 1 request/s limit)
  const radiusNm = Math.min(Math.round(RADIUS_KM / KM_PER_NAUTICAL_MILE), ADSB_FI_MAX_RADIUS_NM);
  return {
    source: "adsb.fi",
    radiusKm: Math.round(radiusNm * KM_PER_NAUTICAL_MILE),
    url: `https://opendata.adsb.fi/api/v3/lat/${lat}/lon/${lon}/dist/${radiusNm}`,
    headers: { "User-Agent": "pogoda/1.0 (+https://github.com/tomasz-grab/pogoda)" },
  };
}

async function countPlanes(lat, lon) {
  const { source, radiusKm, url, headers } = planesRequest(lat, lon);
  const response = await fetch(url, { headers, signal: AbortSignal.timeout(8000) });
  if (!response.ok) {
    throw new Error(`${source} responded with error ${response.status}`);
  }
  const data = await response.json();
  const aircraft = data.ac ?? [];
  const airborne = aircraft.filter((plane) => plane.alt_baro !== "ground");
  return { count: airborne.length, radiusKm, source };
}

const DAY_MS = 86400000;
const isoDate = (ms) => new Date(ms).toISOString().slice(0, 10);
const round = (value, decimals) => Math.round(value * 10 ** decimals) / 10 ** decimals;
const hourOf = (isoTime) => Number(isoTime.slice(11, 13)); // "2026-10-12T05:00" -> 5

// Value at a fractional hour of the day (e.g. 5.25 = 05:15), interpolated between the neighbouring hours
function atHour(values, hour) {
  const first = Math.floor(hour) % 24;
  const fraction = hour - Math.floor(hour);
  return values[first] * (1 - fraction) + values[(first + 1) % 24] * fraction;
}

// ── Normal temperature for one place ──────────────────────────────────────────

async function fetchYearWindow(lat, lon, year, month, day) {
  const params = new URLSearchParams({
    latitude: lat,
    longitude: lon,
    start_date: isoDate(Date.UTC(year, month - 1, day - NORMAL_WINDOW_DAYS)),
    end_date: isoDate(Date.UTC(year, month - 1, day + NORMAL_WINDOW_DAYS)),
    hourly: "temperature_2m",
    timezone: "auto",
  });
  const response = await fetch(`${ARCHIVE_URL}?${params}`, { signal: AbortSignal.timeout(15000) });
  if (!response.ok) {
    throw new Error(`Open-Meteo archive responded with error ${response.status}`);
  }
  return (await response.json()).hourly;
}

async function computeNormal(lat, lon, month, day) {
  const years = Array.from({ length: NORMAL_LAST_YEAR - NORMAL_FIRST_YEAR + 1 }, (_, i) => NORMAL_FIRST_YEAR + i);
  const hours = Array.from({ length: 24 }, () => ({ sum: 0, squares: 0, count: 0 }));
  let yearsUsed = 0;
  let next = 0;

  async function worker() {
    while (next < years.length) {
      const year = years[next++];
      try {
        const hourly = await fetchYearWindow(lat, lon, year, month, day);
        let used = false;
        hourly.time.forEach((time, i) => {
          const value = hourly.temperature_2m[i];
          if (value == null) return;
          const bucket = hours[hourOf(time)];
          bucket.sum += value;
          bucket.squares += value * value;
          bucket.count++;
          used = true;
        });
        if (used) yearsUsed++;
      } catch (error) {
        console.error(error.message);
      }
    }
  }
  await Promise.all(Array.from({ length: NORMAL_CONCURRENCY }, worker));

  if (yearsUsed < NORMAL_MIN_YEARS || hours.some((hour) => !hour.count)) {
    throw new Error("Not enough climate data");
  }
  const mean = hours.map((hour) => hour.sum / hour.count);
  return {
    mean,
    std: hours.map((hour, h) => Math.sqrt(Math.max(0, hour.squares / hour.count - mean[h] ** 2))),
    years: yearsUsed,
    firstYear: NORMAL_FIRST_YEAR,
    lastYear: NORMAL_LAST_YEAR,
  };
}

// Results are cached per place (coordinates to ~1 km) and calendar day (all 24 hours at once); failed lookups
// are not cached. The coordinates must stay precise: Open-Meteo corrects temperature for the elevation of the
// exact point, so snapping to a coarse grid would shift the normal by a degree or so in hilly places.
function climateNormal(lat, lon, month, day) {
  const gridLat = Math.round(lat * 100) / 100;
  const gridLon = Math.round(lon * 100) / 100;
  const key = `${gridLat},${gridLon},${month}-${day}`;
  if (!normalsCache.has(key)) {
    const promise = computeNormal(gridLat, gridLon, month, day);
    normalsCache.set(key, promise);
    promise.catch(() => normalsCache.delete(key));
  }
  return normalsCache.get(key);
}

// ── Normals for the list of cities ────────────────────────────────────────────

// The free API answers 429 when too many calls arrive in a minute: wait and try again
async function fetchWithRetry(url) {
  for (let attempt = 1; attempt <= 4; attempt++) {
    const response = await fetch(url, { signal: AbortSignal.timeout(30000) });
    if (response.status !== 429) return response;
    await sleep(15000 * attempt);
  }
  throw new Error("Open-Meteo is rate limiting us (429)");
}

const cityCoordinates = () => ({
  latitude: CITIES.map((city) => city.latitude).join(","),
  longitude: CITIES.map((city) => city.longitude).join(","),
});

const dayOfYear = (month, day) => (Date.UTC(2001, month - 1, day) - Date.UTC(2001, 0, 1)) / DAY_MS;
// Signed distance in days from day-of-year a to b, wrapped around the new year
const dayDistance = (a, b) => {
  const raw = b - a;
  return raw - 365 * Math.round(raw / 365);
};

// A computed climatology is valid for a few days on either side of its anchor date: inside the +/-7 day
// window the normal is almost a straight line in time, so besides the hourly means at the anchor date we
// keep the seasonal drift per day (b) and shift the normal by it for the days around the anchor.
function findAnchor(month, day) {
  const today = dayOfYear(month, day);
  let best = null;
  for (const [key, normals] of cityNormals) {
    const [anchorMonth, anchorDay] = key.split("-").map(Number);
    const offset = dayDistance(dayOfYear(anchorMonth, anchorDay), today);
    if (Math.abs(offset) <= ANCHOR_REUSE_DAYS && (!best || Math.abs(offset) < Math.abs(best.offset))) {
      best = { key, normals, offset };
    }
  }
  return best;
}

// Slope of the least-squares line through the per-day mean temperatures of the window (degrees per day)
function driftPerDay(daySums, dayCounts) {
  const points = [];
  daySums.forEach((sum, k) => {
    if (dayCounts[k]) points.push([k - NORMAL_WINDOW_DAYS, sum / dayCounts[k]]);
  });
  if (points.length < 10) return null;

  const meanX = points.reduce((s, [x]) => s + x, 0) / points.length;
  const meanY = points.reduce((s, [, y]) => s + y, 0) / points.length;
  const sxx = points.reduce((s, [x]) => s + (x - meanX) ** 2, 0);
  const sxy = points.reduce((s, [x, y]) => s + (x - meanX) * (y - meanY), 0);
  return sxy / sxx;
}

function summarizeCity(acc) {
  const drift = driftPerDay(acc.daySum, acc.dayCount);
  if (drift == null || acc.hourCount.some((count) => !count)) return null;

  const mean = acc.hourSum.map((sum, h) => sum / acc.hourCount[h]);
  const std = acc.hourSquares.map((squares, h) => Math.sqrt(Math.max(0, squares / acc.hourCount[h] - mean[h] ** 2)));
  return { m: mean.map((v) => round(v, 2)), s: std.map((v) => round(v, 2)), b: round(drift, 3) };
}

// One request per year covering every city. The free API allows 600 weighted calls a minute and each of
// these requests weighs about 90, so they are spaced out: the whole job takes roughly five minutes.
async function computeCityNormals(month, day, job) {
  const years = Array.from({ length: NORMAL_LAST_YEAR - NORMAL_FIRST_YEAR + 1 }, (_, i) => NORMAL_FIRST_YEAR + i);
  const windowLength = 2 * NORMAL_WINDOW_DAYS + 1;
  const acc = CITIES.map(() => ({
    hourSum: new Array(24).fill(0),
    hourSquares: new Array(24).fill(0),
    hourCount: new Array(24).fill(0),
    daySum: new Array(windowLength).fill(0),
    dayCount: new Array(windowLength).fill(0),
  }));
  let yearsUsed = 0;
  let lastStart = 0;
  job.total = years.length;
  job.done = 0;

  for (const year of years) {
    const wait = lastStart + CITY_NORMALS_SPACING_MS - Date.now();
    if (wait > 0) await sleep(wait);
    lastStart = Date.now();

    try {
      const windowStart = Date.UTC(year, month - 1, day - NORMAL_WINDOW_DAYS);
      const params = new URLSearchParams({
        ...cityCoordinates(),
        start_date: isoDate(windowStart),
        end_date: isoDate(Date.UTC(year, month - 1, day + NORMAL_WINDOW_DAYS)),
        hourly: "temperature_2m",
        timezone: "auto",
      });
      const response = await fetchWithRetry(`${ARCHIVE_URL}?${params}`);
      if (!response.ok) throw new Error(`Open-Meteo archive responded with error ${response.status}`);
      const locations = await response.json();

      locations.forEach((location, i) => {
        const { time, temperature_2m: temperatures } = location.hourly;
        time.forEach((t, index) => {
          const value = temperatures[index];
          if (value == null) return;
          const date = Date.UTC(Number(t.slice(0, 4)), Number(t.slice(5, 7)) - 1, Number(t.slice(8, 10)));
          const dayIndex = Math.round((date - windowStart) / DAY_MS);
          if (dayIndex < 0 || dayIndex >= windowLength) return;

          const hour = hourOf(t);
          acc[i].hourSum[hour] += value;
          acc[i].hourSquares[hour] += value * value;
          acc[i].hourCount[hour]++;
          acc[i].daySum[dayIndex] += value;
          acc[i].dayCount[dayIndex]++;
        });
      });
      yearsUsed++;
    } catch (error) {
      console.error(error.message);
    }
    job.done++;
  }

  if (yearsUsed < NORMAL_MIN_YEARS) throw new Error("Not enough climate data for the city list");
  return acc.map(summarizeCity);
}

// Returns the normals if we have some for today's date, otherwise starts the (slow) computation in the background
function ensureCityNormals(month, day) {
  const anchor = findAnchor(month, day);
  if (anchor) return { status: "ready", anchor };

  const job = cityNormalsJob;
  const busy = job?.status === "computing";
  const mustWait = job?.status === "error" && Date.now() - job.failedAt < CITY_NORMALS_RETRY_MS;
  if (!busy && !mustWait) {
    const key = `${month}-${day}`;
    const newJob = { key, status: "computing", done: 0, total: NORMAL_LAST_YEAR - NORMAL_FIRST_YEAR + 1 };
    cityNormalsJob = newJob;
    console.log(`Computing climate normals for ${CITIES.length} cities (${key}), this takes about five minutes...`);
    computeCityNormals(month, day, newJob)
      .then((normals) => {
        cityNormals.set(key, normals);
        fs.mkdirSync(CACHE_DIR, { recursive: true });
        fs.writeFileSync(CITY_NORMALS_FILE, JSON.stringify(Object.fromEntries(cityNormals)));
        newJob.status = "ready";
        console.log("City normals ready");
      })
      .catch((error) => {
        console.error(error.message);
        newJob.status = "error";
        newJob.failedAt = Date.now();
      });
  }

  const { status, done, total } = cityNormalsJob;
  return { status: status === "ready" ? "computing" : status, done, total };
}

// The places whose temperature right now is furthest from normal for their local time of day (no forecasts involved)
async function getAnomalies() {
  const now = new Date();
  const month = now.getUTCMonth() + 1;
  const day = now.getUTCDate();
  const key = `${month}-${day}`;

  const result = ensureCityNormals(month, day);
  if (result.status !== "ready") return result;
  if (anomaliesCache?.key === key && Date.now() - anomaliesCache.at < ANOMALIES_TTL_MS) return anomaliesCache.data;

  const params = new URLSearchParams({ ...cityCoordinates(), current: "temperature_2m,relative_humidity_2m,wind_speed_10m", timezone: "auto" });
  const response = await fetch(`${FORECAST_URL}?${params}`, { signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw new Error(`Open-Meteo forecast responded with error ${response.status}`);
  const observations = await response.json();

  // "Normal" is a range (mean +/- one standard deviation for this hour); the difference is counted from the
  // nearest edge of that range, and is 0 inside it. Rounded the same way as on the city page (see app.js).
  const { normals, offset } = result.anchor;
  const list = CITIES.map((city, i) => {
    const { time, temperature_2m: temperature, relative_humidity_2m: humidity, wind_speed_10m: wind } = observations[i].current;
    const localHour = hourOf(time) + Number(time.slice(14, 16)) / 60; // the city's own local time
    if (!normals[i]) return { ...city, anomaly: 0 };

    const drift = normals[i].b * offset;
    const lowExact = atHour(normals[i].m, localHour) + drift - atHour(normals[i].s, localHour);
    const highExact = atHour(normals[i].m, localHour) + drift + atHour(normals[i].s, localHour);
    const low = Math.round(lowExact);
    const high = Math.round(highExact);
    const rounded = Math.round(temperature);
    const anomaly = rounded > high ? rounded - high : rounded < low ? rounded - low : 0;
    const exact = temperature > highExact ? temperature - highExact : temperature < lowExact ? temperature - lowExact : 0;
    return { ...city, now: round(temperature, 1), humidity, wind, low, high, anomaly, exact };
  }).filter((city) => city.anomaly !== 0);

  const data = {
    status: "ready",
    updated: now.toISOString(),
    unusual: list
      .sort((a, b) => Math.abs(b.anomaly) - Math.abs(a.anomaly) || Math.abs(b.exact) - Math.abs(a.exact))
      .slice(0, ANOMALY_LIST_SIZE)
      .map(({ exact, ...city }) => city),
  };
  anomaliesCache = { key, at: Date.now(), data };
  return data;
}

// ── Keeping the normals ready ─────────────────────────────────────────────────

// The slow part of the list, the normals (30 requests that weigh 90 each: about five minutes, because that is all the free
// weather service allows in a minute), is done ahead of time, not when a visitor asks. The normals of a date serve the days
// around it (ANCHOR_REUSE_DAYS), so the server makes sure, now and every hour, that there are normals for today and for
// the date WARM_DAYS_AHEAD days on, and starts the work when there are none for that one: it is done days before it is
// needed. The normals do not depend on the year, so once the dates of a year have been through, it is never done again.
// (Hours cost nothing extra: the normals of a date are for all 24 hours at once, and the list reads the hour of each city
// from them; what takes the time is the number of cities and years.)
const WARM_CHECK_MS = 60 * 60 * 1000;
const WARM_DAYS_AHEAD = 3;

function keepNormalsReady() {
  const now = new Date();
  if (ensureCityNormals(now.getUTCMonth() + 1, now.getUTCDate()).status !== "ready") return; // today's first
  const later = new Date(now.getTime() + WARM_DAYS_AHEAD * DAY_MS);
  ensureCityNormals(later.getUTCMonth() + 1, later.getUTCDate());
}

// The normal of one of the big cities of the list, from the same table the list is made from: the page of such a city does
// not wait for a count of its own (30 more requests), and shows the very numbers the list was made of. Null when the place
// is not one of them or there are no normals for the date yet.
function listedNormal(lat, lon, month, day, hour) {
  const index = CITIES.findIndex((city) => Math.abs(city.latitude - lat) < 0.005 && Math.abs(city.longitude - lon) < 0.005);
  const anchor = index < 0 ? null : findAnchor(month, day);
  const normals = anchor?.normals[index];
  if (!normals) return null;
  return {
    mean: atHour(normals.m, hour) + normals.b * anchor.offset,
    std: atHour(normals.s, hour),
    firstYear: NORMAL_FIRST_YEAR,
    lastYear: NORMAL_LAST_YEAR,
  };
}

// ── Sea temperature ───────────────────────────────────────────────────────────

// Open-Meteo has the temperature of the sea right now, but only within ~25 km of the coast and with no history
// before 2023, so there is nothing to call "normal". NOAA's OISST (daily sea surface temperature on a 0.25°
// grid, 1981 to now, land cells are empty) has both: we use it to find the nearest sea, read its temperature
// from the near-real-time version (one day behind) and compute the normal from the final version.
// When the server of OISST does not answer, the same is read from NOAA Coral Reef Watch (CoralTemp: daily, on a 0.05°
// grid, 1985 to now, on another server). A temperature and its normal always come from the same one of the two.
const SEA_SOURCES = [
  {
    name: "NOAA OISST",
    url: "https://coastwatch.pfeg.noaa.gov/erddap/griddap",
    latest: "ncdcOisst21NrtAgg_LonPM180", // until yesterday
    history: "ncdcOisst21Agg_LonPM180", // 1981 until about two weeks ago
    variable: "sst",
    depth: "[(0.0):1:(0.0)]", // it has a depth too, with the surface as its only value
    step: 1, // the search for the sea reads every cell of the grid
  },
  {
    name: "NOAA Coral Reef Watch",
    url: "https://coastwatch.noaa.gov/erddap/griddap",
    latest: "noaacrwsstDaily",
    history: "noaacrwsstDaily",
    variable: "analysed_sst",
    depth: "",
    step: 5, // every fifth cell, so they are 0.25° apart, as in the other
  },
];
const SEA_SEARCH_DEGREES = [3, 10, 25]; // half-widths of the boxes searched around the place, smallest first
const SEA_NORMAL_CONCURRENCY = 4;
const SEA_NORMAL_MIN_YEARS = 20;
const seaCache = new Map();
const seaNormalsCache = new Map();
const seaCellSources = new Map(); // the source each sea cell was found in, for working out its normal

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

function distanceKm(lat1, lon1, lat2, lon2) {
  const radians = Math.PI / 180;
  const a = Math.sin(((lat2 - lat1) * radians) / 2) ** 2
    + Math.cos(lat1 * radians) * Math.cos(lat2 * radians) * Math.sin(((lon2 - lon1) * radians) / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(a));
}

async function askErddap(source, dataset, query) {
  const response = await fetch(`${source.url}/${dataset}.json?${query}`, { signal: AbortSignal.timeout(8000) });
  if (response.ok) return (await response.json()).table.rows; // [time, (depth,) latitude, longitude, temperature]
  throw Object.assign(new Error(`${source.name} responded with error ${response.status}`), { final: response.status < 500 });
}

// A server that is down is left alone, so that the places opened in the meantime go to the other source at once
// instead of waiting for the time-out again. It is asked again every minute, with nobody waiting for the answer.
// The log says so once when it goes down, and once again when it answers again.
function leaveAlone(source, reason) {
  if (source.down) return;
  source.down = true;
  console.error(`${source.name} (${new URL(source.url).host}) does not answer (${reason}): it is asked again every minute`);
  const check = setInterval(async () => {
    try {
      await askErddap(source, source.latest, "time[(last)]");
    } catch {
      return;
    }
    clearInterval(check);
    source.down = false;
    console.log(`${source.name} answers again`);
  }, 60 * 1000);
}

// A NOAA server now and then answers 5xx or drops a connection: try twice before giving up
async function fetchErddap(source, dataset, query) {
  if (source.down) throw new Error(`${source.name} does not answer`);
  for (let attempt = 1; ; attempt++) {
    try {
      return await askErddap(source, dataset, query);
    } catch (error) {
      if (error.final) throw error;
      if (attempt >= 2) {
        const reason = error.name === "TimeoutError" ? "no answer within 8 seconds" : error.cause?.code ?? error.message;
        leaveAlone(source, reason);
        throw new Error(`${source.name} does not answer (${reason})`);
      }
      await sleep(800);
    }
  }
}

// Does the job with the first source, and if that fails, with the next
async function fromSeaSources(job, sources = SEA_SOURCES) {
  let failure;
  for (const source of sources) {
    try {
      return await job(source);
    } catch (error) {
      failure = error;
    }
  }
  throw failure;
}

async function latestSeaDate(source) {
  if (source.day && Date.now() - source.day.at < 30 * 60 * 1000) return source.day.date;
  const rows = await fetchErddap(source, source.latest, "time[(last)]");
  source.day = { at: Date.now(), date: rows[0][0].slice(0, 10) };
  return source.day.date;
}

// Searches boxes of growing size for sea cells; a hit only counts once it is closer than the box's inscribed
// circle (otherwise a nearer sea just outside the box could be missed), except in the largest box
async function computeNearestSea(source, date, lat, lon) {
  for (const [i, degrees] of SEA_SEARCH_DEGREES.entries()) {
    const latitudes = `(${clamp(lat - degrees, -89.875, 89.875)}):${source.step}:(${clamp(lat + degrees, -89.875, 89.875)})`;
    const longitudes = `(${clamp(lon - degrees, -179.875, 179.875)}):${source.step}:(${clamp(lon + degrees, -179.875, 179.875)})`;
    const rows = await fetchErddap(source, source.latest, `${source.variable}[(${date}T12:00:00Z):1:(${date}T12:00:00Z)]${source.depth}[${latitudes}][${longitudes}]`);

    let best = null;
    for (const row of rows) {
      const [cellLat, cellLon, sst] = row.slice(-3);
      if (sst == null) continue;
      const km = distanceKm(lat, lon, cellLat, cellLon);
      if (!best || km < best.km) best = { latitude: cellLat, longitude: cellLon, km, temperature: sst };
    }
    const reach = degrees * 111 * Math.max(0.2, Math.cos((lat * Math.PI) / 180));
    if (best && (best.km <= reach || i === SEA_SEARCH_DEGREES.length - 1)) {
      seaCellSources.set(`${best.latitude},${best.longitude}`, source);
      return {
        found: true,
        date,
        source: source.name,
        latitude: best.latitude,
        longitude: best.longitude,
        distanceKm: Math.round(best.km),
        temperature: round(best.temperature, 2),
      };
    }
  }
  return { found: false, date };
}

// Cached per source, ~25 km square and day; failed lookups are not cached
async function nearestSea(source, lat, lon) {
  const date = await latestSeaDate(source);
  const key = `${source.name},${Math.round(lat * 4) / 4},${Math.round(lon * 4) / 4},${date}`;
  if (!seaCache.has(key)) {
    const promise = computeNearestSea(source, date, lat, lon);
    seaCache.set(key, promise);
    promise.catch(() => seaCache.delete(key));
  }
  return seaCache.get(key);
}

// Normal sea temperature for one grid cell: the mean over 1991–2020 within +/- 7 days of the date, and its
// usual spread. The spread is the year-to-year variation for each day of the window (not the seasonal change
// across the window), so spring and autumn don't get an inflated "usual range".
async function computeSeaNormal(source, lat, lon, month, day) {
  const years = Array.from({ length: NORMAL_LAST_YEAR - NORMAL_FIRST_YEAR + 1 }, (_, i) => NORMAL_FIRST_YEAR + i);
  const windowLength = 2 * NORMAL_WINDOW_DAYS + 1;
  const perDay = Array.from({ length: windowLength }, () => ({ sum: 0, squares: 0, count: 0 }));
  let yearsUsed = 0;
  let next = 0;

  async function worker() {
    while (next < years.length && !source.down) {
      const year = years[next++];
      try {
        const start = Date.UTC(year, month - 1, day - NORMAL_WINDOW_DAYS);
        const end = Date.UTC(year, month - 1, day + NORMAL_WINDOW_DAYS);
        const rows = await fetchErddap(
          source,
          source.history,
          `${source.variable}[(${isoDate(start)}T12:00:00Z):1:(${isoDate(end)}T12:00:00Z)]${source.depth}[(${lat}):1:(${lat})][(${lon}):1:(${lon})]`,
        );
        let used = false;
        for (const row of rows) {
          const time = row[0];
          const sst = row.at(-1);
          if (sst == null) continue;
          const bucket = perDay[Math.round((Date.parse(time) - start - 12 * 3600 * 1000) / DAY_MS)];
          if (!bucket) continue;
          bucket.sum += sst;
          bucket.squares += sst * sst;
          bucket.count++;
          used = true;
        }
        if (used) yearsUsed++;
      } catch (error) {
        console.error(error.message);
      }
    }
  }
  await Promise.all(Array.from({ length: SEA_NORMAL_CONCURRENCY }, worker));

  const total = perDay.reduce((n, d) => n + d.count, 0);
  if (yearsUsed < SEA_NORMAL_MIN_YEARS || !total) throw new Error("Not enough sea temperature data");
  const withinDayVariance = perDay.reduce((v, d) => v + (d.count ? d.squares - d.sum ** 2 / d.count : 0), 0) / total;
  return {
    mean: perDay.reduce((s, d) => s + d.sum, 0) / total,
    std: Math.sqrt(Math.max(0, withinDayVariance)),
    years: yearsUsed,
    firstYear: NORMAL_FIRST_YEAR,
    lastYear: NORMAL_LAST_YEAR,
  };
}

function seaNormal(source, lat, lon, month, day) {
  const key = `${source.name},${lat},${lon},${month}-${day}`;
  if (!seaNormalsCache.has(key)) {
    const promise = computeSeaNormal(source, lat, lon, month, day);
    seaNormalsCache.set(key, promise);
    promise.catch(() => seaNormalsCache.delete(key));
  }
  return seaNormalsCache.get(key);
}

// ── HTTP server ───────────────────────────────────────────────────────────────

function sendJson(res, status, body) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(body));
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  // A copy of the site asks /firstversion/api/... or /finalversion/api/..., which is the same /api/
  const copy = COPIES.find((name) => url.pathname.startsWith(`/${name}/api/`));
  if (copy) url.pathname = url.pathname.slice(copy.length + 1);

  if (url.pathname === "/api/planes") {
    const lat = Number(url.searchParams.get("lat"));
    const lon = Number(url.searchParams.get("lon"));
    const valid = url.searchParams.has("lat") && url.searchParams.has("lon")
      && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;
    if (!valid) {
      return sendJson(res, 400, { error: "Provide a valid lat and lon." });
    }
    try {
      return sendJson(res, 200, await countPlanes(lat, lon));
    } catch (error) {
      console.error(error.message);
      return sendJson(res, 502, { error: "Could not fetch plane data." });
    }
  }

  // The big cities of the list (name, country, place): the cruise at the end of the study picks its places from them
  if (url.pathname === "/api/cities") {
    return sendJson(res, 200, CITIES.map(({ name, country, latitude, longitude }) => ({ name, country, latitude, longitude })));
  }

  if (url.pathname === "/api/anomalies") {
    try {
      return sendJson(res, 200, await getAnomalies());
    } catch (error) {
      console.error(error.message);
      return sendJson(res, 502, { error: "Could not compute the unusual weather list." });
    }
  }

  // The distance to the coast comes from a coastline stored with the server, so it needs no network and is at once
  if (url.pathname === "/api/coast") {
    const [lat, lon] = ["lat", "lon"].map((name) => Number(url.searchParams.get(name)));
    const valid = url.searchParams.has("lat") && url.searchParams.has("lon") && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;
    if (!valid) {
      return sendJson(res, 400, { error: "Provide a valid lat and lon." });
    }
    try {
      return sendJson(res, 200, { distanceKm: Math.round(nearestCoast(lat, lon).distanceKm * 10) / 10 });
    } catch (error) {
      console.error(error.message);
      return sendJson(res, 500, { error: "Could not work out the distance to the coast." });
    }
  }

  if (url.pathname === "/api/sea") {
    const [lat, lon] = ["lat", "lon"].map((name) => Number(url.searchParams.get(name)));
    const valid = url.searchParams.has("lat") && url.searchParams.has("lon") && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;
    if (!valid) {
      return sendJson(res, 400, { error: "Provide a valid lat and lon." });
    }
    try {
      return sendJson(res, 200, await fromSeaSources((source) => nearestSea(source, lat, lon)));
    } catch (error) {
      console.error(error.message);
      return sendJson(res, 502, { error: "Could not find the nearest sea." });
    }
  }

  if (url.pathname === "/api/sea-normal") {
    const names = ["lat", "lon", "month", "day"];
    const [lat, lon, month, day] = names.map((name) => Number(url.searchParams.get(name)));
    const valid = names.every((name) => url.searchParams.has(name))
      && Math.abs(lat) <= 90 && Math.abs(lon) <= 180
      && Number.isInteger(month) && month >= 1 && month <= 12
      && Number.isInteger(day) && day >= 1 && day <= 31;
    if (!valid) {
      return sendJson(res, 400, { error: "Provide a valid lat, lon, month and day." });
    }
    try {
      // From the data the cell was found in; after a restart of the server, which forgets that, from either
      const found = seaCellSources.get(`${lat},${lon}`);
      return sendJson(res, 200, await fromSeaSources((source) => seaNormal(source, lat, lon, month, day), found ? [found] : SEA_SOURCES));
    } catch (error) {
      console.error(error.message);
      return sendJson(res, 502, { error: "Could not compute the normal sea temperature." });
    }
  }

  if (url.pathname === "/api/normal") {
    const names = ["lat", "lon", "month", "day", "hour"];
    const [lat, lon, month, day, hour] = names.map((name) => Number(url.searchParams.get(name)));
    const valid = names.every((name) => url.searchParams.has(name))
      && Math.abs(lat) <= 90 && Math.abs(lon) <= 180
      && Number.isInteger(month) && month >= 1 && month <= 12
      && Number.isInteger(day) && day >= 1 && day <= 31
      && hour >= 0 && hour < 24;
    if (!valid) {
      return sendJson(res, 400, { error: "Provide a valid lat, lon, month, day and hour." });
    }
    try {
      const listed = listedNormal(lat, lon, month, day, hour);
      if (listed) return sendJson(res, 200, listed);
      const normal = await climateNormal(lat, lon, month, day);
      return sendJson(res, 200, {
        mean: atHour(normal.mean, hour),
        std: atHour(normal.std, hour),
        years: normal.years,
        firstYear: normal.firstYear,
        lastYear: normal.lastYear,
      });
    } catch (error) {
      console.error(error.message);
      return sendJson(res, 502, { error: "Could not compute the normal temperature." });
    }
  }

  // A page of the site. Its address is kept without a closing slash and in small letters: the page finds its files by addresses
  // that are relative to it, which only work from there.
  const pagePath = url.pathname.length > 1 ? url.pathname.replace(/\/+$/, "").toLowerCase() : url.pathname;
  if (PAGES.has(pagePath)) {
    if (pagePath !== url.pathname) {
      res.writeHead(301, { Location: pagePath + url.search });
      return res.end();
    }
    return serveFile(res, PAGES.get(pagePath), "text/html");
  }

  const file = STATIC_FILES[url.pathname];
  if (!file) {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    return res.end("Not found");
  }
  serveFile(res, file[0], file[1]);
});

function serveFile(res, name, type) {
  const stream = fs.createReadStream(path.join(__dirname, name));
  stream.on("open", () => {
    // no-store: after an edit a plain refresh always shows the new version
    res.writeHead(200, { "Content-Type": `${type}; charset=utf-8`, "Cache-Control": "no-store" });
    stream.pipe(res);
  });
  // A file that was moved or deleted must not take the whole server down: answer 404 and carry on
  stream.on("error", (error) => {
    console.error(`Could not read ${name}: ${error.code}`);
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Not found");
  });
}

server.listen(PORT, () => {
  console.log(`Site running at http://localhost:${PORT}`);
  console.log(`Plane data source: ${API_KEY ? "FlyItalyADSB" : "adsb.fi (no key in .env)"}`);
  try {
    nearestCoast(0, 0); // loads the coastline now, so that the first place opened does not wait for it
  } catch (error) {
    console.error(`Could not load the coastline: ${error.message}`);
  }
  // Finds out now whether the first source of the sea temperature answers: if it does not, the first visitor is spared
  // the wait for it
  latestSeaDate(SEA_SOURCES[0]).catch(() => {});
  // The list of places with unusual weather is worked out now, in the background, not when the first visitor asks for it:
  // the study sends its listeners to that list after a minute and a half. When there are no normals for today's date yet it
  // takes a few minutes, once; after that the normals for the days ahead are made before they are needed (see above).
  getAnomalies()
    .then(keepNormalsReady)
    .catch((error) => console.error(`Could not start the unusual weather list: ${error.message}`));
  setInterval(keepNormalsReady, WARM_CHECK_MS);
});
