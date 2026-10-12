# Weather

A simple page: type a city (or click anywhere on a black-and-white map) and get a table with the local time, temperature, humidity, wind, air quality (European AQI, PM2.5, PM10) and the number of planes in the air around that place.

- Weather, air quality and city search: free [Open-Meteo](https://open-meteo.com/) APIs, no key needed.
- Normal temperature: computed by the server from the Open-Meteo historical archive: the average daily low and high around today's date (±7 days) over 1991–2020, cached per ~25 km cell and day. The first lookup for a new place makes about 30 small requests; repeats are instant.
- Map: [Leaflet](https://leafletjs.com/) with OpenStreetMap tiles (shown in greyscale); clicked points are named with [Nominatim](https://nominatim.org/).
- Planes: [FlyItalyADSB](https://flyitalyadsb.com/en/dati/api/) (with a key) or the open [adsb.fi](https://github.com/adsbfi/opendata) (no key). The counter refreshes every 3 seconds, within 500 km (463 km without a key, the most adsb.fi allows).

## Run it

You need [Node.js](https://nodejs.org/) 22 or newer. Nothing to install.

```bash
node server.js
```

Then open http://localhost:3000.

Opening `index.html` by double-click still shows the weather, but the plane counter needs the server.

## FlyItalyADSB key (optional)

Copy `.env.example` to `.env` and paste your key after `FLYITALY_API_KEY=`. The `.env` file is not committed to git.

## Files

- `index.html` — page structure (intro page, start page and result page)
- `style.css` — look (white page, black text, Inter font)
- `app.js` — city search with suggestions, map, weather and the plane counter
- `server.js` — local server and proxy for the plane API
