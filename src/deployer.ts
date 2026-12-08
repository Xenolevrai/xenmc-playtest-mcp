import fs from "node:fs";
import path from "node:path";
import { exec } from "node:child_process";
import { promisify } from "node:util";
import { serverConfig, deployConfig } from "./config.js";
import { serverStart, serverStop, serverStatus } from "./server-manager.js";
import { truncate } from "./utils.js";

const execAsync = promisify(exec);

export interface ModuleDef {
  name: string;
  aliases?: string[];
  /** Dossier du module, relatif à deploy.root. */
  dir: string;
  /** Commande de compilation (lancée dans dir). */
  build: string;
  /** Jar produit, relatif à dir. */
  jar: string;
  /** Nom du jar dans plugins/ (défaut : nom du jar produit). */
  target?: string;
}

/** Modules du profil (config deploy.modules), dans l'ordre de dépendance. */
export const MODULES: ModuleDef[] = deployConfig.modules;

/**
 * Résout les modules demandés, rendus dans l'ordre de la config (ordre de dépendance).
 */
export function resolveModules(requested: string[]): ModuleDef[] {
  if (requested.length === 0 || requested.includes("all") || requested.includes("*")) {
    return [...MODULES];
  }

  const selectedIds = new Set<string>();
  for (const req of requested) {
    const clean = req.toLowerCase().trim();
    const found = MODULES.find(
      (m) => m.name.toLowerCase() === clean || (m.aliases || []).includes(clean)
    );
    if (found) {
      selectedIds.add(found.name);
    } else {
      throw new Error(`Module inconnu : '${req}'. Modules disponibles : ${MODULES.map((m) => m.name).join(", ")}, all`);
    }
  }

  // Retourner dans l'ordre canonique des dépendances
  return MODULES.filter((m) => selectedIds.has(m.name));
}

export interface DeployOptions {
  modules?: string[];
  restart?: boolean;
}

/**
 * Compile les modules demandés, copie les jars dans test-server/plugins/ et redémarre le serveur.
 */
export async function serverDeploy(options: DeployOptions = {}): Promise<string> {
  if (MODULES.length === 0) throw new Error("Aucun module à compiler : config deploy.modules.");
  const modulesToBuild = resolveModules(options.modules || ["all"]);

  const pluginsDir = path.join(serverConfig.serverDir, "plugins");
  if (!fs.existsSync(pluginsDir)) {
    fs.mkdirSync(pluginsDir, { recursive: true });
  }

  const buildLogs: string[] = [];
  const deployedJars: string[] = [];

  // Compilation séquentielle dans l'ordre strict
  for (const mod of modulesToBuild) {
    const modDir = path.join(deployConfig.root, mod.dir);
    if (!fs.existsSync(modDir)) {
      throw new Error(`Dossier du module ${mod.name} introuvable : ${modDir}`);
    }

    const cmd = mod.build;
    buildLogs.push(`=== Compilation de ${mod.name} (${cmd}) ===`);

    try {
      const { stdout, stderr } = await execAsync(cmd, {
        cwd: modDir,
        env: {
          ...process.env,
          // S'assurer que le PATH contient le dossier maven si besoin
          PATH: [process.env.PATH, ...deployConfig.extraPath].join(path.delimiter),
        },
      });

      if (stdout && stdout.trim().length > 0) {
        buildLogs.push(stdout.trim());
      }
      if (stderr && stderr.trim().length > 0) {
        buildLogs.push(`[stderr] ${stderr.trim()}`);
      }
    } catch (err: any) {
      const errOut = (err.stdout || "") + "\n" + (err.stderr || "") + "\n" + (err.message || "");
      buildLogs.push(`ÉCHEC de compilation pour ${mod.name} :\n${errOut}`);
      const fullError = buildLogs.join("\n\n");
      throw new Error(`Échec du déploiement lors du build de ${mod.name} :\n\n${truncate(fullError)}`);
    }

    // Copie du jar compilé
    const jarSrc = path.join(modDir, mod.jar);
    if (!fs.existsSync(jarSrc)) {
      throw new Error(`Le jar compilé de ${mod.name} est introuvable après le build : ${jarSrc}`);
    }

    const target = mod.target || path.basename(mod.jar);
    const jarDest = path.join(pluginsDir, target);
    fs.copyFileSync(jarSrc, jarDest);
    deployedJars.push(`${mod.name} -> plugins/${target}`);
    buildLogs.push(`Jar copié : plugins/${target}`);
  }

  // Redémarrage du serveur si demandé (défaut true)
  let restartLog = "";
  if (options.restart !== false) {
    restartLog += "\n\n=== Redémarrage du serveur de test ===";
    const stopMsg = await serverStop();
    restartLog += `\n${stopMsg}`;
    // Pause pour libération des ports
    await new Promise((r) => setTimeout(r, 2000));
    const startMsg = await serverStart();
    restartLog += `\n${startMsg}`;
  }

  const summary = `Déploiement terminé avec succès !
Modules compilés (${modulesToBuild.length}) :
${deployedJars.map((j) => `- ${j}`).join("\n")}
${restartLog}`;

  return truncate(summary);
}
