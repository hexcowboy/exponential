import { copyFile, mkdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const dist = join(here, "dist");

await rm(dist, { recursive: true, force: true });
await mkdir(dist, { recursive: true });

const entrypoints = ["create", "get", "update", "start", "stop", "search", "delete"];

const result = await Bun.build({
  entrypoints: entrypoints.map((name) => join(here, `${name}.ts`)),
  outdir: dist,
  target: "bun",
  format: "esm",
  minify: false,
  sourcemap: "none",
  external: ["@huggingface/transformers"]
});

if (!result.success) {
  for (const log of result.logs) {
    console.error(log);
  }
  process.exit(1);
}

await copyFile(join(here, "schema.json"), join(dist, "schema.json"));
await copyFile(join(here, "README.md"), join(dist, "README.md"));
for (const name of entrypoints) {
  await rename(join(dist, `${name}.js`), join(dist, `${name}.ts`));
}
await writeFile(
  join(dist, ".gitignore"),
  `# Local runtime dependencies installed on first RAG use.
node_modules/

# Local model/runtime caches that may be created by Transformers.js,
# Hugging Face tooling, or future local-model workflows.
.cache/
.hf/
.huggingface/
models/

# Local package-manager and runtime noise.
bun.lock
bun.lockb
*.log
.DS_Store

# Keep issue state commit-friendly:
# - data/*.json
# - index/embeddings.json

# Ephemeral agent locks. These coordinate local work but should not be committed.
locks/
`
);
await writeFile(
  join(dist, "package.json"),
  `${JSON.stringify(
    {
      type: "module",
      private: true,
      dependencies: {
        "@huggingface/transformers": "^4.2.0"
      },
      trustedDependencies: ["onnxruntime-node", "protobufjs"]
    },
    null,
    2
  )}\n`
);

console.log("Built dist/");
