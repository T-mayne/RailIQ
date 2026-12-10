/**
 * Reset local synthetic data. Phase 1 keeps all runtime state in memory, so the only
 * persistent artifacts are generated datasets under data/generated/ (git-ignored).
 *
 *   npm run reset
 */
import { existsSync, rmSync } from "node:fs";

const target = "data/generated";
if (existsSync(target)) {
  rmSync(target, { recursive: true, force: true });
  console.log(`Removed ${target}/ (synthetic generated datasets).`);
} else {
  console.log(`Nothing to reset: ${target}/ does not exist.`);
}
