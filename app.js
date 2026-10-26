const GEOCODING_URL = "https://geocoding-api.open-meteo.com/v1/search";
const FORECAST_URL = "https://api.open-meteo.com/v1/forecast";
const AIR_QUALITY_URL = "https://air-quality-api.open-meteo.com/v1/air-quality";
const REVERSE_GEOCODING_URL ="https://nominatim.openstreetmap.org/reverse";
const PLANES_REFRESH_MS = 3000;
const SUGGEST_DELAY_MS = 250;
const SUGGEST_MIN_LENGTH = 2;
const SUGGEST_COUNT = 5;

const TITLE_WORDS = ["NOW,", "WARMING"];
const COUNTDOWN_SECONDS = 20;
const FADE_MS = 1200; // how long one page takes to fade away, and the next to fade in

// The pages: 1 intro, then 2 pick (a place in the world) and result (its data, with the countdown),
// then 3 locate (where is the user?) and result again (the user's own data)
const introView = document.getElementById("intro-view");
const introTitleEl = document.getElementById("intro-title");
const startButton = document.getElementById("start-button");
const appEl = document.getElementById("app");
const pickView = document.getElementById("pick-view");
const locateView = document.getElementById("locate-view");
const resultView = document.getElementById("result-view");
const form = document.getElementById("search-form");
const input = document.getElementById("city-input");
const suggestionsEl = document.getElementById("suggestions");
const statusEl = document.getElementById("status");
const locateStatusEl = document.getElementById("locate-status");
const backButton = document.getElementById("back");
const countdownEl = document.getElementById("countdown");
const countdownSecondsEl = document.getElementById("countdown-seconds");

document.documentElement.style.setProperty("--fade", `${FADE_MS}ms`);
const localTimeEl = document.getElementById("local-time");
const planesCountEl = document.getElementById("planes-count");
const planesUpdatedEl = document.getElementById("planes-updated");
const planesNoteEl = document.getElementById("planes-note");

let planesCity = null;
let planesTimer = null;
let clockTimeZone = null;
let suggestTimer = null;
let suggestToken = 0;
let map = null;
let marker = null;

let currentView = "intro";

// Messages go to the page that is showing: the map page or the "where are you" page
function setStatus(message, isError = false) {
  const element = currentView === "locate" ? locateStatusEl : statusEl;
  element.textContent = message;
  element.classList.toggle("error", isError);
}

async function fetchJson(url, params) {
  const response = await fetch(`${url}?${new URLSearchParams(params)}`);
  if (!response.ok) {
    throw new Error(`The weather service returned an error (${response.status}).`);
  }
  return response.json();
}

// ── Clock ─────────────────────────────────────────────────────────────────────

function updateClock() {
  if (!clockTimeZone) return;
  localTimeEl.textContent = new Date().toLocaleString("en-GB", {
    timeZone: clockTimeZone,
    weekday: "long",
    day: "numeric",
    month: "long",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
}

setInterval(updateClock, 1000);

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
        openCity(city);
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
  if (name) openCity(findCity(name));
});

// ── Map ───────────────────────────────────────────────────────────────────────

function coordinatesLabel(lat, lon) {
  return `${Math.abs(lat).toFixed(2)}°${lat >= 0 ? "N" : "S"}, ${Math.abs(lon).toFixed(2)}°${lon >= 0 ? "E" : "W"}`;
}

// Turns a clicked point into a place name; falls back to coordinates (e.g. in the middle of the ocean)
async function reverseGeocode(latitude, longitude) {
  const fallback = { name: coordinatesLabel(latitude, longitude), latitude, longitude };
  try {
    const data = await fetchJson(REVERSE_GEOCODING_URL, {
      format: "jsonv2",
      lat: latitude,
      lon: longitude,
      zoom: 10,
      "accept-language": "en",
    });
    const address = data.address;
    if (!address) return fallback;
    const name = address.city || address.town || address.village || address.municipality
      || address.county || address.state || address.region;
    return name ? { name, country: address.country, latitude, longitude } : { ...fallback, country: address.country };
  } catch {
    return fallback;
  }
}

function initMap() {
  if (!window.L) {
    document.getElementById("map").hidden = true;
    return;
  }

  map = L.map("map", { center: [30, 10], zoom: 2, minZoom: 2, worldCopyJump: true });
  L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
    attribution: "&copy; OpenStreetMap contributors",
    maxZoom: 19,
  }).addTo(map);

  map.on("click", (event) => {
    const { lat, lng } = event.latlng.wrap();
    marker?.remove();
    marker = L.circleMarker([lat, lng], { radius: 6, color: "#000", weight: 2, fillColor: "#000", fillOpacity: 1 }).addTo(map);
    setStatus("Looking up the place…");
    openCity(reverseGeocode(lat, lng));
  });
}

// ── Weather ───────────────────────────────────────────────────────────────────

function fetchWeather(city) {
  return fetchJson(FORECAST_URL, {
    latitude: city.latitude,
    longitude: city.longitude,
    current: "temperature_2m,relative_humidity_2m,wind_speed_10m",
    timezone: "auto",
  });
}

// Air quality is a bonus: if it fails, the rest of the page still works
function fetchAirQuality(city) {
  return fetchJson(AIR_QUALITY_URL, {
    latitude: city.latitude,
    longitude: city.longitude,
    current: "european_aqi,pm2_5,pm10",
    timezone: "auto",
  }).catch(() => null);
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

function renderAirQuality(air) {
  const current = air?.current;
  const aqi = current?.european_aqi;
  const micrograms = (value) => (value == null ? "–" : `${value.toFixed(1)} µg/m³`);

  document.getElementById("air-quality").textContent = aqi == null ? "–" : `${Math.round(aqi)} · ${aqiLevel(aqi)}`;
  document.getElementById("pm25").textContent = micrograms(current?.pm2_5);
  document.getElementById("pm10").textContent = micrograms(current?.pm10);
}

function renderCity(city, weather, air) {
  const current = weather.current;

  document.getElementById("place").textContent = [city.name, city.country].filter(Boolean).join(", ");
  document.getElementById("temp").textContent = `${Math.round(current.temperature_2m)}°C`;
  document.getElementById("humidity").textContent = `${current.relative_humidity_2m}%`;
  document.getElementById("wind").textContent = `${Math.round(current.wind_speed_10m)} km/h`;
  renderAirQuality(air);

  // The weather of the place goes into the synth (see "Sound")
  setSoundData({
    windspeed: Math.min(current.wind_speed_10m, WIND_MAX),
    temperature: current.temperature_2m,
    humidity: current.relative_humidity_2m,
  });

  clockTimeZone = city.timezone ?? weather.timezone;
  updateClock();
}

// ── Normal temperature ────────────────────────────────────────────────────────

const normalRangeEl = document.getElementById("normal-range");
const normalCompareEl = document.getElementById("normal-compare");
const normalNoteEl = document.getElementById("normal-note");
let normalCity = null;

function setNormal(range, compare = "–", note = "") {
  normalRangeEl.textContent = range;
  normalCompareEl.textContent = compare;
  normalNoteEl.textContent = note;
}

// The server works out the normal temperature for this date and this hour of the day over 1991–2020
// (first request per place takes a moment). "Now" is the place's own local time, from the weather data.
async function loadNormal(city, weather) {
  normalCity = city;
  setNormal("calculating…");
  setSoundData({ tempdeviation: 0 }); // until the normal is known the place counts as normal, not as the last one

  const [, month, day] = weather.current.time.slice(0, 10).split("-").map(Number);
  const [hours, minutes] = weather.current.time.slice(11, 16).split(":").map(Number);
  try {
    const params = new URLSearchParams({ lat: city.latitude, lon: city.longitude, month, day, hour: hours + minutes / 60 });
    const response = await fetch(`api/normal?${params}`);
    if (!response.ok) throw new Error();
    const normal = await response.json();
    if (city !== normalCity) return;

    // The temperature right now against the usual range for this hour (5 a.m. is compared with a normal 5 a.m.),
    // counted from the nearest edge of the range: inside the range it is normal, outside it is X degrees off.
    // The numbers are rounded the same way they are displayed, so the sums can be checked by eye.
    const temp = Math.round(weather.current.temperature_2m);
    const low = Math.round(normal.mean - normal.std);
    const high = Math.round(normal.mean + normal.std);
    setSoundData({ tempdeviation: Math.max(temp - high, low - temp, 0) }); // degrees outside the range, 0 inside it
    let compare = "normal for this hour";
    if (temp > high) compare = `${temp - high}°C warmer than normal`;
    else if (temp < low) compare = `${low - temp}°C colder than normal`;

    setNormal(
      `${Math.round(normal.mean)}°C (usually ${low}°C to ${high}°C)`,
      compare,
      `Normal: the average temperature at this hour of the day around this date (±7 days), ${normal.firstYear}–${normal.lastYear}. “Usually” is the range most years fall in; “Compared to normal” counts from the nearest edge of that range.`,
    );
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
const seaNoteEl = document.getElementById("sea-note");
let seaCity = null;

function setSea(distance, temperature = "–", normal = "–", compare = "–", note = "") {
  seaDistanceEl.textContent = distance;
  seaTempEl.textContent = temperature;
  seaNormalEl.textContent = normal;
  seaCompareEl.textContent = compare;
  seaNoteEl.textContent = note;
}

const tenth = (value) => Math.round(value * 10) / 10;

// The server finds the nearest sea (it can be a thousand kilometres away), then in a second, slower step
// works out the normal temperature for that spot and date. Same rule as for the air: inside the usual range
// (mean ± one standard deviation) is normal, outside it is X degrees off, counted from the nearest edge.
async function loadSea(city) {
  seaCity = city;
  setSea("looking for the sea…");
  let haveTemperature = false;
  try {
    const response = await fetch(`api/sea?${new URLSearchParams({ lat: city.latitude, lon: city.longitude })}`, { signal: AbortSignal.timeout(25000) });
    if (!response.ok) throw new Error();
    const sea = await response.json();
    if (city !== seaCity) return;
    if (!sea.found) {
      setSea("none within about 2,500 km");
      return;
    }

    const date = new Date(`${sea.date}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "long", timeZone: "UTC" });
    const temperature = tenth(sea.temperature);
    setSea(
      `${sea.distanceKm.toLocaleString("en-GB")} km away`,
      `${temperature.toFixed(1)}°C`,
      "calculating…",
      "–",
      `Daily average for ${date}, about a day behind (NOAA OISST), at the nearest sea point. “Normal” is the same date over ${NORMAL_PERIOD}.`,
    );
    haveTemperature = true;

    const [, month, day] = sea.date.split("-").map(Number);
    const normalResponse = await fetch(`api/sea-normal?${new URLSearchParams({ lat: sea.latitude, lon: sea.longitude, month, day })}`, { signal: AbortSignal.timeout(60000) });
    if (!normalResponse.ok) throw new Error();
    const normal = await normalResponse.json();
    if (city !== seaCity) return;

    const low = tenth(normal.mean - normal.std);
    const high = tenth(normal.mean + normal.std);
    let compare = "normal for this date";
    if (temperature > high) compare = `${tenth(temperature - high).toFixed(1)}°C warmer than normal`;
    else if (temperature < low) compare = `${tenth(low - temperature).toFixed(1)}°C colder than normal`;

    seaNormalEl.textContent = `${tenth(normal.mean).toFixed(1)}°C (usually ${low.toFixed(1)}°C to ${high.toFixed(1)}°C)`;
    seaCompareEl.textContent = compare;
  } catch {
    if (city !== seaCity) return;
    if (haveTemperature) {
      seaNormalEl.textContent = "unavailable";
    } else {
      setSea("unavailable");
    }
  }
}

const VIEWS = { intro: introView, pick: pickView, result: resultView, locate: locateView };

function showView(name) {
  currentView = name;
  for (const [key, element] of Object.entries(VIEWS)) element.hidden = key !== name;
  appEl.hidden = name === "intro";
  window.scrollTo(0, 0);
  if (name === "pick") map?.invalidateSize();
}

// Fades the page that is showing away, then fades the next one in. With reduced motion it simply switches.
function fadeTo(name) {
  const leaving = VIEWS[currentView];
  const entering = VIEWS[name];
  const animate = !matchMedia("(prefers-reduced-motion: reduce)").matches;

  leaving.classList.add("fade-out");
  setTimeout(() => {
    leaving.classList.remove("fade-out");
    showView(name);
    if (animate) {
      entering.classList.add("fade-in");
      entering.addEventListener("animationend", () => entering.classList.remove("fade-in"), { once: true });
    }
    if (name === "locate") input.focus();
  }, animate ? FADE_MS : 0);
}

// ── Countdown: how long the data of the world stays before it is the user's turn ─

let countdownTimer = null;

function clearCountdown() {
  clearInterval(countdownTimer);
  countdownTimer = null;
}

function startCountdown() {
  clearCountdown();
  const endsAt = Date.now() + COUNTDOWN_SECONDS * 1000;
  countdownEl.hidden = false;

  const tick = () => {
    const remaining = Math.max(0, Math.ceil((endsAt - Date.now()) / 1000));
    countdownSecondsEl.textContent = remaining;
    if (remaining === 0) {
      clearCountdown();
      hideDataSound(FADE_MS / 1000); // the sound fades away together with the data
      fadeTo("locate");
    }
  };
  tick();
  countdownTimer = setInterval(tick, 250);
}

// stage "world": the place picked on the map page (countdown, then it is the user's turn)
// stage "user": the place the user typed (no countdown)
function showResult(stage) {
  backButton.textContent = stage === "world" ? "← Choose another place" : "← Start over";
  showView("result");
  if (stage === "world") {
    startCountdown();
  } else {
    clearCountdown();
    countdownEl.hidden = true;
  }
}

// Accepts a city or a promise of one
async function openCity(cityOrPromise) {
  const stage = currentView === "locate" ? "user" : "world";
  setStatus("Loading…");
  try {
    const city = await cityOrPromise;
    const [weather, air] = await Promise.all([fetchWeather(city), fetchAirQuality(city)]);
    renderCity(city, weather, air);
    loadNormal(city, weather);
    loadSea(city);
    watchPlanes(city);
    setStatus("");
    showResult(stage);
  } catch (error) {
    marker?.remove();
    const message = error instanceof TypeError ? "Can't reach the weather service." : error.message;
    setStatus(message, true);
  }
}

backButton.addEventListener("click", () => {
  clearCountdown();
  hideDataSound(0.2);
  clearTimeout(planesTimer);
  planesCity = null;
  normalCity = null;
  seaCity = null;
  clockTimeZone = null;
  marker?.remove();
  input.value = "";
  statusEl.textContent = "";
  locateStatusEl.textContent = "";
  showView("pick");
});

// ── Planes ────────────────────────────────────────────────────────────────────

function setPlanes(count, updated = "–", note = "") {
  planesCountEl.textContent = count;
  planesUpdatedEl.textContent = updated;
  planesNoteEl.textContent = note;
}

function watchPlanes(city) {
  clearTimeout(planesTimer);
  planesCity = city;
  setPlanes("loading…");
  updatePlanes(city);
}

async function updatePlanes(city) {
  try {
    const response = await fetch(`api/planes?${new URLSearchParams({ lat: city.latitude, lon: city.longitude })}`);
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

      button.addEventListener("click", () => {
        const { name: cityName, country, latitude, longitude } = city;
        openCity({ name: cityName, country, latitude, longitude });
      });

      const item = document.createElement("li");
      item.append(button);
      return item;
    }),
  );
}

// The server computes the lists in the background the first time (a few minutes), so we poll until they are ready
async function loadExtremes() {
  try {
    const response = await fetch("api/anomalies");
    if (!response.ok) throw new Error();
    const data = await response.json();

    if (data.status === "ready") {
      extremesStatusEl.textContent = "";
      renderExtremes(data.unusual);
      extremesListEl.hidden = false;
    } else if (data.status === "computing") {
      extremesStatusEl.textContent = `Working out what is normal for each city… ${data.done}/${data.total} (a few minutes, only now and then)`;
      setTimeout(loadExtremes, EXTREMES_POLL_MS);
    } else {
      throw new Error();
    }
  } catch {
    extremesStatusEl.textContent = location.protocol === "file:"
      ? "This list needs the server: run “node server.js” and open http://localhost:3000"
      : "The hot and cold list is unavailable right now.";
  }
}

// ── Intro ─────────────────────────────────────────────────────────────────────

// Every letter and the comma of the title fire a "letter-hover" event on the document when the pointer enters them.
// The synth plays a note for each one (see "Letters → notes" in the sound section); anything else can listen to it too:
// document.addEventListener("letter-hover", (e) => { ... })
//   e.detail = { char: "W", index: 2, element }   (index: N0 O1 W2 ,3 W4 A5 R6 M7 I8 N9 G10; the space is skipped)
function buildTitle() {
  let letterIndex = 0;

  TITLE_WORDS.forEach((line, wordIndex) => {
    if (wordIndex > 0) {
      const gap = document.createElement("span");
      gap.className = "letter";
      gap.setAttribute("aria-hidden", "true");
      gap.textContent = " ";
      introTitleEl.append(gap);
    }

    const word = document.createElement("span");
    word.className = "word";
    word.setAttribute("aria-hidden", "true");

    for (const char of line) {
      const letter = document.createElement("span");
      letter.className = "letter";
      letter.textContent = char;

      if (/[\p{L},]/u.test(char)) {
        const index = letterIndex++;
        letter.classList.add("letter-live");
        letter.addEventListener("pointerenter", () => {
          document.dispatchEvent(new CustomEvent("letter-hover", { detail: { char, index, element: letter } }));
        });
      }
      word.append(letter);
    }
    introTitleEl.append(word);
  });
}

startButton.addEventListener("click", () => {
  fadeSound(0, 0.2); // the notes of the title end here; the next sound is the one of a page of data
  showView("pick");
});

// ── Sound ─────────────────────────────────────────────────────────────────────

// Two RNBO patches exported from Max (the folder 261026) make the sound. The page feeds them with the data of the place
// on the screen and connects the two:
//
//   MIDIControl   in1 ◀── number of planes     in2 ◀── wind speed (km/h)       in3 ◀── temperature (°C)
//                 out1 ──▶ MIDI bytes ─────────────────────────────────────────────────┐
//   AirSynth      in2 ◀── humidity (%)         in3 ◀── temperature off normal (°C)      └──▶ MIDI inlet (the right one)
//
// MIDIControl turns the plane count (and the weather) into a sequence of MIDI notes. It sends them out of "out1" as a
// stream of single bytes (144 47 50 means: note on, note 47, velocity 50; 144 47 0 switches note 47 off), so the page
// puts the bytes back together into MIDI messages and plays them on AirSynth. The sound is heard on the pages of data
// and fades away with them.
// The intro page has its own sound: the letters of the title play notes on AirSynth when they are hovered, and the
// sound ends when "start" is clicked.
// Opening the page with ?debug shows what goes in and out of the patches.
const PATCH_URLS = { control: "261026/MIDIControl_261026_1.export.json", synth: "261026/AirSynth_261026_1.export.json" };

// The only sound parameter AirSynth has left is velocity (50 to 127, it starts at 50); the page sets it to the value of
// the earlier test page. A parameter that an export does not have is skipped. The parameters humidity and tempdeviation
// (0 to 1) do nothing: AirSynth listens to its inlets in2 and in3.
const SYNTH_DEFAULTS = { velocity: 100 };

// Which data goes into which inlet, in the units the page shows it in. The plane count goes last: it is the number
// that MIDIControl builds its notes from, so the rest is in place when it arrives.
const INLETS = {
  windspeed: { patch: () => controlDevice, tag: "in2" }, // km/h
  temperature: { patch: () => controlDevice, tag: "in3" }, // °C
  humidity: { patch: () => synthDevice, tag: "in2" }, // %: the longer the more humid (0 is a click, 100 about 0.4 s)
  tempdeviation: { patch: () => synthDevice, tag: "in3" }, // °C outside the usual range for the hour (0 = normal): brighter up to 10
  planes: { patch: () => controlDevice, tag: "in1" },
};
// MIDIControl's notes come faster the stronger the wind: their periods shrink in a straight line and reach zero at about
// 108 km/h. A storm must not get there.
const WIND_MAX = 100;

// Letters → notes: the 11 letters (and the comma) of the title climb a minor scale from C3, so NOW, WARMING rises as it
// is read. A note is a MIDI message played on AirSynth, the same kind that MIDIControl sends it.
const NOTE_ROOT = 48;
const NOTE_SCALE = [0, 2, 3, 5, 7, 8, 10];
const NOTE_VELOCITY = 100;
const NOTE_LENGTH_MS = 700;

// The loudness of AirSynth is not under control. It starts at a peak of about 0.007 and, while notes sound, its level
// grows by itself (by tens of decibels in a few seconds). So the output goes through a heavy compressor (everything
// above -40 dB is squeezed into a narrow band; the browser adds make-up gain for it), then the volume below, and
// finally a soft ceiling that the signal cannot get past.
// Set LEVELING to false to hear the patch exactly as it is (a patch that is really under control wants that).
const LEVELING = true;
const LEVELER = { threshold: -40, knee: 0, ratio: 20, attack: 0.003, release: 0.15 };
const MASTER_VOLUME = 1.5;
const CEILING = 0.7;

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
// Fades the sound in and out between pages. It is open on the intro (the title plays) and closes at "start"; it opens
// again when the first plane count of a page of data has arrived.
const fadeGain = audioContext.createGain();
fadeGain.gain.value = 1;
leveler.connect(fadeGain);
fadeGain.connect(masterGain);
masterGain.connect(ceiling);
ceiling.connect(audioContext.destination);
const synthOutput = LEVELING ? leveler : fadeGain; // where AirSynth is plugged in

let controlDevice = null; // MIDIControl
let synthDevice = null; // AirSynth
let soundData = {}; // the latest value of every kind of data, kept so that it can be sent once the patches have loaded
let sentSoundData = {}; // what the patches have been given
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

async function setupSound() {
  try {
    const [controlPatcher, synthPatcher] = await Promise.all(
      Object.values(PATCH_URLS).map((url) => fetch(url).then((response) => response.json())),
    );
    if (!window.RNBO) await loadRnboScript(synthPatcher.desc.meta.rnboversion);
    [controlDevice, synthDevice] = await Promise.all([
      RNBO.createDevice({ context: audioContext, patcher: controlPatcher }),
      RNBO.createDevice({ context: audioContext, patcher: synthPatcher }),
    ]);

    synthDevice.node.connect(synthOutput);
    for (const [id, value] of Object.entries(SYNTH_DEFAULTS)) {
      const parameter = synthDevice.parametersById.get(id);
      if (parameter) parameter.value = value;
    }
    controlDevice.messageEvent.subscribe(receiveFromControl);
    sendSoundData(); // data that arrived while the patches were loading
  } catch (error) {
    // The page works without sound
    console.warn("Sound is unavailable:", error);
  }
}

// Hovering is not a click, so the sound can only start after the first click or key press anywhere on the page. Until
// then the intro shows a blinking hint (it sits in the intro page, so it goes away with it).
const soundHintEl = document.getElementById("sound-hint");

function updateSoundHint() {
  soundHintEl.hidden = audioContext.state === "running";
}

function unlockSound() {
  audioContext.resume();
}
document.addEventListener("pointerdown", unlockSound, { once: true, capture: true });
document.addEventListener("keydown", unlockSound, { once: true, capture: true });
audioContext.addEventListener("statechange", updateSoundHint);
updateSoundHint();

// The data of the place on the screen goes into the inlets (see INLETS), each one only when it changes
function setSoundData(values) {
  Object.assign(soundData, values);
  sendSoundData();
}

function sendSoundData() {
  for (const [name, { patch, tag }] of Object.entries(INLETS)) {
    const device = patch();
    const value = soundData[name];
    if (!device || value === undefined || value === sentSoundData[name]) continue;
    device.scheduleEvent(new RNBO.MessageEvent(RNBO.TimeNow, tag, [value]));
    sentSoundData[name] = value;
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
  synthDevice.scheduleEvent(new RNBO.MIDIEvent(audioContext.currentTime * 1000, 0, midiBytes));
  midiStats.messages++;
  midiStats.last = midiBytes.join(" ");
  midiBytes = [status];
}

function noteForLetter(index) {
  return NOTE_ROOT + 12 * Math.floor(index / NOTE_SCALE.length) + NOTE_SCALE[index % NOTE_SCALE.length];
}

// Nothing is sent while the sound is locked, so the first hovers don't pile up and burst out at the first click
document.addEventListener("letter-hover", (event) => {
  if (!synthDevice || audioContext.state !== "running") return;
  const note = noteForLetter(event.detail.index);
  const now = audioContext.currentTime * 1000; // RNBO schedules in milliseconds on the audio clock
  synthDevice.scheduleEvent(new RNBO.MIDIEvent(now, 0, [0x90, note, NOTE_VELOCITY]));
  synthDevice.scheduleEvent(new RNBO.MIDIEvent(now + NOTE_LENGTH_MS, 0, [0x80, note, 0]));
});

function fadeSound(target, seconds) {
  const now = audioContext.currentTime;
  fadeGain.gain.cancelScheduledValues(now);
  fadeGain.gain.setValueAtTime(fadeGain.gain.value, now);
  fadeGain.gain.linearRampToValueAtTime(target, now + Math.max(seconds, 0.01));
}

// A page of data is showing and the plane count of its place has arrived: the synth is heard. The counts keep coming
// every few seconds, also while the page fades away, and must not bring the sound back then.
function showDataSound() {
  if (currentView !== "result" || VIEWS.result.classList.contains("fade-out")) return;
  fadeSound(1, 0.05);
}

// The page of data goes away: the sound fades out in the time the page takes to fade
function hideDataSound(fadeSeconds) {
  fadeSound(0, fadeSeconds);
}

// ?debug: a small panel with what goes in and out of the patches, to see at a glance whether the data arrives,
// whether MIDIControl answers with notes and whether AirSynth makes any sound (the output level is the peak of the
// last moments, straight from AirSynth, before the page's own leveling and volume)
function startDebugPanel() {
  const panel = document.createElement("pre");
  panel.style.cssText = "position:fixed;left:8px;top:8px;z-index:99;margin:0;padding:6px 8px;font:11px/1.4 monospace;"
    + "color:#000;background:rgba(255,255,255,0.92);border:1px solid #000;pointer-events:none;white-space:pre";
  document.body.append(panel);

  const splitter = audioContext.createChannelSplitter(2);
  const meters = [0, 1].map((channel) => {
    const analyser = audioContext.createAnalyser();
    analyser.fftSize = 1024;
    splitter.connect(analyser, channel);
    return { analyser, samples: new Float32Array(1024), level: 0 };
  });
  let metered = false;

  setInterval(() => {
    if (synthDevice && !metered) {
      synthDevice.node.connect(splitter);
      metered = true;
    }
    for (const meter of meters) {
      meter.analyser.getFloatTimeDomainData(meter.samples);
      const peak = meter.samples.reduce((max, value) => Math.max(max, Math.abs(value)), 0);
      meter.level = Math.max(peak, meter.level * 0.9); // falls slowly, so that short notes show
    }
    const loaded = (device) => (device ? "loaded" : "loading…");
    const sent = (name) => sentSoundData[name] ?? "–";
    panel.textContent = [
      `control  ${PATCH_URLS.control.split("/").pop()}  ${loaded(controlDevice)}`,
      `synth    ${PATCH_URLS.synth.split("/").pop()}  ${loaded(synthDevice)}`,
      `audio    ${audioContext.state}, sound fade ${fadeGain.gain.value.toFixed(2)}`,
      `MIDIControl  in1 planes ${sent("planes")}   in2 wind ${sent("windspeed")}   in3 temperature ${sent("temperature")}`,
      `AirSynth     in2 humidity ${sent("humidity")}   in3 deviation ${sent("tempdeviation")}`,
      `out1     ${midiStats.bytes} bytes → ${midiStats.messages} MIDI messages, last: ${midiStats.last}`,
      `output   L ${meters[0].level.toFixed(4)}   R ${meters[1].level.toFixed(4)}   (AirSynth)`,
    ].join("\n");
  }, 150);
}

buildTitle();
initMap();
loadExtremes();
setupSound();
if (new URLSearchParams(location.search).has("debug")) startDebugPanel();
