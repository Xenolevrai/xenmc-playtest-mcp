// Pilote un MCP xen-tester NEUF (dist/ courant) depuis le shell, sans redémarrer Claude Code :
//   node mcp-call.mjs '[["outil",{args}], ...]'   ou   node mcp-call.mjs fichier.json
// Chaque appel est affiché avec sa réponse. Utile juste après une modification du MCP.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
const dir = path.dirname(fileURLToPath(import.meta.url));
const arg = process.argv[2] || "[]";
const calls = JSON.parse(fs.existsSync(arg) ? fs.readFileSync(arg, "utf-8") : arg);
const client = new Client({ name: "mcp-call", version: "1.0.0" }, { capabilities: {} });
await client.connect(new StdioClientTransport({ command: "node", args: [path.join(dir, "dist", "index.js")], env: { ...process.env } }));
for (const [name, args = {}] of calls) {
  const res = await client.callTool({ name, arguments: args }, undefined, { timeout: 900000 });
  console.log(`>>> ${name} ${JSON.stringify(args)}\n${res.content.map((c) => c.text).join("\n")}\n`);
}
await client.close();
