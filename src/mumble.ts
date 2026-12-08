/**
 * Vocal Mumble de TEST (groupe « mumble », coupé par défaut) : un Murmur à part dans WSL (ports 64800 / ICE 6503,
 * base, certificat et secret à lui), le plugin vocal du serveur de test branché dessus le temps du test,
 * et des clients pymumble liés aux bots Minecraft du même nom (position recopiée chaque seconde).
 * Rien n'est lancé tant qu'on n'appelle pas mumble_start.
 */
import { spawn, ChildProcess, execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";
import { fileConfig, serverConfig } from "./config.js";
import { executeRcon } from "./rcon.js";
import { getBotByName, botSelect, botList, botChat } from "./bot-manager.js";
import { stripColorCodes } from "./utils.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// Branchement d'un plugin vocal (pluginConfig, reloadCommand, linkCommand, linkRegex) : propre à chaque serveur, en config.
const cfg: Record<string, any> = {
  wsl: "Ubuntu-24.04",
  python: "python3",
  icePort: 6503,
  ports: "64801-64802",
  ...(fileConfig.mumble || {}),
};
// Garde-fou : 6502 est le port ICE habituel d'un Murmur en service ; le test ne doit jamais s'y brancher.
if (Number(cfg.icePort) === 6502) throw new Error("mumble.icePort 6502 refusé (port ICE d'un Murmur en service).");

const toWsl = (p: string) => p.replace(/^([A-Za-z]):/, (_, d) => `/mnt/${d.toLowerCase()}`).replace(/\\/g, "/");
const SCRIPT_DIR = path.resolve(__dirname, "..", "mumble");

let murmur: ChildProcess | null = null;
let daemon: ChildProcess | null = null;
let reqId = 0;
const pending = new Map<number, (r: { ok: boolean; text: string }) => void>();
// Bot Minecraft -> pseudo de son client Mumble (le plugin peut en imposer un autre, ex. anonyme) ; position recopiée.
const linked = new Map<string, string>();
const mumbleName = (bot: string) => linked.get(bot) ?? bot;
let posTimer: NodeJS.Timeout | null = null;
let idleSince = Date.now();

function wslSpawn(args: string[]): ChildProcess {
  return spawn("wsl", ["-d", cfg.wsl, "--", ...args], { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
}

/** Réécrit les clés du bloc mumble: du config.yml du plugin (une par ligne, en gardant l'indentation). */
function patchPluginConfig(values: Record<string, string>): void {
  if (!cfg.pluginConfig) return;
  const file = path.join(serverConfig.serverDir, cfg.pluginConfig);
  let text = fs.readFileSync(file, "utf-8");
  for (const [key, val] of Object.entries(values)) {
    const re = new RegExp(`^(\\s+${key}:).*$`, "m");
    if (!re.test(text)) throw new Error(`clé ${key} absente de ${cfg.pluginConfig}`);
    text = text.replace(re, `$1 ${val}`);
  }
  fs.writeFileSync(file, text, "utf-8");
}

// Plugin vocal branché sur le Murmur de test : débranché aussi si le MCP s'arrête sans mumble_stop.
let plugged = false;
function unplug(): void {
  if (plugged) patchPluginConfig((cfg.pluginUnpatch || {}) as Record<string, string>);
  plugged = false;
}
// shortcut: un arrêt brutal (kill) saute ce rattrapage : le plugin reste alors sur le Murmur de TEST (jamais la prod) jusqu au prochain mumble_stop.
process.on("exit", () => { try { unplug(); } catch { /* fichier absent : rien à débrancher */ } });

async function reloadPlugin(): Promise<string> {
  if (!cfg.reloadCommand) return "aucun plugin vocal configuré";
  try {
    return stripColorCodes(await executeRcon(cfg.reloadCommand)) || "rechargé";
  } catch {
    return "serveur éteint : branché au prochain démarrage";
  }
}

function send(cmd: string, args: Record<string, any> = {}, timeoutMs = 20000): Promise<string> {
  if (!daemon) return Promise.reject(new Error("Mumble de test arrêté : mumble_start d'abord."));
  idleSince = Date.now();
  const id = ++reqId;
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => (pending.delete(id), reject(new Error(`pas de réponse des clients Mumble (${cmd})`))), timeoutMs);
    pending.set(id, (r) => (clearTimeout(t), r.ok ? resolve(r.text) : reject(new Error(r.text))));
    daemon!.stdin!.write(JSON.stringify({ id, cmd, ...args }) + "\n");
  });
}

export async function mumbleStart(): Promise<string> {
  if (murmur) return "Mumble de test déjà démarré.";
  const proc = wslSpawn(["bash", toWsl(path.join(SCRIPT_DIR, "murmur-test.sh"))]);
  const info: Record<string, string> = {};
  await new Promise<void>((resolve, reject) => {
    const rl = readline.createInterface({ input: proc.stdout! });
    const t = setTimeout(() => reject(new Error("Murmur de test : pas prêt en 20 s")), 20000);
    rl.on("line", (l) => {
      const m = l.match(/^(\w+)=(.*)$/);
      if (m) info[m[1]] = m[2].trim();
      if (l.trim() === "READY") (clearTimeout(t), resolve());
    });
    proc.on("exit", (code) => (clearTimeout(t), reject(new Error(`Murmur de test arrêté (code ${code})`))));
  });
  murmur = proc;
  proc.on("exit", () => (murmur = null));
  await new Promise((r) => setTimeout(r, 1500)); // ICE ouvert après le démarrage du processus

  daemon = wslSpawn([cfg.python, "-u", toWsl(path.join(SCRIPT_DIR, "mumble_clients.py"))]);
  readline.createInterface({ input: daemon.stdout! }).on("line", (l) => {
    try {
      const r = JSON.parse(l);
      pending.get(r.id)?.(r);
      pending.delete(r.id);
    } catch {
      /* ligne de journal de pymumble */
    }
  });
  daemon.stderr!.on("data", (d) => console.error(`[mumble] ${d}`.trim()));
  daemon.on("exit", () => (daemon = null));

  const vars: Record<string, string> = { secret: info.SECRET, fingerprint: info.FINGERPRINT, icePort: String(cfg.icePort), ports: cfg.ports };
  patchPluginConfig(Object.fromEntries(Object.entries((cfg.pluginPatch || {}) as Record<string, string>)
    .map(([k, v]) => [k, v.replace(/\{(\w+)\}/g, (_m, n) => vars[n] ?? "")])));
  plugged = true;
  posTimer = setInterval(syncPositions, 1000);
  idleSince = Date.now();
  return `Mumble de test démarré (port 64800, ICE ${cfg.icePort}, prod jamais touchée). Plugin : ${await reloadPlugin()}`;
}

export async function mumbleStop(): Promise<string> {
  if (posTimer) clearInterval(posTimer);
  posTimer = null;
  linked.clear();
  if (daemon) {
    await send("disconnect", { name: "all" }).catch(() => "");
    daemon.kill();
    daemon = null;
  }
  // Plugin rendu inactif : sans hôte ni secret, il ne joint plus aucun Murmur.
  unplug();
  const reload = await reloadPlugin();
  const m = murmur;
  murmur = null; // son écouteur de fin peut aussi le remettre à null pendant l'attente
  if (m) {
    // Tuer wsl.exe ne tue pas Murmur dans WSL : le script l'arrête par son ini de test (jamais celui de prod).
    await new Promise<void>((r) => execFile("wsl", ["-d", cfg.wsl, "--", "bash", toWsl(path.join(SCRIPT_DIR, "murmur-test.sh")), "", "stop"], () => r()));
    m.kill();
  }
  return `Mumble de test arrêté, plugin débranché (${reload}).`;
}

function syncPositions(): void {
  for (const [bot, name] of linked) {
    const p = getBotByName(bot)?.entity?.position;
    if (p) send("pos", { name, x: p.x, y: p.y, z: p.z }).catch(() => {});
  }
  // Arrêt automatique après 10 min sans appel : le Murmur de test ne doit pas rester allumé pour rien.
  if (Date.now() - idleSince > 10 * 60_000) mumbleStop().catch(() => {});
}

/** Relie un client Mumble au bot Minecraft du même pseudo : le bot tape la commande de lien, on lit port et mot de passe. */
export async function mumbleConnect(username: string, port?: number, password = ""): Promise<string> {
  if (!daemon) throw new Error("Mumble de test arrêté : mumble_start d'abord.");
  if (port) {
    const res = await send("connect", { name: username, host: "127.0.0.1", port, password });
    if (getBotByName(username)) linked.set(username, username);
    return res;
  }
  if (!cfg.linkCommand || !cfg.linkRegex) throw new Error("donne port (et password), ou configure mumble.linkCommand/linkRegex");
  if (!getBotByName(username)) throw new Error(`aucun bot Minecraft '${username}' (bot_connect d'abord)`);
  const before = botList().split(", ").find((n) => n.startsWith("*"))?.slice(1);
  botSelect(username);
  let out = "";
  try {
    out = stripColorCodes(await botChat(cfg.linkCommand));
  } finally {
    if (before) botSelect(before);
  }
  const m = out.match(new RegExp(cfg.linkRegex));
  if (!m) throw new Error(`lien vocal introuvable dans la réponse de ${cfg.linkCommand} : ${out.slice(0, 300)}`);
  const res = await send("connect", { name: m[2], host: "127.0.0.1", port: Number(m[1]), password: m[3] });
  linked.set(username, m[2]);
  return `${res} (bot ${username})`;
}

/** État du Murmur ; chaque client relié à un bot est suivi de « (bot <pseudo>) » pour les attentes des scénarios. */
export async function mumbleState(): Promise<string> {
  let out = await send("state");
  for (const [bot, name] of linked) if (name !== bot) out = out.split(name).join(`${name} (bot ${bot})`);
  return out;
}
export const mumbleSpeak = (username: string, seconds = 2) => send("speak", { name: mumbleName(username), seconds });
export const mumbleCut = (username: string, seconds: number) => send("cut", { name: mumbleName(username), seconds });
export async function mumbleDisconnect(username?: string): Promise<string> {
  const name = !username || username === "all" ? "all" : mumbleName(username);
  if (name === "all") linked.clear();
  else linked.delete(username!);
  return send("disconnect", { name });
}
