const $ = (selector) => document.querySelector(selector);
let places = [];

async function fetchJson(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(20000) });
  if (!response.ok)
    throw new Error("The data service is unavailable. Please try again.");
  return response.json();
}

function formatNumber(value, unit = "") {
  return typeof value === "number" && Number.isFinite(value)
    ? `${Math.round(value * 10) / 10}${unit}`
    : "Not available";
}

function placeName(place) {
  return [place.name, place.admin1, place.country].filter(Boolean).join(", ");
}

$("#search-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = $("#search-button");
  button.disabled = true;
  $("#search-status").className = "status";
  $("#search-status").textContent = "Searching locations…";
  $("#location-form").hidden = true;
  try {
    const name = $("#query").value.trim();
    if (name.length < 2) throw new Error("Enter at least two characters.");
    const query = new URLSearchParams({
      name,
      count: "10",
      language: "en",
      format: "json",
    });
    const data = await fetchJson(
      `https://geocoding-api.open-meteo.com/v1/search?${query}`,
    );
    places = data.results || [];
    if (!places.length)
      throw new Error(
        "No matching locations found. Try a different city or spelling.",
      );
    $("#locations").replaceChildren(
      ...places.map((place, index) => {
        const option = document.createElement("option");
        option.value = index;
        option.textContent = placeName(place);
        return option;
      }),
    );
    $("#location-form").hidden = false;
    $("#search-status").textContent =
      "Choose the correct location to view its data.";
  } catch (error) {
    $("#search-status").className = "status error";
    $("#search-status").textContent =
      error.message || "Unable to find locations. Please try again.";
  } finally {
    button.disabled = false;
  }
});

function dailyAirAverages(air) {
  const grouped = new Map();
  (air?.hourly?.time || []).forEach((time, index) => {
    const value = air.hourly.pm2_5?.[index];
    if (typeof value !== "number" || !Number.isFinite(value)) return;
    const day = time.slice(0, 10);
    const aggregate = grouped.get(day) || { sum: 0, count: 0 };
    aggregate.sum += value;
    aggregate.count++;
    grouped.set(day, aggregate);
  });
  return grouped;
}

function renderHistory(weather, air) {
  const airByDay = dailyAirAverages(air);
  const airDays = [...airByDay.keys()].sort();
  const currentAirDay = air?.current?.time?.slice(0, 10) || airDays.at(-1);
  const days = weather?.daily?.time?.length
    ? weather.daily.time.slice(0, -1)
    : airDays.filter((day) => day < currentAirDay).slice(-7);
  const rows = days.map((date, index) => {
    const aggregate = airByDay.get(date);
    const mean = aggregate ? aggregate.sum / aggregate.count : null;
    const row = document.createElement("tr");
    const cells = [
      date,
      `${formatNumber(weather?.daily?.temperature_2m_max?.[index], " °C")} / ${formatNumber(weather?.daily?.temperature_2m_min?.[index], " °C")}`,
      formatNumber(weather?.daily?.precipitation_sum?.[index], " mm"),
      formatNumber(mean, " µg/m³"),
    ];
    cells.forEach((text, cellIndex) => {
      const cell = document.createElement(cellIndex === 0 ? "th" : "td");
      if (cellIndex === 0) cell.scope = "row";
      cell.textContent = text;
      if (cellIndex === 3 && mean !== null) {
        const bar = document.createElement("span");
        bar.className = "bar";
        bar.style.width = `${Math.min(Math.max(mean, 0), 150)}px`;
        bar.setAttribute("aria-hidden", "true");
        cell.append(bar);
      }
      row.append(cell);
    });
    return row;
  });
  $("#history").replaceChildren(...rows);
  $("#history-note").textContent = rows.length
    ? "Bars are proportional to daily mean PM2.5, capped at 150 µg/m³."
    : "History is unavailable for this location.";
}

$("#location-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const place = places[Number($("#locations").value)];
  if (!place) return;
  const button = event.currentTarget.querySelector("button");
  button.disabled = true;
  $("#search-status").className = "status";
  $("#search-status").textContent = "Loading weather and air quality…";
  try {
    const common = {
      latitude: place.latitude,
      longitude: place.longitude,
      timezone: "auto",
      past_days: "7",
      forecast_days: "1",
    };
    const weatherQuery = new URLSearchParams({
      ...common,
      current: "temperature_2m,relative_humidity_2m,wind_speed_10m",
      daily: "temperature_2m_max,temperature_2m_min,precipitation_sum",
    });
    const airQuery = new URLSearchParams({
      ...common,
      current: "pm2_5",
      hourly: "pm2_5",
    });
    const [weatherResult, airResult] = await Promise.allSettled([
      fetchJson(`https://api.open-meteo.com/v1/forecast?${weatherQuery}`),
      fetchJson(
        `https://air-quality-api.open-meteo.com/v1/air-quality?${airQuery}`,
      ),
    ]);
    if (
      weatherResult.status === "rejected" &&
      airResult.status === "rejected"
    ) {
      throw new Error(
        "Weather and air quality are unavailable. Please try again.",
      );
    }
    const weather =
      weatherResult.status === "fulfilled" ? weatherResult.value : null;
    const air = airResult.status === "fulfilled" ? airResult.value : null;
    $("#place").textContent = placeName(place);
    $("#updated").textContent =
      `Weather time: ${weather?.current?.time || "unavailable"} (${weather?.timezone || "local time"})`;
    $("#temperature").textContent = formatNumber(
      weather?.current?.temperature_2m,
      " °C",
    );
    $("#humidity").textContent = formatNumber(
      weather?.current?.relative_humidity_2m,
      " %",
    );
    $("#wind").textContent = formatNumber(
      weather?.current?.wind_speed_10m,
      " km/h",
    );
    $("#pm").textContent = formatNumber(air?.current?.pm2_5);
    $("#air-time").textContent =
      `Air quality estimate time: ${air?.current?.time || "unavailable"} (${air?.timezone || "local time"})`;
    renderHistory(weather, air);
    $("#dashboard").hidden = false;
    $("#search-status").textContent =
      weather && air
        ? "Conditions loaded."
        : "Some data is unavailable; the available results are shown.";
  } catch (error) {
    $("#dashboard").hidden = true;
    $("#search-status").className = "status error";
    $("#search-status").textContent =
      error.message || "Unable to load conditions. Please try again.";
  } finally {
    button.disabled = false;
  }
});
