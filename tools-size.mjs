// Taille (caractères, tokens estimés = car./3,5) de la liste d'outils déclarée au client MCP : node tools-size.mjs
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import path from "node:path";
import { fileURLToPath } from "node:url";
const dir = path.dirname(fileURLToPath(import.meta.url));
const client = new Client({ name: "tools-size", version: "1.0.0" }, { capabilities: {} });
await client.connect(new StdioClientTransport({ command: "node", args: [path.join(dir, "dist", "index.js")], env: { ...process.env }, stderr: "ignore" }));
const { tools } = await client.listTools();
const n = JSON.stringify(tools).length;
console.log(`${tools.length} outils, ${n} caractères, ~${Math.round(n / 3.5)} tokens`);
await client.close();
process.exit(0);
