import fs from "node:fs";
import path from "node:path";

import { serverStart, serverStop, serverStatus, serverLog, testDb } from "./server-manager.js";
import { executeRcon } from "./rcon.js";
import { serverDeploy } from "./deployer.js";
import {
  botConnect,
  botDisconnect,
  botState,
  botInventory,
  botChat,
  botMessages,
  botGoto,
  botHold,
  botLook,
  botEntities,
  botBlock,
  botWait,
  botWindow,
  botClick,
  botCloseWindow,
  botUse,
  botSwing,
  botAttack,
  botDig,
  botSelect,
  botControl,
  botHud,
  botFx,
  botView,
  getLastMessageId,
  getMessagesSince,
  getCurrentActionBarText,
  getActiveBot,
  BotMessage,
  windowTitle,
  itemLabel,
} from "./bot-manager.js";
import { clientStart, clientStop, clientScreenshot, clientCamera } from "./client.js";
import { mumbleStart, mumbleStop, mumbleConnect, mumbleState, mumbleSpeak, mumbleCut, mumbleDisconnect } from "./mumble.js";
import { stripColorCodes, truncate, formatMessages } from "./utils.js";
import { scenariosDir, reportsDir, logCheckIgnore } from "./config.js";


export const SCENARIOS_DIR = scenariosDir;

export interface SlotExpectation {
  slot: number;
  nom: string;
}

export interface ScenarioExpectations {
  message_contient?: string | string[];
  message_ne_contient_pas?: string | string[];
  action_bar_contient?: string | string[];
  fenetre_titre?: string | string[];
  case_nom?: SlotExpectation | SlotExpectation[];
  inventaire_contient?: string | string[];
  pv_min?: number;
  pas_de_message?: boolean;
  log_sans_erreur?: boolean;
  /** Texte attendu dans la réponse de l'outil lui-même (ex. "vertical 0.200" d'un bot_attack). */
  sortie_contient?: string | string[];
  /** Texte qui ne doit PAS apparaître dans la réponse de l'outil. */
  sortie_ne_contient_pas?: string | string[];
  /** Capture du vrai client après l'étape (true = fenêtre entière, ou nom de zone), enregistrée dans reports/. */
  capture?: boolean | string;
  /** Texte attendu dans mumble_state (vocal de test). */
  mumble_contient?: string | string[];
  mumble_ne_contient_pas?: string | string[];
}

export interface ScenarioStep {
  description?: string;
  outil: string;
  arguments?: Record<string, any>;
  attentes?: ScenarioExpectations;
}

export interface Scenario {
  name: string;
  description?: string;
  steps: ScenarioStep[];
}

export interface StepExpectationResult {
  attente: string;
  reussie: boolean;
  attendu: any;
  vu: any;
  message?: string;
}

export interface StepResult {
  stepIndex: number;
  description: string;
  outil: string;
  arguments?: Record<string, any>;
  output: string;
  statut: "OK" | "ÉCHEC";
  erreurs: string[];
  attentesResultats: StepExpectationResult[];
}

export interface ScenarioRunResult {
  scenarioName: string;
  description: string;
  totalSteps: number;
  stepsPassed: number;
  statut: "SUCCÈS" | "ÉCHEC";
  stepResults: StepResult[];
  rapport: string;
}

export interface ScenarioSummary {
  name: string;
  description: string;
  stepCount: number;
  file: string;
}

/**
 * Assure que le dossier scenarios existe.
 */
export function ensureScenariosDir(): string {
  if (!fs.existsSync(SCENARIOS_DIR)) {
    fs.mkdirSync(SCENARIOS_DIR, { recursive: true });
  }
  return SCENARIOS_DIR;
}

/**
 * Liste tous les scénarios disponibles dans le dossier scenarios/.
 */
export function listScenarios(): ScenarioSummary[] {
  ensureScenariosDir();
  const files = fs.readdirSync(SCENARIOS_DIR).filter((f) => f.endsWith(".json"));

  const summaries: ScenarioSummary[] = [];

  for (const file of files) {
    try {
      const fullPath = path.join(SCENARIOS_DIR, file);
      const raw = fs.readFileSync(fullPath, "utf-8");
      const parsed: Scenario = JSON.parse(raw);
      const name = parsed.name || path.basename(file, ".json");
      summaries.push({
        name,
        description: parsed.description || "Aucune description",
        stepCount: Array.isArray(parsed.steps) ? parsed.steps.length : 0,
        file,
      });
    } catch (err: any) {
      summaries.push({
        name: path.basename(file, ".json"),
        description: `Erreur de lecture du JSON: ${err.message || err}`,
        stepCount: 0,
        file,
      });
    }
  }

  return summaries;
}

/**
 * Formate la liste des scénarios pour l'outil MCP scenario_list.
 */
export function formatScenarioList(): string {
  const list = listScenarios();
  if (list.length === 0) {
    return `Aucun scénario trouvé dans ${SCENARIOS_DIR}.\nAjoutez des fichiers JSON dans ce dossier.`;
  }

  const lines = [
    `=== Scénarios de test disponibles (${list.length}) ===`,
    `Dossier : ${SCENARIOS_DIR}\n`,
  ];

  for (const s of list) {
    lines.push(`• ${s.name} (${s.stepCount} étapes) : ${s.description}`);
  }

  lines.push(`\nPour exécuter un scénario : utilisez l'outil 'scenario_run' avec le nom (ex: "sl_monarque").`);
  return lines.join("\n");
}

/**
 * Charge un scénario depuis son nom de fichier ou identifiant.
 */
export function loadScenario(name: string): Scenario {
  ensureScenariosDir();
  const cleanName = name.replace(/\.json$/i, "").trim();
  const filePath = path.join(SCENARIOS_DIR, `${cleanName}.json`);

  if (!fs.existsSync(filePath)) {
    const available = listScenarios().map((s) => s.name);
    throw new Error(
      `Scénario '${cleanName}' introuvable dans ${SCENARIOS_DIR}.\nScénarios existants : ${
        available.length > 0 ? available.join(", ") : "(aucun)"
      }`
    );
  }

  const raw = fs.readFileSync(filePath, "utf-8");
  const parsed = JSON.parse(raw);

  if (!Array.isArray(parsed.steps)) {
    throw new Error(`Le fichier de scénario '${cleanName}.json' doit contenir un tableau 'steps'.`);
  }

  return {
    name: parsed.name || cleanName,
    description: parsed.description || "",
    steps: parsed.steps,
  };
}

/**
 * Exécute un outil par son nom avec ses arguments.
 */
async function dispatchTool(outil: string, args: Record<string, any> = {}): Promise<string> {
  const norm = outil.toLowerCase().trim();

  switch (norm) {
    // Serveur & RCON
    case "server_start":
      return await serverStart();
    case "server_stop":
      return await serverStop();
    case "test_db":
      return await testDb(args.sql || "");
    case "server_restart":
      return `${await serverStop()}
${await serverStart()}`;
    case "server_status":
      return await serverStatus();
    case "server_deploy":
      return await serverDeploy({ modules: args.modules, restart: args.restart });
    case "server_log":
      return await serverLog({
        lines: args.lines,
        filter: args.filter,
        errorsOnly: args.errorsOnly ?? args.errors_only,
      });
    case "rcon":
      return await executeRcon(args.command || args.cmd || "");

    // Bot de base
    case "bot_connect":
      return await botConnect({
        username: args.username || args.pseudo,
        version: args.version,
        host: args.host,
        port: args.port,
      });
    case "bot_disconnect":
      return await botDisconnect(args.username || args.pseudo);
    case "bot_view":
      return await botView(args.port, args.first_person);
    case "bot_hud":
      return botHud();
    case "bot_fx":
      return botFx(args.filter);
    case "bot_control":
      return botControl(args.control || "", args.ms);
    case "bot_select":
      return botSelect(args.username || args.pseudo || "");
    case "bot_state":
      return await botState();
    case "bot_inventory":
      return await botInventory();
    case "bot_chat":
      return await botChat(args.message || args.msg || "");
    case "bot_messages":
      return await botMessages({ clear: args.clear });
    case "bot_goto":
      return await botGoto({
        x: args.x,
        y: args.y,
        z: args.z,
        entityId: args.entity_id ?? args.entityId,
        playerName: args.player_name || args.playerName || args.entity_name || args.entityName,
        timeoutSeconds: args.timeout ?? args.timeout_seconds ?? args.timeoutSeconds,
        distance: args.distance,
      });
    case "bot_look":
      return await botLook({
        yaw: args.yaw,
        pitch: args.pitch,
        x: args.x,
        y: args.y,
        z: args.z,
        entityId: args.entity_id ?? args.entityId,
        playerName: args.player_name || args.playerName || args.entity_name || args.entityName,
      });
    case "bot_entities":
      return await botEntities({
        radius: args.radius,
        type: args.type,
      });
    case "bot_block":
      return await botBlock({
        maxDistance: args.max_distance, x: args.x, y: args.y, z: args.z,
      });
    case "wait":
      return await botWait({
        seconds: args.seconds ?? args.sec,
        ticks: args.ticks,
      });

    // Actions interactives du bot
    case "bot_window":
      return await botWindow(Boolean(args.detail));
    case "bot_click":
      return await botClick({
        slot: args.slot,
        button: args.button === "right" || args.right_click ? "right" : "left",
        shift: Boolean(args.shift),
      });
    case "bot_close_window":
      return await botCloseWindow();
    case "bot_hold":
      return await botHold({
        slot: args.slot,
        name: args.name || args.item,
      });
    case "bot_use":
      return await botUse({
        sneak: Boolean(args.sneak),
      });
    case "bot_swing":
      return await botSwing({
        sneak: Boolean(args.sneak),
      });
    case "bot_dig":
      return await botDig({ x: args.x, y: args.y, z: args.z });
    case "bot_attack":
      return await botAttack({
        entityId: args.entity_id ?? args.entityId,
        type: args.type,
        name: args.name,
        trackMs: args.track_ms ?? args.trackMs,
      });

    // Vrai client (capture : attente « capture » de l'étape)
    case "client_start":
      await executeRcon(`op ${args.username || "Camera"}`).catch(() => "");
      return await clientStart(args.username || "Camera");
    case "client_stop":
      return clientStop();
    case "client_camera":
      return clientCamera(args as any);

    // Vocal Mumble de test
    case "mumble_start":
      return await mumbleStart();
    case "mumble_stop":
      return await mumbleStop();
    case "mumble_connect":
      return await mumbleConnect(args.username || args.pseudo || "", args.port, args.password);
    case "mumble_state":
      return await mumbleState();
    case "mumble_speak":
      return await mumbleSpeak(args.username || "", args.seconds);
    case "mumble_cut":
      return await mumbleCut(args.username || "", args.seconds);
    case "mumble_disconnect":
      return await mumbleDisconnect(args.username);

    default:
      throw new Error(`Outil inconnu dans l'étape du scénario : '${outil}'`);
  }
}

/**
 * Vérifie toutes les attentes déclarées pour une étape donnée.
 */
export async function verifyExpectations(
  attentes: ScenarioExpectations | undefined,
  stepMessages: BotMessage[],
  toolOutput = ""
): Promise<{ reussie: boolean; details: StepExpectationResult[] }> {
  const details: StepExpectationResult[] = [];
  if (!attentes) {
    return { reussie: true, details };
  }

  let stepOk = true;
  const bot = getActiveBot();

  // 0. sortie_contient : la réponse de l'outil
  if (attentes.sortie_contient !== undefined) {
    const plain = stripColorCodes(toolOutput).toLowerCase();
    for (const target of ([] as string[]).concat(attentes.sortie_contient)) {
      const ok = plain.includes(stripColorCodes(target).toLowerCase());
      if (!ok) stepOk = false;
      details.push({
        attente: "sortie_contient",
        reussie: ok,
        attendu: target,
        vu: truncate(toolOutput, 300),
        ...(ok ? {} : { message: `La sortie de l'outil ne contient pas '${target}'.` }),
      });
    }
  }

  if (attentes.sortie_ne_contient_pas !== undefined) {
    const plain = stripColorCodes(toolOutput).toLowerCase();
    for (const target of ([] as string[]).concat(attentes.sortie_ne_contient_pas)) {
      const ok = !plain.includes(stripColorCodes(target).toLowerCase());
      if (!ok) stepOk = false;
      details.push({
        attente: "sortie_ne_contient_pas",
        reussie: ok,
        attendu: target,
        vu: truncate(toolOutput, 300),
        ...(ok ? {} : { message: `La sortie de l'outil contient '${target}' alors qu'elle ne devrait pas.` }),
      });
    }
  }

  // 0b. mumble_contient : vue du vocal de test (le plugin relit Murmur toutes les 3 s : on réessaie 8 s)
  if (attentes.mumble_contient !== undefined) {
    const targets = ([] as string[]).concat(attentes.mumble_contient);
    let state = "";
    for (let t = 0; t < 8; t++) {
      state = await mumbleState().catch((e) => `(${e.message || e})`);
      if (targets.every((x) => state.toLowerCase().includes(x.toLowerCase()))) break;
      await new Promise((r) => setTimeout(r, 1000));
    }
    for (const target of targets) {
      const ok = state.toLowerCase().includes(target.toLowerCase());
      if (!ok) stepOk = false;
      details.push({
        attente: "mumble_contient", reussie: ok, attendu: target, vu: state,
        ...(ok ? {} : { message: `L'état Mumble ne contient pas '${target}'.` }),
      });
    }
  }

  if (attentes.mumble_ne_contient_pas !== undefined) {
    const targets = ([] as string[]).concat(attentes.mumble_ne_contient_pas);
    let state = "";
    for (let t = 0; t < 8; t++) {
      state = await mumbleState().catch((e) => `(${e.message || e})`);
      if (!targets.some((x) => state.toLowerCase().includes(x.toLowerCase()))) break;
      await new Promise((r) => setTimeout(r, 1000));
    }
    for (const target of targets) {
      const ok = !state.toLowerCase().includes(target.toLowerCase());
      if (!ok) stepOk = false;
      details.push({
        attente: "mumble_ne_contient_pas", reussie: ok, attendu: `absence de '${target}'`, vu: state,
        ...(ok ? {} : { message: `L'état Mumble contient encore '${target}'.` }),
      });
    }
  }

  // 1. message_contient
  if (attentes.message_contient !== undefined) {
    const targets = Array.isArray(attentes.message_contient)
      ? attentes.message_contient
      : [attentes.message_contient];

    const allMsgTexts = stepMessages.map((m) => m.text);
    const combinedMsg = allMsgTexts.join("\n");
    const strippedCombined = stripColorCodes(combinedMsg).toLowerCase();

    for (const target of targets) {
      const cleanTarget = stripColorCodes(target).toLowerCase();
      const match =
        combinedMsg.toLowerCase().includes(target.toLowerCase()) ||
        strippedCombined.includes(cleanTarget);

      if (match) {
        details.push({
          attente: "message_contient",
          reussie: true,
          attendu: target,
          vu: allMsgTexts.length > 0 ? allMsgTexts : "(aucun message)",
        });
      } else {
        stepOk = false;
        details.push({
          attente: "message_contient",
          reussie: false,
          attendu: target,
          vu: allMsgTexts.length > 0 ? allMsgTexts : "(aucun message)",
          message: `Le message attendu '${target}' n'a pas été reçu.`,
        });
      }
    }
  }

  // 1b. message_ne_contient_pas
  if (attentes.message_ne_contient_pas !== undefined) {
    const targets = Array.isArray(attentes.message_ne_contient_pas)
      ? attentes.message_ne_contient_pas
      : [attentes.message_ne_contient_pas];

    const allMsgTexts = stepMessages.map((m) => m.text);
    const combinedMsg = allMsgTexts.join("\n");
    const strippedCombined = stripColorCodes(combinedMsg).toLowerCase();

    for (const target of targets) {
      const cleanTarget = stripColorCodes(target).toLowerCase();
      const match =
        combinedMsg.toLowerCase().includes(target.toLowerCase()) ||
        strippedCombined.includes(cleanTarget);

      if (!match) {
        details.push({
          attente: "message_ne_contient_pas",
          reussie: true,
          attendu: `absence de '${target}'`,
          vu: "aucun match (correct)",
        });
      } else {
        stepOk = false;
        details.push({
          attente: "message_ne_contient_pas",
          reussie: false,
          attendu: `absence de '${target}'`,
          vu: allMsgTexts.length > 0 ? allMsgTexts : "(aucun message)",
          message: `Le message interdit '${target}' a été reçu (fuite de rôle).`,
        });
      }
    }
  }

  // 2. action_bar_contient
  if (attentes.action_bar_contient !== undefined) {
    const targets = Array.isArray(attentes.action_bar_contient)
      ? attentes.action_bar_contient
      : [attentes.action_bar_contient];

    const currentBar = getCurrentActionBarText();
    const abMessages = stepMessages
      .filter((m) => m.type === "action_bar")
      .map((m) => m.text);

    const allBarTexts = [currentBar, ...abMessages].filter(Boolean);
    const combinedBar = allBarTexts.join(" ");
    const strippedBar = stripColorCodes(combinedBar).toLowerCase();

    for (const target of targets) {
      const cleanTarget = stripColorCodes(target).toLowerCase();
      const match =
        combinedBar.toLowerCase().includes(target.toLowerCase()) ||
        strippedBar.includes(cleanTarget);

      if (match) {
        details.push({
          attente: "action_bar_contient",
          reussie: true,
          attendu: target,
          vu: currentBar || abMessages[abMessages.length - 1] || "(vide)",
        });
      } else {
        stepOk = false;
        details.push({
          attente: "action_bar_contient",
          reussie: false,
          attendu: target,
          vu: currentBar || abMessages[abMessages.length - 1] || "(vide)",
          message: `L'action bar attendue contenant '${target}' n'a pas été vue.`,
        });
      }
    }
  }

  // 3. fenetre_titre
  if (attentes.fenetre_titre !== undefined) {
    const targets = Array.isArray(attentes.fenetre_titre)
      ? attentes.fenetre_titre
      : [attentes.fenetre_titre];

    const win = bot?.currentWindow;
    const rawTitle = windowTitle(win);
    const cleanTitle = stripColorCodes(rawTitle).toLowerCase();

    for (const target of targets) {
      const cleanTarget = stripColorCodes(target).toLowerCase();
      const match =
        Boolean(win) &&
        (rawTitle.toLowerCase().includes(target.toLowerCase()) ||
          cleanTitle.includes(cleanTarget));

      if (match) {
        details.push({
          attente: "fenetre_titre",
          reussie: true,
          attendu: target,
          vu: rawTitle || "(aucune fenêtre)",
        });
      } else {
        stepOk = false;
        details.push({
          attente: "fenetre_titre",
          reussie: false,
          attendu: target,
          vu: rawTitle || "(aucune fenêtre ouverte)",
          message: `La fenêtre ouverte n'a pas le titre attendu '${target}'. Titre actuel: '${rawTitle}'`,
        });
      }
    }
  }

  // 4. case_nom
  if (attentes.case_nom !== undefined) {
    const slotExpectations: SlotExpectation[] = Array.isArray(attentes.case_nom)
      ? attentes.case_nom
      : [attentes.case_nom];

    const win = bot?.currentWindow;

    for (const exp of slotExpectations) {
      if (!win) {
        stepOk = false;
        details.push({
          attente: "case_nom",
          reussie: false,
          attendu: `Slot ${exp.slot} : ${exp.nom}`,
          vu: "(aucune fenêtre ouverte)",
          message: "Aucune fenêtre n'est ouverte pour vérifier la case.",
        });
        continue;
      }

      const item = win.slots[exp.slot];
      if (!item) {
        stepOk = false;
        details.push({
          attente: "case_nom",
          reussie: false,
          attendu: `Slot ${exp.slot} : ${exp.nom}`,
          vu: `Slot ${exp.slot} : (case vide)`,
          message: `Le slot ${exp.slot} est vide, attendu : '${exp.nom}'.`,
        });
        continue;
      }

      const itemRawName = itemLabel(item);
      const itemCleanName = stripColorCodes(itemRawName).toLowerCase();
      const targetClean = stripColorCodes(exp.nom).toLowerCase();

      const match =
        itemRawName.toLowerCase().includes(exp.nom.toLowerCase()) ||
        itemCleanName.includes(targetClean);

      if (match) {
        details.push({
          attente: "case_nom",
          reussie: true,
          attendu: `Slot ${exp.slot} : ${exp.nom}`,
          vu: `Slot ${exp.slot} : ${itemRawName}`,
        });
      } else {
        stepOk = false;
        details.push({
          attente: "case_nom",
          reussie: false,
          attendu: `Slot ${exp.slot} : ${exp.nom}`,
          vu: `Slot ${exp.slot} : ${itemRawName}`,
          message: `Le slot ${exp.slot} contient '${itemRawName}', attendu : '${exp.nom}'.`,
        });
      }
    }
  }

  // 5. inventaire_contient
  if (attentes.inventaire_contient !== undefined) {
    const targets = Array.isArray(attentes.inventaire_contient)
      ? attentes.inventaire_contient
      : [attentes.inventaire_contient];

    const items = bot ? bot.inventory.items() : [];
    const itemNames = items.map((i) => itemLabel(i));
    const cleanNames = itemNames.map((n) => stripColorCodes(n).toLowerCase());

    for (const target of targets) {
      const cleanTarget = stripColorCodes(target).toLowerCase();
      const match = cleanNames.some((n) => n.includes(cleanTarget));

      if (match) {
        details.push({
          attente: "inventaire_contient",
          reussie: true,
          attendu: target,
          vu: itemNames,
        });
      } else {
        stepOk = false;
        details.push({
          attente: "inventaire_contient",
          reussie: false,
          attendu: target,
          vu: itemNames.length > 0 ? itemNames : "(inventaire vide)",
          message: `L'inventaire ne contient aucun objet correspondant à '${target}'.`,
        });
      }
    }
  }

  // 6. pv_min
  if (attentes.pv_min !== undefined) {
    const hp = bot ? bot.health : 0;
    const ok = hp >= attentes.pv_min;
    if (ok) {
      details.push({
        attente: "pv_min",
        reussie: true,
        attendu: `>= ${attentes.pv_min}`,
        vu: hp,
      });
    } else {
      stepOk = false;
      details.push({
        attente: "pv_min",
        reussie: false,
        attendu: `>= ${attentes.pv_min}`,
        vu: hp,
        message: `Santé insuffisante : ${hp} PV (minimum requis: ${attentes.pv_min}).`,
      });
    }
  }

  // 7. pas_de_message (essentiel pour LG/SL : aucun chat ne doit s'afficher)
  if (attentes.pas_de_message) {
    const chatMsgs = stepMessages.filter((m) => m.type === "chat");
    if (chatMsgs.length === 0) {
      details.push({
        attente: "pas_de_message",
        reussie: true,
        attendu: "aucun message chat",
        vu: "0 message reçu",
      });
    } else {
      stepOk = false;
      const received = chatMsgs.map((m) => m.text).join(" | ");
      details.push({
        attente: "pas_de_message",
        reussie: false,
        attendu: "aucun message chat",
        vu: received,
        message: `Des messages de chat ont été reçus alors qu'aucun message ne devait apparaître : ${received}`,
      });
    }
  }

  // 8. log_sans_erreur
  if (attentes.log_sans_erreur) {
    try {
      const rawLogCheck = await serverLog({ lines: 80, errorsOnly: true });

      // Erreurs connues et sans intérêt pour ce serveur (config logCheckIgnore, ex. base de test injoignable) : ignorées avec leur pile.
      const ignoreRe = logCheckIgnore.map((r) => new RegExp(r, "i"));
      const isDbOfflineWarning = (line: string): boolean => ignoreRe.some((r) => r.test(line));

      const lines = rawLogCheck.split(/\r?\n/);
      const meaningfulErrors: string[] = [];
      let inDbStackTrace = false;

      for (const line of lines) {
        if (!line.trim() || line.includes("[Aucune erreur") || line.includes("[Aucun log") || line.startsWith("[... ") || line.includes("avertissements connus ignorés")) continue;

        if (isDbOfflineWarning(line)) {
          inDbStackTrace = true;
          continue;
        }

        // Tout ce qui suit une erreur ignorée jusqu'à la prochaine ligne horodatée en fait partie (exception, pile, Caused by).
        if (inDbStackTrace && !/^\s*(\[!\]\s*)?\[\d{2}:\d{2}:\d{2}/.test(line)) {
          continue;
        } else {
          inDbStackTrace = false;
        }

        // Ligne de simple avertissement WARN sans exception fatale (un log_sans_erreur cherche les erreurs/exceptions)
        if (/\bWARN(?:ING)?\b/i.test(line) && !/Exception|Error|Fatal|Severe/i.test(line)) {
          continue;
        }

        meaningfulErrors.push(line);
      }

      const noError = meaningfulErrors.length === 0;

      if (noError) {
        details.push({
          attente: "log_sans_erreur",
          reussie: true,
          attendu: "aucune erreur dans latest.log",
          vu: "OK (aucune erreur)",
        });
      } else {
        stepOk = false;
        details.push({
          attente: "log_sans_erreur",
          reussie: false,
          attendu: "aucune erreur dans latest.log",
          vu: truncate(meaningfulErrors.join("\n"), 500),
          message: "Des erreurs ou stacktraces ont été détectées dans latest.log.",
        });
      }
    } catch (err: any) {
      stepOk = false;
      details.push({
        attente: "log_sans_erreur",
        reussie: false,
        attendu: "vérification du log serveur",
        vu: err.message || err,
        message: `Échec de lecture des logs du serveur : ${err.message || err}`,
      });
    }
  }

  return { reussie: stepOk, details };
}

/**
 * Exécute un scénario étape par étape et produit un rapport d'exécution détaillé.
 */
export async function runScenario(scenarioName: string): Promise<ScenarioRunResult> {
  const scenario = loadScenario(scenarioName);
  const t0 = Date.now();
  const stepResults: StepResult[] = [];
  let stepsPassed = 0;
  let overallSuccess = true;

  const reportLines: string[] = [
    `======================================================================`,
    `EXÉCUTION DU SCÉNARIO : ${scenario.name}`,
    `Description : ${scenario.description || "(aucune)"}`,
    `Nombre d'étapes : ${scenario.steps.length}`,
    `Date : ${new Date().toLocaleString("fr-FR")}`,
    `======================================================================\n`,
  ];

  for (let i = 0; i < scenario.steps.length; i++) {
    const step = scenario.steps[i];
    const stepNum = i + 1;
    const stepDesc = step.description ? ` - ${step.description}` : "";

    const startMsgId = getLastMessageId();
    let toolOutput = "";
    const stepErrors: string[] = [];

    reportLines.push(`--- Étape ${stepNum}/${scenario.steps.length} : [${step.outil}]${stepDesc} ---`);
    if (step.arguments && Object.keys(step.arguments).length > 0) {
      reportLines.push(`  Arguments: ${JSON.stringify(step.arguments)}`);
    }

    try {
      toolOutput = await dispatchTool(step.outil, step.arguments);
      // Brève attente (300ms) pour stabiliser les paquets réseau/serveur (inutile pour un changement de bot
      // ou une commande de mouvement, qui doivent rester rapides : coup porté en plein saut)
      if (!["bot_select", "bot_control"].includes(step.outil.toLowerCase().trim())) {
        await new Promise((r) => setTimeout(r, 300));
      }
    } catch (err: any) {
      toolOutput = `Erreur d'exécution de l'outil : ${err.message || err}`;
      stepErrors.push(toolOutput);
    }

    // Récupérer les nouveaux messages émis pendant cette étape
    const newMessages = getMessagesSince(startMsgId);

    // Capture du vrai client, seulement si l'étape la demande : l'image va dans reports/, pas dans la réponse.
    if (step.attentes?.capture) {
      try {
        const zone = typeof step.attentes.capture === "string" ? step.attentes.capture : "tout";
        const file = path.join(REPORTS_DIR, `${scenario.name}_etape${stepNum}.png`);
        fs.mkdirSync(REPORTS_DIR, { recursive: true });
        fs.writeFileSync(file, Buffer.from((await clientScreenshot(zone)).png, "base64"));
        reportLines.push(`  Capture : ${file}`);
      } catch (err: any) {
        stepErrors.push(`Capture impossible : ${err.message || err}`);
      }
    }

    // Vérifier les attentes
    const verification = await verifyExpectations(step.attentes, newMessages, toolOutput);
    for (const exp of verification.details) {
      if (!exp.reussie && exp.message) {
        stepErrors.push(exp.message);
      }
    }

    const isStepOk = stepErrors.length === 0 && verification.reussie;

    if (isStepOk) {
      stepsPassed++;
      reportLines.push(`  Statut : [OK]`);
    } else {
      overallSuccess = false;
      reportLines.push(`  Statut : [ÉCHEC]`);
      for (const err of stepErrors) {
        reportLines.push(`    ❌ ${err}`);
      }
    }

    // Détail des attentes vérifiées
    if (verification.details.length > 0) {
      reportLines.push(`  Attentes vérifiées :`);
      for (const d of verification.details) {
        const icon = d.reussie ? "✓ [OK]" : "✗ [ÉCHEC]";
        const vuStr = typeof d.vu === "object" ? JSON.stringify(d.vu) : String(d.vu);
        reportLines.push(`    ${icon} ${d.attente} : attendu '${d.attendu}' | vu : '${vuStr}'`);
      }
    }

    reportLines.push("");

    stepResults.push({
      stepIndex: stepNum,
      description: step.description || `Étape ${stepNum}`,
      outil: step.outil,
      arguments: step.arguments,
      output: truncate(toolOutput, 500),
      statut: isStepOk ? "OK" : "ÉCHEC",
      erreurs: stepErrors,
      attentesResultats: verification.details,
    });

    // En cas d'échec critique (par exemple le serveur n'a pas pu démarrer ou le bot a été kické),
    // on interrompt le scénario pour éviter une cascade d'erreurs
    if (!isStepOk) {
      reportLines.push(`[ARRÊT DU SCÉNARIO] L'étape ${stepNum} a échoué. Arrêt pour éviter les effets de bord.\n`);
      break;
    }
  }

  const finalStatus = overallSuccess && stepsPassed === scenario.steps.length ? "SUCCÈS" : "ÉCHEC";
  reportLines.push(`======================================================================`);
  reportLines.push(`RÉSUMÉ FINAL : ${finalStatus} (${stepsPassed}/${scenario.steps.length} étapes réussies)`);
  reportLines.push(`======================================================================`);

  const fullReport = reportLines.join("\n");
  const file = saveReport(scenario.name, fullReport);
  const secs = Math.round((Date.now() - t0) / 1000);
  const dur = secs >= 60 ? `${Math.floor(secs / 60)} min ${secs % 60} s` : `${secs} s`;
  const total = scenario.steps.length;
  let rapport = `${finalStatus} ${stepsPassed}/${total} (${dur})`;
  // Un échec : l'étape fautive, ses attentes manquées, ce qui a été vu, les 10 derniers messages ; le détail est dans le fichier.
  const failed = stepResults.find((r) => r.statut === "ÉCHEC");
  if (failed) {
    const lines = [
      `${rapport} : échec à l'étape ${failed.stepIndex}/${total} [${failed.outil}] ${failed.description}` +
        (failed.arguments && Object.keys(failed.arguments).length ? ` ${JSON.stringify(failed.arguments)}` : ""),
    ];
    const missed = failed.attentesResultats.filter((d) => !d.reussie);
    for (const d of missed) {
      const vu = Array.isArray(d.vu) ? d.vu.join(" / ") : typeof d.vu === "object" ? JSON.stringify(d.vu) : String(d.vu);
      lines.push(`  x ${d.attente} : attendu '${d.attendu}' | vu : '${clip(stripColorCodes(vu), 400)}'`);
    }
    for (const e of failed.erreurs.filter((e) => !missed.some((d) => d.message === e))) lines.push(`  x ${e}`);
    lines.push(`  Sortie de l'étape : ${clip(stripColorCodes(failed.output).replace(/\n/g, " / "), 600)}`);
    const last = formatMessages(getMessagesSince(0)).lines.slice(-10);
    if (last.length) lines.push(`  10 derniers messages :\n    ${last.map((l) => clip(l, 200)).join("\n    ")}`);
    lines.push(`  Rapport complet : ${file}`);
    rapport = lines.join("\n");
  }

  return {
    scenarioName: scenario.name,
    description: scenario.description || "",
    totalSteps: scenario.steps.length,
    stepsPassed,
    statut: finalStatus,
    stepResults,
    rapport,
  };
}

/** Coupe le milieu d'un texte trop long : le début situe, la fin montre le plus récent. */
export function clip(t: string, max: number): string {
  if (t.length <= max) return t;
  const head = Math.floor(max * 0.4);
  return `${t.slice(0, head)} […] ${t.slice(t.length - (max - head))}`;
}

export const REPORTS_DIR = reportsDir;

/** Rapport complet d'un scénario dans reports/<nom>.txt (écrasé à chaque passage) ; renvoie son chemin. */
function saveReport(name: string, text: string): string {
  const file = path.join(REPORTS_DIR, `${name.replace(/[^\w.-]/g, "_")}.txt`);
  try {
    fs.mkdirSync(REPORTS_DIR, { recursive: true });
    fs.writeFileSync(file, text, "utf-8");
    return file;
  } catch (err: any) {
    return `(rapport non écrit : ${err.message || err})`;
  }
}
