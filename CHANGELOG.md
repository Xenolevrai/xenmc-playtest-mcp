# Changelog

## 0.1.0 (2026-12)

First public release, under the GNU AGPL-3.0.

- Server: start, stop, restart, status, RCON, logs (`errors_only` hides known warnings, never cuts a stack trace).
- Bots: several Mineflayer bots (move, chat, menus, items, combat with knockback measure, digging, building, HUD, particles and sounds).
- Scenarios: JSON steps and expectations; one line on success, the useful part of a failure, full report in `reports/`.
- Token savings: tool groups (a disabled group costs nothing), short descriptions, grouped action bars, compact windows.
- Deploy: build and copy your plugins, then restart.
- Optional: test Mumble (separate Murmur, pymumble clients tied to bots), real vanilla client screenshots, test database, in-game `!claude` requests.
