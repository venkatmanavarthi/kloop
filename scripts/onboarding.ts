// Replays first-run setup from the start: `bun run onboarding`.
import { resolve } from "node:path";

const root = resolve(import.meta.dir, "..");
// The electron package's main export is the path to its binary.
const electron = require("electron") as unknown as string;

const proc = Bun.spawn([electron, root, "--onboarding"], { stdio: ["inherit", "inherit", "inherit"] });
process.exit(await proc.exited);
