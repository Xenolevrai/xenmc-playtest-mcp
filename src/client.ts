/**
 * Vrai client Minecraft (groupe « visual », coupé par défaut) : le client vanilla installé par le lanceur officiel
 * (.minecraft/versions/<version>), lancé en compte hors ligne vers le serveur de test, pour voir ce que voit un joueur
 * (interface, menus, titres, effets). Bibliothèques manquantes téléchargées depuis Mojang (somme SHA-1 vérifiée).
 * Rien ne tourne tant qu'on n'appelle pas client_start ; arrêt seul après 10 min sans capture.
 */
import { spawn, execFile, ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { fileConfig, serverConfig } from "./config.js";
import { executeRcon } from "./rcon.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const cfg = {
  minecraftDir: path.join(process.env.APPDATA || os.homedir(), ".minecraft"),
  version: "1.8.9",
  java: "javaw",
  memory: "1G",
  width: 854,
  height: 480,
  host: "127.0.0.1",
  port: serverConfig.port,
  ...(fileConfig.client || {}),
};
const CACHE = path.resolve(__dirname, "..", ".client-cache");
// bsdtar de Windows (lit les zip) ; le tar GNU de Git prendrait « C: » pour un hôte distant.
const TAR = process.platform === "win32" ? path.join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe") : "unzip";
const PS_SCRIPT = path.resolve(__dirname, "..", "client", "capture.ps1");

let proc: ChildProcess | null = null;
let lastUse = 0;
let idleTimer: NodeJS.Timeout | null = null;

async function download(url: string, dest: string, sha1?: string): Promise<void> {
  if (fs.existsSync(dest)) return;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`téléchargement refusé (${res.status}) : ${url}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (sha1 && crypto.createHash("sha1").update(buf).digest("hex") !== sha1) throw new Error(`somme SHA-1 fausse : ${url}`);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, buf);
}

const allowed = (lib: any) =>
  !lib.rules || lib.rules.reduce((ok: boolean, r: any) => (!r.os || r.os.name === "windows" ? r.action === "allow" : ok), false);

/** Classpath et natives du client ; ce qui manque est pris chez Mojang. */
async function prepare(): Promise<{ cp: string; natives: string; assets: string; index: string }> {
  const vdir = path.join(cfg.minecraftDir, "versions", cfg.version);
  const json = JSON.parse(fs.readFileSync(path.join(vdir, `${cfg.version}.json`), "utf-8"));
  const natives = path.join(CACHE, cfg.version, "natives");
  fs.mkdirSync(natives, { recursive: true });
  const cp: string[] = [];
  for (const lib of json.libraries.filter(allowed)) {
    const a = lib.downloads?.artifact;
    if (a) {
      const local = path.join(cfg.minecraftDir, "libraries", a.path);
      const cached = path.join(CACHE, "libraries", a.path);
      if (!fs.existsSync(local)) await download(a.url, cached, a.sha1);
      cp.push(fs.existsSync(local) ? local : cached);
    }
    const nkey = lib.natives?.windows?.replace("${arch}", "64");
    const n = nkey && lib.downloads?.classifiers?.[nkey];
    const done = n && path.join(natives, `.${path.basename(n.path)}.ok`);
    if (n && !fs.existsSync(done)) {
      const jar = path.join(CACHE, "libraries", n.path);
      await download(n.url, jar, n.sha1);
      await new Promise<void>((r, j) => execFile(TAR, TAR === "unzip" ? ["-oq", jar, "-d", natives] : ["-xf", jar, "-C", natives], (e) => (e ? j(e) : r())));
      fs.writeFileSync(done, "");
    }
  }
  cp.push(path.join(vdir, `${cfg.version}.jar`));
  // Sons et langues facultatifs : un index vide suffit (l'anglais est dans le jar).
  const assets = path.join(CACHE, "assets");
  const index = json.assetIndex?.id || cfg.version;
  const idxFile = path.join(assets, "indexes", `${index}.json`);
  if (!fs.existsSync(idxFile)) {
    fs.mkdirSync(path.dirname(idxFile), { recursive: true });
    fs.writeFileSync(idxFile, JSON.stringify({ objects: {} }));
  }
  return { cp: cp.join(path.delimiter), natives, assets, index };
}

export async function clientStart(username = "Camera", server = true): Promise<string> {
  if (proc) return "Client déjà lancé.";
  const p = await prepare();
  const gameDir = path.join(CACHE, "game");
  fs.mkdirSync(gameDir, { recursive: true });
  // Pas de musique ni d'écran de bienvenue ; GUI taille 2 pour des captures lisibles en 854x480.
  const opts = path.join(gameDir, "options.txt");
  if (!fs.existsSync(opts)) fs.writeFileSync(opts, "soundCategory_master:0.0\nguiScale:2\npauseOnLostFocus:false\n");
  const args = [
    `-Xmx${cfg.memory}`, `-Djava.library.path=${p.natives}`, "-cp", p.cp, "net.minecraft.client.main.Main",
    "--username", username, "--version", cfg.version, "--gameDir", gameDir, "--assetsDir", p.assets,
    "--assetIndex", p.index, "--accessToken", "0", "--userProperties", "{}", "--userType", "legacy",
    "--width", String(cfg.width), "--height", String(cfg.height),
    ...(server ? ["--server", cfg.host, "--port", String(cfg.port)] : []),
  ];
  proc = spawn(cfg.java, args, { cwd: gameDir, stdio: ["ignore", "pipe", "pipe"], windowsHide: false });
  const log: string[] = [];
  const keep = (d: Buffer) => log.push(...d.toString().split(/\r?\n/).filter(Boolean).slice(-20));
  proc.stdout!.on("data", keep);
  proc.stderr!.on("data", keep);
  proc.on("exit", () => (proc = null));
  lastUse = Date.now();
  idleTimer = setInterval(() => Date.now() - lastUse > 10 * 60_000 && clientStop(), 30_000);
  await new Promise((r) => setTimeout(r, 4000));
  if (!proc) throw new Error(`le client s'est arrêté : ${log.slice(-8).join(" / ")}`);
  return `Client ${cfg.version} lancé (${username}, pid ${proc.pid})${server ? ` vers ${cfg.host}:${cfg.port}` : ""}. Laisse-lui ~15 s.`;
}

export function clientStop(): string {
  if (idleTimer) clearInterval(idleTimer);
  idleTimer = null;
  if (!proc) return "Client non lancé.";
  proc.kill();
  proc = null;
  return "Client arrêté.";
}

/** Zones de capture, en fractions de la fenêtre (x, y, largeur, hauteur). */
const ZONES: Record<string, [number, number, number, number]> = {
  tout: [0, 0, 1, 1],
  barre_action: [0.2, 0.72, 0.6, 0.16],
  scoreboard: [0.68, 0.15, 0.32, 0.6],
  centre: [0.25, 0.25, 0.5, 0.5],
  menu: [0.15, 0.05, 0.7, 0.9],
  titre: [0.1, 0.25, 0.8, 0.3],
};

/** Capture de la fenêtre du client (PrintWindow : marche même si elle est cachée derrière une autre), en PNG base64. */
export async function clientScreenshot(zone = "tout"): Promise<{ png: string; info: string }> {
  if (!proc?.pid) throw new Error("client non lancé : client_start d'abord.");
  lastUse = Date.now();
  const z = ZONES[zone];
  if (!z) throw new Error(`zone inconnue '${zone}' : ${Object.keys(ZONES).join(", ")}`);
  const out = path.join(CACHE, "capture.png");
  await new Promise<void>((r, j) =>
    execFile("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", PS_SCRIPT, String(proc!.pid), out, ...z.map(String)],
      (e, _o, err) => (e ? j(new Error(err || e.message)) : r())));
  const png = fs.readFileSync(out).toString("base64");
  return { png, info: `Capture ${zone} (${Math.round(png.length * 0.75 / 1024)} Ko).` };
}

/** Mémoire du client (Mo), pour la noter. */
export async function clientMemory(): Promise<string> {
  if (!proc?.pid) return "client non lancé";
  return new Promise((r) =>
    execFile("powershell", ["-NoProfile", "-Command", `(Get-Process -Id ${proc!.pid}).WorkingSet64/1MB`], (_e, o) => r(`${Math.round(Number(o.trim().replace(",", ".")))} Mo`)));
}

/** Place le joueur du vrai client par RCON (téléportation, regard en degrés, spectateur si demandé). */
export async function clientCamera(a: { username?: string; x: number; y: number; z: number; yaw?: number; pitch?: number; spectator?: boolean }): Promise<string> {
  const n = a.username || "Camera";
  const out: string[] = [];
  if (a.spectator) out.push(await executeRcon(`gamemode 3 ${n}`));
  out.push(await executeRcon(`tp ${n} ${a.x} ${a.y} ${a.z} ${a.yaw ?? 0} ${a.pitch ?? 0}`));
  return out.join("\n");
}
