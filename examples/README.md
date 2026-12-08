# Examples

Each folder holds a `config.jsonc` (the part of `xenmc.config.json` that matters for this case) and scenarios to copy into your `scenarios/` folder. Texts in `message_contient` are the plugins' default English messages: adapt them to your server's language and config.

| Folder | Server | What it shows | Status |
|---|---|---|---|
| [uhc](uhc) | any 1.8.8+ with a UHC/PvP plugin | several bots, host menu, start, combat with knockback measure, death message | template: adapt commands to your plugin |
| [skyblock](skyblock) | Paper 1.21 + BentoBox/BSkyBlock + Vault + EssentialsX | island creation, blocks, balance, island protection between two bots | run green (19/19) on Paper 1.21.4, Java 21 |
| [authme](authme) | any + AuthMe Reloaded | `/login` on join with `bots.onJoin`, `/register` of a new bot | template, not run here |
| [minigame](minigame) | any + an arena mini-game | queue, countdown, teleport to the arena, back to the lobby | template: adapt commands to your plugin |

The scenario runner stops at the first failed step and writes the full report to `reports/<name>.txt`.
