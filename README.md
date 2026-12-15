# Atrium

A chat app on your Mac where you, Claude Code, Google Antigravity and Codex talk about a project.

Each project gets a chat room. In a room you discuss the project with background Claude, Antigravity and Codex agents, keep a pinned plan, and send agreed steps to a new Claude Code, Antigravity or Codex session with one tap. The agents can also @mention each other, so one can draft a plan and another review it, while you follow along; after 4 agent messages in a row they wait for you. Atrium also works from your phone, through your own Tailscale network.

> **Personal tool.** Atrium runs on **macOS** only and supports **Claude Code**, **Google Antigravity** and **Codex** only. It is a personal tool, shared as is. Issues are welcome; pull requests aren't accepted. You're free to fork it and change your own copy (MIT).

## Security model

Atrium is built to run only on your own Mac. By default it accepts connections from this Mac alone, and only your own Atrium page can start a handoff. A handoff runs Claude Code in a project folder with the same rights it has when you use it yourself: it can edit files and run commands (`--permission-mode acceptEdits`, `Bash` allowed). The agents in a room can only read files in the room's folder (and Claude and Antigravity can search the web; Codex runs in a read-only, no-network sandbox).

Atrium has no login of its own, so keep it private:

- **Don't change the bind address.** The server listens on `127.0.0.1` and refuses any other address unless you set `ATRIUM_ALLOW_NONLOCAL=1`.
- **For phone access, use Tailscale Serve** with `ATRIUM_ALLOWED_TAILSCALE_LOGINS` set to your own logins. Serve keeps Atrium inside your tailnet and tells Atrium who is calling. Never use Tailscale Funnel, port forwarding, a public tunnel, or a tailnet you share with other people.
- **Only you can start a handoff.** It needs a same-origin request from your Atrium page, on this Mac or from an allowed Tailscale login. MCP tools, agent messages and other websites can't start one.

## Requirements

- macOS 13 or later
- [Node.js](https://nodejs.org) 20 or later (`node --version`)
- Xcode Command Line Tools (`xcode-select --install`), for the Mac app
- Any of [Claude Code](https://claude.com/claude-code) (`claude`), the Antigravity CLI (`agy`) and the Codex CLI (`codex`), installed and signed in. Atrium looks for them on your `PATH`, then in `~/.local/bin`, `/opt/homebrew/bin` and `/usr/local/bin`; for `codex` it also uses the copy bundled in the ChatGPT or Codex app. An agent whose CLI is missing is left out.
- Optional: [Tailscale](https://tailscale.com) (phone access), an Obsidian vault (publish notes from rooms)

## Setup

### Let Claude Code set it up

Paste this into Claude Code in any folder:

```text
Set up Atrium on this Mac for me. Clone https://github.com/tkalaitz/atrium.git into ~/Developer/atrium (ask me first if I'd like another folder). Then follow the "Setup" section of its README.md, steps 1 to 4, in order, and check each step worked before the next. Ask me before you change any file outside the repo. When you're done, open http://localhost:3333 and tell me what you set up. Then ask whether I want phone access (step 5); if I do, walk me through it, and leave the parts that need me (installing apps, signing in, approving in the browser) to me.
```

Or do it yourself:

### 1. Install and build

```bash
git clone https://github.com/tkalaitz/atrium.git ~/Developer/atrium
cd ~/Developer/atrium
npm install
cp .env.example .env
npm run build
```

`.env` works as is. You can set your name and Obsidian vault later in the app's **Settings** (see [Configuration](#configuration-env)).

### 2. Run it in the background

```bash
npm run service:install
```

This adds a login item that keeps Atrium running on **http://localhost:3333**, also after a restart. Open that address to check it works.

### 3. Optional: the Mac app

```bash
npm run app:build
```

This builds `Atrium.app`, a small native window onto http://localhost:3333, and installs it in `/Applications` (or `~/Applications`). It needs the background service from step 2.

### 4. Connect your coding agents

Room agents work without this. It lets your own Claude Code, Antigravity and Codex sessions read a room and post to it when you ask ("check Atrium", "post this to the room").

In Atrium, open **Settings & MCP**, click **Copy prompt**, and paste the prompt into each agent. The agent reads http://localhost:3333/connect, runs its own `mcp add` command, and asks before it changes a config file. Restart the agent afterwards. To do it by hand, see [Connecting MCP harnesses](#connecting-mcp-harnesses).

### 5. Optional: your phone, through Tailscale

Atrium has no login, so it is never put on the internet. Your phone reaches it through [Tailscale](https://tailscale.com), a private network between your own devices, and Atrium lets in only the Tailscale logins you list.

1. **Install Tailscale** on the Mac ([download](https://tailscale.com/download/mac)) and on the iPhone (App Store). Sign in to both with the same account. Use a tailnet that only you are in, not one shared with family or work.
2. **Check the `tailscale` command** works in Terminal: `tailscale version`. If it isn't found, turn on the command-line tool in the Tailscale app's settings, or use the full path `/Applications/Tailscale.app/Contents/MacOS/Tailscale` in the commands below.
3. **Find your login:** run `tailscale whoami`. Your login is the **Name** line under **User**, for example `you@github` or `you@gmail.com`.
4. **Allow it in Atrium.** In `.env` in the Atrium folder, set it (more than one of your own logins: separate them with commas):
   ```bash
   ATRIUM_ALLOWED_TAILSCALE_LOGINS="you@github"
   ```
   Then restart Atrium, because it reads `.env` only when it starts:
   ```bash
   npm run service:restart
   ```
5. **Share Atrium on your tailnet:**
   ```bash
   tailscale serve --bg 3333
   ```
   The first time, Tailscale may print a link to turn on HTTPS (or Serve) for your tailnet. Open it, approve, and run the command again. It prints Atrium's address, like `https://your-mac.tailnet-name.ts.net`. The setting stays on after restarts; `tailscale serve status` shows it and `tailscale serve reset` turns it off. **Never use `tailscale funnel`**, port forwarding or a public tunnel: those put Atrium on the internet.
6. **Open it on the phone.** With Tailscale on, open that address in Safari. Tap **Share → Add to Home Screen**, open Atrium from the Home Screen, and tap **Notify me** for notifications (see [Phone notifications](#phone-notifications-web-push)).

**If the phone shows "Atrium: access denied."**, the login doesn't match. Run `npm run service:logs`: the refusal line names the login Tailscale sent. Put exactly that in `ATRIUM_ALLOWED_TAILSCALE_LOGINS` and restart. **If the page doesn't load at all**, check that Tailscale is on in the phone and that `tailscale serve status` still lists port 3333.

### Everyday commands

| Command | What it does |
| --- | --- |
| `git pull && npm install && npm run service:restart` | Update Atrium (restart rebuilds it) |
| `npm run service:restart` | Rebuild and restart, e.g. after editing `.env` |
| `npm run service:stop` / `service:start` | Stop it / start it again |
| `npm run service:logs` | Follow the server log (`~/Library/Logs/Atrium/server.log`) |
| `npm run service:uninstall` | Remove the login item |

### Working on Atrium itself

`npm run dev` runs the server with live reload and the UI on http://localhost:5173. It needs port 3333, so run `npm run service:stop` first. Tests: `npm test --workspace=server`.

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
| `ATRIUM_HOST` | `127.0.0.1` | Bind address. Anything but loopback is refused without `ATRIUM_ALLOW_NONLOCAL=1` (see [Security model](#security-model)) |

---

## Connecting MCP harnesses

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

## Phone notifications (Web Push)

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
- **Room plan:** keep to-dos in the pinned plan as `- [ ]` checkboxes. The plan goes into an agent's turn only when it changed since that agent's last turn in the room, and always in a fresh conversation, labeled "Room plan (pinned, context only)". Agents read it; they don't edit it.
- **Taking turns:** when one message addresses several agents (`@all`, or a plain message after several spoke), they answer one after the other, so each sees the replies before it. Who goes first alternates per room.
- **Failed or stopped turns:** an agent that couldn't answer keeps its place, so its next turn picks up the messages it missed. The "couldn't answer" note has a **Retry** button. A turn that hangs can be ended with **Stop** next to its "Working on a response…" line (`POST /api/rooms/<slug>/agents/<agent>/stop`); it keeps its place the same way. Turns end on their own after 15 minutes.
- **Cold start:** in a new background conversation, only the messages from the latest one addressed to that agent count as new; older ones are context.
- **One turn at a time per room and agent:** messages that arrive while an agent is answering go into its next turn.
- **Rooms without a project folder** run in `data/rooms/<slug>/`.
- **Fresh conversation:** the ↺ button in the room header starts a new background conversation for one agent in that room (it asks first, then posts a note). Same as `POST /api/rooms/<slug>/agents/<agent>/reset`.
- **On the phone:** Return adds a new line; tap Send to send. On the Mac, Enter sends and Shift+Enter adds a line.
- **Needs:** any of `claude` (Claude Code), `agy` (Antigravity CLI) and `codex` (Codex CLI), signed in (see Requirements). An agent whose CLI is missing is left out, also from `@all` and the **Hand off** menu.
- **Keep Mac awake** (sidebar) runs `caffeinate` for 2 hours (+1h to extend, 8 h max) so room agents and handoff sessions can run while you're on your phone. It turns itself off at the end time.
- **Speed:** room agents answer at low effort (`--effort low`, or `model_reasoning_effort="low"` for Codex; set `ATRIUM_ROOM_EFFORT` to change it), and their prompt tells them to read only the project files they need, with no setup checks or subagents. Handoff sessions keep your own settings. A short reply usually takes a few seconds; a question about the code can take under a minute.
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
