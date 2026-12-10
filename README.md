# Roadfeel

Personal road-roughness logger for the roads you actually drive. Built for rural driving around Lake Placid: the phone rides in the car, the map fills in with the stretches you know, and a smoother route can be handed to Google Maps.

It is a static site. [GitHub Pages](https://brokkssmidja.github.io/roadfeel/) serves this repository from the main branch root (`/`). No build step. Leaflet is vendored; map tiles and routing use public servers when you are online.

```sh
python3 -m http.server
npm test
```

## Recording

Put the phone flat, screen up, where it will not slide. Hit record. iOS asks for motion permission on that tap. The screen stays on via the Wake Lock API.

Recording only works while this page is open and the screen is on. A browser cannot keep sampling after you leave or the phone sleeps.

Play demo drive runs a synthetic pass — twice — along the real Lake Placid to Keene road, with a smooth third, an ordinary third, a rough third, three potholes, and a stop. Same scorer as a live trip, so the map can be checked in a driveway.

## How a score is made

The phone reports acceleration including gravity.

1. A slow filter tracks the gravity vector, so the phone can sit flat or tilted as long as it does not swing loose.
2. Acceleration is projected onto that axis. A high-pass filter removes gravity and slow tilt. What remains is vertical vibration.
3. Roughness is the root-mean-square of that signal over about a second.
4. Divide by speed. The same road should not look worse only because you drove faster. This is not the International Roughness Index; it is a phone-sized stand-in.
5. Samples under about 10 mph (4.5 m/s) are dropped, including stops. Crawling, door slams, and walking the phone back into the house would otherwise dominate.
6. A sharp spike over 6.5 m/s², at least 18 m from the last one, is a bump.

Some phones report acceleration in g instead of m/s². The first third of a second decides which, and the rest of the trip is scaled.

## Segments

Readings land in cells about **50 m** on a side, keyed by latitude, longitude, and a **90° heading quadrant** (boundaries at 45°, 135°, 225°, 315°).

A geohash was the other obvious grid. It mixes the two directions of a two-lane road, and its cells jump in size by powers of two. These bins stay near 50 m around the Adirondacks, and a quadrant is wide enough that ordinary GPS course noise does not split one pass into parallel keys.

Each continuous visit to a cell is one pass. The cell's score is the average of pass scores, so a second drive counts as much as the first, not as much as every extra sample. The line on the map is drawn along the heading you actually held, through the cell center.

Tradeoffs: a road near 45° can flicker between quadrants, a hairpin can split one stretch across several cells, and a diagonal road looks like a staircase of cells rather than a surveyed centerline. GPS error under Adirondack canopy can put a bump in the neighboring cell.

## Cars

Each car (really: each phone mount) is a profile. "Set baseline from my roads" stores the median segment score for that profile. Map colors and route scores are multiples of that baseline, so 1× is your ordinary road and 2× is twice as rough. Until you do that, colors are relative to the current median and the map says it is not calibrated. The demo profile calibrates itself.

## Routes

Start and destination are looked up with [Photon](https://photon.komoot.io/) (biased toward Lake Placid; `44.28, -73.98` also works). Alternatives come from the public [Valhalla](https://valhalla.openstreetmap.de/) instance, which in this region will offer a second corridor when one exists. If that server fails, the app falls back to the [OSRM demo server](https://router.project-osrm.org/), which often has only one plausible road out here. Neither needs a key. Both are best-effort and can be down or rate-limited.

A route is scored from the segments you have already logged. Unknown stretches count as slightly worse than your baseline when ordering routes, and they are not pretended to be measurements. If less than half the route is in your log, the card says so. Open in Google Maps builds `https://www.google.com/maps/dir/?api=1&origin=…&destination=…&waypoints=…` with up to eight waypoints so the chosen corridor survives the handoff. Google may still redraw the last mile.

## Data, and what a future share would send

Everything lives in IndexedDB on this phone. Export writes a JSON backup. Import merges by id (a matching record is replaced). Delete all wipes the database.

A live trip is not stored as a GPS track. What is kept:

- segment aggregates (score, pass count, bump count, last driven date), per car
- individual bump points, for your own map
- a trip summary: start time, end time, distance, sample count, bump count

`buildSharePayload` in `js/share.js` is the shape an opt-in upload would be allowed to use later. It is not called against any server.

- one row per segment: cell center, heading quadrant, mean score, pass count, bump count
- only the middle of each trip — the first and last 300 m never enter those share counters, so the driveway and the destination are not in the aggregate
- no accelerometer stream and no polyline

Your backup is a different file. It is for you, and it does include bump locations. The share payload does not.

## Limits

- The mount, the tires, and the car's suspension dominate the raw signal. A baseline makes cars comparable to each other; it does not make this a survey.
- Speed normalization is a single division, not a quarter-car model. Very fast and very slow passes on the same road can still disagree.
- Fixes worse than about 80 m, and jumps over 400 m, are ignored.
- The public routing servers see the two endpoints of a search and nothing else. Map tiles are OpenStreetMap, drawn by [OSM France](https://www.openstreetmap.fr/).
- Offline, the app shell still opens (it is an installable PWA). Tiles and new routes need a network. Recording needs motion and GPS, which need this page in front.

## Tests

`npm test` runs the scoring, segment, trim, route-scoring, and demo-drive checks with Node's built-in test runner. No browser required.
