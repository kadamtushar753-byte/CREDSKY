// SkyCred — Weather API proxy (Vercel Node.js serverless function)
// The WeatherAPI.com key lives in an environment variable on Vercel and is
// never exposed to the client.

const API_KEY = process.env.WEATHER_API_KEY;
const UPSTREAM = "https://api.weatherapi.com/v1/current.json";
const TIMEOUT_MS = 8000;

module.exports = async (req, res) => {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({
      ok: false,
      error: { code: "method_not_allowed", message: "Only GET requests are supported." },
    });
  }

  if (!API_KEY) {
    return res.status(500).json({
      ok: false,
      error: { code: "server_misconfigured", message: "Weather service is not configured." },
    });
  }

  const q = typeof req.query.q === "string" ? req.query.q.trim() : "";

  if (!q) {
    return res.status(400).json({
      ok: false,
      error: { code: "missing_query", message: "Enter a city name to search." },
    });
  }

  if (q.length > 100) {
    return res.status(400).json({
      ok: false,
      error: { code: "query_too_long", message: "City name is too long." },
    });
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);

  try {
    const url = `${UPSTREAM}?key=${encodeURIComponent(API_KEY)}&q=${encodeURIComponent(q)}&aqi=no`;
    const upstream = await fetch(url, { signal: controller.signal });
    const body = await upstream.json().catch(() => null);

    if (upstream.ok && body && body.location && body.current) {
      res.setHeader("Cache-Control", "s-maxage=60, stale-while-revalidate=300");
      return res.status(200).json({ ok: true, fetchedAt: new Date().toISOString(), data: body });
    }

    // WeatherAPI error shapes -> meaningful client feedback.
    const errCode = body && body.error ? body.error.code : null;

    if (upstream.status === 429) {
      return res.status(429).json({
        ok: false,
        error: { code: "rate_limited", message: "The weather service is busy. Please try again in a moment." },
      });
    }

    if (errCode === 1006 || errCode === 1002 || errCode === 1003 || errCode === 9999) {
      return res.status(404).json({
        ok: false,
        error: {
          code: "location_not_found",
          message: `We couldn't find "${q}". Check the spelling or try a larger nearby city.`,
        },
      });
    }

    return res.status(502).json({
      ok: false,
      error: {
        code: "upstream_error",
        message: "The weather service returned an unexpected response. Please try again.",
      },
    });
  } catch (err) {
    const aborted = err && (err.name === "AbortError" || err.name === "TimeoutError");
    return res.status(aborted ? 504 : 502).json({
      ok: false,
      error: aborted
        ? { code: "timeout", message: "The weather request timed out. Please try again." }
        : { code: "network_error", message: "Couldn't reach the weather service. Check your connection and retry." },
    });
  } finally {
    clearTimeout(timer);
  }
};
