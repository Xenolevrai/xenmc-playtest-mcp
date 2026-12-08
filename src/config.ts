/**
 * Configuration : xenmc.config.json (à côté de package.json, ou chemin dans XEN_TESTER_CONFIG).
 * Tout est facultatif ; les chemins relatifs partent du dossier du fichier de config.
 * Les secrets (mot de passe RCON...) viennent de préférence des variables d'environnement.
 * Exemple commenté : xenmc.config.example.jsonc.
 */
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CONFIG_FILE = process.env.XEN_TESTER_CONFIG || path.resolve(__dirname, "..", "xenmc.config.json");
const BASE = path.dirname(CONFIG_FILE);
export const fileConfig: Record<string, any> = fs.existsSync(CONFIG_FILE)
  ? JSON.parse(fs.readFileSync(CONFIG_FILE, "utf-8").replace(/^\s*\/\/.*$/gm, "")) // lignes de commentaire // permises
  : {};
const C = fileConfig;
const rel = (p: string) => path.resolve(BASE, p);

/** Groupes d'outils déclarés au client MCP. Un groupe absent ne coûte aucun token. */
export const ALL_GROUPS = ["core", "server", "bots", "scenarios", "deploy", "db", "ingame", "mumble", "visual"];
export const enabledGroups = new Set<string>(
  C.toolGroups ?? ALL_GROUPS.filter((g) => !["mumble", "visual", "db", "ingame"].includes(g))
);

/** Avertissements connus écartés par server_log errors_only (regex, insensibles à la casse). */
export const logIgnore: string[] = C.logIgnore ?? [
  "RUNNING IN OFFLINE/INSECURE MODE",
  "make no attempt to authenticate usernames",
  "opens up the ability for hackers",
  "set \"online-mode\" to \"true\"",
  "Please update your Java runtime",
  "will no longer be compatible with this version of Java",
];

export const rconConfig = {
  host: process.env.XEN_RCON_HOST || C.rcon?.host || "127.0.0.1",
  port: parseInt(process.env.XEN_RCON_PORT || String(C.rcon?.port ?? 25575), 10),
  password: process.env.XEN_RCON_PASSWORD || C.rcon?.password || "change_me_test_only",
  timeoutMs: 5000,
};

const S = C.server || {};
export const serverConfig = {
  serverDir: path.resolve(process.env.XEN_TEST_SERVER_DIR || rel(S.dir || "test-server")),
  jarName: S.jar || "server.jar",
  java: S.java || "java",
  /** Sans réglage : 3 Go si la machine a de la marge, sinon 1,5 Go. */
  memory: () => process.env.XEN_SERVER_MEMORY || S.memory || (os.freemem() > 4.5 * 2 ** 30 ? "3G" : "1536M"),
  jvmArgs: (S.jvmArgs as string[]) || [],
  args: (S.args as string[]) || ["nogui"],
  port: S.port ?? 25565,
  /** Lignes de server.properties imposées à chaque démarrage (en plus de RCON et de l'écoute locale). */
  properties: (S.properties as Record<string, string>) || { "online-mode": "false" },
  startTimeoutSec: S.startTimeoutSec ?? 150,
};

const Bt = C.bots || {};
export const botsConfig = {
  version: Bt.version || "1.8.8",
  defaultName: process.env.XEN_BOT_NAME || Bt.defaultName || "TestBot",
  /** Commande envoyée après l'arrivée, répétée tant que la réponse contient `retryWhile` (ex. /login, gel d'arrivée). */
  onJoin: Bt.onJoin as { command: string; retryWhile?: string; tries?: number } | undefined,
  joinWaitMs: Bt.joinWaitMs ?? 1000,
};

/** Base de test (groupe db) : commande qui reçoit le SQL en dernier argument ; `ensure` la réveille si besoin. */
export const dbConfig = C.db as { command: string[]; ensure?: string[]; keepAlive?: string[] } | undefined;

/** Modules à compiler (groupe deploy), dans l'ordre de dépendance. */
export const deployConfig = {
  root: rel(C.deploy?.root || "."),
  modules: (C.deploy?.modules || []) as { name: string; aliases?: string[]; dir: string; build: string; jar: string; target?: string }[],
  /** Dossiers ajoutés au PATH pendant la compilation (Maven installé à part, etc.). */
  extraPath: (C.deploy?.extraPath || []) as string[],
};

export const scenariosDir = path.resolve(process.env.XEN_SCENARIOS_DIR || rel(C.scenariosDir || "scenarios"));
export const reportsDir = rel(C.reportsDir || "reports");

/** Erreurs connues ignorées par l'attente log_sans_erreur (regex) ; leur pile d'appels est ignorée avec elles. */
export const logCheckIgnore: string[] = C.logCheckIgnore ?? ["Failed to parse packetevents version", "api\\.github\\.com", "PaperVersionFetcher", "lost connection: Internal Exception"];
