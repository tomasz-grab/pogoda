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

// "Normal" temperature = average daily low and high over 1991–2020 (the WMO climate normal period),
// within +/- 7 days of the given date. Open-Meteo has no ready-made normals, so we compute them from
// its historical archive: one small request per year (a single 30-year request would cost ~780 API calls).
const ARCHIVE_URL = "https://archive-api.open-meteo.com/v1/archive";
const NORMAL_FIRST_YEAR = 1991;
const NORMAL_LAST_YEAR = 2020;
const NORMAL_WINDOW_DAYS = 7;
const NORMAL_CONCURRENCY = 6;
const NORMAL_MIN_YEARS = 20;
const normalsCache = new Map();

const STATIC_FILES = {
  "/": ["index.html", "text/html"],
  "/index.html": ["index.html", "text/html"],
  "/style.css": ["style.css", "text/css"],
  "/app.js": ["app.js", "text/javascript"],
};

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

const isoDate = (ms) => new Date(ms).toISOString().slice(0, 10);

async function fetchYearWindow(lat, lon, year, month, day) {
  const params = new URLSearchParams({
    latitude: lat,
    longitude: lon,
    start_date: isoDate(Date.UTC(year, month - 1, day - NORMAL_WINDOW_DAYS)),
    end_date: isoDate(Date.UTC(year, month - 1, day + NORMAL_WINDOW_DAYS)),
    daily: "temperature_2m_max,temperature_2m_min",
    timezone: "auto",
  });
  const response = await fetch(`${ARCHIVE_URL}?${params}`, { signal: AbortSignal.timeout(15000) });
  if (!response.ok) {
    throw new Error(`Open-Meteo archive responded with error ${response.status}`);
  }
  return (await response.json()).daily;
}

async function computeNormal(lat, lon, month, day) {
  const years = Array.from({ length: NORMAL_LAST_YEAR - NORMAL_FIRST_YEAR + 1 }, (_, i) => NORMAL_FIRST_YEAR + i);
  const sums = { high: 0, low: 0, highCount: 0, lowCount: 0, yearsUsed: 0 };
  let next = 0;

  async function worker() {
    while (next < years.length) {
      const year = years[next++];
      try {
        const daily = await fetchYearWindow(lat, lon, year, month, day);
        const highs = daily.temperature_2m_max.filter((v) => v != null);
        const lows = daily.temperature_2m_min.filter((v) => v != null);
        sums.high += highs.reduce((a, b) => a + b, 0);
        sums.highCount += highs.length;
        sums.low += lows.reduce((a, b) => a + b, 0);
        sums.lowCount += lows.length;
        if (highs.length) sums.yearsUsed++;
      } catch (error) {
        console.error(error.message);
      }
    }
  }
  await Promise.all(Array.from({ length: NORMAL_CONCURRENCY }, worker));

  if (sums.yearsUsed < NORMAL_MIN_YEARS || !sums.highCount || !sums.lowCount) {
    throw new Error("Not enough climate data");
  }
  return {
    high: sums.high / sums.highCount,
    low: sums.low / sums.lowCount,
    years: sums.yearsUsed,
    firstYear: NORMAL_FIRST_YEAR,
    lastYear: NORMAL_LAST_YEAR,
  };
}

// Results are cached per ~25 km grid cell and calendar day; failed lookups are not cached
function climateNormal(lat, lon, month, day) {
  const gridLat = Math.round(lat * 4) / 4;
  const gridLon = Math.round(lon * 4) / 4;
  const key = `${gridLat},${gridLon},${month}-${day}`;
  if (!normalsCache.has(key)) {
    const promise = computeNormal(gridLat, gridLon, month, day);
    normalsCache.set(key, promise);
    promise.catch(() => normalsCache.delete(key));
  }
  return normalsCache.get(key);
}

function sendJson(res, status, body) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(body));
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);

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

  if (url.pathname === "/api/normal") {
    const params = ["lat", "lon", "month", "day"].map((name) => Number(url.searchParams.get(name)));
    const [lat, lon, month, day] = params;
    const valid = ["lat", "lon", "month", "day"].every((name) => url.searchParams.has(name))
      && Math.abs(lat) <= 90 && Math.abs(lon) <= 180
      && Number.isInteger(month) && month >= 1 && month <= 12
      && Number.isInteger(day) && day >= 1 && day <= 31;
    if (!valid) {
      return sendJson(res, 400, { error: "Provide a valid lat, lon, month and day." });
    }
    try {
      return sendJson(res, 200, await climateNormal(lat, lon, month, day));
    } catch (error) {
      console.error(error.message);
      return sendJson(res, 502, { error: "Could not compute the normal temperature." });
    }
  }

  const file = STATIC_FILES[url.pathname];
  if (!file) {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    return res.end("Not found");
  }
  const [name, type] = file;
  // no-store: after an edit a plain refresh always shows the new version
  res.writeHead(200, { "Content-Type": `${type}; charset=utf-8`, "Cache-Control": "no-store" });
  fs.createReadStream(path.join(__dirname, name)).pipe(res);
});

server.listen(PORT, () => {
  console.log(`Site running at http://localhost:${PORT}`);
  console.log(`Plane data source: ${API_KEY ? "FlyItalyADSB" : "adsb.fi (no key in .env)"}`);
});
