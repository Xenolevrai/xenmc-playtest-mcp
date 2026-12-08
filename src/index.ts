#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

// La sortie standard porte le protocole MCP : tout console.log (mineflayer, prismarine-viewer, nos journaux) va sur stderr.
console.log = console.error;

import { serverStart, serverStop, serverStatus, serverLog, testDb } from "./server-manager.js";
import { executeRcon } from "./rcon.js";
import { serverDeploy, MODULES } from "./deployer.js";
import * as B from "./bot-manager.js";
import { formatScenarioList, runScenario } from "./scenario-runner.js";
import { getIngameRequests } from "./ingame-requests.js";
import { formatMcpResponse } from "./utils.js";
import { enabledGroups } from "./config.js";
import * as M from "./mumble.js";
import * as C from "./client.js";

const server = new McpServer({ name: "xenmc-playtest", version: "0.1.0" });
let count = 0;

/** Déclare un outil seulement si son groupe est activé (config toolGroups) ; une erreur devient une réponse lisible. */
function tool(group: string, name: string, desc: string, schema: z.ZodRawShape, fn: (a: any) => Promise<string | object> | string): void {
  if (!enabledGroups.has(group)) return;
  count++;
  server.tool(name, desc, schema, async (args: any): Promise<any> => {
    try {
      const res = await fn(args);
      return typeof res === "string" ? formatMcpResponse(res) : res; // objet = réponse MCP déjà formée (image)
    } catch (err: any) {
      return formatMcpResponse(`Erreur ${name} : ${err.message || err}`);
    }
  });
}

const num = z.number().optional();
const str = z.string().optional();

// ---------- core : lecture et commandes, toujours utiles ----------
tool("core", "server_status", "État du serveur de test : processus, RCON, joueurs, plugins.", {}, serverStatus);

tool("core", "server_log", "Fin de logs/latest.log. errors_only : erreurs et piles d'appels entières, avertissements connus (config logIgnore) écartés.", {
  lines: z.number().int().min(1).max(500).optional().describe("défaut 50"),
  filter: str.describe("texte ou regex"),
  errors_only: z.boolean().optional(),
}, (a) => serverLog({ lines: a.lines, filter: a.filter, errorsOnly: a.errors_only }));

tool("core", "rcon", "Commande console par RCON, renvoie la réponse.", { command: z.string().min(1) }, (a) => executeRcon(a.command));

tool("core", "wait", "Attend (max 60 s ou 1200 ticks).", {
  seconds: z.number().min(0).max(60).optional(),
  ticks: z.number().int().min(0).max(1200).optional(),
}, (a) => B.botWait({ seconds: a.seconds, ticks: a.ticks }));

// ---------- server : cycle de vie ----------
tool("server", "server_start", "Démarre le serveur de test s'il est éteint (attend RCON).", {}, serverStart);
tool("server", "server_stop", "Arrête le serveur de test (RCON stop).", {}, serverStop);
tool("server", "server_restart", "Redémarre le serveur de test sans recompiler ; les bots sont expulsés (refaire bot_connect).", {}, async () => {
  const stop = await serverStop();
  await new Promise((r) => setTimeout(r, 2000));
  return `${stop}\n${await serverStart()}`;
});

// ---------- deploy ----------
tool("deploy", "server_deploy", `Compile les modules, copie les jars dans plugins/ puis redémarre. Modules : ${MODULES.map((m) => m.name).join(", ")}, all.`, {
  modules: z.array(z.string()).optional().describe("défaut ['all']"),
  restart: z.boolean().optional().describe("défaut true"),
}, (a) => serverDeploy({ modules: a.modules || ["all"], restart: a.restart ?? true }));

// ---------- db ----------
tool("db", "test_db", "SQL sur la base de TEST (jamais la prod). Données d'un joueur connecté en mémoire : le reconnecter après une écriture.", {
  sql: z.string(),
}, (a) => testDb(a.sql));

// ---------- bots ----------
tool("bots", "bot_connect", "Connecte un bot (OP par RCON) et le rend actif ; un autre pseudo ajoute un bot. Rend la main après le gel d'arrivée du serveur.", {
  username: str.describe("défaut : bots.defaultName"),
  version: str.describe("défaut : bots.version"),
  host: str,
  port: z.number().int().optional(),
}, (a) => B.botConnect(a));

tool("bots", "bot_disconnect", "Déconnecte le bot actif, celui nommé, ou 'all'.", { username: str }, (a) => B.botDisconnect(a.username));

tool("bots", "bot_select", "Rend actif un bot connecté ; sans pseudo, liste les bots (* = actif).", { username: str },
  (a) => (a.username ? B.botSelect(a.username) : `Bots connectés : ${B.botList()}`));

tool("bots", "bot_control", "Maintient jump|sneak|sprint|forward|back|left|right pendant ms (défaut 300, max 30000) sans bloquer.", {
  control: z.string(),
  ms: z.number().int().optional(),
}, (a) => B.botControl(a.control, a.ms));

tool("bots", "bot_hud", "Scoreboard (avec préfixes d'équipe), tab, pseudos au-dessus des têtes, barre de boss, barre d'action.", {}, () => B.botHud());

tool("bots", "bot_fx", "Particules et sons reçus depuis le dernier appel, groupés (nombre, distance min).", {
  filter: str.describe("garder les noms contenant ce texte"),
}, (a) => B.botFx(a.filter));

tool("bots", "bot_state", "Position, monde, PV, faim, XP, effets, mode de jeu, objet en main, barre d'action.", {}, B.botState);
tool("bots", "bot_inventory", "Inventaire complet (armure, barre rapide, noms, lore, enchantements).", {}, B.botInventory);

tool("bots", "bot_chat", "Envoie un message ou une commande ; renvoie les nouveaux messages (barre d'action seulement si sa forme change).", {
  message: z.string().min(1),
}, (a) => B.botChat(a.message));

tool("bots", "bot_messages", "Messages reçus (chat, action_bar, title, subtitle), codes § gardés ; barres d'action regroupées (dernière valeur + nombre).", {
  since_last_call: z.boolean().optional().describe("défaut true"),
  clear: z.boolean().optional(),
  types: z.array(z.string()).optional(),
  limit: z.number().int().min(1).max(200).optional().describe("défaut 50"),
}, (a) => B.botMessages({ sinceLastCall: a.since_last_call, clear: a.clear, types: a.types, limit: a.limit }));

tool("bots", "bot_goto", "Va à x,y,z, à un joueur ou à une entité (pathfinder).", {
  x: num, y: num, z: num,
  player_name: str,
  entity_id: z.number().int().optional(),
  timeout_seconds: z.number().min(1).max(60).optional().describe("défaut 15"),
  distance: z.number().min(0).max(10).optional().describe("défaut 1"),
}, (a) => B.botGoto({ x: a.x, y: a.y, z: a.z, playerName: a.player_name, entityId: a.entity_id, timeoutSeconds: a.timeout_seconds, distance: a.distance }));

tool("bots", "bot_hold", "Met en main un slot de barre rapide (0-8) ou un objet par son nom.", {
  slot: z.number().int().min(0).max(8).optional(),
  name: str,
}, (a) => B.botHold({ slot: a.slot, name: a.name }));

tool("bots", "bot_look", "Oriente le regard vers x,y,z, un joueur, une entité ou yaw/pitch (pitch en radians : 1.57 haut, -1.57 bas).", {
  x: num, y: num, z: num, yaw: num, pitch: num,
  player_name: str,
  entity_id: z.number().int().optional(),
}, (a) => B.botLook({ x: a.x, y: a.y, z: a.z, yaw: a.yaw, pitch: a.pitch, playerName: a.player_name, entityId: a.entity_id }));

tool("bots", "bot_entities", "Entités autour du bot.", {
  radius: z.number().min(1).max(64).optional().describe("défaut 16"),
  type: str.describe("player | mob | all"),
}, (a) => B.botEntities({ radius: a.radius, type: a.type }));

tool("bots", "bot_block", "Bloc visé (raycast) ou bloc x,y,z.", {
  max_distance: z.number().min(1).max(10).optional(),
  x: num, y: num, z: num,
}, (a) => B.botBlock({ maxDistance: a.max_distance, x: a.x, y: a.y, z: a.z }));

tool("bots", "bot_window", "Fenêtre ouverte : une ligne par case, décor regroupé. detail: true pour le format long.", {
  detail: z.boolean().optional(),
}, (a) => B.botWindow(Boolean(a.detail)));

tool("bots", "bot_click", "Clique une case de la fenêtre ouverte ; renvoie les nouveaux messages et la fenêtre.", {
  slot: z.number().int().min(0),
  button: z.enum(["left", "right"]).optional(),
  shift: z.boolean().optional(),
}, (a) => B.botClick({ slot: a.slot, button: a.button, shift: a.shift }));

tool("bots", "bot_close_window", "Ferme la fenêtre ouverte.", {}, B.botCloseWindow);

tool("bots", "bot_use", "Clic droit avec l'objet en main, comme un vrai client 1.8 (sur l'entité visée s'il y en a une).", {
  sneak: z.boolean().optional(),
}, (a) => B.botUse({ sneak: a.sneak }));

tool("bots", "bot_swing", "Clic gauche dans le vide.", { sneak: z.boolean().optional() }, (a) => B.botSwing({ sneak: a.sneak }));

tool("bots", "bot_attack", "Attaque l'entité la plus proche (id, type ou nom), en s'approchant si besoin.", {
  entity_id: z.number().int().optional(),
  type: str.describe("mob | player"),
  name: str,
  track_ms: z.number().int().optional().describe("suivre la cible N ms (max 5000) et mesurer son recul"),
}, (a) => B.botAttack({ entityId: a.entity_id, type: a.type, name: a.name, trackMs: a.track_ms }));

tool("bots", "bot_drop", "Lâche l'objet en main (ou slot/nom), toute la pile ou count.", {
  slot: z.number().int().optional(),
  name: str,
  count: z.number().int().min(1).optional(),
  all: z.boolean().optional(),
}, (a) => B.botDrop(a));

tool("bots", "bot_dig", "Casse le bloc visé ou x,y,z.", { x: num, y: num, z: num }, (a) => B.botDig(a));

tool("bots", "bot_place_block", "Pose le bloc en main contre une face du bloc x,y,z.", {
  x: z.number(), y: z.number(), z: z.number(),
  face: z.enum(["up", "down", "north", "south", "east", "west"]).optional().describe("défaut up"),
}, (a) => B.botPlaceBlock(a));

// ---------- scenarios ----------
tool("scenarios", "scenario_list", "Scénarios disponibles (description, étapes).", {}, formatScenarioList);

tool("scenarios", "scenario_run", "Joue un scénario et vérifie ses attentes. Succès = une ligne ; échec = étape, attentes, vu, 10 derniers messages. Rapport complet dans reports/<nom>.txt.", {
  name: z.string().describe("sans .json"),
}, async (a) => (await runScenario(a.name)).rapport);

// ---------- ingame : demandes « !claude » ----------
tool("ingame", "ingame_requests", "Demandes en jeu (!claude) non lues des propriétaires autorisés (XEN_TESTER_OWNERS), avec contexte, encadrées par des balises de sécurité.", {
  clear: z.boolean().optional().describe("défaut true"),
}, (a) => getIngameRequests({ clear: a.clear !== false }));

// ---------- mumble (Murmur de TEST, jamais celui de prod) ----------
tool("mumble", "mumble_start", "Démarre le Murmur de test (WSL, ports 64800 / ICE 6503) et y branche le plugin vocal du serveur de test. Arrêt seul après 10 min sans appel.", {}, M.mumbleStart);
tool("mumble", "mumble_stop", "Arrête le Murmur de test et débranche le plugin vocal.", {}, M.mumbleStop);
tool("mumble", "mumble_connect", "Client Mumble lié au bot du même pseudo (position recopiée, proximité liée). Sans port : le bot tape la commande de lien du plugin vocal (config).", {
  username: z.string(),
  port: z.number().int().optional(),
  password: str,
}, (a) => M.mumbleConnect(a.username, a.port, a.password));
tool("mumble", "mumble_state", "Salons du vocal de la partie, qui est où, muet/sourd.", {}, M.mumbleState);
tool("mumble", "mumble_speak", "Le client parle (son de test) pendant N s.", {
  username: z.string(),
  seconds: z.number().min(0.1).max(30).optional().describe("défaut 2"),
}, (a) => M.mumbleSpeak(a.username, a.seconds));
tool("mumble", "mumble_cut", "Coupe l'audio de proximité du client pendant N s (mod Mumble Link perdu).", {
  username: z.string(),
  seconds: z.number().min(1).max(120),
}, (a) => M.mumbleCut(a.username, a.seconds));
tool("mumble", "mumble_disconnect", "Déconnecte un client Mumble, ou 'all'.", { username: str }, (a) => M.mumbleDisconnect(a.username));

// ---------- visual ----------
tool("visual", "bot_view", "Vue 3D approchée du bot actif (prismarine-viewer) sur http://127.0.0.1:<port>, à capturer avec un navigateur. Ni menus ni interface.", {
  port: z.number().int().optional().describe("défaut 3007, un par bot"),
  first_person: z.boolean().optional(),
}, (a) => B.botView(a.port, a.first_person));

tool("visual", "client_start", "Lance le vrai client Minecraft (vanilla, compte hors ligne, OP) vers le serveur de test. ~600 Mo ; arrêt seul après 10 min sans capture.", {
  username: str.describe("défaut Camera"),
}, async (a) => {
  const name = a.username || "Camera";
  await executeRcon(`op ${name}`).catch(() => "");
  return C.clientStart(name);
});
tool("visual", "client_stop", "Arrête le vrai client.", {}, C.clientStop);
tool("visual", "client_screenshot", "Capture de la fenêtre du vrai client (854 px max, ~500 à 1 000 tokens). Lire en texte tout ce qui existe en texte (chat, HUD, fenêtres).", {
  zone: z.enum(["tout", "barre_action", "scoreboard", "centre", "menu", "titre"]).optional().describe("défaut tout"),
}, async (a) => {
  const s = await C.clientScreenshot(a.zone);
  return { content: [{ type: "image", data: s.png, mimeType: "image/png" }, { type: "text", text: s.info }] };
});
tool("visual", "client_camera", "Place le joueur du vrai client par RCON : téléporte (x y z, yaw, pitch en degrés), mode spectateur si demandé.", {
  username: str.describe("défaut Camera"),
  x: z.number(), y: z.number(), z: z.number(),
  yaw: num, pitch: num,
  spectator: z.boolean().optional(),
}, (a) => C.clientCamera(a));

async function main() {
  await server.connect(new StdioServerTransport());
  console.error(`[xen-tester] Serveur MCP démarré (${count} outils, groupes : ${[...enabledGroups].join(", ")}).`);
}

main().catch((err) => {
  console.error("[xen-tester] Erreur fatale au démarrage du serveur MCP :", err);
  process.exit(1);
});
