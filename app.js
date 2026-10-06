const GEOCODING_URL = "https://geocoding-api.open-meteo.com/v1/search";
const FORECAST_URL = "https://api.open-meteo.com/v1/forecast";
const LAST_CITY_KEY = "pogoda:lastCity";
const DEFAULT_CITY = "Warszawa";

// Kody pogody WMO używane przez Open-Meteo
const WEATHER_CODES = {
  0: ["☀️", "Bezchmurnie"],
  1: ["🌤️", "Przeważnie słonecznie"],
  2: ["⛅", "Częściowe zachmurzenie"],
  3: ["☁️", "Pochmurno"],
  45: ["🌫️", "Mgła"],
  48: ["🌫️", "Mgła osadzająca szadź"],
  51: ["🌦️", "Lekka mżawka"],
  53: ["🌦️", "Mżawka"],
  55: ["🌦️", "Gęsta mżawka"],
  56: ["🌧️", "Marznąca mżawka"],
  57: ["🌧️", "Gęsta marznąca mżawka"],
  61: ["🌧️", "Lekki deszcz"],
  63: ["🌧️", "Deszcz"],
  65: ["🌧️", "Ulewny deszcz"],
  66: ["🌧️", "Marznący deszcz"],
  67: ["🌧️", "Silny marznący deszcz"],
  71: ["🌨️", "Lekki śnieg"],
  73: ["🌨️", "Śnieg"],
  75: ["❄️", "Intensywny śnieg"],
  77: ["🌨️", "Ziarna śnieżne"],
  80: ["🌦️", "Przelotny deszcz"],
  81: ["🌧️", "Przelotne opady deszczu"],
  82: ["⛈️", "Gwałtowne ulewy"],
  85: ["🌨️", "Przelotny śnieg"],
  86: ["❄️", "Intensywne opady śniegu"],
  95: ["⛈️", "Burza"],
  96: ["⛈️", "Burza z gradem"],
  99: ["⛈️", "Silna burza z gradem"],
};

const form = document.getElementById("search-form");
const input = document.getElementById("city-input");
const statusEl = document.getElementById("status");
const currentEl = document.getElementById("current");
const forecastEl = document.getElementById("forecast");
const daysEl = document.getElementById("days");

function describe(code) {
  return WEATHER_CODES[code] ?? ["❔", "Brak opisu"];
}

function setStatus(message, isError = false) {
  statusEl.textContent = message;
  statusEl.classList.toggle("error", isError);
}

async function fetchJson(url, params) {
  const response = await fetch(`${url}?${new URLSearchParams(params)}`);
  if (!response.ok) {
    throw new Error(`Serwer pogody odpowiedział błędem (${response.status}).`);
  }
  return response.json();
}

async function findCity(name) {
  const data = await fetchJson(GEOCODING_URL, { name, count: 1, language: "pl" });
  if (!data.results?.length) {
    throw new Error(`Nie znaleziono miejscowości „${name}”.`);
  }
  return data.results[0];
}

function fetchWeather(city) {
  return fetchJson(FORECAST_URL, {
    latitude: city.latitude,
    longitude: city.longitude,
    current: "temperature_2m,apparent_temperature,relative_humidity_2m,wind_speed_10m,weather_code",
    daily: "weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max",
    timezone: "auto",
    forecast_days: 7,
  });
}

function renderCurrent(city, weather) {
  const current = weather.current;
  const [icon, description] = describe(current.weather_code);

  document.getElementById("place").textContent = [city.name, city.country].filter(Boolean).join(", ");
  document.getElementById("icon").textContent = icon;
  document.getElementById("temp").textContent = `${Math.round(current.temperature_2m)}°C`;
  document.getElementById("description").textContent = description;
  document.getElementById("feels").textContent = `${Math.round(current.apparent_temperature)}°C`;
  document.getElementById("humidity").textContent = `${current.relative_humidity_2m}%`;
  document.getElementById("wind").textContent = `${Math.round(current.wind_speed_10m)} km/h`;
  currentEl.hidden = false;
}

function renderForecast(weather) {
  const daily = weather.daily;
  daysEl.replaceChildren();

  daily.time.forEach((date, i) => {
    const [icon, description] = describe(daily.weather_code[i]);
    // Samo "YYYY-MM-DD" byłoby parsowane jako UTC, co może przesunąć dzień
    const dayName = new Date(`${date}T12:00`).toLocaleDateString("pl-PL", {
      weekday: "long",
      day: "numeric",
      month: "numeric",
    });
    const rain = daily.precipitation_probability_max[i];

    const li = document.createElement("li");
    li.append(
      cell("day-name", `${icon} ${dayName}`, description),
      cell("day-rain", rain == null ? "" : `💧 ${rain}%`),
      cell("day-min", `${Math.round(daily.temperature_2m_min[i])}°`),
      cell("day-max", `${Math.round(daily.temperature_2m_max[i])}°`),
    );
    daysEl.append(li);
  });

  forecastEl.hidden = false;
}

function cell(className, text, title) {
  const span = document.createElement("span");
  span.className = className;
  span.textContent = text;
  if (title) span.title = title;
  return span;
}

async function showWeather(name) {
  setStatus("Pobieram dane…");
  try {
    const city = await findCity(name);
    const weather = await fetchWeather(city);
    renderCurrent(city, weather);
    renderForecast(weather);
    setStatus("");
    localStorage.setItem(LAST_CITY_KEY, city.name);
  } catch (error) {
    const message = error instanceof TypeError ? "Brak połączenia z serwerem pogody." : error.message;
    setStatus(message, true);
  }
}

form.addEventListener("submit", (event) => {
  event.preventDefault();
  const name = input.value.trim();
  if (name) showWeather(name);
});

const startCity = localStorage.getItem(LAST_CITY_KEY) || DEFAULT_CITY;
input.value = startCity;
showWeather(startCity);
