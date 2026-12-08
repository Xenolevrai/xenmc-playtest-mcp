import { Rcon } from "rcon-client";
import { rconConfig } from "./config.js";

/**
 * Exécute une commande unique via RCON sur le serveur de test et renvoie la réponse.
 */
export async function executeRcon(command: string): Promise<string> {
  const cleanCmd = command.trim();
  if (!cleanCmd) {
    throw new Error("Commande RCON vide");
  }

  const rcon = new Rcon({
    host: rconConfig.host,
    port: rconConfig.port,
    password: rconConfig.password,
    timeout: rconConfig.timeoutMs,
  });

  // Sans écouteur, un socket coupé (ex. /stop) émet "error" et tue tout le MCP ; l'erreur remonte déjà par la promesse.
  rcon.on("error", () => {});

  try {
    await rcon.connect();
    const response = await rcon.send(cleanCmd);
    await rcon.end();
    return response || "(Aucune sortie reçue de la commande)";
  } catch (err: any) {
    // Tentative de fermeture propre si la connexion a été ouverte
    try {
      await rcon.end();
    } catch {
      // Ignoré
    }
    const msg = err?.message || String(err);
    if (msg.includes("ECONNREFUSED") || msg.includes("Connect")) {
      throw new Error(`Serveur RCON injoignable sur ${rconConfig.host}:${rconConfig.port}. Le serveur Minecraft est-il démarré ?`);
    }
    if (msg.includes("Authentication") || msg.includes("password")) {
      throw new Error(`Échec d'authentification RCON (mot de passe incorrect). Vérifiez XEN_RCON_PASSWORD.`);
    }
    throw new Error(`Erreur RCON (${rconConfig.host}:${rconConfig.port}) : ${msg}`);
  }
}

/**
 * Teste si le port RCON est joignable et accepte la connexion.
 */
export async function isRconAlive(): Promise<boolean> {
  try {
    await executeRcon("list");
    return true;
  } catch {
    return false;
  }
}
