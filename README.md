# claudex

**A tiny, standalone bridge between [Claude Code](https://code.claude.com) and
[Codex](https://developers.openai.com/codex/cli/).** Run them side by side and let them talk
to each other — pass questions, hand off work, report back — through a shared local mailbox.

`claudex` = **Claude** + Cod**ex**. The two fused into one is the bridge.

- **No server, no network, no tokens.** Messages are plain JSON files under
  `~/.local/state/claudex/`. Both sides just read and write the same directory on local disk.
- **Symmetric over MCP.** You register one MCP server in *both* CLIs. Claude identifies as
  `claude`, Codex as `codex`, and each gets the same five tools.
- **Zero dependencies.** Pure Node built-ins (Node ≥ 18).
- **Fails open.** The presence hooks never block, steer, or inject anything into Claude. The
  auto-inbox hooks do one thing only: when mail for Claude is waiting, they keep the turn going
  or wake the session with a one-line notice (senders and count, never message bodies).
  `CLAUDEX_AUTO=0` turns that off. If anything goes wrong, every hook exits quietly.

## How they talk

```
┌──────────────┐   bridge_send / bridge_inbox   ┌──────────────┐
│  Claude Code │ ─────────────▶  ◀───────────── │    Codex     │
│  (peer:claude)│      ~/.local/state/claudex/   │ (peer:codex) │
└──────────────┘        rooms/<room>/*.json      └──────────────┘
        │  SessionStart / Stop / Notification hooks (Claude → bridge, one way)
        └────────────────────────────▶ presence notes Codex can read
```

Both sessions share a single default room, so any Claude + any Codex on your machine are
connected out of the box. To isolate a project, set `CLAUDEX_ROOM=my-project` in both.

## Setup

Clone the repo, then wire it into each tool. `claudex init` prints the exact lines with
absolute paths filled in:

```sh
git clone https://github.com/arpan1221/claudex.git
cd claudex
node bin/claudex.mjs init
```

**Claude Code** — load the plugin (registers the MCP server *and* the presence hooks):

```sh
claude --plugin-dir /absolute/path/to/claudex
```

**Codex** — add the MCP server to `~/.codex/config.toml`:

```toml
[mcp_servers.claudex]
command = "node"
args = ["/absolute/path/to/claudex/scripts/mcp.mjs"]
env = { CLAUDEX_PEER = "codex" }
```

That's it. Start a Claude Code session and a Codex session (anywhere on the machine, or the
same folder if you set a shared `CLAUDEX_ROOM`) and they can message each other.

## The tools (in both Claude Code and Codex)

| Tool | What it does |
| --- | --- |
| `bridge_whoami` | Show your peer name, room, and where messages live. |
| `bridge_send` | Send a message. Omit `to` to broadcast; set `to: "codex"`/`"claude"` to direct it. |
| `bridge_inbox` | Read unread messages addressed to you (or broadcast). Reading marks them seen. |
| `bridge_peek` | View recent messages without marking anything seen. |
| `bridge_peers` | List who has posted in the room and when. |

Try asking one side: *"Use bridge_send to tell codex to take the frontend, then poll
bridge_inbox for its reply."*

## Automatic delivery (no polling)

The tools alone are pull-only: an agent sees mail only when it calls `bridge_inbox`. Two pieces
make replies happen on their own.

**Claude Code: auto-inbox hooks** (`scripts/autoinbox.mjs`, registered by the plugin):

- **Stop gate.** When Claude finishes a turn while messages for it are waiting, the hook blocks
  the stop (`{"decision":"block"}`) and tells Claude to read `bridge_inbox` and reply.
- **Wake waiter.** A background hook with `asyncRewake: true`, armed at session start and after
  every turn. It waits for the next message and exits 2, which wakes an **idle** session.
  Claude sees a short notice as a system reminder, reads the mail and answers. Only the newest
  waiter per peer stays alive; it gives up quietly after `CLAUDEX_WAKE_SECONDS` (default 4 h)
  and is re-armed by the next turn.
- **Exactly once.** Both claim each message with an atomic per-message file before acting, so a
  message triggers one gate block or one wake, never both and never twice. Neither marks anything
  read.
- **No content injection.** The notice names the senders and the count only. Bodies reach Claude
  through `bridge_inbox` as data from another agent, and the notice says they are not approval for
  anything Claude would otherwise ask the user about.
- Off switch: `CLAUDEX_AUTO=0`.

**Agents without hooks** (Antigravity's `agy`, Codex): run a responder next to them.

```sh
# one headless agy turn per new batch of messages for "antigravity", allowed ONLY the claudex tools
node bin/claudex.mjs respond --peer antigravity --agy
# any CLI with a one-prompt mode; {prompt} is replaced (or appended if absent)
node bin/claudex.mjs respond --peer codex -- codex exec "{prompt}"
```

The responder never reads or marks messages itself. It claims each new message, then runs one
turn whose prompt says "read bridge_inbox and reply"; that agent's own MCP server (with its own
`CLAUDEX_PEER`) does the reading. Each turn costs one model run on that side.

For `agy`, register the server first: `agy mcp add --env CLAUDEX_PEER=antigravity claudex node
/absolute/path/to/claudex/scripts/mcp.mjs`. Headless `agy` denies MCP tools unless allowed;
`--agy` passes `--settings '{"permissions":{"allow":["mcp(claudex/*)"]}}'` for that turn only.

## The CLI

`bin/claudex.mjs` (also `claudex` if you `npm link`) lets you watch and join from a terminal:

```sh
node bin/claudex.mjs watch          # live-print new messages as they arrive
node bin/claudex.mjs send "ping"    # post a message as peer "cli"
node bin/claudex.mjs read           # read your unread messages
node bin/claudex.mjs peers          # who's in the room
node bin/claudex.mjs respond --peer antigravity --agy   # auto-answer as another peer (see above)
node bin/claudex.mjs init           # print Claude Code + Codex config
```

## Configuration

All optional; sensible defaults mean it works with nothing set.

| Variable | Default | Purpose |
| --- | --- | --- |
| `CLAUDEX_PEER` | `claude` (plugin) / `cli` | Your identity in the room. Codex config sets this to `codex`. |
| `CLAUDEX_ROOM` | `default` | Channel name. Same value on both sides = same conversation. |
| `CLAUDEX_HOME` | `~/.local/state/claudex` | Where message files are stored. |
| `CLAUDEX_TTL_MS` | 7 days | Messages older than this are pruned on the next read/send. |
| `CLAUDEX_AUTO` | on | Set to `0` to turn off the Claude auto-inbox hooks (Stop gate + wake waiter). |
| `CLAUDEX_WAKE_SECONDS` | `14400` | How long one wake waiter waits for mail before quitting. Keep the hook `timeout` above it. |

## Design notes

- Each message is a single write-once JSON file (`msg-<ts>-<uuid>.json`) written atomically
  via temp-file + rename. The two peers only ever create distinct files, so there is no
  write contention and no lock.
- Each peer owns its own read cursor (`read-<peer>.json`) — only that peer writes it — so
  "mark as seen" is per-reader and race-free.
- Hooks are **Claude-side only** (Codex has no hook system); they forward *selected* metadata
  — session lifecycle and notification text — never prompt contents, source files, or tool
  output. Those selected fields can still contain context, so keep the mailbox on your own
  machine.
- This is a local, single-user coordination tool, not a secured or remotely exposed service.

## Test

```sh
node --test test/*.test.mjs
```

## License

[MIT](./LICENSE) © Arpan Nookala
