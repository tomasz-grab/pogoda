// Builds coastline.bin (read by coast.js) from the Natural Earth 1:10m coastline, which is public domain:
//   https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_10m_coastline.geojson
// Usage: node tools/build-coastline.js <ne_10m_coastline.geojson> [coastline.bin]
//
// The coastline is thinned out until no point is further than about 100 m from the original (Douglas-Peucker), which is
// finer than the data itself is accurate, and packed into one Int32Array: the number of lines, the number of points of
// each line, then the points as longitude and latitude in units of 0.00001 degrees.
const fs = require("fs");
const path = require("path");

const TOLERANCE = 0.001; // degrees of latitude, about 110 m
const SCALE = 1e5;

const [input, output = path.join(__dirname, "..", "coastline.bin")] = process.argv.slice(2);
if (!input) {
  console.error("Usage: node tools/build-coastline.js <ne_10m_coastline.geojson> [coastline.bin]");
  process.exit(1);
}

// Distance from a point to a segment in degrees, with longitude scaled to the latitude of the point
function distanceToSegment([x, y], [x1, y1], [x2, y2], scale) {
  const [ax, ay, bx, by, px, py] = [x1 * scale, y1, x2 * scale, y2, x * scale, y];
  const [dx, dy] = [bx - ax, by - ay];
  const length = dx * dx + dy * dy;
  const t = length === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / length));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

function simplify(points) {
  const keep = new Uint8Array(points.length);
  keep[0] = keep[points.length - 1] = 1;
  const stack = [[0, points.length - 1]];
  while (stack.length) {
    const [first, last] = stack.pop();
    let worst = 0;
    let index = -1;
    const scale = Math.cos(((points[first][1] + points[last][1]) / 2) * (Math.PI / 180));
    for (let i = first + 1; i < last; i++) {
      const distance = distanceToSegment(points[i], points[first], points[last], scale);
      if (distance > worst) [worst, index] = [distance, i];
    }
    if (worst > TOLERANCE) {
      keep[index] = 1;
      stack.push([first, index], [index, last]);
    }
  }
  return points.filter((_, i) => keep[i]);
}

const collection = JSON.parse(fs.readFileSync(input, "utf8"));
if (collection.type !== "FeatureCollection") throw new Error("That is not a FeatureCollection");

const lines = [];
let before = 0;
for (const { geometry } of collection.features) {
  const parts = geometry.type === "LineString" ? [geometry.coordinates] : geometry.type === "MultiLineString" ? geometry.coordinates : [];
  for (const part of parts) {
    before += part.length;
    // "Null Island", a joke square at 0°N 0°E in the data, is not a coast
    if (part.every(([lon, lat]) => Math.abs(lon) < 0.01 && Math.abs(lat) < 0.01)) continue;
    const thinned = simplify(part);
    if (thinned.length >= 2) lines.push(thinned);
  }
}

const count = lines.reduce((total, line) => total + line.length, 0);
const packed = new Int32Array(1 + lines.length + count * 2);
packed[0] = lines.length;
lines.forEach((line, i) => (packed[1 + i] = line.length));
let offset = 1 + lines.length;
for (const line of lines) {
  for (const [lon, lat] of line) {
    packed[offset++] = Math.round(lon * SCALE);
    packed[offset++] = Math.round(lat * SCALE);
  }
}

fs.writeFileSync(output, Buffer.from(packed.buffer));
console.log(`${lines.length} lines, ${before} points thinned to ${count}, ${(packed.byteLength / 1e6).toFixed(2)} MB written to ${output}`);
