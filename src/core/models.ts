import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import { fetch } from "./platform";
import { MODEL_PRESETS, type ModelPreset } from "./providers";
import { getKey, loadSettings, type LlmProvider } from "./settings";

// The language model behind the interviewer, behind two calls: one structured answer (the plan, the
// review) and one streamed spoken line. Anthropic goes through its SDK; every other provider speaks
// the OpenAI chat completions API, so one implementation covers them all with a different base URL.

// "system" messages are notes for the model between turns (the interview clock), not things the
// candidate said.
export type Message = { role: "user" | "assistant" | "system"; content: string };
export type Effort = "low" | "medium";

type Model = ModelPreset & { provider: LlmProvider; model: string };

async function current(): Promise<Model> {
  const settings = await loadSettings();
  const provider = settings.llm in MODEL_PRESETS ? settings.llm : "anthropic";
  const preset = MODEL_PRESETS[provider];
  return {
    ...preset,
    provider,
    model: settings.models[provider] || preset.model,
    url: provider === "ollama" && settings.ollamaUrl ? settings.ollamaUrl.replace(/\/+$/, "") : preset.url,
  };
}

/** One answer that must match the schema. */
export async function generate<T>(system: string, content: string, schema: z.ZodType<T>, effort: Effort): Promise<T> {
  const m = await current();
  try {
    return m.provider === "anthropic" ? await anthropicGenerate(m, system, content, schema, effort) : await compatGenerate(m, system, content, schema);
  } catch (error) {
    throw explain(error, m);
  }
}

/** Streams one reply. Resolves with the full text; rejects with AbortError when the signal fires. */
export async function stream(system: string, messages: Message[], onText: (delta: string) => void, signal: AbortSignal): Promise<string> {
  const m = await current();
  try {
    return m.provider === "anthropic" ? await anthropicStream(m, system, messages, onText, signal) : await compatStream(m, system, messages, onText, signal);
  } catch (error) {
    if (signal.aborted) throw new DOMException("Aborted", "AbortError");
    throw explain(error, m);
  }
}

// ───────────────────────── Errors ─────────────────────────

class ProviderError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
  }
}

// Turns provider failures into sentences the candidate can act on.
function explain(error: unknown, m: Model): Error {
  const where = m.provider === "ollama" ? "Ollama" : m.name;
  const status =
    error instanceof Anthropic.APIError ? error.status : error instanceof ProviderError ? error.status : undefined;
  if (status === 401 || status === 403 || error instanceof Anthropic.AuthenticationError)
    return new Error(`${where} rejected the API key. Check it in Settings.`);
  if (status === 429) return new Error(`${where} is busy or rate limiting right now. Try again in a moment.`);
  if (status === 404) return new Error(`${where} doesn't know the model "${m.model}". Check the model name in Settings.`);
  if (error instanceof Anthropic.APIConnectionError || (error instanceof TypeError && /fetch/i.test(error.message)))
    return new Error(m.provider === "ollama" ? `Couldn't reach Ollama at ${m.url}. Is it running?` : `Couldn't reach ${where}. Check your internet connection.`);
  if (error instanceof Anthropic.APIError) return new Error(`${where} error ${error.status ?? ""}: ${error.message}`.trim());
  if (error instanceof Error && /api key|apiKey|authentication/i.test(error.message)) return new Error(`Add your ${where} API key in Settings.`);
  return error instanceof Error ? error : new Error(String(error));
}

// ───────────────────────── Anthropic ─────────────────────────

async function anthropicClient() {
  // A key saved in Settings wins; otherwise the SDK resolves ANTHROPIC_API_KEY or an `ant auth login`
  // profile (desktop only). The mobile app calls Anthropic from its web view, hence the browser flag;
  // the key is the user's own and only ever goes to Anthropic.
  const apiKey = await getKey("anthropic");
  const options = { fetch, dangerouslyAllowBrowser: true };
  return apiKey ? new Anthropic({ apiKey, ...options }) : new Anthropic(options);
}

// Streamed, since a 45-minute review can be long.
async function anthropicGenerate<T>(m: Model, system: string, content: string, schema: z.ZodType<T>, effort: Effort) {
  const stream = (await anthropicClient()).beta.messages.stream({
    model: m.model,
    max_tokens: 32000,
    system,
    messages: [{ role: "user", content }],
    output_config: { effort, format: betaZodOutputFormat(schema) },
    // If a safety classifier declines, Anthropic re-runs the request on a suitable fallback model.
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
  });
  const response = await stream.finalMessage();
  if (response.stop_reason === "refusal") throw new Error("Claude declined this request.");
  if (response.stop_reason === "max_tokens" || !response.parsed_output) throw new Error("Claude's reply was cut off. Try again.");
  return response.parsed_output as T;
}

async function anthropicStream(m: Model, system: string, messages: Message[], onText: (delta: string) => void, signal: AbortSignal) {
  const stream = (await anthropicClient()).beta.messages.stream(
    {
      model: m.model,
      max_tokens: 2000,
      system,
      messages,
      // Low effort and a cached prefix keep time-to-first-sentence short, even late in a long interview.
      output_config: { effort: "low" },
      cache_control: { type: "ephemeral" },
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
    },
    { signal },
  );
  let full = "";
  stream.on("text", (delta) => {
    full += delta;
    onText(delta);
  });
  const message = await stream.finalMessage();
  if (message.stop_reason === "refusal") throw new Error("Claude declined to continue this interview.");
  return full;
}

// ───────────────────────── OpenAI-compatible ─────────────────────────

type ChatMessage = { role: "system" | "user" | "assistant"; content: string };

// Not every provider accepts system messages mid-conversation, so each clock note joins the
// candidate's message before it, marked as a note.
function chatMessages(system: string, messages: Message[]): ChatMessage[] {
  const out: ChatMessage[] = [{ role: "system", content: system }];
  for (const message of messages) {
    const last = out.at(-1)!;
    if (message.role === "system") {
      const note = `[System note, not said by the candidate: ${message.content}]`;
      if (last.role === "user") last.content += `\n\n${note}`;
      else out.push({ role: "user", content: note });
    } else out.push({ role: message.role, content: message.content });
  }
  return out;
}

async function post(m: Model, body: object, signal?: AbortSignal) {
  const key = m.key ? await getKey(m.key) : null;
  if (m.key && !key) throw new Error(`Add your ${m.name} API key in Settings.`);
  const res = await fetch(`${m.url}/chat/completions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(key ? { Authorization: `Bearer ${key}` } : {}),
      // OpenRouter shows these on its dashboard; harmless elsewhere.
      ...(m.provider === "openrouter" ? { "X-Title": "KrackLoop" } : {}),
    },
    body: JSON.stringify({ model: m.model, ...body }),
    signal,
  });
  if (!res.ok) {
    const detail = (await res.text().catch(() => "")).slice(0, 300);
    throw new ProviderError(`${m.name} error ${res.status}${detail ? `: ${detail}` : ""}`, res.status);
  }
  return res;
}

// OpenAI's strict structured outputs want every property required and no extras.
function strictSchema(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(strictSchema);
  if (!node || typeof node !== "object") return node;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(node)) if (k !== "$schema") out[k] = strictSchema(v);
  if (out.type === "object" && out.properties) {
    out.required = Object.keys(out.properties as object);
    out.additionalProperties = false;
  }
  return out;
}

function parseJson(text: string): unknown {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end < start) throw new Error("The model's reply wasn't the expected format. Try again.");
  return JSON.parse(text.slice(start, end + 1));
}

async function compatGenerate<T>(m: Model, system: string, content: string, schema: z.ZodType<T>): Promise<T> {
  const jsonSchema = strictSchema(z.toJSONSchema(schema));
  const messages = [
    { role: "system", content: system },
    { role: "user", content },
  ];
  let res: Response;
  try {
    res = await post(m, {
      messages,
      response_format: { type: "json_schema", json_schema: { name: "result", strict: true, schema: jsonSchema } },
    });
  } catch (error) {
    // Some models (often local ones) don't support JSON schemas: ask for the shape in words instead.
    if (!(error instanceof ProviderError) || error.status !== 400) throw error;
    messages[0]!.content += `\n\nReply with only a JSON object, no other text, matching this JSON Schema:\n${JSON.stringify(jsonSchema)}`;
    res = await post(m, { messages });
  }
  const json = (await res.json()) as { choices?: { message?: { content?: string; refusal?: string }; finish_reason?: string }[] };
  const choice = json.choices?.[0];
  if (choice?.message?.refusal || choice?.finish_reason === "content_filter") throw new Error(`${m.name} declined this request.`);
  if (choice?.finish_reason === "length") throw new Error(`${m.name}'s reply was cut off. Try again.`);
  const parsed = schema.safeParse(parseJson(choice?.message?.content ?? ""));
  if (!parsed.success) throw new Error(`${m.name}'s reply didn't have everything needed. Try again, or pick a stronger model in Settings.`);
  return parsed.data;
}

async function compatStream(m: Model, system: string, messages: Message[], onText: (delta: string) => void, signal: AbortSignal) {
  const res = await post(m, { messages: chatMessages(system, messages), stream: true }, signal);
  const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
  let pending = "";
  let full = "";
  let finish: string | null = null;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    pending += value;
    const lines = pending.split("\n");
    pending = lines.pop()!;
    for (const line of lines) {
      const data = line.trim();
      if (!data.startsWith("data:")) continue;
      const payload = data.slice(5).trim();
      if (payload === "[DONE]") continue;
      let event: { choices?: { delta?: { content?: string }; finish_reason?: string | null }[] };
      try {
        event = JSON.parse(payload);
      } catch {
        continue; // A keep-alive or a garbled line shouldn't end the whole reply.
      }
      const choice = event.choices?.[0];
      const delta = choice?.delta?.content;
      if (delta) {
        full += delta;
        onText(delta);
      }
      if (choice?.finish_reason) finish = choice.finish_reason;
    }
  }
  if (finish === "content_filter") throw new Error(`${m.name} declined to continue this interview.`);
  return full;
}
