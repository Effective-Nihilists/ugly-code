# Agent pointer

This is an **ugly-app child app**. It has no `docker-compose.yml` and no `.env`. Infra (Postgres, NATS, storage, vector search) is provisioned by ugly.bot and reached over a WebSocket called the DataProxy.

Before doing infra / data / migration work:

1. **Run `npx ugly-app doctor`** — single-command diagnostic. It reports `.uglyapp` state, auth token presence, DataProxy connectivity, and pending migrations, plus the obvious next step.
2. **Read `node_modules/ugly-app/AGENTS.md`** — the framework's own agent guide. Covers the config model, CLI catalog, seed-script pattern (`bootstrapInfra()`), and common failure modes.

Everything a human or LLM agent needs to know about the framework is in those two places. Prefer them over grepping `node_modules/ugly-app/dist` source.

## Background task versions

Use the named ID from `shared/TaskBuilds.json` for task entries, task comparisons and the phone relay. The relay's `uiBuildId` field carries the index task ID. The index task calls the session proxy, so it declares that dependency in `.uglyapp`. Keep task IDs and prefixes aligned there.

Run `pnpm run build` before `pnpm run build:workers` and `pnpm run build:tasks`. Commit the generated `shared/TaskBuilds.json` alongside `shared/Build.ts`. A UI-only release should leave the task manifest unchanged. Never force a new task ID to match the web build.
