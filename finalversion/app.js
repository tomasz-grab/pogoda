// THE FINAL VERSION of the site: the working copy at nowwarming.com/finalversion, made on 7 December 2026 as a copy of the main
// version (commit 01e2e91). All the changes until 12 December 2026 go into this copy; the main version at / and the first
// version at /firstversion stay as they are. It has its own copy of every file the page uses. It is the main version's text,
// except that it has to know where it lives: <base href="/finalversion/"> in index.html makes its files and its requests to
// /api/ go to /finalversion/... (the server answers them: its /api/ is the main one's), and BASE below puts that in front of
// the addresses of its pages (/finalversion/session, /finalversion/tryme and so on).
const GEOCODING_URL = "https://geocoding-api.open-meteo.com/v1/search";
const FORECAST_URL = "https://api.open-meteo.com/v1/forecast";
const AIR_QUALITY_URL = "https://air-quality-api.open-meteo.com/v1/air-quality";
const PLANES_REFRESH_MS = 3000;
// On the "try me" page a number that is typed is sent when the user presses Enter, or has left it alone for this long
// (the planes of a place come every 3 seconds, too)
const TYPED_SEND_MS = 3000;
const SUGGEST_DELAY_MS = 250;
const SUGGEST_MIN_LENGTH = 2;
const SUGGEST_COUNT = 5;

const TITLE_WORDS = ["NOW,", "WARMING"];

// The study, page by page: 1 intro (the title: a letter goes out while the pointer is on it), 2 info (what the piece is, and
// an arrow to go on), 3 menu (the whole listening session, or one part of it on its own), 4 begin (the first page of the
// listening session: what it is for, and what is going to happen in it, with the times), 5 try me (the listener learns how it
// works: 90 seconds), 6 pick (the places with unusual weather: the listener chooses one), 7 result (the data of a place, and
// its sound: a minute for each of four places of the list, the three after the first offered one by one), 8 own (the listener
// types the city where they are), 7 result again (six minutes), then the cruise (the page switches between places picked at
// random, 20 seconds each, 3 minutes in all) and 9 thanks. Every page of the session has its time, but none of it is shown on
// the screen: a count made the session feel like a game and pointed to what comes next, so the listener is told the times at
// the start (page 4), and when the time of a page is up its bar says so and offers the way on. A part chosen on its own from
// the menu (try me, the listener's own city, the cruise) has no time limit, and its bar says "menu".
// ?speed=30 makes the study 30 times faster, to try it out; ?debug adds buttons to jump from page to page and to end the
// running timer at once.
const STUDY = {
  learnSeconds: 90,
  placeSeconds: 60,
  places: 4,
  ownSeconds: 6 * 60,
  cruisePlaces: 9,
  cruisePlaceSeconds: 20,
  cruiseMenuPlaceSeconds: 20, // the cruise chosen on its own in the menu: a new place this often
  cruiseAhead: 3, // ... and the data of the places is asked for this many places ahead of the one on the screen
  cruisePlanesAheadSeconds: 6, // the plane count is only good for seconds, so it is asked for this long before its place comes
  fadeSeconds: 3, // how long the sound takes to fade out when the time of a place is up
};
const SPEED = Math.max(1, Number(new URLSearchParams(location.search).get("speed")) || 1);

const introView = document.getElementById("intro-view");
const introTitleEl = document.getElementById("intro-title");
const startButton = document.getElementById("start-button");
const infoView = document.getElementById("info-view");
const infoNext = document.getElementById("info-next");
const beginView = document.getElementById("begin-view");
const beginNext = document.getElementById("begin-next");
const appEl = document.getElementById("app");
const menuView = document.getElementById("menu-view");
const menuStatusEl = document.getElementById("menu-status");
const tryView = document.getElementById("try-view");
const pickView = document.getElementById("pick-view");
const ownView = document.getElementById("own-view");
const resultView = document.getElementById("result-view");
const thanksView = document.getElementById("thanks-view");
const form = document.getElementById("search-form");
const input = document.getElementById("city-input");
const suggestionsEl = document.getElementById("suggestions");
const statusEl = document.getElementById("status");
const ownStatusEl = document.getElementById("own-status");
const barEl = document.getElementById("bar");
const barTextEl = document.getElementById("bar-text");
const barNextEl = document.getElementById("bar-next");
const barSoundEl = document.getElementById("bar-sound");
const rolloutEl = document.getElementById("rollout");

const planesCountEl = document.getElementById("planes-count");
const updatedNoteEl = document.getElementById("updated-note");
const planesNoteEl = document.getElementById("planes-note");
const placeEl = document.getElementById("place");
// The cells of the page of a place whose figure has a tone (see "setTone")
const cellOf = (id) => document.getElementById(id).closest(".datum");
const tempCellEl = cellOf("temp");
const tempCompareCellEl = cellOf("normal-compare");
const airQualityCellEl = cellOf("air-quality");
const seaTempCellEl = cellOf("sea-temp");
const seaCompareCellEl = cellOf("sea-compare");

let planesCity = null;
let planesTimer = null;
let suggestTimer = null;
let suggestToken = 0;

let currentView = "intro";
// What the listener chose in the menu: the whole listening session (true), or one part of it on its own (false: try me, their
// own city or the cruise, which have no time limit and a "menu" in the bar to go back by)
let inSession = false;

// Messages about the place being looked up: under the menu, under the list of places or the line of the city, and in the bar
// when a place is on the screen
function setStatus(message, isError = false) {
  const element = currentView === "result" ? barTextEl : currentView === "own" ? ownStatusEl : currentView === "menu" ? menuStatusEl : statusEl;
  element.textContent = message;
  element.classList.toggle("error", isError);
}

// ── Asking for the data of a place ────────────────────────────────────────────

// The data of a place can be asked for before the place is on the screen (the cruise at the end of the study does it for
// the places it is going to visit, so that nothing has to be waited for when they come). `prefetch(url)` starts a request
// and keeps its answer (read at once, so that a long wait does not spoil it); `request(url)` is `fetch`, but uses a kept
// answer, once, when there is a fresh one, and asks again when there is none or it was a failure.
const PREFETCH_KEEP_MS = 15 * 60 * 1000;
const prefetched = new Map();

function prefetch(url) {
  const kept = prefetched.get(url);
  if (kept && Date.now() - kept.at < PREFETCH_KEEP_MS) return kept.answer;
  const answer = fetch(url, { signal: AbortSignal.timeout(90000) }).then(async (response) => ({
    ok: response.ok,
    status: response.status,
    data: response.ok ? await response.json() : null,
  }));
  answer.catch(() => {}); // a failure is only noticed when the answer is wanted
  prefetched.set(url, { answer, at: Date.now() });
  return answer;
}

async function request(url, options) {
  const kept = prefetched.get(url);
  prefetched.delete(url);
  if (kept && Date.now() - kept.at < PREFETCH_KEEP_MS) {
    try {
      const { ok, data } = await kept.answer;
      if (ok) return { ok: true, status: 200, json: async () => data };
    } catch {
      // it is asked for again below
    }
  }
  return fetch(url, options);
}

// The address of each request a page of a place makes, so that the page and the asking beforehand use the same ones
const apiUrl = (name, params) => `api/${name}?${new URLSearchParams(params)}`;
const weatherUrl = (city) => `${FORECAST_URL}?${new URLSearchParams({
  latitude: city.latitude,
  longitude: city.longitude,
  current: "temperature_2m,relative_humidity_2m,wind_speed_10m",
  timezone: "auto",
})}`;
const airUrl = (city) => `${AIR_QUALITY_URL}?${new URLSearchParams({ latitude: city.latitude, longitude: city.longitude, current: "european_aqi", timezone: "auto" })}`;
const coastUrl = (city) => apiUrl("coast", { lat: city.latitude, lon: city.longitude });
const seaUrl = (city) => apiUrl("sea", { lat: city.latitude, lon: city.longitude });
const planesUrl = (city) => apiUrl("planes", { lat: city.latitude, lon: city.longitude });
// The normal temperature is asked for the place's own date and hour: "now" is the local time of the weather data
function normalUrl(city, weather) {
  const [, month, day] = weather.current.time.slice(0, 10).split("-").map(Number);
  const [hours, minutes] = weather.current.time.slice(11, 16).split(":").map(Number);
  return apiUrl("normal", { lat: city.latitude, lon: city.longitude, month, day, hour: hours + minutes / 60 });
}
function seaNormalUrl(sea) {
  const [, month, day] = sea.date.split("-").map(Number);
  return apiUrl("sea-normal", { lat: sea.latitude, lon: sea.longitude, month, day });
}

async function fetchJson(url, params) {
  const response = await request(`${url}?${new URLSearchParams(params)}`);
  if (!response.ok) {
    throw new Error(`The weather service returned an error (${response.status}).`);
  }
  return response.json();
}

async function fetchJsonAt(address) {
  const response = await request(address);
  if (!response.ok) {
    throw new Error(`The weather service returned an error (${response.status}).`);
  }
  return response.json();
}

// ── Search by name (results always in English) ────────────────────────────────

function searchCities(name, count) {
  return fetchJson(GEOCODING_URL, { name, count, language: "en" }).then((data) => data.results ?? []);
}

async function findCity(name) {
  const [city] = await searchCities(name, 1);
  if (!city) throw new Error(`City "${name}" not found.`);
  return city;
}

function hideSuggestions() {
  suggestToken++;
  suggestionsEl.hidden = true;
  suggestionsEl.replaceChildren();
}

function renderSuggestions(cities) {
  if (!cities.length) return hideSuggestions();

  suggestionsEl.replaceChildren(
    ...cities.map((city) => {
      const label = [...new Set([city.name, city.admin1, city.country].filter(Boolean))].join(", ");
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = label;
      button.addEventListener("click", () => {
        hideSuggestions();
        input.value = city.name;
        listenToOwn(city);
      });
      const item = document.createElement("li");
      item.append(button);
      return item;
    }),
  );
  suggestionsEl.hidden = false;
}

async function loadSuggestions(query) {
  const token = ++suggestToken;
  try {
    const cities = await searchCities(query, SUGGEST_COUNT);
    if (token === suggestToken) renderSuggestions(cities);
  } catch {
    if (token === suggestToken) hideSuggestions();
  }
}

input.addEventListener("input", () => {
  clearTimeout(suggestTimer);
  const query = input.value.trim();
  if (query.length < SUGGEST_MIN_LENGTH) return hideSuggestions();
  suggestTimer = setTimeout(() => loadSuggestions(query), SUGGEST_DELAY_MS);
});

document.addEventListener("click", (event) => {
  if (!form.contains(event.target) && !suggestionsEl.contains(event.target)) hideSuggestions();
});

form.addEventListener("submit", (event) => {
  event.preventDefault();
  clearTimeout(suggestTimer);
  hideSuggestions();
  const name = input.value.trim();
  if (name) listenToOwn(findCity(name));
});

// ── Weather ───────────────────────────────────────────────────────────────────

function fetchWeather(city) {
  return fetchJsonAt(weatherUrl(city));
}

// Air quality is a bonus: if it fails, the rest of the page still works
function fetchAirQuality(city) {
  return fetchJsonAt(airUrl(city)).catch(() => null);
}

// European Air Quality Index bands
function aqiLevel(aqi) {
  if (aqi <= 20) return "Good";
  if (aqi <= 40) return "Fair";
  if (aqi <= 60) return "Moderate";
  if (aqi <= 80) return "Poor";
  if (aqi <= 100) return "Very poor";
  return "Extremely poor";
}

// The same bands as the five steps the sound is given: 1 good (0 to 20), 2 fair (20 to 40), 3 moderate (40 to 60), 4 poor
// (60 to 80) and 5 very poor (80 to 100, and what is beyond)
function airQualityStep(aqi) {
  return Math.min(5, Math.max(1, Math.ceil(aqi / 20)));
}

// A figure that is not as it should be has a colour of its own (the user: the font changes colour when the temperature is not
// as it should be, or the air quality is not; on the page of a place and on the try me page alike). The colours are in the
// stylesheet, with the tone as the name, and `cell` is the cell of the figure. No tone leaves it black.
function setTone(cell, tone) {
  if (tone) cell.dataset.tone = tone;
  else delete cell.dataset.tone;
}

// How far a temperature is from normal, in degrees counted from the edge of the usual range (0 inside it): green when it is
// normal, yellow up to DEVIATION_LIMIT degrees off, burgundy when it is further off (the user: normal green, 0 to 3 yellow,
// above three burgundy). The same for the air and for the sea.
const DEVIATION_LIMIT = 3;
const deviationTone = (degrees) => (degrees <= 0 ? "green" : degrees <= DEVIATION_LIMIT ? "yellow" : "burgundy");
// The air quality, from its step (1 good to 5 very poor): good is green, fair yellow, moderate orange, poor and very poor burgundy
const airQualityStepTone = (step) => (step <= 1 ? "green" : step === 2 ? "yellow" : step === 3 ? "amber" : "burgundy");

// A value and, after it, a remark in grey ("18°C" and "(usually 17°C to 18°C)"), so that the number is what stands out
function setWithRemark(element, value, remark = "") {
  element.textContent = value;
  if (!remark) return;
  const grey = document.createElement("span");
  grey.className = "remark";
  grey.textContent = remark;
  element.append(" ", grey);
}

// The air quality on the page of a place: its figure is coloured for the level (above), but grey while the wind holds the air
// quality at 1 for the sound (see AIR_QUALITY_HOLD), with the reason under the number
function renderAirQuality(air, wind) {
  const aqi = air?.current?.european_aqi;
  const held = aqi != null && wind > AIR_QUALITY_HOLD.windAbove;
  setWithRemark(
    document.getElementById("air-quality"),
    aqi == null ? "–" : `${Math.round(aqi)} · ${aqiLevel(aqi)}`,
    held ? `(held at ${AIR_QUALITY_HOLD.at}: wind > ${AIR_QUALITY_HOLD.windAbove} km/h)` : "",
  );
  setTone(airQualityCellEl, aqi == null ? null : held ? "gray" : airQualityStepTone(airQualityStep(aqi)));
}

function renderCity(city, weather, air) {
  const current = weather.current;
  setTone(tempCellEl, null); // the tone of the temperature comes with the normal (see loadNormal)
  setTone(tempCompareCellEl, null);

  document.getElementById("place").textContent = [city.name, city.country].filter(Boolean).join(", ");
  document.getElementById("temp").textContent = `${Math.round(current.temperature_2m)}°C`;
  document.getElementById("humidity").textContent = `${current.relative_humidity_2m}%`;
  document.getElementById("wind").textContent = `${Math.round(current.wind_speed_10m)} km/h`;
  renderAirQuality(air, current.wind_speed_10m);

  // The weather and the air of the place go into the synths (see "Sound"). Where there is no air quality, the air counts
  // as good, not as the one of the last place.
  const aqi = air?.current?.european_aqi;
  setSoundData({
    windspeed: current.wind_speed_10m,
    temperature: current.temperature_2m,
    humidity: current.relative_humidity_2m,
    airquality: aqi == null ? 1 : airQualityStep(aqi),
  });
}

// ── Normal temperature ────────────────────────────────────────────────────────

const normalRangeEl = document.getElementById("normal-range");
const normalCompareEl = document.getElementById("normal-compare");
let normalCity = null;

function setNormal(range, compare = "–", remark = "") {
  setWithRemark(normalRangeEl, range, remark);
  normalCompareEl.textContent = compare;
}

// The server works out the normal temperature for this date and this hour of the day over 1991–2020
// (first request per place takes a moment). "Now" is the place's own local time, from the weather data.
async function loadNormal(city, weather) {
  normalCity = city;
  setNormal("calculating…");
  setSoundData({ tempdeviation: 0 }); // until the normal is known the place counts as normal, not as the last one

  try {
    const response = await request(normalUrl(city, weather));
    if (!response.ok) throw new Error();
    const normal = await response.json();
    if (city !== normalCity) return;

    // The temperature right now against the usual range for this hour (5 a.m. is compared with a normal 5 a.m.),
    // counted from the nearest edge of the range: inside the range it is normal, outside it is X degrees off.
    // The numbers are rounded the same way they are displayed, so the sums can be checked by eye.
    const temp = Math.round(weather.current.temperature_2m);
    const low = Math.round(normal.mean - normal.std);
    const high = Math.round(normal.mean + normal.std);
    // The synths are given the same deviation (degrees outside the range, 0 inside it) to a tenth of a degree, worked out
    // from the numbers before they are rounded for the page
    const exact = weather.current.temperature_2m;
    setSoundData({ tempdeviation: tenth(Math.max(exact - (normal.mean + normal.std), normal.mean - normal.std - exact, 0)) });
    let compare = "normal for this hour";
    if (temp > high) compare = `${temp - high}°C warmer than normal`;
    else if (temp < low) compare = `${low - temp}°C colder than normal`;

    setNormal(`${Math.round(normal.mean)}°C`, compare, `(usually ${low}°C to ${high}°C)`);
    const off = Math.max(temp - high, low - temp, 0); // as the page counts it, in whole degrees
    setTone(tempCellEl, deviationTone(off));
    setTone(tempCompareCellEl, deviationTone(off));
  } catch {
    if (city === normalCity) setNormal("unavailable");
  }
}

// ── Sea temperature (nearest sea, and whether it is unusual) ──────────────────

const NORMAL_PERIOD = "1991–2020";
const seaDistanceEl = document.getElementById("sea-distance");
const seaTempEl = document.getElementById("sea-temp");
const seaNormalEl = document.getElementById("sea-normal");
const seaCompareEl = document.getElementById("sea-compare");
const inlandStateEl = document.getElementById("inland-state");
const seaNoteEl = document.getElementById("sea-note");
let seaCity = null;

function setSeaTemperature(temperature = "–", normal = "–", compare = "–", note = "") {
  seaTempEl.textContent = temperature;
  seaNormalEl.textContent = normal;
  seaCompareEl.textContent = compare;
  seaNoteEl.textContent = note;
}

const tenth = (value) => Math.round(value * 10) / 10;

// The distance shown, and the one the synths get. Tenths of a kilometre while it is short.
function showSeaDistance(km) {
  seaDistanceEl.textContent = `${km < 10 ? tenth(km).toFixed(1) : Math.round(km).toLocaleString("en-GB")} km away`;
  inlandStateEl.textContent = km > INLAND.km ? "Far from the sea" : "Sea nearby";
  setSoundData({ seadistance: km });
}

// The distance to the nearest coast comes from the coastline the server keeps, so it is exact and there at once.
// NOAA's temperature grid will not do for it: its cells are 0.25° wide and the nearest sea cell is often 15 km off
// the shore, which made a city on the beach 15 km from the sea. Resolves to the distance, or null if it is not available.
async function loadCoastDistance(city) {
  try {
    const response = await request(coastUrl(city));
    if (!response.ok) throw new Error();
    const { distanceKm } = await response.json();
    if (city !== seaCity) return null;
    showSeaDistance(distanceKm);
    return distanceKm;
  } catch {
    return null;
  }
}

// The distance does not wait for NOAA. The server then finds the nearest sea cell (it can be a thousand kilometres
// away), which gives the temperature of the sea, and in a second, slower step works out the normal temperature for that
// spot and date. Same rule as for the air: inside the usual range (mean ± one standard deviation) is normal, outside it
// is X degrees off, counted from the nearest edge.
async function loadSea(city) {
  seaCity = city;
  seaDistanceEl.textContent = "looking for the sea…";
  inlandStateEl.textContent = "–"; // until the distance is known
  setSeaTemperature();
  setTone(seaTempCellEl, null); // the tone of the sea comes with its normal
  setTone(seaCompareCellEl, null);
  setSoundData({ seadistance: 100, seatempdeviation: 0 }); // until the coast is found the place counts as far from it
  const coast = loadCoastDistance(city);
  let haveTemperature = false;
  try {
    const response = await request(seaUrl(city), { signal: AbortSignal.timeout(25000) });
    if (!response.ok) throw new Error();
    const sea = await response.json();
    const haveCoast = (await coast) !== null;
    if (city !== seaCity) return;
    if (!sea.found) {
      if (!haveCoast) {
        seaDistanceEl.textContent = "none within about 2,500 km";
        inlandStateEl.textContent = "Far from the sea";
      }
      setSeaTemperature("–", "–", "–", "There is no sea within about 2,500 km, so there is no sea temperature.");
      return;
    }
    if (!haveCoast) showSeaDistance(sea.distanceKm); // NOAA's distance to its nearest sea cell is better than none

    const date = new Date(`${sea.date}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "long", timeZone: "UTC" });
    const temperature = tenth(sea.temperature);
    setSeaTemperature(
      `${temperature.toFixed(1)}°C`,
      "calculating…",
      "–",
      `Distance: to the nearest coast. Temperature: daily average for ${date}, about a day behind (NOAA OISST, a grid of 0.25°), at the nearest sea cell. “Normal” is the same date over ${NORMAL_PERIOD}.`,
    );
    haveTemperature = true;

    const normalResponse = await request(seaNormalUrl(sea), { signal: AbortSignal.timeout(60000) });
    if (!normalResponse.ok) throw new Error();
    const normal = await normalResponse.json();
    if (city !== seaCity) return;

    const low = tenth(normal.mean - normal.std);
    const high = tenth(normal.mean + normal.std);
    const off = tenth(Math.max(temperature - high, low - temperature, 0)); // 0 inside the range
    setSoundData({ seatempdeviation: off });
    let compare = "normal for this date";
    if (temperature > high) compare = `${tenth(temperature - high).toFixed(1)}°C warmer than normal`;
    else if (temperature < low) compare = `${tenth(low - temperature).toFixed(1)}°C colder than normal`;

    setWithRemark(seaNormalEl, `${tenth(normal.mean).toFixed(1)}°C`, `(usually ${low.toFixed(1)}°C to ${high.toFixed(1)}°C)`);
    seaCompareEl.textContent = compare;
    setTone(seaTempCellEl, deviationTone(off));
    setTone(seaCompareCellEl, deviationTone(off));
  } catch {
    const haveCoast = (await coast) !== null;
    if (city !== seaCity) return;
    if (haveTemperature) {
      seaNormalEl.textContent = "unavailable";
    } else if (haveCoast) {
      setSeaTemperature("unavailable");
    } else {
      seaDistanceEl.textContent = "unavailable";
    }
  }
}

const VIEWS = { intro: introView, info: infoView, begin: beginView, menu: menuView, try: tryView, pick: pickView, own: ownView, result: resultView, thanks: thanksView };

function showView(name) {
  const changed = name !== currentView; // a place that follows a place (the cruise) leaves the page where it is
  currentView = name;
  for (const [key, element] of Object.entries(VIEWS)) element.hidden = key !== name;
  // the title, the info page and the first page of the session stand outside the app, with no roll-out
  appEl.hidden = name === "intro" || name === "info" || name === "begin";
  // The roll-out ("Data +") is only there before and after the listening: on the menu and on the last page
  rolloutEl.hidden = !(name === "menu" || name === "thanks");
  // The bar is on the pages of try me and of a place (it has the way on once the time of the page is up: no time is counted
  // down on the screen); a part on its own has the way back to the menu in the bar, so the page of the listener's own city and
  // the list have the bar then, too
  const ownBar = name === "own" && !inSession;
  const listBar = name === "pick" && !inSession;
  barEl.hidden = !(name === "try" || name === "result" || ownBar || listBar);
  ownView.classList.toggle("with-bar", ownBar); // the page leaves room for the bar (see the stylesheet)
  pickView.classList.toggle("with-bar", listBar);
  // What the roll-out says about the sea and the planes of a place is only said on the page of a place
  for (const note of document.querySelectorAll(".place-note")) note.hidden = name !== "result";
  if (changed) {
    rolloutEl.open = false;
    window.scrollTo(0, 0);
    fadeTitle(name === "intro" ? TITLE_VOLUME : 0, 0.4); // the title page has its own sound, which goes with it
  }
  // The line of the city is ready to type in, as long as a keyboard is the way in (on a phone it would cover the page)
  if (name === "own" && matchMedia("(pointer: fine)").matches) input.focus({ preventScroll: true });
  updateSoundHint();
}

// ── Result page ───────────────────────────────────────────────────────────────

let openToken = 0; // the place opened last wins: a slower earlier one is dropped when it arrives
let shownCity = null; // the place on the screen

// Accepts a city or a promise of one. Resolves to true when the page of the place is on the screen. A quiet opening says
// nothing in the bar while it waits or when it fails (the cruise has the bar to itself). `nameColor` is the colour of the name
// of the place, which the cruise changes with every place, and then the name blinks once; the other pages keep it black.
async function openCity(cityOrPromise, { quiet = false, nameColor = null } = {}) {
  const token = ++openToken;
  if (!quiet) setStatus("Loading…");
  try {
    const city = await cityOrPromise;
    if (token !== openToken) return false;
    const [weather, air] = await Promise.all([fetchWeather(city), fetchAirQuality(city)]);
    if (token !== openToken) return false;
    renderCity(city, weather, air);
    placeEl.style.color = nameColor ?? "";
    loadNormal(city, weather);
    loadSea(city);
    watchPlanes(city);
    if (!quiet) setStatus("");
    showView("result");
    shownCity = city;
    if (nameColor) blink(placeEl);
    return true;
  } catch (error) {
    if (token !== openToken) return false;
    if (!quiet) setStatus(error instanceof TypeError ? "Can't reach the weather service." : error.message, true);
    return false;
  }
}

// ── Planes ────────────────────────────────────────────────────────────────────

// A blink: the element goes out for a moment and comes back. It is how a change of the planes shows. The first moments are
// still visible, so a number that keeps changing (a slider being dragged) stays readable and blinks once it settles. People
// who ask their system for less motion get no blink.
const blinks = new WeakMap();
function blink(element) {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  blinks.get(element)?.cancel();
  blinks.set(
    element,
    element.animate(
      [
        { opacity: 1, offset: 0, easing: "step-end" },
        { opacity: 0, offset: 0.4, easing: "step-end" },
        { opacity: 1, offset: 0.7 },
      ],
      { duration: 500 },
    ),
  );
}

// The count is on the page; when it was counted and where from are in the roll-out ("Data +"), like the other notes
function setPlanes(count, updated = "–", note = "") {
  const before = planesCountEl.textContent;
  planesCountEl.textContent = count;
  updatedNoteEl.textContent = updated === "–" ? "" : `Last updated ${updated}`;
  planesNoteEl.textContent = note;
  // A new count of the same place blinks (not the first one of a place, nor a failed update)
  if (/^\d+$/.test(before) && /^\d+$/.test(String(count)) && String(count) !== before) blink(planesCountEl);
}

function watchPlanes(city) {
  clearTimeout(planesTimer);
  planesCity = city;
  setPlanes("loading…");
  updatePlanes(city);
}

async function updatePlanes(city) {
  try {
    const response = await request(planesUrl(city));
    if (!response.ok) throw new Error();
    const planes = await response.json();
    if (city !== planesCity) return;
    // The plane count is the last piece of data the synth is given. The sound fades in when the first count of this
    // place arrives (so that the sound of the previous place is not heard on the new page)
    setSoundData({ planes: planes.count });
    showDataSound();
    setPlanes(
      planes.count,
      new Date().toLocaleTimeString("en-GB"),
      `Planes counted within ${planes.radiusKm} km of ${city.name}. Source: ${planes.source}.`,
    );
  } catch {
    if (city !== planesCity) return;
    setPlanes(
      location.protocol === "file:"
        ? "needs the server: run “node server.js” and open http://localhost:3000"
        : "no data, retrying…",
    );
  }
  planesTimer = setTimeout(() => updatePlanes(city), PLANES_REFRESH_MS);
}

// ── Hot / cold right now ──────────────────────────────────────────────────────

const extremesStatusEl = document.getElementById("extremes-status");
const extremesListEl = document.getElementById("extremes-list");
const EXTREMES_POLL_MS = 8000;

function formatAnomaly(anomaly) {
  return `${Math.abs(anomaly)}°C ${anomaly > 0 ? "warmer" : "colder"}`;
}

function renderExtremes(cities) {
  extremesListEl.replaceChildren(
    ...cities.map((city) => {
      const button = document.createElement("button");
      button.type = "button";

      const name = document.createElement("span");
      name.textContent = `${city.name}, ${city.country}`;
      const value = document.createElement("span");
      value.textContent = formatAnomaly(city.anomaly);
      button.append(name, value);
      button.title = `Right now ${city.now}°C, usually ${city.low}°C to ${city.high}°C at this hour`;

      button.addEventListener("click", () => chooseFromList(city));

      const item = document.createElement("li");
      item.append(button);
      return item;
    }),
  );
}

// The list is asked for as soon as the page opens, on the intro, so that it is ready when the listener comes to it. The
// server computes it in the background the first time (a few minutes), so we poll until it is ready, and try again if
// it fails: the study cannot go on without it.
let unusualCities = []; // the places of the list, the most unusual first
async function loadExtremes() {
  try {
    const response = await fetch("api/anomalies");
    if (!response.ok) throw new Error();
    const data = await response.json();

    if (data.status === "ready") {
      extremesStatusEl.textContent = "";
      unusualCities = data.unusual;
      renderExtremes(data.unusual);
      extremesListEl.hidden = false;
    } else if (data.status === "computing") {
      extremesStatusEl.textContent = `Working out what is normal for each city… ${data.done}/${data.total} (a few minutes, only now and then)`;
      setTimeout(loadExtremes, EXTREMES_POLL_MS);
    } else {
      throw new Error();
    }
  } catch {
    if (location.protocol === "file:") {
      extremesStatusEl.textContent = "This list needs the server: run “node server.js” and open http://localhost:3000";
      return;
    }
    extremesStatusEl.textContent = "The hot and cold list is unavailable right now, trying again…";
    setTimeout(loadExtremes, EXTREMES_POLL_MS);
  }
}

// ── Intro ─────────────────────────────────────────────────────────────────────

// The title is steady, two words made of letters, each letter in a span of its own. While the pointer is on a letter the letter
// is gone (it comes back when the pointer leaves), and that plays the patch of the title page (see "Sound"): a new sound each
// time. A mouse, a pen or a finger that lands on it all do it; a finger that is lifted has left, so the letter comes back.
function buildTitle() {
  TITLE_WORDS.forEach((text, index) => {
    if (index > 0) introTitleEl.append(" ");
    const word = document.createElement("span");
    word.className = "word";
    word.setAttribute("aria-hidden", "true");
    for (const character of text) {
      const letter = document.createElement("span");
      letter.className = "letter";
      letter.textContent = character;
      letter.addEventListener("pointerenter", () => {
        letter.classList.add("gone");
        triggerTitle(`letter ${character}`);
      });
      for (const type of ["pointerleave", "pointercancel"]) letter.addEventListener(type, () => letter.classList.remove("gone"));
      word.append(letter);
    }
    introTitleEl.append(word);
  });
}

// "start" leads to the info page, whose arrow leads to the menu. The first sound after the title is the one of the part
// chosen in the menu.
function openInfo() {
  showView("info");
}
startButton.addEventListener("click", () => navigate("/info"));
infoNext.addEventListener("click", goMenu);

// The first page of the listening session says what is going to happen in it, with the times of STUDY: nothing is counted down
// on the screen later (a count made the session feel like a game and pointed to what comes next), so the listener is told here.
// The page is written in index.html; the times in it are filled in from STUDY, so that the two cannot drift apart.
const NUMBER_WORDS = ["no", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"];
const words = (number) => NUMBER_WORDS[number] ?? String(number);

// 20 -> "20 seconds", 60 -> "a minute", 90 -> "a minute and a half", 360 -> "6 minutes"
function spoken(seconds) {
  if (seconds < 60) return `${seconds} seconds`;
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  const count = minutes === 1 ? "a minute" : `${minutes} minutes`;
  if (rest === 0) return count;
  if (rest === 30) return minutes === 1 ? "a minute and a half" : `${minutes} and a half minutes`;
  return `${count} ${rest} seconds`;
}

function fillSessionPlan() {
  const total = STUDY.learnSeconds + STUDY.places * STUDY.placeSeconds + STUDY.ownSeconds + STUDY.cruisePlaces * STUDY.cruisePlaceSeconds;
  const values = {
    total: spoken(Math.round(total / 60) * 60),
    learn: spoken(STUDY.learnSeconds),
    places: words(STUDY.places),
    place: spoken(STUDY.placeSeconds),
    morePlaces: words(STUDY.places - 1),
    own: spoken(STUDY.ownSeconds),
    cruise: spoken(STUDY.cruisePlaces * STUDY.cruisePlaceSeconds),
    cruisePlace: spoken(STUDY.cruisePlaceSeconds),
    cruisePlaces: words(STUDY.cruisePlaces),
  };
  for (const element of document.querySelectorAll("[data-study]")) element.textContent = values[element.dataset.study] ?? "";
}

function openBegin() {
  showView("begin");
}
beginNext.addEventListener("click", () => openTry()); // the session begins with try me, whose time starts now

// ── Sound ─────────────────────────────────────────────────────────────────────

// Four RNBO patches exported from Max (MIDIControl in the folder 261112, the others in 261110) make the sound: three play the data, and one the title page (see
// TITLE_PATCH_URL). The page feeds the three with the data of the place on the screen, in the units the page shows it in
// (the numbers are the inlets of the patches):
//
//   MIDIControl   in1 planes          in2 wind speed                        in3 air temperature     out1 ──▶ MIDI bytes ┐
//   AirSynth      in1 humidity        in2 air temperature deviation         MIDI inlet (the third) ◀─────────────────────┘
//   various       in1 air temperature deviation   in2 air quality   in3 wind speed   in4 planes
//                 in5 sea temperature deviation   in6 distance from the sea
//
// MIDIControl turns the plane count (and the weather) into a sequence of MIDI notes. It sends them out of "out1" as a
// stream of single bytes (144 47 50 means: note on, note 47, velocity 50; 144 47 0 switches note 47 off), so the page
// puts the bytes back together into MIDI messages and plays them on AirSynth. "various" is a synth of its own: it plays
// two recordings (a forest and the sea, from the media folder) and the data decide how it sounds. It has six outputs,
// three stereo pairs; with the pair of AirSynth that makes four, and each is a strip of a little mixer (see strips).
// The sound is heard on the pages of data and fades away with them: the "try me" page has the data in the listener's
// hands (all four instruments start off), and the page of a place plays the data of that place for the minutes it is
// listened to (see "The study"). The title page plays its own patch, each time the pointer comes onto a letter of the title,
// and it goes with the page.
// Opening the page with ?debug shows what goes in and out of the patches.
const PATCH_URLS = {
  control: "261112/MIDIControl261112_2.json",
  synth: "261110/AirSynth261110.json",
  various: "261110/various261110.json",
};

// The air quality goes into the sound as one of five steps, named as the European index names them (0 to 20 is good, 20 to
// 40 fair, 40 to 60 moderate, 60 to 80 poor, 80 to 100 very poor). "various" reads the index itself, from 0 to 100 (the
// steps 1 to 5 as numbers would all be "good" to it: measured), so each step is sent as the middle of its band.
const AIR_QUALITY_STEPS = [
  { name: "Good", send: 10 },
  { name: "Fair", send: 30 },
  { name: "Moderate", send: 50 },
  { name: "Poor", send: 70 },
  { name: "Very poor", send: 90 },
];

// Rhythm hammers faster the more wind there is and the worse the air is. To keep it from hammering (the user's rule), while
// the wind is above 30 km/h the air quality is held at 1 (good), whatever it is: in the sound on every page, on the try me
// page it is a slider that is grey and cannot be moved above 1, and on the page of a place the box of the air quality is
// grey. What the listener set, or what the place has, is kept, and comes back when the wind drops to 30 or less.
const AIR_QUALITY_HOLD = { windAbove: 30, at: 1 };
const airQualityIsHeld = () => soundData.windspeed > AIR_QUALITY_HOLD.windAbove;
const heldAirQuality = (step) => (airQualityIsHeld() ? Math.min(step, AIR_QUALITY_HOLD.at) : step);

// The lowest humidity that can be sent to AirSynth is 12 (the user's rule). The page still shows and asks for the real
// humidity, 0 to 100 %, and sends it scaled from the floor up: 0 % goes in as 12, 100 % as 100, the rest in a straight line.
const HUMIDITY_FLOOR = 12;
const humidityForSynth = (humidity) => HUMIDITY_FLOOR + (humidity * (100 - HUMIDITY_FLOOR)) / 100;

// Which data goes into which inlet of which patch (named as in PATCH_URLS). The range after the name is the one the
// patch is built for: a value outside it is held at the nearest end (a name with no range takes any number); a function
// after the range turns the value into what the inlet reads. The inlets are sent from the rightmost to the leftmost, as
// Max handles them, so for MIDIControl the plane count, without which it stays silent, comes last.
// Wind: MIDIControl's notes come faster the stronger the wind, their periods shrink faster and faster (the fastest note
// from 860 ms at 0 km/h to 93 ms at 40) and reach zero between 42 and 44 km/h, from where it sends thousands of MIDI
// messages a second and the page cannot keep up. So the wind is held at 40. Planes: from 1000 on MIDIControl has no
// third digit left and plays only its low note.
// Air temperature: MIDIControl (261112_2) sorts -6.65 to 35 °C into five registers 8.3 °C wide (anything colder plays the
// lowest one; the highest reaches note 103), and the digits of the plane count pick the notes in them. Anything warmer than
// 35 °C is not taken in at all: the register of the last temperature it did take goes on (the lowest one if there was none).
// The page sends the temperature as it is; holding it at 34.9 here would make the hottest places play the highest register.
const INLETS = {
  control: { in1: ["planes", 0, 999], in2: ["windspeed", 0, 40], in3: ["temperature"] },
  synth: { in1: ["humidity", 0, 100, humidityForSynth], in2: ["tempdeviation", 0, 4] },
  various: {
    in1: ["tempdeviation", 0, 4], // °C outside the usual range for the hour (0 = normal)
    in2: ["airquality", 1, 5, (step) => AIR_QUALITY_STEPS[Math.round(heldAirQuality(step)) - 1].send], // the index, 0 to 100
    in3: ["windspeed", 0, 40], // km/h
    in4: ["planes", 0, 700],
    in5: ["seatempdeviation", 0, 2], // °C outside the usual range for the date
    in6: ["seadistance"], // km, any number: the sea fades out by 200 km, and nothing blows up beyond or below
  },
};

// The loudness of AirSynth is not under control. It starts at a peak of about 0.007 and, while notes sound, its level
// grows by itself (by tens of decibels in a few seconds). So the output goes through a heavy compressor (everything
// above -40 dB is squeezed into a narrow band; the browser adds make-up gain for it), then the volume below, and
// finally a soft ceiling that the signal cannot get past.
// Set LEVELING to false to hear the patch exactly as it is (a patch that is really under control wants that).
const LEVELING = true;
const LEVELER = { threshold: -40, knee: 0, ratio: 20, attack: 0.003, release: 0.15 };
const MASTER_VOLUME = 1.5;
const CEILING = 0.7;
// "various" plays recordings, so it is as steady as they are: it stays at a peak of 0.02 to 0.1 and does not grow. It
// needs no leveling, only to be brought up to about the level of the compressed AirSynth. Its three pairs of outputs add
// up to what its one stereo output was, so each pair is brought up by the same amount.
const VARIOUS_VOLUME = 3;
// inLand plays when the sea is far, more than `km` away. On the "try me" page it is a switch of the distance from the sea:
// off puts the sea `near` km away, on `far` km.
const INLAND = { km: 200, near: 50, far: 300 };

// The four instruments, in the order they stand on the "try me" page (and the strips of the mixer are numbered): the
// audio each one is, the colour of its column and what stands under its name, row by row: the data it takes (named as in
// INLETS), a note, the switch of inLand, or nothing (null). A piece of data that the two instruments of a pair (Air and
// Rhythm, SeaBass and inLand) both take, in the same row, is one cell across the two of them: it is responsible for both.
// "various" has six outputs, that is three stereo pairs, and with the pair of AirSynth that makes four. Air is AirSynth,
// which plays what MIDIControl makes of the planes, the wind and the air temperature, so it takes those too. The others
// are the pairs of "various", in the order of its outputs: SeaBass, the second, follows the distance from the sea (that
// is measured); Rhythm takes the wind, the air temperature deviation and the air quality (the planes go into "various"
// all the same, from the cell of Air); inLand takes only the distance from the sea. Which pair is Rhythm and which is
// inLand is a guess from the names.
const INSTRUMENTS = [
  { name: "Air", audio: "synth", color: "#cfcfcf", data: ["planes", "windspeed", "tempdeviation", "temperature", "humidity"] },
  { name: "Rhythm", audio: 0, color: "#ffffff", data: ["airquality", "windspeed", "tempdeviation"] },
  {
    name: "SeaBass",
    audio: 1,
    color: "#78a9e6",
    data: [
      // measured: a low tone, quieter the farther the sea (almost gone by 200 km), with more overtones the farther off normal
      { note: "The closer the sea, the louder it plays. The further the temperature is from normal, the rougher it sounds." },
      "seadistance",
      "seatempdeviation",
    ],
  },
  {
    name: "inLand",
    audio: 2,
    color: "#b99a2e",
    data: [
      { note: `inLand switches on when you are more than ${INLAND.km} km from the sea.` },
      "seadistance",
      { switch: "seadistance" },
    ],
  },
];
// The mixer: each instrument is a strip with a volume and an on/off switch (the controls are on the "try me" page). A
// volume of DEFAULT_VOLUME gives the level the sound was set at; the volume works on a curve (its square), which is
// finer at the quiet end, up to 6 dB above that level.
const VARIOUS_PAIRS = 3;
const DEFAULT_VOLUME = 0.7;
// AirSynth is very quiet while it plays single notes (a note alone peaks at 0.0005; it takes seconds of playing for it to
// grow to 0.01 and more). Single notes are what a place with few planes gives it. So it goes into the compressor 26 dB
// louder: that brings the single notes up and still keeps the loud playing, where it has grown by itself, at the same
// level.
const SYNTH_VOLUME = 20;

// Created at once but suspended: browsers only let it start after a click (the one on "start" is the first)
const audioContext = new (window.AudioContext || window.webkitAudioContext)();
const leveler = audioContext.createDynamicsCompressor();
for (const [name, value] of Object.entries(LEVELER)) leveler[name].value = value; // they are AudioParams
const masterGain = audioContext.createGain();
masterGain.gain.value = MASTER_VOLUME;
// Soft ceiling: a tanh curve that is almost a straight line for small signals and flattens out below CEILING
const ceiling = audioContext.createWaveShaper();
ceiling.curve = Float32Array.from({ length: 2049 }, (_, i) => CEILING * Math.tanh((-1 + (2 * i) / 2048) / CEILING));
ceiling.oversample = "2x";
// Two gates fade the sound in and out between pages, one for AirSynth and one for "various". Both are closed on the
// intro, open with the "try me" page, and on the page of a place open when the first plane count of that place has
// arrived and fade out when its time is up.
const fadeGain = audioContext.createGain();
fadeGain.gain.value = 0;
const synthBoost = audioContext.createGain(); // AirSynth's level into the compressor (SYNTH_VOLUME)
synthBoost.gain.value = SYNTH_VOLUME;
const variousGain = audioContext.createGain();
variousGain.gain.value = 0;

// The strips of the mixer, one for each instrument. A strip is a gain and its settings.
const strips = INSTRUMENTS.map((instrument) => ({
  gain: audioContext.createGain(),
  trim: instrument.audio === "synth" ? 1 : VARIOUS_VOLUME, // brings the instrument to the level the sound was set at
  volume: DEFAULT_VOLUME,
  on: true,
}));
const stripLevel = (strip) => (strip.on ? strip.trim * 2 * strip.volume ** 2 : 0);
for (const strip of strips) strip.gain.gain.value = stripLevel(strip);

// The strip of the audio "synth" (AirSynth) or of a pair of "various" (0 to 2)
const stripOf = (audio) => strips[INSTRUMENTS.findIndex((instrument) => instrument.audio === audio)];

// A change is smoothed over a few milliseconds, so that it does not click
function updateStrip(strip) {
  strip.gain.gain.setTargetAtTime(stripLevel(strip), audioContext.currentTime, 0.02);
}

const synthStrip = stripOf("synth");
leveler.connect(synthStrip.gain);
synthStrip.gain.connect(fadeGain);
fadeGain.connect(masterGain);
for (let pair = 0; pair < VARIOUS_PAIRS; pair++) stripOf(pair).gain.connect(variousGain);
variousGain.connect(masterGain);
masterGain.connect(ceiling);
ceiling.connect(audioContext.destination);
synthBoost.connect(LEVELING ? leveler : synthStrip.gain);
const synthOutput = synthBoost; // where AirSynth is plugged in

const devices = { control: null, synth: null, various: null }; // MIDIControl, AirSynth and "various", as in PATCH_URLS
let soundData = {}; // the latest value of every kind of data, kept so that it can be sent once the patches have loaded
let sentSoundData = {}; // what each patch has been given: { control: { in1: ..., ... }, ... }
let midiBytes = []; // the MIDI message that is being put together from the bytes of "out1"
const midiStats = { bytes: 0, messages: 0, last: "–" }; // for the ?debug panel

function loadRnboScript(version) {
  return new Promise((resolve, reject) => {
    if (/^\d+\.\d+\.\d+-dev$/.test(version)) {
      reject(new Error("The patch was exported with a debug version of RNBO"));
      return;
    }
    const script = document.createElement("script");
    script.src = `https://c74-public.nyc3.digitaloceanspaces.com/rnbo/${encodeURIComponent(version)}/rnbo.min.js`;
    script.onload = resolve;
    script.onerror = () => reject(new Error(`Could not load rnbo.js ${version}`));
    document.body.append(script);
  });
}

// The runtime is loaded once, for whichever patch asks for it first (the title patch and the three of the data load side by side)
let rnboScript = null;
function loadRnbo(version) {
  if (window.RNBO) return Promise.resolve();
  rnboScript ??= loadRnboScript(version);
  return rnboScript;
}

// The title page has a patch of its own, nowwarming261111 (the export of 11 November, in the folder 261110; the first one,
// nowwarming261110, held its chords for 2.8 seconds): it plays a note when it is sent a message (the title does it each time
// the pointer comes onto a letter). Measured: it has one inlet, "in1", two outputs (a stereo pair, the right one about 40 ms
// behind the left), no data and no MIDI; it does not read what it is sent (a number, a list or nothing all do the same), it
// picks the notes itself, two or three from a scale, new ones each time. Each note is short: about 120 ms, falling away at
// once (a little longer on the right). Notes sent close together (30 ms apart) overlap, and the level does not add up: the
// peak stays at 2.0, twice the full scale of the sound card (the patch is not under control), so the page brings it down with
// the gain below, which also fades it out when the title page is left.
// It is loaded apart from the other three, so that one of them missing does not take the other sound down.
const TITLE_PATCH_URL = "261110/nowwarming261111.json";
const TITLE_VOLUME = 0.1; // the peak of 2.0 is 0.2 here, and 0.3 after the master gain
const titleGain = audioContext.createGain();
titleGain.gain.value = TITLE_VOLUME;
titleGain.connect(masterGain);
let titleDevice = null;
const titleStats = { triggers: 0, last: "–" }; // for the ?debug panel

async function setupTitleSound() {
  try {
    const patcher = await fetch(TITLE_PATCH_URL).then((response) => response.json());
    await loadRnbo(patcher.desc.meta.rnboversion);
    titleDevice = await RNBO.createDevice({ context: audioContext, patcher });
    titleDevice.node.connect(titleGain);
  } catch (error) {
    console.warn("The sound of the title is unavailable:", error);
  }
}

// `what` says what it was (for the ?debug panel). Only while the title is on the screen, and only when the browser lets the
// sound run: before the first click or key press of the page it is suspended, and messages sent now would pile up and play
// all at once when it starts.
function triggerTitle(what) {
  if (!titleDevice || audioContext.state !== "running" || currentView !== "intro") return;
  titleDevice.scheduleEvent(new RNBO.MessageEvent(RNBO.TimeNow, "in1", [1]));
  titleStats.triggers++;
  titleStats.last = what;
}

// Out when the title page is left, back if it is ever shown again
function fadeTitle(target, seconds) {
  const now = audioContext.currentTime;
  titleGain.gain.cancelScheduledValues(now);
  titleGain.gain.setTargetAtTime(target, now, seconds / 3);
}

async function setupSound() {
  try {
    const patchers = await Promise.all(
      Object.values(PATCH_URLS).map((url) => fetch(url).then((response) => response.json())),
    );
    await loadRnbo(patchers[0].desc.meta.rnboversion);
    const created = await Promise.all(patchers.map((patcher) => RNBO.createDevice({ context: audioContext, patcher })));
    Object.keys(PATCH_URLS).forEach((name, index) => (devices[name] = created[index]));

    devices.synth.node.connect(synthOutput);
    // The outputs of "various" are pairs (1+2, 3+4, 5+6), one strip of the mixer each
    const outputs = devices.various.numOutputChannels;
    if (outputs !== 2 * VARIOUS_PAIRS) console.warn(`"various" has ${outputs} outputs, ${2 * VARIOUS_PAIRS} were expected`);
    const splitter = audioContext.createChannelSplitter(outputs);
    devices.various.node.connect(splitter);
    for (let pair = 0; pair < Math.min(VARIOUS_PAIRS, Math.floor(outputs / 2)); pair++) {
      const merger = audioContext.createChannelMerger(2);
      splitter.connect(merger, 2 * pair, 0);
      splitter.connect(merger, 2 * pair + 1, 1);
      merger.connect(stripOf(pair).gain);
    }
    devices.control.messageEvent.subscribe(receiveFromControl);
    sendSoundData(); // data that arrived while the patches were loading
  } catch (error) {
    // The page works without sound
    console.warn("Sound is unavailable:", error);
    return;
  }

  // The recordings "various" plays (the patch lists them, in the media folder next to it). Without them it would be mute.
  try {
    const folder = PATCH_URLS.various.slice(0, PATCH_URLS.various.lastIndexOf("/"));
    const recordings = devices.various.dataBufferDescriptions.map(({ id, file }) => ({ id, file: `${folder}/media/${file}` }));
    const results = await devices.various.loadDataBufferDependencies(recordings);
    for (const result of results.filter((item) => item.type !== "success")) console.warn("A recording did not load:", result);
  } catch (error) {
    console.warn("The recordings could not be loaded:", error);
  }
}

// Browsers only let the sound start after a click, a tap or a key press, and not after the pointer has only moved: so the
// title, which plays when the pointer touches a letter, is silent until the first click or key press anywhere on the page
// (in the browser of the Claude app it runs at once). Each of them tries, whenever the sound is not running: a touch only
// counts when the finger comes up, so a try that is too early must not be the last one (nor must it be when the system
// stops the sound later, as phones do).
const UNLOCK_EVENTS = ["pointerdown", "pointerup", "click", "touchend", "keydown"];
function unlockSound() {
  if (audioContext.state !== "running") audioContext.resume();
}
for (const type of UNLOCK_EVENTS) document.addEventListener(type, unlockSound, { capture: true });

// A page that is opened straight from its address has no click behind it, and the browser keeps the sound off until the first
// click or key press, so a page that starts by itself (the cruise) would play silently: its bar says so until the sound is on.
function updateSoundHint() {
  barSoundEl.hidden = !(audioContext.state !== "running" && currentView === "result");
}
audioContext.addEventListener("statechange", updateSoundHint);

// The data of the place on the screen goes into the inlets (see INLETS), each one only when it changes
function setSoundData(values) {
  Object.assign(soundData, values);
  sendSoundData();
}

function sendSoundData() {
  for (const [patch, inlets] of Object.entries(INLETS)) {
    const device = devices[patch];
    if (!device) continue;
    for (const tag of Object.keys(inlets).reverse()) {
      const [name, low = -Infinity, high = Infinity, convert = (number) => number] = inlets[tag];
      if (soundData[name] === undefined) continue;
      const value = convert(Math.min(Math.max(soundData[name], low), high));
      if (value === sentSoundData[patch]?.[tag]) continue;
      device.scheduleEvent(new RNBO.MessageEvent(RNBO.TimeNow, tag, [value]));
      (sentSoundData[patch] ??= {})[tag] = value;
    }
  }
}

// Everything MIDIControl sends out arrives here; the bytes of "out1" are put back together into MIDI messages
function receiveFromControl(event) {
  if (event.tag !== "out1") return; // it also prints "valout" and "bangout" (its own debugging)
  for (const value of [event.payload].flat()) receiveMidiByte(value);
}

function receiveMidiByte(byte) {
  midiStats.bytes++;
  if (byte >= 0x80) midiBytes = [byte]; // a status byte starts a new message
  else if (midiBytes.length) midiBytes.push(byte); // data bytes complete it (the status stays: running status)
  else return;

  const status = midiBytes[0];
  const length = status >= 0xc0 && status < 0xe0 ? 2 : 3; // program change and channel pressure have one data byte
  if (midiBytes.length < length) return;

  // RNBO takes milliseconds on the audio clock; the message plays as soon as it arrives
  devices.synth.scheduleEvent(new RNBO.MIDIEvent(audioContext.currentTime * 1000, 0, midiBytes));
  midiStats.messages++;
  midiStats.last = midiBytes.join(" ");
  midiBytes = [status];
}

function fadeSound(target, seconds) {
  const now = audioContext.currentTime;
  for (const gate of [fadeGain, variousGain]) {
    gate.gain.cancelScheduledValues(now);
    gate.gain.setValueAtTime(gate.gain.value, now);
    gate.gain.linearRampToValueAtTime(target, now + Math.max(seconds, 0.01));
  }
}

// A page of a place is showing, its time is not up, and its plane count has arrived: the synth is heard
function showDataSound() {
  if (currentView !== "result" || !listening) return;
  fadeSound(1, 0.05);
}

// The page of data goes away, or its time is up: the sound fades out
function hideDataSound(fadeSeconds) {
  fadeSound(0, fadeSeconds);
}

// ?debug: a small panel with what goes in and out of the patches, to see at a glance whether the data arrives,
// whether MIDIControl answers with notes and whether AirSynth and "various" make any sound (the output level is the
// peak of the last moments, straight from the patch, before the page's own leveling and volume)
function startDebugPanel() {
  const panel = document.createElement("pre");
  panel.style.cssText = "position:fixed;left:8px;top:8px;z-index:99;margin:0;padding:6px 8px;font:11px/1.4 monospace;"
    + "color:#000;background:rgba(255,255,255,0.92);border:1px solid #000;pointer-events:none;white-space:pre";
  document.body.append(panel);

  // A level meter on every output of a patch, plugged in once the patch has loaded. It gives the level of each pair.
  const makeMeter = (patch, outputs) => {
    const splitter = audioContext.createChannelSplitter(outputs);
    const channels = Array.from({ length: outputs }, (_, channel) => {
      const analyser = audioContext.createAnalyser();
      analyser.fftSize = 1024;
      splitter.connect(analyser, channel);
      return { analyser, samples: new Float32Array(1024), level: 0 };
    });
    let plugged = false;
    return () => {
      if (devices[patch] && !plugged) {
        devices[patch].node.connect(splitter);
        plugged = true;
      }
      for (const channel of channels) {
        channel.analyser.getFloatTimeDomainData(channel.samples);
        const peak = channel.samples.reduce((max, value) => Math.max(max, Math.abs(value)), 0);
        channel.level = Math.max(peak, channel.level * 0.9); // falls slowly, so that short notes show
      }
      return Array.from({ length: outputs / 2 }, (_, pair) => `L ${channels[2 * pair].level.toFixed(4)}   R ${channels[2 * pair + 1].level.toFixed(4)}`);
    };
  };
  const meters = { synth: makeMeter("synth", 2), various: makeMeter("various", 2 * VARIOUS_PAIRS) };

  setInterval(() => {
    const files = Object.entries(PATCH_URLS).map(([patch, url]) => `${patch.padEnd(8)} ${url.split("/").pop()}  ${devices[patch] ? "loaded" : "loading…"}`);
    files.push(`${"title".padEnd(8)} ${TITLE_PATCH_URL.split("/").pop()}  ${titleDevice ? "loaded" : "loading…"}`);
    const inlets = Object.entries(INLETS).map(([patch, tags]) => {
      const values = Object.entries(tags).map(([tag, [name]]) => `${tag} ${name} ${sentSoundData[patch]?.[tag] ?? "–"}`);
      return `${patch.padEnd(8)} ${values.join("   ")}`;
    });
    panel.textContent = [
      ...files,
      `audio    ${audioContext.state}, sound gates: AirSynth ${fadeGain.gain.value.toFixed(2)}, various ${variousGain.gain.value.toFixed(2)}`,
      ...inlets,
      `title    ${titleStats.triggers} triggers, last: ${titleStats.last}, gain ${titleGain.gain.value.toFixed(2)}`,
      `out1     ${midiStats.bytes} bytes → ${midiStats.messages} MIDI messages, last: ${midiStats.last}`,
      `mixer    ${strips.map((strip, index) => `${INSTRUMENTS[index].name} ${strip.on ? "on" : "off"} ${strip.volume.toFixed(2)}`).join("   ")}`,
      `AirSynth output (${INSTRUMENTS.find((instrument) => instrument.audio === "synth").name})  ${meters.synth()[0]}`,
      ...meters.various().map((levels, pair) => `various pair ${pair + 1} (${INSTRUMENTS.find((instrument) => instrument.audio === pair).name})  ${levels}`),
    ].join("\n");
  }, 150);
}

// ── Try me ────────────────────────────────────────────────────────────────────

// The data the sound is made of (the names are the ones INLETS and INSTRUMENTS use): the range of each, which is the
// range the patches are built for, the range of its slider and the number it starts at. A field takes only numbers in
// its range, and a range with no end takes any number: the distance from the sea does, and its slider goes from 0 to 400,
// past the 200 km where the sea is gone and inLand comes in. The air quality is a step slider: its steps have names.
const TRY_DATA = {
  planes: { label: "Planes in the air", unit: "", min: 0, max: 700, step: 1, start: 120 },
  windspeed: { label: "Wind speed", unit: "km/h", min: 0, max: 40, step: 1, start: 10 },
  temperature: { label: "Air temperature", unit: "°C", min: -30, max: 45, step: 0.1, start: 15 },
  humidity: { label: "Humidity", unit: "%", min: 0, max: 100, step: 1, start: 60 },
  tempdeviation: { label: "Air temperature off normal", unit: "°C", min: 0, max: 4, step: 0.1, start: 0 },
  airquality: { label: "Air quality (EAQI)", unit: "", min: 1, max: 5, step: 1, start: 2, steps: AIR_QUALITY_STEPS.map((step) => step.name) },
  seatempdeviation: { label: "Sea temperature off normal", unit: "°C", min: 0, max: 2, step: 0.1, start: 0.5 },
  seadistance: { label: "Distance from the sea", unit: "km", min: -Infinity, max: Infinity, slider: [0, 400], step: 1, start: INLAND.near },
};

const tryColumnsEl = document.getElementById("try-columns");
// The switches and sliders of each strip of the mixer (those of the try me page, and those on the page of a place: an
// instrument can be in more than one column there), in the order of INSTRUMENTS
const stripControls = INSTRUMENTS.map(() => []);
// Piece of data → what shows it: every field, slider or switch has a `show(value)` that puts a number into it (the same
// piece can stand under more than one instrument)
const dataControls = new Map();
let datumCount = 0; // gives every field its own id

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

// "0 to 700 km/h", "1 good to 5 very poor" for steps, or "km, any number" for a field with no range
const rangeText = ({ min, max, unit, steps }) => {
  if (steps) return `${min} ${steps[0].toLowerCase()} to ${max} ${steps[steps.length - 1].toLowerCase()}`;
  if (Number.isFinite(min) || Number.isFinite(max)) return `${min} to ${max}${unit ? ` ${unit}` : ""}`;
  return unit ? `${unit}, any number` : "any number";
};

// Shows the state of a strip in every switch and slider of it (on the try me page and on the page of a place): the label of
// the switch ("on" or "off") and the position of the slider
function showStrip(index) {
  const { on, volume } = strips[index];
  for (const { toggle, slider } of stripControls[index]) {
    toggle.textContent = on ? "on" : "off";
    toggle.setAttribute("aria-pressed", String(on));
    slider.value = volume;
  }
}

// The switch and the volume of an instrument: the listener can turn it off, or down.
function buildStripControls(index) {
  const strip = strips[index];

  const toggle = document.createElement("button");
  toggle.type = "button";
  toggle.className = "strip-toggle";
  toggle.addEventListener("click", () => {
    strip.on = !strip.on;
    showStrip(index);
    updateStrip(strip);
  });

  const slider = document.createElement("input");
  slider.type = "range";
  [slider.min, slider.max, slider.step] = [0, 1, 0.01];
  slider.setAttribute("aria-label", `Volume of ${INSTRUMENTS[index].name}`);
  slider.addEventListener("input", () => {
    strip.volume = Number(slider.value);
    showStrip(index);
    updateStrip(strip);
  });

  stripControls[index].push({ toggle, slider });
  showStrip(index);
  return { toggle, slider };
}

// The page of a place is the table of the try me page, with the data of the place under the instruments: the same colours,
// and the same heading and mixer for each instrument (its number and name, its switch and volume). The cells of the data are in
// index.html, filled in as the data comes; this makes the rest: the colours behind the columns, and the headings and mixers.
// The weather is Air's, the planes are Air's too (Air is one column with two under it: the weather on the left, the planes
// on the right), the air quality is Rhythm's, the sea is SeaBass's and inLand's (the distance is both of theirs, the rest
// SeaBass's). An instrument is one, whatever the page: its switch and volume move together on every page. What is switched
// off or down stays so from place to place.
const PLACE_AREAS = ["air", "rhythm", "seabass", "inland"]; // the instruments, in the order of INSTRUMENTS

function buildPlaceTable() {
  const table = document.getElementById("place-columns");
  const [air, rhythm, seaBass, inLand] = INSTRUMENTS;
  table.style.setProperty("--tint-air", air.color);
  table.style.setProperty("--tint-seabass", seaBass.color);
  table.style.setProperty("--tint-inland", inLand.color);

  const nodes = [];
  // the colours behind the columns (Air has two: the weather and the planes)
  for (const [name, instrument] of [["weather", air], ["planes", air], ["air", rhythm], ["seabass", seaBass], ["inland", inLand]]) {
    const layer = document.createElement("div");
    layer.className = `tint tint-${name}`;
    layer.style.setProperty("--tint", instrument.color);
    nodes.push(layer);
  }
  // the heading and the mixer of each instrument; Air's go across its two columns
  INSTRUMENTS.forEach((instrument, index) => {
    const area = PLACE_AREAS[index];
    const { head, mix } = buildHeading(instrument, index);
    head.classList.add("pt", `pt-head-${area}`);
    head.style.setProperty("--area", `h-${area}`);
    mix.classList.add("pt");
    mix.style.setProperty("--area", `m-${area}`);
    if (area === "air") {
      for (const cell of [head, mix]) {
        cell.classList.add("pt-wide");
        cell.style.setProperty("--tint", instrument.color);
      }
    }
    nodes.push(head, mix);
  });
  table.prepend(...nodes);
}

// Sets a piece of data: every field, slider and switch that shows it shows the new number (but the one it came from,
// which the user is using), and the sound gets it. A change of the planes blinks in every field that shows them.
function setDatum(name, value, source) {
  const controls = dataControls.get(name);
  const changed = soundData[name] !== value;
  for (const control of controls) if (control !== source) control.show(value);
  setSoundData({ [name]: value });
  if (changed && name === "planes") for (const { field } of controls) blink(field);
  if (name === "windspeed") showAirQualityLimit(); // the wind holds the air quality, or lets it go
  refreshTones();
}

// The tones of the figures of the try me page (as on the page of a place): how far off normal the air temperature and the sea
// temperature are (green, yellow, burgundy), and how good the air is. The air temperature itself is not good or bad as a
// number, so it takes the tone of how far off normal it is, as on the page of a place. Each piece of data here is the one
// whose tone it takes and the way the tone is worked out from it.
const TRY_TONES = {
  tempdeviation: ["tempdeviation", deviationTone],
  temperature: ["tempdeviation", deviationTone],
  seatempdeviation: ["seatempdeviation", deviationTone],
  airquality: ["airquality", airQualityStepTone],
};

function refreshTones() {
  for (const [name, [source, toneOf]] of Object.entries(TRY_TONES)) {
    const value = soundData[source];
    for (const control of dataControls.get(name) ?? []) control.setTone?.(value === undefined ? null : toneOf(value));
  }
}

// The air quality of the try me page follows the wind (see AIR_QUALITY_HOLD)
function showAirQualityLimit() {
  const held = airQualityIsHeld();
  for (const control of dataControls.get("airquality") ?? []) control.hold?.(held);
}

// A piece of data under an instrument: its name, its range, a field to type in and a slider to drag. A step slider also
// shows the name of the step it is on, and has a mark for each step.
function buildDatum(name) {
  const item = TRY_DATA[name];
  const id = `try-datum-${datumCount++}`;
  const cell = document.createElement("div");
  cell.className = "datum";

  const label = document.createElement("label");
  label.htmlFor = id;
  label.textContent = item.label;

  const range = document.createElement("span");
  range.className = "datum-range";
  range.textContent = rangeText(item);

  const field = document.createElement("input");
  field.id = id;
  field.type = "number";
  if (Number.isFinite(item.min)) field.min = item.min;
  if (Number.isFinite(item.max)) field.max = item.max;
  field.step = item.step;
  field.inputMode = item.steps ? "numeric" : "decimal";

  const slider = document.createElement("input");
  slider.type = "range";
  [slider.min, slider.max] = item.slider ?? [item.min, item.max];
  slider.step = item.step;
  slider.setAttribute("aria-label", `${item.label}, slider`);

  const value = document.createElement("div");
  value.className = "datum-value";
  value.append(field);
  let lane = slider;
  let stepName = null;
  if (item.steps) {
    stepName = document.createElement("span");
    stepName.className = "datum-step";
    value.append(stepName);
    const marks = document.createElement("span");
    marks.className = "steps-marks";
    marks.setAttribute("aria-hidden", "true");
    marks.append(...item.steps.map(() => document.createElement("span")));
    lane = document.createElement("div");
    lane.className = "steps";
    lane.append(slider, marks);
  }

  // Everything but the field, which the user may be typing in, follows the number
  const follow = (number) => {
    slider.value = number;
    if (stepName) stepName.textContent = item.steps[Math.round(number) - 1] ?? "";
  };

  // A number that is typed is not sent digit by digit (the sound would follow every one): it is sent when the user
  // presses Enter, or when TYPED_SEND_MS have passed since the last key. Until then the line under the field is dashed.
  // A number that is dragged on the slider is sent at once.
  let typedTimer = null;
  const cancelTyped = () => {
    clearTimeout(typedTimer);
    typedTimer = null;
    field.classList.remove("pending");
  };
  const control = {
    field,
    show(number) {
      cancelTyped(); // another control has set the number, the one that was typed here is not the one that counts
      field.value = number;
      follow(number);
    },
    cancelTyped,
    setTone: (tone) => setTone(cell, cell.classList.contains("held") ? null : tone), // a held air quality has none
  };
  if (name === "airquality") {
    // While the wind holds the air quality (see AIR_QUALITY_HOLD) its cell is grey, the field and the slider cannot be used
    // and show the step it is held at; let go, they show again what the listener had set.
    control.hold = (held) => {
      cancelTyped();
      cell.classList.toggle("held", held);
      if (held) setTone(cell, null);
      field.disabled = held;
      slider.disabled = held;
      // (short enough for one line in the narrowest cell, so that the rows of the table do not move when it is shown)
      range.textContent = held ? `Held at ${AIR_QUALITY_HOLD.at}: wind > ${AIR_QUALITY_HOLD.windAbove} km/h` : rangeText(item);
      const number = held ? Math.min(soundData[name] ?? item.start, AIR_QUALITY_HOLD.at) : (soundData[name] ?? item.start);
      field.value = number;
      follow(number);
    };
  }
  if (!dataControls.has(name)) dataControls.set(name, []);
  dataControls.get(name).push(control);

  // A step slider takes whole steps only
  const held = (number) => clamp(item.steps ? Math.round(number) : number, item.min, item.max);
  const readable = (text) => text.trim() !== "" && !Number.isNaN(Number(text));

  // Sends the typed number, held to the range. The field is tidied when it was held, or when the user is done (Enter);
  // a blank one is left alone while the user may still be typing, and goes back to the number that counts on Enter.
  const sendTyped = (done) => {
    cancelTyped();
    if (!readable(field.value)) {
      if (done) field.value = soundData[name];
      return;
    }
    const number = Number(field.value);
    const value = held(number);
    if (done || value !== number) field.value = value;
    follow(value);
    setDatum(name, value, control);
  };
  field.addEventListener("input", () => {
    clearTimeout(typedTimer);
    typedTimer = setTimeout(() => sendTyped(false), TYPED_SEND_MS);
    field.classList.add("pending");
  });
  field.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && typedTimer !== null) sendTyped(true);
  });
  // Leaving the field: a blank or unreadable one goes back to the number that counts, a readable one shows how it is held
  field.addEventListener("change", () => {
    if (!readable(field.value)) {
      cancelTyped();
      field.value = soundData[name];
    } else if (typedTimer !== null) {
      field.value = held(Number(field.value));
    }
  });
  slider.addEventListener("input", () => {
    control.show(Number(slider.value));
    setDatum(name, Number(slider.value), control);
  });

  cell.append(label, range, value, lane);
  return cell;
}

// What an instrument says about itself, in the row of a piece of data
function buildNote(text) {
  const cell = document.createElement("div");
  cell.className = "datum datum-note";
  const paragraph = document.createElement("p");
  paragraph.textContent = text;
  cell.append(paragraph);
  return cell;
}

// The switch of inLand: the distance from the sea, in two positions. On is far (more than INLAND.km), off is near. It
// shows the same distance as the field and the slider under SeaBass, and moves them.
function buildSwitch(name) {
  const id = `try-datum-${datumCount++}`;
  const cell = document.createElement("div");
  cell.className = "datum";

  const label = document.createElement("label");
  label.htmlFor = id;
  label.textContent = "Far from the sea";

  const range = document.createElement("span");
  range.className = "datum-range";
  range.textContent = `0 or 1: 1 is more than ${INLAND.km} km`;

  const toggle = document.createElement("button");
  toggle.id = id;
  toggle.type = "button";
  toggle.className = "strip-toggle";

  let far = false;
  const control = {
    show(distance) {
      far = distance > INLAND.km;
      toggle.textContent = far ? `1 · more than ${INLAND.km} km` : `0 · up to ${INLAND.km} km`;
      toggle.setAttribute("aria-pressed", String(far));
    },
  };
  toggle.addEventListener("click", () => {
    const distance = far ? INLAND.near : INLAND.far;
    control.show(distance);
    setDatum(name, distance, control);
  });
  if (!dataControls.has(name)) dataControls.set(name, []);
  dataControls.get(name).push(control);

  cell.append(label, range, toggle);
  return cell;
}

// A row under an instrument: a piece of data (its name), a note ({ note }) or a switch ({ switch })
const buildRow = (entry) => (typeof entry === "string" ? buildDatum(entry) : entry.note ? buildNote(entry.note) : buildSwitch(entry.switch));

// Puts a cell in the table of the "try me" page, for the stylesheet: --col and --span are its columns (from the first
// instrument to the last) and --row its row (1 is the heading, 2 the mixer, the data from 3 on); --col2 and --row2 are the
// same where the columns wrap into two bands of two instruments, one under the other
function placeCell(element, first, last, row, rows) {
  element.style.setProperty("--col", first + 1);
  element.style.setProperty("--span", last - first + 1);
  element.style.setProperty("--row", row);
  element.style.setProperty("--col2", (first % 2) + 1);
  element.style.setProperty("--row2", Math.floor(first / 2) * rows + row);
}

// The heading of an instrument (its number and name) and its mixer (its switch and volume), the same on the try me page and
// on the page of a place
function buildHeading(instrument, index) {
  const head = document.createElement("div");
  head.className = "instrument-head";
  const number = document.createElement("p");
  number.className = "instrument-number";
  number.textContent = index + 1;
  const name = document.createElement("p");
  name.className = "instrument-name";
  name.textContent = instrument.name;
  head.append(number, name);

  const { toggle, slider } = buildStripControls(index);
  const mix = document.createElement("div");
  mix.className = "instrument-mix";
  mix.append(toggle, slider);
  return { head, mix };
}

// The table: the instruments are its columns (the colour of each is a layer behind it), each with its number and name and
// its switch and volume, and below them the rows of INSTRUMENTS. A piece of data that both instruments of a pair take, in
// the same row, is one cell across the two, with the colours of both behind it.
function buildTry() {
  const rows = 2 + Math.max(...INSTRUMENTS.map((instrument) => instrument.data.length));
  tryColumnsEl.style.setProperty("--rows", rows);
  const place = (element, first, last, row) => placeCell(element, first, last, row, rows);

  INSTRUMENTS.forEach((instrument, index) => {
    const layer = document.createElement("div");
    layer.className = "tint";
    layer.style.setProperty("--tint", instrument.color);
    layer.dataset.band = Math.floor(index / 2);
    place(layer, index, index, 1);
    tryColumnsEl.append(layer);
  });

  INSTRUMENTS.forEach((instrument, index) => {
    const { head, mix } = buildHeading(instrument, index);
    head.classList.add("try-cell");
    mix.classList.add("try-cell");
    place(head, index, index, 1);
    place(mix, index, index, 2);
    tryColumnsEl.append(head, mix);
  });

  for (let row = 0; row < rows - 2; row++) {
    INSTRUMENTS.forEach((instrument, index) => {
      const entry = instrument.data[row];
      if (entry == null) return;
      const named = typeof entry === "string";
      if (named && index % 2 === 1 && INSTRUMENTS[index - 1].data[row] === entry) return; // it is in the cell before it
      const merged = named && index % 2 === 0 && INSTRUMENTS[index + 1]?.data[row] === entry;
      const cell = buildRow(entry);
      cell.classList.add("try-cell");
      if (merged) {
        cell.classList.add("datum-wide");
        cell.style.background = `linear-gradient(to right, ${instrument.color} 50%, ${INSTRUMENTS[index + 1].color} 50%)`;
      }
      place(cell, index, merged ? index + 1 : index, row + 3);
      tryColumnsEl.append(cell);
    });
  }
}

// The page opens with every piece of data at its starting number, and the sound ready for them. Every instrument starts
// off: the listener switches on the ones to hear. In the listening session the page has its time (not shown on the screen),
// and when it is up the bar says that the listener can go on; chosen on its own in the menu, the page has no time limit and
// the bar says "menu".
function openTry() {
  for (const [name, item] of Object.entries(TRY_DATA)) {
    for (const control of dataControls.get(name) ?? []) control.show(item.start);
  }
  resetStrips(false);
  showView("try");
  setSoundData(Object.fromEntries(Object.entries(TRY_DATA).map(([name, item]) => [name, item.start])));
  showAirQualityLimit(); // the wind starts low, so the air quality is free (it may have been held when the page was left)
  refreshTones();
  fadeSound(1, 0.3);
  if (inSession) {
    startCountdown(STUDY.learnSeconds, () => setBar("You can go on", "next", leaveTry));
  } else {
    stopCountdown();
    setBar("", "menu", goMenu);
  }
}

// The mixer goes back to the volume the sound was set at, with every instrument on (the places play the full mix) or off
// (the try me page starts silent)
function resetStrips(on = true) {
  strips.forEach((strip, index) => {
    strip.on = on;
    strip.volume = DEFAULT_VOLUME;
    showStrip(index);
    updateStrip(strip);
  });
}

// On to the places: the sound of the numbers that were played fades out, and the places have their own
function leaveTry() {
  // A number that was typed and is still waiting is dropped: it must not go into the sound of a place
  for (const controls of dataControls.values()) for (const control of controls) control.cancelTyped?.();
  fadeSound(0, 0.2);
  setTimeout(() => resetStrips(true), 300); // once nothing can be heard, so that an output that was switched off does not blip back
  showView("pick");
}

// ── The menu ──────────────────────────────────────────────────────────────────

// After the title the listener chooses. "START LISTENING SESSION" goes through the whole study, page after page, with the
// time of each (see "The study"). The other four are parts of it on their own: try me, the list of places, the listener's own
// city, and the cruise (a new place every 20 seconds). A part on its own has no time limit: its bar says "menu" all the time, and "menu"
// takes the listener back here and stops what is playing.
function openMenu() {
  stopStudy();
  inSession = false;
  menuStatusEl.textContent = "";
  showView("menu");
}

// Each of them goes to its address (see "Addresses")
document.getElementById("menu-session").addEventListener("click", () => navigate("/session"));
document.getElementById("menu-own").addEventListener("click", () => navigate("/city"));
document.getElementById("menu-try").addEventListener("click", () => navigate("/tryme"));
document.getElementById("menu-pick").addEventListener("click", () => navigate("/list"));
document.getElementById("menu-cruise").addEventListener("click", () => navigate("/cruise"));

// ── Addresses ─────────────────────────────────────────────────────────────────

// Every part of the site has an address of its own (nowwarming.com/tryme and so on), so that it can be linked to, typed into the
// address bar and left with the back button. The whole listening session is one address, /session: it opens with a page that
// says what is going to happen in it, and the pages it goes through after that (try me, the list, the places, the listener's
// own city, the cruise) are not addresses of their own, because the session is not to be started in the middle; its address
// stays in the bar all along (only the thanks at the end take the place of it: /thanks). The other addresses are the parts of
// the menu on their own (try me, the list, input your city, the cruise: no time limit), the title, the info page and the menu. The server
// answers each of them with this same page (PAGES in server.js), and the page opens what the address names. Keep the two lists
// the same.
const ROUTES = {
  "/": () => showView("intro"),
  "/info": () => openInfo(),
  "/menu": () => openMenu(),
  "/session": () => {
    inSession = true;
    openBegin(); // its arrow goes on to try me
  },
  "/tryme": () => openTry(),
  "/list": () => {
    resetStrips(true);
    openList();
  },
  "/city": () => {
    resetStrips(true); // the places play the full mix, whatever try me left switched off
    openOwn();
  },
  "/cruise": () => {
    resetStrips(true);
    startCruise();
  },
  "/thanks": () => openThanks(),
};

// The address this copy of the site lives under ("/finalversion"; "" if it is ever moved to the root), read from <base href>
const BASE = new URL(document.baseURI).pathname.replace(/\/+$/, "");

// The address in the bar as a name in ROUTES: no closing slash, no capitals; what is not a page of the site is the title
function currentPath() {
  const path = location.pathname.slice(BASE.length).replace(/\/+$/, "").toLowerCase() || "/";
  return Object.hasOwn(ROUTES, path) ? path : "/";
}

// Opens the page of an address from nothing: whatever was going on stops, and a part of the site on its own is not a part of a
// session
function openRoute(path) {
  stopStudy();
  inSession = false;
  ROUTES[path]();
}

// Goes to a page and puts its address in the bar, so that the back button comes back to where the listener was (`replace`
// takes the place of the page that is left, instead of coming after it). ?debug and ?speed stay in the address.
function navigate(path, { replace = false } = {}) {
  const address = BASE + (path === "/" ? "" : path) || "/";
  if (location.pathname !== address) history[replace ? "replaceState" : "pushState"]({}, "", address + location.search);
  openRoute(path);
}
// (a declaration, so that the arrow of the info page can name it before this part of the file is reached)
function goMenu() {
  navigate("/menu");
}

window.addEventListener("popstate", () => openRoute(currentPath()));

// ── The study ─────────────────────────────────────────────────────────────────

// The time of a page of the study runs without being shown (a count on the screen made the session feel like a game and
// pointed to what comes next; the listener is told the times at the start). When it is up, the page goes on: the bar says so and
// offers the way. It runs on a deadline, so a slow page or a hidden tab does not make it late; ?speed makes it pass faster.
let countdown = null;
let countdownEnd = null; // what the running countdown does when it ends

function stopCountdown() {
  clearInterval(countdown);
  countdown = null;
  countdownEnd = null;
}

// Ends the running countdown now (?debug has a button for it)
function skipCountdown() {
  const end = countdownEnd;
  stopCountdown();
  end?.();
}

function startCountdown(seconds, onEnd) {
  stopCountdown();
  countdownEnd = onEnd;
  const end = performance.now() + (seconds * 1000) / SPEED;
  const check = () => {
    if (performance.now() < end) return;
    stopCountdown();
    onEnd();
  };
  barTextEl.textContent = ""; // nothing is shown while the time runs
  barTextEl.classList.remove("error");
  barNextEl.hidden = true;
  countdown = setInterval(check, 250);
  check();
}

// What the bar says, and the arrow after it with what it does (no label, no arrow)
let barAction = null;
function setBar(text, label = null, action = null) {
  barTextEl.textContent = text;
  barTextEl.classList.remove("error");
  barAction = action;
  barNextEl.hidden = label === null;
  // Every way on but "menu" comes when the time of a page is up: it is big and blinks (see the stylesheet)
  barNextEl.classList.toggle("time-up", label !== null && action !== goMenu);
  if (label === null) return;
  const arrow = document.createElement("span");
  arrow.setAttribute("aria-hidden", "true");
  arrow.textContent = "→";
  barNextEl.replaceChildren(`${label} `, arrow);
}
barNextEl.addEventListener("click", () => barAction?.());

// The page of a place plays the sound of its data for the time it is given: `listening` is true then. When the time is up
// the data stops coming and the sound fades out, and the bar offers the way on.
let listening = false;
let busy = false; // a place is being opened: a second click on the way on waits

function endListening() {
  listening = false;
  clearTimeout(planesTimer);
  planesCity = null;
  fadeSound(0, STUDY.fadeSeconds);
}

// Stops whatever the study is doing (the countdown, the switches of the cruise, the plane counts, the sound, the places that
// are still being opened), so that the menu can be gone back to, or the study started again from any page. `runToken` tells
// what was waiting for an answer in the meantime that it is no longer wanted.
let runToken = 0;
function stopStudy() {
  runToken++;
  openToken++;
  stopCountdown();
  clearCruiseTimers();
  clearTimeout(planesTimer);
  planesCity = null;
  listening = false;
  busy = false;
  for (const controls of dataControls.values()) for (const control of controls) control.cancelTyped?.();
  hideDataSound(0.2);
}

// Opens the place and listens to it for `seconds`, then calls `onEnd`. Without `seconds` (a part on its own) it goes on until
// the listener goes back to the menu. Resolves to true when the place is on the screen.
async function listenTo(city, seconds, onEnd) {
  if (!(await openCity(city))) return false;
  listening = true;
  if (seconds == null) {
    stopCountdown();
    setBar("", "menu", goMenu);
    return true;
  }
  startCountdown(seconds, () => {
    endListening();
    onEnd();
  });
  return true;
}

// The places of the list: the listener chooses the first, and each one after it is offered in the bar (the next of the
// list that has not been heard), until there have been STUDY.places of them. Then comes the listener's own city.
const heard = []; // the places of the list that have been listened to, in order
const placeName = (city) => `${city.name}, ${city.country}`;

// The list on its own (from the menu): the same places, but the one chosen has no time limit, and the bar says "menu"
function openList() {
  hideDataSound(0.2);
  showView("pick");
  stopCountdown();
  setBar("", "menu", goMenu);
}

function chooseFromList(city) {
  if (busy) return;
  heard.length = 0;
  listenToListPlace(city);
}

async function listenToListPlace(city) {
  if (busy) return;
  busy = true;
  hideDataSound(0.2); // what is still fading out from the place before is cut short
  if (!inSession) await listenTo(city);
  else if (await listenTo(city, STUDY.placeSeconds, afterListPlace)) heard.push(placeName(city));
  busy = false;
}

function afterListPlace() {
  const next = heard.length < STUDY.places ? unusualCities.find((city) => !heard.includes(placeName(city))) : undefined;
  if (next) setBar("", "next", () => listenToListPlace(next));
  else setBar("", "next", openOwn);
}

// The listener's own city: only a line to type it in, then six minutes of it, then the offer of the cruise. The data of the
// cruise is asked for from here on, in the background. On its own (from the menu) there is no time limit and no cruise
// after it: the bar says "menu".
function openOwn() {
  hideDataSound(0.2);
  input.value = "";
  ownStatusEl.textContent = "";
  showView("own");
  if (inSession) {
    prepareCruise().catch(() => {}); // when it fails, the cruise says so when it is asked for
  } else {
    stopCountdown();
    setBar("", "menu", goMenu);
  }
}

async function listenToOwn(cityOrPromise) {
  if (busy) return;
  busy = true;
  const run = runToken;
  hideDataSound(0.2);
  if (inSession) await listenTo(cityOrPromise, STUDY.ownSeconds, () => setBar("", "next", startCruise));
  else await listenTo(cityOrPromise);
  if (run === runToken) busy = false; // not when the listener has gone elsewhere meanwhile: stopStudy has reset it
}

// ── The cruise ────────────────────────────────────────────────────────────────

// The last three minutes of listening: STUDY.cruisePlaces places picked at random from the big cities of the server, the
// page switching from one to the next by itself every STUDY.cruisePlaceSeconds. Nothing is to be waited for when a place
// comes: from the page of the listener's own city on, the data of the places of the cruise is asked for in the background,
// one place at a time (the weather service allows only so many calls in a minute). Only the plane count is asked for just
// before its place comes.
// Chosen on its own in the menu, the cruise goes through all the big cities in a random order, a new one every
// STUDY.cruiseMenuPlaceSeconds, for as long as the listener stays (the whole route is about half an hour): the data of
// the places is then asked for as it goes, STUDY.cruiseAhead places ahead of the one on the screen.
let bigCities = null; // the promise of the big cities of the server
let cruiseReady = null; // the promise of the route being picked
let cruiseRoute = []; // the places of the cruise, in the order they come: a few more than needed, for the ones that fail
let cruiseTimers = []; // the switches that are still to come, and the asking for plane counts

const shuffled = (list) => {
  const copy = [...list];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
};

// Asks for everything a page of a place needs except the plane count, and resolves when what the weather service and the
// server's own counting answer is in. The sea (NOAA) is asked for on the side: it may be slow, or down, and the others
// should not wait for it.
async function prefetchPlace(city) {
  const settled = [prefetch(coastUrl(city)), prefetch(airUrl(city))];
  const sea = prefetch(seaUrl(city));
  sea
    .then((answer) => (answer.ok && answer.data.found ? prefetch(seaNormalUrl(answer.data)) : null))
    .catch(() => {});
  try {
    const weather = await prefetch(weatherUrl(city));
    if (weather.ok) settled.push(prefetch(normalUrl(city, weather.data)));
  } catch {
    // it is asked for again when the page needs it
  }
  await Promise.allSettled(settled);
}

const prefetchPlanes = (city) => prefetch(planesUrl(city));

async function prefetchRoute() {
  for (const city of cruiseRoute.slice(0, STUDY.cruisePlaces + 2)) await prefetchPlace(city);
}

function loadBigCities() {
  bigCities ??= fetch("api/cities").then((response) => {
    if (!response.ok) throw new Error("The big cities are not available.");
    return response.json();
  });
  bigCities.catch(() => (bigCities = null)); // it is tried again the next time
  return bigCities;
}

function prepareCruise() {
  cruiseReady ??= (async () => {
    const heardNames = new Set(heard);
    cruiseRoute = shuffled((await loadBigCities()).filter((city) => !heardNames.has(placeName(city))));
    prefetchRoute();
  })();
  cruiseReady.catch(() => (cruiseReady = null)); // it is tried again the next time
  return cruiseReady;
}

function clearCruiseTimers() {
  cruiseTimers.forEach(clearTimeout);
  cruiseTimers = [];
}

// The name of the place changes colour with every place of the cruise (and blinks once, see openCity)
const CRUISE_NAME_COLORS = ["#1f5fbf", "#7a3fa8", "#0e7c7b", "#c2570c", "#b0306e", "#5a6b12"];

// Shows the place of the route at `index`, or the next one that loads (a place that does not is skipped)
async function showCruisePlace(route, index) {
  for (let i = index; i < Math.min(route.length, index + 3); i++) {
    const nameColor = CRUISE_NAME_COLORS[i % CRUISE_NAME_COLORS.length];
    if (await openCity(route[i], { quiet: true, nameColor })) return true;
  }
  return false;
}

async function startCruise() {
  if (busy) return;
  busy = true;
  const run = runToken;
  const alone = !inSession; // chosen on its own in the menu
  hideDataSound(0.2);

  let route;
  try {
    if (alone) {
      setStatus("Loading…");
      route = shuffled(await loadBigCities());
    } else {
      await prepareCruise();
      const ownName = shownCity ? placeName(shownCity) : "";
      route = cruiseRoute.filter((city) => placeName(city) !== ownName).slice(0, STUDY.cruisePlaces);
    }
  } catch {
    if (run === runToken) {
      setStatus("The cruise is not available right now.", true);
      busy = false;
    }
    return;
  }
  if (run !== runToken) return; // the listener has gone elsewhere meanwhile

  const slot = alone ? STUDY.cruiseMenuPlaceSeconds : STUDY.cruisePlaceSeconds;
  prefetchPlanes(route[0]);
  if (alone) {
    // The first places are asked for at once, one after the other; the later ones as the cruise goes (see below)
    (async () => {
      for (const city of route.slice(0, STUDY.cruiseAhead + 1)) await prefetchPlace(city);
    })().catch(() => {});
  }
  listening = true; // before the first place opens: the sound comes in with its first plane count
  const opened = await showCruisePlace(route, 0);
  if (run !== runToken) return;
  if (!opened) {
    listening = false;
    setStatus("The cruise is not available right now.", true);
    busy = false;
    return;
  }

  if (alone) {
    stopCountdown();
    setBar("", "menu", goMenu); // no time is counted down: "menu" is how the cruise ends
    cruiseTimers.push(setTimeout(finishCruise, (slot * route.length * 1000) / SPEED));
  } else {
    startCountdown(slot * route.length, finishCruise); // the whole cruise is timed, and nothing of it is shown
  }
  route.forEach((city, index) => {
    if (index === 0) return;
    const switchAt = index * slot * 1000;
    const planesAt = Math.max(0, switchAt - STUDY.cruisePlanesAheadSeconds * 1000);
    cruiseTimers.push(setTimeout(() => prefetchPlanes(city), planesAt / SPEED));
    cruiseTimers.push(setTimeout(() => showCruisePlace(route, index), switchAt / SPEED));
    const ahead = route[index + STUDY.cruiseAhead];
    if (alone && ahead) cruiseTimers.push(setTimeout(() => prefetchPlace(ahead).catch(() => {}), switchAt / SPEED));
  });
  busy = false;
}

function finishCruise() {
  clearCruiseTimers();
  endListening();
  if (inSession) setBar("", "next", () => navigate("/thanks", { replace: true }));
  else setBar("", "menu", goMenu);
}

function openThanks() {
  hideDataSound(0.2);
  showView("thanks");
}

// ── For the researcher: ?debug ────────────────────────────────────────────────

// Buttons to go to any page of the study at once (as the listening session, with its times), and to end the timer that is
// running (the page then goes on as if the time had passed), so that the study can be gone through without waiting for it
function startJumpPanel() {
  const jumps = [
    ["info", () => openInfo()],
    ["menu", () => openMenu()],
    ["begin", () => openBegin()],
    ["try me", () => openTry()],
    ["list", () => { resetStrips(true); showView("pick"); }],
    ["place", () => { resetStrips(true); if (unusualCities[0]) chooseFromList(unusualCities[0]); }],
    ["own city", () => { resetStrips(true); openOwn(); }],
    ["cruise", () => { resetStrips(true); startCruise(); }],
    ["thanks", () => openThanks()],
  ];
  const panel = document.createElement("div");
  panel.style.cssText = "position:fixed;right:8px;top:8px;z-index:99;display:flex;flex-wrap:wrap;gap:4px;max-width:300px;padding:6px;"
    + "font:11px monospace;background:rgba(255,255,255,0.92);border:1px solid #000";
  const button = (label, action) => {
    const element = document.createElement("button");
    element.type = "button";
    element.textContent = label;
    element.style.cssText = "padding:2px 6px;font:inherit;color:#000;background:#fff;border:1px solid #000;border-radius:0;cursor:pointer";
    element.addEventListener("click", action);
    return element;
  };
  for (const [label, jump] of jumps) {
    panel.append(button(label, () => {
      stopStudy();
      inSession = true;
      jump();
    }));
  }
  panel.append(button("end timer", skipCountdown));
  document.body.append(panel);
}

buildTitle();
buildTry();
buildPlaceTable();
fillSessionPlan();
loadExtremes();
setupSound();
setupTitleSound();
if (new URLSearchParams(location.search).has("debug")) {
  startDebugPanel();
  startJumpPanel();
}
// The page the address names (the title is what the page shows to begin with)
if (currentPath() !== "/") openRoute(currentPath());
