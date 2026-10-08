# OpenAI-compatible Endpoints Guide (`openai-compatible` provider)

Bring **any** OpenAI-compatible endpoint to the gateway: the eight host
presets below, or a self-hosted vLLM / ollama / LM Studio server. One
connector covers them all — Bearer auth against `<base>/chat/completions`
with real SSE streaming (the same thin-adapter lineage as the nim/mistral
connectors, not the plain OpenAI SDK client).

Two configuration modes:

- **Single endpoint** via env: `OPENAI_COMPATIBLE_BASE_URL` +
  `OPENAI_COMPATIBLE_API_KEY`. The endpoint answers as provider id
  `openai-compatible` with models `openai-compatible/<upstream-id>`.
- **Several endpoints** via a gitignored config file —
  `.miaw/openai-compatible.json` next to your `.env` — mapping endpoint
  names to entries. Each endpoint answers as its own provider id
  `openai-compatible:<name>` with models
  `openai-compatible:<name>/<upstream-id>`, and gets its **own card** in
  the playground Connect drawer (one shared "OpenAI-compatible" group).

## Important Boundary

The gateway reads only what you configure: an API key from the endpoint's
own console in your `.env` (or pasted into the Connect drawer, which
stores it in the runtime credential store on this machine), plus the base
URL(s). This is a local single-user gateway — nothing is proxied through
any third party, and each host bills your account directly.

## Host presets

Presets carry default base URLs, key env vars and display metadata — you
supply the key. All base URLs + curated model ids below were verified
2026-10-06 (Novita's catalog live-fetched from its public `/models`; the
rest from each host's model docs).

| Preset | Base URL | Key env | Curated models (cold start) | Notes |
| --- | --- | --- | --- | --- |
| `groq` | `https://api.groq.com/openai/v1` | `GROQ_API_KEY` | `openai/gpt-oss-120b`, `openai/gpt-oss-20b`, `qwen/qwen3.8-27b` | Free tier with per-model TPM/RPD caps; raw speed. Keys: console.groq.com/keys |
| `cerebras` | `https://api.cerebras.ai/v1` | `CEREBRAS_API_KEY` | `gpt-oss-120b`, `qwen-3.8-27b` | $5 trial credit; wafer-scale throughput |
| `together` | `https://api.together.ai/v1` | `TOGETHER_API_KEY` | `deepseek-ai/DeepSeek-V4.1-Flash`, `zai-org/GLM-5.3`, `moonshotai/Kimi-K3` | $1 signup credit; large open-weight catalog |
| `fireworks` | `https://api.fireworks.ai/inference/v1` | `FIREWORKS_API_KEY` | `accounts/fireworks/models/kimi-k3`, `…/glm-5p3`, `…/gpt-oss-120b` | Ids carry the `accounts/fireworks/models/` prefix; frequent serverless deprecation waves (Sep 2026 removed GLM 5.2-era Kimi/DeepSeek ids) |
| `deepinfra` | `https://api.deepinfra.com/v1/openai` | `DEEPINFRA_API_KEY` | `deepseek-ai/DeepSeek-V4.1-Flash`, `zai-org/GLM-5.3`, `moonshotai/Kimi-K3` | Cheapest open-weight host; **note the `/v1/openai` path suffix** |
| `novita` | `https://api.novita.ai/v3/openai` | `NOVITA_API_KEY` | `deepseek/deepseek-v4.1-flash`, `zai-org/glm-5.3`, `moonshotai/kimi-k3` | Public `/models` (121 ids, live-fetched 2026-10-06 — no key needed to list); the path has drifted before — `/openai/v1` also answers today |
| `siliconflow` | `https://api.siliconflow.com/v1` | `SILICONFLOW_API_KEY` | `Qwen/Qwen3.8-2.4T-A95B`, `zai-org/GLM-5.3`, `deepseek-ai/DeepSeek-V4.1-Flash` | Cheapest Qwen/GLM/DeepSeek serving; `.cn` twin at `https://api.siliconflow.cn/v1` |
| `chutes` | `https://llm.chutes.ai/v1` | `CHUTES_API_KEY` | `moonshotai/Kimi-K3-TEE`, `Qwen/Qwen3.8-27B-TEE`, `zai-org/GLM-5.2-TEE` | **Free tier discontinued** (Feb 2026 announcement ended the 200 req/day early-access perk; now pay-as-you-go from ~$0.01/1M or ~$20/mo for 5000 req/day); default deployments carry a `-TEE` suffix in ids |

Casing is per-host and pinned exactly (the minimax lesson): the same Kimi
K3 model is `moonshotai/kimi-k3` on Novita but `moonshotai/Kimi-K3` on
Together/DeepInfra, and `accounts/fireworks/models/kimi-k3` on Fireworks.

## Setup

Quickest path — the wizard writes the config file and `.env` for you:

```bash
npm run setup openai-compatible
```

Pick a host preset (the wizard opens the signup page), or a custom /
self-hosted endpoint. It writes the endpoint into
`.miaw/openai-compatible.json` (gitignored, mode 0600) and the key into
`.env`.

Manual single-endpoint mode — add to `.env`:

```bash
OPENAI_COMPATIBLE_BASE_URL=https://api.groq.com/openai/v1
OPENAI_COMPATIBLE_API_KEY=<key from console.groq.com/keys>
```

Manual multi-endpoint mode — create `.miaw/openai-compatible.json` next
to `.env`:

```json
{
  "groq": { "keyEnv": "GROQ_API_KEY" },
  "siliconflow-cn": {
    "baseUrl": "https://api.siliconflow.cn/v1",
    "keyEnv": "SILICONFLOW_CN_API_KEY"
  },
  "work-vllm": {
    "baseUrl": "http://10.0.0.5:8000/v1",
    "keyEnv": "WORK_VLLM_API_KEY",
    "models": ["Qwen/Qwen3-32B"]
  }
}
```

then put each key in `.env` (`GROQ_API_KEY=…`, `WORK_VLLM_API_KEY=…`).

Entry fields: `baseUrl` (optional when the name matches a preset — the
preset base applies), `keyEnv` (defaults to the preset's, or
`OPENAI_COMPATIBLE_<NAME>_API_KEY`), `label` (display override),
`models` (curated static list override), `streamUsage` (default `true`;
set `false` for hosts that reject `stream_options.include_usage`).
Endpoint names are `[a-z0-9-]`. The file lives at
`OPENAI_COMPATIBLE_ENDPOINTS_FILE` when set (absolute or relative to the
gateway working directory).

Opt out entirely with `ENABLE_OPENAI_COMPATIBLE_PROVIDER=false`. Then:

```bash
npm run dev
```

## Self-hosted endpoints (vLLM, ollama, LM Studio)

Any server that speaks the OpenAI chat-completions protocol works:

- **vLLM**: `baseUrl` `http://<host>:8000/v1` (the server prints the
  exact path at startup). Any API key passes when `--api-key` is unset —
  still set a `keyEnv` value, any non-empty string satisfies the
  connector's credential check.
- **ollama** (OpenAI compatibility): `baseUrl`
  `http://127.0.0.1:11434/v1`; models are `qwen3:32b`-style tags.
- **LM Studio**: `baseUrl` `http://127.0.0.1:1234/v1`.

Custom hosts have no curated statics — the sidebar fills from the live
`/models` sync (when the server offers it), and any model routes
immediately via the `<provider>/<any-id>` prefix fallback.

## Models

- Preset endpoints start with 2-3 curated ids (the table above) so the
  sidebar works cold; every configured endpoint also live-syncs
  `<base>/models` (non-chat families — embedders, speech, image/video
  generation, moderation — are filtered out).
- Identity is what you configured: `openai-compatible:groq/qwen/qwen3.8-27b`
  routes `qwen/qwen3.8-27b` to the `groq` endpoint.
- `stream_options: { include_usage: true }` is sent on streams (most
  hosts omit the usage chunk otherwise); disable per-endpoint with
  `"streamUsage": false` if a host rejects the field.

## Local Integration Test

With a real key in `.env` (single-endpoint mode pointed at a preset):

```bash
MIAW_INTEGRATION=1 npx vitest run packages/server/src/library-integration.test.ts
```

Two cases always run — the Groq fake-key honest-error probe and the
Novita public-catalog listing. The real round-trip + identity cases need
`OPENAI_COMPATIBLE_BASE_URL` + `OPENAI_COMPATIBLE_API_KEY`; preset hosts
pick their first curated model automatically, custom hosts (including
self-hosted) name the model explicitly with `OPENAI_COMPATIBLE_MODEL`:

```bash
OPENAI_COMPATIBLE_BASE_URL=https://api.deepseek.com/v1 \
OPENAI_COMPATIBLE_API_KEY=$DEEPSEEK_API_KEY \
OPENAI_COMPATIBLE_MODEL=deepseek-flash \
MIAW_INTEGRATION=1 npx vitest run packages/server/src/library-integration.test.ts -t openai-compatible
```

(Live-verified 2026-10-06 exactly this way: real generate + stream +
identity echo through the generic path in ~1.4s per round-trip.)

## Tradeoffs

- **One connector, many quirks**: error envelopes differ per host (see
  below) and surface verbatim rather than normalized — honest, but
  pattern-matching on error text is host-specific.
- **Catalog size**: DeepInfra/Together/Novita expose 100+ ids; the
  dynamic sync keeps all chat ids (the sidebar has search) rather than
  an allowlist — preset curated ids are the recommendation, the rest is
  bring-your-own.
- **No native Anthropic surface**: the gateway's `/v1/messages` still
  works through the automatic chat-completions translation.
- **Tools are forwarded** (2026-10-08 tools round): `tools`/`tool_choice`
  pass through verbatim next to the rest of the body, and the endpoint
  ids are in the gateway's `supportsTools` set — requests carrying
  `tools` reach the host instead of being gated. Hermetic-tested;
  actual tool support depends on each host/model.

## Common Failures

All shapes live-probed 2026-10-06 with a fake key — each surfaces
verbatim with the endpoint id and status:

| Host | Bad-key response |
| --- | --- |
| groq | 401 `{"error":{"message":"Invalid API Key","type":"invalid_request_error","code":"invalid_api_key"}}` |
| cerebras | 401 `{"message":"Wrong API Key","type":"invalid_request_error","param":"api_key","code":"wrong_api_key"}` |
| together | 401 `{"error":{"message":"Unauthorized"}}` |
| fireworks | 401 `{"error":{"message":"The API key you provided is invalid.","code":"UNAUTHORIZED",…,"request_id":…}}` |
| deepinfra | 401 `{"detail":"User is not authorized to access this resource"}` |
| siliconflow | 401 `{"code":30014,"data":null,"message":"Token is invalid."}` |
| chutes | 401 `{"detail":"Invalid token."}` |
| novita | `/models` is public — chat with a bad key answers 401 `{"code":401,"reason":"FAILED_TO_AUTH","message":"failed to authenticate API key",…}` |

A missing key answers `ProviderCredentialMissingError` naming the
endpoint's env var; a configured-but-empty setup registers nothing (the
Connect drawer shows the familiar not-configured card).

## Automated Coverage

- `packages/core/src/openai-compatible-provider.test.ts` — chat/stream/
  models, per-host error envelopes, preset table casing, config-file
  parse + endpoint resolution, model filtering.
- `packages/ai/src/openai-compatible-endpoints.test.ts` — endpoint
  descriptor synthesis + `MiawAI.listProviders`/`listCredentials`
  surfacing + runtime credential writes.
- `packages/server/src/openai-compatible-endpoints-file.test.ts` —
  config-file loading (default path, override, loud failures).
- `packages/cli/src/wizard.test.ts` — setup flow writes for preset +
  custom endpoints.
- `packages/server/src/library-integration.test.ts` — live round-trips
  (single-endpoint mode) + always-on honest-error/public-catalog cases.
