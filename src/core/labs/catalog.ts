import { readdir, readFile } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";
import { z } from "zod";

// Labs are plain files, so they can be written, reviewed and tested without touching the app:
//
//   labs/<lab>/lab.json        what the lab is, its image and its steps
//   labs/<lab>/files/...       copied into the container's workdir when the lab starts
//   labs/<lab>/setup.sh        runs once in a fresh container, after the files are copied
//   labs/<lab>/steps/<step>/   README.md, break.sh, check.sh, solution.sh
//
// Each step's break.sh puts the environment into a broken state, check.sh exits 0 once it's fixed
// (and says what's still wrong when it isn't), and solution.sh is one way to fix it. Steps build on
// each other: step N starts from the fixed state of every step before it. scripts/labs.ts proves
// every step: broken must fail the check, solved must pass it.
//
// Scripts run only inside the lab's container, never on the host, and are passed in as arguments
// rather than written to disk, so the learner can't read the check or the solution in the container.

export const Track = z.enum(["python", "go", "docker", "kubernetes"]);
export type Track = z.infer<typeof Track>;

const LabFile = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/),
  version: z.number().int().positive(),
  track: Track,
  title: z.string(),
  summary: z.string(),
  level: z.enum(["beginner", "intermediate", "advanced"]),
  minutes: z.number().int().positive(),
  image: z.string(),
  workdir: z.string().default("/lab"),
  shell: z.string().default("bash"),
  /** Needs a privileged container (Docker-in-Docker, k3s). */
  privileged: z.boolean().default(false),
  memoryMb: z.number().int().positive().default(1024),
  /** Files opened in the editor when the lab starts, relative to workdir. */
  open: z.array(z.string()).default([]),
  steps: z
    .array(
      z.object({
        id: z.string().regex(/^[a-z0-9-]+$/),
        title: z.string(),
        hints: z.array(z.string()).default([]),
        /** Files to open in the editor for this step, relative to workdir. */
        open: z.array(z.string()).optional(),
      }),
    )
    .min(1),
});

export type Step = { id: string; title: string; hints: string[]; open?: string[]; doc: string; break: string; check: string; solution: string };
export type Lab = Omit<z.infer<typeof LabFile>, "steps"> & {
  steps: Step[];
  setup: string;
  files: { path: string; content: Buffer; mode: number }[];
};

/** What the page sees: no check or solution scripts. */
export type LabView = Omit<Lab, "steps" | "setup" | "files"> & { steps: Omit<Step, "break" | "check" | "solution">[] };

export const view = (lab: Lab): LabView => {
  const { steps, setup: _setup, files: _files, ...rest } = lab;
  return { ...rest, steps: steps.map(({ break: _b, check: _c, solution: _s, ...step }) => step) };
};

const text = (path: string) => readFile(path, "utf8").catch(() => "");

async function walk(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  const nested = await Promise.all(
    entries.map((entry) => (entry.isDirectory() ? walk(join(dir, entry.name)) : Promise.resolve([join(dir, entry.name)]))),
  );
  return nested.flat();
}

async function loadLab(dir: string): Promise<Lab> {
  const raw = LabFile.parse(JSON.parse(await readFile(join(dir, "lab.json"), "utf8")));
  // Scripts (files starting with #!) are executable. Decided from the content, not the host's file
  // mode: a Windows checkout or the app's asar archive doesn't keep the executable bit.
  const files = await Promise.all(
    (await walk(join(dir, "files"))).map(async (path) => {
      const content = await readFile(path);
      return { path: relative(join(dir, "files"), path).split(sep).join("/"), content, mode: content.subarray(0, 2).toString() === "#!" ? 0o755 : 0o644 };
    }),
  );
  const steps = await Promise.all(
    raw.steps.map(async (step) => {
      const base = join(dir, "steps", step.id);
      const [doc, brk, check, solution] = await Promise.all(["README.md", "break.sh", "check.sh", "solution.sh"].map((f) => text(join(base, f))));
      if (!check) throw new Error(`${raw.id}/${step.id} has no check.sh`);
      return { ...step, doc: doc!, break: brk!, check: check!, solution: solution! };
    }),
  );
  return { ...raw, steps, setup: await text(join(dir, "setup.sh")), files };
}

/** Every lab under root, in the order of their folder names; a broken lab is skipped, not fatal. */
export async function loadLabs(root: string): Promise<{ labs: Lab[]; errors: string[] }> {
  const dirs = (await readdir(resolve(root), { withFileTypes: true }).catch(() => []))
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();
  const labs: Lab[] = [];
  const errors: string[] = [];
  for (const name of dirs) {
    try {
      labs.push(await loadLab(join(root, name)));
    } catch (error) {
      errors.push(`${name}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return { labs, errors };
}
