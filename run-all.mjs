// Runs scenarios one after the other, each on a freshly restarted server, through a new MCP process.
//   node run-all.mjs            -> every scenario in scenariosDir
//   node run-all.mjs a b c      -> only those
// One line per scenario (same format as scenario_run), then "== FIN : X verts / Y".
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const dir = path.dirname(fileURLToPath(import.meta.url));
const { scenariosDir } = await import(pathToFileURL(path.join(dir, "dist", "config.js")).href);
const names = process.argv.length > 2
  ? process.argv.slice(2)
  : fs.readdirSync(scenariosDir).filter((f) => f.endsWith(".json")).map((f) => f.slice(0, -5)).sort();
const client = new Client({ name: "run-all", version: "1.0.0" }, { capabilities: {} });
await client.connect(new StdioClientTransport({ command: "node", args: [path.join(dir, "dist", "index.js")], env: { ...process.env }, stderr: "ignore" }));
const call = async (name, args = {}) =>
  (await client.callTool({ name, arguments: args }, undefined, { timeout: 900000 })).content.map((c) => c.text ?? "").join("\n");

let green = 0, done = 0;
for (const n of names) {
  // Under 0.3 GB of free memory the machine may kill the run: stop and say where to resume.
  if (os.freemem() < 0.3 * 2 ** 30) {
    console.log(`== STOP: ${(os.freemem() / 2 ** 30).toFixed(1)} GB free, resume from ${n}`);
    break;
  }
  await call("server_restart");
  await call("bot_connect");
  const out = await call("scenario_run", { name: n });
  if (out.startsWith("SUCCÈS")) green++;
  done++;
  console.log(`== ${n} : ${out}`);
}
console.log(`== FIN : ${green} verts / ${done} lancés sur ${names.length}`);
await Promise.race([client.close(), new Promise((r) => setTimeout(r, 3000))]);
process.exit(0); // the test server started by the MCP keeps this process alive otherwise
