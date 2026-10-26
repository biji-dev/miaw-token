import { defineConfig } from 'vitepress';

// The site is served by the gateway itself at /docs/ (static output of
// `npm run docs:site`), so asset URLs must be prefixed with the mount path.
// Nav/sidebar links get the base prepended automatically, so links that must
// stay on the gateway origin use absolute URLs — they only resolve while the
// gateway runs, which is the documented context everywhere else too.
export default defineConfig({
  base: '/docs/',
  // Extensionless URLs (/docs/codex-subscription): the gateway's static
  // mount maps them to the emitted <page>.html files in its not-found
  // handler.
  cleanUrls: true,
  title: 'miaw-token',
  description: 'Local-first OpenAI- and Anthropic-compatible AI endpoint aggregator — developer guides.',

  // Internal design notes stay out of the published site.
  srcExclude: [
    '**/requirements.md',
    '**/research.md',
    '**/PROVIDER-ROADMAP.md',
    '**/ZAI-WEB-CHAT-RESEARCH.md',
    '**/QWENCLOUD-WEB-RESEARCH.md',
    '**/GEMINI-WEB-RESEARCH.md',
    '**/DEEPSEEK-WEB-RESEARCH.md',
    '**/GROK-WEB-RESEARCH.md',
    '**/KIMI-WEB-RESEARCH.md',
    '**/MIMO-WEB-RESEARCH.md',
    '**/MINIMAX-WEB-RESEARCH.md',
    '**/MINIMAX-TOKEN-PLAN-RESEARCH.md'
  ],

  // Files keep their GitHub-friendly names on disk; the site serves them at
  // clean lowercase URLs. Cross links between pages follow the rewrites.
  rewrites: {
    'AI-API.md': 'ai-api.md',
    'THIRD-PARTY-CLIENTS.md': 'clients.md',
    'CLAUDE-OAUTH-GUIDE.md': 'claude-oauth.md',
    'CODEX-SUBSCRIPTION-GUIDE.md': 'codex-subscription.md',
    'OPENAI-CHATGPT-SUBSCRIPTION-GUIDE.md': 'openai-chatgpt-subscription.md',
    'PLAYGROUND-GUIDE.md': 'playground.md',
    'ZAI-API-GUIDE.md': 'zai-api.md',
    'ZAI-SUBSCRIPTION-GUIDE.md': 'zai-subscription.md',
    'ZAI-WEB-GUIDE.md': 'zai-web.md',
    'QWEN-WEB-GUIDE.md': 'qwen-web.md',
    'CHATGPT-WEB-GUIDE.md': 'chatgpt-web.md',
    'GEMINI-WEB-GUIDE.md': 'gemini-web.md',
    'GEMINI-GUIDE.md': 'gemini.md',
    'QWENCLOUD-GUIDE.md': 'qwencloud.md',
    'QWENCLOUD-WEB-GUIDE.md': 'qwencloud-web.md',
    'DEEPSEEK-GUIDE.md': 'deepseek.md',
    'DEEPSEEK-WEB-GUIDE.md': 'deepseek-web.md',
    'MIMO-GUIDE.md': 'mimo.md',
    'MIMO-WEB-GUIDE.md': 'mimo-web.md',
    'OPENROUTER-GUIDE.md': 'openrouter.md',
    'GROK-GUIDE.md': 'grok.md',
    'GROK-WEB-GUIDE.md': 'grok-web.md',
    'KIMI-GUIDE.md': 'kimi.md',
    'KIMI-WEB-GUIDE.md': 'kimi-web.md',
    'QODER-GUIDE.md': 'qoder.md',
    'QODER-WEB-GUIDE.md': 'qoder-web.md',
    'HUNYUAN-GUIDE.md': 'hunyuan.md',
    'MINIMAX-GUIDE.md': 'minimax.md',
    'MINIMAX-WEB-GUIDE.md': 'minimax-web.md',
    'MISTRAL-GUIDE.md': 'mistral.md',
    'COHERE-GUIDE.md': 'cohere.md',
    'PERPLEXITY-GUIDE.md': 'perplexity.md',
    'NIM-GUIDE.md': 'nim.md',
    'OPENAI-COMPATIBLE-GUIDE.md': 'openai-compatible.md'
  },

  head: [['link', { rel: 'icon', type: 'image/svg+xml', href: '/docs/favicon.svg' }]],

  themeConfig: {
    search: {
      provider: 'local'
    },

    nav: [
      { text: 'Guides', link: '/' },
      { text: 'Playground', link: 'http://127.0.0.1:3000/playground' },
      { text: 'API Reference', link: 'http://127.0.0.1:3000/docs/api' },
      { text: 'Library Reference', link: 'http://127.0.0.1:3000/docs/lib/' },
      {
        text: 'Package',
        items: [
          { text: '@miaw-token/ai on npm', link: 'https://www.npmjs.com/package/@miaw-token/ai' },
          { text: 'GitHub', link: 'https://github.com/mdedirudianto/miaw-token' }
        ]
      }
    ],

    sidebar: [
      {
        text: 'Introduction',
        items: [
          { text: 'What is miaw-token?', link: '/' },
          { text: 'Architecture', link: '/architecture' },
          { text: 'Configuration', link: '/configuration' }
        ]
      },
      {
        text: 'Getting Started',
        items: [
          { text: 'Setup & Testing', link: '/setup-and-testing' },
          { text: 'Keys & Tokens', link: '/keys-and-tokens' },
          { text: 'Playground', link: '/playground' },
          { text: 'Third-Party Clients', link: '/clients' }
        ]
      },
      {
        text: 'Unified AI',
        items: [{ text: 'Unified AI API', link: '/ai-api' }]
      },
      {
        text: 'Providers',
        items: [
          { text: 'Claude OAuth', link: '/claude-oauth' },
          { text: 'ChatGPT Subscription', link: '/openai-chatgpt-subscription' },
          { text: 'Codex CLI Subscription', link: '/codex-subscription' },
          { text: 'Z.AI API (PAYG Images)', link: '/zai-api' },
          { text: 'Z.AI GLM Coding Plan', link: '/zai-subscription' },
          { text: 'Z.AI Web Chat Bridge', link: '/zai-web' },
          { text: 'Qwen Web Chat Bridge', link: '/qwen-web' },
          { text: 'ChatGPT Web Bridge', link: '/chatgpt-web' },
          { text: 'Gemini API (Google AI)', link: '/gemini' },
          { text: 'Gemini Web Bridge', link: '/gemini-web' },
          { text: 'QwenCloud API', link: '/qwencloud' },
          { text: 'QwenCloud Web Bridge', link: '/qwencloud-web' },
          { text: 'DeepSeek API', link: '/deepseek' },
          { text: 'DeepSeek Web Bridge', link: '/deepseek-web' },
          { text: 'MiMo API', link: '/mimo' },
          { text: 'MiMo Web Bridge', link: '/mimo-web' },
          { text: 'OpenRouter', link: '/openrouter' },
          { text: 'Grok API (xAI)', link: '/grok' },
          { text: 'Grok Web Bridge', link: '/grok-web' },
          { text: 'Kimi API (Moonshot)', link: '/kimi' },
          { text: 'Kimi Web Bridge', link: '/kimi-web' },
          { text: 'Qoder (Forward API)', link: '/qoder' },
          { text: 'Qoder Client-Protocol Bridge', link: '/qoder-web' },
          { text: 'Hunyuan API (Tencent)', link: '/hunyuan' },
          { text: 'MiniMax API', link: '/minimax' },
          { text: 'MiniMax Agent Web Bridge', link: '/minimax-web' },
          { text: 'Mistral API', link: '/mistral' },
          { text: 'Cohere API', link: '/cohere' },
          { text: 'Perplexity Agent API', link: '/perplexity' },
          { text: 'NVIDIA NIM API', link: '/nim' },
          { text: 'OpenAI-compatible Endpoints', link: '/openai-compatible' }
        ]
      }
    ],

    outline: { level: [2, 3] },

    socialLinks: [{ icon: 'github', link: 'https://github.com/mdedirudianto/miaw-token' }],

    footer: {
      message: 'Local-first by design — subscription credentials are intended for single-user local use.',
      copyright: 'miaw-token'
    }
  }
});
