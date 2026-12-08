import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { stripColorCodes, truncate, formatMcpResponse } from "./utils.js";

describe("IA4 - formatage et robustesse des interactions", () => {
  test("formatMcpResponse structure la réponse pour le protocole MCP", () => {
    const res = formatMcpResponse("Fenêtre ouverte : Passe de combat");
    assert.deepEqual(res, {
      content: [
        {
          type: "text",
          text: "Fenêtre ouverte : Passe de combat",
        },
      ],
    });
  });

  test("stripColorCodes nettoie les codes de couleur § pour la recherche d'items et titres", () => {
    const titleWithColors = "§8Passe de combat";
    assert.equal(stripColorCodes(titleWithColors), "Passe de combat");

    const itemWithColors = "§a§lTout récupérer§r";
    assert.equal(stripColorCodes(itemWithColors), "Tout récupérer");

    const roleLore = "§7Mode actuel : §fExtraction | §7 | §eClic gauche : Extraire";
    assert.equal(
      stripColorCodes(roleLore),
      "Mode actuel : Extraction |  | Clic gauche : Extraire"
    );
  });

  test("truncate protège les retours d'actions interactives contre le dépassement MCP", () => {
    const hugeContext = "A".repeat(10000);
    const res = truncate(hugeContext, 8000);
    assert.ok(res.length < 9000);
    assert.ok(res.includes("TRONQUÉ : 2000 caractères"));
  });
});
