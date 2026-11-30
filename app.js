/* ============================================================
   SkyCred — client logic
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
  const tabDetails = document.getElementById("tab-details");
  const tabFormatted = document.getElementById("tab-formatted");
  const tabRaw = document.getElementById("tab-raw");
  const panelData = document.getElementById("panel-data");
  const detailsView = document.getElementById("details-view");
  const jsonPanel = panelData;
  const jsonPre = document.getElementById("json-pre");
  const jsonCode = document.getElementById("json-code");
  const caption = document.getElementById("dataview-caption");
  const copyBtn = document.getElementById("copy-btn");
  const toast = document.getElementById("toast");

  const POPULAR_CITIES = ["London", "New York", "Tokyo", "Paris", "Sydney", "Dubai", "Mumbai", "Singapore"];

  const state = {
    lastSuccess: null,   // last successful API payload
    lastFetchedAt: null, // ISO timestamp of that response
    view: "details",     // details | formatted | raw
    inflight: false,
  };

  // ---------- Analytics ----------
  function track(event, props) {
    // Console instrumentation: validated via the MVP release gate.
    console.info("[analytics]", event, props || {});
  }

  // ---------- Helpers ----------
  const $ = (id) => document.getElementById(id);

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

  function fmt(value, suffix) {
    if (value === null || value === undefined || Number.isNaN(value)) return null;
    return String(value) + (suffix || "");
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
        submitSearch(city, "popular");
      });
      li.appendChild(btn);
      popularList.appendChild(li);
    });
  }

  function clearPopularPressed() {
    popularList.querySelectorAll(".popular__chip").forEach((b) => b.setAttribute("aria-pressed", "false"));
  }

  function markPopularPressed(city) {
    clearPopularPressed();
    popularList.querySelectorAll(".popular__chip").forEach((b) => {
      if (b.textContent.toLowerCase() === city.toLowerCase()) b.setAttribute("aria-pressed", "true");
    });
  }

  // ---------- Gauge ----------
  const GAUGE_LEN = 251.3; // approximate arc length of the gauge path
  function setGauge(tempC) {
    const fill = $("gauge-fill");
    const knob = $("gauge-knob");
    // Map -10°C..45°C onto the arc.
    const min = -10, max = 45;
    const clamped = Math.max(min, Math.min(max, tempC === null ? 0 : tempC));
    const ratio = (clamped - min) / (max - min);
    fill.style.strokeDashoffset = String(GAUGE_LEN * (1 - ratio));
    // Knob travels along the semicircle: angle 180° -> 0°.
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

  // ---------- JSON rendering ----------
  function escapeHtml(s) {
    return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  }

  function syntaxHighlight(json) {
    const escaped = escapeHtml(json);
    return escaped.replace(
      /("(\\u[a-zA-Z0-9]{4}|\\[^u]|[^\\"])*"(\s*:)?|\b(true|false)\b|\bnull\b|-?\d+(?:\.\d*)?(?:[eE][+\-]?\d+)?)/g,
      (match) => {
        let cls = "json-num";
        if (/^"/.test(match)) cls = /:$/.test(match) ? "json-key" : "json-str";
        else if (/true|false/.test(match)) cls = "json-bool";
        else if (/null/.test(match)) cls = "json-null";
        return '<span class="' + cls + '">' + match + "</span>";
      }
    );
  }

  function currentJsonText() {
    if (!state.lastSuccess) return "";
    if (state.view === "raw") return JSON.stringify(state.lastSuccess);
    return JSON.stringify(state.lastSuccess, null, 2);
  }

  // ---------- Human-readable details ----------
  function hasValue(v) {
    return v !== null && v !== undefined && v !== "" && !(typeof v === "number" && Number.isNaN(v));
  }

  function fmtValue(v, unit, decimals) {
    if (!hasValue(v)) return null;
    if (typeof v === "number" && typeof decimals === "number") v = v.toFixed(decimals);
    return unit ? v + " " + unit : String(v);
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

  // Plain-text version of the details view, used by Copy in Details mode.
  function detailsText(payload, fetchedAt) {
    const loc = payload.location || {};
    const cur = payload.current || {};
    const cond = cur.condition || {};
    const lines = [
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
    ];
    return lines.join("\n");
  }

  function renderDataView() {
    if (!state.lastSuccess) {
      detailsView.innerHTML = "";
      jsonCode.textContent = "";
      return;
    }
    if (state.view === "details") {
      detailsView.hidden = false;
      jsonPre.hidden = true;
      caption.textContent = "Readable summary of the latest successful response.";
      return;
    }

    detailsView.hidden = true;
    jsonPre.hidden = false;
    const text = currentJsonText();
    if (state.view === "raw") {
      jsonCode.textContent = text;
      jsonPre.classList.add("is-raw");
      caption.textContent = "Raw view — the compact JSON exactly as returned by the API.";
    } else {
      jsonCode.innerHTML = syntaxHighlight(text);
      jsonPre.classList.remove("is-raw");
      caption.textContent = "Pretty-printed view of the latest successful response.";
    }
  }

  const VIEW_TABS = { details: "tab-details", formatted: "tab-formatted", raw: "tab-raw" };

  function switchView(view) {
    if (state.view === view) return;
    state.view = view;
    Object.entries(VIEW_TABS).forEach(([key, id]) => {
      const tab = $(id);
      const active = key === view;
      tab.classList.toggle("is-active", active);
      tab.setAttribute("aria-selected", String(active));
    });
    panelData.setAttribute("aria-labelledby", VIEW_TABS[view]);
    renderDataView();
    track("json_view_switched", { view: view });
  }

  // ---------- Dashboard rendering ----------
  function uvBand(uv) {
    if (uv === null || uv === undefined) return "";
    if (uv <= 2) return "Low";
    if (uv <= 5) return "Moderate";
    if (uv <= 7) return "High";
    if (uv <= 10) return "Very high";
    return "Extreme";
  }

  function pct(value, max) {
    if (value === null || value === undefined) return 0;
    return Math.max(0, Math.min(100, (value / max) * 100));
  }

  function renderDashboard(payload) {
    const loc = payload.location || {};
    const cur = payload.current || {};
    const cond = cur.condition || {};

    $("dash-city").textContent = loc.name || "Unknown location";
    $("dash-region").textContent = [loc.region, loc.country].filter(Boolean).join(", ") || "—";

    const localTime = loc.localtime || "—";
    $("dash-time").textContent = localTime;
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
      icon.alt = cond.text ? cond.text : "Weather condition icon";
      icon.hidden = false;
    } else {
      icon.removeAttribute("src");
      icon.alt = "";
      icon.hidden = true;
    }
    $("dash-condition").textContent = cond.text || "Condition unavailable";

    const feels = typeof cur.feelslike_c === "number" ? cur.feelslike_c.toFixed(1) + "°C" : null;
    $("dash-feels").textContent = feels || "—";

    const humidity = typeof cur.humidity === "number" ? cur.humidity : null;
    $("dash-humidity").textContent = humidity !== null ? humidity : "—";
    $("bar-humidity").style.width = pct(humidity, 100) + "%";

    const wind = typeof cur.wind_kph === "number" ? cur.wind_kph : null;
    $("dash-wind").textContent = wind !== null ? wind : "—";
    $("bar-wind").style.width = pct(wind, 100) + "%";

    const uv = typeof cur.uv === "number" ? cur.uv : null;
    $("dash-uv").textContent = uv !== null ? uv : "—";
    $("uv-band").textContent = uv !== null ? "/ " + uvBand(uv) : "/ 11";
    $("bar-uv").style.width = pct(uv, 12) + "%";

    emptyState.hidden = true;
    dashboard.hidden = false;
  }

  // ---------- Search flow ----------
  function setLoading(loading) {
    state.inflight = loading;
    searchBtn.disabled = loading;
    searchBtn.classList.toggle("is-loading", loading);
    searchBtn.querySelector(".search__btn-label").textContent = loading ? "Searching" : "Search";
  }

  async function submitSearch(cityRaw, source) {
    const city = (cityRaw || "").trim();

    // FR1: empty searches are not submitted.
    if (!city) {
      hint.textContent = "Please enter a city name.";
      input.focus();
      return;
    }
    if (state.inflight) return;

    hint.textContent = "";
    markPopularPressed(city);
    track("city_search_submitted", { city: city, source: source || "input" });

    const startedAt = Date.now();
    setLoading(true);
    setStatus("loading", "Fetching current weather for “" + city + "”…");

    try {
      const res = await fetch("/api/weather?q=" + encodeURIComponent(city), {
        headers: { Accept: "application/json" },
      });
      let body = null;
      try { body = await res.json(); } catch (_) { body = null; }

      if (!res.ok || !body || body.ok !== true) {
        const message = body && body.error && body.error.message
          ? body.error.message
          : "Something went wrong while fetching the weather. Please try again.";
        const code = body && body.error ? body.error.code : "http_" + res.status;
        track("weather_search_failed", {
          city: city,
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
        city: body.data.location ? body.data.location.name : city,
        duration_ms: Date.now() - startedAt,
      });

      setStatus(null, "");
      renderDashboard(body.data);
      renderDetails(body.data, state.lastFetchedAt);
      renderDataView();
      hint.textContent = "";
    } catch (err) {
      track("weather_search_failed", {
        city: city,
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
  function currentCopyText() {
    if (!state.lastSuccess) return "";
    if (state.view === "details") return detailsText(state.lastSuccess, state.lastFetchedAt);
    return currentJsonText();
  }

  async function copyData() {
    const text = currentCopyText();
    if (!text) {
      showToast("Nothing to copy yet.", true);
      return;
    }
    let copied = false;
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
        copied = true;
      } else {
        // Fallback for non-secure contexts.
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
      track("weather_data_copied", { view: state.view });
      copyBtn.classList.add("is-copied");
      copyBtn.textContent = "Copied ✓";
      showToast("Copied to clipboard");
      setTimeout(() => {
        copyBtn.classList.remove("is-copied");
        copyBtn.textContent = "Copy";
      }, 1800);
    } else {
      // FR5: clipboard failures handled gracefully.
      showToast("Copy failed — select the text and copy manually.", true);
    }
  }

  // ---------- Events ----------
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    submitSearch(input.value, "input");
  });

  input.addEventListener("input", () => {
    if (hint.textContent) hint.textContent = "";
  });

  const TAB_ORDER = ["details", "formatted", "raw"];
  [tabDetails, tabFormatted, tabRaw].forEach((tab) => {
    tab.addEventListener("click", () => {
      switchView(TAB_ORDER[[tabDetails, tabFormatted, tabRaw].indexOf(tab)]);
    });
  });

  // Tablist keyboard support (ARIA pattern).
  [tabDetails, tabFormatted, tabRaw].forEach((tab, index) => {
    tab.addEventListener("keydown", (e) => {
      if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
      e.preventDefault();
      const dir = e.key === "ArrowRight" ? 1 : -1;
      const nextIndex = (index + dir + TAB_ORDER.length) % TAB_ORDER.length;
      const nextId = VIEW_TABS[TAB_ORDER[nextIndex]];
      $(nextId).focus();
      switchView(TAB_ORDER[nextIndex]);
    });
  });

  copyBtn.addEventListener("click", copyData);

  // ---------- Init ----------
  renderPopular();
  setGauge(null);
})();
