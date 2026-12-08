/**
 * Utilitaires purs pour le serveur MCP xen-tester.
 * Troncature, filtrage et mise en forme des logs.
 */

export const MAX_OUTPUT_LENGTH = 8000;

/**
 * Tronque une chaîne si elle dépasse la limite maximale de caractères.
 */
export function truncate(text: string, maxLength: number = MAX_OUTPUT_LENGTH): string {
  if (text.length <= maxLength) {
    return text;
  }
  const remaining = text.length - maxLength;
  return text.slice(0, maxLength) + `\n\n... [TRONQUÉ : ${remaining} caractères supplémentaires non affichés]`;
}

/**
 * Nettoie les codes couleurs Minecraft (§a, §c, etc.) pour un affichage lisible.
 */
export function stripColorCodes(text: string): string {
  return text.replace(/§[0-9a-fk-or]/gi, "");
}

export interface FilterLogOptions {
  lines?: number;
  filter?: string;
  errorsOnly?: boolean;
  /** Avertissements connus (regex) écartés en mode erreurs seules. */
  ignore?: string[];
}

const ERROR_PATTERNS = [
  /\bERROR\b/i,
  /\bWARN(?:ING)?\b/i,
  /Exception\b/i,
  /\bError\b/i,
  /\bCaused by:\b/i,
  /^\s*at\s+/,
  /\bSevere\b/i,
  /\bFatal\b/i,
];

/**
 * Vérifie si une ligne de log correspond à une erreur ou une trace d'exception.
 */
export function isErrorOrStackTrace(line: string): boolean {
  return ERROR_PATTERNS.some((p) => p.test(line));
}

/**
 * Filtre les lignes d'un fichier de log (latest.log).
 */
export function filterLogs(logContent: string, options: FilterLogOptions = {}): string {
  if (!logContent || logContent.trim().length === 0) {
    return "[Aucun log disponible]";
  }

  const maxLines = Math.max(1, Math.min(options.lines ?? 50, 500));
  const rawLines = logContent.split(/\r?\n/);

  let filtered = rawLines;

  // Filtrage par erreurs uniquement
  let ignored = 0;
  if (options.errorsOnly) {
    const errorLines: string[] = [];
    let inStackTrace = false;
    const ignore = (options.ignore || []).map((p) => new RegExp(p, "i"));

    for (const line of rawLines) {
      // Avertissement connu et sans intérêt (jamais une ligne de pile d'appels : une vraie exception reste entière)
      if (!/^\s*(at\s|Caused by:|\.\.\. \d+ more)/.test(line) && ignore.some((r) => r.test(line))) {
        ignored++;
        inStackTrace = false;
        continue;
      }
      if (isErrorOrStackTrace(line)) {
        errorLines.push(line);
        inStackTrace = /Exception|Error|Caused by:/i.test(line) || /^\s*at\s+/.test(line);
      } else if (inStackTrace && /^\s*at\s+/.test(line)) {
        errorLines.push(line);
      } else {
        inStackTrace = false;
      }
    }
    filtered = errorLines;
  }

  // Filtrage par mot-clé ou regex
  if (options.filter && options.filter.trim().length > 0) {
    let regex: RegExp;
    try {
      regex = new RegExp(options.filter, "i");
    } catch {
      const escaped = options.filter.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      regex = new RegExp(escaped, "i");
    }
    filtered = filtered.filter((line) => regex.test(line));
  }

  // Sélection des N dernières lignes ; en mode erreurs, une pile d'appels coupée reprend à son en-tête.
  let start = Math.max(0, filtered.length - maxLines);
  if (options.errorsOnly) while (start > 0 && /^\s*(at\s|Caused by:|\.\.\. \d+ more)/.test(filtered[start])) start--;
  const selected = filtered.slice(start);
  const note = ignored ? `(${ignored} avertissements connus ignorés : logIgnore)\n` : "";

  if (selected.length === 0) {
    return options.errorsOnly
      ? `${note}[Aucune erreur trouvée dans les logs]`
      : "[Aucune ligne correspondant au filtre]";
  }

  // Mise en évidence des lignes d'erreurs (inutile quand on n'a gardé que des erreurs)
  const highlighted = selected.map((line) => {
    if (!options.errorsOnly && isErrorOrStackTrace(line) && !line.startsWith("! ") && !line.startsWith("  at ")) {
      return `[!] ${line}`;
    }
    return line;
  });

  // Les lignes récentes comptent : on coupe le début, pas la fin.
  const out = note + highlighted.join("\n");
  if (out.length <= MAX_OUTPUT_LENGTH) return out;
  return `[... ${out.length - MAX_OUTPUT_LENGTH} caractères plus anciens non affichés]\n` + out.slice(-MAX_OUTPUT_LENGTH);
}

export interface TextMessage {
  type: string;
  text: string;
  timestamp: string;
}

/** Forme d'une barre d'action : les nombres ne comptent pas (une jauge qui monte garde sa forme). */
export const barShape = (t: string): string => t.replace(/\d+(?:[.,]\d+)?/g, "#");

/**
 * Lignes lisibles des messages. Les barres d'action (jusqu'à 4 par seconde) sont regroupées par forme :
 * une ligne par forme, avec sa dernière valeur et le nombre de mises à jour. Une forme égale à `skipShape`
 * (déjà montrée par l'appel précédent) est omise. Renvoie aussi la forme de la dernière barre reçue.
 */
export function formatMessages(msgs: TextMessage[], skipShape?: string): { lines: string[]; lastShape?: string } {
  const out: { idx: number; line: string }[] = [];
  const bars = new Map<string, { last: TextMessage; n: number; idx: number }>();
  let lastShape: string | undefined;
  msgs.forEach((m, i) => {
    if (m.type !== "action_bar") {
      out.push({ idx: i, line: `[${m.timestamp}] [${m.type.toUpperCase()}] ${m.text}` });
      return;
    }
    const k = (lastShape = barShape(m.text));
    const b = bars.get(k);
    if (b) Object.assign(b, { last: m, n: b.n + 1, idx: i });
    else bars.set(k, { last: m, n: 1, idx: i });
  });
  for (const [k, b] of bars) {
    if (k === skipShape) continue;
    out.push({ idx: b.idx, line: `[${b.last.timestamp}] [ACTION_BAR] ${b.last.text}` + (b.n > 1 ? ` (${b.n} mises à jour)` : "") });
  }
  return { lines: out.sort((a, b) => a.idx - b.idx).map((o) => o.line), lastShape };
}

/**
 * Neutralise les chevrons d'une donnée non fiable (nom d'objet, lore, log, nom d'entité...)
 * avant interpolation dans un bloc délimité par balises (ex: <demande_joueur>), pour qu'un
 * joueur non autorisé ne puisse pas fabriquer une fausse balise de fermeture et injecter du
 * contenu arbitraire dans le texte lu par l'IA.
 */
export function neutralizeTags(text: string): string {
  return text.replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/**
 * Formate une réponse texte au format attendu par le protocole MCP.
 */
export function formatMcpResponse(text: string): { content: Array<{ type: "text"; text: string }> } {
  return {
    content: [
      {
        type: "text",
        text: truncate(text),
      },
    ],
  };
}
