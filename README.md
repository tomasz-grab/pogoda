# Now, Warming

A listening study. The listener hears the weather of a place as sound: a plane count, wind, temperature, humidity, air quality, the sea. The sound is made by four RNBO patches exported from Max (`261110/` and `261112/`); the page feeds them with the data of the place on the screen.

The study, page by page:

1. **Intro**: the title, which is steady, and "start", which fades in and out slowly. A letter goes out while the pointer is on it (it comes back when the pointer leaves), and that plays notes: the title has a patch of its own, `nowwarming261111`, which the pointer coming onto a letter triggers (it plays a short note, about 120 ms, and picks it itself, a new one each time; any message sets it off). Browsers start sound only after a click or a key press on the page, so until the first one the title is silent (in the browser of the Claude app it plays at once). The sound goes when the page is left.
2. **Info**: what the piece is, in one paragraph (it is made from real climate data, which arrives live and is turned into sound; there are no records from the past and no forecasts of the future*; only what is happening right now is heard; the piece starts at start and ends when the listener leaves; headphones if possible, and listen for as long as you like), and under it a smaller, grey footnote for the asterisk (past data is used for one thing only: the average temperature since 1991, so that the piece can tell whether today's temperature is unusual; an unusual temperature is not always caused by global warming, this is only a rough estimate, and it can also come from natural events such as El Niño, which is happening now, November 2026), and an arrow at the bottom to go on.
3. **Menu**: four ways to go on. **START LISTENING SESSION** runs through everything below, page after page (each page has its time, which is not shown on the screen). The other three are parts of it on their own, with no time limit and a "menu" in the bar to come back by: **input your city**, **try me**, and **take me on a cruise** (here the city changes every 10 seconds, through the big cities in a random order, for as long as the listener stays).
4. **Beginning of the session** (the address `/session`): a page laid out like the info page. It says what the piece is for (a placeholder in red until the author's own text is in: present-moment data, not doom, not activist art) and what is going to happen in the session, with its times (about 15 minutes: try me, a minute and a half; four places, a minute each; the listener's city, 6 minutes; a cruise of nine places, a new one every 20 seconds, 3 minutes; the times are filled in from `STUDY` in `app.js`). **No time is counted down on the screen anywhere**: a count made the session feel like a game and pointed to what comes next. Every page of the session still has its time, but it runs unseen; when it is up the bar says so and offers the way on (an arrow). The arrow of this page goes on to try me.
5. **Try me** (90 seconds, unseen): the listener learns how it works. A red placeholder line under the heading says that the mapping is a free interpretation (the data are turned into sound by arbitrary choices). Four instruments (Air, Rhythm, SeaBass, inLand), all off to begin with, each with its data to play (every piece of data starts at a middle number, "Air temperature off normal" at 0). When the time is up the page says that the listener can go on.
6. **Weather**: the places with unusual weather right now (a list; the listener chooses one).
7. **Four places** (a minute each): the first is the listener's choice, then the bar offers three more of the list, one by one. The sound fades out when the minute is up. The page of a place is the table of try me with the data of the place under the instruments: Air is one column with two under it (the weather on the left, the planes on the right), then Rhythm (the air quality), then SeaBass and inLand (the sea). Each instrument has its number, name, switch and volume on top, as on try me, and the page says that the sliders are there for the listener to set the volume of each instrument; what is off or down stays so from place to place. A figure that is not as it should be has its own colour: the temperature and its "Compared to normal" are green when it is normal, yellow up to 3°C off normal and burgundy when it is further off (the same for the sea); the air quality goes from green (good) through yellow (fair) and orange (moderate) to burgundy (poor, very poor). The fields of "Air temperature off normal", "Air temperature" (it takes the colour of how far off normal it is), "Sea temperature off normal" and "Air quality" on try me have the same colours. Under the plane count a line about aviation (a placeholder in red for now) is to say that the planes are not the city's doing.
8. **Type your city** (6 minutes): the listener types the city where they are, and hears it. When the time is up the bar offers "take me on a cruise".
9. **The cruise** (3 minutes): the page itself goes through 9 places picked at random from the big cities, 20 seconds each. The data of those places is asked for in the background from the page of the listener's own city on, so that nothing has to be waited for when the page switches. The name of the place changes colour with every place and blinks once.
10. **Thanks**: "Thanks a lot for listening! Now please fill out the part 2 of the forms."

The pages of data have a roll-out at the bottom ("Data +"): where the data comes from, how each temperature anomaly (air and sea) is counted, a disclaimer (an anomaly is only a calculation and might not be caused by anthropogenic global warming), and the notes about the sea and the planes of the place on the screen, with the time it was last updated.

- Weather, air quality and city search: free [Open-Meteo](https://open-meteo.com/) APIs, no key needed.
- Normal temperature: computed by the server from the Open-Meteo historical archive: the average daily low and high around today's date (±7 days) over 1991–2020, cached per place (~1 km) and day. The first lookup for a new place makes about 30 small requests; repeats are instant. The big cities of `cities.js` need no lookup: their normal is read from the table of the list (below), so their pages show the very numbers the list was made of, at once.
- Unusual weather right now: from the ~85 big cities in `cities.js`, the 5 whose temperature right now is furthest outside the usual 1991–2020 range (mean ± one standard deviation) for the same date and local hour, counted from the nearest edge of the range (warmer or colder). Inside the range counts as normal. No forecasts are used. The normals take about 30 spaced-out requests (about five minutes: that is all the free service allows in a minute, and the hour of the day costs nothing extra), are saved to `.cache/` and stay valid for ±5 days. The server works them out ahead of time: when it starts, and then every hour, it makes sure there are normals for today and for the date 3 days on, and starts the work when there are none, so a visitor only waits for them on the very first start (or after the server has been off for more than a week). The normals do not depend on the year: once the dates of a year have been through, it is never done again. The page asks for the list as soon as it opens.
- Sea: the temperature of the nearest sea from [NOAA OISST](https://www.ncei.noaa.gov/products/optimum-interpolation-sst), the distance to the coast from a coastline (Natural Earth) kept by the server.
- Rhythm: it hammers faster the more wind there is and the worse the air is, so while the wind is above 30 km/h the air quality is held at 1 (good) in the sound, whatever it is. On the try me page the air quality is then a grey cell that cannot be moved above 1 (it comes back to what the listener set when the wind drops to 30 or less); on the page of a place its figure is grey.
- Planes: [FlyItalyADSB](https://flyitalyadsb.com/en/dati/api/) (with a key) or the open [adsb.fi](https://github.com/adsbfi/opendata) (no key). The counter refreshes every 3 seconds, within 500 km (463 km without a key, the most adsb.fi allows).

## Run it

You need [Node.js](https://nodejs.org/) 22 or newer. Nothing to install.

```bash
node server.js
```

Then open http://localhost:3000.

To try the whole study without waiting for it, open http://localhost:3000/?speed=30 : every minute of the study then lasts two seconds. `?debug` shows what goes in and out of the patches and adds buttons for the researcher: go to any page of the study at once (info, menu, begin, try me, list, place, own city, cruise, thanks) and "end timer", which ends the running timer as if its time had passed.

Opening `index.html` by double-click does not work: the sound, the unusual weather list and the plane counter need the server.

## Addresses

Every part of the site has an address of its own, so that it can be linked to and typed into the address bar. The same page answers all of them and opens what the address names; the back button works between them.

| Address | What it opens |
| --- | --- |
| `/` | the title |
| `/info` | the info page |
| `/menu` | the menu |
| `/session` | the whole listening session (it opens with a page that says what is going to happen, then try me, the list, the places, the listener's own city and the cruise follow one another, and the address stays `/session` all the way until the thanks) |
| `/tryme` | try me on its own (no time limit) |
| `/city` | input your city, on its own |
| `/cruise` | the cruise on its own (a new city every 10 seconds) |
| `/thanks` | the last page (the session ends here) |

The list is `ROUTES` in `app.js` and `PAGES` in `server.js` (keep the two the same); a closing slash or capitals in an address are put right by the server. `?debug` and `?speed=30` stay in the address. A page opened straight from its address has no click behind it, so the browser keeps the sound off until the first click or key press: the cruise says so in its bar.

## The first version

The site as it was when it was submitted (commit `65be5da`, 5 December 2026) stays on the internet at `/firstversion`, with all of its pages (`/firstversion/session`, `/firstversion/tryme`, `/firstversion/city`, `/firstversion/cruise`, `/firstversion/info`, `/firstversion/menu`, `/firstversion/thanks`), while the main version at `/` goes on changing. It is a copy in the folder `firstversion/` that has its own page, style, script, RNBO patches and recordings, so that nothing done to the main version reaches it: **do not edit the files in `firstversion/`**. Compared with the main version's text of that day it only knows where it lives (`<base href="/firstversion/">` in its `index.html` and `BASE` in its `app.js`). `server.js` answers its addresses and files; its requests to `/firstversion/api/` are answered by the main `/api/`, which is therefore the one thing they share: keep that API as it is for the old page (add things, do not change what it answers).

## The final version

`/finalversion` is the working copy: a copy of the main version made on 7 December 2026 (commit `01e2e91`), in the folder `finalversion/`. It is laid out like the first version: its own page, style, script, RNBO patches and recordings, `<base href="/finalversion/">` in its `index.html` and `BASE` in its `app.js` (read from that line), and the same `/api/`. **All the changes until 12 December 2026 go into `finalversion/`.** The main version at `/` (the files in the root of the project) and the first version at `/firstversion` are not changed meanwhile: the root is to be made again later, and improved in the future. If the final version is ever moved to the root, the line `<base href="/finalversion/">` is the only thing to change (to `<base href="/">`). `server.js` answers the addresses and files of both copies (`COPIES`), and `/finalversion/api/` is the main `/api/`.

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
