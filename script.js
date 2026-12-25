/* ============================================================================
   Weather Portal — Progree Frontend Task 3: Asynchronous REST API
   ----------------------------------------------------------------------------
   Requirement note (also in the report):
   The task brief named the OpenWeatherMap API. OpenWeatherMap needs a
   personal API key, and no key was available for this submission, so the
   live data source here is Open-Meteo — a free REST API that needs no key.
   The code is structured so swapping back is a small change:
     1. All endpoint URLs live in CONFIG below.
     2. fetchJson() is the only function that talks to the network.
     3. normalizeWeather() converts the API response into one clean object;
        every render function only reads that object.
   To use OpenWeatherMap later, point CONFIG at its endpoints, add the key
   as an `appid` query parameter, and rewrite normalizeWeather() to map
   OpenWeatherMap fields (main.temp, main.humidity, wind.speed,
   weather[0].description, ...) into the same shape. UI code stays untouched.
   ============================================================================ */

"use strict";

/* ------------------------------ configuration ------------------------------ */
const CONFIG = {
  geocodingUrl: "https://geocoding-api.open-meteo.com/v1/search",
  forecastUrl: "https://api.open-meteo.com/v1/forecast",
  timeoutMs: 12000,
  defaultCity: "Dhaka",
};

/* --------------------------------- state ----------------------------------- */
let unit = "C";            // "C" | "F" — display only, data is stored in °C
let currentData = null;    // last normalized weather object
let lastQuery = CONFIG.defaultCity;

/* ------------------------------- DOM refs ---------------------------------- */
const $ = (id) => document.getElementById(id);
const els = {
  form: $("searchForm"), input: $("cityInput"), searchBtn: $("searchBtn"),
  geoBtn: $("geoBtn"), loading: $("loading"), loadingText: $("loadingText"),
  errorBox: $("errorBox"), errorTitle: $("errorTitle"), errorText: $("errorText"),
  retryBtn: $("retryBtn"), result: $("result"), recent: $("recent"),
  unitC: $("unitC"), unitF: $("unitF"),
};

/* ------------------------- WMO weather-code table -------------------------- */
/* Open-Meteo returns WMO codes; each maps to a label + an icon kind. */
const WEATHER_CODES = {
  0: ["Clear sky", "sun"], 1: ["Mainly clear", "sun"], 2: ["Partly cloudy", "partly"],
  3: ["Overcast", "cloud"], 45: ["Fog", "fog"], 48: ["Rime fog", "fog"],
  51: ["Light drizzle", "rain"], 53: ["Drizzle", "rain"], 55: ["Dense drizzle", "rain"],
  56: ["Freezing drizzle", "rain"], 57: ["Freezing drizzle", "rain"],
  61: ["Light rain", "rain"], 63: ["Rain", "rain"], 65: ["Heavy rain", "rain"],
  66: ["Freezing rain", "rain"], 67: ["Freezing rain", "rain"],
  71: ["Light snow", "snow"], 73: ["Snow", "snow"], 75: ["Heavy snow", "snow"],
  77: ["Snow grains", "snow"], 80: ["Light showers", "rain"], 81: ["Showers", "rain"],
  82: ["Violent showers", "rain"], 85: ["Snow showers", "snow"], 86: ["Snow showers", "snow"],
  95: ["Thunderstorm", "storm"], 96: ["Thunderstorm, hail", "storm"], 99: ["Thunderstorm, hail", "storm"],
};
const describe = (code, isDay = 1) => {
  const [label, kind] = WEATHER_CODES[code] || ["Unknown", "cloud"];
  return { label, kind: !isDay && kind === "sun" ? "moon" : !isDay && kind === "partly" ? "partlyNight" : kind };
};

/* Small inline SVG icons (no external images, works offline after load). */
function iconSvg(kind) {
  const sun = '<circle cx="17" cy="16" r="6" fill="#ffd166"/><g stroke="#ffd166" stroke-width="2.4" stroke-linecap="round"><path d="M17 4v3M17 25v3M5 16h3M26 16h3M8.5 7.5l2 2M23.5 22.5l2 2M25.5 7.5l-2 2M10.5 22.5l-2 2"/></g>';
  const moon = '<path d="M25 20A10 10 0 1 1 12 7a8 8 0 0 0 13 13Z" fill="#ffe9b0"/>';
  const cloud = '<g fill="#dbeafe"><circle cx="13" cy="21" r="6"/><circle cx="21.5" cy="17" r="7.5"/><rect x="8" y="20" width="20" height="7" rx="3.5"/></g>';
  const drops = '<g stroke="#4cc9f0" stroke-width="2.6" stroke-linecap="round"><path d="M13 29l-1.5 4M20 29l-1.5 4M27 29l-1.5 4"/></g>';
  const flakes = '<g fill="#eaf6ff"><circle cx="13" cy="31" r="1.8"/><circle cx="20" cy="33" r="1.8"/><circle cx="27" cy="31" r="1.8"/></g>';
  const bolt = '<path d="M19 26l-5 8h4l-2 6 7-9h-4.5l2.5-5Z" fill="#ffd166"/>';
  const fog = '<g stroke="#a9bfd3" stroke-width="2.6" stroke-linecap="round"><path d="M9 30h18M12 35h14"/></g>';
  const body = {
    sun, moon, cloud,
    partly: '<circle cx="13" cy="12" r="5" fill="#ffd166"/><g stroke="#ffd166" stroke-width="2.2" stroke-linecap="round"><path d="M13 3v2.5M4 12h2.5M6.5 5.5l1.8 1.8"/></g>' + cloud,
    partlyNight: '<path d="M24 15A7.5 7.5 0 1 1 14 5a6 6 0 0 0 10 10Z" fill="#ffe9b0"/>' + cloud,
    rain: cloud + drops, snow: cloud + flakes, storm: cloud + bolt, fog: cloud + fog,
  }[kind] || cloud;
  return `<svg viewBox="0 0 36 40" fill="none" aria-hidden="true">${body}</svg>`;
}

/* --------------------------- network (the async part) ---------------------- */
/**
 * fetchJson — the single network helper.
 * Uses the Fetch API with async/await, an AbortController timeout, and turns
 * HTTP / network / timeout failures into readable Error messages.
 */
async function fetchJson(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CONFIG.timeoutMs);
  try {
    const response = await fetch(url, { signal: controller.signal });
    if (!response.ok) throw new Error(`Weather service replied with HTTP ${response.status}. Please try again.`);
    return await response.json();
  } catch (err) {
    if (err.name === "AbortError") throw new Error("The request timed out. Check your connection and retry.");
    if (err instanceof TypeError) throw new Error("Network error — you appear to be offline. Reconnect and retry.");
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

/** Step 1: city name -> coordinates (geocoding REST endpoint). */
async function geocodeCity(city) {
  const url = `${CONFIG.geocodingUrl}?name=${encodeURIComponent(city)}&count=1&language=en&format=json`;
  const data = await fetchJson(url);
  if (!data.results || data.results.length === 0) {
    throw new Error(`No city found for “${city}”. Check the spelling and try again.`);
  }
  const r = data.results[0];
  return {
    name: r.name,
    region: [r.admin1, r.country].filter(Boolean).join(", "),
    latitude: r.latitude, longitude: r.longitude,
  };
}

/** Step 2: coordinates -> current + hourly + 7-day forecast (forecast endpoint). */
async function fetchForecast(latitude, longitude) {
  const params = new URLSearchParams({
    latitude, longitude,
    current: "temperature_2m,relative_humidity_2m,apparent_temperature,is_day,precipitation,weather_code,wind_speed_10m,wind_direction_10m,surface_pressure",
    hourly: "temperature_2m,weather_code,precipitation_probability",
    daily: "weather_code,temperature_2m_max,temperature_2m_min,sunrise,sunset,precipitation_probability_max",
    timezone: "auto", forecast_days: "7",
  });
  return fetchJson(`${CONFIG.forecastUrl}?${params}`);
}

/**
 * normalizeWeather — API response -> one clean object for the UI.
 * This is the only function that knows the API's field names (see header note).
 */
function normalizeWeather(place, raw) {
  const c = raw.current;
  const nextHour = raw.hourly.time.findIndex((t) => t > c.time);
  const nowIndex = Math.max(0, (nextHour === -1 ? raw.hourly.time.length : nextHour) - 1);
  return {
    place, timezone: raw.timezone, observedAt: c.time,
    temp: c.temperature_2m, feelsLike: c.apparent_temperature,
    humidity: c.relative_humidity_2m, windKmh: c.wind_speed_10m,
    windDeg: c.wind_direction_10m, pressure: c.surface_pressure,
    precipitation: c.precipitation, code: c.weather_code, isDay: c.is_day,
    sunrise: raw.daily.sunrise[0], sunset: raw.daily.sunset[0],
    hourly: raw.hourly.time.slice(nowIndex, nowIndex + 12).map((time, i) => ({
      time, temp: raw.hourly.temperature_2m[nowIndex + i],
      code: raw.hourly.weather_code[nowIndex + i],
      rainChance: raw.hourly.precipitation_probability[nowIndex + i],
    })),
    daily: raw.daily.time.map((date, i) => ({
      date, code: raw.daily.weather_code[i],
      high: raw.daily.temperature_2m_max[i], low: raw.daily.temperature_2m_min[i],
      rainChance: raw.daily.precipitation_probability_max[i],
    })),
  };
}

/* ------------------------------ formatting --------------------------------- */
const toUnit = (celsius) => (unit === "C" ? celsius : (celsius * 9) / 5 + 32);
const fmtTemp = (celsius) => `${Math.round(toUnit(celsius))}°${unit}`;
const compass = (deg) => ["N","NNE","NE","ENE","E","ESE","SE","SSE","S","SSW","SW","WSW","W","WNW","NW","NNW"][Math.round(deg / 22.5) % 16];
const timeOf = (iso) => iso.slice(11, 16);
const dayName = (isoDate, i) =>
  i === 0 ? "Today" : new Date(isoDate + "T12:00:00").toLocaleDateString("en-GB", { weekday: "short" });

/* ------------------------------- rendering --------------------------------- */
function setState(state) {
  els.loading.hidden = state !== "loading";
  els.errorBox.hidden = state !== "error";
  els.result.hidden = state !== "result";
  els.searchBtn.disabled = state === "loading";
  els.searchBtn.textContent = state === "loading" ? "Searching…" : "Search";
}

function showError(message) {
  els.errorTitle.textContent = "Could not load the weather";
  els.errorText.textContent = message;
  setState("error");
}

function render(data) {
  currentData = data;
  const { label, kind } = describe(data.code, data.isDay);

  $("placeName").textContent = data.place.name;
  $("placeSub").textContent =
    `${data.place.region ? data.place.region + " · " : ""}Local time ${timeOf(data.observedAt)} · ${data.timezone.replace("_", " ")}`;
  $("conditionIcon").innerHTML = iconSvg(kind);
  $("tempNow").textContent = fmtTemp(data.temp);
  $("conditionText").textContent = label;
  const today = data.daily[0];
  $("feelsText").textContent =
    `Feels like ${fmtTemp(data.feelsLike)} · High ${fmtTemp(today.high)} / Low ${fmtTemp(today.low)}`;

  $("statHumidity").textContent = `${data.humidity}%`;
  $("statWind").textContent = `${Math.round(data.windKmh)} km/h`;
  $("statWindDir").textContent = `from the ${compass(data.windDeg)} (${Math.round(data.windDeg)}°)`;
  $("statPressure").textContent = `${Math.round(data.pressure)} hPa`;
  $("statRain").textContent = `${data.precipitation.toFixed(1)} mm`;
  $("statSunrise").textContent = timeOf(data.sunrise);
  $("statSunset").textContent = timeOf(data.sunset);
  $("tzLabel").textContent = data.timezone.replace("_", " ");

  $("hourly").innerHTML = data.hourly.map((h, i) => `
    <div class="hour${i === 0 ? " now" : ""}">
      <small>${i === 0 ? "Now" : timeOf(h.time)}</small>
      ${iconSvg(describe(h.code, +h.time.slice(11,13) >= 6 && +h.time.slice(11,13) < 18 ? 1 : 0).kind)}
      <strong>${fmtTemp(h.temp)}</strong>
      <span class="rain">${h.rainChance ?? 0}% rain</span>
    </div>`).join("");

  const weekLow = Math.min(...data.daily.map((d) => d.low));
  const weekHigh = Math.max(...data.daily.map((d) => d.high));
  const span = Math.max(1, weekHigh - weekLow);
  $("daily").innerHTML = data.daily.map((d, i) => {
    const left = ((d.low - weekLow) / span) * 100;
    const width = Math.max(8, ((d.high - d.low) / span) * 100);
    return `
    <div class="day${i === 0 ? " today" : ""}">
      <small>${dayName(d.date, i)}</small>
      ${iconSvg(describe(d.code).kind)}
      <span class="cond">${describe(d.code).label}</span>
      <div class="hl">${fmtTemp(d.high)} <span>${fmtTemp(d.low)}</span></div>
      <div class="range"><i style="left:${left}%;width:${width}%"></i></div>
      <span class="rain">${d.rainChance ?? 0}% rain</span>
    </div>`;
  }).join("");

  $("sourceNote").textContent =
    "Live data fetched just now from the Open-Meteo REST API (geocoding + forecast, no API key). " +
    "Temperatures are stored in °C and converted in the browser when you switch units.";
  setState("result");
}

/* --------------------------- recent searches ------------------------------- */
function remember(city) {
  try {
    const list = JSON.parse(localStorage.getItem("weather-recent") || "[]")
      .filter((c) => c.toLowerCase() !== city.toLowerCase());
    list.unshift(city);
    localStorage.setItem("weather-recent", JSON.stringify(list.slice(0, 5)));
  } catch { /* private mode: recents are optional */ }
  renderRecent();
}
function renderRecent() {
  let list = [];
  try { list = JSON.parse(localStorage.getItem("weather-recent") || "[]"); } catch { list = []; }
  els.recent.innerHTML = list.length
    ? "<span>Recent:</span>" + list.map((c) => `<button type="button" data-city="${c}">${c}</button>`).join("")
    : "";
}

/* ------------------------------ main flow ---------------------------------- */
/**
 * loadCity — the full async pipeline:
 *   search text -> geocoding request -> forecast request -> normalize -> render
 * Loading state shows before the first await; any failure lands in the
 * error state with a retry button. Nothing blocks the page while waiting.
 */
async function loadCity(city) {
  const query = city.trim();
  if (!query) { showError("Type a city name first — for example “Dhaka”."); els.input.focus(); return; }
  lastQuery = query;
  els.loadingText.textContent = `Fetching weather for ${query}…`;
  setState("loading");
  try {
    const place = await geocodeCity(query);                       // await #1
    const raw = await fetchForecast(place.latitude, place.longitude); // await #2
    render(normalizeWeather(place, raw));
    remember(place.name);
  } catch (err) {
    showError(err.message || "Unexpected error. Please retry.");
  }
}

/** Geolocation button: coordinates first, then the same forecast pipeline. */
function loadMyLocation() {
  if (!navigator.geolocation) { showError("Geolocation is not supported in this browser."); return; }
  els.loadingText.textContent = "Finding your location…";
  setState("loading");
  navigator.geolocation.getCurrentPosition(async (pos) => {
    try {
      const place = { name: "My location", region: "", latitude: pos.coords.latitude, longitude: pos.coords.longitude };
      const raw = await fetchForecast(place.latitude, place.longitude);
      lastQuery = CONFIG.defaultCity;
      render(normalizeWeather(place, raw));
    } catch (err) { showError(err.message); }
  }, () => showError("Location permission was denied. Search for your city instead."));
}

/* -------------------------------- events ----------------------------------- */
els.form.addEventListener("submit", (e) => { e.preventDefault(); loadCity(els.input.value); });
els.geoBtn.addEventListener("click", loadMyLocation);
els.retryBtn.addEventListener("click", () => loadCity(lastQuery));
document.addEventListener("click", (e) => {
  const btn = e.target.closest("[data-city]");
  if (btn) { els.input.value = btn.dataset.city; loadCity(btn.dataset.city); }
});
function setUnit(next) {
  unit = next;
  els.unitC.classList.toggle("active", unit === "C");
  els.unitF.classList.toggle("active", unit === "F");
  if (currentData) render(currentData);   // re-render only — no new API call
}
els.unitC.addEventListener("click", () => setUnit("C"));
els.unitF.addEventListener("click", () => setUnit("F"));

/* ------------------------------- first load -------------------------------- */
renderRecent();
loadCity(CONFIG.defaultCity);
