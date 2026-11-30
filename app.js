/* ============================================================
   SkyCred — client logic
   Worldwide city search with autocomplete suggestions.
   Analytics events are logged to the console (instrumentation
   only; no personal data collected).
   ============================================================ */
(function () {
  "use strict";

  // ---------- Element refs ----------
  const form = document.getElementById("search-form");
  const input = document.getElementById("city-input");
  const searchBtn = document.getElementById("search-btn");
  const hint = document.getElementById("search-hint");
  const statusEl = document.getElementById("status");
  const dashboard = document.getElementById("dashboard");
  const emptyState = document.getElementById("empty");
  const popularList = document.getElementById("popular-list");
  const suggestions = document.getElementById("suggestions");
  const alternatives = document.getElementById("alternatives");
  const alternativesList = document.getElementById("alternatives-list");
  const detailsView = document.getElementById("details-view");
  const copyBtn = document.getElementById("copy-btn");
  const toast = document.getElementById("toast");

  const POPULAR_CITIES = ["London", "New York", "Tokyo", "Paris", "Sydney", "Dubai", "Mumbai", "Singapore"];

  const state = {
    lastSuccess: null,   // last successful API payload
    lastFetchedAt: null, // ISO timestamp of that response
    inflight: false,
  };

  // ---------- Analytics ----------
  function track(event, props) {
    console.info("[analytics]", event, props || {});
  }

  // ---------- Small helpers ----------
  const $ = (id) => document.getElementById(id);

  function escapeHtml(s) {
    return String(s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function setStatus(kind, message) {
    if (!kind) {
      statusEl.hidden = true;
      statusEl.textContent = "";
      statusEl.className = "status";
      return;
    }
    statusEl.hidden = false;
    statusEl.className = "status status--" + kind;
    statusEl.textContent = message;
  }

  let toastTimer = null;
  function showToast(message, isError) {
    toast.textContent = message;
    toast.className = "toast" + (isError ? " toast--error" : "");
    toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { toast.hidden = true; }, 2400);
  }

  function placeLabel(p) {
    return [p.name, p.region, p.country].filter(Boolean).join(", ");
  }

  function placeMeta(p) {
    return [p.region, p.country].filter(Boolean).join(", ");
  }

  // ---------- Popular cities ----------
  function renderPopular() {
    popularList.innerHTML = "";
    POPULAR_CITIES.forEach((city) => {
      const li = document.createElement("li");
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "popular__chip";
      btn.textContent = city;
      btn.setAttribute("aria-pressed", "false");
      btn.addEventListener("click", () => {
        track("popular_city_selected", { city: city });
        input.value = city;
        closeSuggestions();
        startSearch({ q: city, label: city, source: "popular" });
      });
      li.appendChild(btn);
      popularList.appendChild(li);
    });
  }

  function markPopularPressed(label) {
    const first = String(label || "").split(",")[0].trim().toLowerCase();
    popularList.querySelectorAll(".popular__chip").forEach((b) => {
      b.setAttribute("aria-pressed", String(b.textContent.toLowerCase() === first));
    });
  }

  // ---------- Autocomplete (worldwide) ----------
  let suggestItems = [];
  let suggestIndex = -1;
  let suggestTimer = null;
  let suggestAbort = null;

  function closeSuggestions() {
    suggestions.hidden = true;
    suggestions.innerHTML = "";
    suggestItems = [];
    suggestIndex = -1;
    input.setAttribute("aria-expanded", "false");
    input.removeAttribute("aria-activedescendant");
  }

  function highlightSuggestion() {
    suggestions.querySelectorAll('[role="option"]').forEach((el, i) => {
      const active = i === suggestIndex;
      el.classList.toggle("is-active", active);
      el.setAttribute("aria-selected", String(active));
      if (active) {
        input.setAttribute("aria-activedescendant", el.id);
        el.scrollIntoView({ block: "nearest" });
      }
    });
    if (suggestIndex < 0) input.removeAttribute("aria-activedescendant");
  }

  function renderSuggestions(items) {
    suggestItems = items || [];
    suggestIndex = -1;
    if (!suggestItems.length) {
      closeSuggestions();
      return;
    }
    suggestions.innerHTML = suggestItems
      .map((p, i) =>
        '<li class="suggestions__item" id="sugg-' + i + '" role="option" data-index="' + i + '" aria-selected="false">' +
        '<span class="suggestions__name">' + escapeHtml(p.name) + "</span>" +
        '<span class="suggestions__meta">' + escapeHtml(placeMeta(p) || "—") + "</span>" +
        "</li>"
      )
      .join("");
    suggestions.hidden = false;
    input.setAttribute("aria-expanded", "true");
  }

  async function fetchSuggestions(q) {
    if (suggestAbort) suggestAbort.abort();
    const controller = new AbortController();
    suggestAbort = controller;
    try {
      const res = await fetch("/api/weather?mode=suggest&q=" + encodeURIComponent(q), {
        signal: controller.signal,
        headers: { Accept: "application/json" },
      });
      const body = await res.json().catch(() => null);
      if (controller !== suggestAbort) return; // superseded
      renderSuggestions(body && body.ok ? body.results : []);
    } catch (err) {
      if (err && err.name !== "AbortError" && controller === suggestAbort) closeSuggestions();
    }
  }

  function chooseSuggestion(index) {
    const p = suggestItems[index];
    if (!p) return;
    const label = placeLabel(p);
    input.value = label;
    closeSuggestions();
    startSearch({ lat: p.lat, lon: p.lon, label: label, source: "suggestion" });
  }

  // ---------- Gauge ----------
  const GAUGE_LEN = 251.3; // approximate arc length of the gauge path
  function setGauge(tempC) {
    const fill = $("gauge-fill");
    const knob = $("gauge-knob");
    const min = -10, max = 45;
    const clamped = Math.max(min, Math.min(max, tempC === null ? 0 : tempC));
    const ratio = (clamped - min) / (max - min);
    fill.style.strokeDashoffset = String(GAUGE_LEN * (1 - ratio));
    const angle = Math.PI * (1 - ratio);
    const cx = 100 + 80 * Math.cos(angle);
    const cy = 105 - 80 * Math.sin(angle);
    knob.setAttribute("cx", cx.toFixed(1));
    knob.setAttribute("cy", cy.toFixed(1));

    let color = "var(--brand)";
    if (clamped <= 5) color = "#4cc9f0";
    else if (clamped <= 22) color = "#3ddc97";
    else if (clamped <= 32) color = "#ffc857";
    else color = "#ff6b6b";
    fill.style.stroke = color;
    knob.style.stroke = color;
  }

  // ---------- Details view ----------
  function hasValue(v) {
    return v !== null && v !== undefined && v !== "" && !(typeof v === "number" && Number.isNaN(v));
  }

  function fmtValue(v, unit, decimals) {
    if (!hasValue(v)) return null;
    if (typeof v === "number" && typeof decimals === "number") v = v.toFixed(decimals);
    return unit ? v + " " + unit : String(v);
  }

  function uvBand(uv) {
    if (!hasValue(uv)) return "";
    if (uv <= 2) return "Low";
    if (uv <= 5) return "Moderate";
    if (uv <= 7) return "High";
    if (uv <= 10) return "Very high";
    return "Extreme";
  }

  function detailRow(label, value) {
    const missing = !hasValue(value);
    const shown = missing ? "—" : String(value);
    return (
      '<div class="details__row">' +
      "<dt>" + escapeHtml(label) + "</dt>" +
      '<dd class="' + (missing ? "is-missing" : "") + '">' + escapeHtml(shown) + "</dd>" +
      "</div>"
    );
  }

  function detailGroup(title, rows) {
    return (
      '<section class="details__group">' +
      "<h4>" + escapeHtml(title) + "</h4>" +
      '<dl class="details__list">' + rows.join("") + "</dl>" +
      "</section>"
    );
  }

  function renderDetails(payload, fetchedAt) {
    const loc = payload.location || {};
    const cur = payload.current || {};
    const cond = cur.condition || {};

    const locationRows = [
      detailRow("City", loc.name),
      detailRow("Region", loc.region),
      detailRow("Country", loc.country),
      detailRow("Local time", loc.localtime),
      detailRow("Time zone", loc.tz_id),
      detailRow("Coordinates", hasValue(loc.lat) && hasValue(loc.lon) ? loc.lat + ", " + loc.lon : null),
    ];

    const conditionRows = [
      detailRow("Condition", cond.text),
      detailRow("Temperature", fmtValue(cur.temp_c, "°C", 1)),
      detailRow("Feels like", fmtValue(cur.feelslike_c, "°C", 1)),
      detailRow("Humidity", fmtValue(cur.humidity, "%")),
      detailRow("Wind", hasValue(cur.wind_kph)
        ? cur.wind_kph + " kph" + (cur.wind_dir ? " (" + cur.wind_dir + ")" : "")
        : null),
      detailRow("Wind gusts", fmtValue(cur.gust_kph, "kph", 1)),
      detailRow("UV index", hasValue(cur.uv) ? cur.uv + (uvBand(cur.uv) ? " · " + uvBand(cur.uv) : "") : null),
      detailRow("Cloud cover", fmtValue(cur.cloud, "%")),
      detailRow("Precipitation", fmtValue(cur.precip_mm, "mm", 2)),
      detailRow("Pressure", fmtValue(cur.pressure_mb, "mb", 1)),
      detailRow("Visibility", fmtValue(cur.vis_km, "km", 1)),
      detailRow("Dew point", fmtValue(cur.dewpoint_c, "°C", 1)),
      detailRow("Daytime", hasValue(cur.is_day) ? (cur.is_day ? "Day" : "Night") : null),
    ];

    const metaRows = [
      detailRow("Weather updated", cur.last_updated),
      detailRow("Retrieved at", fetchedAt ? new Date(fetchedAt).toLocaleString() : null),
      detailRow("Source", "WeatherAPI.com"),
    ];

    detailsView.innerHTML =
      detailGroup("Location", locationRows) +
      detailGroup("Conditions", conditionRows) +
      detailGroup("Data", metaRows);
  }

  function detailsText(payload, fetchedAt) {
    const loc = payload.location || {};
    const cur = payload.current || {};
    const cond = cur.condition || {};
    return [
      "SkyCred weather report",
      "",
      "Location",
      "  City: " + (loc.name || "—"),
      "  Region: " + (loc.region || "—"),
      "  Country: " + (loc.country || "—"),
      "  Local time: " + (loc.localtime || "—"),
      "  Time zone: " + (loc.tz_id || "—"),
      "",
      "Conditions",
      "  Condition: " + (cond.text || "—"),
      "  Temperature: " + (hasValue(cur.temp_c) ? cur.temp_c + " °C" : "—"),
      "  Feels like: " + (hasValue(cur.feelslike_c) ? cur.feelslike_c + " °C" : "—"),
      "  Humidity: " + (hasValue(cur.humidity) ? cur.humidity + " %" : "—"),
      "  Wind: " + (hasValue(cur.wind_kph) ? cur.wind_kph + " kph" + (cur.wind_dir ? " (" + cur.wind_dir + ")" : "") : "—"),
      "  Wind gusts: " + (hasValue(cur.gust_kph) ? cur.gust_kph + " kph" : "—"),
      "  UV index: " + (hasValue(cur.uv) ? cur.uv : "—"),
      "  Cloud cover: " + (hasValue(cur.cloud) ? cur.cloud + " %" : "—"),
      "  Precipitation: " + (hasValue(cur.precip_mm) ? cur.precip_mm + " mm" : "—"),
      "  Pressure: " + (hasValue(cur.pressure_mb) ? cur.pressure_mb + " mb" : "—"),
      "  Visibility: " + (hasValue(cur.vis_km) ? cur.vis_km + " km" : "—"),
      "  Dew point: " + (hasValue(cur.dewpoint_c) ? cur.dewpoint_c + " °C" : "—"),
      "",
      "Data",
      "  Weather updated: " + (cur.last_updated || "—"),
      "  Retrieved at: " + (fetchedAt ? new Date(fetchedAt).toLocaleString() : "—"),
      "  Source: WeatherAPI.com",
    ].join("\n");
  }

  // ---------- Dashboard ----------
  function pct(value, max) {
    if (!hasValue(value)) return 0;
    return Math.max(0, Math.min(100, (value / max) * 100));
  }

  function renderDashboard(payload) {
    const loc = payload.location || {};
    const cur = payload.current || {};
    const cond = cur.condition || {};

    $("dash-city").textContent = loc.name || "Unknown location";
    $("dash-region").textContent = [loc.region, loc.country].filter(Boolean).join(", ") || "—";
    $("dash-time").textContent = loc.localtime || "—";
    $("dash-updated").textContent = cur.last_updated
      ? "Updated " + cur.last_updated
      : "Updated time unavailable";

    const temp = typeof cur.temp_c === "number" ? cur.temp_c : null;
    $("dash-temp").textContent = temp !== null ? temp.toFixed(0) : "—";
    setGauge(temp);
    $("gauge-desc").textContent = temp !== null
      ? "Current temperature " + temp.toFixed(1) + " degrees Celsius"
      : "Temperature unavailable";

    const icon = $("dash-icon");
    if (cond.icon) {
      icon.src = cond.icon.startsWith("//") ? "https:" + cond.icon : cond.icon;
      icon.alt = cond.text || "Weather condition icon";
      icon.hidden = false;
    } else {
      icon.removeAttribute("src");
      icon.alt = "";
      icon.hidden = true;
    }
    $("dash-condition").textContent = cond.text || "Condition unavailable";

    $("dash-feels").textContent = hasValue(cur.feelslike_c) ? cur.feelslike_c.toFixed(1) + "°C" : "—";

    $("dash-humidity").textContent = hasValue(cur.humidity) ? cur.humidity : "—";
    $("bar-humidity").style.width = pct(cur.humidity, 100) + "%";

    $("dash-wind").textContent = hasValue(cur.wind_kph) ? cur.wind_kph : "—";
    $("bar-wind").style.width = pct(cur.wind_kph, 100) + "%";

    $("dash-uv").textContent = hasValue(cur.uv) ? cur.uv : "—";
    $("uv-band").textContent = hasValue(cur.uv) ? "/ " + uvBand(cur.uv) : "/ 11";
    $("bar-uv").style.width = pct(cur.uv, 12) + "%";

    emptyState.hidden = true;
    dashboard.hidden = false;
  }

  // ---------- Other matches ----------
  function renderAlternatives(items, currentLabel) {
    alternativesList.innerHTML = "";
    const list = (items || []).filter((p) => placeLabel(p) !== currentLabel);
    if (!list.length) {
      alternatives.hidden = true;
      return;
    }
    list.slice(0, 5).forEach((p) => {
      const li = document.createElement("li");
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "alternatives__chip";
      btn.textContent = placeLabel(p);
      btn.addEventListener("click", () => {
        input.value = placeLabel(p);
        startSearch({ lat: p.lat, lon: p.lon, label: placeLabel(p), source: "alternative" });
      });
      li.appendChild(btn);
      alternativesList.appendChild(li);
    });
    alternatives.hidden = false;
  }

  // ---------- Search flow ----------
  function setLoading(loading) {
    state.inflight = loading;
    searchBtn.disabled = loading;
    searchBtn.classList.toggle("is-loading", loading);
    searchBtn.querySelector(".search__btn-label").textContent = loading ? "Searching" : "Search";
  }

  async function startSearch({ q, lat, lon, label, source }) {
    if (state.inflight) return;
    if (!q && !(Number.isFinite(lat) && Number.isFinite(lon))) {
      hint.textContent = "Please enter a city name.";
      input.focus();
      return;
    }

    const display = label || q;
    track("city_search_submitted", { city: display, source: source || "input" });

    const startedAt = Date.now();
    setLoading(true);
    setStatus("loading", "Fetching current weather for “" + display + "”…");
    markPopularPressed(display);

    const url = Number.isFinite(lat) && Number.isFinite(lon)
      ? "/api/weather?lat=" + encodeURIComponent(lat) + "&lon=" + encodeURIComponent(lon)
      : "/api/weather?q=" + encodeURIComponent(q);

    try {
      const res = await fetch(url, { headers: { Accept: "application/json" } });
      let body = null;
      try { body = await res.json(); } catch (_) { body = null; }

      if (!res.ok || !body || body.ok !== true) {
        const message = body && body.error && body.error.message
          ? body.error.message
          : "Something went wrong while fetching the weather. Please try again.";
        const code = body && body.error ? body.error.code : "http_" + res.status;
        track("weather_search_failed", {
          city: display,
          code: code,
          status: res.status,
          duration_ms: Date.now() - startedAt,
        });
        // FR1: failed searches never replace previously shown successful data.
        setStatus("error", message);
        if (!state.lastSuccess) {
          dashboard.hidden = true;
          emptyState.hidden = false;
        }
        return;
      }

      state.lastSuccess = body.data;
      state.lastFetchedAt = body.fetchedAt || new Date().toISOString();
      track("weather_search_success", {
        city: body.data.location ? body.data.location.name : display,
        duration_ms: Date.now() - startedAt,
      });

      setStatus(null, "");
      renderDashboard(body.data);
      renderDetails(body.data, state.lastFetchedAt);
      renderAlternatives(body.alternatives, placeLabel(body.data.location || {}));
      hint.textContent = "";
    } catch (err) {
      track("weather_search_failed", {
        city: display,
        code: "network_error",
        duration_ms: Date.now() - startedAt,
      });
      setStatus("error", "Couldn't reach the server. Check your connection and try again.");
      if (!state.lastSuccess) {
        dashboard.hidden = true;
        emptyState.hidden = false;
      }
    } finally {
      setLoading(false);
    }
  }

  // ---------- Copy ----------
  async function copyData() {
    if (!state.lastSuccess) {
      showToast("Nothing to copy yet.", true);
      return;
    }
    const text = detailsText(state.lastSuccess, state.lastFetchedAt);
    let copied = false;
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
        copied = true;
      } else {
        const ta = document.createElement("textarea");
        ta.value = text;
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        copied = document.execCommand("copy");
        document.body.removeChild(ta);
      }
    } catch (_) {
      copied = false;
    }

    if (copied) {
      track("weather_data_copied", { city: (state.lastSuccess.location || {}).name || "" });
      copyBtn.classList.add("is-copied");
      copyBtn.textContent = "Copied ✓";
      showToast("Copied to clipboard");
      setTimeout(() => {
        copyBtn.classList.remove("is-copied");
        copyBtn.textContent = "Copy summary";
      }, 1800);
    } else {
      showToast("Copy failed — select the text and copy manually.", true);
    }
  }

  // ---------- Events ----------
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    if (!suggestions.hidden && suggestIndex >= 0) {
      chooseSuggestion(suggestIndex);
      return;
    }
    closeSuggestions();
    startSearch({ q: input.value.trim(), label: input.value.trim(), source: "input" });
  });

  input.addEventListener("input", () => {
    if (hint.textContent) hint.textContent = "";
    const q = input.value.trim();
    clearTimeout(suggestTimer);
    if (suggestAbort) suggestAbort.abort();
    if (q.length < 2) {
      closeSuggestions();
      return;
    }
    suggestTimer = setTimeout(() => fetchSuggestions(q), 250);
  });

  input.addEventListener("keydown", (e) => {
    if (suggestions.hidden) {
      if (e.key === "ArrowDown" && input.value.trim().length >= 2) {
        e.preventDefault();
        fetchSuggestions(input.value.trim());
      }
      return;
    }
    if (e.key === "ArrowDown") {
      e.preventDefault();
      suggestIndex = (suggestIndex + 1) % suggestItems.length;
      highlightSuggestion();
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      suggestIndex = (suggestIndex - 1 + suggestItems.length) % suggestItems.length;
      highlightSuggestion();
    } else if (e.key === "Escape") {
      closeSuggestions();
    } else if (e.key === "Enter" && suggestIndex >= 0) {
      e.preventDefault();
      chooseSuggestion(suggestIndex);
    }
  });

  suggestions.addEventListener("mousedown", (e) => {
    // mousedown (not click) so the input does not blur before selection
    const item = e.target.closest('[role="option"]');
    if (!item) return;
    e.preventDefault();
    chooseSuggestion(Number(item.dataset.index));
  });

  document.addEventListener("click", (e) => {
    if (!suggestions.hidden && !e.target.closest(".search__field")) closeSuggestions();
  });

  copyBtn.addEventListener("click", copyData);

  // ---------- Init ----------
  renderPopular();
  setGauge(null);
})();
