# QwenCloud Web Research Notes (internal)

Reverse-engineering notes for the `qwencloud-web` provider. Not published on the docs site.

## What qwencloud.com is

- Alibaba's international Model-as-a-Service platform; footer operator: "Intelligent Cloud Computing (Singapore) Private Limited". Multi-vendor models (Qwen, DeepSeek, Kimi, GLM, Wan).
- Infrastructure fingerprints are all Alibaba: CSP allow-list (`*.aliyun.com`, `*.alicdn.com`, `*.alcasset.com`), ESA server header, `baxiaCommon.js` + AWSC anti-bot, `window.ALIYUN_CONSOLE_CONFIG`, aplus tracker, `acw_tc`/`cdn_sec_tc` cookies.
- The web console runs the Bailian console stack: RPC namespace `zeldaEasy.bmp.*`, form field `product=sfm_bailian`, `region: ap-southeast-1`. The official API (`maas.qwencloudapi.com`) mirrors DashScope-intl shapes.
- NOT chat.qwen.ai (separate consumer app; already bridged by the `qwen-web` provider).
- Assets: React 19 Vite SPA at `https://q.alcasset.com/code/qwen-cloud/try-ai/<version>/assets/index.js` (~3.4 MB). `/try-ai`, console, legal pages are all client-rendered.

## Web chat protocol (verified live 2026-09-23 against a real logged-in session)

The rsalmn/ExtremeRouter executor (`open-sse/executors/qwencloud.js`) got the frame right but two details wrong (its `switchAgent` constant is account-specific, and its SSE reading only watches contentList index 0, where the answer never lives). Everything below is confirmed from live traffic.

1. `GET https://home.qwencloud.com/tool/user/info.json` with `Cookie` (must contain `login_qwencloud_ticket`) and a Chrome UA → `body.data.secToken`.
2. `POST https://cs-data.qwencloud.com/data/api.json?product=sfm_bailian&action=IntlBroadScopeAspnGateway&api=zeldaEasy.cornerstoneStreamGateway.streamGatewayConsoleService.generateAccessToken`
   - Headers: `content-type: application/x-www-form-urlencoded`, `Cookie`, `User-Agent`, `Origin/Referer: https://www.qwencloud.com`, `bx-ua`, `bx-umidtoken` (Baxia anti-bot; miaw-token harvests them from /try-ai).
   - Form body: `product=sfm_bailian`, `action=IntlBroadScopeAspnGateway`, `sec_token=<from step 1>`, `region=ap-southeast-1`, `params` = JSON:
     ```json
     {
       "Api": "zeldaEasy.cornerstoneStreamGateway.streamGatewayConsoleService.generateAccessToken",
       "Data": {
         "accessTokenRequest": { "source": "", "scene": "qianwen_ai" },
         "cornerstoneParam": {
           "domain": "www.qwencloud.com", "consoleSite": "QWENCLOUD", "console": "ONE_CONSOLE",
           "xsp_lang": "en-US", "protocol": "V2", "productCode": "p_efm", "switchAgent": <workspace tenantId>
         }
       },
       "V": "1.0"
     }
     ```
   - → `body.data.DataV2.data.data.accessToken` (cached ~25 min). Without the right `switchAgent`: HTTP 200 + `data.success=false`, `errorCode: "BailianGateway.Workspace.NotAuthorised"`.
   - **`switchAgent` is the account's workspace tenant id** — the /try-ai app keeps it in `localStorage["qwencloud_console:<accountPk>:current_workspace"]` (`tenantId` field; accountPk is `ALIYUN_CONSOLE_CONFIG.CURRENT_PK`, a different number). The login capture records it; the reference's hardcoded 1195760 was their account's value.
3. `POST https://cs-stream.qwencloud.com/sse/console4Json/{accessToken}`
   - Headers: `Content-Type: application/json`, `Accept: text/event-stream`, `User-Agent`, `Origin/Referer: https://www.qwencloud.com` (+ `Cookie` harmless; the browser itself sends none — the token in the URL is the auth). A bad/expired token answers `400 {"success":false,"code":"MESSAGE_INVALID"}`.
   - Body: `{"messageId": "<uuid>", "data": [{"type": "JSON_TEXT", "value": "<inner JSON>"}]}` where inner:
     ```json
     {
       "Api": "zeldaEasy.bmp.agentPredictRpcService.predict",
       "Data": {
         "predictRequest": {
           "modelId": "qwen3.7-plus",
           "sessionId": "<uuid, hyphens stripped>", "tabCode": "<uuid, stripped>",
           "contentList": [{"type": "text", "content": "<flattened conversation>"}],
           "predictConfig": {
             "chatType": "t2t",
             "modelParam": {
               "top_p": 0.8, "enable_thinking": true, "temperature": 0.7,
               "result_format": "message", "thinking_budget": 4000, "enable_search": false
             }
           },
           "reGenerate": false, "chatLogCode": "<messageId>",
           "modelTypeIds": ["Reasoning", "TG", "VU"], "isAiCenterRequest": false
         }
       },
       "cornerstoneParam": { "...same as above, incl. switchAgent..." },
       "V": "1.0"
     }
     ```
     Random sessionId/tabCode work — the real client creates them via `zeldaEasy.bmp.agentSessionRpcService.createApi` / `agentSessionTabRpcService.create`, but the predict RPC accepts arbitrary ids (verified live).
4. SSE response: the first line is `: connected`, then `data:` lines holding outer JSON with the inner JSON at `outer.data[0].value`. Inside it, `data.messageList[]` is one assistant message:
   - `message.status` — `RUNNING` → `FINISHED`/`COMPLETE` ends the turn.
   - `message.usage` — `{input_tokens, output_tokens, total_tokens}` (real accounting; the reference ignores it).
   - `message.contentList[]` — `{jsonPath, content, type: "text", empty, streamIndex}` patches, addressed by index:
     - `/contentList/0/type` = `DeepThink` (reasoning segment), `/contentList/0/content` its **accumulated** text, `/contentList/0/status` per-segment status.
     - `/contentList/1/type` = `Text` (the answer), `/contentList/1/content` its accumulated text.
     - **The answer lives at index 1** — the reference only reads index 0, so it would classify the thinking as reasoning and never see the answer. Verified live: thinking at 0, answer at 1, emitted in the same events late in the turn.
   - Errors: 401/403 or 400 MESSAGE_INVALID → expired/invalid cookie or accessToken; miaw-token retries the handshake once, then reports an expired session.
5. The reference flattens only system + last user message; miaw-token flattens the whole conversation with role prefixes (same approach as the validated `qwen-web` bridge).

Verified live end-to-end on 2026-09-23: login capture → handshake → predict → correct streamed and buffered answers with usage for `qwen3.7-plus`, `qwen3.8-max`, `qwen3.8-flash` through both the OpenAI- and Anthropic-compatible gateway surfaces.

## Anti-bot (Baxia)

- qwencloud.com loads `baxiaCommon.js` + AWSC (same Alibaba Baxia family as chat.qwen.ai) and the token RPC requires `bx-ua` / `bx-umidtoken` headers.
- miaw-token's existing harvester (`packages/server/src/qwen-baxia-harvester.ts`) boots a throwaway headless Chromium, polls `window.__baxia__.getFYModule.getFYToken()/getUidToken()`, and caches ~20 min. **Verified live**: the SDK only boots on the app pages — `siteUrl` must be `https://www.qwencloud.com/try-ai` (the bare site root never loads it); tokens arrive in ~4 s.
- **Resolved**: plain Node fetch is accepted by all three hosts (cs-data, cs-stream, maas) — no custom TLS client needed, unlike the ExtremeRouter reference. The `qwencloudWebFetch` seam remains for a future browser transport if that ever changes.

## Model ids seen

- From docs/pricing pages (official API): `qwen3.8-max`, `qwen3.8-max-0902`, `qwen3.8-flash`, `qwen3.7-plus`, `qwen3.7-max`, `qwen3.6-plus`, `qwen-plus`, `qwen3-coder-plus`, `qwen3-vl-plus`, `qwen3.8-omni-flash`, `deepseek-v4-pro`, `deepseek-v4.1-flash`, `kimi-k3`, `glm-5.3`, `glm-5.2`, `text-embedding-v4`, `wan…`.
- From the /try-ai chat URL format: `https://www.qwencloud.com/try-ai/chat?models=qwen3.8-max`.
- ExtremeRouter pins `qwen3.7-max` / `qwen3.7-plus` with passthrough for the web executor.

## Sources

- rsalmn/ExtremeRouter `open-sse/executors/qwencloud.js` (fetched 2026-09-23; full copy in this file's protocol section).
- docs.qwencloud.com — API reference, preparation, rate limits, free quota (official endpoints; basis for the `qwencloud` API provider).
- q.alcasset.com try-ai JS bundle — zelda RPC names, baxia entry, `X-Anonymous-Id`, SSE strings.
