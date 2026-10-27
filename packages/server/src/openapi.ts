import swagger from '@fastify/swagger';
import apiReference from '@scalar/fastify-api-reference';
import fastifyStatic from '@fastify/static';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';
import { MIW_AI_VERSION } from '@miaw-token/ai';

/**
 * OpenAPI document generation for the gateway.
 *
 * @fastify/swagger derives the document from the route schemas registered in
 * `index.ts`; the shared schemas below are the single source of truth for both
 * runtime validation and the served spec. Two rules keep runtime behavior
 * unchanged when docs are added:
 *
 * 1. Request schemas stay permissive (no `required`, no `oneOf`) so the
 *    aggregator keeps producing its own error envelopes. The stricter
 *    `required`/`oneOf` facts are documentation-only and get merged in by
 *    `decorateOpenApiSpec` after generation.
 * 2. Response schemas are attached only to routes with a single stable JSON
 *    shape. Routes that can return `text/event-stream` get their responses
 *    documented exclusively in the decoration step, because Fastify response
 *    schemas also drive serialization.
 */

interface SharedSchema {
  $id: string;
  description?: string;
  [key: string]: unknown;
}

// Tool-payload fragments shared by the component schemas below. They are plain
// locals spread into place (not registered under $ids) so the served component
// namespace stays exactly the schema list in `sharedSchemas`. Like the request
// schemas they feed, they stay permissive: no `required`, so tool fields pass
// validation and reach the aggregator instead of a Fastify 400.
const openAiToolCallItemSchema = {
  type: 'object',
  description: 'Assistant tool call: a function name plus its JSON-encoded arguments string.',
  properties: {
    type: { type: 'string', enum: ['function'] },
    id: { type: 'string' },
    function: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        arguments: { type: 'string', description: 'Function arguments as a JSON-encoded string.' }
      }
    }
  }
};

const openAiFunctionToolItemSchema = {
  type: 'object',
  description: 'Function tool definition.',
  properties: {
    type: { type: 'string', enum: ['function'] },
    function: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        description: { type: 'string' },
        parameters: { type: 'object', description: 'JSON Schema describing the function arguments.' }
      }
    }
  }
};

const openAiToolChoiceSchema = {
  anyOf: [
    { type: 'string', enum: ['auto', 'none', 'required'] },
    {
      type: 'object',
      description: 'Force a specific function call.',
      properties: {
        type: { type: 'string', enum: ['function'] },
        function: {
          type: 'object',
          properties: { name: { type: 'string' } }
        }
      }
    }
  ],
  description: '`auto`, `none`, `required`, or a specific function to force.'
};

// Anthropic content blocks. `required` mirrors the system text-block pattern
// above — it is what makes the anyOf variants discriminate; anything beyond
// the listed properties still passes (no additionalProperties constraint).
const anthropicTextBlockItemSchema = {
  type: 'object',
  required: ['type', 'text'],
  properties: {
    type: { type: 'string', enum: ['text'] },
    text: { type: 'string' }
  }
};

const anthropicContentBlockItemSchema = {
  anyOf: [
    anthropicTextBlockItemSchema,
    {
      type: 'object',
      required: ['type', 'id', 'name', 'input'],
      properties: {
        type: { type: 'string', enum: ['tool_use'] },
        id: { type: 'string' },
        name: { type: 'string' },
        input: { type: 'object' }
      }
    },
    {
      type: 'object',
      required: ['type', 'tool_use_id', 'content'],
      properties: {
        type: { type: 'string', enum: ['tool_result'] },
        tool_use_id: { type: 'string' },
        content: {
          // Array branch first: with Fastify's default ajv `coerceTypes: 'array'`,
          // an anyOf that lists the string branch before an array branch rejects
          // array values outright (see the message-content note below).
          anyOf: [{ type: 'array', items: anthropicTextBlockItemSchema }, { type: 'string' }],
          description: 'Tool output as plain text or an array of text blocks.'
        },
        is_error: { type: 'boolean' }
      }
    },
    // Loose audio branch (audio roadmap Part C): admits an audio-shaped block
    // so the aggregator's NAMED honest-400 fires ("send audio parts on
    // /v1/chat/completions") instead of ajv's generic anyOf rejection. No
    // Anthropic audio block is served v1 — this branch exists for error
    // quality only.
    {
      type: 'object',
      required: ['type'],
      properties: {
        type: { type: 'string', enum: ['audio'] }
      }
    }
  ]
};

const anthropicToolDefItemSchema = {
  type: 'object',
  description: 'Tool definition with the JSON Schema of its input.',
  properties: {
    name: { type: 'string' },
    description: { type: 'string' },
    input_schema: { type: 'object', description: 'JSON Schema describing the tool input.' }
  }
};

// Chat content parts (audio roadmap Part C): text parts plus the three
// client audio shapes the boundary normalizes (input_audio b64, input_audio
// data-URL-in-data, audio_url data-URL). Loose on purpose — deep validation
// (format enum, mime agreement, base64) is the boundary normalizer's job in
// core; this schema only admits the shapes so OUR named 400s fire.
const chatContentPartItemSchema = {
  anyOf: [
    {
      type: 'object',
      required: ['type', 'text'],
      properties: {
        type: { type: 'string', enum: ['text'] },
        text: { type: 'string' }
      }
    },
    {
      type: 'object',
      required: ['type', 'input_audio'],
      properties: {
        type: { type: 'string', enum: ['input_audio'] },
        input_audio: {
          type: 'object',
          required: ['data'],
          properties: {
            data: {
              type: 'string',
              description: 'Base64 audio, or a data:audio/wav|mpeg;base64,… data-URL (normalized on intake).'
            },
            // No enum here on purpose: out-of-enum formats must reach the
            // boundary normalizer so ITS named error fires ("wav or mp3, no
            // transcoding") instead of ajv's generic one.
            format: { type: 'string', description: '"wav" or "mp3" (validated at the boundary).' }
          }
        }
      }
    },
    {
      type: 'object',
      required: ['type', 'audio_url'],
      properties: {
        type: { type: 'string', enum: ['audio_url'] },
        audio_url: {
          type: 'object',
          required: ['url'],
          properties: {
            url: {
              type: 'string',
              description: 'data:audio/wav|mpeg;base64,… data-URL (http(s) URLs are rejected — no server-side fetching).'
            }
          }
        }
      }
    },
    // Catch-all (any string "type"): every other part shape — image_url
    // (PC-3 pins its named scope error), unknown types — reaches the
    // boundary normalizer, whose named error carries the specifics; ajv's
    // generic anyOf rejection is reserved for non-parts (no string "type").
    {
      type: 'object',
      required: ['type'],
      properties: {
        type: { type: 'string' }
      }
    }
  ]
};

const chatMessageSchema: SharedSchema = {
  $id: 'ChatMessage',
  type: 'object',
  required: ['role', 'content'],
  properties: {
    role: { type: 'string' },
    content: {
      // Array branch FIRST: with Fastify's default ajv coerceTypes: 'array',
      // an anyOf listing the string branch before an array branch rejects
      // array values outright (the tool_result content note above).
      anyOf: [
        { type: 'array', items: chatContentPartItemSchema },
        { type: 'string' },
        { type: 'null' }
      ],
      description:
        'Message text, or content parts for the audio-input lane (audio roadmap Part C): text parts plus ' +
        'input_audio / audio_url audio parts (wav|mp3 base64; data-URL forms normalized on intake). Plain strings ' +
        'keep working everywhere; audio parts route only to audio-input connectors (openai, openrouter, mistral).'
    },
    tool_calls: {
      type: 'array',
      items: openAiToolCallItemSchema,
      description: 'Tool calls requested by the assistant.'
    },
    tool_call_id: {
      type: 'string',
      description: 'Tool-call id this message answers (role "tool").'
    }
  }
};

const openAiChatCompletionRequestSchema: SharedSchema = {
  $id: 'OpenAIChatCompletionRequest',
  type: 'object',
  description: 'OpenAI-compatible chat completion request.',
  properties: {
    model: { type: 'string', description: 'Model id or alias, e.g. "openai/gpt-5.5" or "coding-fast".' },
    messages: { type: 'array', items: { $ref: 'ChatMessage#' } },
    temperature: { type: 'number' },
    max_tokens: { type: 'integer', minimum: 1 },
    reasoning_effort: {
      type: 'string',
      enum: ['minimal', 'low', 'medium', 'high', 'max'],
      description: 'Reasoning-effort hint; providers map it to their native knob (e.g. deepseek effort, kimi efforts, nim thinking).'
    },
    service_tier: {
      type: 'string',
      description: 'Per-request processing tier (e.g. "priority" on MiniMax at 1.5x price, "flex" on OpenAI). Forwarded verbatim by minimax, minimax-token-plan, and openai; ignored elsewhere. MiniMax serves unknown values as "standard" (no error).'
    },
    provider_options: {
      type: 'object',
      description: 'Per-request provider extension object. openrouter: shallow-merged into the upstream `provider` routing object — the gateway\'s `data_collection: "deny"` always wins. openai-compatible: shallow top-level body merge — model, messages, tools, tool_choice, stream, max_tokens and stream_options can never be overridden. Other providers ignore it.'
    },
    tools: {
      type: 'array',
      items: openAiFunctionToolItemSchema,
      description: 'Function tools the model may call.'
    },
    tool_choice: openAiToolChoiceSchema,
    stream: { type: 'boolean', description: 'When true, respond with an SSE stream of chat.completion.chunk events.' }
  }
};

const openAiChatCompletionResponseSchema: SharedSchema = {
  $id: 'OpenAIChatCompletionResponse',
  type: 'object',
  required: ['id', 'object', 'created', 'model', 'choices'],
  properties: {
    id: { type: 'string' },
    object: { type: 'string', enum: ['chat.completion'] },
    created: { type: 'integer', description: 'Unix timestamp in seconds.' },
    model: { type: 'string' },
    choices: {
      type: 'array',
      items: {
        type: 'object',
        required: ['index', 'message', 'finish_reason'],
        properties: {
          index: { type: 'integer' },
          message: {
            type: 'object',
            required: ['role', 'content'],
            properties: {
              role: { type: 'string', enum: ['assistant'] },
              content: { type: 'string' },
              tool_calls: {
                type: 'array',
                items: openAiToolCallItemSchema,
                description: 'Tool calls requested by the assistant (present when finish_reason is "tool_calls").'
              }
            }
          },
          finish_reason: { type: ['string', 'null'], enum: ['stop', 'length', 'tool_calls', null] }
        }
      }
    },
    usage: {
      type: 'object',
      properties: {
        prompt_tokens: { type: 'integer' },
        completion_tokens: { type: 'integer' },
        prompt_tokens_details: {
          type: 'object',
          description: 'Token detail block; audio-input requests meter audio_tokens here (Part C, PC-10).',
          properties: { audio_tokens: { type: 'integer' } }
        }
      }
    }
  }
};

const openAiModelObjectSchema: SharedSchema = {
  $id: 'OpenAIModelObject',
  type: 'object',
  required: ['id', 'object', 'created', 'owned_by'],
  properties: {
    id: { type: 'string' },
    object: { type: 'string', enum: ['model'] },
    created: { type: 'integer' },
    owned_by: { type: 'string', description: 'Provider that serves the model.' }
  }
};

const openAiModelListSchema: SharedSchema = {
  $id: 'OpenAIModelList',
  type: 'object',
  required: ['object', 'data'],
  properties: {
    object: { type: 'string', enum: ['list'] },
    data: { type: 'array', items: { $ref: 'OpenAIModelObject#' } }
  }
};

// Responses input items. The message variant's `type` stays optional — plain
// `{role, content}` items are messages too; `required` is what discriminates
// the anyOf variants (same pattern as the Anthropic content blocks above).
const responsesInputItemSchema: SharedSchema = {
  $id: 'ResponsesInputItem',
  anyOf: [
    {
      type: 'object',
      required: ['role', 'content'],
      properties: {
        type: { const: 'message' },
        role: { type: 'string' },
        content: { type: 'string' }
      }
    },
    {
      type: 'object',
      required: ['type', 'call_id', 'name', 'arguments'],
      properties: {
        type: { const: 'function_call' },
        call_id: { type: 'string' },
        name: { type: 'string' },
        arguments: { type: 'string' }
      }
    },
    {
      type: 'object',
      required: ['type', 'call_id', 'output'],
      properties: {
        type: { const: 'function_call_output' },
        call_id: { type: 'string' },
        output: { type: 'string' }
      }
    }
  ]
};

const responsesToolDefSchema: SharedSchema = {
  $id: 'ResponsesToolDef',
  type: 'object',
  description: 'Flat Responses function tool definition (NOT the nested chat shape).',
  required: ['type', 'name'],
  properties: {
    type: { const: 'function' },
    name: { type: 'string' },
    description: { type: 'string' },
    parameters: { type: 'object' },
    strict: { type: 'boolean' }
  }
};

const openAiResponseRequestSchema: SharedSchema = {
  $id: 'OpenAIResponseRequest',
  type: 'object',
  description: 'OpenAI-compatible Responses API request. Served natively or emulated through chat completions.',
  properties: {
    model: { type: 'string' },
    input: {
      // Array branch FIRST: Fastify's ajv runs coerceTypes, and with the
      // string branch listed first a SINGLE-ELEMENT input array is coerced
      // toward the scalar branch and rejected outright (the message-content
      // note above — same coercion family, pinned live while wiring the
      // Part C audio-parts test battery).
      anyOf: [
        {
          type: 'array',
          items: { anyOf: [{ $ref: 'ChatMessage#' }, { $ref: 'ResponsesInputItem#' }] }
        },
        { type: 'string' }
      ],
      description:
        'Prompt text, conversation messages, or Responses function-call items (function_call and function_call_output).'
    },
    stream: { type: 'boolean' },
    max_output_tokens: { type: 'integer', minimum: 1 },
    tools: { type: 'array', items: { $ref: 'ResponsesToolDef#' } },
    tool_choice: {},
    reasoning: {
      type: 'object',
      properties: {
        effort: { type: 'string', enum: ['minimal', 'low', 'medium', 'high', 'max'] }
      }
    }
  }
};

const responsesOutputItemSchema: SharedSchema = {
  $id: 'ResponsesOutputItem',
  anyOf: [
    {
      type: 'object',
      required: ['type', 'role', 'content'],
      properties: {
        type: { const: 'message' },
        role: { const: 'assistant' },
        content: { type: 'string' }
      }
    },
    {
      type: 'object',
      required: ['type', 'call_id', 'name', 'arguments'],
      properties: {
        type: { const: 'function_call' },
        call_id: { type: 'string' },
        name: { type: 'string' },
        arguments: { type: 'string' }
      }
    }
  ]
};

const openAiResponseObjectSchema: SharedSchema = {
  $id: 'OpenAIResponseObject',
  type: 'object',
  required: ['id', 'object', 'created_at', 'model', 'output_text', 'status'],
  properties: {
    id: { type: 'string' },
    object: { type: 'string', enum: ['response'] },
    created_at: { type: 'integer' },
    model: { type: 'string' },
    output_text: { type: 'string' },
    status: { type: 'string', enum: ['completed'] },
    output: { type: 'array', items: { $ref: 'ResponsesOutputItem#' } },
    usage: {
      type: 'object',
      properties: {
        input_tokens: { type: 'integer' },
        output_tokens: { type: 'integer' }
      }
    }
  }
};

const openAiImageGenerationRequestSchema: SharedSchema = {
  $id: 'OpenAIImageGenerationRequest',
  type: 'object',
  properties: {
    model: { type: 'string', default: 'openai/gpt-image-1-mini' },
    prompt: { type: 'string' },
    n: { type: 'integer', minimum: 1 },
    size: { type: 'string', description: 'e.g. "1024x1024".' },
    quality: { type: 'string' },
    response_format: { type: 'string' },
    output_format: { type: 'string' }
  }
};

const openAiImageEditRequestSchema: SharedSchema = {
  $id: 'OpenAIImageEditRequest',
  type: 'object',
  description: 'Image edit request; `image` (and optional `mask`) are base64-encoded images.',
  properties: {
    model: { type: 'string' },
    prompt: { type: 'string' },
    image: {
      anyOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }],
      description: 'Base64 image, or an array of base64 images.'
    },
    mask: { type: 'string', description: 'Optional base64 mask; transparent areas are edited.' },
    n: { type: 'integer', minimum: 1 },
    size: { type: 'string' },
    quality: { type: 'string' },
    response_format: { type: 'string' },
    output_format: { type: 'string' }
  }
};

const openAiImagesResponseSchema: SharedSchema = {
  $id: 'OpenAIImagesResponse',
  type: 'object',
  required: ['created', 'data'],
  properties: {
    created: { type: 'integer' },
    data: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          url: { type: 'string' },
          b64_json: { type: 'string' },
          revised_prompt: { type: 'string' }
        }
      }
    }
  }
};

const openAiSpeechRequestSchema: SharedSchema = {
  $id: 'OpenAISpeechRequest',
  type: 'object',
  properties: {
    model: { type: 'string', default: 'openai/gpt-4o-mini-tts' },
    input: { type: 'string', description: 'Text to synthesize (≤4096 chars on openai).' },
    voice: {
      type: 'string',
      default: 'alloy',
      description: 'OpenAI voices: alloy, ash, ballad, coral, echo, fable, onyx, nova, sage, shimmer, verse, marin, cedar.'
    },
    response_format: {
      type: 'string',
      enum: ['mp3', 'opus', 'aac', 'flac', 'wav', 'pcm'],
      default: 'mp3'
    },
    speed: { type: 'number', minimum: 0.25, maximum: 4.0 },
    instructions: {
      type: 'string',
      description: 'Voice steering; openai accepts this only on gpt-4o-mini-tts (honest 400 elsewhere).'
    }
  }
};

/**
 * Transcription envelope. Documented for /v1/audio/transcriptions responses;
 * deliberately NOT wired as a runtime response serializer — verbose_json's
 * segment/word objects are passthrough by design (audio-roadmap decision #4)
 * and Fastify response schemas strip unknown properties.
 */
const openAiTranscriptionResponseSchema: SharedSchema = {
  $id: 'OpenAITranscriptionResponse',
  type: 'object',
  required: ['text'],
  properties: {
    text: { type: 'string', description: 'Transcribed text (or the formatted srt/vtt document).' },
    duration: { type: 'number' },
    language: { type: 'string' },
    segments: { type: 'array', items: { type: 'object' } },
    words: { type: 'array', items: { type: 'object' } },
    usage: { type: 'object' }
  }
};

const anthropicMessageRequestSchema: SharedSchema = {
  $id: 'AnthropicMessageRequest',
  type: 'object',
  description: 'Anthropic-compatible Messages API request.',
  properties: {
    model: { type: 'string', description: 'Model id or alias, e.g. "anthropic/claude-sonnet-4-6".' },
    max_tokens: { type: 'integer', minimum: 1 },
    messages: {
      type: 'array',
      items: {
        type: 'object',
        required: ['role', 'content'],
        properties: {
          role: { type: 'string' },
          content: {
            // The array branch must stay FIRST: Fastify's default ajv config
            // sets `coerceTypes: 'array'`, and with the string branch listed
            // first, anyOf rejects array values outright ("must be string /
            // must be array" 400s). Array-first keeps block-array bodies
            // passing validation, which is load-bearing for tool_use /
            // tool_result message content.
            anyOf: [
              {
                type: 'array',
                items: anthropicContentBlockItemSchema,
                description: 'text / tool_use / tool_result blocks.'
              },
              { type: 'string' }
            ],
            description: 'Plain text or an array of text, tool_use, and tool_result blocks.'
          }
        }
      }
    },
    tools: {
      type: 'array',
      items: anthropicToolDefItemSchema,
      description: 'Tool definitions the model may call.'
    },
    tool_choice: {
      type: 'object',
      description: 'How the model should use the provided tools.',
      properties: {
        type: { type: 'string', enum: ['auto', 'any', 'tool'] },
        name: { type: 'string', description: 'Tool to force; required when type is "tool".' },
        disable_parallel_tool_use: { type: 'boolean' }
      }
    },
    system: {
      anyOf: [
        { type: 'string' },
        {
          type: 'array',
          items: {
            type: 'object',
            required: ['type', 'text'],
            properties: {
              type: { type: 'string', enum: ['text'] },
              text: { type: 'string' },
              cache_control: {
                type: 'object',
                properties: {
                  type: { type: 'string', enum: ['ephemeral'] },
                  ttl: { type: 'string' }
                }
              }
            }
          }
        }
      ],
      description: 'System prompt as plain text or as an array of text blocks.'
    },
    stream: { type: 'boolean', description: 'When true, respond with an SSE stream of named Anthropic events.' },
    thinking: {
      anyOf: [
        {
          type: 'object',
          required: ['type'],
          properties: {
            type: { type: 'string', enum: ['adaptive'] }
          },
          description: 'Adaptive thinking (the only live dialect, 2026-10-25+: enabled+budget_tokens retired).'
        },
        {
          type: 'object',
          required: ['type', 'budget_tokens'],
          properties: {
            type: { type: 'string', enum: ['enabled'] },
            budget_tokens: { type: 'integer', minimum: 1024, description: 'Legacy dialect; rejected by current models.' }
          }
        }
      ],
      description: 'Extended thinking control, passed through to Anthropic-protocol providers.'
    },
    output_config: {
      type: 'object',
      required: ['effort'],
      properties: {
        effort: { type: 'string', enum: ['low', 'medium', 'high', 'max'] }
      },
      description: 'Effort knob accompanying adaptive thinking.'
    }
  }
};

const anthropicMessageResponseSchema: SharedSchema = {
  $id: 'AnthropicMessageResponse',
  type: 'object',
  required: ['id', 'type', 'role', 'model', 'content', 'stop_reason', 'stop_sequence', 'usage'],
  properties: {
    id: { type: 'string' },
    type: { type: 'string', enum: ['message'] },
    role: { type: 'string', enum: ['assistant'] },
    model: { type: 'string' },
    content: {
      type: 'array',
      items: {
        anyOf: [
          anthropicTextBlockItemSchema,
          {
            type: 'object',
            required: ['type', 'id', 'name', 'input'],
            description: 'A tool the assistant wants to call.',
            properties: {
              type: { type: 'string', enum: ['tool_use'] },
              id: { type: 'string' },
              name: { type: 'string' },
              input: { type: 'object' }
            }
          }
        ]
      }
    },
    stop_reason: { type: ['string', 'null'], enum: ['end_turn', 'max_tokens', 'stop_sequence', 'tool_use', null] },
    stop_sequence: { type: ['string', 'null'] },
    usage: {
      type: 'object',
      required: ['input_tokens', 'output_tokens'],
      properties: {
        input_tokens: { type: 'integer' },
        output_tokens: { type: 'integer' }
      }
    }
  }
};

const aiGenerateRequestSchema: SharedSchema = {
  $id: 'AiGenerateRequest',
  type: 'object',
  description: 'Unified generation request: any model id or alias works, routing follows the provider.',
  properties: {
    model: { type: 'string', description: 'Model id or alias, e.g. "zai/glm-5.3" or "coding-fast".' },
    provider: { type: 'string', description: 'Optional provider id; must match the model\'s provider when given.' },
    prompt: { type: 'string', description: 'Single-turn prompt. Exactly one of prompt or messages is required.' },
    messages: { type: 'array', items: { $ref: 'ChatMessage#' }, description: 'Multi-turn conversation.' },
    system: { type: 'string' },
    temperature: { type: 'number' },
    maxTokens: { type: 'integer', minimum: 1 },
    reasoningEffort: {
      type: 'string',
      enum: ['minimal', 'low', 'medium', 'high', 'max'],
      description: 'Reasoning-effort hint; providers map it to their native knob (e.g. deepseek effort, kimi efforts, nim thinking).'
    },
    stream: { type: 'boolean', description: 'When true, respond with a unified SSE stream (delta/done events).' }
  }
};

const aiGenerateResultSchema: SharedSchema = {
  $id: 'AiGenerateResult',
  type: 'object',
  required: ['id', 'object', 'created', 'model', 'provider', 'content', 'finishReason'],
  properties: {
    id: { type: 'string' },
    object: { type: 'string', enum: ['ai.generation'] },
    created: { type: 'integer', description: 'Unix timestamp in seconds.' },
    model: { type: 'string', description: 'Resolved model id.' },
    provider: { type: 'string', description: 'Provider that served the request.' },
    content: { type: 'string' },
    usage: {
      type: 'object',
      properties: {
        inputTokens: { type: 'integer' },
        outputTokens: { type: 'integer' }
      }
    },
    finishReason: { type: ['string', 'null'], enum: ['stop', 'length', 'tool_calls', null] }
  }
};

const modelInfoSchema: SharedSchema = {
  $id: 'ModelInfo',
  type: 'object',
  required: ['id', 'provider', 'providerModel', 'aliases'],
  properties: {
    id: { type: 'string' },
    provider: { type: 'string' },
    providerModel: { type: 'string', description: 'Upstream model name at the provider.' },
    displayName: { type: 'string' },
    aliases: { type: 'array', items: { type: 'string' } },
    kind: { type: 'string', enum: ['chat', 'image', 'audio'], description: 'Chat vs image/audio — present on curated statics only.' }
  }
};

const providerInfoSchema: SharedSchema = {
  $id: 'ProviderInfo',
  type: 'object',
  required: ['id', 'displayName', 'description', 'kind', 'enabled', 'auth', 'capabilities', 'credentialConfigured', 'models'],
  properties: {
    id: { type: 'string' },
    displayName: { type: 'string' },
    description: { type: 'string' },
    summary: { type: 'string', description: 'One config-relevant line for compact UI surfaces.' },
    kind: { type: 'string', enum: ['api', 'subscription', 'web', 'compat'] },
    enabled: { type: 'boolean' },
    enabledOverridden: { type: 'boolean' },
    enableEnvVar: { type: 'string' },
    auth: {
      type: 'object',
      required: ['methods', 'preferred'],
      properties: {
        methods: { type: 'array', items: { type: 'string', enum: ['oauth', 'api-key', 'external'] } },
        preferred: { type: 'string', enum: ['oauth', 'api-key', 'external'] },
        envVars: { type: 'array', items: { type: 'string' } },
        oauth: {
          type: 'object',
          properties: {
            flow: { type: 'string', enum: ['authorization-code-pkce', 'external'] },
            note: { type: 'string' }
          }
        }
      }
    },
    capabilities: {
      type: 'array',
      items: {
        type: 'string',
        enum: [
          'chat',
          'stream',
          'messages',
          'responses',
          'image-generation',
          'image-edit',
          'speech-generation',
          'speech-transcription'
        ]
      }
    },
    credentialConfigured: { type: 'boolean' },
    models: { type: 'array', items: { $ref: 'ModelInfo#' } }
  }
};

const credentialInfoSchema: SharedSchema = {
  $id: 'CredentialInfo',
  type: 'object',
  required: ['provider', 'configured'],
  properties: {
    provider: { type: 'string' },
    configured: { type: 'boolean' },
    type: { type: 'string', enum: ['api-key', 'oauth', 'experimental-personal-token'] },
    hint: { type: 'string', description: 'Masked hint such as "***last4". Never the full value.' },
    source: { type: 'string', enum: ['lib', 'api', 'env'] }
  }
};

const credentialsPersistenceSchema: SharedSchema = {
  $id: 'CredentialsPersistence',
  type: 'object',
  required: ['persistent'],
  properties: {
    persistent: {
      type: 'boolean',
      description:
        'True when API-set credentials survive restarts (encrypted SQLite behind MIAW_CREDENTIALS_DB_PASSPHRASE); false means memory-only.'
    },
    databasePath: { type: 'string', description: 'Where the encrypted credential store lives.' }
  }
};

const credentialSetRequestSchema: SharedSchema = {
  $id: 'CredentialSetRequest',
  type: 'object',
  description: 'Runtime credential. Persisted encrypted when MIAW_CREDENTIALS_DB_PASSPHRASE is configured, memory-only otherwise.',
  properties: {
    type: { type: 'string' },
    value: { type: 'string' },
    metadata: {
      type: 'object',
      description: 'Optional credential metadata (e.g. accountId for OAuth credentials).',
      properties: {
        accountId: { type: 'string' },
        email: { type: 'string' }
      }
    }
  }
};

const loginResponseSchema: SharedSchema = {
  $id: 'LoginResponse',
  type: 'object',
  required: ['loginUrl', 'redirectUri'],
  properties: {
    loginUrl: { type: 'string', description: 'Open this URL in a browser to sign in.' },
    redirectUri: { type: 'string', description: 'The OAuth redirect target that completes the login.' }
  }
};

const openAiErrorSchema: SharedSchema = {
  $id: 'OpenAIError',
  type: 'object',
  description: 'Error envelope used on OpenAI-compatible and unified routes.',
  required: ['error'],
  properties: {
    error: {
      type: 'object',
      required: ['message', 'type', 'code'],
      properties: {
        message: { type: 'string' },
        type: { type: 'string' },
        code: { type: 'string' }
      }
    }
  }
};

const anthropicErrorSchema: SharedSchema = {
  $id: 'AnthropicError',
  type: 'object',
  description: 'Error envelope used on Anthropic-compatible routes.',
  required: ['type', 'error'],
  properties: {
    type: { type: 'string', enum: ['error'] },
    error: {
      type: 'object',
      required: ['type', 'message'],
      properties: {
        type: { type: 'string' },
        message: { type: 'string' }
      }
    }
  }
};

const sharedSchemas: SharedSchema[] = [
  chatMessageSchema,
  openAiChatCompletionRequestSchema,
  openAiChatCompletionResponseSchema,
  openAiModelObjectSchema,
  openAiModelListSchema,
  responsesInputItemSchema,
  responsesToolDefSchema,
  openAiResponseRequestSchema,
  responsesOutputItemSchema,
  openAiResponseObjectSchema,
  openAiImageGenerationRequestSchema,
  openAiImageEditRequestSchema,
  openAiImagesResponseSchema,
  openAiSpeechRequestSchema,
  openAiTranscriptionResponseSchema,
  anthropicMessageRequestSchema,
  anthropicMessageResponseSchema,
  aiGenerateRequestSchema,
  aiGenerateResultSchema,
  modelInfoSchema,
  providerInfoSchema,
  credentialInfoSchema,
  credentialsPersistenceSchema,
  credentialSetRequestSchema,
  loginResponseSchema,
  openAiErrorSchema,
  anthropicErrorSchema
];

export const TAGS = ['System', 'OpenAI-compatible', 'Anthropic-compatible', 'Unified AI', 'Credentials & OAuth'] as const;

/**
 * Registers @fastify/swagger and the shared component schemas. Must run before
 * route definitions inside the same plugin scope (see `buildServer`).
 */
export async function registerOpenApi(app: FastifyInstance): Promise<void> {
  for (const schema of sharedSchemas) {
    app.addSchema(schema as never);
  }

  await app.register(swagger, {
    // Name shared component schemas after their $id instead of the default
    // def-N keys, so the served document (and the decoration pass below) can
    // reference schemas by name.
    refResolver: {
      buildLocalReference: (json: { $id?: string }, _baseUri: unknown, _fragment: unknown, i: number): string =>
        json.$id ?? `def-${i}`
    },
    openapi: {
      info: {
        title: 'miaw-token gateway API',
        version: MIW_AI_VERSION,
        description:
          'Local-first AI endpoint aggregator.\n\n' +
          'Pick any surface: the unified `/v1/ai` endpoints, or the drop-in OpenAI- and ' +
          'Anthropic-compatible routes for existing clients. A machine-readable self-description ' +
          'is also available at `GET /v1/ai/schema`.\n\n' +
          '**Auth:** most endpoints require a gateway key via `Authorization: Bearer <key>` or the ' +
          '`x-api-key` header. With no `AGGREGATOR_API_KEYS` configured the gateway allows all requests.\n\n' +
          '**Docs:** developer guides are served at [/docs](/docs) — generate them first with ' +
          '`npm run docs:site` if they are missing. The `@miaw-token/ai` TypeScript API reference ' +
          '(`MiawAI`) lives at [/docs/lib](/docs/lib), generated with `npm run docs:ai`.'
      },
      tags: [
        { name: 'System', description: 'Health and infrastructure endpoints.' },
        { name: 'OpenAI-compatible', description: 'Drop-in OpenAI API routes for existing clients.' },
        { name: 'Anthropic-compatible', description: 'Drop-in Anthropic Messages API routes for existing clients.' },
        { name: 'Unified AI', description: 'Provider-agnostic surface of the @miaw-token/ai library.' },
        {
          name: 'Credentials & OAuth',
          description: 'Runtime credential management and OAuth browser sign-in flows.'
        }
      ],
      components: {
        securitySchemes: {
          GatewayBearerAuth: {
            type: 'http',
            scheme: 'bearer',
            description: 'Gateway key sent as "Authorization: Bearer <gateway-key>".'
          },
          GatewayApiKeyAuth: {
            type: 'apiKey',
            in: 'header',
            name: 'x-api-key',
            description: 'Gateway key sent as the "x-api-key" header.'
          }
        }
      }
    }
  });
}

type SpecObject = Record<string, unknown>;
type Operation = SpecObject;

function ref(name: string): SpecObject {
  return { $ref: `#/components/schemas/${name}` };
}

function jsonResponse(schemaName: string, description: string): SpecObject {
  return {
    description,
    content: { 'application/json': { schema: ref(schemaName) } }
  };
}

function sseResponse(example: string, description: string): SpecObject {
  return {
    description,
    content: {
      'text/event-stream': {
        schema: { type: 'string' },
        example
      }
    }
  };
}

function dualResponse(schemaName: string, sseExample: string, description: string, sseDescription: string): SpecObject {
  return {
    description,
    content: {
      'application/json': { schema: ref(schemaName) },
      'text/event-stream': {
        schema: { type: 'string' },
        example: sseExample
      }
    },
    ...(sseDescription ? { 'x-sse-description': sseDescription } : {})
  };
}

const openAiSseExample =
  'data: {"id":"chatcmpl-123","object":"chat.completion.chunk","created":1757 …,"model":"openai/gpt-5.5","choices":[{"index":0,"delta":{"role":"assistant"},"finish_reason":null}]}\n\n' +
  'data: {"id":"chatcmpl-123","object":"chat.completion.chunk","created":1757 …,"model":"openai/gpt-5.5","choices":[{"index":0,"delta":{"content":"Hello"},"finish_reason":null}]}\n\n' +
  'data: [DONE]\n\n';

const anthropicSseExample =
  'event: message_start\ndata: {"type":"message_start","message":{…}}\n\n' +
  'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Hello"}}\n\n' +
  'event: message_stop\ndata: {"type":"message_stop"}\n\n';

const responsesSseExample =
  'event: response.created\ndata: {"type":"response.created","response":{…,"status":"in_progress"}}\n\n' +
  'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"Hello"}\n\n' +
  'event: response.completed\ndata: {"type":"response.completed","response":{…,"status":"completed"}}\n\n';

const unifiedSseExample =
  'data: {"type":"delta","text":"Hel"}\n\n' +
  'data: {"type":"delta","text":"lo!"}\n\n' +
  'data: {"type":"done","usage":{"inputTokens":12,"outputTokens":3},"finishReason":"stop"}\n\n' +
  'data: [DONE]\n\n';

/**
 * Documentation-only constraints merged into request component schemas after
 * generation. The runtime schemas stay permissive so the aggregator keeps
 * producing its own error envelopes (see the module docstring).
 */
const componentDecorations: Record<string, SpecObject> = {
  ChatMessage: {
    properties: { role: { enum: ['system', 'user', 'assistant', 'tool'] } }
  },
  OpenAIChatCompletionRequest: {
    required: ['model', 'messages']
  },
  OpenAIResponseRequest: {
    required: ['model', 'input']
  },
  OpenAIImageGenerationRequest: {
    required: ['prompt'],
    properties: { response_format: { enum: ['url', 'b64_json'] } }
  },
  OpenAIImageEditRequest: {
    required: ['prompt', 'image'],
    properties: { response_format: { enum: ['url', 'b64_json'] } }
  },
  OpenAISpeechRequest: {
    required: ['input'],
    properties: { response_format: { enum: ['mp3', 'opus', 'aac', 'flac', 'wav', 'pcm'] } }
  },
  AnthropicMessageRequest: {
    required: ['model', 'max_tokens', 'messages'],
    properties: {
      messages: { items: { properties: { role: { enum: ['user', 'assistant'] } } } }
    }
  },
  AiGenerateRequest: {
    required: ['model'],
    oneOf: [{ required: ['prompt'] }, { required: ['messages'] }]
  },
  CredentialSetRequest: {
    required: ['type', 'value'],
    properties: {
      type: { enum: ['api-key', 'oauth'] },
      value: { minLength: 1 }
    }
  }
};

interface OperationDoc {
  security?: SpecObject[];
  responses?: Record<string, SpecObject>;
  requestExample?: SpecObject;
  /** Documentation-only requestBody for routes whose runtime body is NOT JSON-schema-validated (multipart). */
  requestBody?: SpecObject;
}

const PUBLIC_OPERATIONS = new Set(['GET /healthz', 'GET /v1/ai/auth/callback']);

const generationErrors = (anthropic: boolean): Record<string, SpecObject> => ({
  ...(anthropic
    ? {
        401: {
          description: 'Missing or invalid gateway API key.',
          content: { 'application/json': { schema: ref('AnthropicError') } }
        }
      }
    : {
        401: {
          description: 'Missing or invalid gateway API key.',
          content: { 'application/json': { schema: ref('OpenAIError') } }
        }
      }),
  ...(anthropic
    ? {}
    : {
        400: {
          description: 'Invalid request body.',
          content: { 'application/json': { schema: ref('OpenAIError') } }
        }
      }),
  ...(anthropic
    ? {}
    : {
        404: {
          description: 'Model not found.',
          content: { 'application/json': { schema: ref('OpenAIError') } }
        },
        503: {
          description: 'Provider unavailable.',
          content: { 'application/json': { schema: ref('OpenAIError') } }
        }
      })
});

const operationDocs: Record<string, OperationDoc> = {
  'POST /v1/chat/completions': {
    responses: {
      200: dualResponse(
        'OpenAIChatCompletionResponse',
        openAiSseExample,
        'Chat completion, or an SSE stream when `stream` is true.',
        'Stream of chat.completion.chunk events terminated by `data: [DONE]`.'
      ),
      ...generationErrors(false)
    },
    requestExample: {
      model: 'coding-fast',
      messages: [{ role: 'user', content: 'Say hello in one sentence.' }]
    }
  },
  'POST /v1/responses': {
    responses: {
      200: dualResponse(
        'OpenAIResponseObject',
        responsesSseExample,
        'Response object, or an SSE stream of Responses events when `stream` is true.',
        'Named events ending with `response.completed` — no `[DONE]` sentinel.'
      ),
      ...generationErrors(false)
    },
    requestExample: {
      model: 'openai/gpt-5.5',
      input: 'Say hello in one sentence.',
      tools: [
        {
          type: 'function',
          name: 'get_weather',
          description: 'Current weather for a city.',
          parameters: { type: 'object', properties: { city: { type: 'string' } } }
        }
      ]
    }
  },
  'POST /v1/images/generations': {
    responses: {
      200: jsonResponse('OpenAIImagesResponse', 'Generated images.'),
      400: {
        description: 'Invalid request body.',
        content: { 'application/json': { schema: ref('OpenAIError') } }
      },
      401: {
        description: 'Missing or invalid gateway API key.',
        content: { 'application/json': { schema: ref('OpenAIError') } }
      },
      503: {
        description: 'Provider unavailable.',
        content: { 'application/json': { schema: ref('OpenAIError') } }
      }
    },
    requestExample: {
      model: 'openai/gpt-image-1-mini',
      prompt: 'A cat astronaut, watercolor style'
    }
  },
  'POST /v1/images/edits': {
    responses: {
      200: jsonResponse('OpenAIImagesResponse', 'Edited images.'),
      400: {
        description: 'Invalid request body.',
        content: { 'application/json': { schema: ref('OpenAIError') } }
      },
      401: {
        description: 'Missing or invalid gateway API key.',
        content: { 'application/json': { schema: ref('OpenAIError') } }
      },
      503: {
        description: 'Provider unavailable.',
        content: { 'application/json': { schema: ref('OpenAIError') } }
      }
    },
    requestExample: {
      model: 'openai/gpt-image-1-mini',
      prompt: 'Remove the background',
      image: '<base64 image>'
    }
  },
  'POST /v1/audio/speech': {
    responses: {
      200: {
        description:
          'Raw synthesized audio bytes (audio-roadmap decision #4) with the upstream content-type — audio/mpeg for mp3, audio/wav, audio/pcm, …; not JSON, not base64.',
        content: {
          'audio/mpeg': { schema: { type: 'string', format: 'binary' } }
        }
      },
      400: {
        description: 'Invalid request body or unsupported operation (provider lacks TTS).',
        content: { 'application/json': { schema: ref('OpenAIError') } }
      },
      401: {
        description: 'Missing or invalid gateway API key.',
        content: { 'application/json': { schema: ref('OpenAIError') } }
      },
      404: {
        description: 'Model not found.',
        content: { 'application/json': { schema: ref('OpenAIError') } }
      },
      503: {
        description: 'Provider unavailable.',
        content: { 'application/json': { schema: ref('OpenAIError') } }
      }
    },
    requestExample: {
      model: 'openai/gpt-4o-mini-tts',
      input: 'The quick brown fox jumps over the lazy dog.',
      voice: 'alloy'
    }
  },
  'POST /v1/audio/transcriptions': {
    requestBody: {
      required: true,
      description:
        'multipart/form-data: a `file` part (25MB cap) plus `model` (default openai/whisper-1) and optional `language`, `prompt`, `response_format`, `temperature` fields.',
      content: {
        'multipart/form-data': {
          schema: {
            type: 'object',
            required: ['file'],
            properties: {
              file: { type: 'string', format: 'binary' },
              model: { type: 'string', default: 'openai/whisper-1' },
              language: { type: 'string' },
              prompt: { type: 'string' },
              response_format: {
                type: 'string',
                enum: ['json', 'text', 'srt', 'verbose_json', 'vtt'],
                default: 'json'
              },
              temperature: { type: 'number' }
            }
          }
        }
      }
    },
    responses: {
      200: jsonResponse(
        'OpenAITranscriptionResponse',
        'Transcription envelope (`{text}` minimum); verbose_json adds segments/words, text/srt/vtt return the formatted document in `text`.'
      ),
      400: {
        description: 'Invalid request (non-multipart body, missing file) or unsupported operation.',
        content: { 'application/json': { schema: ref('OpenAIError') } }
      },
      401: {
        description: 'Missing or invalid gateway API key.',
        content: { 'application/json': { schema: ref('OpenAIError') } }
      },
      404: {
        description: 'Model not found.',
        content: { 'application/json': { schema: ref('OpenAIError') } }
      },
      413: {
        description: 'Audio file exceeds the 25MB transcription limit.',
        content: { 'application/json': { schema: ref('OpenAIError') } }
      },
      503: {
        description: 'Provider unavailable.',
        content: { 'application/json': { schema: ref('OpenAIError') } }
      }
    }
  },
  'POST /v1/audio/translations': {
    responses: {
      400: {
        description:
          'Deliberate non-goal — whisper-1-only legacy surface no other upstream serves; use /v1/audio/transcriptions.',
        content: { 'application/json': { schema: ref('OpenAIError') } }
      },
      401: {
        description: 'Missing or invalid gateway API key.',
        content: { 'application/json': { schema: ref('OpenAIError') } }
      }
    }
  },
  'POST /v1/messages': {
    responses: {
      200: dualResponse(
        'AnthropicMessageResponse',
        anthropicSseExample,
        'Message object, or an SSE stream of named events when `stream` is true.',
        'Named events: message_start, content_block_start, content_block_delta, content_block_stop, message_delta, message_stop.'
      ),
      ...generationErrors(true)
    },
    requestExample: {
      model: 'anthropic/claude-sonnet-4-6',
      max_tokens: 1024,
      messages: [{ role: 'user', content: 'Say hello in one sentence.' }]
    }
  },
  'POST /v1/messages/count_tokens': {
    responses: {
      501: {
        description: 'Token counting is not implemented.',
        content: { 'application/json': { schema: ref('AnthropicError') } }
      }
    }
  },
  'GET /v1/models': {
    responses: {
      401: {
        description: 'Missing or invalid gateway API key.',
        content: { 'application/json': { schema: ref('OpenAIError') } }
      }
    }
  },
  'GET /v1/ai/schema': {
    responses: {
      200: {
        description: 'Self-describing schema document (providers, models, endpoints, JSON Schemas).',
        content: { 'application/json': { schema: { type: 'object' } } }
      },
      401: {
        description: 'Missing or invalid gateway API key.',
        content: { 'application/json': { schema: ref('OpenAIError') } }
      }
    }
  },
  'GET /v1/ai/providers': {
    responses: {
      401: {
        description: 'Missing or invalid gateway API key.',
        content: { 'application/json': { schema: ref('OpenAIError') } }
      }
    }
  },
  'GET /v1/ai/models': {
    responses: {
      401: {
        description: 'Missing or invalid gateway API key.',
        content: { 'application/json': { schema: ref('OpenAIError') } }
      }
    }
  },
  'POST /v1/ai/generate': {
    responses: {
      200: dualResponse(
        'AiGenerateResult',
        unifiedSseExample,
        'Generation result, or a unified SSE stream when `stream` is true.',
        'Stream of {"type":"delta"} events, then {"type":"done"}, then [DONE].'
      ),
      ...generationErrors(false)
    },
    requestExample: {
      model: 'coding-fast',
      prompt: 'Say hello in one sentence.'
    }
  },
  'GET /v1/ai/credentials': {
    responses: {
      401: {
        description: 'Missing or invalid gateway API key.',
        content: { 'application/json': { schema: ref('OpenAIError') } }
      }
    }
  },
  'PUT /v1/ai/credentials/{provider}': {
    responses: {
      401: {
        description: 'Missing or invalid gateway API key.',
        content: { 'application/json': { schema: ref('OpenAIError') } }
      },
      400: {
        description: 'Invalid credential body.',
        content: { 'application/json': { schema: ref('OpenAIError') } }
      },
      404: {
        description: 'Unknown provider.',
        content: { 'application/json': { schema: ref('OpenAIError') } }
      }
    },
    requestExample: {
      type: 'api-key',
      value: 'sk-…'
    }
  },
  'DELETE /v1/ai/credentials/{provider}': {
    responses: {
      204: { description: 'Credential deleted.' },
      401: {
        description: 'Missing or invalid gateway API key.',
        content: { 'application/json': { schema: ref('OpenAIError') } }
      },
      404: {
        description: 'Unknown provider.',
        content: { 'application/json': { schema: ref('OpenAIError') } }
      }
    }
  },
  'POST /v1/ai/providers/{provider}/login': {
    responses: {
      401: {
        description: 'Missing or invalid gateway API key.',
        content: { 'application/json': { schema: ref('OpenAIError') } }
      },
      404: {
        description: 'Unknown provider.',
        content: { 'application/json': { schema: ref('OpenAIError') } }
      }
    }
  },
  'POST /v1/ai/providers/{provider}/browser-login': {
    responses: {
      202: {
        description:
          'Sign-in started in a browser tab. Poll GET /v1/ai/credentials until the provider is configured.'
      },
      400: {
        description: 'Provider does not support a browser OAuth login.',
        content: { 'application/json': { schema: ref('OpenAIError') } }
      },
      401: {
        description: 'Missing or invalid gateway API key.',
        content: { 'application/json': { schema: ref('OpenAIError') } }
      },
      404: {
        description: 'Unknown provider.',
        content: { 'application/json': { schema: ref('OpenAIError') } }
      }
    }
  },
  'GET /v1/ai/auth/callback': {
    responses: {
      200: {
        description: 'Plain-text confirmation page.',
        content: { 'text/plain': { schema: { type: 'string' } } }
      },
      400: {
        description: 'Sign-in failed.',
        content: { 'text/plain': { schema: { type: 'string' } } }
      }
    }
  }
};

function mergeDecoration(target: SpecObject, decoration: SpecObject): void {
  for (const [key, value] of Object.entries(decoration)) {
    const existing = target[key];
    if (
      existing &&
      typeof existing === 'object' &&
      !Array.isArray(existing) &&
      value &&
      typeof value === 'object' &&
      !Array.isArray(value)
    ) {
      mergeDecoration(existing as SpecObject, value as SpecObject);
    } else {
      target[key] = value;
    }
  }
}

/**
 * Enriches the generated OpenAPI document with documentation-only facts:
 * required request fields, per-operation security, streaming/error responses,
 * and request examples. Returns a new object; the generated spec is not mutated.
 */
export function decorateOpenApiSpec(spec: SpecObject): SpecObject {
  const decorated = structuredClone(spec);
  const components = decorated.components as SpecObject | undefined;
  const schemas = components?.schemas as Record<string, SpecObject> | undefined;

  if (schemas) {
    for (const [name, decoration] of Object.entries(componentDecorations)) {
      const schema = schemas[name];
      if (schema) {
        mergeDecoration(schema, decoration);
      }
    }
  }

  const paths = decorated.paths as Record<string, Record<string, Operation>> | undefined;
  if (paths) {
    delete paths['/openapi.json'];
    delete paths['/'];
    delete paths['/docs'];
    delete paths['/docs/api'];
    delete paths['/docs/lib'];

    for (const [path, pathItem] of Object.entries(paths)) {
      for (const [method, operation] of Object.entries(pathItem)) {
        if (!['get', 'post', 'put', 'delete', 'patch'].includes(method)) {
          continue;
        }

        const key = `${method.toUpperCase()} ${path}`;
        const doc = operationDocs[key];

        operation.security = PUBLIC_OPERATIONS.has(key)
          ? []
          : [{ GatewayBearerAuth: [] }, { GatewayApiKeyAuth: [] }];

        if (doc?.responses) {
          const responses = (operation.responses ?? {}) as Record<string, SpecObject>;
          for (const [status, response] of Object.entries(doc.responses)) {
            responses[status] = response;
          }
          operation.responses = responses;
        }

        if (doc?.requestBody && !operation.requestBody) {
          operation.requestBody = doc.requestBody;
        }

        if (doc?.requestExample) {
          const requestBody = operation.requestBody as SpecObject | undefined;
          const content = requestBody?.content as Record<string, SpecObject> | undefined;
          const json = content?.['application/json'] as SpecObject | undefined;
          if (json) {
            json.example = doc.requestExample;
          }
        }
      }
    }
  }

  return decorated;
}

const decoratedSpecCache = new WeakMap<FastifyInstance, SpecObject>();

/**
 * Builds (and memoizes) the decorated OpenAPI document for an instance that
 * has @fastify/swagger registered.
 */
export function getDecoratedSpec(app: FastifyInstance): SpecObject {
  const cached = decoratedSpecCache.get(app);
  if (cached) {
    return cached;
  }

  const spec = decorateOpenApiSpec(app.swagger() as SpecObject);
  decoratedSpecCache.set(app, spec);
  return spec;
}

/**
 * Serves the gateway's documentation surfaces: the VitePress developer guides
 * at `/docs`, the runnable Scalar API reference at `/docs/api`, and the TypeDoc
 * reference of the @miaw-token/ai library at `/docs/lib`. `GET /` redirects to
 * the guides. The Scalar page loads the OpenAPI document from
 * `/openapi.json`, so try-it-out requests run against this gateway instance;
 * the auth sidebar persists a gateway key once entered. The guides and library
 * references are static build output, generated on demand and served only when
 * present — otherwise their entry route explains how to generate them; unknown
 * guides paths get the site's own 404 page.
 */
export async function registerApiReference(app: FastifyInstance): Promise<void> {
  // Humans opening the gateway root in a browser land on the developer guides.
  app.get('/', { schema: { hide: true } }, async (_request, reply) => {
    return reply.redirect('/docs/');
  });

  await app.register(apiReference, {
    routePrefix: '/docs/api',
    configuration: {
      spec: { url: '/openapi.json' },
      hideClientButton: true
    }
  });

  if (guidesDocsDir) {
    // The guides static serving lives in its own /docs-prefixed scope so a
    // missing page (the static plugin calls the not-found chain) is answered
    // with the VitePress 404 page instead of the gateway's JSON envelope.
    await app.register(
      async (scope) => {
        const notFoundPage = await readFile(join(guidesDocsDir, '404.html'), 'utf8');

        await scope.register(fastifyStatic, {
          root: guidesDocsDir,
          prefix: '/',
          decorateReply: false
        });

        // VitePress is built with cleanUrls, so guide links are extensionless
        // while the emitted files carry .html — map between them here.
        scope.setNotFoundHandler(async (request, reply) => {
          const path = (request.url || '').split('?')[0].replace(/\/+$/, '');
          if (path.startsWith('/docs/') && !path.includes('..')) {
            const candidate = join(guidesDocsDir, `${path.slice('/docs/'.length)}.html`);
            if (existsSync(candidate)) {
              return reply
                .code(200)
                .type('text/html; charset=utf-8')
                .send(await readFile(candidate));
            }
          }
          return reply.code(404).type('text/html; charset=utf-8').send(notFoundPage);
        });
      },
      { prefix: '/docs' }
    );
  }

  app.get('/docs', { schema: { hide: true } }, async (_request, reply) => {
    if (!guidesDocsDir) {
      return reply
        .type('text/html; charset=utf-8')
        .send(staticHintPage('Developer guides site', 'The developer guides are built with VitePress and are not committed to the repository.', 'npm run docs:site'));
    }
    return reply.redirect('/docs/');
  });

  if (libraryDocsDir) {
    await app.register(fastifyStatic, {
      root: libraryDocsDir,
      prefix: '/docs/lib/',
      decorateReply: false
    });
  }

  app.get('/docs/lib', { schema: { hide: true } }, async (_request, reply) => {
    if (!libraryDocsDir) {
      return reply
        .type('text/html; charset=utf-8')
        .send(staticHintPage('Library reference', 'The <code>@miaw-token/ai</code> TypeScript API reference is generated with TypeDoc and is not committed to the repository.', 'npm run docs:ai'));
    }
    return reply.redirect('/docs/lib/');
  });

  // The library reference used to live at /docs/ai; keep the old path working.
  app.get('/docs/ai', { schema: { hide: true } }, async (_request, reply) => {
    return reply.redirect('/docs/lib/');
  });
}

// Generated docs live under <repo-root>/docs, which is git-ignored; the server
// package sits at <repo-root>/packages/server. Both are optional at runtime.
const typedocOutputDir = fileURLToPath(new URL('../../../docs/api/ai', import.meta.url));
const libraryDocsDir: string | null = existsSync(typedocOutputDir) ? typedocOutputDir : null;

const vitepressOutputDir = fileURLToPath(new URL('../../../docs/.vitepress/dist', import.meta.url));
const guidesDocsDir: string | null = existsSync(vitepressOutputDir) ? vitepressOutputDir : null;

/**
 * Inline hint page for optional generated static outputs (docs sites, the
 * playground) that are not committed to the repository.
 */
export function staticHintPage(title: string, description: string, command: string): string {
  return `<!doctype html>
<html>
  <head>
    <title>miaw-token &mdash; ${title.toLowerCase()} not generated</title>
    <style>
      body { font-family: ui-sans-serif, system-ui, sans-serif; max-width: 40rem; margin: 4rem auto; padding: 0 1.5rem; color: #1a1a1a; }
      code { background: #f3f4f6; padding: 0.15rem 0.4rem; border-radius: 0.25rem; }
    </style>
  </head>
  <body>
    <h1>${title} not generated yet</h1>
    <p>${description}</p>
    <p>Generate it from the repository root, then reload this page:</p>
    <pre><code>${command}</code></pre>
  </body>
</html>
`;
}
