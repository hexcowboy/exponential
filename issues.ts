#!/usr/bin/env bun
import Ajv2020 from "ajv/dist/2020";
import { type ErrorObject } from "ajv";
import { createHash, randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { hostname } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

type JsonObject = Record<string, unknown>;

type Issue = JsonObject & {
  $schema: string;
  id: string;
  title: string;
  description?: string;
  status: string;
  priority?: string;
  labels?: string[];
  assignee?: string | null;
  createdAt: string;
  updatedAt: string;
};

type EmbeddingRecord = {
  issueId: string;
  contentHash: string;
  vector: number[];
  updatedAt: string;
};

type EmbeddingIndex = {
  model: string;
  dimension: number;
  generatedAt: string;
  issues: EmbeddingRecord[];
};

type SearchResult = {
  issue: Issue;
  score: number;
};

type IssueLock = {
  issueId: string;
  agent: string;
  acquiredAt: string;
  expiresAt: string;
  ttlHours: number;
};

const MODEL_ID = "BAAI/bge-small-en-v1.5";
const QUERY_PREFIX = "Represent this sentence for searching relevant passages: ";
const DEFAULT_LIMIT = 5;
const DEFAULT_LOCK_TTL_HOURS = 8;
const currentFile = fileURLToPath(import.meta.url);
const here = dirname(currentFile);

type FeatureExtractionPipeline = (text: string, options: { pooling: "mean"; normalize: true }) => Promise<{ data: Float32Array }>;
type TransformersModule = {
  env: { allowLocalModels: boolean; allowRemoteModels: boolean };
  pipeline: (task: "feature-extraction", model: string) => Promise<unknown>;
};

let extractorPromise: Promise<FeatureExtractionPipeline> | undefined;

export async function runCliCommand(command: Command, argv: string[] = process.argv.slice(2)) {
  const args = parseArgs(argv);

  if (args.flags.help || args.flags.h) {
    printHelp();
    return;
  }

  const root = getIssueRoot(args.flags.root);

  if (commandNeedsEmbeddings(command) && needsRuntimeInstall()) {
    await installRuntimeDependencies();
    await reexec(argv);
    return;
  }

  try {
    switch (command) {
      case "create":
        await printJson(await createIssue(root, await readInputObject(args), args));
        return;
      case "get":
        await printJson(await getIssue(root, requireId(args)));
        return;
      case "update":
        await printJson(await updateIssue(root, requireId(args), await readInputObject(args)));
        return;
      case "start":
        await printJson(await startIssue(root, requireId(args), args));
        return;
      case "stop":
        await printJson(await stopIssue(root, requireId(args), await optionalInputObject(args)));
        return;
      case "search":
        await printJson(await searchCommand(root, args));
        return;
      case "delete":
        await printJson(await deleteIssue(root, requireId(args)));
        return;
      default:
        assertNever(command);
    }
  } catch (error) {
    if (error instanceof CliError) {
      console.error(JSON.stringify({ error: error.message, details: error.details ?? null }, null, 2));
      process.exit(1);
    }
    throw error;
  }
}

function parseArgs(argv: string[]) {
  const flags: Record<string, string | boolean> = {};
  const positionals: string[] = [];

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith("--")) {
      positionals.push(arg);
      continue;
    }

    const [rawKey, inlineValue] = arg.slice(2).split(/=(.*)/s, 2);
    const key = rawKey.trim();
    if (inlineValue !== undefined) {
      flags[key] = inlineValue;
      continue;
    }

    const next = argv[i + 1];
    if (next && !next.startsWith("--")) {
      flags[key] = next;
      i += 1;
    } else {
      flags[key] = true;
    }
  }

  return { flags, positionals };
}

function getIssueRoot(rootFlag: string | boolean | undefined) {
  if (typeof rootFlag === "string") {
    return resolve(process.cwd(), rootFlag);
  }

  const cwdBase = basename(process.cwd());
  const hereBase = basename(here);

  if (cwdBase === "issues") {
    return process.cwd();
  }

  if (hereBase === "issues" || hereBase === "dist") {
    return here;
  }

  return resolve(process.cwd(), "issues");
}

async function createIssue(root: string, input: JsonObject, args: ParsedArgs) {
  await ensureRoot(root);
  const existingIssues = await listIssues(root);
  const possiblyRelatedIssues = input.title
    ? await findRelated(root, issueSearchText(input), existingIssues, numberFlag(args.flags.limit, DEFAULT_LIMIT))
    : [];

  const now = new Date().toISOString();
  const issue: Issue = {
    ...input,
    $schema: "../schema.json",
    id: typeof input.id === "string" ? input.id : await uniqueIssueId(root, String(input.title ?? "issue")),
    title: String(input.title ?? ""),
    description: typeof input.description === "string" ? input.description : "",
    status: typeof input.status === "string" ? input.status : "todo",
    priority: typeof input.priority === "string" ? input.priority : "medium",
    labels: Array.isArray(input.labels) ? input.labels.map(String) : [],
    assignee: typeof input.assignee === "string" || input.assignee === null ? input.assignee : null,
    createdAt: typeof input.createdAt === "string" ? input.createdAt : now,
    updatedAt: now
  };

  await validateIssue(root, issue);
  await writeIssue(root, issue);
  await upsertEmbedding(root, issue);

  return {
    issue,
    possiblyRelatedIssues
  };
}

async function getIssue(root: string, id: string) {
  await ensureRoot(root);
  return readIssue(root, id);
}

async function updateIssue(root: string, id: string, patch: JsonObject) {
  await ensureRoot(root);
  const existing = await readIssue(root, id);
  const issue: Issue = {
    ...existing,
    ...patch,
    $schema: existing.$schema || "../schema.json",
    id: existing.id,
    createdAt: existing.createdAt,
    updatedAt: new Date().toISOString()
  };

  await validateIssue(root, issue);
  await writeIssue(root, issue);
  await upsertEmbedding(root, issue);

  return { issue };
}

async function startIssue(root: string, id: string, args: ParsedArgs) {
  await ensureRoot(root);
  const agent = stringFlag(args.flags.agent) ?? defaultAgent();
  const ttlHours = numberFlag(args.flags["ttl-hours"], DEFAULT_LOCK_TTL_HOURS);
  if (ttlHours <= 0) {
    throw new CliError("--ttl-hours must be greater than 0.");
  }

  const issue = await readIssue(root, id);
  const staleLock = await activeOrStaleLock(root, id);
  if (staleLock.active && staleLock.lock) {
    throw new CliError(`Issue is already locked by ${staleLock.lock.agent} until ${staleLock.lock.expiresAt}.`, staleLock.lock);
  }

  if (staleLock.lock) {
    await rm(lockPath(root, id), { force: true });
  }

  const now = new Date();
  const lock: IssueLock = {
    issueId: id,
    agent,
    acquiredAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + ttlHours * 60 * 60 * 1000).toISOString(),
    ttlHours
  };

  try {
    await writeFile(lockPath(root, id), `${JSON.stringify(lock, null, 2)}\n`, { flag: "wx" });
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "EEXIST") {
      const existing = await readLock(root, id);
      throw new CliError(`Issue is already locked by ${existing?.agent ?? "another agent"}.`, existing);
    }
    throw error;
  }

  const updated = await writeMergedIssue(root, issue, {
    status: "in_progress",
    assignee: agent
  });

  return {
    issue: updated,
    lock,
    replacedExpiredLock: Boolean(staleLock.lock)
  };
}

async function stopIssue(root: string, id: string, patch?: JsonObject) {
  await ensureRoot(root);
  const issue = await readIssue(root, id);
  const releasedLock = await readLock(root, id);
  await rm(lockPath(root, id), { force: true });

  const updated = patch ? await writeMergedIssue(root, issue, patch) : issue;

  return {
    issue: updated,
    releasedLock
  };
}

async function searchCommand(root: string, args: ParsedArgs) {
  await ensureRoot(root);
  const input = await optionalInputObject(args);
  const query = stringFlag(args.flags.query) ?? stringFlag(args.flags.q) ?? asString(input?.query);
  if (!query) {
    throw new CliError("Search requires --query or JSON input with a query field.");
  }

  const limit = numberFlag(args.flags.limit, asNumber(input?.limit) ?? DEFAULT_LIMIT);
  const results = await searchIssues(root, query, limit);
  return {
    query,
    results
  };
}

async function deleteIssue(root: string, id: string) {
  await ensureRoot(root);
  const issue = await readIssue(root, id);
  await rm(issuePath(root, id), { force: true });
  await rm(lockPath(root, id), { force: true });
  const index = await readEmbeddingIndex(root);
  index.issues = index.issues.filter((record) => record.issueId !== id);
  await writeEmbeddingIndex(root, index);

  return {
    deleted: true,
    issue
  };
}

async function findRelated(root: string, query: string, issues: Issue[], limit: number) {
  if (issues.length === 0) {
    return [];
  }
  const results = await searchIssues(root, query, limit, issues);
  return results.map((result) => ({
    ...result.issue,
    score: result.score
  }));
}

async function searchIssues(root: string, query: string, limit = DEFAULT_LIMIT, knownIssues?: Issue[]): Promise<SearchResult[]> {
  const issues = knownIssues ?? await listIssues(root);
  if (issues.length === 0) {
    return [];
  }
  await syncEmbeddingIndex(root, issues);
  const index = await readEmbeddingIndex(root);
  const queryVector = await embedText(`${QUERY_PREFIX}${query}`);
  const byId = new Map(issues.map((issue) => [issue.id, issue]));

  return index.issues
    .map((record) => {
      const issue = byId.get(record.issueId);
      if (!issue) {
        return undefined;
      }
      return {
        issue,
        score: cosineSimilarity(queryVector, record.vector)
      };
    })
    .filter((result): result is SearchResult => Boolean(result))
    .sort((a, b) => b.score - a.score)
    .slice(0, Math.max(1, limit));
}

async function syncEmbeddingIndex(root: string, issues: Issue[]) {
  const index = await readEmbeddingIndex(root);
  const nextRecords: EmbeddingRecord[] = [];
  const existing = new Map(index.issues.map((record) => [record.issueId, record]));

  for (const issue of issues) {
    const contentHash = hashText(issueSearchText(issue));
    const current = existing.get(issue.id);
    if (current?.contentHash === contentHash) {
      nextRecords.push(current);
      continue;
    }
    nextRecords.push(await embeddingRecord(issue, contentHash));
  }

  index.model = MODEL_ID;
  index.dimension = nextRecords[0]?.vector.length ?? index.dimension;
  index.generatedAt = new Date().toISOString();
  index.issues = nextRecords;
  await writeEmbeddingIndex(root, index);
}

async function upsertEmbedding(root: string, issue: Issue) {
  const index = await readEmbeddingIndex(root);
  const contentHash = hashText(issueSearchText(issue));
  const record = await embeddingRecord(issue, contentHash);
  const others = index.issues.filter((item) => item.issueId !== issue.id);
  const next: EmbeddingIndex = {
    model: MODEL_ID,
    dimension: record.vector.length,
    generatedAt: new Date().toISOString(),
    issues: [...others, record]
  };
  await writeEmbeddingIndex(root, next);
}

async function writeMergedIssue(root: string, existing: Issue, patch: JsonObject) {
  const issue: Issue = {
    ...existing,
    ...patch,
    $schema: existing.$schema || "../schema.json",
    id: existing.id,
    createdAt: existing.createdAt,
    updatedAt: new Date().toISOString()
  };

  await validateIssue(root, issue);
  await writeIssue(root, issue);
  await upsertEmbedding(root, issue);
  return issue;
}

async function embeddingRecord(issue: Issue, contentHash: string): Promise<EmbeddingRecord> {
  return {
    issueId: issue.id,
    contentHash,
    vector: await embedText(issueSearchText(issue)),
    updatedAt: new Date().toISOString()
  };
}

async function embedText(text: string) {
  const extractor = await getExtractor();
  const output = await extractor(text, { pooling: "mean", normalize: true });
  return Array.from(output.data as Float32Array, (value) => Number(value.toFixed(8)));
}

async function getExtractor() {
  extractorPromise ??= createExtractor();
  return extractorPromise;
}

async function createExtractor() {
  const transformers = await importTransformers();
  transformers.env.allowLocalModels = true;
  transformers.env.allowRemoteModels = true;

  try {
    return await transformers.pipeline("feature-extraction", MODEL_ID) as FeatureExtractionPipeline;
  } catch (error) {
    if (!isMissingNativeRuntime(error)) {
      throw error;
    }
    await installRuntimeDependencies();
    const retried = await importTransformers();
    retried.env.allowLocalModels = true;
    retried.env.allowRemoteModels = true;
    return await retried.pipeline("feature-extraction", MODEL_ID) as FeatureExtractionPipeline;
  }
}

async function importTransformers(): Promise<TransformersModule> {
  const localTransformers = localTransformersPath();
  if (!existsSync(localTransformers)) {
    await installRuntimeDependencies();
  }

  try {
    return await importLocalTransformers(localTransformers);
  } catch (error) {
    if (!isMissingModule(error)) {
      throw error;
    }
    await installRuntimeDependencies();
    return await importLocalTransformers(localTransformers);
  }
}

async function importLocalTransformers(localTransformers: string) {
  const importByPath = new Function("specifier", "return import(specifier)") as (specifier: string) => Promise<unknown>;
  return await importByPath(localTransformers) as TransformersModule;
}

async function installRuntimeDependencies() {
  if (!existsSync(join(here, "package.json"))) {
    throw new CliError("Missing package.json needed to install local embedding runtime dependencies.");
  }

  const install = Bun.spawn(["bun", "install", "--production"], {
    cwd: here,
    stdout: "ignore",
    stderr: "inherit"
  });
  const installExit = await install.exited;
  if (installExit !== 0) {
    throw new CliError("Failed to install local embedding runtime dependencies.");
  }

  const nativeInstallScript = join(here, "node_modules", "onnxruntime-node", "script", "install");
  if (existsSync(nativeInstallScript)) {
    const nativeInstall = Bun.spawn(["bun", nativeInstallScript], {
      cwd: here,
      stdout: "ignore",
      stderr: "inherit"
    });
    const nativeInstallExit = await nativeInstall.exited;
    if (nativeInstallExit !== 0) {
      throw new CliError("Failed to install local ONNX runtime files.");
    }
  }
}

function commandNeedsEmbeddings(command: Command) {
  return command === "create" || command === "search" || command === "update" || command === "start" || command === "stop";
}

function needsRuntimeInstall() {
  return !existsSync(localTransformersPath());
}

function localTransformersPath() {
  return join(here, "node_modules", "@huggingface", "transformers", "dist", "transformers.node.mjs");
}

async function reexec(argv: string[]) {
  const child = Bun.spawn([process.execPath, currentFile, ...argv], {
    cwd: process.cwd(),
    stdout: "inherit",
    stderr: "inherit",
    env: process.env
  });
  process.exit(await child.exited);
}

function isMissingModule(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  return (
    message.includes("Cannot find package") ||
    message.includes("Cannot find module") ||
    message.includes("ENOENT while resolving package") ||
    message.includes("@huggingface/transformers")
  );
}

function isMissingNativeRuntime(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  return message.includes("onnxruntime_binding.node") || message.includes("ONNXRuntime");
}

function issueSearchText(issue: Partial<Issue> | JsonObject) {
  const labels = Array.isArray(issue.labels) ? issue.labels.join(", ") : "";
  return [
    asString(issue.title),
    asString(issue.description),
    asString(issue.status),
    asString(issue.priority),
    labels,
    asString(issue.assignee)
  ].filter(Boolean).join("\n");
}

async function validateIssue(root: string, issue: Issue) {
  const schema = await readSchema(root);
  const ajv = new Ajv2020({ allErrors: true, strict: false });
  const validate = ajv.compile(schema);
  if (!validate(issue)) {
    throw new CliError("Issue failed schema validation.", formatAjvErrors(validate.errors ?? []));
  }
}

async function readSchema(root: string) {
  const path = join(root, "schema.json");
  if (!existsSync(path)) {
    if (existsSync(join(here, "schema.json"))) {
      await ensureRoot(root);
      await writeFile(path, await readFile(join(here, "schema.json"), "utf8"));
    } else {
      throw new CliError(`Missing schema.json at ${path}`);
    }
  }
  return JSON.parse(await readFile(path, "utf8"));
}

async function ensureRoot(root: string) {
  await mkdir(root, { recursive: true });
  await mkdir(join(root, "data"), { recursive: true });
  await mkdir(join(root, "index"), { recursive: true });
  await mkdir(join(root, "locks"), { recursive: true });
  const schemaPath = join(root, "schema.json");
  if (!existsSync(schemaPath) && existsSync(join(here, "schema.json"))) {
    await writeFile(schemaPath, await readFile(join(here, "schema.json"), "utf8"));
  }
}

async function listIssues(root: string) {
  const dataDir = join(root, "data");
  if (!existsSync(dataDir)) {
    return [];
  }

  const files = (await readdir(dataDir)).filter((file) => file.endsWith(".json")).sort();
  const issues: Issue[] = [];
  for (const file of files) {
    const issue = JSON.parse(await readFile(join(dataDir, file), "utf8")) as Issue;
    issues.push(issue);
  }
  return issues;
}

async function readIssue(root: string, id: string) {
  const path = issuePath(root, id);
  if (!existsSync(path)) {
    throw new CliError(`Issue not found: ${id}`);
  }
  return JSON.parse(await readFile(path, "utf8")) as Issue;
}

async function writeIssue(root: string, issue: Issue) {
  await ensureRoot(root);
  await writeFile(issuePath(root, issue.id), `${JSON.stringify(issue, null, 2)}\n`);
}

function issuePath(root: string, id: string) {
  const safeId = sanitizeId(id);
  if (safeId !== id) {
    throw new CliError(`Invalid issue id: ${id}`);
  }
  return join(root, "data", `${id}.json`);
}

function lockPath(root: string, id: string) {
  const safeId = sanitizeId(id);
  if (safeId !== id) {
    throw new CliError(`Invalid issue id: ${id}`);
  }
  return join(root, "locks", `${id}.json`);
}

async function readLock(root: string, id: string): Promise<IssueLock | null> {
  const path = lockPath(root, id);
  if (!existsSync(path)) {
    return null;
  }
  return JSON.parse(await readFile(path, "utf8")) as IssueLock;
}

async function activeOrStaleLock(root: string, id: string) {
  const lock = await readLock(root, id);
  if (!lock) {
    return { lock: null, active: false };
  }
  return {
    lock,
    active: Date.parse(lock.expiresAt) > Date.now()
  };
}

function defaultAgent() {
  return process.env.EXPONENTIAL_AGENT || process.env.USER || hostname() || "agent";
}

async function readEmbeddingIndex(root: string): Promise<EmbeddingIndex> {
  await ensureRoot(root);
  const path = embeddingIndexPath(root);
  if (!existsSync(path)) {
    return {
      model: MODEL_ID,
      dimension: 0,
      generatedAt: new Date(0).toISOString(),
      issues: []
    };
  }

  const index = JSON.parse(await readFile(path, "utf8")) as EmbeddingIndex;
  if (index.model !== MODEL_ID) {
    return {
      model: MODEL_ID,
      dimension: 0,
      generatedAt: new Date(0).toISOString(),
      issues: []
    };
  }
  return index;
}

async function writeEmbeddingIndex(root: string, index: EmbeddingIndex) {
  await ensureRoot(root);
  await writeFile(embeddingIndexPath(root), `${JSON.stringify(index, null, 2)}\n`);
}

function embeddingIndexPath(root: string) {
  return join(root, "index", "embeddings.json");
}

async function uniqueIssueId(root: string, title: string) {
  const slug = slugify(title) || "issue";
  for (let i = 0; i < 10; i += 1) {
    const id = `${slug}-${randomBytes(4).toString("hex")}`;
    if (!existsSync(issuePath(root, id))) {
      return id;
    }
  }
  throw new CliError("Could not generate a unique issue id.");
}

function slugify(text: string) {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
}

function sanitizeId(id: string) {
  return id.toLowerCase().replace(/[^a-z0-9._-]/g, "-");
}

function hashText(text: string) {
  return createHash("sha256").update(text).digest("hex");
}

function cosineSimilarity(a: number[], b: number[]) {
  let dot = 0;
  let aMag = 0;
  let bMag = 0;
  const length = Math.min(a.length, b.length);
  for (let i = 0; i < length; i += 1) {
    dot += a[i] * b[i];
    aMag += a[i] * a[i];
    bMag += b[i] * b[i];
  }
  if (aMag === 0 || bMag === 0) {
    return 0;
  }
  return Number((dot / (Math.sqrt(aMag) * Math.sqrt(bMag))).toFixed(6));
}

async function readInputObject(args: ParsedArgs): Promise<JsonObject> {
  const input = await optionalInputObject(args);
  if (!input) {
    throw new CliError("Expected --json or --file input.");
  }
  return input;
}

async function optionalInputObject(args: ParsedArgs): Promise<JsonObject | undefined> {
  const json = stringFlag(args.flags.json);
  const file = stringFlag(args.flags.file);

  if (json && file) {
    throw new CliError("Use either --json or --file, not both.");
  }
  if (json) {
    return parseJsonObject(json);
  }
  if (file) {
    return parseJsonObject(await readFile(resolve(process.cwd(), file), "utf8"));
  }
  return undefined;
}

function parseJsonObject(json: string): JsonObject {
  try {
    const value = JSON.parse(json);
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new CliError("JSON input must be an object.");
    }
    return value as JsonObject;
  } catch (error) {
    if (error instanceof CliError) {
      throw error;
    }
    throw new CliError("Invalid JSON input.");
  }
}

function requireId(args: ParsedArgs) {
  const id = stringFlag(args.flags.id) ?? args.positionals[0];
  if (!id) {
    throw new CliError("Expected --id <id>.");
  }
  return id;
}

function formatAjvErrors(errors: ErrorObject[]) {
  return errors.map((error) => ({
    path: error.instancePath || "/",
    message: error.message,
    params: error.params
  }));
}

function printHelp() {
  console.log(`Exponential

Usage:
  bun create.ts --json '{"title":"Fix search"}'
  bun get.ts --id <id>
  bun update.ts --id <id> --json '{"status":"done"}'
  bun start.ts --id <id> --agent <agent-name>
  bun stop.ts --id <id> --json '{"status":"done"}'
  bun search.ts --query "retrieval ranking"
  bun delete.ts --id <id>

Options:
  --root <path>     Issue root. Defaults to ./issues when run from a repo.
  --json <json>     JSON object input.
  --file <path>     JSON object input file.
  --limit <number>  Search result limit.
`);
}

async function printJson(value: unknown) {
  console.log(JSON.stringify(value, null, 2));
}

function stringFlag(value: string | boolean | undefined) {
  return typeof value === "string" ? value : undefined;
}

function numberFlag(value: string | boolean | undefined, fallback: number) {
  if (typeof value !== "string") {
    return fallback;
  }
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function asString(value: unknown) {
  return typeof value === "string" ? value : undefined;
}

function asNumber(value: unknown) {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

class CliError extends Error {
  details?: unknown;

  constructor(message: string, details?: unknown) {
    super(message);
    this.details = details;
  }
}

type ParsedArgs = ReturnType<typeof parseArgs>;
export type Command = "create" | "get" | "update" | "start" | "stop" | "search" | "delete";

function assertNever(value: never): never {
  throw new CliError(`Unknown command: ${String(value)}`);
}
