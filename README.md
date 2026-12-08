<p align="center">
  <img src="docs/demo.gif" alt="Claude playtesting a Minecraft server: bots join, fight, open menus, then a scenario report" width="720">
</p>

<h1 align="center">xenmc-playtest-mcp</h1>

<p align="center">
  <b>Let Claude playtest your Minecraft server.</b><br>
  Real bots join, click menus, fight, read the chat and the scoreboard, replay scenarios and check the logs, so you test a plugin change in minutes instead of asking friends to log in.
</p>

<p align="center">
  <a href="LICENSE"><img alt="AGPL-3.0 license" src="https://img.shields.io/badge/license-AGPL--3.0-blue"></a>
  <a href="https://www.npmjs.com/package/xenmc-playtest-mcp"><img alt="npm" src="https://img.shields.io/npm/v/xenmc-playtest-mcp"></a>
  <a href="https://github.com/Xenolevrai/xenmc-playtest-mcp/actions"><img alt="CI" src="https://github.com/Xenolevrai/xenmc-playtest-mcp/actions/workflows/ci.yml/badge.svg"></a>
  <img alt="MCP" src="https://img.shields.io/badge/MCP-server-blue">
</p>

<p align="center"><a href="README.fr.md">Lire en français</a></p>

---

## What it is

An [MCP](https://modelcontextprotocol.io) server for **Claude Code** (or any MCP client) that drives a **local test server**:

- starts, stops and restarts the server, runs console commands over RCON, reads errors from the logs;
- connects **several [Mineflayer](https://github.com/PrismarineJS/mineflayer) bots** that move, chat, click inventories, use items, attack and measure knockback;
- replays **JSON scenarios** (steps + expectations) and answers with one line when everything passes;
- optionally tests **Mumble voice** and takes **screenshots of a real vanilla client** (HUD, menus, titles).

A typical session, in plain words:

> **You:** I changed the kit menu of my plugin, check it.
> **Claude:** `server_deploy` → `bot_connect` → `bot_chat /kit` → `bot_window` (reads the 3 kits and their lore) → `bot_click 13` → `bot_inventory` (the iron kit is there) → `server_log errors_only` (no exception).
> "The menu opens, the iron kit is given, no error in the logs. The diamond kit lore still says 5 minutes of cooldown while the config says 10."

Tool answers and scenario keys are in French (the project was born on a French server); Claude reads them without trouble and answers you in your language.

Bots are not players: see [Honest limits](#9-honest-limits).

## Contents

1. [Requirements and install](#2-requirements-and-install)
2. [Configuration](#3-configuration)
3. [Tools, groups and token cost](#4-tools-groups-and-token-cost)
4. [Scenario format](#5-scenario-format)
5. [Full examples](#6-full-examples) (UHC, Skyblock, AuthMe, mini-game)
6. [Saving tokens](#7-saving-tokens)
7. [Mumble and visual](#8-mumble-and-visual)
8. [Honest limits](#9-honest-limits)
9. [Security, troubleshooting, license, contributing](#10-security)

## 2. Requirements and install

- **Node.js 22+**
- **Java** matching your server (8 for 1.8–1.16, 17 for 1.17–1.20.4, 21 for 1.20.5–1.21.x, 25 for 26.x)
- **A local test server** (Spigot, Paper, PandaSpigot, Purpur...) in its own folder, with `online-mode=false`. Never your production server: see [Security](#10-security).

```bash
git clone https://github.com/Xenolevrai/xenmc-playtest-mcp
cd xenmc-playtest-mcp
npm install          # canvas and prismarine-viewer are optional: their failure does not block the install
npm run build
cp xenmc.config.example.jsonc xenmc.config.json   # then edit it (section 3)
```

Plug it into Claude Code (from your project folder):

```bash
claude mcp add xenmc -- node /absolute/path/to/xenmc-playtest-mcp/dist/index.js
```

or put this in the project's `.mcp.json` (same shape for other MCP clients):

```json
{
  "mcpServers": {
    "xenmc": {
      "command": "node",
      "args": ["/absolute/path/to/xenmc-playtest-mcp/dist/index.js"],
      "env": { "XEN_RCON_PASSWORD": "a-local-test-password" }
    }
  }
}
```

Restart Claude Code, then ask: *"start the test server and connect a bot"*.

**Or let Claude Code do all of it.** Paste this in Claude Code, from your plugin's project:

> Install the MCP server https://github.com/Xenolevrai/xenmc-playtest-mcp by following its README: clone it next to this project, build it, write its `xenmc.config.json` for my local TEST server (create one with Paper if I have none), register it with `claude mcp add`, then tell me to restart Claude Code.

After the restart: *"Test the feature I just changed"*. Claude reads your code, builds and deploys the plugin, and plays it with bots.

> Want a server to try it on? Download [Paper](https://papermc.io/downloads/paper) into `test-server/`, run it once with `java -jar paper.jar nogui`, set `eula=true` in `eula.txt`, and point `server.dir`/`server.jar` at it. The tool sets `online-mode=false`, `server-ip=127.0.0.1` and RCON itself.

## 3. Configuration

`xenmc.config.json` sits next to `package.json` (or anywhere, with `XEN_TESTER_CONFIG=/path`). Every field is optional; [`xenmc.config.example.jsonc`](xenmc.config.example.jsonc) explains each one. The essentials:

| Field | What it does | Default |
|---|---|---|
| `toolGroups` | Tool groups declared to the client (section 4) | core, server, bots, scenarios, deploy |
| `server.dir`, `server.jar` | Test server folder and jar | `./test-server`, `server.jar` |
| `server.java`, `server.memory` | Java executable, max heap | `java`, 3G or 1536M depending on free RAM |
| `server.jvmArgs`, `server.args` | Extra JVM flags, server arguments | none, `nogui` |
| `server.properties` | Lines forced in `server.properties` at each start | `online-mode=false` |
| `rcon.host/port/password` | RCON; password better in `XEN_RCON_PASSWORD` | 127.0.0.1:25575 |
| `bots.version` | Bot client version (see supported versions below) | 1.8.8 |
| `bots.defaultName` | Name of the first bot (`XEN_BOT_NAME`) | TestBot |
| `bots.onJoin` | Command after joining, retried while the reply contains `retryWhile` (e.g. `/login`) | none |
| `bots.joinWaitMs` | Pause after spawn | 1000 |
| `deploy.modules` | Plugins to build and copy (`dir`, `build`, `jar`) | none |
| `scenariosDir`, `reportsDir` | Scenario and report folders | `scenarios`, `reports` |
| `logIgnore` | Harmless warnings hidden by `server_log errors_only` | offline-mode warnings |
| `logCheckIgnore` | Errors ignored by the `log_sans_erreur` expectation | packetevents update check |
| `db` | Test database command for `test_db` | none |
| `mumble`, `client` | Voice and real-client settings (section 8) | off |

Environment variables: `XEN_TESTER_CONFIG`, `XEN_TEST_SERVER_DIR`, `XEN_RCON_HOST`, `XEN_RCON_PORT`, `XEN_RCON_PASSWORD`, `XEN_SERVER_MEMORY`, `XEN_BOT_NAME`, `XEN_SCENARIOS_DIR`, `XEN_TESTER_OWNERS` and `XEN_TESTER_SECRET` (in-game requests).

**Supported servers.** The server side is just a Java process plus RCON: any Bukkit-family server works (Spigot, Paper, PandaSpigot, Purpur, Folia untested). The bots speak whatever [Mineflayer supports](https://github.com/PrismarineJS/mineflayer#readme): Java Edition **1.8 to 26.1** with Mineflayer 4.39 (its tested list ends at 26.1). Tested here: PandaSpigot 1.8.8 (bots 1.8.8, plus 1.20.4/1.21 through ViaVersion), Paper 1.21.4 (bots 1.21.4) and Paper 26.1.2 (bots 26.1, Java 25). **26.2 to 26.4 are not supported yet**: bots 26.1 are refused by a 26.4 server, even with ViaVersion/ViaBackwards 5.12.3; `bot_connect` then says so plainly. They will work once Mineflayer adds them (`npm update mineflayer`).

## 4. Tools, groups and token cost

Every tool answers in short text. A disabled group is not declared at all: **zero tokens**. With the default groups, the tool list costs about **3,700 tokens** once per session.

| Group | Tools | Typical answer |
|---|---|---|
| **core** (on) | `server_status`, `server_log` (`errors_only`), `rcon`, `wait` | 50–500 tokens |
| **server** (on) | `server_start`, `server_stop`, `server_restart` | ~50 |
| **bots** (on) | `bot_connect`, `bot_disconnect`, `bot_select`, `bot_state`, `bot_inventory`, `bot_chat`, `bot_messages`, `bot_goto`, `bot_look`, `bot_hold`, `bot_use`, `bot_swing`, `bot_attack` (`track_ms` measures knockback), `bot_drop`, `bot_dig`, `bot_place_block`, `bot_window`, `bot_click`, `bot_close_window`, `bot_entities`, `bot_block`, `bot_hud` (scoreboard, tab, boss bar), `bot_fx` (particles, sounds), `bot_control` | 30–600 |
| **scenarios** (on) | `scenario_list`, `scenario_run` | **one line** on success |
| **deploy** (on) | `server_deploy` | ~100 |
| **db** (off) | `test_db` | depends on the query |
| **ingame** (off) | `ingame_requests`: owners type `!claude ...` in game | ~300 |
| **mumble** (off) | `mumble_start`, `mumble_stop`, `mumble_connect`, `mumble_state`, `mumble_speak`, `mumble_cut`, `mumble_disconnect` | ~50 |
| **visual** (off) | `bot_view`, `client_start`, `client_stop`, `client_screenshot`, `client_camera` | **an image = 500–1,000 tokens** |

Turn a group off by removing it from `toolGroups`; `npm run tools-size` prints the cost of your list.

## 5. Scenario format

A scenario is a JSON file in `scenarios/`. Each step calls a tool (same names and arguments as above) and may check expectations. The run stops at the first failed step.

```jsonc
{
  "name": "kit_menu",
  "description": "The /kit menu gives the iron kit",
  "steps": [
    { "outil": "server_restart" },
    { "outil": "bot_connect", "arguments": { "username": "Alice" } },
    { "outil": "bot_chat", "arguments": { "message": "/kit" },
      "attentes": { "fenetre_titre": "Kits" } },                         // a window with this title is open
    { "outil": "bot_click", "arguments": { "slot": 13 },
      "attentes": { "message_contient": "You received the Iron kit" } }, // chat/action bar/title received during the step
    { "outil": "bot_inventory",
      "attentes": { "sortie_contient": "Iron Sword" } },                 // text in the tool's answer
    { "outil": "server_log", "arguments": { "errors_only": true },
      "attentes": { "log_sans_erreur": true } }                          // no exception in latest.log
  ]
}
```

Expectations (`attentes`; key names are French, kept for compatibility):

| Key | Checks |
|---|---|
| `message_contient` / `message_ne_contient_pas` | text (or list) received in chat, action bar, title or subtitle during the step |
| `action_bar_contient` | text in the action bar |
| `sortie_contient` / `sortie_ne_contient_pas` | text in the tool's own answer |
| `fenetre_titre` | title of the open window |
| `case_nom` | `{ "slot": 13, "nom": "Iron" }`: name of an item in the open window |
| `inventaire_contient` | item name in the bot's inventory |
| `pv_min` | bot health at least N |
| `pas_de_message` | nothing received during the step |
| `log_sans_erreur` | no error or exception in the server log |
| `mumble_contient` | text in `mumble_state` (retried 8 s) |
| `capture` | `true` or a zone: screenshot of the real client saved in `reports/` (never sent to the model) |

Color codes (`§a`) are ignored when comparing. `scenario_run` answers `SUCCÈS 6/6 (41 s)` or, on failure, the failing step, the missed expectation, what was seen, the last 10 messages and the path of the full report (`reports/<name>.txt`). `node run-all.mjs` runs every scenario on a fresh server and ends with `== FIN : X verts / Y`.

## 6. Full examples

Ready-to-adapt files live in [`examples/`](examples) (one config + scenarios per case).

**UHC / PvP game** ([`examples/uhc`](examples/uhc)): five bots join a hosted game through the lobby compass, the host opens the config menu (`bot_window`), the game starts, two bots fight (`bot_attack` with `track_ms` reports knockback per hit), a death is announced, the winner is checked in chat.

**Skyblock** ([`examples/skyblock`](examples/skyblock), Paper 1.21.4 + BentoBox + BSkyBlock + EssentialsX, run green 19/19): the island is deleted by console, `/island create` opens the chooser (`fenetre_titre`, `case_nom`), a click builds the island and teleports the bot (checked in chat and with `bot_block`: grass under its feet), `/balance` shows the money set by console, and a second bot, made non-OP, cannot break a block of the island (`bot_dig`, then `bot_block` still sees it).

**Login plugin (AuthMe)** ([`examples/authme`](examples/authme)): `bots.onJoin` sends `/login <password>` while the server answers "Please login"; a scenario registers a new bot with `/register`.

**Mini-game** ([`examples/minigame`](examples/minigame)): bots join the queue, the countdown starts at N players (`message_contient`), the game teleports everyone (`bot_state` world), the last survivor wins, everyone is sent back to the lobby.

## 7. Saving tokens

- Keep only the groups you use in `toolGroups`.
- Prefer `scenario_run` for anything you test twice: a green run is one line.
- `server_log` with `errors_only: true` hides known warnings (`logIgnore`) but never shortens a stack trace.
- `bot_window` is compact (one line per slot, decoration grouped); ask `detail: true` only when you need the raw lore.
- Action bars (mana gauges, timers) are grouped: one line, last value and number of updates. Tools that report "new messages" repeat the action bar only when its text really changes, not when a number moves.
- Read text with text tools (`bot_messages`, `bot_hud`, `bot_window`); use `client_screenshot` only for what has no text (particles, rendering, layout).

## 8. Mumble and visual

**Mumble** (group `mumble`, Linux or WSL with `mumble-server` and Python `pymumble`): `mumble_start` launches a **separate test Murmur** (port 64800, ICE 6503, its own database, certificate and ICE secret; port 6502 is refused so a live Murmur is never touched), optionally wires your voice plugin to it, and `mumble_connect` attaches a voice client to the bot of the same name (its position is copied every second for positional audio). Use `mumble_speak` to send a test tone, `mumble_cut` to simulate a lost positional link, `mumble_state` to see channels and mute/deaf flags. Cost: about 35 MB and a few percent of a core; stopped automatically after 10 minutes without a call.

**Visual** (group `visual`): `client_start` runs the **real vanilla client** installed by the official launcher (`.minecraft/versions/<version>`), offline account, straight to the test server; missing libraries are downloaded from Mojang and checked by SHA-1. `client_camera` places it by RCON (teleport, spectator), `client_screenshot` captures its window (854 px wide, zones: `barre_action`, `scoreboard`, `centre`, `menu`, `titre`). Cost: ~600 MB of RAM while running (stopped after 10 minutes without a capture) and **500–1,000 tokens per image**, so captures happen only on request. `bot_view` (prismarine-viewer) gives a lighter approximate 3D view without the interface.

## 9. Honest limits

- Bots do not feel the game: fun, balance, readability and lag are still yours to judge.
- Bots are not modded clients: OptiFine, Lunar or Badlion rendering, client mods and resource packs are not tested.
- Bots are OP (set by RCON at connection): permissions, protections and anticheats skip OPs, so `deop` a bot to test them as a normal player.
- Mineflayer movement is not a human's: anticheats may flag bots (exempt them or ignore their alerts).
- The real client is vanilla and offline; it needs a desktop session (Windows capture uses `PrintWindow`).
- The Mumble group needs Linux or WSL.

## 10. Security

- **Use a local TEST server only.** Bots are made OP through RCON, the tool rewrites `server.properties` (local address, RCON, offline mode), builds and copies plugins, and restarts the server on its own.
- RCON is bound to `127.0.0.1`; set `XEN_RCON_PASSWORD` instead of writing a password in a file. `xenmc.config.json` is git-ignored.
- In-game requests (`!claude`) are accepted only from `XEN_TESTER_OWNERS` UUIDs and wrapped in tags so a player cannot inject instructions; add `XEN_TESTER_SECRET` for defense in depth.
- `npm run check-secrets` scans the repository for keys, passwords, IPs, personal paths and e-mails; CI runs it on every push.

### Troubleshooting

| Problem | Fix |
|---|---|
| Bot kicked right after joining | Check `server_log`; a login plugin needs `bots.onJoin`; a whitelist needs the bot name. |
| `RCON` errors | Same password in `xenmc.config.json`/`XEN_RCON_PASSWORD` and `server.properties` (the tool rewrites it at `server_start`; restart once). |
| "This server is version X, you are using version Y" | Set `bots.version` to the server version (1.8 to 26.1), or install ViaVersion on an older test server. |
| Server killed / machine out of memory | Lower `server.memory`, close the real client, avoid more than ~30 bots. |
| `client_start` fails | Install the version once with the official launcher; point `client.java` to a Java that runs it. |

### License and contributing

Copyright (C) 2026 Xenolevrai. Licensed under the [GNU AGPL-3.0](LICENSE): you may use, study, modify and share it, but any modified version you distribute **or run for others over a network** must be published under the same license, with this notice kept. For another license (e.g. a closed commercial product), contact the author. Issues and pull requests are welcome: see [CONTRIBUTING.md](CONTRIBUTING.md). Made by Xenolevrai, born from months of testing a modded UHC server with Claude Code (80+ scenarios run on every change).
