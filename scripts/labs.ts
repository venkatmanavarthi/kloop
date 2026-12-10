// Proves every lab works: `bun scripts/labs.ts [lab-id…]`.
// In a fresh container per lab, each step's broken state must fail its check, and its solution must
// pass it. Later steps build on the solved earlier ones, exactly as the app replays them.
// Needs a running Docker. Exits non-zero if any step misbehaves, so CI can gate on it.
import { resolve } from "node:path";
import { loadLabs, type Lab } from "../src/core/labs/catalog";
import * as docker from "../src/core/labs/docker";

const root = resolve(import.meta.dir, "..", "labs");
const only = process.argv.slice(2);

const { labs, errors } = await loadLabs(root);
for (const error of errors) console.error(`✗ ${error}`);
let failed = errors.length;

async function run(l: Lab, id: string, script: string) {
  return docker.exec(id, [l.shell, "-c", script], { workdir: l.workdir, env: [`LAB_DIR=${l.workdir}`], timeoutMs: 180_000 });
}

for (const l of labs.filter((l) => !only.length || only.includes(l.id))) {
  const name = `krackloop-labtest-${l.id}`;
  console.log(`\n${l.id} (v${l.version}, ${l.image})`);
  try {
    if (!(await docker.hasImage(l.image))) {
      console.log(`  pulling ${l.image}…`);
      await docker.pull(l.image, () => {});
    }
    await docker.remove(name);
    const id = await docker.run({
      name,
      image: l.image,
      workdir: l.workdir,
      labels: { "com.krackloop.labtest": l.id },
      memoryBytes: l.memoryMb * 1024 * 1024,
      privileged: l.privileged,
    });
    try {
      await docker.exec(id, ["mkdir", "-p", l.workdir]);
      if (l.files.length) await docker.putFiles(id, l.workdir, l.files);
      const setup = await run(l, id, l.setup);
      if (setup.code !== 0) throw new Error(`setup failed: ${setup.stderr || setup.stdout}`);
      for (const [i, step] of l.steps.entries()) {
        const label = `  ${i + 1}. ${step.id}`;
        const broke = await run(l, id, step.break);
        if (broke.code !== 0) throw new Error(`${label}: break.sh failed: ${broke.stderr || broke.stdout}`);
        const broken = await run(l, id, step.check);
        if (broken.code === 0) throw new Error(`${label}: the check passes before the fix`);
        if (!step.solution.trim()) throw new Error(`${label}: no solution.sh`);
        const solved = await run(l, id, step.solution);
        if (solved.code !== 0) throw new Error(`${label}: solution.sh failed: ${solved.stderr || solved.stdout}`);
        const fixed = await run(l, id, step.check);
        if (fixed.code !== 0) throw new Error(`${label}: the check fails after the solution: ${fixed.stdout}${fixed.stderr}`);
        console.log(`${label}  ✓  broken: ${broken.stdout.trim().split("\n")[0]}`);
      }
    } finally {
      await docker.remove(name);
    }
  } catch (error) {
    failed++;
    console.error(`  ✗ ${error instanceof Error ? error.message : String(error)}`);
  }
}

console.log(failed ? `\n${failed} problem(s).` : "\nAll labs pass.");
process.exit(failed ? 1 : 0);
