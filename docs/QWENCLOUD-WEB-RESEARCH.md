# QwenCloud Web Research Notes (internal)

Reverse-engineering notes for the `qwencloud-web` provider. Not published on the docs site.

## What qwencloud.com is

- Alibaba's international Model-as-a-Service platform; footer operator: "Intelligent Cloud Computing (Singapore) Private Limited". Multi-vendor models (Qwen, DeepSeek, Kimi, GLM, Wan).
- Infrastructure fingerprints are all Alibaba: CSP allow-list (`*.aliyun.com`, `*.alicdn.com`, `*.alcasset.com`), ESA server header, `baxiaCommon.js` + AWSC anti-bot, `window.ALIYUN_CONSOLE_CONFIG`, aplus tracker, `acw_tc`/`cdn_sec_tc` cookies.
- The web console runs the Bailian console stack: RPC namespace `zeldaEasy.bmp.*`, form field `product=sfm_bailian`, `region: ap-southeast-1`. The official API (`maas.qwencloudapi.com`) mirrors DashScope-intl shapes.
- NOT chat.qwen.ai (separate consumer app; already bridged by the `qwen-web` provider).
- Assets: React 19 Vite SPA at `https://q.alcasset.com/code/qwen-cloud/try-ai/<version>/assets/index.js` (~3.4 MB). `/try-ai`, console, legal pages are all client-rendered.

## Web chat protocol (validated by rsalmn/ExtremeRouter, `open-sse/executors/qwencloud.js`)

1. `GET https://home.qwencloud.com/tool/user/info.json` with `Cookie` (must contain `login_qwencloud_ticket`) and a Chrome UA → `body.data.secToken`.
2. `POST https://cs-data.qwencloud.com/data/api.json?product=sfm_bailian&action=IntlBroadScopeAspnGateway&api=zeldaEasy.cornerstoneStreamGateway.streamGatewayConsoleService.generateAccessToken`
   - Headers: `content-type: application/x-www-form-urlencoded`, `Cookie`, `User-Agent`, `Origin/Referer: https://www.qwencloud.com`, `bx-ua`, `bx-umidtoken` (Baxia anti-bot, copied from a real browser in the reference; harvested automatically in miaw-token).
   - Form body: `product=sfm_bailian`, `action=IntlBroadScopeAspnGateway`, `sec_token=<from step 1>`, `region=ap-southeast-1`, `params` = JSON:
     ```json
     {
       "Api": "zeldaEasy.cornerstoneStreamGateway.streamGatewayConsoleService.generateAccessToken",
       "Data": {
         "source": "",
         "cornerstoneParam": {
           "domain": "www.qwencloud.com", "consoleSite": "QWENCLOUD", "console": "ONE_CONSOLE",
           "xsp_lang": "en-US", "protocol": "V2", "productCode": "p_efm", "switchAgent": 1195760
         }
       },
       "V": "1.0"
     }
     ```
   - → `body.data.DataV2.data.data.accessToken` (reference caches 25 min; invalidated on 401/403).
3. `POST https://cs-stream.qwencloud.com/sse/console4Json/{accessToken}`
   - Headers: `Content-Type: application/json`, `Cookie`, `User-Agent`, `Origin/Referer: https://www.qwencloud.com`, `Accept: text/event-stream`.
   - Body: `{"messageId": "<uuid>", "data": [{"type": "JSON_TEXT", "value": "<inner JSON>"}]}` where inner:
     ```json
     {
       "Api": "zeldaEasy.bmp.agentPredictRpcService.predict",
       "V": "1.0",
       "Data": {
         "predictRequest": {
           "modelId": "qwen3.7-plus",
           "sessionId": "<uuid, hyphens stripped>", "tabCode": "<uuid, stripped>",
           "contentList": [{"type": "text", "content": "<flattened conversation>"}],
           "predictConfig": {
             "chatType": "t2t", "modelParam": {
               "top_p": 0.8, "enable_thinking": true, "temperature": 0.7,
               "result_format": "message", "thinking_budget": 4000, "enable_search": false
             }
           },
           "reGenerate": false, "chatLogCode": "<messageId>",
           "modelTypeIds": ["Reasoning", "TG", "VU"], "isAiCenterRequest": false
         }
       }
     }
     ```
     (the reference also sends a fixed list of null predictConfig fields — debug, enableSearch, extraParam, featureParam, frequencyPenalty, gradioExtraParam, maxLength, negativePrompt, presencePenalty, recordParam, recorderMap, stop, systemMessage, temperature, topK, topP.)
4. SSE response: each `data:` line is outer JSON; the inner JSON lives at `outer.data[0].value`. Inside it:
   - `data.messageList[].status` — `"FINISHED"` / `"COMPLETE"` ends the turn.
   - `data.messageList[].contentList[]` — patches `{jsonPath, content}`:
     - `jsonPath "/contentList/0/type"` with `content "DeepThink"` marks the current segment as reasoning.
     - `jsonPath "/contentList/0/content"` carries the **accumulated** text of the current segment (emit deltas by slicing off the previous length).
   - Interpretation used by the reference (and by us): per event, if the first `/contentList/0/type` patch says `DeepThink`, the `/contentList/0/content` text is reasoning; otherwise it is the answer. Segments switch from DeepThink to the answer type as the turn progresses.
   - Errors: 401/403 → expired cookie or accessToken (reference invalidates its token cache; we retry once with a fresh handshake, then report an expired session).
   - No usage/token accounting is present in the stream.
5. The reference flattens only system + last user message; miaw-token flattens the whole conversation with role prefixes (same approach as the validated `qwen-web` bridge).

## Anti-bot (Baxia)

- qwencloud.com loads `baxiaCommon.js` (same Alibaba Baxia family as chat.qwen.ai) and the token RPC requires `bx-ua` / `bx-umidtoken` headers.
- miaw-token's existing harvester (`packages/server/src/qwen-baxia-harvester.ts`) boots a throwaway headless Chromium on a configurable `siteUrl`, polls `window.__baxia__.getFYModule.getFYToken()/getUidToken()`, and caches ~20 min. We point a second instance at `https://www.qwencloud.com` (15 s timeout — unproven on this site) with a fallback to the clearance captured during login.
- Open risk (E2E): whether `window.__baxia__.getFYModule` exists on the qwencloud build, and whether plain Node fetch's TLS fingerprint is accepted by `cs-data`/`cs-stream` (the reference uses a custom TLS client). Contingency: a resident-browser in-page fetch transport, reusing `.qwencloud-web-profile` like the chatgpt-web agent (`qwencloudWebFetch` option already plumbed through the provider/aggregator).

## Model ids seen

- From docs/pricing pages (official API): `qwen3.8-max`, `qwen3.8-max-0902`, `qwen3.8-flash`, `qwen3.7-plus`, `qwen3.7-max`, `qwen3.6-plus`, `qwen-plus`, `qwen3-coder-plus`, `qwen3-vl-plus`, `qwen3.8-omni-flash`, `deepseek-v4-pro`, `deepseek-v4.1-flash`, `kimi-k3`, `glm-5.3`, `glm-5.2`, `text-embedding-v4`, `wan…`.
- From the /try-ai chat URL format: `https://www.qwencloud.com/try-ai/chat?models=qwen3.8-max`.
- ExtremeRouter pins `qwen3.7-max` / `qwen3.7-plus` with passthrough for the web executor.

## Sources

- rsalmn/ExtremeRouter `open-sse/executors/qwencloud.js` (fetched 2026-09-23; full copy in this file's protocol section).
- docs.qwencloud.com — API reference, preparation, rate limits, free quota (official endpoints; basis for the `qwencloud` API provider).
- q.alcasset.com try-ai JS bundle — zelda RPC names, baxia entry, `X-Anonymous-Id`, SSE strings.
