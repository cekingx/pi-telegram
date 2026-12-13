# pi-telegram

A long-running pi agent that lives on Telegram. One process, one service:
a `getUpdates` long-poll loop and one persistent pi `AgentSession` per chat,
both inside a single Node daemon. No inbound port, no webhook, no public host.

```
your Telegram ──► Telegram servers ──► daemon (VM, systemd)
                                          ├─ poll loop  (outbound HTTPS)
                                          └─ AgentSession (in-process)
                                               ├─ model API
                                               ├─ tools on the VM
                                               └─ history → JSONL on disk
```

## Behaviour

| Input | Effect |
|---|---|
| any text | prompt to the agent; streams into one live message, then the formatted answer |
| message mid-run | steers the running turn instead of racing it |
| `/new` | dispose the session, drop history, start fresh |
| `/status` | model, thinking level, session file, message count, tool count |
| `/abort` | stop the running turn |
| `/help`, `/start` | command list |
| `/reviewon HH:MM` | opt in to a daily review at that time (WIB, allowlisted private chat) |
| `/reviewoff` | pause daily review |
| any other user | silently ignored (allowlist) |

- One session per chat, persisted with `SessionManager` → survives restarts.
- Built-ins loaded like the CLI: `codemode`, `tool_search`, MCP (`~/.pi/agent/mcp.json`, e.g. amem).
- Skills from this repo's `.pi/skills/` are loaded into every chat (`telegram-format`:
  what the renderer emits, what Telegram rejects). User skills still load too.
- Persona: Antaboga, appended to pi's default system prompt (`src/persona.ts`).
- Secrets never leave the VM: the token comes from systemd's `EnvironmentFile`.

## Daily review

Put a user-approved deck in `review-deck.json` in the bot state directory (`AGENT_STATE_DIR`).
Each card has a stable lowercase ID and a vault-relative source. The bot reads the deck, not the vault.

```json
[
  {
    "id": "example",
    "question": "Why practice recalling before rereading?",
    "answer": "It shows what you can remember without looking at the source.",
    "source": "4_main-notes/Example.md"
  }
]
```

Reminders are off until enabled. Reply to the question to see the reference answer, then
reply to that answer with `easy` (review in 7 days) or `hard` (review tomorrow).
There is at most one scheduled send attempt per chat per WIB day. Missed minutes and
unacknowledged sends are not retried. Review state is stored in `review-state.json`.

Run the review tests after building with `node --test test/review.test.mjs`.

## Setup (on the VM)

```bash
git clone <this repo> && cd <repo>   # any path; install.sh bakes the real one into the unit
npm ci && npm run build
cp .env.example .env && $EDITOR .env     # token + your user id
```

Model credentials must exist on the VM for the `ubuntu` user (same as a normal pi install):
run `pi` once interactively and log in, or set the provider API key env var in `.env`.

## Run

Foreground (smoke test):

```bash
npm start        # → AMEM_HOOK_GATE=off:grade node dist/main.js
```

`npm start` and `npm run dev` already carry `AMEM_HOOK_GATE=off:grade`, so the
AMem hook grades but never blocks this process's tool calls.

As a service:

```bash
bash deploy/install.sh
systemctl --user status pi-telegram     # note: unit name is pi-telegram
journalctl --user -u pi-telegram -f
```

`deploy/install.sh` builds, creates the workspace, writes the unit with the
resolved `node` path, then `enable --now`. It needs `loginctl enable-linger $USER`
once so the service survives logout.

## Layout

```
src/config.ts    env + allowlist parsing (fails closed)
src/telegram.ts  Bot API client: getUpdates, send/edit, 429/5xx retry
src/format.ts    markdown → Telegram HTML, fence-aware chunking
src/stream.ts    throttled live-message editing, final render
src/agent.ts     Chat: session lifecycle, per-chat queue, steering
src/persona.ts   Antaboga system-prompt block
src/main.ts      poll loop, routing, commands
deploy/          systemd unit + installer
```
