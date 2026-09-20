# Vendored: GLM-Free-API

The Z.AI web-chat bridge powering miaw-token's `zai-web` provider.

- **Upstream:** https://github.com/izaart95-jpg/GLM-Free-API
- **Pinned commit:** `dacaff4` (merge of #42 websearch/advanced-search)
- **License:** MIT (see LICENSE) — Copyright (c) 2026 Lelouch

## Why vendored

The gateway embeds this sidecar as a managed child process (see
`packages/server/src/zai-web-sidecar.ts`), so the engine lives with the
project instead of a sibling checkout. Source only is committed — binaries
(`zai-api`, `token-collector`) and the harvested `tokens.sqlite` are built/
generated locally and gitignored.

## Local prerequisites & build

```bash
npm run sidecar:build    # go build zai-api + token-collector (needs Go)
npm run sidecar:collect  # refill the captcha device-token pool (needs the
                         # Playwright chromium the collector drives)
```

## Refreshing from upstream

```bash
git clone https://github.com/izaart95-jpg/GLM-Free-API /tmp/glm-refresh
# note: upstream ships without go.mod — regenerate as follows if missing:
cd /tmp/glm-refresh && go mod init zai-api && go mod tidy
rsync -a --exclude='.git' --exclude='zai-api' --exclude='token-collector' \
  --exclude='tokens.sqlite*' --exclude='*.log' /tmp/glm-refresh/ <this dir>/
npm run sidecar:build
```

Update the pinned commit above when you do.
