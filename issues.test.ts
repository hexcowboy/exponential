import { expect, test } from "bun:test";
import { $ } from "bun";
import { mkdtemp, readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";

const repo = import.meta.dir;

async function runJson(script: string, args: string[], cwd: string) {
  const result = await $`bun ${resolve(repo, script)} ${args}`.cwd(cwd).quiet();
  return JSON.parse(result.stdout.toString());
}

test("issue command scripts create, validate, search, get, update, and delete issues", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "exponential-test-"));
  const root = join(cwd, "issues");

  const invalid = await $`bun ${resolve(repo, "create.ts")} --root ${root} --json ${JSON.stringify({ description: "missing title" })}`.cwd(cwd).quiet().nothrow();
  expect(invalid.exitCode).not.toBe(0);
  expect(JSON.parse(invalid.stderr.toString()).error).toContain("schema validation");

  const first = await runJson("create.ts", [
    "--root",
    root,
    "--json",
    JSON.stringify({
      title: "Fix search ranking",
      description: "Improve issue retrieval for agent workflows",
      labels: ["search"]
    })
  ], cwd);
  expect(first.issue.id).toStartWith("fix-search-ranking-");
  expect(first.possiblyRelatedIssues).toEqual([]);

  const second = await runJson("create.ts", [
    "--root",
    root,
    "--json",
    JSON.stringify({
      title: "Improve retrieval relevance",
      description: "Tune local issue semantic search for agents",
      labels: ["search", "rag"]
    })
  ], cwd);
  expect(second.possiblyRelatedIssues.length).toBeGreaterThanOrEqual(1);

  const search = await runJson("search.ts", ["--root", root, "--query", "agent retrieval ranking"], cwd);
  expect(search.results.length).toBeGreaterThanOrEqual(2);
  expect(search.results[0].score).toBeGreaterThan(0);

  const got = await runJson("get.ts", ["--root", root, "--id", first.issue.id], cwd);
  expect(got.title).toBe("Fix search ranking");

  const updated = await runJson("update.ts", [
    "--root",
    root,
    "--id",
    first.issue.id,
    "--json",
    JSON.stringify({ status: "in_progress", assignee: "agent-a" })
  ], cwd);
  expect(updated.issue.status).toBe("in_progress");
  expect(updated.issue.assignee).toBe("agent-a");

  const deleted = await runJson("delete.ts", ["--root", root, "--id", first.issue.id], cwd);
  expect(deleted.deleted).toBe(true);
  expect(existsSync(join(root, "data", `${first.issue.id}.json`))).toBe(false);

  const index = JSON.parse(await readFile(join(root, "index", "embeddings.json"), "utf8"));
  expect(index.model).toBe("BAAI/bge-small-en-v1.5");
  expect(index.dimension).toBe(384);
});
