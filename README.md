# Now, Warming

A listening study. The listener hears the weather of a place as sound: a plane count, wind, temperature, humidity, air quality, the sea. The sound is made by three RNBO patches exported from Max (`261110/`); the page feeds them with the data of the place on the screen.

The study, page by page:

1. **Intro**: the title blinks (NOW, once every 1.5 seconds, WARMING once every 3), and "start".
2. **Try me** (3 minutes): the listener learns how it works. Four instruments (Air, Rythm, SeaBass, inLand), all off to begin with, each with its data to play. When the time is up the page says that the listener can go on.
3. **Weather**: the places with unusual weather right now (a list; the listener chooses one).
4. **Four places** (a minute each): the first is the listener's choice, then the bar offers three more of the list, one by one. The sound fades out when the minute is up. On top of each column of the page are the buttons of the instruments that play its data (Air, Rythm, SeaBass, inLand): the listener can turn one off, or down, and it stays so from place to place.
5. **Type your city** (6 minutes): the listener types the city where they are, and hears it. When the time is up the bar offers "take me on a cruise".
6. **The cruise** (3 minutes): the page itself goes through 9 places picked at random from the big cities, 20 seconds each. The data of those places is asked for in the background from the page of the listener's own city on, so that nothing has to be waited for when the page switches.
7. **Thanks**: "Thanks a lot for listening! Now please fill out the part 2 of the forms."

The pages of data have a roll-out at the bottom ("Data +"): where the data comes from, how each temperature anomaly (air and sea) is counted, and the notes about the sea and the planes of the place on the screen.

- Weather, air quality and city search: free [Open-Meteo](https://open-meteo.com/) APIs, no key needed.
- Normal temperature: computed by the server from the Open-Meteo historical archive: the average daily low and high around today's date (±7 days) over 1991–2020, cached per place (~1 km) and day. The first lookup for a new place makes about 30 small requests; repeats are instant.
- Unusual weather right now: from the ~85 big cities in `cities.js`, the 5 whose temperature right now is furthest outside the usual 1991–2020 range (mean ± one standard deviation) for the same date and local hour, counted from the nearest edge of the range (warmer or colder). Inside the range counts as normal. No forecasts are used. The normals take about 30 spaced-out requests (a few minutes, longer if the free rate limit kicks in), are saved to `.cache/` and stay valid for ±5 days, so most days it is instant. The server starts working the list out as soon as it starts, and the page asks for it as soon as it opens.
- Sea: the temperature of the nearest sea from [NOAA OISST](https://www.ncei.noaa.gov/products/optimum-interpolation-sst), the distance to the coast from a coastline (Natural Earth) kept by the server.
- Planes: [FlyItalyADSB](https://flyitalyadsb.com/en/dati/api/) (with a key) or the open [adsb.fi](https://github.com/adsbfi/opendata) (no key). The counter refreshes every 3 seconds, within 500 km (463 km without a key, the most adsb.fi allows).

## Run it

You need [Node.js](https://nodejs.org/) 22 or newer. Nothing to install.

```bash
node server.js
```

Then open http://localhost:3000.

To try the whole study without waiting for it, open http://localhost:3000/?speed=30 : every minute of the study then lasts two seconds. `?debug` shows what goes in and out of the patches and adds buttons for the researcher: go to any page of the study at once (try me, list, place, own city, cruise, thanks) and "end timer", which ends the running timer as if its time had passed.

Opening `index.html` by double-click does not work: the sound, the unusual weather list and the plane counter need the server.

## FlyItalyADSB key (optional)

Copy `.env.example` to `.env` and paste your key after `FLYITALY_API_KEY=`. The `.env` file is not committed to git.

## Files

- `index.html` — page structure (intro, try me, the list of places, the city line, the page of a place, thanks, and the roll-out)
- `style.css` — look (white page, black text, Inter font)
- `app.js` — the study (pages, timers), the sound (the three patches), city search with suggestions, weather and the plane counter
- `cities.js` — the cities the list of unusual weather is picked from
- `server.js` — local server, proxy for the plane API, the climate-normal calculations, the distance to the coast
- `261110/` — the three RNBO patches (MIDIControl, AirSynth, "various") and the two recordings "various" plays
