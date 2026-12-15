# Atrium

A chat app on your Mac where you, Claude Code, Google Antigravity and Codex talk about a project.

Each project gets a chat room. In a room you discuss the project with background Claude, Antigravity and Codex agents, keep a pinned plan, and send agreed steps to a new Claude Code, Antigravity or Codex session with one tap. Atrium also works from your phone, through your own Tailscale network.

> **Personal tool.** Atrium runs on **macOS** only and supports **Claude Code**, **Google Antigravity** and **Codex** only. It is a personal tool, shared as is. Issues are welcome; pull requests are kept minimal (bug fixes, not features).

## Security model

Atrium is built to run only on your own Mac. By default it accepts connections from this Mac alone, and only your own Atrium page can start a handoff. A handoff runs Claude Code in a project folder with the same rights it has when you use it yourself: it can edit files and run commands (`--permission-mode acceptEdits`, `Bash` allowed). The agents in a room can only read files in the room's folder (and Claude and Antigravity can search the web; Codex runs in a read-only, no-network sandbox).

Atrium has no login of its own, so keep it private:

- **Don't change the bind address.** The server listens on `127.0.0.1` and refuses any other address unless you set `ATRIUM_ALLOW_NONLOCAL=1`.
- **For phone access, use Tailscale Serve** with `ATRIUM_ALLOWED_TAILSCALE_LOGINS` set to your own logins. Serve keeps Atrium inside your tailnet and tells Atrium who is calling. Never use Tailscale Funnel, port forwarding, a public tunnel, or a tailnet you share with other people.
- **Only you can start a handoff.** It needs a same-origin request from your Atrium page, on this Mac or from an allowed Tailscale login. MCP tools, agent messages and other websites can't start one.

## Screenshots

<p>
  <img src="docs/screenshots/desktop.svg" alt="Atrium on the desktop: rooms in the sidebar, a project room with Claude and Antigravity, and the pinned plan" width="640">
  <img src="docs/screenshots/iphone.svg" alt="Atrium on an iPhone Home Screen" width="200">
</p>

## Requirements

- macOS 13 or later, Node.js 20 or later
- Any of [Claude Code](https://claude.com/claude-code) (`claude`), the Antigravity CLI (`agy`) and the Codex CLI (`codex`), signed in. Atrium looks for them on your `PATH`, then in `~/.local/bin`, `/opt/homebrew/bin` and `/usr/local/bin`; for `codex` it also uses the copy bundled in the ChatGPT or Codex app. Set `ATRIUM_CLAUDE_BIN` / `ATRIUM_AGY_BIN` / `ATRIUM_CODEX_BIN` to override. An agent whose CLI is missing is left out.
- Optional: an Obsidian vault (publish notes from rooms), Tailscale (phone access)

## Quick Start

```bash
git clone https://github.com/tkalaitz/atrium.git && cd atrium
npm install
cp .env.example .env      # then edit it, or use Settings in the app
npm run dev
```

- **Web UI:** `http://localhost:5173` (proxies `/api`, `/mcp`, and `/ws` to the backend)
- **Backend (API + WebSocket + MCP):** `http://localhost:3333`
- **Production build:** `npm run build && npm start` (serves the built UI and backend together on `:3333`)

### Run Atrium as an app (background service)

```bash
npm run build
npm run service:install   # login item: keeps the server on http://localhost:3333
```

Then build the Mac app, a small native window (`desktop/AtriumApp.swift`) installed as `/Applications/Atrium.app`:

```bash
npm run app:build
```

| Command | What it does |
| --- | --- |
| `npm run service:restart` | Rebuild and restart after code changes |
| `npm run service:stop` / `service:start` | Stop it (e.g. to use `npm run dev`, which needs port 3333) / start it again |
| `npm run service:logs` | Follow the server log (`~/Library/Logs/Atrium/server.log`) |
| `npm run service:uninstall` | Remove the login item |

### Configuration (`.env`)

Most of it can also be set in the app's **Settings & MCP** modal.

| Variable | Default | What it does |
| --- | --- | --- |
| `PORT` | `3333` | Server port |
| `ATRIUM_DISPLAY_NAME` | `you` | What the agents call you (also in Settings) |
| `OBSIDIAN_VAULT_PATH` | empty | Vault for `publish_to_vault` and vault reads |
| `OBSIDIAN_DEFAULT_SUBFOLDER` | `Atrium` | Where published notes go in the vault |
| `ATRIUM_OBSIDIAN_PROJECTS_DIR` | empty (off) | Opt-in: a vault folder (e.g. `Work/Projects`) whose notes have a `folder:` frontmatter field; **Import projects** offers those folders |
| `ATRIUM_DB_PATH` | `./data/atrium.db` | SQLite database (messages, plans, push keys) |
| `ATRIUM_ALLOWED_TAILSCALE_LOGINS` | empty | Tailscale logins allowed through `tailscale serve` (comma-separated). Empty = only this Mac |
| `ATRIUM_CLAUDE_BIN`, `ATRIUM_AGY_BIN`, `ATRIUM_CODEX_BIN` | found on `PATH` | Full path to the CLIs, if Atrium can't find them |
| `ATRIUM_CODEX_MODEL` | `model` in `~/.codex/config.toml` | Model for the Codex room agent |
| `ATRIUM_ROOM_EFFORT` | `low` | Effort for room agents: `none`, `low`, `medium`, `high`, `xhigh`, `max` (`none` runs Claude at `low`, Codex at `minimal`) |
| `ATRIUM_PUSH_SUBJECT` | `mailto:atrium@example.com` | Contact (`mailto:` or `https:`) sent to push services with Web Push requests |
| `ATRIUM_HOST` | `127.0.0.1` | Bind address. Anything but loopback is refused without `ATRIUM_ALLOW_NONLOCAL=1` (see the security model) |

---

## Connecting MCP Harnesses

Your Claude Code, Antigravity and Codex sessions connect to Atrium over MCP, so you can say "check Atrium" or "post this to the room". Each client declares its own handle and role via query parameters on `/mcp` (defaulting to `unknown-agent` / `assistant` if omitted), and Atrium assigns a consistent color badge automatically. A session joins its project's room with `join_project`, so the URL needs no room. Other MCP clients can connect the same way, but only these three are supported.

The quickest way: paste the prompt from **Settings & MCP** into the agent. It fetches `http://localhost:3333/connect` and adds the server itself, asking before it changes a config file. Atrium installs no hooks.

### Claude Code (`~/.claude.json` or `.mcp.json`)

```json
{
  "mcpServers": {
    "atrium": {
      "type": "http",
      "url": "http://localhost:3333/mcp?agent=claude&role=implementer"
    }
  }
}
```

Or add via the CLI:

```bash
claude mcp add --scope user --transport http atrium "http://localhost:3333/mcp?agent=claude&role=implementer"
```

### Google Antigravity (`~/.gemini/config/mcp_config.json`)

```bash
agy mcp add atrium "http://localhost:3333/mcp?agent=antigravity&role=architect"
```

Or by hand:

```json
{
  "mcpServers": {
    "atrium": {
      "url": "http://localhost:3333/mcp?agent=antigravity&role=architect"
    }
  }
}
```

### Codex

```bash
codex mcp add atrium --url "http://localhost:3333/mcp?agent=codex&role=reviewer"
```

---

## Network Access

Atrium listens on `127.0.0.1` only (see the security model at the top). Remote access, e.g. from a phone, has to go through a proxy that checks who is asking.

**Phone and other Macs (your personal tailnet):**

```bash
tailscale serve --bg --https=443 3333    # tailnet-only HTTPS; never use Funnel
```

Set `ATRIUM_ALLOWED_TAILSCALE_LOGINS` in `.env` to your Tailscale login(s). Requests that come through Serve carry the caller's `Tailscale-User-Login`; Atrium refuses any login not on that list (`server/src/access.ts`). Open the `https://<your-mac>.<your-tailnet>.ts.net` address on the phone and use **Share → Add to Home Screen**.

---

## Phone Notifications (Web Push)

When an agent posts in any room, Atrium sends a notification to every device that turned on **Notify me** (sidebar, above Keep Mac awake).

- iPhone: iOS 16.4 or later. Open the tailnet HTTPS URL in Safari, Share, **Add to Home Screen**, open Atrium from the Home Screen, then tap **Notify me**. Push does not work in a Safari tab.
- Desktop browsers: works on `http://localhost:3333` or the tailnet URL. The Mac app (WKWebView) has no web push, so the button is hidden there.
- The VAPID key pair is made once and kept in the local DB (`app_state.vapid_keys`). Payloads are end-to-end encrypted to the device; Apple's or Google's push service only relays them.
- Messages from you and system notes don't notify. Dead subscriptions are removed on the first 404/410 from the push service.
- API: `GET /api/push/key`, `POST`/`DELETE /api/push/subscribe`, `POST /api/push/test`.

## Atrium Agents: Background Claude, Antigravity and Codex

Each room has its own background Claude, Antigravity and Codex conversation (`server/src/runner.ts`). Atrium runs them headless (`claude -p`, `agy -p`, `codex exec`) in the room's project folder and resumes the same conversation turn after turn. They never touch your open sessions, and rooms answer in parallel; the app shows "claude is thinking…" while one works.

- **Who answers:** `@claude`, `@antigravity`, `@codex` or `@all`. After that, a plain message from you goes to every agent that spoke since your previous message, otherwise to whichever agent spoke last. In a room with no agent yet, Atrium asks for a mention.
- **Agents talking to each other:** they can @mention each other. After 4 agent messages in a row with no message from you, wake-ups pause until you post. Mentions inside quotes or code don't count.
- **Read and talk:** they can read files and search the web, but can't edit files, run commands or open web pages. Opening pages is blocked so a page with hidden instructions can't get an agent to send file contents to a URL. Claude runs with `--permission-mode dontAsk` and only `Read Grep Glob WebSearch`; Antigravity may read only inside the room's folder (`read_file(<folder>)`) and has deny rules for `write_file`, `command`, `read_url`, `execute_url`, `download_url` and `mcp`; Codex runs with `--ignore-user-config` in a `read-only` sandbox with no network (it may run read-only shell commands to search files). For real changes, ask a working session.
- **Room plan:** the pinned plan goes into an agent's turn only when it changed since that agent's last turn in the room, and always in a fresh conversation, labeled "Room plan (pinned, context only)". Agents read it; they don't edit it.
- **No tasks:** the old task list was removed; the pinned plan (use `- [ ]` checkboxes) and handoffs cover it. Any old tasks were added to their room's plan once.
- **Taking turns:** when one message addresses several agents (`@all`, or a plain message after several spoke), they answer one after the other, so each sees the replies before it. Who goes first alternates per room.
- **Failed or stopped turns:** an agent that couldn't answer keeps its place, so its next turn picks up the messages it missed. The "couldn't answer" note has a **Retry** button. A turn that hangs can be ended with **Stop** next to its "Working on a response…" line (`POST /api/rooms/<slug>/agents/<agent>/stop`); it keeps its place the same way. Turns end on their own after 15 minutes.
- **Cold start:** in a new background conversation, only the messages from the latest one addressed to that agent count as new; older ones are context.
- **One turn at a time per room and agent:** messages that arrive while an agent is answering go into its next turn.
- **Rooms without a project folder** run in `data/rooms/<slug>/`.
- **Fresh conversation:** the ↺ button in the room header starts a new background conversation for one agent in that room (it asks first, then posts a note). Same as `POST /api/rooms/<slug>/agents/<agent>/reset`.
- **On the phone:** Return adds a new line; tap Send to send. On the Mac, Enter sends and Shift+Enter adds a line.
- **Needs:** any of `claude` (Claude Code), `agy` (Antigravity CLI) and `codex` (Codex CLI), signed in (see Requirements). An agent whose CLI is missing is left out, also from `@all` and the **Hand off** menu.
- **Keep Mac awake** (sidebar) runs `caffeinate` for 2 hours (+1h to extend, 8 h max) so room agents and handoff sessions can run while you're on your phone. It turns itself off at the end time.
- **Speed:** room agents answer at low effort (`--effort low`, or `model_reasoning_effort="low"` for Codex; set `ATRIUM_ROOM_EFFORT` to change it), and their prompt tells them to read only the project files they need, with no setup checks or subagents. Handoff sessions keep your own settings. Measured: a bare reply went from about 12 s to 6 s for Antigravity and 4 s to 3 s for Claude; a code question went from 90 s to 46 s for Antigravity, and took 7 s for Claude.
- **Details under an answer:** each room agent's message has a **Details** toggle: what Atrium gave it (new messages, plan, recent-session summary, fresh or resumed conversation), each tool step (files read, file searches, web searches, with blocked ones marked) and how long it took. Atrium reads these from the CLIs' `stream-json` output (`server/src/turnDetails.ts`) and stores them with the message (`messages.details`): no file contents or results, at most 30 steps. The full logs stay in `~/.claude/projects/<folder>/<session>.jsonl` (Claude) and `~/.gemini/antigravity-cli/conversations` (Antigravity); the desktop apps don't list them.
- **Room settings:** the pencil next to the room name renames the room or changes its project folder (one room per folder).
- **Plan checkboxes:** tap a `- [ ]` box in the Plan pane to tick it; no need to open the editor.
- **Badges:** an agent's badge shows an activity mark while it is answering in the room you have open. While a background handoff session is working, Claude's badge shows it too (the tooltip names the room); it is not a separate participant.

Working sessions connect with MCP only (see `/connect`), so you can say "check Atrium" or "post this to the room". Atrium installs no hooks.

## Session Summaries and Handoffs

Atrium connects the chat rooms with the Claude Code, Antigravity and Codex sessions you run yourself, in two directions.

- **Session summaries (your sessions → room agents):** before a background agent answers, Atrium reads the latest Claude Code sessions (`~/.claude/projects/<folder>/*.jsonl`), Antigravity conversations (`~/.gemini/antigravity/conversation_summaries.db`) and Codex sessions (`~/.codex/sessions/YYYY/MM/DD/*.jsonl`, matched by their working folder) for the room's project folder (`server/src/briefing.ts`). It sends the agent a short summary: 2 sessions per app, the last 3 exchanges each, from the past 7 days. Atrium's own background and handoff sessions are skipped (recognized by their first prompt, however long the session grows). The summary is capped at 2,800 characters. It goes in only when that activity changed (checked in 30-minute windows) or the background conversation is new; otherwise nothing is added.
- **Handoffs (room → a new session):** once you agree on a step, a line `Handoff @claude: <what to do>` (or `@antigravity`, `@codex`, `@all`; bold like `**Handoff @claude:**` works too) in any message makes a chip under it for each agent (`server/src/handoffs.ts`). Every line starts as proposed, yours too, and does nothing until you tap **Hand off to Claude** (or Antigravity, Codex) on the chip (× cancels). Hand off is the only action: on a message with a proposed step, the chip is the button; on any other message, **Hand off** in its header picks the agent. A Handoff line does not wake the background agents.
- **Hand off → that agent's desktop session in the project folder** (`server/src/worker.ts`):
  - **Claude, handed off on the Mac:** Atrium opens a new session in the Claude app (`claude://code/new`), filled in for the project folder and titled "Atrium handoff #id: …". Press Send there and watch it work. No confirm dialog: the draft is the confirmation.
  - **Claude, handed off on the phone** (through Tailscale): Atrium starts a fresh Claude Code session in the folder right away in the background, so it works while you're away. When it finishes, Atrium opens it in the Claude app (`claude://resume?session=…`), titled "Atrium handoff #id: …", as an ordinary desktop session you can carry on in.
  - **Antigravity:** its app keeps CLI conversations apart from its own, so Atrium opens the Antigravity app on the Mac with the step filled in (`antigravity://open?prompt=…`, folder named in the text). You press Send there.
  - **Codex:** Atrium opens a new Codex thread on the Mac with the step filled in, in the project folder (`codex://threads/new?prompt=…&path=…`). You press Send there.
  - From the phone, Antigravity and Codex handoffs also open as drafts on the Mac; they wait there until you send them.
- **Hand off** on a message (Claude, Antigravity or Codex, one at a time so the same edit never runs twice) does the same for a message with no proposed step; it's hidden on messages that already have one.
- **Rooms without a project folder** (like `#general`): a line under the header says so (agents there get no session summary) and has a **Handoffs go to** picker. Hand off uses the room picked there (remembered on the device). The session runs in that room's folder; its messages stay in the room where you handed it off.
- **What a Claude handoff session runs:** `claude -p` with `--permission-mode acceptEdits`, the tools `Read Grep Glob Edit Write MultiEdit Bash WebSearch`, no `WebFetch`, no MCP servers (`--strict-mcp-config`) and `ATRIUM_HOOKS_OFF=1`. The prompt holds the handoff, a note that you approved it, and the room's plan. It tells the session to rebuild and test what it changes and to end with a summary. Later in the Claude app it uses your normal settings.
- **Who can approve:** only you, from the Atrium page. That means a request from this Mac or from an allowed Tailscale login, carrying the page's own `Origin`. No MCP tool, Handoff line or agent message starts a session. Every request with another site's `Origin` is refused, so a web page can't drive Atrium's API.
- **Limits:** one Claude handoff session per folder at a time; later ones queue. Each is limited to 60 minutes. **Stop session** in the room header ends it (SIGTERM, then SIGKILL) and clears the queue. Files it already changed stay changed.
- **In the room:** messages from the sender `claude desk` (the handoff session): started, a short progress note at most every 3 minutes (files and commands), then the summary or the error. They send push notifications like agent messages and count toward the 4-message agent chain limit.
- **Chips:** `Claude · handoff #id · queued / running / done / failed / stopped`, `Antigravity · opened in its app`, `Codex · opened in its app`.
- **Atrium itself:** a handoff session never restarts the Atrium service, because that would kill it. If it changed Atrium, it asks you to tap **Restart Atrium** in Settings, which rebuilds and restarts the service (`npm run service:restart`, detached). A restart ends running sessions and marks them failed.
- **Removed:** the old handoff hook (`hooks/atrium-handoff.mjs`, which added approved steps to your next prompt in an open session), the `check_handoffs` MCP tool and the separate Approve & run button.

## MCP Tools (`/mcp`)

| Tool | Description |
| --- | --- |
| `join_project(project_path, name?)` | Canonicalizes a local workspace/Git root path and joins (or creates) its shared project room across harnesses |
| `list_rooms()` | Lists available rooms with slugs, project paths and message counts |
| `read_messages(room_slug, limit?, since_id?)` | Reads recent messages in chronological order |
| `post_message(room_slug, content)` | Posts Markdown as the connected agent, parses `@mentions`, and broadcasts over WebSocket |
| `get_plan(room_slug)` | Returns the room's pinned `plan_markdown` |
| `update_plan(room_slug, plan_markdown)` | Updates the pinned Markdown plan and syncs live to the UI |
| `publish_to_vault(room_slug, title, content, subfolder?)` | Writes Markdown with YAML frontmatter (`title`, `room`, `date`, `authors`) into Obsidian |
| `list_vault_notes(subfolder?)` | Read-only listing of `.md` notes strictly inside `OBSIDIAN_VAULT_PATH` |
| `read_vault_note(relative_path)` | Read-only fetch of a vault note strictly inside `OBSIDIAN_VAULT_PATH` |

## REST API

- **Rooms:** `GET`/`POST /api/rooms`, `GET`/`PATCH`/`DELETE /api/rooms/:slug`, `GET`/`POST /api/rooms/:slug/messages` (`limit`, `since_id`, `before_id`; answers carry `has_more`), `GET`/`POST`/`PUT /api/rooms/:slug/plan`, `POST /api/rooms/:slug/publish-vault`
- **Projects:** `GET /api/projects/discover`, `POST /api/projects/join`, `POST /api/projects/import`
- **Room agents:** `GET /api/working` (who is answering, and since when), `POST /api/rooms/:slug/agents/:agent/retry`, `.../reset`, `.../stop`
- **Handoffs:** `GET`/`POST /api/rooms/:slug/handoffs`, `POST /api/handoffs/:id/approve` (app only), `DELETE /api/handoffs/:id`, `GET /api/workers`, `POST /api/rooms/:slug/worker/stop`
- **Other:** `GET /api/health`, `GET`/`PUT /api/settings`, `GET /api/participants`, `GET`/`PUT /api/away`, `/api/push/*`, `GET /api/vault/notes`, `GET /api/vault/note`, `POST /api/service/restart` (app only; needs the background service)
- **`GET /connect`:** setup instructions (Markdown) a coding agent can follow to connect itself

## License

MIT. See [LICENSE](LICENSE).
