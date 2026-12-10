import { colorForNormalized } from './color.js';
import { simulateDemo } from './demo.js';
import { motionPermissionFromGesture, requestWakeLock, startRecording } from './session.js';
import {
  baselineFromSegments,
  foldPasses,
  mergePassesIntoSegments,
  scoreAt,
  segmentLine,
} from './segments.js';
import { annotateShareable, buildBackup, isBackup, markBumpsShareable, summarizeTrip } from './share.js';
import { clearAll, loadState, putRecords, saveActiveProfile } from './storage.js';
import { annotateRoutes, fetchAlternativeRoutes, geocodePlace } from './routing.js';

const VIEWS = ['record', 'map', 'route', 'data'];
const TILES = 'https://{s}.tile.openstreetmap.fr/osmfr/{z}/{x}/{y}.png';
const TILE_ATTR =
  '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> &copy; <a href="https://www.openstreetmap.fr/">OSM France</a>';

const state = {
  profiles: [],
  segments: [],
  bumps: [],
  trips: [],
  activeProfileId: null,
  session: null,
  recording: false,
  wakeLock: null,
  map: null,
  mapLayer: null,
  routeMap: null,
  routeLayer: null,
  fitToken: 0,
  lastFit: -1,
  deleteArmed: false,
};

const $ = (id) => document.getElementById(id);

function activeProfile() {
  return state.profiles.find((p) => p.id === state.activeProfileId) || state.profiles[0] || null;
}

function formatWhen(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

function formatMin(seconds) {
  const m = Math.max(1, Math.round((seconds || 0) / 60));
  return `${m} min`;
}

function formatMi(meters) {
  const mi = (meters || 0) / 1609.344;
  return `${mi < 10 ? mi.toFixed(1) : Math.round(mi)} mi`;
}

function setRecordStatus(text) {
  $('record-status').textContent = text || '';
}

function setDataStatus(text) {
  $('data-status').textContent = text || '';
}

function renderProfiles() {
  const select = $('profile');
  const current = select.value;
  select.replaceChildren();
  for (const profile of state.profiles) {
    const opt = document.createElement('option');
    opt.value = profile.id;
    opt.textContent = profile.name;
    select.append(opt);
  }
  const profile = activeProfile();
  if (profile) select.value = profile.id;
  else if (current) select.value = current;
  renderBaseline();
}

function renderBaseline() {
  const profile = activeProfile();
  $('baseline-line').textContent = profile?.baseline > 0 ? 'Calibrated to your roads.' : 'Not calibrated.';
}

function paintStats(info) {
  if (!info) {
    $('stat-speed').textContent = '—';
    $('stat-feel').textContent = '—';
    $('stat-bumps').textContent = '—';
    return;
  }
  $('stat-speed').textContent = Number.isFinite(info.speed)
    ? String(Math.round(info.speed * 2.236936))
    : '—';
  const profile = activeProfile();
  if (info.ready && info.raw != null && profile?.baseline > 0) {
    $('stat-feel').textContent = `${(info.raw / profile.baseline).toFixed(1)}×`;
  } else if (info.ready && info.raw != null) {
    $('stat-feel').textContent = info.raw.toFixed(2);
  } else if (state.recording) {
    $('stat-feel').textContent = '…';
  } else {
    $('stat-feel').textContent = '—';
  }
  $('stat-bumps').textContent = String(info.bumps ?? 0);
}

function setRecording(on) {
  state.recording = on;
  const btn = $('record');
  btn.textContent = on ? 'Stop' : 'Record';
  btn.dataset.on = on ? '1' : '0';
  btn.setAttribute('aria-pressed', on ? 'true' : 'false');
  $('demo').disabled = on;
  $('profile').disabled = on;
}

function tileLayer() {
  return L.tileLayer(TILES, {
    subdomains: 'abc',
    maxZoom: 19,
    attribution: TILE_ATTR,
  });
}

function ensureMap() {
  if (state.map || !globalThis.L) return;
  state.map = L.map('map', { zoomControl: true }).setView([44.2795, -73.9799], 12);
  tileLayer().addTo(state.map);
  state.mapLayer = L.layerGroup().addTo(state.map);
}

function ensureRouteMap() {
  if (state.routeMap || !globalThis.L) return;
  state.routeMap = L.map('route-map', { zoomControl: false }).setView([44.2795, -73.9799], 11);
  L.control.zoom({ position: 'topright' }).addTo(state.routeMap);
  tileLayer().addTo(state.routeMap);
  state.routeLayer = L.layerGroup().addTo(state.routeMap);
}

function drawMap() {
  ensureMap();
  if (!state.mapLayer) return;
  state.mapLayer.clearLayers();
  const profile = activeProfile();
  const saved = profile?.baseline > 0;
  const base = saved ? profile.baseline : baselineFromSegments(state.segments, profile?.id);
  $('legend-note').hidden = Boolean(saved) || !(base > 0);
  const bounds = [];
  let drawn = 0;
  for (const seg of state.segments) {
    const st = seg.profiles?.[profile?.id];
    if (!st || !(st.passCount > 0) || st.meanRaw == null) continue;
    const norm = base > 0 ? st.meanRaw / base : 1;
    const heading = Number.isFinite(seg.drawHeading) ? seg.drawHeading : [0, 90, 180, 270][seg.headingBin] || 0;
    const line = segmentLine(seg.lat, seg.lon, heading);
    const score = base > 0 ? `${norm.toFixed(1)}×` : st.meanRaw.toFixed(3);
    const passes = `${st.passCount} ${st.passCount === 1 ? 'pass' : 'passes'}`;
    L.polyline(line.map((p) => [p.lat, p.lon]), {
      color: colorForNormalized(norm),
      weight: 8,
      opacity: 0.95,
      lineCap: 'round',
      lineJoin: 'round',
    })
      .bindPopup(
        `<div class="pop"><strong>${score}</strong><div>${passes}</div><div>Last ${formatWhen(st.lastDriven)}</div></div>`,
        { className: 'roadfeel-pop' },
      )
      .addTo(state.mapLayer);
    bounds.push([seg.lat, seg.lon]);
    drawn += 1;
  }
  for (const bump of state.bumps) {
    if (bump.profileId !== profile?.id) continue;
    L.circleMarker([bump.lat, bump.lon], {
      radius: 5,
      color: '#1a100c',
      weight: 1,
      fillColor: '#ff5c1c',
      fillOpacity: 0.95,
    })
      .bindPopup('<div class="pop"><strong>Bump</strong></div>', { className: 'roadfeel-pop' })
      .addTo(state.mapLayer);
  }
  $('map-empty').hidden = drawn > 0;
  if (drawn && state.lastFit !== state.fitToken) {
    state.map.fitBounds(bounds, { padding: [32, 32] });
    state.lastFit = state.fitToken;
  }
}

function setView(name) {
  if (!VIEWS.includes(name)) name = 'record';
  for (const view of VIEWS) {
    $(`view-${view}`).hidden = view !== name;
    const tab = document.querySelector(`[data-tab="${view}"]`);
    if (view === name) tab.setAttribute('aria-current', 'page');
    else tab.removeAttribute('aria-current');
  }
  if (location.hash !== `#${name}`) history.replaceState(null, '', `#${name}`);
  if (name === 'map') {
    ensureMap();
    setTimeout(() => {
      if (!state.map) return;
      state.map.invalidateSize();
      drawMap();
    }, 40);
  }
  if (name === 'route') {
    ensureRouteMap();
    setTimeout(() => state.routeMap && state.routeMap.invalidateSize(), 40);
  }
}

async function commitRecording(result, profileId) {
  const annotated = annotateShareable(result.samples);
  const passes = foldPasses(annotated.samples);
  const marked = markBumpsShareable(result.bumps, annotated.samples);
  if (!passes.length) return { empty: true, distanceM: annotated.distanceM };
  const merged = mergePassesIntoSegments(
    new Map(state.segments.map((s) => [s.id, s])),
    passes,
    profileId,
    result.endedAt,
  );
  const changed = [];
  const seen = new Set();
  for (const pass of passes) {
    if (seen.has(pass.key)) continue;
    seen.add(pass.key);
    changed.push(merged.get(pass.key));
  }
  state.segments = [...merged.values()];
  const bumpRecords = marked.map((b) => ({
    id: b.id || crypto.randomUUID(),
    profileId,
    lat: b.lat,
    lon: b.lon,
    severity: Math.round(b.severity * 10) / 10,
    at: result.endedAt,
    shareable: Boolean(b.shareable),
  }));
  const trip = summarizeTrip({
    id: crypto.randomUUID(),
    profileId,
    startedAt: result.startedAt,
    endedAt: result.endedAt,
    distanceM: annotated.distanceM,
    sampleCount: annotated.samples.length,
    bumpCount: bumpRecords.length,
  });
  await putRecords('segments', changed);
  await putRecords('bumps', bumpRecords);
  await putRecords('trips', [trip]);
  state.bumps.push(...bumpRecords);
  state.trips.push(trip);
  state.fitToken += 1;
  return { empty: false, distanceM: annotated.distanceM };
}

let paintAt = 0;
function onTick(info) {
  const now = performance.now();
  if (now - paintAt < 200) return;
  paintAt = now;
  paintStats(info);
}

async function releaseWakeLock() {
  const pending = state.wakeLock;
  state.wakeLock = null;
  if (!pending) return;
  try {
    const lock = await pending;
    await lock?.release();
  } catch {
    /* already released */
  }
}

async function stopRecording() {
  const session = state.session;
  state.session = null;
  setRecording(false);
  await releaseWakeLock();
  if (!session) return;
  const result = await session.stop();
  paintStats(null);
  const profile = activeProfile();
  if (!profile) return;
  try {
    const saved = await commitRecording(result, profile.id);
    if (saved.empty) {
      setRecordStatus('No moving samples were captured.');
      return;
    }
    setRecordStatus('');
    setView('map');
  } catch {
    setRecordStatus("Couldn't save this drive.");
  }
}

async function beginRecording(permission) {
  let answer = 'granted';
  try {
    answer = await permission;
  } catch {
    answer = 'denied';
  }
  if (answer !== 'granted') {
    await releaseWakeLock();
    setRecordStatus('Motion permission is needed to record.');
    return;
  }
  setRecordStatus('');
  setRecording(true);
  paintStats({ speed: null, raw: null, ready: false, bumps: 0 });
  state.session = startRecording({
    onTick,
    onError(code) {
      if (code === 'denied' || code === 'geo') {
        setRecordStatus('Location is needed to record.');
        if (code === 'denied') void stopRecording();
      } else if (code === 'motion') {
        setRecordStatus("This phone isn't sending motion data.");
      }
    },
  });
}

async function playDemo() {
  if (state.recording || $('demo').disabled) return;
  $('demo').disabled = true;
  setRecordStatus('Playing demo…');
  await new Promise((resolve) => setTimeout(resolve, 40));
  try {
    let profile = state.profiles.find((p) => p.name === 'Demo car');
    if (!profile) {
      profile = {
        id: crypto.randomUUID(),
        name: 'Demo car',
        baseline: null,
        createdAt: new Date().toISOString(),
      };
      state.profiles.push(profile);
      await putRecords('profiles', [profile]);
    }
    const demo = simulateDemo();
    const ended = new Date().toISOString();
    for (const trip of demo.trips) {
      await commitRecording(
        { samples: trip.samples, bumps: trip.bumps, startedAt: ended, endedAt: ended },
        profile.id,
      );
    }
    profile.baseline = baselineFromSegments(state.segments, profile.id);
    await putRecords('profiles', [profile]);
    state.activeProfileId = profile.id;
    await saveActiveProfile(profile.id);
    renderProfiles();
    setRecordStatus('');
    setView('map');
  } catch (err) {
    console.error(err);
    setRecordStatus('Demo failed.');
  } finally {
    if (!state.recording) $('demo').disabled = false;
  }
}

function drawRoutes(routes) {
  ensureRouteMap();
  if (!state.routeLayer) return;
  state.routeLayer.clearLayers();
  const bounds = [];
  routes.forEach((route, index) => {
    const latlngs = route.coordinates.map((p) => [p.lat, p.lon]);
    const color =
      !route.lowCoverage && route.feel != null ? colorForNormalized(route.feel) : '#9a9488';
    L.polyline(latlngs, {
      color,
      weight: index === 0 ? 6 : 4,
      opacity: index === 0 ? 0.95 : 0.7,
    }).addTo(state.routeLayer);
    for (const p of latlngs) bounds.push(p);
  });
  if (bounds.length) {
    const sheet = document.querySelector('.route-sheet');
    const wide = window.innerWidth >= 960;
    const pad = sheet
      ? wide
        ? { paddingTopLeft: [sheet.offsetWidth + 36, 28], paddingBottomRight: [28, 28] }
        : { paddingTopLeft: [24, 20], paddingBottomRight: [24, sheet.offsetHeight + 16] }
      : { padding: [36, 36] };
    state.routeMap.invalidateSize();
    state.routeMap.fitBounds(bounds, pad);
  }
}

function renderRoutes(routes) {
  const root = $('route-results');
  root.replaceChildren();
  const calibrated = activeProfile()?.baseline > 0;
  for (const [index, route] of routes.entries()) {
    const card = document.createElement('article');
    card.className = 'route-card';
    const head = document.createElement('div');
    head.className = 'route-head';
    const title = document.createElement('strong');
    title.textContent = routes.length > 1 ? `Route ${index + 1}` : 'Route';
    const meta = document.createElement('span');
    meta.textContent = `${formatMin(route.durationS)} · ${formatMi(route.distanceM)}`;
    head.append(title, meta);

    const feel = document.createElement('p');
    feel.className = 'feel';
    if (route.known === 0) feel.textContent = '—';
    else if (calibrated && route.feel != null) feel.textContent = `${route.feel.toFixed(1)}×`;
    else feel.textContent = route.meanRaw.toFixed(3);

    const cov = document.createElement('p');
    cov.className = 'cov';
    cov.textContent =
      route.known === 0
        ? 'None of this route is in your log yet.'
        : `${Math.round(route.coverage * 100)}% on roads you've logged`;
    card.append(head, feel, cov);
    if (route.lowCoverage && route.known > 0) {
      const warn = document.createElement('p');
      warn.className = 'warn';
      warn.textContent = "Most of this route isn't in your log yet.";
      card.append(warn);
    }
    const open = document.createElement('a');
    open.className = 'solid';
    open.href = route.googleUrl;
    open.target = '_blank';
    open.rel = 'noopener noreferrer';
    open.textContent = 'Open in Google Maps';
    card.append(open);
    root.append(card);
  }
}

async function findRoutes(event) {
  event.preventDefault();
  const from = $('from').value.trim();
  const to = $('to').value.trim();
  if (!from || !to) return;
  const button = $('route-go');
  button.disabled = true;
  $('route-status').textContent = 'Looking…';
  $('route-results').replaceChildren();
  try {
    const origin = await geocodePlace(from);
    const destination = await geocodePlace(to);
    if (!origin || !destination) {
      $('route-status').textContent = 'No place matched that.';
      return;
    }
    const routes = await fetchAlternativeRoutes(origin, destination);
    const profile = activeProfile();
    const index = new Map();
    for (const seg of state.segments) {
      const stats = seg.profiles?.[profile?.id];
      if (stats && stats.passCount > 0 && stats.meanRaw != null) index.set(seg.id, stats.meanRaw);
    }
    const ranked = annotateRoutes(routes, {
      lookup: (lat, lon, heading) => scoreAt(index, lat, lon, heading),
      baseline: profile?.baseline > 0 ? profile.baseline : null,
      origin,
      destination,
    });
    $('route-status').textContent = '';
    renderRoutes(ranked);
    drawRoutes(ranked);
  } catch (err) {
    console.error(err);
    $('route-status').textContent = "Couldn't fetch routes.";
  } finally {
    button.disabled = false;
  }
}

async function ensureDefaultProfile() {
  const loaded = await loadState();
  state.profiles = loaded.profiles;
  state.segments = loaded.segments;
  state.bumps = loaded.bumps;
  state.trips = loaded.trips;
  state.activeProfileId = loaded.activeProfileId;
  if (!state.profiles.length) {
    const profile = {
      id: crypto.randomUUID(),
      name: 'My car',
      baseline: null,
      createdAt: new Date().toISOString(),
    };
    await putRecords('profiles', [profile]);
    await saveActiveProfile(profile.id);
    state.profiles = [profile];
    state.activeProfileId = profile.id;
  } else if (!state.profiles.some((p) => p.id === state.activeProfileId)) {
    state.activeProfileId = state.profiles[0].id;
    await saveActiveProfile(state.activeProfileId);
  }
}

function bind() {
  document.querySelectorAll('[data-tab]').forEach((button) => {
    button.addEventListener('click', () => setView(button.dataset.tab));
  });
  window.addEventListener('hashchange', () => setView(location.hash.slice(1)));

  $('profile').addEventListener('change', async () => {
    state.activeProfileId = $('profile').value;
    await saveActiveProfile(state.activeProfileId);
    renderBaseline();
    state.fitToken += 1;
    if (!$('view-map').hidden) drawMap();
  });

  $('record').addEventListener('click', () => {
    if (state.recording) {
      void stopRecording();
      return;
    }
    const permission = motionPermissionFromGesture();
    state.wakeLock = requestWakeLock();
    void beginRecording(permission);
  });

  $('demo').addEventListener('click', () => void playDemo());
  $('route-form').addEventListener('submit', (event) => void findRoutes(event));

  $('add-profile').addEventListener('submit', async (event) => {
    event.preventDefault();
    const input = event.target.elements.name;
    const name = input.value.trim().replace(/\s+/g, ' ').slice(0, 32);
    if (!name) return;
    const profile = {
      id: crypto.randomUUID(),
      name,
      baseline: null,
      createdAt: new Date().toISOString(),
    };
    state.profiles.push(profile);
    state.activeProfileId = profile.id;
    await putRecords('profiles', [profile]);
    await saveActiveProfile(profile.id);
    input.value = '';
    renderProfiles();
    state.fitToken += 1;
  });

  $('calibrate').addEventListener('click', async () => {
    const profile = activeProfile();
    if (!profile) return;
    const base = baselineFromSegments(state.segments, profile.id);
    if (!(base > 0)) {
      $('baseline-line').textContent = 'Drive a road first.';
      return;
    }
    profile.baseline = base;
    await putRecords('profiles', [profile]);
    $('baseline-line').textContent = 'Calibrated to your roads.';
    state.fitToken += 1;
    if (state.mapLayer) drawMap();
  });

  $('export').addEventListener('click', () => {
    const backup = buildBackup(state, new Date().toISOString());
    const blob = new Blob([JSON.stringify(backup)], { type: 'application/json' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = `roadfeel-${new Date().toISOString().slice(0, 10)}.json`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  });

  $('import').addEventListener('click', () => $('import-file').click());
  $('import-file').addEventListener('change', async () => {
    const file = $('import-file').files && $('import-file').files[0];
    $('import-file').value = '';
    if (!file) return;
    try {
      const data = JSON.parse(await file.text());
      if (!isBackup(data)) {
        setDataStatus("That file isn't a Roadfeel backup.");
        return;
      }
      await putRecords('profiles', data.profiles);
      await putRecords('segments', data.segments);
      await putRecords('bumps', data.bumps);
      await putRecords('trips', data.trips);
      if (data.activeProfileId) await saveActiveProfile(data.activeProfileId);
      await ensureDefaultProfile();
      renderProfiles();
      state.fitToken += 1;
      if (state.mapLayer) drawMap();
      setDataStatus('Imported.');
    } catch {
      setDataStatus("That file isn't a Roadfeel backup.");
    }
  });

  let deleteTimer = 0;
  $('delete').addEventListener('click', async () => {
    const button = $('delete');
    if (!state.deleteArmed) {
      state.deleteArmed = true;
      button.textContent = 'Tap again to delete';
      deleteTimer = setTimeout(() => {
        state.deleteArmed = false;
        button.textContent = 'Delete all';
      }, 4000);
      return;
    }
    clearTimeout(deleteTimer);
    state.deleteArmed = false;
    button.textContent = 'Delete all';
    await clearAll();
    state.profiles = [];
    state.segments = [];
    state.bumps = [];
    state.trips = [];
    state.activeProfileId = null;
    await ensureDefaultProfile();
    renderProfiles();
    state.fitToken += 1;
    if (state.mapLayer) drawMap();
    setDataStatus('Deleted.');
  });
}

async function boot() {
  if (!globalThis.L) $('record-status').textContent = "Map library didn't load.";
  try {
    await ensureDefaultProfile();
  } catch {
    setRecordStatus("Couldn't open saved drives.");
  }
  renderProfiles();
  bind();
  const initial = location.hash.slice(1);
  setView(VIEWS.includes(initial) ? initial : 'record');
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }
}

boot();
