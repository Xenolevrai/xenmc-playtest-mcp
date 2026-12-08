import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  truncate,
  stripColorCodes,
  filterLogs,
  formatMessages,
  isErrorOrStackTrace,
  MAX_OUTPUT_LENGTH,
} from "./utils.js";

describe("utils - truncate", () => {
  test("ne tronque pas si le texte est plus court que la limite", () => {
    const input = "Court message";
    assert.equal(truncate(input, 100), input);
  });

  test("ne tronque pas si la longueur est exactement égale à la limite", () => {
    const input = "a".repeat(50);
    assert.equal(truncate(input, 50), input);
  });

  test("tronque et ajoute l'indication du nombre de caractères restants", () => {
    const input = "a".repeat(100);
    const result = truncate(input, 50);
    assert.ok(result.startsWith("a".repeat(50)));
    assert.ok(result.includes("TRONQUÉ : 50 caractères"));
  });

  test("utilise MAX_OUTPUT_LENGTH (8000) par défaut", () => {
    const input = "x".repeat(10000);
    const result = truncate(input);
    assert.ok(result.startsWith("x".repeat(MAX_OUTPUT_LENGTH)));
    assert.ok(result.includes("TRONQUÉ : 2000 caractères"));
  });
});

describe("utils - stripColorCodes", () => {
  test("supprime les codes §", () => {
    const raw = "§6[UHC] §aPartie prête ! §cErreur: §4404";
    assert.equal(stripColorCodes(raw), "[UHC] Partie prête ! Erreur: 404");
  });

  test("laisse le texte sans codes intact", () => {
    const normal = "Texte normal sans code";
    assert.equal(stripColorCodes(normal), normal);
  });
});

describe("utils - isErrorOrStackTrace", () => {
  test("reconnaît les différentes variantes d'erreurs", () => {
    assert.equal(isErrorOrStackTrace("[Server thread/ERROR]: Crash"), true);
    assert.equal(isErrorOrStackTrace("[Server thread/WARN]: Attention"), true);
    assert.equal(isErrorOrStackTrace("java.lang.NullPointerException: null"), true);
    assert.equal(isErrorOrStackTrace("Caused by: java.net.ConnectException"), true);
    assert.equal(isErrorOrStackTrace("  at org.bukkit.Main.run(Main.java:50)"), true);
    assert.equal(isErrorOrStackTrace("[Server thread/INFO]: Normal line"), false);
  });
});

describe("utils - filterLogs", () => {
  const sampleLog = `[23:00:00 INFO]: Starting server
[23:00:01 INFO]: Loading plugins
[23:00:02 ERROR]: Could not load plugin X
java.lang.NullPointerException: null
\tat com.example.Plugin.onEnable(Plugin.java:12)
\tat org.bukkit.plugin.SimplePluginManager.enablePlugin(SimplePluginManager.java:454)
[23:00:03 INFO]: Server started
[23:00:04 WARN]: Memory usage high
[23:00:05 INFO]: Done!`;

  test("garde la fin d'un log trop long", () => {
    const log = Array.from({ length: 400 }, (_, k) => `[10:00:00 WARN]: ligne ${k} ` + "x".repeat(30)).join("\n");
    const result = filterLogs(log, { lines: 400 });
    assert.ok(result.startsWith("[... "));
    assert.ok(result.includes("ligne 399"));
    assert.ok(!result.includes("ligne 0 "));
  });

  test("renvoie un message si le log est vide", () => {
    assert.equal(filterLogs(""), "[Aucun log disponible]");
    assert.equal(filterLogs("   "), "[Aucun log disponible]");
  });

  test("limite le nombre de lignes au paramètre 'lines'", () => {
    const result = filterLogs(sampleLog, { lines: 3 });
    const lines = result.split("\n");
    assert.equal(lines.length, 3);
    assert.ok(lines[2].includes("Done!"));
  });

  test("filtre les erreurs avec errorsOnly=true", () => {
    const result = filterLogs(sampleLog, { errorsOnly: true });
    assert.ok(result.includes("Could not load plugin X"));
    assert.ok(result.includes("NullPointerException"));
    assert.ok(result.includes("Memory usage high"));
    assert.ok(!result.includes("Starting server"));
    assert.ok(!result.includes("Done!"));
  });

  test("applique un filtre regex ou texte", () => {
    const result = filterLogs(sampleLog, { filter: "plugin" });
    assert.ok(result.includes("Loading plugins"));
    assert.ok(result.includes("Could not load plugin X"));
    assert.ok(!result.includes("Starting server"));
  });

  test("met en évidence les lignes d'erreurs avec [!] (sauf en mode erreurs seules)", () => {
    const result = filterLogs(sampleLog, {});
    assert.ok(result.includes("[!] [23:00:02 ERROR]: Could not load plugin X"));
    assert.ok(result.includes("[!] [23:00:04 WARN]: Memory usage high"));
    assert.ok(!filterLogs(sampleLog, { errorsOnly: true }).includes("[!]"));
  });

  test("ignore les avertissements connus, jamais une pile d'appels", () => {
    const result = filterLogs(sampleLog, { errorsOnly: true, ignore: ["Memory usage", "onEnable"] });
    assert.ok(!result.includes("Memory usage high"));
    assert.ok(result.includes("Plugin.onEnable(Plugin.java:12)"));
    assert.ok(result.startsWith("(1 avertissements connus ignorés"));
  });

  test("une pile d'appels coupée par 'lines' reprend à son en-tête", () => {
    const result = filterLogs(sampleLog, { errorsOnly: true, lines: 2 });
    assert.ok(result.includes("NullPointerException"));
    assert.ok(result.includes("Memory usage high"));
  });

  test("affiche un message clair si aucun résultat ne correspond au filtre", () => {
    assert.equal(
      filterLogs(sampleLog, { filter: "mot_inconnu_totalement" }),
      "[Aucune ligne correspondant au filtre]"
    );
    assert.equal(
      filterLogs("[23:00:00 INFO]: Normal\n[23:00:01 INFO]: All good", { errorsOnly: true }),
      "[Aucune erreur trouvée dans les logs]"
    );
  });
});

describe("utils - formatMessages", () => {
  const m = (type: string, text: string) => ({ type, text, timestamp: "12:00:00" });
  const msgs = [m("action_bar", "Mana 10/100"), m("chat", "Salut"), m("action_bar", "Mana 12/100"), m("action_bar", "Sort lancé"), m("action_bar", "Mana 14/100")];

  test("regroupe la barre d'action par forme, dernière valeur et nombre", () => {
    const { lines, lastShape } = formatMessages(msgs);
    assert.deepEqual(lines, [
      "[12:00:00] [CHAT] Salut",
      "[12:00:00] [ACTION_BAR] Sort lancé",
      "[12:00:00] [ACTION_BAR] Mana 14/100 (3 mises à jour)",
    ]);
    assert.equal(lastShape, "Mana #/#");
  });

  test("omet la forme déjà montrée", () => {
    const { lines } = formatMessages(msgs, "Mana #/#");
    assert.ok(!lines.some((l) => l.includes("Mana")));
    assert.ok(lines.some((l) => l.includes("Sort lancé")));
  });
});
