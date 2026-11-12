# Now, Warming

A listening study. The listener hears the weather of a place as sound: a plane count, wind, temperature, humidity, air quality, the sea. The sound is made by four RNBO patches exported from Max (`261110/` and `261112/`); the page feeds them with the data of the place on the screen.

The study, page by page:

1. **Intro**: the title, which is steady, and "start". A letter goes out while the pointer is on it (it comes back when the pointer leaves), and that plays notes: the title has a patch of its own, `nowwarming261111`, which the pointer coming onto a letter triggers (it plays a short note, about 120 ms, and picks it itself, a new one each time; any message sets it off). Browsers start sound only after a click or a key press on the page, so until the first one the title is silent (in the browser of the Claude app it plays at once). The sound goes when the page is left.
2. **Info**: what the piece is, in three short paragraphs (it is made from real climate data, arriving live and turned into sound; there is no forecast and no record of the past, only what is happening now; it begins at start and ends when the listener leaves, with headphones if possible), and an arrow at the bottom to go on.
3. **Menu**: four ways to go on. **START LISTENING SESSION** runs through everything below, page after page, with the time of each. The other three are parts of it on their own, with no time limit and a "menu" in the bar to come back by: **input your city**, **try me**, and **take me on a cruise** (here the city changes every 10 seconds, through the big cities in a random order, for as long as the listener stays).
4. **Try me** (90 seconds): the listener learns how it works. Four instruments (Air, Rythm, SeaBass, inLand), all off to begin with, each with its data to play (every piece of data starts at a middle number, "Air temperature off normal" at 0). When the time is up the page says that the listener can go on.
5. **Weather**: the places with unusual weather right now (a list; the listener chooses one).
6. **Four places** (a minute each): the first is the listener's choice, then the bar offers three more of the list, one by one. The sound fades out when the minute is up. On top of each column of the page are the buttons of the instruments that play its data (Air, Rythm, SeaBass, inLand): the listener can turn one off, or down, and it stays so from place to place.
7. **Type your city** (6 minutes): the listener types the city where they are, and hears it. When the time is up the bar offers "take me on a cruise".
8. **The cruise** (3 minutes): the page itself goes through 9 places picked at random from the big cities, 20 seconds each. The data of those places is asked for in the background from the page of the listener's own city on, so that nothing has to be waited for when the page switches.
9. **Thanks**: "Thanks a lot for listening! Now please fill out the part 2 of the forms."

The pages of data have a roll-out at the bottom ("Data +"): where the data comes from, how each temperature anomaly (air and sea) is counted, a disclaimer (an anomaly is only a calculation and might not be caused by anthropogenic global warming), and the notes about the sea and the planes of the place on the screen, with the time it was last updated.

- Weather, air quality and city search: free [Open-Meteo](https://open-meteo.com/) APIs, no key needed.
- Normal temperature: computed by the server from the Open-Meteo historical archive: the average daily low and high around today's date (±7 days) over 1991–2020, cached per place (~1 km) and day. The first lookup for a new place makes about 30 small requests; repeats are instant. The big cities of `cities.js` need no lookup: their normal is read from the table of the list (below), so their pages show the very numbers the list was made of, at once.
- Unusual weather right now: from the ~85 big cities in `cities.js`, the 5 whose temperature right now is furthest outside the usual 1991–2020 range (mean ± one standard deviation) for the same date and local hour, counted from the nearest edge of the range (warmer or colder). Inside the range counts as normal. No forecasts are used. The normals take about 30 spaced-out requests (about five minutes: that is all the free service allows in a minute, and the hour of the day costs nothing extra), are saved to `.cache/` and stay valid for ±5 days. The server works them out ahead of time: when it starts, and then every hour, it makes sure there are normals for today and for the date 3 days on, and starts the work when there are none, so a visitor only waits for them on the very first start (or after the server has been off for more than a week). The normals do not depend on the year: once the dates of a year have been through, it is never done again. The page asks for the list as soon as it opens.
- Sea: the temperature of the nearest sea from [NOAA OISST](https://www.ncei.noaa.gov/products/optimum-interpolation-sst), the distance to the coast from a coastline (Natural Earth) kept by the server.
- Rythm: it hammers faster the more wind there is and the worse the air is, so while the wind is above 30 km/h the air quality is held at 1 (good) in the sound, whatever it is. On the try me page the air quality is then a grey cell that cannot be moved above 1 (it comes back to what the listener set when the wind drops to 30 or less); on the page of a place its box is grey.
- Planes: [FlyItalyADSB](https://flyitalyadsb.com/en/dati/api/) (with a key) or the open [adsb.fi](https://github.com/adsbfi/opendata) (no key). The counter refreshes every 3 seconds, within 500 km (463 km without a key, the most adsb.fi allows).

## Run it

You need [Node.js](https://nodejs.org/) 22 or newer. Nothing to install.

```bash
node server.js
```

Then open http://localhost:3000.

To try the whole study without waiting for it, open http://localhost:3000/?speed=30 : every minute of the study then lasts two seconds. `?debug` shows what goes in and out of the patches and adds buttons for the researcher: go to any page of the study at once (info, menu, try me, list, place, own city, cruise, thanks) and "end timer", which ends the running timer as if its time had passed.

Opening `index.html` by double-click does not work: the sound, the unusual weather list and the plane counter need the server.

## FlyItalyADSB key (optional)

Copy `.env.example` to `.env` and paste your key after `FLYITALY_API_KEY=`. The `.env` file is not committed to git.

## Files

- `index.html` — page structure (intro, info, menu, try me, the list of places, the city line, the page of a place, thanks, and the roll-out)
- `style.css` — look (white page, black text, Inter font)
- `app.js` — the study (pages, timers), the sound (the three patches), city search with suggestions, weather and the plane counter
- `cities.js` — the cities the list of unusual weather is picked from
- `server.js` — local server, proxy for the plane API, the climate-normal calculations, the distance to the coast
- `261110/` — the RNBO patches AirSynth, "various" and the title patch nowwarming261111, and the two recordings "various" plays
- `261112/` — the RNBO patch MIDIControl (plane count, wind and air temperature in, MIDI notes out)
