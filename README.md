# SkyCred ☁️

**A weather dashboard with a credit-score-inspired experience.**

SkyCred lets you search any city to retrieve its current weather conditions, explore key indicators (temperature, humidity, wind, UV) and inspect the underlying API response as formatted or raw JSON — all in one responsive dashboard.

> The credit-score styling is a **visual metaphor only**. No actual weather score is calculated.

## Features

| Feature | Priority | Status |
| --- | --- | --- |
| City search with loading / empty / error states | P0 | ✅ |
| Current weather dashboard (temp, feels-like, condition, humidity, wind, UV) | P0 | ✅ |
| Popular city quick-select chips | P1 | ✅ |
| Worldwide autocomplete search (any city, town or place) | P1 | ✅ |
| Human-readable Details view (labelled values, no code) | P1 | ✅ |
| Copy summary to clipboard | P1 | ✅ |
| Copy-to-clipboard with confirmation toast | P1 | ✅ |
| Server-side API key (never exposed to the browser) | — | ✅ |
| Responsive layout (mobile / tablet / desktop) & keyboard accessibility | — | ✅ |

## Architecture

```
/
├── index.html          # Static shell (no build step)
├── styles.css          # Credit-score-inspired dark theme
├── app.js              # Search, dashboard, JSON views, copy, analytics
└── api/weather.js      # Vercel serverless function — proxies WeatherAPI.com
```

* **Frontend:** plain HTML/CSS/JS — zero dependencies, fast LCP.
* **Backend:** a single Vercel serverless function (`api/weather.js`) that holds the WeatherAPI key in an environment variable, resolves free-text city queries through WeatherAPI's location search (so any place worldwide works), applies an 8s timeout, maps upstream errors to friendly messages and sets short CDN caching.
* **Analytics:** instrumentation-only events logged to the console:
  `city_search_submitted`, `weather_search_success`, `weather_search_failed`,
  `popular_city_selected`, `json_view_switched`, `weather_data_copied`.

## Environment variables

| Key | Where | Purpose |
| --- | --- | --- |
| `WEATHER_API_KEY` | Vercel project (Production/Preview/Development) | WeatherAPI.com credentials — **server-side only** |

## Local development

```bash
# Requires Node 18+ and the Vercel CLI
vercel dev
```

Set the key for local runs with `vercel env add WEATHER_API_KEY development`, or export it as `WEATHER_API_KEY` before starting your serverless dev runtime.

## Deployment

Push to `main` — Vercel deploys automatically via the GitHub integration, or deploy directly with the Vercel API/CLI.

## Acceptance criteria coverage

* **FR1** – empty input never triggers a request; failures keep previous successful data on screen; loading state shown while fetching.
* **FR2** – every metric has a label and unit; missing values render as `—`; each new search re-renders the dashboard.
* **FR3** – popular chips are keyboard-focusable buttons that trigger the same search flow and visually mark the active city; an autocomplete listbox suggests worldwide matches as you type, and "Other matches" chips disambiguate places with the same name.
* **FR4** – the data card renders a readable **Details** view (Location / Conditions / Data groups with labelled values) instead of raw code; missing data never breaks the interface.
* **FR5** – copy copies the displayed readable summary, confirms with a toast, and degrades gracefully if the clipboard is blocked.
* **FR6** – key lives only in the serverless function; upstream failures/timeouts/rate-limits map to clear messages.

## Data source

Weather data by [WeatherAPI.com](https://www.weatherapi.com/).
