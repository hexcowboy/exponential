# Exponential

Linear for AI agents. This is a tiny local issue tracker: JSON issue files, a malleable `schema.json`, and local semantic search with no API key.

## Features

- Copy into a project and run with Bun
- Plaintext issue files that can be committed to git
- One JSON file per issue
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
- Run `bun issues/search.ts --query "<summary of the work>"`.
- If a relevant issue exists, read it with `bun issues/get.ts --id <id>`.
- If no relevant issue exists, create one with `bun issues/create.ts --json '{"title":"...","description":"...","labels":["agent"]}'`.
- Keep the selected or created issue id available for the current prompt/response cycle.

Stop hook:
- Update the selected issue with current status, notes, or changed fields using `bun issues/update.ts --id <id> --json '{...}'`.
- Create follow-up issues with `bun issues/create.ts` when new work is discovered.
- Keep issue JSON concise and useful for future agents.

All command output is JSON. Prefer the word "issue" over "task".
```

## Install An AI Tool

Give this prompt to an AI coding agent to make it install a tool definition for these scripts:

```text
Install a new local issue-management tool for this repo.

The tool should call the scripts in ./issues and expose create, get, update, search, and delete operations.

Commands:
- Create: `bun issues/create.ts --json '{"title":"...","description":"..."}'`
- Get: `bun issues/get.ts --id <id>`
- Update: `bun issues/update.ts --id <id> --json '{"status":"done"}'`
- Search: `bun issues/search.ts --query "..."`
- Delete: `bun issues/delete.ts --id <id>`

All command output is JSON. The tool should pass JSON objects through unchanged except when filling obvious defaults requested by the user.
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
  search.ts
  delete.ts
  package.json
  schema.json
  data/
    <issue-id>.json
  index/
    embeddings.json
```

`schema.json` is intentionally small. Edit it when your team needs extra required fields or local conventions.
