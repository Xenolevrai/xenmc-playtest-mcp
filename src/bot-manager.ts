import mineflayer, { Bot } from "mineflayer";
import pathfinderPkg from "mineflayer-pathfinder";
import prismarineChat from "prismarine-chat";
import nbt from "prismarine-nbt";
import prismarineItem from "prismarine-item";
import { Vec3 } from "vec3";
import { executeRcon } from "./rcon.js";
import { serverConfig, botsConfig } from "./config.js";
import { truncate, stripColorCodes, formatMessages } from "./utils.js";
import { handleIncomingChat } from "./ingame-requests.js";
import { ensureDb } from "./server-manager.js";

const { pathfinder, Movements, goals } = pathfinderPkg;

const MOVE_PACKETS = new Set(["flying", "position", "look", "position_look"]);
const ACTION_PACKETS = new Set(["block_place", "use_entity", "window_click", "arm_animation", "block_dig",
  "held_item_slot", "entity_action", "close_window"]);

/**
 * Un vrai client 1.8 envoie ses actions juste avant le paquet de mouvement du tick ; Mineflayer les envoie
 * n'importe quand et GrimAC les annule (check « Post »). On les retient jusqu'au prochain mouvement.
 */
function orderLikeVanilla18(bot: Bot): void {
  const client = bot._client as any;
  const raw = client.write.bind(client);
  const queue: [string, any][] = [];
  const flush = () => { for (const [n, p] of queue.splice(0)) raw(n, p); };
  client.write = (name: string, params: any) => {
    if (ACTION_PACKETS.has(name) && bot.entity) {
      queue.push([name, params]);
      setTimeout(flush, 150); // aucun mouvement envoyé (mort, chargement) : on n'attend pas plus
      return;
    }
    if (MOVE_PACKETS.has(name)) flush();
    raw(name, params);
  };
}
const ChatMessage = (prismarineChat as any)("1.8.8");

export interface BotMessage {
  id: number;
  type: "chat" | "action_bar" | "title" | "subtitle";
  text: string;
  timestamp: string;
}

// Plusieurs bots peuvent être connectés ; tous les outils agissent sur le bot « actif » (bot_select).
interface Session {
  bot: Bot;
  lastActionBar: string;
  lastReadMessageId: number;
  messages: BotMessage[];
  /** Dernières vitesses imposées par le serveur à ce bot (recul), en blocs/tick, la plus récente en dernier. */
  velocities?: { x: number; y: number; z: number; at: number }[];
  /** Particules et sons reçus (bot_fx), plafonnés à 3000. */
  fx?: { label: string; count: number; x: number; y: number; z: number; at: number }[];
  fxReadAt?: number;
  /** Forme (chiffres ignorés) de la dernière barre d'action montrée dans les « nouveaux messages ». */
  lastBarShape?: string;
}
const sessions = new Map<string, Session>();
let active: Session | null = null;
let botInstance: Bot | null = null; // = active?.bot
let isConnecting = false;
let nextMessageId = 1;
const MAX_MESSAGES = 200;
const NO_SESSION: Session = { bot: null as any, lastActionBar: "", lastReadMessageId: 0, messages: [] };
const cur = (): Session => active || NO_SESSION;

function setActive(s: Session | null): void {
  active = s;
  botInstance = s ? s.bot : null;
}

function addMessage(s: Session, msg: BotMessage): void {
  s.messages.push(msg);
  if (s.messages.length > MAX_MESSAGES) {
    s.messages.shift();
  }
}

/** Rend actif le bot <username> (déjà connecté). */
export function botSelect(username: string): string {
  const s = sessions.get(username.toLowerCase());
  if (!s) {
    return `Aucun bot connecté sous '${username}'. Connectés : ${botList()}`;
  }
  setActive(s);
  return `Bot actif : ${s.bot.username}.`;
}

/** Liste des bots connectés, le bot actif marqué d'une étoile. */
export function botList(): string {
  if (sessions.size === 0) return "(aucun bot connecté)";
  return [...sessions.values()]
    .map((s) => (s === active ? "*" : "") + s.bot.username)
    .join(", ");
}

/**
 * Convertit un message (JSON ou string) en texte avec codes § préservés.
 */
/** Composant de texte en NBT (clients 1.20.3+, via ViaVersion) -> JSON ordinaire. */
const isTag = (v: any): boolean => !!v && typeof v === "object" && "type" in v && "value" in v;
const unNbt = (o: any): any =>
  isTag(o)
    ? (nbt as any).simplify(o)
    : o && typeof o === "object" && !Array.isArray(o) && Object.values(o).some(isTag)
      ? (nbt as any).simplify({ type: "compound", value: o }) // composé sans enveloppe (titres 1.21)
      : o;

/** Titre de fenêtre en texte § (chaîne JSON en 1.8, composant NBT en 1.20.5+). */
export const windowTitle = (win: any): string => (win ? String(toFormattedMotd(win.title)) : "");

function toFormattedMotd(raw: any): string {
  if (raw === undefined || raw === null) return "";
  raw = unNbt(raw);
  try {
    if (typeof raw === "string") {
      const trimmed = raw.trim();
      if (trimmed.startsWith('"')) return JSON.parse(trimmed); // Spigot envoie action bar / ligne vide en chaîne JSON
      if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
        const parsed = unNbt(JSON.parse(trimmed));
        const chat = new ChatMessage(parsed);
        return chat.toMotd ? chat.toMotd() : chat.toString();
      }
      return raw;
    }
    const chat = new ChatMessage(raw);
    return chat.toMotd ? chat.toMotd() : chat.toString();
  } catch {
    return typeof raw === "string" ? raw : JSON.stringify(raw);
  }
}

/**
 * Récupère le dernier ID de message assigné.
 */
export function getLastMessageId(): number {
  return nextMessageId - 1;
}

/**
 * Récupère les messages reçus depuis un certain ID.
 */
export function getMessagesSince(fromId: number): BotMessage[] {
  return cur().messages.filter((m) => m.id > fromId);
}

/**
 * Récupère le texte de la dernière barre d'action.
 */
export function getCurrentActionBarText(): string {
  return cur().lastActionBar;
}

/**
 * Retourne l'instance actuelle du bot (ou null).
 */
export function getBotByName(name: string): Bot | null {
  return sessions.get(name.toLowerCase())?.bot ?? null;
}

export function getActiveBot(): Bot | null {
  return botInstance;
}

/**
 * Récupère le texte de tous les nouveaux messages non lus et avance le curseur de lecture.
 */
export function getNewMessagesText(): string {
  const s = cur();
  const unread = s.messages.filter((m) => m.id > s.lastReadMessageId);
  if (unread.length === 0) return "";
  s.lastReadMessageId = s.messages[s.messages.length - 1].id;
  // Barre d'action montrée seulement si sa forme a changé depuis la dernière réponse (pas pour un chiffre qui monte).
  const { lines, lastShape } = formatMessages(unread, s.lastBarShape);
  if (lastShape !== undefined) s.lastBarShape = lastShape;
  return lines.join("\n");
}

/**
 * Formate la fenêtre actuellement ouverte sur le client Mineflayer.
 */
export function formatCurrentWindow(detail = false): string {
  const bot = requireBot();
  const win = bot.currentWindow;
  if (!win) {
    return "(aucune fenêtre ouverte)";
  }

  const formattedTitle = windowTitle(win);

  const containerSlotsCount =
    typeof (win as any).inventoryStart === "number"
      ? (win as any).inventoryStart
      : win.slots.length - 36;

  const containerLines: string[] = [];
  const decorSlots: number[] = [];

  for (let i = 0; i < containerSlotsCount; i++) {
    const it = win.slots[i];
    if (!it) continue;
    const plainName = stripColorCodes(toFormattedMotd(it.customName || "")).trim();
    // Cases décoratives (vitre sans nom, ou tout objet au nom vide) : regroupées sur une ligne
    if ((it.name.endsWith("glass_pane") && !plainName) || (it.customName && !plainName)) {
      decorSlots.push(i);
      continue;
    }
    if (!detail) {
      containerLines.push(compactSlot(i, it));
      continue;
    }

    const custom = (it.customName ? ` '${toFormattedMotd(it.customName)}§r'` : "") + skullTexture(it);
    const isShiny =
      (it.enchants && it.enchants.length > 0) ||
      !!(it as any).nbt?.value?.ench ||
      !!(it as any).nbt?.value?.StoredEnchantments;
    const shinyTag = isShiny ? " [Brillant]" : "";

    let line = `- Slot ${i} : ${it.displayName || it.name}${custom} x${it.count}${shinyTag}`;
    if (it.customLore && (Array.isArray(it.customLore) ? it.customLore.length > 0 : Boolean(it.customLore))) {
      const loreStr = loreLines(it).join(" | ");
      line += `\n    Lore: ${loreStr}`;
    }
    containerLines.push(line);
  }

  if (!detail) {
    return `Fenêtre "${formattedTitle}" (${containerSlotsCount} cases) :\n` +
      (containerLines.length ? containerLines.join("\n") : "(vide)") +
      (decorSlots.length ? `\ndécor (${decorSlots.length}) : ${ranges(decorSlots)}` : "");
  }
  let out = `Fenêtre : "${formattedTitle}" (${containerSlotsCount} cases dans le conteneur)`;
  if (containerLines.length > 0) {
    out += `\nCases occupées (${containerLines.length}) :\n` + containerLines.join("\n");
  } else {
    out += `\nCases occupées : (conteneur vide)`;
  }
  if (decorSlots.length > 0) {
    out += `\nVitres décoratives sans nom (${decorSlots.length}) : slots ${decorSlots.join(", ")}`;
  }

  return out;
}

/** Mise en forme courte : les codes de style (gras, italique, reset) tombent, une suite de couleurs garde la dernière. */
const shortFmt = (t: string): string => t.replace(/§[k-or]/gi, "").replace(/(?:§[0-9a-f])+(§[0-9a-f])/gi, "$1").replace(/§[0-9a-f](\s*)$/i, "$1");

/** 1,2,3,7,9,10 -> "1-3, 7, 9-10" */
function ranges(nums: number[]): string {
  const out: string[] = [];
  for (let i = 0; i < nums.length; i++) {
    let j = i;
    while (j + 1 < nums.length && nums[j + 1] === nums[j] + 1) j++;
    out.push(j > i ? `${nums[i]}-${nums[j]}` : `${nums[i]}`);
    i = j;
  }
  return out.join(", ");
}

/** Lignes de lore en texte § (chaînes en 1.8, composants de chat en 1.20.5+). */
const loreLines = (it: any): string[] =>
  (Array.isArray(it.customLore) ? it.customLore : it.customLore ? [it.customLore] : []).map((l: any) =>
    typeof l === "string" ? l : String(toFormattedMotd(l)));

/** Une case en une ligne : n° : nom (id) xN [Brillant] [Texture] | lore sur une ligne (200 car. max). */
function compactSlot(i: number, it: any): string {
  const shiny = (it.enchants && it.enchants.length > 0) || !!it.nbt?.value?.ench || !!it.nbt?.value?.StoredEnchantments;
  const name = it.customName ? `'${shortFmt(toFormattedMotd(it.customName))}' (${it.name})` : it.name;
  let line = `${i}: ${name}${it.count > 1 ? ` x${it.count}` : ""}${shiny ? " [Brillant]" : ""}${skullTexture(it)}`;
  const text = loreLines(it).map((l) => shortFmt(l).trim()).filter((l: string) => stripColorCodes(l).trim()).join(" / ");
  if (text) line += ` | ${text.length > 200 ? text.slice(0, 199) + "…" : text}`;
  return line;
}

/**
 * Après chaque action interactive : attend la réponse du serveur, capture les nouveaux messages
 * et renvoie automatiquement la fenêtre ouverte si présente.
 */
export async function getActionResultWithContext(actionSummary: string): Promise<string> {
  // Attendre 400ms pour que les paquets du serveur arrivent (chat, action bar, open_window, etc.)
  await new Promise((r) => setTimeout(r, 400));

  const newMsgs = getNewMessagesText();
  const win = botInstance && botInstance.currentWindow ? formatCurrentWindow() : null;

  let res = actionSummary;
  if (newMsgs) {
    res += `\n\n--- Nouveaux messages reçus ---\n${newMsgs}`;
  }
  if (win && win !== "(aucune fenêtre ouverte)") {
    res += `\n\n--- Fenêtre actuellement ouverte ---\n${win}`;
  }

  return truncate(res);
}

/**
 * Vérifie que le bot est connecté et prêt.
 */
function requireBot(): Bot {
  if (!botInstance || !botInstance.entity) {
    throw new Error("Le bot n'est pas connecté. Utilisez d'abord l'outil 'bot_connect'.");
  }
  return botInstance;
}

export interface ConnectOptions {
  username?: string;
  /** Version du client (défaut 1.8.8) ; une version récente passe par ViaVersion du serveur de test. */
  version?: string;
  host?: string;
  port?: number;
}

/**
 * Connecte le bot au serveur de test local.
 */
export async function botConnect(options: ConnectOptions = {}): Promise<string> {
  const username = options.username || botsConfig.defaultName;
  // Sans pseudo : on garde le bot actif. Avec un pseudo déjà connecté : on le rend actif.
  const existing = options.username ? sessions.get(username.toLowerCase()) : active;
  if (existing && existing.bot.entity) {
    setActive(existing);
    return `Le bot '${existing.bot.username}' est déjà connecté et actif (Position: ${formatVec3(
      existing.bot.entity.position
    )}). Bots connectés : ${botList()}`;
  }

  if (isConnecting) {
    return "Une connexion est déjà en cours...";
  }

  isConnecting = true;
  try {
    // OP avant l'arrivée : le Hub lit les droits dès la connexion.
    await executeRcon(`op ${username}`).catch(() => "");
    try {
      return await connectOnce(username, options);
    } catch (err: any) {
      if (String(err.message).startsWith("Délai dépassé")) throw err;
      // Expulsion ou coupure avant le spawn (« Vérification de sécurité indisponible » = MariaDB de Kali endormie ;
      // un client récent ne reçoit parfois qu'une coupure) : réveiller MariaDB puis réessayer une fois.
      const wake = await ensureDb();
      await new Promise((r) => setTimeout(r, 3000));
      const res = await connectOnce(username, options);
      return `${res}
(1re tentative refusée : ${String(err.message).replace(/^KICK:/, "")} ; ${wake})`;
    }
  } finally {
    isConnecting = false;
  }
}

function connectOnce(username: string, options: ConnectOptions): Promise<string> {
  const host = options.host || "127.0.0.1";
  const port = options.port || serverConfig.port || 25565;
  const version = options.version || botsConfig.version;

  return new Promise((resolve, reject) => {
    let settled = false;
    const done = (fn: () => void) => {
      if (!settled) {
        settled = true;
        clearTimeout(spawnTimeout);
        fn();
      }
    };
    const spawnTimeout = setTimeout(
      () =>
        done(() =>
          reject(
            new Error(
              `Délai dépassé (40s) en attendant le spawn du bot sur ${host}:${port}. Vérifiez que le serveur est bien démarré via 'server_status'.`
            )
          )
        ),
      40000
    );

    let bot: Bot;
    try {
      bot = mineflayer.createBot({
        host,
        port,
        username,
        version: version,
        auth: "offline",
        checkTimeoutInterval: 30000,
      });
    } catch (err: any) {
      done(() => reject(new Error(`Impossible d'initialiser le client Mineflayer : ${err.message || err}`)));
      return;
    }

    if (version.startsWith("1.8")) orderLikeVanilla18(bot);
    const sess: Session = { bot, lastActionBar: "", lastReadMessageId: 0, messages: [] };
    const key = username.toLowerCase();
    bot.loadPlugin(pathfinder);

    bot.once("spawn", async () => {
      sessions.set(key, sess);
      setActive(sess);
      try {
        bot.pathfinder.setMovements(new Movements(bot));
      } catch (e) {
        console.warn("[xen-tester] Avertissement init pathfinder movements:", e);
      }

      // Commande d'arrivée (config bots.onJoin, ex. /login) renvoyée tant que la réponse contient `retryWhile`
      // (un serveur qui gèle les commandes quelques secondes après l'arrivée).
      await new Promise((r) => setTimeout(r, botsConfig.joinWaitMs));
      const join = botsConfig.onJoin;
      for (let i = 0; join && i < (join.tries ?? 20) && bot.entity; i++) {
        const from = nextMessageId;
        try {
          bot.chat(join.command);
        } catch {
          // Ignoré
        }
        await new Promise((r) => setTimeout(r, 1000));
        const replies = sess.messages.filter((m) => m.id >= from && m.type === "chat");
        if (!join.retryWhile || (replies.length > 0 && !replies.some((m) => stripColorCodes(m.text).includes(join.retryWhile!)))) break;
      }
      if (!bot.entity) return; // expulsé pendant l'attente : géré par 'kicked'
      const pos = bot.entity.position;
      done(() =>
        resolve(
          `Bot '${username}' connecté avec succès sur ${host}:${port} et rendu actif !
- Position : x=${pos.x.toFixed(2)}, y=${pos.y.toFixed(2)}, z=${pos.z.toFixed(2)}
- Monde : ${bot.game.dimension || "overworld"}
- OP : accordé par RCON avant la connexion
- Bots connectés : ${botList()}`
        )
      );
    });

    // Écoute des paquets bas niveau pour capture fidèle chat / action bar / titles
    // Client récent (via ViaVersion) : le chat n'arrive plus par le paquet « chat » de la 1.8.
    if (!version.startsWith("1.8")) {
      bot.on("message", (jsonMsg: any, position: string) => {
        const formatted = jsonMsg.toMotd ? jsonMsg.toMotd() : jsonMsg.toString();
        const now = new Date().toLocaleTimeString("fr-FR");
        if (position === "game_info") sess.lastActionBar = formatted;
        addMessage(sess, { id: nextMessageId++, type: position === "game_info" ? "action_bar" : "chat", text: formatted, timestamp: now });
      });
      bot.on("title" as any, (text: any, type: string) => {
        addMessage(sess, {
          id: nextMessageId++,
          type: type === "subtitle" ? "subtitle" : "title",
          text: text?.toMotd ? text.toMotd() : toFormattedMotd(text),
          timestamp: new Date().toLocaleTimeString("fr-FR"),
        });
      });
    }

    bot._client.on("chat", (packet: { message: string; position: number }) => {
      const formatted = toFormattedMotd(packet.message);
      const now = new Date().toLocaleTimeString("fr-FR");
      if (packet.position === 2) {
        sess.lastActionBar = formatted;
        addMessage(sess, { id: nextMessageId++, type: "action_bar", text: formatted, timestamp: now });
      } else {
        addMessage(sess, { id: nextMessageId++, type: "chat", text: formatted, timestamp: now });
        // Demandes en jeu (!claude) : lues par un seul bot, le premier connecté, sinon elles seraient traitées en double
        if (sessions.values().next().value === sess) {
          handleIncomingChat(formatted, bot).catch((err) => {
            console.error("[xen-tester] Erreur lors du traitement de la demande en jeu :", err);
          });
        }
      }
    });

    bot._client.on("title", (packet: { action: number; text?: string }) => {
      if ((packet.action === 0 || packet.action === 1) && packet.text) {
        addMessage(sess, {
          id: nextMessageId++,
          type: packet.action === 0 ? "title" : "subtitle",
          text: toFormattedMotd(packet.text),
          timestamp: new Date().toLocaleTimeString("fr-FR"),
        });
      }
    });

    // Vitesse imposée par le serveur (recul exact, avant frottements) : 1/8000 bloc par tick
    bot._client.on("entity_velocity", (packet: any) => {
      if (bot.entity && packet.entityId === bot.entity.id) {
        const list = (sess.velocities ||= []);
        const v = packet.velocity || { x: packet.velocityX, y: packet.velocityY, z: packet.velocityZ }; // champ selon la version de minecraft-data
        list.push({ x: v.x / 8000, y: v.y / 8000, z: v.z / 8000, at: Date.now() });
        if (list.length > 10) list.shift();
      }
    });

    // Particules et sons (bot_fx)
    const pushFx = (label: string, count: number, x: number, y: number, z: number) => {
      const list = (sess.fx ||= []);
      list.push({ label, count, x, y, z, at: Date.now() });
      if (list.length > 3000) list.splice(0, list.length - 3000);
    };
    bot._client.on("world_particles", (p: any) => {
      const name = (bot.registry as any).particles?.[p.particleId]?.name ?? p.particleId;
      pushFx(`particule ${name}`, Math.max(1, p.particles || 1), p.x, p.y, p.z);
    });
    bot.on("soundEffectHeard" as any, (name: string, pos: any) => pushFx(`son ${name}`, 1, pos.x, pos.y, pos.z));

    const forget = () => {
      // Un ancien bot qui finit après un reconnect ne doit pas effacer le nouveau.
      if (sessions.get(key) === sess) sessions.delete(key);
      if (active === sess) setActive(sessions.values().next().value || null);
    };

    bot.on("kicked", (reason: any) => {
      console.log(`[xen-tester] Bot ${username} expulsé du serveur :`, reason);
      forget();
      done(() => reject(new Error("KICK:" + stripColorCodes(toFormattedMotd(reason)))));
    });

    bot.on("end", (reason: any) => {
      console.log(`[xen-tester] Session bot ${username} terminée.`);
      forget();
      done(() => reject(new Error(`Connexion fermée avant le spawn : ${reason}`)));
    });

    bot.on("error", (err: any) => {
      console.error("[xen-tester] Erreur bot mineflayer :", err);
      // Avant l'arrivée (mauvaise version, connexion refusée) : échec immédiat avec le message du serveur.
      done(() => reject(new Error(String(err?.message || err))));
    });
  });
}

/**
 * Déconnecte le bot actif, celui nommé, ou tous ("all").
 */
export async function botDisconnect(username?: string): Promise<string> {
  const targets =
    username === "all"
      ? [...sessions.values()]
      : username
        ? [sessions.get(username.toLowerCase())].filter((s): s is Session => !!s)
        : active
          ? [active]
          : [];
  if (targets.length === 0) {
    return username ? `Aucun bot connecté sous '${username}'.` : "Le bot est déjà déconnecté.";
  }
  for (const s of targets) {
    sessions.delete(s.bot.username.toLowerCase());
    try {
      s.bot.quit();
    } catch {
      // Ignoré
    }
  }
  if (!active || targets.includes(active)) setActive(sessions.values().next().value || null);
  return `Déconnecté : ${targets.map((s) => s.bot.username).join(", ")}. Restent : ${botList()}`;
}


function formatVelocity(v?: { x: number; y: number; z: number; at: number }): string {
  if (!v) return "(aucun)";
  return `horizontal ${Math.hypot(v.x, v.z).toFixed(3)}, vertical ${v.y.toFixed(3)} bloc/tick (x=${v.x.toFixed(3)}, z=${v.z.toFixed(3)}), il y a ${Date.now() - v.at} ms`;
}

/** Vue 3D du bot actif dans le navigateur (une fois par bot ; fermée à sa déconnexion). */
export async function botView(port = 3007, firstPerson = false): Promise<string> {
  const bot = requireBot();
  if (!(bot as any).viewer) {
    // Import à la demande : une dépendance manquante (canvas natif) ne doit pas empêcher le MCP de démarrer.
    const optional = "prismarine-viewer"; // dépendance facultative : non résolue à la compilation
    const viewerPkg: any = (await import(optional)).default;
    viewerPkg.mineflayer(bot, { port, firstPerson, viewDistance: 4 });
    bot.once("end", () => (bot as any).viewer?.close?.());
  }
  return `Vue 3D de ${bot.username} : http://127.0.0.1:${port} (pas « localhost », refusé par le navigateur des outils ; premier rendu en 5 à 10 s, puis capture). Le bot doit rester connecté pendant la capture : dans mcp-call, enchaîner des wait.`;
}

/** Texture d'une tête (SkullOwner) : fin de l'URL du skin, à comparer aux valeurs du code. */
function skullTexture(item: any): string {
  try {
    const list = item?.nbt?.value?.SkullOwner?.value?.Properties?.value?.textures?.value?.value;
    const b64 = list?.[0]?.Value?.value;
    if (!b64) return "";
    const url = JSON.parse(Buffer.from(b64, "base64").toString("utf-8"))?.textures?.SKIN?.url || "";
    return url ? ` [Texture ${url.split("/").pop()}]` : "";
  } catch {
    return "";
  }
}

/** Nom affiché d'un objet ; en client récent, customName arrive en composant JSON. */
export const itemLabel = (it: any): string => String(it.customName ? toFormattedMotd(it.customName) : it.displayName || it.name || "");

const motd = (c: any): string => (c && typeof c.toMotd === "function" ? c.toMotd() : c ? toFormattedMotd(c) : "");

/** Nom tel qu'affiché : préfixe + nom + suffixe de son équipe (pseudos au-dessus des têtes, lignes de scoreboard). */
function withTeam(bot: Bot, name: string): string {
  const team: any = (bot as any).teamMap?.[name];
  return team ? `${motd(team.prefix)}${name}${motd(team.suffix)}` : name;
}

/**
 * Affichage tête haute : scoreboard de côté, tab (en-tête, pied, noms), pseudos au-dessus des têtes,
 * barre de boss (Wither invisible en 1.8), barre d'action.
 */
export function botHud(): string {
  const bot = requireBot();
  const out: string[] = [`Affichage de ${bot.username} :`];
  const sb: any = (bot as any).scoreboard?.sidebar;
  if (sb) {
    out.push(`Scoreboard de côté : ${motd(sb.title)}`);
    for (const it of sb.items) out.push(`  [${it.value}] ${withTeam(bot, it.name)}`);
  } else {
    out.push("Scoreboard de côté : (aucun)");
  }
  const tab: any = (bot as any).tablist;
  out.push(`Tab, en-tête : ${motd(tab?.header).replace(/\n/g, " / ") || "(vide)"}`);
  out.push(`Tab, pied : ${motd(tab?.footer).replace(/\n/g, " / ") || "(vide)"}`);
  const players = Object.values(bot.players);
  out.push(
    `Tab, joueurs (${players.length}) : ` +
      players.map((p: any) => (p.displayName ? motd(p.displayName) : withTeam(bot, p.username))).join(", ")
  );
  const seen = players.filter((p: any) => p.entity && p.username !== bot.username);
  out.push(`Pseudos vus au-dessus des têtes : ${seen.map((p: any) => withTeam(bot, p.username)).join(", ") || "(personne)"}`);
  const bosses = Object.values(bot.entities).filter((e: any) => e.name === "wither" || e.name === "ender_dragon");
  out.push(
    `Barre de boss : ${
      bosses
        .map((e: any) => `${e.metadata?.[2] || e.name} (${entityHp(e) ?? "?"} / ${e.name === "wither" ? 300 : 200} PV)`)
        .join(", ") || "(aucune)"
    }`
  );
  out.push(`Barre d'action : ${cur().lastActionBar || "(aucune)"}`);
  return truncate(out.join("\n"));
}

/**
 * Particules et sons reçus depuis le dernier appel, regroupés par nom (nombre, distance la plus proche).
 */
export function botFx(filter?: string): string {
  const bot = requireBot();
  const s = cur();
  const events = (s.fx || []).filter((e) => e.at > (s.fxReadAt || 0));
  s.fxReadAt = Date.now();
  const groups = new Map<string, { n: number; dist: number }>();
  for (const e of events) {
    if (filter && !e.label.toLowerCase().includes(filter.toLowerCase())) continue;
    const d = bot.entity.position.distanceTo(new Vec3(e.x, e.y, e.z));
    const g = groups.get(e.label) || { n: 0, dist: Infinity };
    g.n += e.count;
    g.dist = Math.min(g.dist, d);
    groups.set(e.label, g);
  }
  if (groups.size === 0) return "Aucune particule ni aucun son reçu depuis le dernier appel" + (filter ? ` (filtre '${filter}')` : "") + ".";
  const lines = [...groups.entries()]
    .sort((a, b) => a[1].dist - b[1].dist)
    .map(([label, g]) => `- ${label} x${g.n} (le plus proche à ${g.dist.toFixed(1)} blocs)`);
  return truncate(`Effets reçus par ${bot.username} :\n${lines.join("\n")}`);
}

/** PV d'une entité vivante : métadonnée 6 en 1.8 (mineflayer ne la recopie pas dans entity.health). */
function entityHp(e: any): number | undefined {
  const v = e?.metadata?.[6];
  return typeof v === "number" ? Math.round(v * 10) / 10 : e?.health;
}

/**
 * Formate un Vec3 en string compact.
 */
function formatVec3(v: Vec3): string {
  return `x=${v.x.toFixed(2)}, y=${v.y.toFixed(2)}, z=${v.z.toFixed(2)}`;
}

/**
 * Formate un item Mineflayer avec son nom, customName, lore et enchantements.
 */
function formatItem(item: any): string {
  if (!item) return "(vide)";
  const custom = (item.customName ? ` '${toFormattedMotd(item.customName)}§r'` : "") + skullTexture(item);
  const enchants =
    item.enchants && item.enchants.length > 0
      ? ` [${item.enchants.map((e: any) => `${e.name} ${e.lvl}`).join(", ")}]`
      : "";
  let res = `${item.displayName || item.name}${custom} x${item.count}${enchants}`;
  if (item.customLore && item.customLore.length > 0) {
    res += `\n    Lore: ${loreLines(item).join(" | ")}`;
  }
  return res;
}

/**
 * Récupère l'état complet du bot.
 */
export async function botState(): Promise<string> {
  const bot = requireBot();
  const pos = bot.entity.position;

  // Effets actifs
  const effects = Object.values(bot.entity.effects || {})
    .map((e: any) => {
      const dur = Math.round(e.duration / 20);
      return `${e.name || e.id} amplificateur ${e.amplifier} (${dur}s restantes)`;
    })
    .join(", ");

  // Objet en main
  const held = bot.heldItem ? formatItem(bot.heldItem) : "(main vide)";

  const info = `État du joueur ${bot.username} :
- Position : ${formatVec3(pos)} (yaw: ${bot.entity.yaw.toFixed(2)}, pitch: ${bot.entity.pitch.toFixed(2)})
- Monde : ${bot.game.dimension || "overworld"}
- Santé (PV) : ${bot.health.toFixed(1)} / 20 (${(bot.health / 2).toFixed(1)} coeurs)
- Faim : ${bot.food} / 20 (saturation: ${bot.foodSaturation.toFixed(1)})
- Expérience : Niveau ${bot.experience.level} (Progression: ${Math.round(
    bot.experience.progress * 100
  )}%, Points: ${bot.experience.points})
- Mode de jeu : ${bot.game.gameMode} | Au sol : ${bot.entity.onGround ? "oui" : "non"}
- Effets actifs : ${effects || "aucun"}
- Objet en main : ${held}
- Barre d'action actuelle : ${cur().lastActionBar || "(aucune)"}
- Dernier recul reçu : ${formatVelocity(cur().velocities?.slice(-1)[0])}`;

  return truncate(info);
}

/**
 * Retourne l'inventaire complet du bot.
 */
export async function botInventory(): Promise<string> {
  const bot = requireBot();
  const items = bot.inventory.items();

  if (items.length === 0) {
    return `Inventaire de ${bot.username} : complètement vide.`;
  }

  // Équipement
  const helmet = bot.inventory.slots[5];
  const chestplate = bot.inventory.slots[6];
  const leggings = bot.inventory.slots[7];
  const boots = bot.inventory.slots[8];

  const armorLines = [
    `Casque (slot 5) : ${helmet ? formatItem(helmet) : "(aucun)"}`,
    `Plastron (slot 6) : ${chestplate ? formatItem(chestplate) : "(aucun)"}`,
    `Jambières (slot 7) : ${leggings ? formatItem(leggings) : "(aucun)"}`,
    `Bottes (slot 8) : ${boots ? formatItem(boots) : "(aucun)"}`,
  ];

  // Barre rapide (slots 36-44)
  const hotbarLines: string[] = [];
  for (let i = 36; i <= 44; i++) {
    const it = bot.inventory.slots[i];
    const isCurrent = i === bot.quickBarSlot + 36 ? " [EN MAIN]" : "";
    if (it) {
      hotbarLines.push(`Slot ${i - 36} (slot interne ${i})${isCurrent} : ${formatItem(it)}`);
    }
  }

  // Reste de l'inventaire (slots 9-35)
  const mainLines: string[] = [];
  for (let i = 9; i <= 35; i++) {
    const it = bot.inventory.slots[i];
    if (it) {
      mainLines.push(`Slot ${i} : ${formatItem(it)}`);
    }
  }

  const out = `Inventaire de ${bot.username} (${items.length} objets au total) :

=== Armure ===
${armorLines.join("\n")}

=== Barre rapide (Hotbar) ===
${hotbarLines.length > 0 ? hotbarLines.join("\n") : "(hotbar vide)"}

=== Inventaire principal ===
${mainLines.length > 0 ? mainLines.join("\n") : "(aucun autre objet)"}`;

  return truncate(out);
}

/**
 * Envoie un message de chat ou une commande et retourne le résultat avec le contexte (messages + fenêtre).
 */
export async function botChat(message: string): Promise<string> {
  const bot = requireBot();
  bot.chat(message);
  return getActionResultWithContext(`Message/commande envoyé : '${message}'`);
}

export interface MessagesOptions {
  sinceLastCall?: boolean;
  clear?: boolean;
  types?: string[];
  limit?: number;
}

/**
 * Retourne les messages reçus dans le tampon (chat, action bar, title).
 */
export async function botMessages(options: MessagesOptions = {}): Promise<string> {
  requireBot();

  const sinceLastCall = options.sinceLastCall ?? true;
  const limit = Math.min(Math.max(options.limit || 50, 1), 200);

  const s = cur();
  let filtered = s.messages;

  if (sinceLastCall) {
    filtered = filtered.filter((m) => m.id > s.lastReadMessageId);
  }

  if (options.types && options.types.length > 0) {
    const allowed = new Set(options.types.map((t) => t.toLowerCase()));
    filtered = filtered.filter((m) => allowed.has(m.type.toLowerCase()));
  }

  if (s.messages.length > 0) {
    s.lastReadMessageId = s.messages[s.messages.length - 1].id;
  }

  if (options.clear) {
    s.messages.length = 0;
    s.lastReadMessageId = 0;
  }

  if (filtered.length === 0) {
    return "Aucun nouveau message reçu.";
  }

  // Barres d'action regroupées par forme avant la limite : une jauge qui défile ne chasse plus le chat.
  return truncate(formatMessages(filtered).lines.slice(-limit).join("\n"));
}

export interface GotoOptions {
  x?: number;
  y?: number;
  z?: number;
  entityId?: number;
  playerName?: string;
  timeoutSeconds?: number;
  distance?: number;
}

/**
 * Déplace le bot vers une position ou une entité via mineflayer-pathfinder.
 */
export async function botGoto(options: GotoOptions): Promise<string> {
  const bot = requireBot();
  const timeoutSec = Math.min(Math.max(options.timeoutSeconds || 15, 1), 60);
  const targetDist = options.distance || 1;

  let goal: any;

  if (options.playerName) {
    const targetPlayer = Object.values(bot.entities).find(
      (e) => e.type === "player" && e.username?.toLowerCase() === options.playerName?.toLowerCase()
    );
    if (!targetPlayer) {
      throw new Error(`Joueur cible introuvable dans le rayon de vision : '${options.playerName}'.`);
    }
    goal = new goals.GoalFollow(targetPlayer, targetDist);
  } else if (options.entityId !== undefined) {
    const targetEntity = bot.entities[options.entityId];
    if (!targetEntity) {
      throw new Error(`Entité avec ID ${options.entityId} introuvable.`);
    }
    goal = new goals.GoalFollow(targetEntity, targetDist);
  } else if (options.x !== undefined && options.y !== undefined && options.z !== undefined) {
    goal = new goals.GoalNear(options.x, options.y, options.z, targetDist);
  } else {
    throw new Error("Veuillez spécifier des coordonnées (x, y, z) ou un nom de joueur (playerName) ou entityId.");
  }

  const startPos = bot.entity.position.clone();

  return new Promise((resolve) => {
    let finished = false;

    const timer = setTimeout(() => {
      if (finished) return;
      finished = true;
      bot.pathfinder.stop();
      const currentPos = bot.entity.position;
      const traveled = currentPos.distanceTo(startPos);
      resolve(
        `Temps écoulé (${timeoutSec}s) avant d'atteindre la destination exacte.
Position finale : ${formatVec3(currentPos)} (distance parcourue: ${traveled.toFixed(2)} blocs).`
      );
    }, timeoutSec * 1000);

    bot.pathfinder.setGoal(goal);

    bot.once("goal_reached", () => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      const endPos = bot.entity.position;
      const traveled = endPos.distanceTo(startPos);
      resolve(
        `Destination atteinte avec succès !
Position finale : ${formatVec3(endPos)} (distance parcourue: ${traveled.toFixed(2)} blocs).`
      );
    });
  });
}

export interface HoldOptions {
  slot?: number;
  name?: string;
}

/**
 * Met en main un slot de la barre rapide (0 à 8) ou un objet par son nom.
 */
export async function botHold(options: HoldOptions): Promise<string> {
  const bot = requireBot();

  if (options.slot !== undefined) {
    if (options.slot < 0 || options.slot > 8) {
      throw new Error("Le numéro de slot doit être compris entre 0 et 8 (hotbar).");
    }
    bot.setQuickBarSlot(options.slot);
    const held = bot.heldItem ? formatItem(bot.heldItem) : "(main vide)";
    return getActionResultWithContext(`Slot ${options.slot} sélectionné en main. Objet : ${held}`);
  }

  if (options.name) {
    const cleanSearch = options.name.toLowerCase();
    const item = bot.inventory.items().find((it) => {
      const n = itemLabel(it).toLowerCase();
      return n.includes(cleanSearch);
    });
    if (!item) {
      throw new Error(`Objet correspondant à '${options.name}' introuvable dans l'inventaire.`);
    }
    await bot.equip(item, "hand");
    const held = bot.heldItem ? formatItem(bot.heldItem) : "(main vide)";
    return getActionResultWithContext(`Objet '${itemLabel(item)}' équipé en main : ${held}`);
  }

  throw new Error("Veuillez spécifier soit 'slot' (0-8), soit 'name' pour l'objet à équiper.");
}

export interface LookOptions {
  x?: number;
  y?: number;
  z?: number;
  yaw?: number;
  pitch?: number;
  entityId?: number;
  playerName?: string;
}

/**
 * Oriente le regard du bot vers des coordonnées, une entité ou des angles.
 */
export async function botLook(options: LookOptions): Promise<string> {
  const bot = requireBot();

  if (options.playerName) {
    const targetPlayer = Object.values(bot.entities).find(
      (e) => e.type === "player" && e.username?.toLowerCase() === options.playerName?.toLowerCase()
    );
    if (!targetPlayer) {
      throw new Error(`Joueur cible introuvable : '${options.playerName}'.`);
    }
    const eyePos = targetPlayer.position.offset(0, targetPlayer.height || 1.6, 0);
    await bot.lookAt(eyePos); // pas de force : avec force, mineflayer n envoie pas la visée au serveur
    return `Le bot regarde maintenant le joueur '${targetPlayer.username}' (${formatVec3(eyePos)}).`;
  }

  if (options.entityId !== undefined) {
    const target = bot.entities[options.entityId];
    if (!target) {
      throw new Error(`Entité ID ${options.entityId} introuvable.`);
    }
    const eyePos = target.position.offset(0, target.height || 1.6, 0);
    await bot.lookAt(eyePos); // pas de force : avec force, mineflayer n envoie pas la visée au serveur
    return `Le bot regarde l'entité ID ${options.entityId} (${target.displayName || target.name}).`;
  }

  if (options.x !== undefined && options.y !== undefined && options.z !== undefined) {
    const targetPos = new Vec3(options.x, options.y, options.z);
    await bot.lookAt(targetPos);
    return `Le bot regarde les coordonnées : ${formatVec3(targetPos)}.`;
  }

  if (options.yaw !== undefined || options.pitch !== undefined) {
    // Un seul angle donné : l'autre reste tel quel.
    options = { ...options, yaw: options.yaw ?? bot.entity.yaw, pitch: options.pitch ?? bot.entity.pitch };
    // Radians Mineflayer (+ = haut) ; un pitch au-delà de ±π/2 est en degrés Minecraft (- = haut, scénarios à ±89).
    // Borné comme un vrai client (GrimAC rejette un pitch impossible : BadPacketsD).
    let pitch = Math.abs(options.pitch!) > Math.PI / 2 ? (-options.pitch! * Math.PI) / 180 : options.pitch!;
    pitch = Math.max(-Math.PI / 2, Math.min(Math.PI / 2, pitch));
    await bot.look(options.yaw!, pitch);
    return `Orientation définie : yaw=${options.yaw}, pitch=${options.pitch}.`;
  }

  throw new Error("Spécifiez des coordonnées (x,y,z), des angles (yaw,pitch) ou une entité (playerName, entityId).");
}

export interface EntitiesOptions {
  radius?: number;
  type?: string;
}

/**
 * Scanne les entités visibles autour du bot.
 */
export async function botEntities(options: EntitiesOptions = {}): Promise<string> {
  const bot = requireBot();
  const maxRadius = Math.min(Math.max(options.radius || 16, 1), 64);
  const myPos = bot.entity.position;
  const filterType = options.type ? options.type.toLowerCase() : null;

  const nearby = Object.values(bot.entities)
    .filter((e) => e.id !== bot.entity.id)
    .filter((e) => e.position && e.position.distanceTo(myPos) <= maxRadius)
    .filter((e) => {
      if (!filterType || filterType === "all") return true;
      return e.type?.toLowerCase() === filterType;
    })
    .map((e) => {
      const dist = e.position.distanceTo(myPos);
      const name = e.username || e.displayName || e.name || "inconnu";
      const hpVal = entityHp(e);
      const tag = typeof (e as any).metadata?.[2] === "string" && (e as any).metadata[2] ? ` '${(e as any).metadata[2]}§r'` : "";
      const hp = (hpVal !== undefined ? ` (PV: ${hpVal})` : "") + tag;
      return {
        id: e.id,
        type: e.type,
        name,
        dist,
        pos: formatVec3(e.position),
        hp,
      };
    })
    .sort((a, b) => a.dist - b.dist);

  if (nearby.length === 0) {
    return `Aucune entité détectée dans un rayon de ${maxRadius} blocs.`;
  }

  const lines = nearby.map(
    (e) => `- [ID ${e.id}] ${e.name} (${e.type}) : ${e.dist.toFixed(1)}m à ${e.pos}${e.hp}`
  );

  return truncate(
    `Entités détectées dans un rayon de ${maxRadius} blocs (${nearby.length}) :\n${lines.join("\n")}`
  );
}

export interface BlockOptions {
  maxDistance?: number;
  radius?: number;
  x?: number;
  y?: number;
  z?: number;
}

/**
 * Inspecte le bloc visé par le bot ou des blocs autour.
 */
export async function botBlock(options: BlockOptions = {}): Promise<string> {
  const bot = requireBot();

  let targetBlock: any = null;

  if (options.x !== undefined && options.y !== undefined && options.z !== undefined) {
    targetBlock = bot.blockAt(new Vec3(options.x, options.y, options.z));
  } else {
    const maxDist = Math.min(Math.max(options.maxDistance || 5, 1), 10);
    targetBlock = bot.blockAtCursor(maxDist);
  }

  // Blocs immédiats autour du bot
  const feetPos = bot.entity.position.floored();
  const belowFeet = bot.blockAt(feetPos.offset(0, -1, 0));
  const atFeet = bot.blockAt(feetPos);
  const atHead = bot.blockAt(feetPos.offset(0, 1, 0));

  let info = `Inspection des blocs :
- Bloc sous les pieds (y-1) : ${belowFeet?.name || "inconnu"} à ${formatVec3(feetPos.offset(0, -1, 0))}
- Bloc aux pieds (y=0) : ${atFeet?.name || "inconnu"} à ${formatVec3(feetPos)}
- Bloc à la tête (y+1) : ${atHead?.name || "inconnu"} à ${formatVec3(feetPos.offset(0, 1, 0))}`;

  if (targetBlock) {
    info += `\n\n- Bloc visé : ${targetBlock.name} (${targetBlock.displayName})
  Position : ${formatVec3(targetBlock.position)}
  Dureté : ${targetBlock.hardness}
  Données (metadata) : ${targetBlock.metadata}`;
  } else {
    info += `\n\n- Bloc visé : Aucun bloc dans la ligne de mire directe.`;
  }

  return truncate(info);
}

export interface WaitOptions {
  seconds?: number;
  ticks?: number;
}

/**
 * Attend un nombre de secondes ou de ticks (max 60s).
 */
export async function botWait(options: WaitOptions): Promise<string> {
  let ms = 1000;
  if (options.seconds !== undefined) {
    ms = options.seconds * 1000;
  } else if (options.ticks !== undefined) {
    ms = options.ticks * 50;
  }

  // Max 60 secondes
  ms = Math.min(Math.max(ms, 50), 60000);

  await new Promise((r) => setTimeout(r, ms));
  return `Attente de ${(ms / 1000).toFixed(2)} seconde(s) terminée.`;
}

// ==========================================
// OUTILS IA4 : MENUS, CLICS, ACTIONS & COMBAT
// ==========================================

/**
 * Retourne le contenu de la fenêtre d'inventaire / GUI actuellement ouverte.
 */
export async function botWindow(detail = false): Promise<string> {
  requireBot();
  return formatCurrentWindow(detail);
}

export interface ClickOptions {
  slot: number;
  button?: "left" | "right";
  shift?: boolean;
}

/**
 * Clique sur une case de la fenêtre ouverte.
 */
export async function botClick(options: ClickOptions): Promise<string> {
  const bot = requireBot();
  if (!bot.currentWindow) {
    throw new Error("Aucune fenêtre n'est actuellement ouverte. Impossible de cliquer.");
  }

  const slot = options.slot;
  if (slot < 0 || slot >= bot.currentWindow.slots.length) {
    throw new Error(
      `Slot invalide : ${slot}. La fenêtre courante contient ${bot.currentWindow.slots.length} cases (slots 0 à ${
        bot.currentWindow.slots.length - 1
      }).`
    );
  }

  const mouseButton = options.button === "right" ? 1 : 0;
  const mode = options.shift ? 1 : 0;
  const targetItem = bot.currentWindow.slots[slot];
  const itemDesc = targetItem
    ? `${itemLabel(targetItem)} x${targetItem.count}`
    : "(case vide)";

  const clickType = `${options.shift ? "Shift + " : ""}${options.button === "right" ? "Clic droit" : "Clic gauche"}`;

  await bot.clickWindow(slot, mouseButton, mode);

  return getActionResultWithContext(`${clickType} effectué sur le slot ${slot} (${itemDesc}).`);
}

/**
 * Ferme la fenêtre actuellement ouverte.
 */
export async function botCloseWindow(): Promise<string> {
  const bot = requireBot();
  if (!bot.currentWindow) {
    return "Aucune fenêtre n'est actuellement ouverte.";
  }
  const title = windowTitle(bot.currentWindow);
  bot.closeWindow(bot.currentWindow);
  return getActionResultWithContext(`Fenêtre "${title}" fermée.`);
}

export interface UseOptions {
  sneak?: boolean;
}

/**
 * Clic droit dans le vide avec l'objet en main (avec option accroupi).
 */
export async function botUse(options: UseOptions = {}): Promise<string> {
  const bot = requireBot();
  const sneak = !!options.sneak;

  if (sneak) {
    bot.setControlState("sneak", true);
    await new Promise((r) => setTimeout(r, 60));
  }

  // Regard posé sur une entité proche (marchand, PNJ) : clic droit sur elle, sinon sur l'objet.
  const target = bot.entityAtCursor(4);
  if (target) {
    // Comme un vrai client : INTERACT_AT puis INTERACT (sinon GrimAC PacketOrderC).
    await bot.activateEntityAt(target, target.position.offset(0, 1, 0));
    await bot.activateEntity(target);
  } else if (bot.supportFeature("useItemWithBlockPlace")) {
    // Comme un vrai client 1.8 : BlockPos(-1,-1,-1), curseur 0 (Mineflayer envoie y=255 et -1 : BadPacketsU de GrimAC).
    (bot as any).usingHeldItem = true;
    bot._client.write("block_place", {
      location: { x: -1, y: -1, z: -1 },
      direction: -1,
      heldItem: ((prismarineItem as any)(bot.version)).toNotch(bot.heldItem),
      cursorX: 0,
      cursorY: 0,
      cursorZ: 0,
    });
  } else bot.activateItem();

  if (sneak) {
    await new Promise((r) => setTimeout(r, 150));
    bot.setControlState("sneak", false);
  }

  const heldDesc = bot.heldItem
    ? `${itemLabel(bot.heldItem)}`
    : "(main vide)";

  return getActionResultWithContext(
    `Clic droit${sneak ? " (accroupi)" : ""} utilisé avec l'objet en main : ${heldDesc}.`
  );
}

export interface SwingOptions {
  sneak?: boolean;
}

/**
 * Clic gauche dans le vide (swingArm, avec option accroupi).
 */
export async function botSwing(options: SwingOptions = {}): Promise<string> {
  const bot = requireBot();
  const sneak = !!options.sneak;

  if (sneak) {
    bot.setControlState("sneak", true);
    await new Promise((r) => setTimeout(r, 60));
  }

  const oldYaw = bot.entity.yaw;
  const oldPitch = bot.entity.pitch;

  // Orienter le regard vers le ciel/air pour garantir que Spigot déclenche LEFT_CLICK_AIR
  try {
    await bot.look(oldYaw, -1.0, true);
  } catch {}

  bot.swingArm("right");

  try {
    await bot.look(oldYaw, oldPitch, true);
  } catch {}

  if (sneak) {
    await new Promise((r) => setTimeout(r, 150));
    bot.setControlState("sneak", false);
  }

  const heldDesc = bot.heldItem
    ? `${itemLabel(bot.heldItem)}`
    : "(main vide)";

  return getActionResultWithContext(
    `Clic gauche dans le vide (swing)${sneak ? " (accroupi)" : ""} avec l'objet en main : ${heldDesc}.`
  );
}

const CONTROLS = ["forward", "back", "left", "right", "jump", "sprint", "sneak"] as const;

/**
 * Maintient une commande de mouvement pendant ms puis la relâche. Rend la main tout de suite
 * (sans attendre la fin) : un autre bot peut agir pendant le saut, le sprint, etc.
 */
export function botControl(control: string, ms = 300): string {
  const bot = requireBot();
  const c = control.toLowerCase() as (typeof CONTROLS)[number];
  if (!CONTROLS.includes(c)) {
    throw new Error(`Commande inconnue '${control}'. Possibles : ${CONTROLS.join(", ")}`);
  }
  const dur = Math.min(Math.max(ms, 50), 30000);
  bot.setControlState(c, true);
  setTimeout(() => bot.setControlState(c, false), dur);
  return `${bot.username} : '${c}' maintenu ${dur} ms (au sol au départ : ${bot.entity.onGround ? "oui" : "non"}).`;
}

export interface AttackOptions {
  entityId?: number;
  type?: string;
  name?: string;
  /** Après le coup, suit la cible pendant ce nombre de ms et rapporte son recul (déplacement horizontal, hauteur). */
  trackMs?: number;
}

/**
 * Attaque une entité par ID ou la plus proche par type/nom, en allant à portée si besoin.
 */
export async function botAttack(options: AttackOptions = {}): Promise<string> {
  const bot = requireBot();
  const calledAt = Date.now();
  let target: any = null;

  if (options.entityId !== undefined) {
    target = bot.entities[options.entityId];
    if (!target) {
      throw new Error(`Entité ID ${options.entityId} introuvable.`);
    }
  } else {
    const myPos = bot.entity.position;
    const candidates = Object.values(bot.entities)
      .filter((e) => e.id !== bot.entity.id && e.position)
      .filter((e) => {
        if (options.type && e.type?.toLowerCase() !== options.type.toLowerCase()) {
          return false;
        }
        if (options.name) {
          const n = (e.username || e.displayName || e.name || "").toLowerCase();
          if (!n.includes(options.name.toLowerCase())) {
            return false;
          }
        }
        if (!options.type && !options.name) {
          return e.type === "mob" || e.type === "player" || entityHp(e) !== undefined;
        }
        return true;
      })
      .map((e) => ({ entity: e, dist: e.position.distanceTo(myPos) }))
      .sort((a, b) => a.dist - b.dist);

    if (candidates.length === 0) {
      throw new Error("Aucune entité cible trouvée à attaquer.");
    }
    target = candidates[0].entity;
  }

  const dist = target.position.distanceTo(bot.entity.position);

  // Si cible à plus de 3 blocs, se déplacer à portée d'attaque (2 blocs)
  if (dist > 3.0) {
    try {
      const defaultMove = new Movements(bot);
      bot.pathfinder.setMovements(defaultMove);
      await new Promise<void>((resolve) => {
        const timeout = setTimeout(() => {
          bot.pathfinder.stop();
          resolve();
        }, 5000);

        bot.pathfinder.setGoal(
          new goals.GoalNear(target.position.x, target.position.y, target.position.z, 2.0)
        );
        bot.once("goal_reached", () => {
          clearTimeout(timeout);
          resolve();
        });
      });
    } catch {
      // Ignoré
    }
  }

  // Regarder la cible
  try {
    const eyePos = target.position.offset(0, target.height || 1.6, 0);
    await bot.lookAt(eyePos, true); // instantané ; sans force, ~1 s de retard
    // La visée part avec le paquet de mouvement du tick suivant : frapper après, comme un joueur déjà sur sa cible.
    await bot.waitForTicks(2);
  } catch {}

  // Frapper la cible
  const start = target.position.clone();
  const hitAt = Date.now();
  const victim = target.username ? sessions.get(String(target.username).toLowerCase()) : undefined;
  const victimAir = victim ? (victim.bot.entity.onGround ? "au sol" : `en l'air (vitesse verticale ${victim.bot.entity.velocity.y.toFixed(3)})`) : "";
  const hpBefore = entityHp(target);
  bot.attack(target);

  let recul = "";
  const trackMs = Math.min(Math.max(options.trackMs || 0, 0), 5000);
  if (trackMs > 0) {
    let maxH = 0;
    let maxY = 0;
    const t0 = Date.now();
    while (Date.now() - t0 < trackMs) {
      await new Promise((r) => setTimeout(r, 50));
      const p = target.position;
      maxH = Math.max(maxH, Math.hypot(p.x - start.x, p.z - start.z));
      maxY = Math.max(maxY, p.y - start.y);
    }
    const end = target.position;
    recul = `
Recul observé sur ${trackMs} ms : max ${maxH.toFixed(2)} blocs à l'horizontale, montée max ${maxY.toFixed(2)} bloc, final ${Math.hypot(end.x - start.x, end.z - start.z).toFixed(2)} blocs.`;
  }

  const targetName = target.username || target.displayName || target.name || `Entité ${target.id}`;
  const res = await getActionResultWithContext(`Attaque portée sur ${targetName} [ID ${target.id}].${recul}`);
  const hpAfter = entityHp(target);
  let out = hpAfter !== undefined ? `${res}
PV de la cible : ${hpBefore ?? "?"} -> ${hpAfter}` : res;
  // Cible = un autre de nos bots : on lit la vitesse exacte que le serveur lui a envoyée
  if (victim) {
    out += `
${target.username} était ${victimAir} au moment du coup (${hitAt - calledAt} ms après l'appel).`;
    // Tous les paquets après le coup : en 1.8 le recul vanilla part d'abord, une correction de plugin (setVelocity) suit
    const vs = (victim.velocities || []).filter((e) => e.at >= hitAt);
    out += `
Recul envoyé à ${target.username} : ${vs.length ? vs.map((v, i) => `
  ${i + 1}. ${formatVelocity(v)}`).join("") : "aucun paquet de vitesse depuis le coup"}`;
  }
  return out;
}

export interface DropOptions {
  slot?: number;
  name?: string;
  count?: number;
  all?: boolean;
}

/**
 * Lâche l'objet en main (ou un slot/nom donné) au sol, tout ou une partie de la pile.
 */
export async function botDrop(options: DropOptions = {}): Promise<string> {
  const bot = requireBot();

  let item: any = bot.heldItem;
  if (options.slot !== undefined) {
    item = bot.inventory.slots[options.slot] || null;
  } else if (options.name) {
    const cleanSearch = options.name.toLowerCase();
    item = bot.inventory.items().find((it) => itemLabel(it).toLowerCase().includes(cleanSearch)) || null;
  }

  if (!item) {
    throw new Error("Aucun objet à lâcher (main vide, ou slot/nom introuvable).");
  }

  const desc = formatItem(item);
  if (options.all || options.count === undefined) {
    await bot.tossStack(item);
  } else {
    await bot.toss(item.type, item.metadata, Math.max(1, options.count));
  }

  return getActionResultWithContext(`Objet lâché au sol : ${desc}.`);
}

export interface DigOptions {
  x?: number;
  y?: number;
  z?: number;
}

/**
 * Casse le bloc visé (ligne de mire) ou le bloc aux coordonnées données.
 */
export async function botDig(options: DigOptions = {}): Promise<string> {
  const bot = requireBot();

  const block =
    options.x !== undefined && options.y !== undefined && options.z !== undefined
      ? bot.blockAt(new Vec3(options.x, options.y, options.z))
      : bot.blockAtCursor(5);

  if (!block || block.name === "air") {
    throw new Error("Aucun bloc cassable à cette position ou dans la ligne de mire.");
  }

  const desc = `${block.name} à ${formatVec3(block.position)}`;
  await bot.dig(block);

  return getActionResultWithContext(`Bloc cassé : ${desc}.`);
}

export interface PlaceBlockOptions {
  x: number;
  y: number;
  z: number;
  face?: "up" | "down" | "north" | "south" | "east" | "west";
}

const FACE_VECTORS: Record<string, Vec3> = {
  up: new Vec3(0, 1, 0),
  down: new Vec3(0, -1, 0),
  north: new Vec3(0, 0, -1),
  south: new Vec3(0, 0, 1),
  east: new Vec3(1, 0, 0),
  west: new Vec3(-1, 0, 0),
};

/**
 * Pose le bloc actuellement en main contre une face du bloc de référence donné.
 */
export async function botPlaceBlock(options: PlaceBlockOptions): Promise<string> {
  const bot = requireBot();

  const refBlock = bot.blockAt(new Vec3(options.x, options.y, options.z));
  if (!refBlock) {
    throw new Error(`Bloc de référence introuvable à (${options.x}, ${options.y}, ${options.z}).`);
  }

  const faceVector = FACE_VECTORS[options.face || "up"];
  const heldDesc = bot.heldItem ? formatItem(bot.heldItem) : null;
  if (!bot.heldItem) {
    throw new Error("Aucun bloc en main à poser. Utilisez 'bot_hold' d'abord.");
  }

  await bot.placeBlock(refBlock, faceVector);

  return getActionResultWithContext(
    `Bloc posé (${heldDesc}) contre la face '${options.face || "up"}' de ${refBlock.name} à ${formatVec3(refBlock.position)}.`
  );
}
