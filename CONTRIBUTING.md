# Contributing

Thanks for helping! Small, focused pull requests are the easiest to review.

1. `npm install && npm run build && npm test` must pass.
2. `npm run check-secrets` must pass (no keys, passwords, IPs, personal paths or e-mails).
3. New tool or option: keep its description short, put it in the right group, and add a line to the README.
4. A bug fixed in the scenario runner or the output format: add a unit test (`src/*.test.ts`).
5. Never make a test depend on a live server in CI; server tests are scenarios you run locally.

Design rules: every answer should be as short as possible for the same information, and anything heavy (voice, real client, 3D view) stays off by default and costs nothing until used.

License of contributions: by opening a pull request you agree that your contribution is released under the AGPL-3.0, and that the author may also offer it under another license (this keeps the project able to grant commercial licenses).
