import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import { fetch, platform } from "./platform";
import { MODEL_PRESETS, type ModelPreset } from "./providers";
import { getKey, loadSettings, type LlmProvider } from "./settings";

// The language model behind the interviewer, behind two calls: one structured answer (the plan, the
// review) and one streamed spoken line. Anthropic goes through its SDK; every other provider speaks
// the OpenAI chat completions API, so one implementation covers them all with a different base URL.
// ChatGPT (Sign in with ChatGPT) runs on the candidate's plan through the Responses API.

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
    model: settings.models[provider] || (provider === "chatgpt" ? await chatgptModel(preset) : preset.model),
    url: provider === "ollama" && settings.ollamaUrl ? settings.ollamaUrl.replace(/\/+$/, "") : preset.url,
  };
}

// Which models a ChatGPT plan offers depends on the account, so without a model in Settings the
// default is checked against the account's list (once per run) and the first listed stands in.
let chatgptModels: Promise<string[]> | null = null;

async function chatgptModel(preset: ModelPreset): Promise<string> {
  chatgptModels ??= (async () => {
    const res = await fetch(`${preset.url}/models`, { headers: { Authorization: `Bearer ${await platform().chatgpt!.token()}` } });
    if (!res.ok) throw new Error();
    const json = (await res.json()) as { models?: { slug?: string; visibility?: string }[]; data?: { id?: string }[] };
    return (json.models?.filter((m) => m.visibility === "list").map((m) => m.slug) ?? json.data?.map((m) => m.id) ?? []).filter(
      (slug): slug is string => !!slug,
    );
  })().catch(() => {
    chatgptModels = null; // Try again next time; meanwhile the default is used.
    return [];
  });
  const listed = platform().chatgpt ? await chatgptModels : [];
  return !listed.length || listed.includes(preset.model) ? preset.model : listed[0]!;
}

/** One answer that must match the schema. */
export async function generate<T>(system: string, content: string, schema: z.ZodType<T>, effort: Effort): Promise<T> {
  const m = await current();
  try {
    if (m.provider === "anthropic") return await anthropicGenerate(m, system, content, schema, effort);
    if (m.provider === "chatgpt") return await responsesGenerate(m, system, content, schema, effort);
    return await compatGenerate(m, system, content, schema);
  } catch (error) {
    throw explain(error, m);
  }
}

/** Streams one reply. Resolves with the full text; rejects with AbortError when the signal fires. */
export async function stream(system: string, messages: Message[], onText: (delta: string) => void, signal: AbortSignal): Promise<string> {
  const m = await current();
  try {
    if (m.provider === "anthropic") return await anthropicStream(m, system, messages, onText, signal);
    if (m.provider === "chatgpt") return await responsesStream(m, system, messages, onText, signal);
    return await compatStream(m, system, messages, onText, signal);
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
    // The API's own error code and the parameter it names, where it gives them.
    readonly code?: string,
    readonly param?: string,
  ) {
    super(message);
  }
}

const USAGE_LIMIT = "You've reached your ChatGPT plan's usage limit. See it at chatgpt.com/settings/usage, or pick another provider in Settings.";

// What the candidate can do about a ChatGPT plan failure, by OpenAI's error codes.
function explainChatGpt(error: unknown): Error | null {
  if (!(error instanceof ProviderError)) return null;
  switch (error.code) {
    case "subscription_sharing_usage_limit_exceeded":
      return new Error(USAGE_LIMIT);
    case "subscription_sharing_user_not_eligible":
      return new Error("Your ChatGPT plan can't be used in other apps. It needs ChatGPT Plus or Pro; or pick another provider in Settings.");
    case "subscription_sharing_usage_unavailable":
    case "subscription_sharing_user_unavailable":
      return new Error("ChatGPT plan usage is unavailable right now. Try again in a moment.");
    case "subscription_sharing_invalid_user":
    case "chatpass_v2_scope_not_authorized":
    case "chatpass_v2_invalid_authorization_context":
      return new Error("ChatGPT didn't accept your sign-in. Sign out and sign in again in Settings.");
  }
  if (error.status === 401) return new Error("ChatGPT didn't accept your sign-in. Sign out and sign in again in Settings.");
  if (error.status === 403) return new Error(`ChatGPT refused this request: ${error.message}`);
  if (error.status === 429) return new Error(USAGE_LIMIT);
  return null;
}

// Turns provider failures into sentences the candidate can act on.
function explain(error: unknown, m: Model): Error {
  const where = m.provider === "ollama" ? "Ollama" : m.name;
  if (m.provider === "chatgpt") {
    const explained = explainChatGpt(error);
    if (explained) return explained;
  }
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

// ───────────────────────── ChatGPT (Responses API) ─────────────────────────

// OpenAI's preview of plan usage in open-source apps only takes streamed Responses requests with
// store off. A field the preview doesn't support comes back as a 400 naming it; that field is
// dropped and the request sent again, so the interview degrades rather than fails.

type ResponsesBody = Record<string, unknown> & { model: string };

async function responsesPost(m: Model, body: ResponsesBody, signal?: AbortSignal): Promise<Response> {
  const chatgpt = platform().chatgpt;
  if (!chatgpt) throw new Error("Sign in with ChatGPT is only available in the desktop app.");
  let retried = false;
  for (;;) {
    const token = await chatgpt.token(retried);
    const res = await fetch(`${m.url}/responses`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ ...body, store: false, stream: true }),
      signal,
    });
    if (res.ok) return res;
    const text = await res.text().catch(() => "");
    let parsed: { error?: { code?: string; message?: string; param?: string }; detail?: string } = {};
    try {
      parsed = JSON.parse(text);
    } catch {}
    const detail = parsed.error?.message ?? parsed.detail ?? text.slice(0, 300);
    const error = new ProviderError(detail || `ChatGPT error ${res.status}`, res.status, parsed.error?.code, parsed.error?.param ?? undefined);
    // An expired access token: renew it once and try again.
    if (res.status === 401 && !retried && !error.code) {
      retried = true;
      continue;
    }
    throw error;
  }
}

// Sends the request. A field the preview doesn't support is dropped and the request sent again;
// when a 400 doesn't name the field, the optional ones (`optional`) all go at once. `onDrop` may
// adjust the body to make up for what was dropped.
async function responsesRequest(
  m: Model,
  body: ResponsesBody,
  signal?: AbortSignal,
  onDrop?: (dropped: string[], body: ResponsesBody) => ResponsesBody,
): Promise<Response> {
  const optional = ["reasoning", "text"];
  for (let attempt = 0; ; attempt++) {
    try {
      return await responsesPost(m, body, signal);
    } catch (error) {
      if (!(error instanceof ProviderError) || error.status !== 400 || attempt > 3) throw error;
      const named = error.code === "subscription_sharing_unsupported_capability" ? error.param?.split(".")[0] : undefined;
      const drop = named && named in body && named !== "model" && named !== "input" ? [named] : optional.filter((field) => field in body);
      if (!drop.length) throw error;
      const rest = Object.fromEntries(Object.entries(body).filter(([field]) => !drop.includes(field))) as ResponsesBody;
      body = onDrop ? onDrop(drop, rest) : rest;
    }
  }
}

type ResponsesEvent = {
  type?: string;
  delta?: string;
  code?: string;
  message?: string;
  response?: { error?: { code?: string; message?: string } | null; incomplete_details?: { reason?: string } | null };
};

// Reads the event stream, passing text as it arrives. Resolves with the full text once the response
// completes; a response that fails or stops short rejects.
async function readResponses(m: Model, res: Response, onText: (delta: string) => void): Promise<string> {
  const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
  let pending = "";
  let full = "";
  let completed = false;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    pending += value;
    const lines = pending.split("\n");
    pending = lines.pop()!;
    for (const line of lines) {
      const data = line.trim();
      if (!data.startsWith("data:")) continue;
      let event: ResponsesEvent;
      try {
        event = JSON.parse(data.slice(5).trim());
      } catch {
        continue;
      }
      if (event.type === "response.output_text.delta" && event.delta) {
        full += event.delta;
        onText(event.delta);
      } else if (event.type === "response.completed") completed = true;
      else if (event.type === "response.failed") {
        const error = event.response?.error;
        throw new ProviderError(error?.message ?? `${m.name} couldn't finish its reply.`, undefined, error?.code);
      } else if (event.type === "response.incomplete") {
        const reason = event.response?.incomplete_details?.reason;
        if (reason === "content_filter") throw new Error(`${m.name} declined to continue.`);
        throw new Error(`${m.name}'s reply was cut off. Try again.`);
      } else if (event.type === "error") throw new ProviderError(event.message ?? `${m.name} error`, undefined, event.code);
    }
  }
  if (!completed) throw new Error(`The connection to ${m.name} dropped mid-reply. Try again.`);
  return full;
}

// The Responses API has no system role in `input`: the system prompt goes in `instructions` and the
// clock notes join the candidate's turns, as for chat completions.
function responsesInput(messages: Message[]) {
  return chatMessages("", messages)
    .slice(1)
    .map((message) => ({ role: message.role, content: message.content }));
}

async function responsesGenerate<T>(m: Model, system: string, content: string, schema: z.ZodType<T>, effort: Effort): Promise<T> {
  const jsonSchema = strictSchema(z.toJSONSchema(schema));
  const res = await responsesRequest(
    m,
    {
      model: m.model,
      instructions: system,
      input: [{ role: "user", content }],
      reasoning: { effort },
      text: { format: { type: "json_schema", name: "result", strict: true, schema: jsonSchema } },
    },
    undefined,
    // Structured outputs weren't accepted: ask for the shape in words instead.
    (dropped, body) =>
      dropped.includes("text")
        ? { ...body, instructions: `${system}\n\nReply with only a JSON object, no other text, matching this JSON Schema:\n${JSON.stringify(jsonSchema)}` }
        : body,
  );
  const text = await readResponses(m, res, () => {});
  const parsed = schema.safeParse(parseJson(text));
  if (!parsed.success) throw new Error(`${m.name}'s reply didn't have everything needed. Try again, or pick a stronger model in Settings.`);
  return parsed.data;
}

async function responsesStream(m: Model, system: string, messages: Message[], onText: (delta: string) => void, signal: AbortSignal) {
  // Low effort keeps time-to-first-sentence short.
  const res = await responsesRequest(m, { model: m.model, instructions: system, input: responsesInput(messages), reasoning: { effort: "low" } }, signal);
  return readResponses(m, res, onText);
}
