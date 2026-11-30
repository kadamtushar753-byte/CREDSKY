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
      const { status, body } = await fetchJson(
        `${BASE}/search.json?key=${encodeURIComponent(API_KEY)}&q=${encodeURIComponent(q)}`
      );
      if (isRateLimited(status, body)) {
        return fail(res, 429, "rate_limited", "The weather service is busy. Please try again in a moment.");
      }
      if (status !== 200 || !Array.isArray(body)) {
        return json(res, 200, { ok: true, results: [] });
      }
      res.setHeader("Cache-Control", "s-maxage=300, stale-while-revalidate=600");
      return json(res, 200, { ok: true, results: mapSearchResults(body).slice(0, 8) });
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

      const search = await fetchJson(
        `${BASE}/search.json?key=${encodeURIComponent(API_KEY)}&q=${encodeURIComponent(q)}`
      );

      if (isRateLimited(search.status, search.body)) {
        return fail(res, 429, "rate_limited", "The weather service is busy. Please try again in a moment.");
      }

      const matches = Array.isArray(search.body) ? mapSearchResults(search.body) : [];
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
