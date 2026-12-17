// Bundles the API and worker Lambdas to dist/lambda/<name>/index.mjs (Terraform zips each directory).
import { rmSync } from "node:fs";
import { build } from "esbuild";

rmSync("dist/lambda", { recursive: true, force: true });
for (const name of ["api", "worker"]) {
  await build({
    entryPoints: [`src/lambda/${name}.ts`],
    outfile: `dist/lambda/${name}/index.mjs`,
    bundle: true,
    platform: "node",
    target: "node22",
    format: "esm",
    sourcemap: true,
    minify: true,
    // AWS SDK bundled too (not the runtime's copy), so the deployed SDK is the tested one.
    tsconfig: "tsconfig.json",
    // ESM bundles of CommonJS deps need require().
    banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
    logLevel: "warning",
  });
  console.log(`built dist/lambda/${name}/index.mjs`);
}
