import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { parseBundle, type Lab } from "./catalog";

// Labs aren't built into the app: they're published from their own repo (kloop-practice) and
// downloaded here. The repo's build writes catalog.json, listing each lab with the sha256 of its
// bundle, and one JSON bundle per lab. A bundle is kept only if its hash matches and it validates,
// so a bad download never replaces a good copy. Labs that were downloaded once keep working offline.

/** Where the published labs live. KRACKLOOP_LABS_URL points the app at another copy (a local server). */
export const LABS_URL = "https://raw.githubusercontent.com/venkatmanavarthi/kloop-practice/main/dist/";

const Entry = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/),
  version: z.number().int().positive(),
  path: z.string().regex(/^labs\/[a-z0-9-]+\.json$/),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
});
const Catalog = z.object({ format: z.literal(1), labs: z.array(Entry) });
type Entry = z.infer<typeof Entry>;

const INDEX = "catalog.json";
const sha256 = (data: string) => createHash("sha256").update(data).digest("hex");
const bundleFile = (dir: string, id: string) => join(dir, `${id}.json`);
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

async function get(url: string): Promise<string> {
  const reply = await fetch(url, { signal: AbortSignal.timeout(30_000), cache: "no-store" });
  if (!reply.ok) throw new Error(`${url} answered ${reply.status}`);
  return reply.text();
}

/** Writes through a temporary file, so a crash never leaves half a file behind. */
async function save(path: string, data: string) {
  const tmp = `${path}.${process.pid}.tmp`;
  await writeFile(tmp, data);
  await rename(tmp, path);
}

async function readIndex(dir: string): Promise<Entry[]> {
  try {
    return Catalog.parse(JSON.parse(await readFile(join(dir, INDEX), "utf8"))).labs;
  } catch {
    return [];
  }
}

/** The labs downloaded so far. A bundle that no longer matches its hash is skipped. */
export async function loadCached(dir: string): Promise<{ labs: Lab[]; errors: string[] }> {
  const labs: Lab[] = [];
  const errors: string[] = [];
  for (const entry of await readIndex(dir)) {
    try {
      const data = await readFile(bundleFile(dir, entry.id), "utf8");
      if (sha256(data) !== entry.sha256) throw new Error("the downloaded copy is damaged");
      labs.push(parseBundle(data, entry.id));
    } catch (error) {
      errors.push(`${entry.id}: ${message(error)}`);
    }
  }
  return { labs, errors };
}

/**
 * Brings the cache up to date with the published catalog. Only changed bundles are downloaded.
 * A lab that fails to download or validate keeps its previous copy (if any) and is reported.
 * Throws only when the catalog itself can't be fetched or read.
 */
export async function sync(url: string, dir: string): Promise<{ errors: string[] }> {
  const base = url.endsWith("/") ? url : `${url}/`;
  const remote = Catalog.parse(JSON.parse(await get(`${base}${INDEX}`))).labs;
  await mkdir(dir, { recursive: true });
  const previous = new Map((await readIndex(dir)).map((e) => [e.id, e]));
  const kept: Entry[] = [];
  const errors: string[] = [];

  for (const entry of remote) {
    const cached = previous.get(entry.id);
    if (cached?.sha256 === entry.sha256) {
      kept.push(cached);
      continue;
    }
    try {
      const data = await get(new URL(entry.path, base).href);
      if (sha256(data) !== entry.sha256) throw new Error("the download doesn't match its checksum");
      parseBundle(data, entry.id);
      await save(bundleFile(dir, entry.id), data);
      kept.push(entry);
    } catch (error) {
      errors.push(`${entry.id}: ${message(error)}`);
      if (cached) kept.push(cached);
    }
  }

  await save(join(dir, INDEX), JSON.stringify({ format: 1, labs: kept }));
  // Labs taken out of the catalog go from the cache too.
  const keep = new Set(kept.map((e) => `${e.id}.json`).concat(INDEX));
  for (const name of await readdir(dir).catch(() => [])) {
    if (!keep.has(name)) await rm(join(dir, name), { force: true });
  }
  return { errors };
}
