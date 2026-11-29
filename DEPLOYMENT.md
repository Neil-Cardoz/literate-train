# Deployment notes

The application is deployed through DeepSpace's direct-publish service as a raw Cloudflare Worker app. The browser client never receives the McAPI owner credential: the Claude request is made only in `worker.js` with DeepSpace-managed bindings.

## Verification performed before release

1. JavaScript syntax check for the worker.
2. Client static checks for required accessible labels, visible focus styling, reduced-motion support, and privacy notice.
3. DeepSpace build and release status check.
4. Live API verification for the GenAI plan endpoint and the persistent pledge board.

## Operational guardrails

- Inputs are length-limited and validated in the worker.
- The app does not store planning form answers.
- The public pledge board warns against personal information.
- Model failures return a clearly labelled safety fallback rather than pretending an AI response succeeded.
- The UI states that the guidance is general education, not medical advice or live AQI data.
