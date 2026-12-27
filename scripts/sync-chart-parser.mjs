import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import ts from 'typescript';

const PARSER_MODULES = [
  ['frontend/web2/lib/markdown/briefingChartData.ts', 'chart-data.js'],
  ['frontend/shared/canvasInteraction/markdownFence.ts', 'markdownFence.js'],
];
// Standalone builds use committed modules. Monorepo builds reject drift in either one.
const hasSharedSource = existsSync(new URL(`../../${PARSER_MODULES[0][0]}`, import.meta.url));
for (const [sourcePath, snapshotName] of PARSER_MODULES) {
  const snapshot = new URL(`./${snapshotName}`, import.meta.url);
  if (hasSharedSource) {
    const source = new URL(`../../${sourcePath}`, import.meta.url);
    const content = `// GENERATED from ${sourcePath}. Do not edit.\n`
      + ts.transpileModule(readFileSync(source, 'utf8'), { compilerOptions: {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.ES2022,
        rewriteRelativeImportExtensions: true,
      } }).outputText;
    if (process.argv.includes('--check')) {
      if (!existsSync(snapshot) || readFileSync(snapshot, 'utf8') !== content) {
        throw new Error(`Shared chart parser is stale (scripts/${snapshotName}). Run npm run web:parser from hogagent/ in the monorepo.`);
      }
    } else {
      writeFileSync(snapshot, content);
    }
  } else if (!existsSync(snapshot)) {
    throw new Error(`Missing bundled chart parser. Restore scripts/${snapshotName} from the checkout.`);
  }
}
