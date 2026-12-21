# 0069. Providers are checked against recorded HTTP exchanges

**Status:** accepted. Recorded on 2026-12-21, when the provider conformance kit and
[`writing-a-provider.md`](../writing-a-provider.md) were added for
[#110](https://github.com/rrharvey/whorl/issues/110).

## Context

A provider is a renderer and an adapter, and each built-in one is close to a thousand
lines. The rules they follow keep the log honest: a renderer must rebuild a past request
byte for byte, deltas must add up to the answer, a broken stream must keep what arrived,
and the three input token counts must not overlap. Storage drivers have a kit that checks
their rules. Providers had nothing, so a new provider could break a rule and pass its own
tests.

## Decision

`@rharvey/whorl-testing/providers` exports `runProviderConformance(name, factory, { fixtures })`.

- **The kit plays back HTTP.** A fixture holds a render input, the exact request body, and
  the response's status, content type and body as text. The kit hands the factory a
  `fetch` that serves the response in small pieces, and a `sleep`, `now` and `random` it
  controls.
- **The kit knows no provider.** It never imports an SDK and never parses a response
  body. It cuts a recorded body part-way to make a broken stream, and it writes its own
  error responses, so authors record only successes.
- **A fixture comes from a real call.** `recordProviderFixture` sends one request and keeps
  the response with only its content type. What the fixture expects is what the adapter
  made of the answer, and the author reads it before committing.
- **Each provider package runs the kit in its own tests**, so the core package does not
  depend on the kit.

## Consequences

- The three built-in providers run the kit. It found that the Anthropic adapter rebuilt
  tool arguments from parsed JSON, so they no longer matched the streamed text. The
  adapter now keeps the streamed text.
- Any adapter that takes a custom `fetch` can be checked. Both official SDKs take one.
- A fixture goes stale when the renderer's bytes change, so a version bump means
  recording again.

## Options rejected

- **Fixtures as SDK stream events.** Each provider would need its own event format in the
  kit, and the SDK's own parsing would go unchecked.
- **Fixtures written by hand.** They test the author's idea of the API, not the API.
- **A mock server on a port.** A `fetch` option does the same with no port and no cleanup.
