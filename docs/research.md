# Research: AI Endpoint Aggregator With OAuth-Aware Auth

## Finding

The assumption is partly true. Existing gateways already aggregate providers and expose OpenAI-compatible APIs, but upstream OAuth support is usually not the missing magic layer people expect. Most production provider APIs still rely on API keys, cloud identity, or gateway-issued tokens. OAuth is common for authenticating clients to a gateway, MCP service, or platform account, not for routing arbitrary third-party apps through personal ChatGPT or Claude subscription credentials.

## Source-Backed Notes

- OpenAI model APIs use bearer credentials such as API keys or supported short-lived credentials. Chat Completions remains available, but OpenAI recommends Responses for new projects.
- OpenAI Codex supports ChatGPT sign-in and API key auth for Codex workflows. Codex access tokens are specific to Codex local/enterprise flows and should not be treated as a general OpenAI API replacement.
- Anthropic's model API uses `x-api-key` and `anthropic-version`. Anthropic Admin API has admin OAuth use cases, but Claude Code legal guidance says third-party products should use API keys or supported cloud providers and should not offer Claude.ai login or route Free/Pro/Max plan credentials for users.
- Zed supports custom OpenAI-compatible and Anthropic-compatible endpoints with API URL, model IDs, and API keys.
- LiteLLM, Portkey, Vercel AI Gateway, Bifrost, OpenRouter, and similar products already cover parts of provider aggregation. Their OAuth features are generally gateway, platform, MCP, or OIDC-facing rather than universal upstream subscription-token support.

## Implication For This Project

Miaw Token should not position personal OAuth tokens as the main production path. The durable product value is:

- a self-hosted gateway with OpenAI and Anthropic compatibility,
- explicit local credential ownership,
- a library API for embedding,
- gateway-side OAuth/OIDC/JWT support for clients,
- official provider API-key support,
- experimental personal-token interfaces behind feature flags for local research only.

## Recommended MVP

Build the compatibility and routing layer first. Treat OAuth as inbound auth to Miaw Token, not as the default upstream provider auth strategy. Keep experimental personal token adapters typed but disabled, with clear warnings in documentation and configuration.
