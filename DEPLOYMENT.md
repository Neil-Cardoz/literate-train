# Deployment and verification

The live app is [urban-air-smog-neil.app.space](https://urban-air-smog-neil.app.space), owned by the configured DeepSpace account. It uses GitHub as its source authority. Keep the working tree clean, run `npm test`, commit and push to `main`, then run `npx deepspace deploy --json`. A GitHub-backed deploy ships the local working tree, so verify that it matches the pushed commit.

The model call uses DeepSpace-managed server bindings; do not commit credentials or `.dev.vars`. A fallback is returned when the model or limiter is unavailable. Separate durable per-client and app-wide daily limits protect model and pledge submissions. Public visitors cannot write directly via RecordRoom or delete community records; the board is public and requires human moderation.

## Verification

- `npm test` runs unit tests and real-browser tests against an isolated local Worker and RecordRoom. It covers valid and invalid inputs, forged WebSocket headers, mutation permissions, cross-origin/oversized requests, limits, fallback, headers, a two-visitor live update, mocked external weather, partial failures, mobile layout and axe checks.
- CI runs the same test suite after installing Chromium. The deployed model, current data sources and HTTP headers should also be checked after release because local external services are isolated.
- AI output and automated accessibility results require human review; neither is guaranteed by tests.
