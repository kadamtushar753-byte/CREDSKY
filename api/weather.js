// SkyCred — Weather API proxy (Vercel Node.js serverless function)
// The WeatherAPI.com key lives in an environment variable on Vercel and is
// never exposed to the client.
//
// Endpoints (all GET):
//   /api/weather?q=London           -> resolve best match, return current weather
//   /api/weather?mode=suggest&q=Lon -> up to 8 matching places for autocomplete
//   /api/weather?lat=51.5&lon=-0.12 -> current weather for exact coordinates

const API_KEY = process.env.WEATHER_API_KEY;
const BASE = "https://api.weatherapi.com/v1";
const TIMEOUT_MS = 8000;

function json(res, status, payload) {
  res.status(status).json(payload);
}

function fail(res, status, code, message) {
  json(res, status, { ok: false, error: { code, message } });
}

async function fetchJson(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const upstream = await fetch(url, { signal: controller.signal });
    const body = await upstream.json().catch(() => null);
    return { status: upstream.status, body };
  } finally {
    clearTimeout(timer);
  }
}

function isRateLimited(status, body) {
  if (status === 429) return true;
  const code = body && body.error ? body.error.code : null;
  return code === 2007 || code === 2008; // key quota exceeded / disabled
}

function mapSearchResults(list) {
  return (list || []).map((r) => ({
    id: r.id,
    name: r.name,
    region: r.region || "",
    country: r.country || "",
    lat: r.lat,
    lon: r.lon,
  }));
}

// Fallback geocoder (Open-Meteo, free, no key) for places WeatherAPI's
// gazetteer misses, e.g. "Nashik" (WeatherAPI only knows the older "Nasik").
async function openMeteoSearch(q) {
  const { status, body } = await fetchJson(
    `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(q)}&count=8&language=en&format=json`
  );
  if (status !== 200 || !body || !Array.isArray(body.results)) return [];
  return body.results
    .filter((r) => r && Number.isFinite(r.latitude) && Number.isFinite(r.longitude))
    .map((r) => ({
      id: r.id,
      name: r.name,
      region: r.admin1 || "",
      country: r.country || "",
      lat: r.latitude,
      lon: r.longitude,
      population: Number(r.population) || 0,
    }));
}

async function resolvePlaces(q, mergeFallback) {
  const search = await fetchJson(
    `${BASE}/search.json?key=${encodeURIComponent(API_KEY)}&q=${encodeURIComponent(q)}`
  );

  if (isRateLimited(search.status, search.body)) {
    return { rateLimited: true, matches: [] };
  }

  let matches = Array.isArray(search.body) ? mapSearchResults(search.body) : [];

  // Try the part before a comma ("Nashik, Maharashtra" -> "Nashik").
  if (matches.length === 0 && q.includes(",")) {
    const head = q.split(",")[0].trim();
    if (head.length >= 2) {
      const retry = await fetchJson(
        `${BASE}/search.json?key=${encodeURIComponent(API_KEY)}&q=${encodeURIComponent(head)}`
      );
      if (Array.isArray(retry.body)) matches = mapSearchResults(retry.body);
    }
  }

  // Fallback geocoder: always when WeatherAPI knows nothing, and for
  // autocomplete also merged in so spelling variants ("Nashik") surface.
  if (matches.length === 0) {
    try {
      matches = await openMeteoSearch(q);
    } catch (_) {
      matches = [];
    }
  } else if (mergeFallback) {
    try {
      matches = matches.concat(await openMeteoSearch(q));
    } catch (_) {
      /* keep WeatherAPI results only */
    }
  }

  // Deduplicate the same place reported by both gazetteers.
  const norm = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  const seen = new Set();
  matches = matches.filter((p) => {
    const key = norm(p.name) + "|" + (norm(p.region) || Math.round(p.lat * 50) + "," + Math.round(p.lon * 50));
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  // Prefer exact then prefix name matches, then better-known (larger) places.
  if (mergeFallback) {
    const ql = q.toLowerCase();
    const score = (p) => {
      const name = String(p.name || "").toLowerCase();
      if (name === ql) return 0;
      if (name.startsWith(ql)) return 1;
      return 2;
    };
    matches = matches
      .map((p, i) => ({ p, i, s: score(p), pop: Number(p.population) || 0 }))
      .sort((a, b) => a.s - b.s || b.pop - a.pop || a.i - b.i)
      .map((x) => x.p);
  }

  return { rateLimited: false, matches };
}

module.exports = async (req, res) => {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return fail(res, 405, "method_not_allowed", "Only GET requests are supported.");
  }

  if (!API_KEY) {
    return fail(res, 500, "server_misconfigured", "Weather service is not configured.");
  }

  const q = typeof req.query.q === "string" ? req.query.q.trim() : "";
  const mode = typeof req.query.mode === "string" ? req.query.mode : "";
  const lat = Number.parseFloat(req.query.lat);
  const lon = Number.parseFloat(req.query.lon);
  const hasCoords = Number.isFinite(lat) && Number.isFinite(lon);

  try {
    // ---------- Autocomplete ----------
    if (mode === "suggest") {
      if (q.length < 2) {
        return json(res, 200, { ok: true, results: [] });
      }
      const { rateLimited, matches } = await resolvePlaces(q, true);
      if (rateLimited) {
        return fail(res, 429, "rate_limited", "The weather service is busy. Please try again in a moment.");
      }
      res.setHeader("Cache-Control", "s-maxage=300, stale-while-revalidate=600");
      return json(res, 200, { ok: true, results: matches.slice(0, 8) });
    }

    // ---------- Resolve query ----------
    let target = null;
    let alternatives = [];

    if (hasCoords) {
      target = { lat, lon };
    } else {
      if (!q) {
        return fail(res, 400, "missing_query", "Enter a city name to search.");
      }
      if (q.length > 100) {
        return fail(res, 400, "query_too_long", "City name is too long.");
      }

      const { rateLimited, matches } = await resolvePlaces(q);

      if (rateLimited) {
        return fail(res, 429, "rate_limited", "The weather service is busy. Please try again in a moment.");
      }

      if (matches.length === 0) {
        return fail(
          res,
          404,
          "location_not_found",
          `We couldn't find "${q}". Check the spelling, or try a nearby larger town.`
        );
      }

      target = { lat: matches[0].lat, lon: matches[0].lon };
      alternatives = matches.slice(1, 6);
    }

    // ---------- Current weather ----------
    const point = `${Number(target.lat).toFixed(4)},${Number(target.lon).toFixed(4)}`;
    const { status, body } = await fetchJson(
      `${BASE}/current.json?key=${encodeURIComponent(API_KEY)}&q=${encodeURIComponent(point)}&aqi=no`
    );

    if (isRateLimited(status, body)) {
      return fail(res, 429, "rate_limited", "The weather service is busy. Please try again in a moment.");
    }

    if (status === 200 && body && body.location && body.current) {
      res.setHeader("Cache-Control", "s-maxage=60, stale-while-revalidate=300");
      return json(res, 200, {
        ok: true,
        fetchedAt: new Date().toISOString(),
        data: body,
        alternatives,
      });
    }

    const errCode = body && body.error ? body.error.code : null;
    if (errCode === 1006) {
      return fail(res, 404, "location_not_found", "That location has no weather data available.");
    }

    return fail(
      res,
      502,
      "upstream_error",
      "The weather service returned an unexpected response. Please try again."
    );
  } catch (err) {
    const aborted = err && (err.name === "AbortError" || err.name === "TimeoutError");
    return fail(
      res,
      aborted ? 504 : 502,
      aborted ? "timeout" : "network_error",
      aborted
        ? "The weather request timed out. Please try again."
        : "Couldn't reach the weather service. Check your connection and retry."
    );
  }
};
