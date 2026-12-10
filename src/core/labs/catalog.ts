import { readdir, readFile } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";
import { z } from "zod";

// Labs come from their own repo (kloop-practice), never from the app. There, a lab is a folder:
//
//   labs/<lab>/lab.json        what the lab is, its image and its steps
//   labs/<lab>/files/...       copied into the container's workdir when the lab starts
//   labs/<lab>/boot.sh         starts the lab's services (dockerd, k3s) each time its container starts
//   labs/<lab>/setup.sh        runs once in a fresh container, after the files are copied
//   labs/<lab>/steps/<step>/   README.md, break.sh, check.sh, solution.sh
//
// The repo's build packs each folder into one JSON bundle, which the app downloads (remote.ts) and
// reads with parseBundle. loadLabs reads the folders directly, for writing and verifying labs.
//
// Each step's break.sh puts the environment into a broken state, check.sh exits 0 once it's fixed
// (and says what's still wrong when it isn't), and solution.sh is one way to fix it. Steps build on
// each other: step N starts from the fixed state of every step before it. scripts/labs.ts proves
// every step: broken must fail the check, solved must pass it.
//
// Scripts run only inside the lab's container, never on the host, and are passed in as arguments
// rather than written to disk, so the learner can't read the check or the solution in the container.

// Any name: the app lists the tracks it knows first, and shows new ones after them, so a new track
// in the labs repo never needs an app release.
export const Track = z.string().regex(/^[a-z0-9-]+$/);
export type Track = z.infer<typeof Track>;

const LabFile = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/),
  version: z.number().int().positive(),
  track: Track,
  title: z.string(),
  summary: z.string(),
  level: z.enum(["beginner", "intermediate", "advanced"]),
  minutes: z.number().int().positive(),
  // Where the lab sits among labs of the same track and level (lower first).
  order: z.number().int().default(100),
  image: z.string(),
  workdir: z.string().default("/lab"),
  shell: z.string().default("bash"),
  /** Needs a privileged container (Docker-in-Docker, k3s). */
  privileged: z.boolean().default(false),
  memoryMb: z.number().int().positive().default(1024),
  /** Most processes the container may run; a nested Docker or Kubernetes needs far more than a shell. */
  pidsLimit: z.number().int().positive().default(512),
  /** Files opened in the editor when the lab starts, relative to workdir. */
  open: z.array(z.string()).default([]),
  steps: z
    .array(
      z.object({
        id: z.string().regex(/^[a-z0-9-]+$/),
        title: z.string(),
        /** learn: do or build something on a working system. fix: something was broken; find and fix it. */
        kind: z.enum(["learn", "fix"]).default("fix"),
        hints: z.array(z.string()).default([]),
        /** Files to open in the editor for this step, relative to workdir. */
        open: z.array(z.string()).optional(),
      }),
    )
    .min(1),
});

export type Step = { id: string; title: string; kind: "learn" | "fix"; hints: string[]; open?: string[]; doc: string; break: string; check: string; solution: string };
export type Lab = Omit<z.infer<typeof LabFile>, "steps"> & {
  steps: Step[];
  setup: string;
  /** Runs every time the container starts, before anything else; must return once services are up. */
  boot: string;
  files: { path: string; content: Buffer; mode: number }[];
};

/** What the page sees: no check or solution scripts. */
export type LabView = Omit<Lab, "steps" | "setup" | "boot" | "files"> & { steps: Omit<Step, "break" | "check" | "solution">[] };

export const view = (lab: Lab): LabView => {
  const { steps, setup: _setup, boot: _boot, files: _files, ...rest } = lab;
  return { ...rest, steps: steps.map(({ break: _b, check: _c, solution: _s, ...step }) => step) };
};

const Bundle = z.object({
  format: z.literal(1),
  lab: LabFile,
  setup: z.string(),
  boot: z.string().default(""),
  steps: z.array(z.object({ id: z.string(), doc: z.string(), break: z.string(), check: z.string().min(1), solution: z.string() })),
  files: z.array(
    z.object({
      // Relative and inside the workdir: no absolute paths, no "..".
      path: z.string().regex(/^(?!\/)(?!.*(^|\/)\.\.(\/|$)).+$/),
      mode: z.number().int(),
      data: z.string(),
    }),
  ),
});

/** A downloaded lab, validated. Throws if it's malformed or isn't the lab it claims to be. */
export function parseBundle(json: string, expectedId: string): Lab {
  const bundle = Bundle.parse(JSON.parse(json));
  const { steps: stepList, ...raw } = bundle.lab;
  if (raw.id !== expectedId) throw new Error(`expected lab "${expectedId}", got "${raw.id}"`);
  const scripts = new Map(bundle.steps.map((s) => [s.id, s]));
  const steps = stepList.map((step) => {
    const s = scripts.get(step.id);
    if (!s) throw new Error(`step ${step.id} is missing its scripts`);
    return { ...step, doc: s.doc, break: s.break, check: s.check, solution: s.solution };
  });
  const files = bundle.files.map((f) => ({ path: f.path, content: Buffer.from(f.data, "base64"), mode: f.mode === 0o755 ? 0o755 : 0o644 }));
  return { ...raw, steps, setup: bundle.setup, boot: bundle.boot, files };
}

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
  return { ...raw, steps, setup: await text(join(dir, "setup.sh")), boot: await text(join(dir, "boot.sh")), files };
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
