# 0061. Other OpenAI-style hosts run on a Chat Completions provider

**Status:** accepted. Recorded on 2026-12-21, when `chatCompletionsProvider()` was added for
[#109](https://github.com/rrharvey/whorl/issues/109).

## Context

The OpenAI package speaks only the Responses API
([0053](./0053-openai-runs-on-the-responses-api.md)). Most other hosts speak only Chat
Completions: Ollama, LM Studio, vLLM, Groq, OpenRouter and DeepSeek among them. Each copies
the core of the format and adds its own fields, chiefly for reasoning and cached tokens.

## Decision

`@rharvey/whorl-openai` gains a second provider, `chatCompletionsProvider({ baseURL,
providerId })`, beside `openaiProvider()`. Use `openaiProvider()` for OpenAI's own models
and `chatCompletionsProvider()` for every other host.

- **The host names itself.** `providerId` is required, such as `'ollama'` or `'groq'`,
  because price sheets key on `providerId/model`, and two hosts can serve one model name
  at different prices.
- **The request holds only the common fields.** The system prompt is a `system` message,
  the limit is `max_tokens`, and stop sequences go out as `stop`. Effort goes out as
  `reasoning_effort`, and a host that refuses it answers with a 400, as on OpenAI.
- **Reasoning goes back under the name it came in.** The adapter reads `reasoning` or
  `reasoning_content` and stores the text with that field name. The renderer writes it on
  the assistant message under the same name. DeepSeek refuses a tool conversation without
  it, and OpenRouter needs it to keep reasoning across tool calls.
- **No cache marks.** The format has no field for them. Hosts that cache a repeated
  prefix on their own still do.
- **Usage is normalized in the adapter.** `inputTokens` leaves out cached tokens, read from
  `prompt_tokens_details` or DeepSeek's `prompt_cache_hit_tokens`.
- **No key comes from the environment.** The SDK would send `OPENAI_API_KEY` to whatever
  host `baseURL` names, so the adapter takes only the key it is given.

## Consequences

- One package reaches local servers and most hosted ones through one setting.
- A host-specific field outside the common set needs a change to this package.
- Switching hosts mid-conversation drops earlier reasoning, because reasoning is sent only
  to the provider that wrote it.

## Options rejected

- **A separate package.** It would repeat the SDK, retries and usage code, and add a
  seventh package to release.
- **A flag per host for field names.** The renderer must rebuild old requests from the
  record alone, so a setting that changes bytes would have to travel with every step.
- **Chat Completions for OpenAI's own models.** GPT-6 models cannot call tools there.
