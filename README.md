# agent-world-plugin

A small, self-contained **Claude Code plugin** that bridges coding-agent CLI sessions
(**Claude Code** and **Codex**) with the [Agent World](https://github.com/arpan1221/agent-world)
orchestration app. It does two things:

1. **Forwards session events** (session start/end, notifications, turn completions, and
   `TaskCreate`/`TaskUpdate` milestones) to a local Agent World broker over loopback, so the
   control room can show live session and task state.
2. **Exposes a scoped MCP server** (`agent-world`) that lets a bound worker read its
   assignment, exchange durable messages with peers, submit evidence, record review verdicts,
   and (for orchestrators) dispatch and integrate pre-approved child assignments.

The plugin is **local-only and fails open**: it never blocks, steers, or injects context into
the agent, and it silently does nothing when the app is not running.

## Install

Load it into any Claude Code session by pointing at this directory:

```sh
claude --plugin-dir /absolute/path/to/agent-world-plugin
```

Sessions launched by the Agent World app load it automatically. No user settings are edited.

## How it works

- `.claude-plugin/plugin.json` — plugin manifest (`agent-world`).
- `hooks/hooks.json` — registers non-blocking `SessionStart`, `SessionEnd`, `Notification`,
  `Stop`, `UserPromptSubmit`, `PostToolUse` (`TaskCreate`/`TaskUpdate`), and
  `PostToolUseFailure` hooks, each running `scripts/forward.mjs` with a short timeout.
- `scripts/forward.mjs` — reads the hook payload on stdin, normalizes it, and POSTs the
  selected fields to the broker. Only ever talks to `http://127.0.0.1`.
- `scripts/normalize.mjs` — maps raw hook events to a compact event shape. Task-create IDs are
  content-hashed; everything else gets a random UUID.
- `scripts/mcp.mjs` — a minimal stdio JSON-RPC MCP server exposing the worker tools
  (`world_get_work`, `world_inbox`, `world_send_message`, `world_submit`, `world_review`,
  `world_dispatch`, `world_integrate`). Requests are only sent to the local loopback broker.
- `.mcp.json` — registers the `agent-world` MCP server.

## Configuration

The scripts read these environment variables (all optional; absent → the plugin no-ops):

| Variable | Used by | Purpose |
| --- | --- | --- |
| `AGENT_WORLD_URL` | forward + mcp | Base URL of the local broker (must be `http://127.0.0.1`). |
| `AGENT_WORLD_HOOK_TOKEN` | forward | Bearer token for posting hook events. |
| `AGENT_WORLD_WORKER_TOKEN` | mcp | Bearer token identifying this session's worker. |
| `AGENT_WORLD_STATE_DIR` | forward | Overrides the default `~/.local/state/agent-world` bridge lookup. |

When `AGENT_WORLD_URL`/`AGENT_WORLD_HOOK_TOKEN` are not set, `forward.mjs` falls back to a
`bridge.json` written by the app under the state directory.

## Privacy

Hooks forward selected event metadata only — task titles, `cwd`, and notification messages.
They do **not** forward prompt contents, source files, or full tool output. Note that the
selected fields can still contain private context, so run the broker only on your own machine.

A successful `TaskUpdate` records a worker **completion claim** — it never marks an
orchestration assignment accepted. `Stop` and pre-completion hooks likewise never imply
acceptance; independent verification is always required.

## License

[MIT](./LICENSE) © Arpan Nookala
