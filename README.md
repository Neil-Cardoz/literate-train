# Urban Air Quality Assistant

Urban Air is a GenAI-powered web assistant for families and communities navigating severe winter smog and urban air pollution. It turns a household's location context, travel, home setting, and day-to-day constraints into a practical, lower-emission action plan.

## What it does

- Generates tailored actions for **today**, **at home**, **getting around**, and **community** action.
- Explains the direct impact of choices without inventing local AQI readings or health guarantees.
- Includes a weather and air explorer using Open-Meteo location search, current modelled conditions, and seven days of historical weather and PM2.5 estimates.
- Uses a server-side Claude call through **DeepSpace McAPI**; a transparent safety fallback provides basic guidance when the model is unavailable.
- Provides a real-time, persistent community pledge board powered by DeepSpace `RecordRoom`.
- Includes explicit safety boundaries, client/server input validation, accessible labels, keyboard focus, live status messages, responsive layouts, and reduced-motion support.

## Technology

- DeepSpace raw app / Cloudflare Workers
- DeepSpace `RecordRoom` for the public pledge board and live updates
- Anthropic Claude Haiku through the server-side DeepSpace McAPI integration
- Vanilla HTML, CSS, and JavaScript—small, fast, and dependency-light

## Local verification

The checked-in source is intentionally no-build. Review syntax and static safety checks with:

```powershell
node --check worker.js
```

For deployment, use the DeepSpace direct-publish flow documented in the skill and `DEPLOYMENT.md`.

## Safety note

Urban Air is educational, not medical advice. It does not provide live AQI data, diagnoses, or emergency direction. Users should follow local official public-health alerts.
