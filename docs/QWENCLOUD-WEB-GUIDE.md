# QwenCloud Web Guide (`qwencloud-web` provider)

This guide explains how to route miaw-token requests through the **qwencloud.com web chat** (the "Try AI" playground) using your logged-in browser session — no sidecar, no API key, no metered billing. The gateway performs the console handshake (session cookie → sec token → SSE access token), solves nothing manually, and translates the site's zelda-RPC event stream into OpenAI-style chat completions. Image generation rides the /try-ai playground's "Image Generation" scene as a zelda **async task + poll** (the same console gateway as the chat handshake, no cs-stream token); model `qwencloud-web/qwen-image-3.0-pro` serves the images surface (see [Image generation](#image-generation)).

> **Scope & caveats**
> - This rides your personal qwencloud.com login, so it is subject to the site's fair-use expectations — it is not an officially supported API, and heavy automation may attract rate limiting or risk control.
> - Like other web bridges, capacity is whatever the web session allows; the official QwenCloud API ([QWENCLOUD-GUIDE.md](QWENCLOUD-GUIDE.md)) is the right tool for production volumes.
> - The login capture writes a cookie jar to `.qwencloud-web-token.env` (mode 0600, gitignored); when the site expires it, rerun the capture.
> - Baxia anti-bot harvesting and login capture need a local Chromium/Chrome binary (Node ≥ 22 for the DevTools harvester).

## Architecture

```
client ──▶ gateway
             │  1. GET home.qwencloud.com/tool/user/info.json   (cookie → secToken)
             │  2. POST cs-data.qwencloud.com/data/api.json     (sec_token + workspace id + bx-ua/bx-umidtoken → accessToken)
             │  3. POST cs-stream.qwencloud.com/sse/console4Json/{accessToken}
             │        zeldaEasy.bmp.agentPredictRpcService.predict → SSE
             └─ translated to chat.completion.chunk events
   Baxia harvester: throwaway headless Chromium boots www.qwencloud.com/try-ai
   (the SDK only loads on the app pages, not the site root) and asks the site's
   own Baxia SDK for bx-ua / bx-umidtoken (~20 min cache).
   Login capture: headful Playwright window; you sign in, we store the cookie
   jar + user agent + live Baxia clearance + the account's workspace tenant id
   in .qwencloud-web-token.env.
```

The access token is cached ~25 minutes and transparently re-minted; a rejected token or WAF punish triggers exactly one forced re-harvest retry before an honest error. Every console RPC must identify your account's workspace ("business space") by its tenant id — the capture reads it from the /try-ai page's localStorage, so pasted bare cookies without it fail with a specific workspace-not-authorized error. The whole conversation is flattened into one text content (the /try-ai composer accepts a single prompt), with `[System]/[User]/[Assistant]` role prefixes. Real token usage from the event stream is reported on the final chunk.

QwenCloud is Alibaba's international model platform — **not** chat.qwen.ai (that is the separate `qwen-web` provider).

## 1. Capture your QwenCloud session

Recommended — a guided browser login:

```bash
npm run auth:qwencloud-web
```

A Chrome window opens on `home.qwencloud.com`. Sign in by hand (email + verification code; the profile starts fresh, so saved passwords are not there). The capture waits until the `login_qwencloud_ticket` cookie appears, validates the session through the console's own user-info endpoint, opens `/try-ai` to harvest live Baxia clearance and your workspace tenant id, and writes `.qwencloud-web-token.env`:

```bash
QWENCLOUD_WEB_SESSION={"cookie":"login_qwencloud_ticket=…; acw_tc=…", "userAgent":"…", "bxUa":"…", "bxUmidToken":"…", "switchAgent":…}
```

The same flow runs interactively inside `npm run setup qwencloud-web`.

Manual alternative: while logged in on qwencloud.com, DevTools → Network → any `cs-data.qwencloud.com` request → copy the full `Cookie` header and the `bx-ua` / `bx-umidtoken` request headers, then write them into `.qwencloud-web-token.env` as:

```bash
QWENCLOUD_WEB_SESSION=cookie=<full cookie>; bx-ua=<value>; bx-umidtoken=<value>
```

(The provider also accepts a bare cookie string or the JSON blob from the capture.)

## 2. Enable the provider in miaw-token

```bash
ENABLE_QWENCLOUD_WEB_PROVIDER=true
# QWENCLOUD_WEB_SESSION=…   # optional — the token file above is picked up automatically
# QWENCLOUD_WEB_BASE_URL=   # only for testing against another deployment
```

Start the gateway (`npm run dev`); the token file is loaded at boot, Baxia clearance is harvested on demand, and no API key is involved.

## Models

When enabled, the registry pins these verified model ids (the /try-ai model picker uses the same strings):

| Model | Notes |
| --- | --- |
| `qwencloud-web/qwen3.8-max` | Qwen3.8 Max flagship. |
| `qwencloud-web/qwen3.8-flash` | Fast tier. |
| `qwencloud-web/qwen3.7-plus` | Default in the reference implementation. |
| `qwencloud-web/qwen-image-3.0-pro` | Image generation (upstream `qwen-image-3.0-pro`), kind image — served only by `POST /v1/images/generations`, not chat completions; see [Image generation](#image-generation). |

Only verified-live models are pinned — the playground's `qwen3.7-max` route is currently broken upstream (the stream answers with an InvokeError envelope, which the gateway surfaces as an honest error). Thinking (reasoning) is on by default, like the playground — reasoning arrives as `reasoning_content` deltas on the streaming surface, and real usage is reported on the final chunk.

## Image generation

Image generation rides the /try-ai playground's **"Image Generation" scene** as a zelda **async task + poll** on the same console gateway the chat connector already uses — no cs-stream token, no new transport. The curated static is `qwencloud-web/qwen-image-3.0-pro` (upstream `qwen-image-3.0-pro`) on `POST /v1/images/generations` (the OpenAI images shape), gateway-key auth like every other provider. Chat completions cannot serve it, so the images endpoint is its only surface. In the playground the static carries `kind: 'image'`: image models classify via model-kind, so the sidebar groups it with the image models.

Try it through the gateway (the gateway default is `b64_json`; decode the returned base64 into a file):

```bash
curl http://127.0.0.1:3000/v1/images/generations \
  -H "Authorization: Bearer dev-local-key" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "qwencloud-web/qwen-image-3.0-pro",
    "prompt": "a red cube on white background"
  }' | jq -r '.data[0].b64_json' | base64 --decode > image.png
```

How the scene works (captured protocol, live 2026-10-11): the gateway creates the session/tab, then issues `createAsyncPredictTask` — image-ness rides `modelTypeIds:["IG"]` plus the image model id while `chatType` stays `t2t` — and polls `getAsyncPredictTask` every 5 s until the task finishes (~40 s observed; a 120 s budget). The finished task embeds the upstream DashScope envelope with per-image URLs on `dashscope-…oss-accelerate.aliyuncs.com` — 24 h signed and **publicly fetchable** (plain node fetch answers 200) — so BOTH `response_format`s work: `b64_json` downloads the original server-side, `url` hands the client the dashscope URL. The console's `bailian` mirror URL 403s (dead-signed) and is never used.

Login is REQUIRED — the guest /try-ai lane is text-only ("trials used up"); our connector rides the captured `QWENCLOUD_WEB_SESSION` like chat.

Param contract (an unsupportable value is an honest 400 `invalid_request`, never a silent default):

| Param | Rule |
| --- | --- |
| `n` | native 1–6 — one async task returns multiple images |
| `response_format` | `b64_json` (default) or `url` — both real (public dashscope-oss byte lane) |
| `size` | snaps to the scene's grids: `2688x1536`→`2688*1536` (16:9), `2368x1728` (4:3), `2048x2048` (1:1), `1728x2368` (3:4), `1536x2688` (9:16); omitted → `auto`; anything else 400s |
| `quality` | 400s always (no quality knob) |
| `output_format` | 400s when set (upstream serves PNG only) |

Common failures: an expired session surfaces `QwencloudWebSessionExpiredError` — re-run `npm run auth:qwencloud-web`; Baxia/workspace errors reuse the connector's existing classes (the same rows in [Troubleshooting](#troubleshooting) apply); an upstream task that ends `FAILED` surfaces the honest upstream error verbatim; and a task that outlasts the 120 s budget is an honest timeout — retry.

## 3. Verify

Non-streaming:

```bash
curl http://127.0.0.1:3000/v1/chat/completions \
  -H "Authorization: Bearer dev-local-key" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "qwencloud-web/qwen3.7-plus",
    "messages": [{ "role": "user", "content": "Reply with exactly: miaw qwencloud web ok" }]
  }'
```

Streaming:

```bash
curl -N http://127.0.0.1:3000/v1/chat/completions \
  -H "Authorization: Bearer dev-local-key" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "qwencloud-web/qwen3.7-plus",
    "stream": true,
    "messages": [{ "role": "user", "content": "Count from 1 to 5." }]
  }'
```

Expected: HTTP 200, the reply content (and `reasoning_content` deltas first when the model thinks), then a `finish_reason: "stop"` chunk.

## Troubleshooting

| Symptom | Cause & fix |
| --- | --- |
| `401 missing_provider_credentials` | No `QWENCLOUD_WEB_SESSION` and no `.qwencloud-web-token.env`. Run `npm run auth:qwencloud-web`. |
| "web session has expired" | The login cookie went stale (days-weeks). Rerun `npm run auth:qwencloud-web`. |
| "workspace not authorized" | The session has no workspace tenant id (a bare pasted cookie) or a stale one. Rerun `npm run auth:qwencloud-web` — the capture records it. |
| "risk control (Baxia WAF) blocked the request" | The token handshake was rejected twice. Wait a few minutes, ensure a Chromium binary is discoverable (`QWENCLOUD_BROWSER_PATH`), or rerun the login capture to refresh captured clearance. |
| Harvester errors about a Chromium binary | Set `QWENCLOUD_BROWSER_PATH` (or `QWEN_BROWSER_PATH`), or install Chrome; the Playwright cache from the zai sidecar also works. |
| Stream ends mid-answer | The web session hit its own limits; retry — and prefer the `qwencloud` API provider for volume. |
| "failed upstream … InvokeError" (or another error envelope) | The model's playground route is broken or unavailable on qwencloud.com's side — observed with `qwen3.7-max`. Try another model or the `qwencloud` API provider (the same model often works there). |
| Empty content | The model spent its thinking budget; the playground defaults `thinking_budget` to 4000 — retry, or use the API provider where `max_tokens` is explicit. |
| Image task ends `FAILED` or times out (120 s) | The upstream async task refused the generation (the honest upstream error is surfaced verbatim) or outlasted the poll budget. Retry; rerun `npm run auth:qwencloud-web` if the session also went stale. |

## Trade-offs

- Web-session capacity and stability are whatever qwencloud.com allows; there is no SLA, and usage counts against the account's fair-use expectations.
- Multi-turn context is flattened into a single prompt (the predict RPC takes one text content), not preserved as native turns.
- Real token usage from the event stream is reported on the final chunk (see the usage notes above).
- Only the chat and image surfaces are bridged (image generation via `POST /v1/images/generations` — see [Image generation](#image-generation)); audio and the Realtime/Omni playgrounds remain out of scope.

## Reference implementations

- [rsalmn/ExtremeRouter](https://github.com/rsalmn/ExtremeRouter) — the only prior reverse engineering of the /try-ai chat protocol (`open-sse/executors/qwencloud.js`); this provider follows its validated handshake and SSE reading.
- qwencloud.com's own web client (bundle at `q.alcasset.com/code/qwen-cloud/try-ai/…`) — the zelda console RPC shapes originate there.
- In-repo notes: [QWENCLOUD-WEB-RESEARCH.md](https://github.com/mdedirudianto/miaw-token/blob/main/docs/QWENCLOUD-WEB-RESEARCH.md) (internal, not published on this site).
