import fs from "node:fs";
import path from "node:path";
import { spawn, execFile, ChildProcess } from "node:child_process";
import { serverConfig, rconConfig, logIgnore, dbConfig } from "./config.js";
import { executeRcon, isRconAlive } from "./rcon.js";
import { filterLogs, FilterLogOptions } from "./utils.js";

const PID_FILE = path.join(serverConfig.serverDir, "server.pid");

export function savePid(pid: number): void {
  try {
    fs.writeFileSync(PID_FILE, String(pid), "utf-8");
  } catch (err) {
    console.error("[server-manager] Impossible d'écrire server.pid:", err);
  }
}

export function clearPid(): void {
  try {
    if (fs.existsSync(PID_FILE)) {
      fs.unlinkSync(PID_FILE);
    }
  } catch {
    // Ignoré
  }
}

export function getSavedPid(): number | null {
  try {
    if (fs.existsSync(PID_FILE)) {
      const content = fs.readFileSync(PID_FILE, "utf-8").trim();
      const pid = parseInt(content, 10);
      if (!isNaN(pid) && pid > 0) {
        try {
          process.kill(pid, 0);
          return pid;
        } catch {
          clearPid();
          return null;
        }
      }
    }
  } catch {
    // Ignoré
  }
  return null;
}

/**
 * Met à jour le mot de passe RCON et les propriétés critiques dans server.properties.
 */
export function syncServerProperties(): void {
  const propsPath = path.join(serverConfig.serverDir, "server.properties");
  // Serveur jamais lancé : on crée le fichier, sinon il démarrerait en ligne et sans RCON.
  const content = fs.existsSync(propsPath) ? fs.readFileSync(propsPath, "utf-8") : "";
  const lines = content.split(/\r?\n/);
  // Serveur de test : écoute locale seulement, RCON aligné sur la config.
  const settings: Record<string, string> = {
    ...serverConfig.properties,
    "server-ip": "127.0.0.1",
    "server-port": String(serverConfig.port),
    "enable-rcon": "true",
    "rcon.port": String(rconConfig.port),
    "rcon.password": rconConfig.password,
  };

  const updatedKeys = new Set<string>();
  const newLines = lines.map((line) => {
    const match = line.match(/^([a-zA-Z0-9_.-]+)=(.*)$/);
    if (match) {
      const key = match[1];
      if (key in settings) {
        updatedKeys.add(key);
        return `${key}=${settings[key]}`;
      }
    }
    return line;
  });

  for (const [key, val] of Object.entries(settings)) {
    if (!updatedKeys.has(key)) {
      newLines.push(`${key}=${val}`);
    }
  }

  fs.writeFileSync(propsPath, newLines.join("\n"), "utf-8");
}

// Processus gardé en vie tant que le MCP tourne (ex. une distribution WSL qui s'éteint inactive, base avec).
let keepAlive: ChildProcess | null = null;
process.on("exit", () => keepAlive?.kill());

/**
 * Réveille la base de test (config db.ensure ; sa sortie doit contenir « alive ») : certains plugins expulsent
 * un joueur quand leur base est injoignable. Sans config db : rien à faire.
 */
export async function ensureDb(): Promise<string> {
  if (!dbConfig?.ensure) return "base : non gérée";
  if (dbConfig.keepAlive && (!keepAlive || keepAlive.exitCode !== null)) {
    keepAlive = spawn(dbConfig.keepAlive[0], dbConfig.keepAlive.slice(1), { stdio: "ignore", windowsHide: true });
    keepAlive.on("error", () => {});
  }
  const [cmd, ...args] = dbConfig.ensure;
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: 60000, windowsHide: true }, (err, stdout) =>
      resolve(String(stdout).includes("alive") ? "base : en ligne" : `base : INJOIGNABLE (${err?.message || stdout})`)
    );
  });
}

/**
 * SQL sur la base de TEST (config db.command, jamais la prod) : préparer un état ou lire un résultat.
 */
export async function testDb(sql: string): Promise<string> {
  if (!dbConfig?.command) return "test_db : aucune base configurée (db.command)";
  await ensureDb();
  const [cmd, ...args] = dbConfig.command;
  return new Promise((resolve) => {
    execFile(
      cmd,
      [...args, sql],
      { timeout: 30000, windowsHide: true, maxBuffer: 1 << 20 },
      (err, stdout, stderr) =>
        resolve(err ? `Erreur SQL : ${String(stderr || err.message).trim()}` : String(stdout).trim() || "OK (aucune ligne renvoyée)")
    );
  });
}

/**
 * Lance le serveur de test local PandaSpigot et attend qu'il réponde sur RCON (150 s max).
 */
export async function serverStart(): Promise<string> {
  const runningPid = getSavedPid();
  const rconOnline = await isRconAlive();

  if (runningPid && rconOnline) {
    return `Le serveur de test est déjà en cours d'exécution et répond sur RCON (PID: ${runningPid}).`;
  }

  if (rconOnline) {
    return "Le serveur de test est déjà en ligne et répond sur RCON.";
  }

  const jarPath = path.join(serverConfig.serverDir, serverConfig.jarName);
  if (!fs.existsSync(jarPath)) {
    throw new Error(`Jar introuvable : ${jarPath} (config server.dir / server.jar).`);
  }

  const dbStatus = await ensureDb();

  // Synchroniser server.properties avec le mot de passe RCON
  syncServerProperties();

  // Créer eula.txt si absent
  const eulaPath = path.join(serverConfig.serverDir, "eula.txt");
  if (!fs.existsSync(eulaPath)) {
    fs.writeFileSync(eulaPath, "eula=true\n", "utf-8");
  }

  const memory = serverConfig.memory();
  const javaArgs = [`-Xms1G`, `-Xmx${memory}`, ...serverConfig.jvmArgs, "-jar", serverConfig.jarName, ...serverConfig.args];

  const logDir = path.join(serverConfig.serverDir, "logs");
  if (!fs.existsSync(logDir)) {
    fs.mkdirSync(logDir, { recursive: true });
  }

  // Lancement du processus Java détaché
  const child = spawn(serverConfig.java, javaArgs, {
    cwd: serverConfig.serverDir,
    detached: true,
    stdio: "ignore",
  });

  if (!child.pid) {
    throw new Error("Impossible de lancer le processus Java.");
  }

  savePid(child.pid);
  child.unref();

  // Attente courte pour vérifier si le processus ne meurt pas au démarrage immédiat
  await new Promise((resolve) => setTimeout(resolve, 2000));

  try {
    process.kill(child.pid, 0);
  } catch {
    clearPid();
    throw new Error("Le processus Java s'est arrêté immédiatement après le démarrage. Vérifiez latest.log.");
  }

  const t0 = Date.now();
  while (Date.now() - t0 < serverConfig.startTimeoutSec * 1000) {
    await new Promise((resolve) => setTimeout(resolve, 2000));
    try {
      process.kill(child.pid, 0);
    } catch {
      clearPid();
      throw new Error(`Le processus Java s'est arrêté pendant le démarrage. Vérifiez latest.log. (${dbStatus})`);
    }
    if (await isRconAlive()) {
      return `Serveur de test prêt en ${Math.round((Date.now() - t0) / 1000) + 2} s (PID: ${child.pid}, RAM: ${memory}, ${dbStatus}). RCON répond : bot_connect possible.`;
    }
  }
  return `Serveur lancé (PID: ${child.pid}) mais RCON ne répond toujours pas après ${serverConfig.startTimeoutSec} s : voir server_log. (${dbStatus})`;
}

/**
 * Arrête le serveur de test local.
 */
export async function serverStop(): Promise<string> {
  const currentPid = getSavedPid();
  const rconOnline = await isRconAlive();

  if (!currentPid && !rconOnline) {
    return "Le serveur de test est déjà arrêté.";
  }

  // Tentative d'arrêt gracieux via RCON
  if (rconOnline) {
    try {
      await executeRcon("stop");
    } catch (e) {
      console.error("[server-manager] Échec de l'envoi de /stop via RCON:", e);
    }
  } else if (currentPid) {
    // Si RCON ne répond pas mais PID existe, envoyer SIGTERM
    try {
      process.kill(currentPid);
    } catch {
      // Ignoré
    }
  }

  // Attente de l'arrêt effectif (jusqu'à 25 secondes)
  const waitStart = Date.now();
  while (Date.now() - waitStart < 25000) {
    let alive = false;
    if (currentPid) {
      try {
        process.kill(currentPid, 0);
        alive = true;
      } catch {
        alive = false;
      }
    }

    if (!alive && !(await isRconAlive())) {
      clearPid();
      return "Le serveur de test a été arrêté proprement.";
    }

    await new Promise((r) => setTimeout(r, 1000));
  }

  // Si toujours en vie après 15s, arrêt forcé
  if (currentPid) {
    try {
      process.kill(currentPid, "SIGKILL");
      clearPid();
      return "Le serveur ne s'est pas arrêté dans le délai imparti (15s). Arrêt forcé (KILL) effectué.";
    } catch (e: any) {
      return `Arrêt forcé échoué : ${e.message}`;
    }
  }

  clearPid();
  return "Le serveur de test a été arrêté.";
}

/**
 * Obtient l'état actuel du serveur de test.
 */
export async function serverStatus(): Promise<string> {
  const currentPid = getSavedPid();
  let processAlive = false;

  if (currentPid) {
    try {
      process.kill(currentPid, 0);
      processAlive = true;
    } catch {
      processAlive = false;
      clearPid();
    }
  }

  const rconOnline = await isRconAlive();

  let details = "";
  if (rconOnline) {
    try {
      const players = await executeRcon("minecraft:list"); // « minecraft: » : la commande vanilla, même si un plugin remplace /list
      const plugins = await executeRcon("plugins");
      const version = await executeRcon("version");
      details = `\n- Version : ${version.trim()}\n- Joueurs : ${players.trim()}\n- Plugins : ${plugins.trim()}`;
    } catch (e: any) {
      details = `\n(Erreur lors de la lecture des informations RCON : ${e.message})`;
    }
  }

  const statusLabel = rconOnline
    ? "EN LIGNE (RCON prêt)"
    : processAlive
    ? "DÉMARRAGE EN COURS (Processus actif, RCON en attente)"
    : "ÉTEINT";

  return `État du serveur de test :
- Statut : ${statusLabel}
- PID : ${currentPid ?? (rconOnline ? "Actif (inconnu)" : "Aucun")}
- Adresse : 127.0.0.1:${serverConfig.port} (écoute locale uniquement)
- Port RCON : 127.0.0.1:${rconConfig.port} (${rconOnline ? "Accessible" : "Inaccessible"})${details}`;
}

/**
 * Lit et filtre les dernières lignes du fichier de log.
 */
export async function serverLog(options: FilterLogOptions = {}): Promise<string> {
  const logPath = path.join(serverConfig.serverDir, "logs", "latest.log");
  if (!fs.existsSync(logPath)) {
    return "[Fichier logs/latest.log inexistant. Le serveur n'a peut-être jamais été démarré.]";
  }

  try {
    const content = fs.readFileSync(logPath, "utf-8");
    return filterLogs(content, { ignore: logIgnore, ...options });
  } catch (err: any) {
    throw new Error(`Impossible de lire logs/latest.log : ${err.message}`);
  }
}
