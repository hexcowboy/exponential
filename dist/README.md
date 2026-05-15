# Exponential

Linear for AI agents. This is a tiny local issue tracker: JSON issue files, a malleable `schema.json`, and local semantic search with no API key.

## Features

- Copy into a project and run with Bun
- Plaintext issue files that can be committed to git
- One JSON file per issue
- Agent work locks for parallel local agents
- Schema-validated creates and updates
- Local RAG search with `BAAI/bge-small-en-v1.5`
- Plaintext embedding index in `index/embeddings.json`

## Install

Download or copy the repository `dist/` folder into your project as `./issues/`.

```sh
mkdir -p issues
curl -L https://github.com/hexcowboy/exponential/archive/refs/heads/main.tar.gz \
  | tar -xz --strip-components=2 -C issues exponential-main/dist
```

Then run:

```sh
bun issues/create.ts --json '{"title":"Add login","description":"Build the first auth flow"}'
```

The first `create.ts` or `search.ts` run installs local embedding runtime files into `issues/node_modules` and downloads the model through Transformers.js. No API key is needed. The included `.gitignore` keeps runtime dependencies, model caches, and logs out of project commits while allowing issue JSON and `index/embeddings.json` to be committed.

## Install An AI Agent Hook

Give this prompt to an AI coding agent to make it install Start/Stop hooks in your agent environment:

```text
Install new Start and Stop hooks for this repo.

The repo has local issue scripts in ./issues. Use those scripts to track work.

Important timing:
- The Start hook must run before handling each user message/prompt, not only when a brand-new chat conversation begins.
- The Stop hook must run after the agent finishes responding to each user message/prompt, not only when the whole chat conversation ends.

Start hook:
- Summarize the user's current requested work.
- Decide whether the request needs an issue. Create or claim an issue only for substantive code, documentation, design, research, or project work that should be tracked across turns.
- Do not create or claim an issue for questions, explanations, git-only operations like committing or checking status, deploys, command runs, environment checks, status updates, or other operational prompts where there is no new trackable work item.
- If the request does not need an issue, skip the remaining Start hook steps and record that there is no issue id for the current prompt/response cycle.
- Run `bun issues/search.ts --query "<summary of the work>"`.
- If a relevant issue exists, read it with `bun issues/get.ts --id <id>`.
- If no relevant issue exists and the request needs an issue, create one with `bun issues/create.ts --json '{"title":"...","description":"...","labels":["agent"]}'`.
- Claim the selected or created issue with `bun issues/start.ts --id <id> --agent "<agent-name>"`.
- If `start.ts` says the issue is already locked, choose or create a different issue unless the lock has expired.
- Keep the selected or created issue id available for the current prompt/response cycle.

Stop hook:
- If no issue id was selected for the current prompt/response cycle, do not create, update, or stop an issue.
- Release the lock with `bun issues/stop.ts --id <id> --json '{...}'`.
- Put any final status, notes, or changed fields in the JSON passed to `stop.ts`.
- Create follow-up issues with `bun issues/create.ts` only when new trackable work is discovered.
- Keep issue JSON concise and useful for future agents.

All command output is JSON. Prefer the word "issue" over "task".
```

## Install An AI Tool

Give this prompt to an AI coding agent to make it install a tool definition for these scripts:

```text
Install a new local issue-management tool for this repo.

The tool should call the scripts in ./issues and expose create, get, update, start, stop, search, and delete operations.

Commands:
- Create: `bun issues/create.ts --json '{"title":"...","description":"..."}'`
- Get: `bun issues/get.ts --id <id>`
- Update: `bun issues/update.ts --id <id> --json '{"status":"done"}'`
- Start work and lock: `bun issues/start.ts --id <id> --agent "<agent-name>"`
- Stop work and unlock: `bun issues/stop.ts --id <id> --json '{"status":"done"}'`
- Search: `bun issues/search.ts --query "..."`
- Delete: `bun issues/delete.ts --id <id>`

All command output is JSON. The tool should pass JSON objects through unchanged except when filling obvious defaults requested by the user. `update.ts` and `stop.ts --json` use shallow merge semantics: provided top-level keys overwrite existing values, omitted keys are preserved, `id` and `createdAt` are preserved, and arrays/objects replace the previous value rather than appending.
```

## Command Guide

Create an issue:

```sh
bun issues/create.ts --json '{"title":"Fix ranking","description":"Improve related issue search","priority":"high","labels":["search"]}'
```

Create from a file:

```sh
bun issues/create.ts --file new-issue.json
```

Get an issue:

```sh
bun issues/get.ts --id fix-ranking-abc12345
```

Update an issue:

```sh
bun issues/update.ts --id fix-ranking-abc12345 --json '{"status":"in_progress","assignee":"agent-a"}'
```

`update.ts` shallow-merges the JSON object into the existing issue. It overwrites provided top-level keys, preserves omitted keys, preserves `id` and `createdAt`, and replaces arrays/objects instead of appending to them.

Start work and lock an issue:

```sh
bun issues/start.ts --id fix-ranking-abc12345 --agent agent-a
```

`start.ts` creates `locks/<issue-id>.json`, sets `status` to `in_progress`, and sets `assignee` to the agent. Locks expire after 8 hours by default. Override that with:

```sh
bun issues/start.ts --id fix-ranking-abc12345 --agent agent-a --ttl-hours 2
```

Stop work and release the lock:

```sh
bun issues/stop.ts --id fix-ranking-abc12345 --json '{"status":"done"}'
```

`stop.ts` removes the lock and optionally shallow-merges the provided JSON into the issue.

Search issues:

```sh
bun issues/search.ts --query "ranking bug in retrieval"
```

Delete an issue:

```sh
bun issues/delete.ts --id fix-ranking-abc12345
```

Use a different issue root:

```sh
bun issues/search.ts --root ./other-issues --query "auth"
```

## Files

```text
issues/
  .gitignore
  create.ts
  get.ts
  update.ts
  start.ts
  stop.ts
  search.ts
  delete.ts
  package.json
  schema.json
  data/
    <issue-id>.json
  index/
    embeddings.json
  locks/
    <issue-id>.json
```

`schema.json` is intentionally small. Edit it when your team needs extra required fields or local conventions.
