import { rmSync } from 'node:fs';

// tsc does not remove outputs of deleted sources. Limit cleanup to the retired
// bundled extension and obsolete tests. Leave installed Skills and user settings alone.
rmSync(new URL('../dist/src/extensions/memory/', import.meta.url), { recursive: true, force: true });
for (const suffix of ['js', 'js.map', 'd.ts', 'd.ts.map']) {
  rmSync(new URL(`../dist/test/extensions/memory.test.${suffix}`, import.meta.url), { force: true });
  rmSync(new URL(`../dist/test/skills/tech-indicators.test.${suffix}`, import.meta.url), { force: true });
}
