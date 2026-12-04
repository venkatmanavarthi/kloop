import type { Fetch } from "../core/platform";
import { fromBase64, Native, toBase64 } from "./native";

// fetch() for provider calls, run natively with URLSession. The web view's own fetch would be
// stopped by CORS at most providers; this one isn't, and it still streams: each chunk of the body
// arrives as an event and is fed into a real ReadableStream, so the interviewer's first sentence
// can be spoken while the rest is still being written.

type Open = { controller: ReadableStreamDefaultController<Uint8Array>; done: boolean };
const open = new Map<string, Open>();

let listening: Promise<unknown> | null = null;
function listen() {
  listening ??= Promise.all([
    Native.addListener("httpChunk", ({ id, data }) => {
      const body = open.get(id);
      if (body && !body.done) body.controller.enqueue(fromBase64(data));
    }),
    Native.addListener("httpEnd", ({ id, error }) => {
      const body = open.get(id);
      open.delete(id);
      if (!body || body.done) return;
      body.done = true;
      if (error) body.controller.error(new TypeError(`Network request failed: ${error}`));
      else body.controller.close();
    }),
  ]);
  return listening;
}

const abortError = () => new DOMException("The operation was aborted.", "AbortError");

export const nativeFetch: Fetch = async (input, init) => {
  await listen();
  // Let the web view's Request work out the body and headers (JSON, FormData with its boundary, Blob).
  const request = new Request(input, init);
  const signal = init?.signal ?? null;
  if (signal?.aborted) throw abortError();
  const bytes = request.method === "GET" || request.method === "HEAD" ? null : new Uint8Array(await request.arrayBuffer());
  const headers: Record<string, string> = {};
  request.headers.forEach((value, key) => (headers[key] = value));

  const id = crypto.randomUUID();
  // Registered before the request starts, so not one chunk can arrive with nowhere to go.
  let body!: Open;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      body = { controller, done: false };
      open.set(id, body);
    },
    cancel() {
      body.done = true;
      open.delete(id);
      Native.httpCancel({ id });
    },
  });
  const onAbort = () => {
    Native.httpCancel({ id });
    if (!body.done) {
      body.done = true;
      open.delete(id);
      body.controller.error(abortError());
    }
  };
  signal?.addEventListener("abort", onAbort, { once: true });

  let head;
  try {
    head = await Native.httpRequest({
      id,
      url: request.url,
      method: request.method,
      headers,
      body: bytes && bytes.length ? toBase64(bytes) : null,
    });
  } catch (error) {
    open.delete(id);
    signal?.removeEventListener("abort", onAbort);
    if (signal?.aborted) throw abortError();
    // Same shape as a browser network failure, so callers' "couldn't reach" handling applies.
    throw new TypeError(`fetch failed: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (signal?.aborted) throw abortError();
  // These statuses can't carry a body.
  const empty = head.status === 204 || head.status === 205 || head.status === 304;
  if (empty) stream.cancel().catch(() => {});
  return new Response(empty ? null : stream, { status: head.status, statusText: head.statusText, headers: head.headers });
};
