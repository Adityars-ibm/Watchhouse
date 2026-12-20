# Project onboarding v1

All routes under `/api/v1/onboarding/` require a same-origin owner session. Responses are private and uncached. [Runtime schemas](onboarding-v1.ts) define exact response and POST fields. No provider secret belongs in a payload.

- GET `portfolio` returns the current Registry revision, scoped project homes and configured repository choices. Office v1 supplies legacy observed entries.
- POST `scan` requires a listed repository ID and explicit read consent. Use its short-lived draft ID for `preview` or `discard`. A preview without a draft creates an idea. A target project ID attaches a scan to an existing idea.
- POST `preview` validates the revision and review decisions. An existing repository points to its project. Otherwise POST `confirm` with the resulting preview ID and a fresh idempotency key.
- POST `meeting` confirms a goal and starts one planning room if readiness still holds. Reuse the same key for network retries. Replays are scoped by owner and operation. Different input with a used key conflicts.
- A 401 or 403 clears private state. A 409 requires refresh or a fresh preview. A 422 indicates an invalid choice or blocked policy. A 503 indicates unavailable provider access. Error text is safe to display.
