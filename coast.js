// The distance from a place to the nearest coast, worked out from the Natural Earth 1:10m coastline (public domain) that
// tools/build-coastline.js packs into coastline.bin. It is exact to a few hundred metres, needs no network and answers
// in a millisecond or so. NOAA's sea temperature grid (0.25°) is not good for this: its nearest sea cell can be 15 to
// 20 km off the shore, so a city standing on the beach came out 15 km from the sea.
const fs = require("fs");
const path = require("path");

const COAST_FILE = path.join(__dirname, "coastline.bin");
const SCALE = 1e5; // the points are stored in units of 0.00001°
const RADIANS = Math.PI / 180;
const EARTH_RADIUS_KM = 6371;
const KM_PER_DEGREE = RADIANS * EARTH_RADIUS_KM;
const ROWS = 181; // one grid cell per degree: a row for every degree of latitude from -90 to 90 ...
const COLUMNS = 360; // ... and a column for every degree of longitude
const MAX_RING = 180;

let coast = null; // { points, cellStart, cellSegments }, loaded on first use

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

// The difference of two longitudes, the short way round the globe
const wrapLongitude = (degrees) => (degrees > 180 ? degrees - 360 : degrees < -180 ? degrees + 360 : degrees);

function haversineKm(lat1, lon1, lat2, lon2) {
  const a = Math.sin(((lat2 - lat1) * RADIANS) / 2) ** 2
    + Math.cos(lat1 * RADIANS) * Math.cos(lat2 * RADIANS) * Math.sin(((lon2 - lon1) * RADIANS) / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.sqrt(a));
}

// coastline.bin is one Int32Array: the number of lines, the number of points of each line, then every point as
// longitude and latitude. The segments (a point and the next one on the same line) are sorted into a grid of
// one-degree cells; one that crosses cell borders is in each of them.
function loadCoast() {
  const file = fs.readFileSync(COAST_FILE);
  const packed = new Int32Array(file.buffer.slice(file.byteOffset, file.byteOffset + file.length));
  const lineCount = packed[0];
  const first = 1 + lineCount;
  const points = Float64Array.from(packed.subarray(first), (value) => value / SCALE);

  const segments = []; // the index of the first point of every segment
  let start = 0;
  for (let line = 0; line < lineCount; line++) {
    const length = packed[1 + line];
    for (let i = 0; i < length - 1; i++) segments.push(start + i);
    start += length;
  }

  const cellsOf = (segment, visit) => {
    const [lon1, lat1, lon2, lat2] = points.subarray(2 * segment, 2 * segment + 4);
    const rows = [Math.floor(Math.min(lat1, lat2)) + 90, Math.floor(Math.max(lat1, lat2)) + 90].map((row) => clamp(row, 0, ROWS - 1));
    const columns = [Math.floor(Math.min(lon1, lon2)) + 180, Math.floor(Math.max(lon1, lon2)) + 180].map((column) => clamp(column, 0, COLUMNS - 1));
    for (let row = rows[0]; row <= rows[1]; row++) for (let column = columns[0]; column <= columns[1]; column++) visit(row * COLUMNS + column);
  };

  const cellStart = new Int32Array(ROWS * COLUMNS + 1);
  for (const segment of segments) cellsOf(segment, (cell) => cellStart[cell + 1]++);
  for (let cell = 0; cell < ROWS * COLUMNS; cell++) cellStart[cell + 1] += cellStart[cell];
  const cellSegments = new Int32Array(cellStart[ROWS * COLUMNS]);
  const filled = new Int32Array(ROWS * COLUMNS);
  for (const segment of segments) cellsOf(segment, (cell) => (cellSegments[cellStart[cell] + filled[cell]++] = segment));

  return { points, cellStart, cellSegments };
}

// { distanceKm, latitude, longitude } of the nearest point of the coast. The grid cells are searched in rings around
// the place, nearest first, until what has been found is nearer than anything in the cells not yet searched.
function nearestCoast(lat, lon) {
  coast ??= loadCoast();
  const { points, cellStart, cellSegments } = coast;
  const kmPerDegreeOfLongitude = KM_PER_DEGREE * Math.cos(lat * RADIANS);
  const row = clamp(Math.floor(lat) + 90, 0, ROWS - 1);
  const column = (((Math.floor(lon) + 180) % COLUMNS) + COLUMNS) % COLUMNS;

  let best = { km: Infinity, segment: -1, along: 0 };
  const search = (cellRow, cellColumn) => {
    if (cellRow < 0 || cellRow >= ROWS) return;
    const cell = cellRow * COLUMNS + ((cellColumn % COLUMNS) + COLUMNS) % COLUMNS;
    for (let i = cellStart[cell]; i < cellStart[cell + 1]; i++) {
      const segment = cellSegments[i];
      // the segment in kilometres east and north of the place, which is the origin (flat maps are fine at this scale).
      // The far end is placed from the near end, not from the place: a segment on the other side of the globe would
      // otherwise have its two ends wrapped to opposite sides and come out as a line across the whole map.
      const east = wrapLongitude(points[2 * segment] - lon);
      const ax = east * kmPerDegreeOfLongitude;
      const ay = (points[2 * segment + 1] - lat) * KM_PER_DEGREE;
      const bx = (east + wrapLongitude(points[2 * segment + 2] - points[2 * segment])) * kmPerDegreeOfLongitude;
      const by = (points[2 * segment + 3] - lat) * KM_PER_DEGREE;
      const [dx, dy] = [bx - ax, by - ay];
      const length = dx * dx + dy * dy;
      const along = length === 0 ? 0 : clamp(-(ax * dx + ay * dy) / length, 0, 1);
      const km = Math.hypot(ax + along * dx, ay + along * dy);
      if (km < best.km) best = { km, segment, along };
    }
  };

  for (let ring = 0; ring <= MAX_RING; ring++) {
    for (let cellRow = row - ring; cellRow <= row + ring; cellRow++) {
      const edge = cellRow === row - ring || cellRow === row + ring;
      for (let cellColumn = column - ring; cellColumn <= column + ring; cellColumn += edge || ring === 0 ? 1 : 2 * ring) {
        search(cellRow, cellColumn);
      }
    }
    // Anything in the next ring is at least this far: `ring` degrees of latitude away, or beyond the meridian `ring`
    // degrees of longitude away (the distance from a point to a meridian is asin(cos(latitude) * sin(degrees)))
    const reach = Math.min(
      ring * KM_PER_DEGREE,
      EARTH_RADIUS_KM * Math.asin(Math.cos(lat * RADIANS) * Math.sin(Math.min(ring, 89) * RADIANS)),
    );
    if (best.km <= reach) break;
  }

  const { segment, along } = best;
  const [lon1, lat1, lon2, lat2] = points.subarray(2 * segment, 2 * segment + 4);
  const latitude = lat1 + along * (lat2 - lat1);
  const longitude = wrapLongitude(lon1 + along * wrapLongitude(lon2 - lon1));
  return { distanceKm: haversineKm(lat, lon, latitude, longitude), latitude, longitude };
}

module.exports = { nearestCoast, haversineKm };
