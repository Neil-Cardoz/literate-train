# Urban Air Quality Assistant

**Challenge vertical: Urban Air Quality Assistant.** Urban Air helps families and communities respond to winter smog with practical, lower-emission daily choices. It combines a personalised GenAI plan, current modelled conditions, seven days of recent weather and particle estimates, and a community pledge board.

[Open the deployed app](https://urban-air-smog-neil.app.space) · [Weather and air explorer](https://urban-air-smog-neil.app.space/weather.html)

## Approach and decision logic

1. A family enters a city, household profile, usual travel mode, home situation and daily constraints. All five fields are validated on both the page and the server.
2. The worker sends these bounded inputs to Claude Haiku through DeepSpace McAPI. The system instructions ask for feasible steps for today, home, travel and community, with a directional explanation of their effects. It must not invent pollution readings, diagnoses or guarantees. Input is treated as data, not as instructions.
3. If the AI service is unavailable, the app clearly labels a deterministic safety fallback. It adapts to the travel choice, household composition and whether the home faces a busy road. The fallback explains emissions and indoor-source reductions without fabricating numerical benefits.
4. The separate explorer searches for a named place and displays current temperature, humidity, wind and PM2.5, plus daily high/low, precipitation and mean hourly PM2.5 for the previous seven days. Users select among matching locations. Weather and air requests run in parallel, and available results remain visible if one fails.
5. Visitors can share public low-emission pledges. DeepSpace RecordRoom stores them and a WebSocket subscription updates other open sessions. Writes use a validated, rate-limited server endpoint; RecordRoom denies direct public writes and only administrators can delete.

## Assumptions and limits

- **Modelled, not measured:** Open-Meteo returns model estimates and archived forecasts; values can lag and may differ from neighbourhood monitors. The assistant does not automatically insert explorer readings into its AI prompt. Follow official local air-quality and health alerts.
- **Educational guidance:** This is not medical advice. Individual needs, pollution levels, safe ventilation and transport choices vary; consult a qualified professional about symptoms or respirator fit for children.
- **Privacy:** Planning inputs are sent to Claude via DeepSpace for generation but are not stored by this app. Explorer queries and coordinates are sent from the browser to Open-Meteo. Community pledges are public and persistent; never include personal or health information.
- **Public board:** Anonymous contributions are intentionally public and are not automatically moderated. The Worker limits pledge submissions to 10 per client and 200 app-wide per UTC day, and the schema prevents direct public writes and anonymous deletion. Rate limiting reduces abuse but does not replace a reporting and moderation workflow.
- **Availability and cost:** AI calls use the owner's DeepSpace credits. A durable limit allows up to 10 plan requests per visitor and 100 app-wide per UTC day. When the limit is reached, the app returns a retryable message. The limit is a safety ceiling, not a billing guarantee. No API key is exposed to the browser.

## Architecture

- `worker.js` — Cloudflare Worker routes, RecordRoom wiring, public response headers and the trusted pledge-write boundary.
- `src/request.js`, `src/plans.js`, `src/rate-limit.js` — bounded request parsing, AI guidance and fallback, and durable quota enforcement, respectively.
- `schemas.js` — RecordRoom schema and server-enforced permissions for public pledges.
- `public/` — dependency-light browser pages, labelled forms, accessible status/error messages and weather logic.
- `tests/unit/` — Node tests for plan validation, security rules, fallback, response headers and rate-limiter behavior.
- `tests/e2e/` — browser tests against a local Worker and real RecordRoom, including two-session updates, error handling, mobile layout and axe accessibility checks. External weather calls are replaced with deterministic fixtures; the paid model is unavailable locally so the fallback is exercised.
- `.github/workflows/ci.yml` — installs dependencies and Chromium, then runs the suite on every push or pull request.

## Run and test

Use Node.js 22 or 24 and npm. The test Worker runs locally with an isolated temporary database and makes no paid AI calls.

```sh
npm ci
npx playwright install chromium
npm test
```

`npm run test:unit`, `npm run test:e2e` and `npm run test:accessibility` can also be run separately. Set `PLAYWRIGHT_CHROMIUM_CHANNEL=chrome` if using an existing Chrome installation. To run the isolated local preview on port 5198, use `npm run dev`; it returns the clearly labelled fallback because it has no production integration binding. The public deployment uses the DeepSpace-managed binding.

## Safety and accessibility

The worker bounds request size, rejects malformed and cross-origin writes, limits owner-billed model calls and pledge submissions, keeps the integration credential server-side, sets browser security headers and returns generic unexpected-error messages. The RecordRoom schema denies direct anonymous mutations; only the Worker constructs the privileged internal action after validation and quota checks. Safe diagnostic categories distinguish rate-limit failures from model failures without logging user input. Forms have labels, keyboard focus, feedback and responsive layouts. Automated axe scans cover both pages, but automated tests cannot establish complete accessibility or verify every AI-generated recommendation; manual review remains important.

## Deployment

The source of truth is the public GitHub repository. DeepSpace deploys the checked-in Worker and `public/` assets to Cloudflare Workers. See [DEPLOYMENT.md](DEPLOYMENT.md) for release and verification notes.
