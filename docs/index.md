---
layout: home

hero:
  name: miaw-token
  text: Local-first AI endpoint aggregator
  tagline: One gateway in front of every provider — OpenAI-compatible, Anthropic-compatible, and a unified library API, with credentials that stay on your machine.
  actions:
    - theme: brand
      text: Get Started
      link: /setup-and-testing
    - theme: alt
      text: Connect a Client
      link: /clients
    - theme: alt
      text: REST Reference
      link: http://127.0.0.1:3000/docs/api

features:
  - icon: 🤖
    title: OpenAI-compatible endpoints
    details: 'GET /v1/models, POST /v1/chat/completions, POST /v1/responses, and image generation/editing — point any OpenAI-style client at the gateway.'
  - icon: 🐾
    title: Anthropic-compatible endpoints
    details: 'POST /v1/messages with OAuth-first Claude credentials — Claude Code logins and auth tokens work out of the box.'
  - icon: 🔁
    title: Cross-protocol emulation
    details: 'OpenAI-protocol models (OpenAI API, Codex, ChatGPT subscription, zai-web) also serve Anthropic-compatible /v1/messages requests — and Claude models serve /v1/chat/completions and /v1/responses, streamed.'
  - icon: 🧩
    title: Unified AI API
    details: Pick a model by one string — routing, protocol translation, and credential resolution follow from the provider. Same surface as a library (@miaw-token/ai) and over HTTP (/v1/ai).
  - icon: 🔐
    title: Local-first credentials
    details: Environment variables, OS keychain, encrypted SQLite storage, and browser OAuth logins. Subscription-backed paths are built for single-user local use.
  - icon: 📦
    title: Embeddable libraries
    details: The same routing core runs in-process through @miaw-token/ai and @miaw-token/client — no HTTP hop required.
---

## What is miaw-token?

Miaw Token is a self-hosted aggregator in front of AI provider APIs. Instead of managing per-provider SDKs, keys, and protocol quirks in every app, you run one gateway locally and point your tools at it:

- **OpenAI-compatible clients** use `http://127.0.0.1:3000/v1` as their base URL.
- **Anthropic-compatible clients** use `http://127.0.0.1:3000`.
- **Node.js apps** can skip HTTP entirely and embed `@miaw-token/ai` or `@miaw-token/client`.

It fronts 33 connectors: first-party API keys (OpenAI, Anthropic, QwenCloud, DeepSeek, Grok, Kimi, Hunyuan, MiniMax, MiMo, Mistral, NVIDIA NIM, Gemini, Z.AI PAYG, OpenRouter, Perplexity, Cohere), subscription keys (Z.AI GLM Coding Plan, MiniMax Token Plan, Qoder Forward API), ChatGPT/Codex OAuth subscriptions, eleven free-tier web/client-protocol bridges (ChatGPT, Gemini, Qwen, QwenCloud, Z.AI, DeepSeek, Grok, Kimi, MiMo, MiniMax, Qoder), and a generic OpenAI-compatible endpoint with twelve host presets — see the provider guides in the sidebar.

## Quick start

```bash
npm install
npm run setup            # interactive: gateway key + provider credentials
npm run build
npm test
npm run dev              # gateway on http://127.0.0.1:3000
```

`npm run setup` walks you through every credential ([keys & tokens guide](/keys-and-tokens)); `cp .env.example .env` and manual editing work too.

Then open [the docs you are reading](http://127.0.0.1:3000/docs/) on the running gateway, grab a key from `AGGREGATOR_API_KEYS`, and try a request from the API reference.

## Documentation map

This site covers concepts, setup, and guides. Endpoint and symbol detail lives in the generated references — kept in sync with the running server instead of duplicated here:

| Surface | URL (while the gateway runs) | What it covers |
| --- | --- | --- |
| **Developer guides** (this site) | `http://127.0.0.1:3000/docs/` | What miaw-token is, how to set it up, configure it, and connect clients |
| **REST API reference** | `http://127.0.0.1:3000/docs/api` | Every HTTP endpoint, generated live from the Fastify route schemas — runnable from the built-in Scalar client |
| **OpenAPI document** | `http://127.0.0.1:3000/openapi.json` | The machine-readable spec behind the REST reference |
| **Library reference** | `http://127.0.0.1:3000/docs/lib/` | TypeDoc for `@miaw-token/ai` (generate first with `npm run docs:ai`) |
| **Self-describing schema** | `GET /v1/ai/schema` | Machine-readable description of the unified `/v1/ai` surface with live provider/model lists |

## Packages

| Package | Role |
| --- | --- |
| `@miaw-token/core` | The routing engine: provider adapters, model registry, credential stores, error normalization |
| `@miaw-token/ai` | Simplified unified abstraction (`MiawAI`) — generate/stream on any provider by model string |
| `@miaw-token/server` | Fastify HTTP gateway exposing `/v1` compatibility endpoints and the unified `/v1/ai` API |
| `@miaw-token/client` | Embeddable Node.js client around the same core aggregator |
| `@miaw-token/cli` | Interactive `npm run setup` / `setup:status` credential helper (private) |
| `@miaw-token/playground` | Model comparison chat UI served by the gateway at `/playground` (private) |
