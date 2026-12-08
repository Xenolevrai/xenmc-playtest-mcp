<p align="center">
  <img src="docs/demo.gif" alt="Claude teste un serveur Minecraft : des bots arrivent, se battent, ouvrent des menus, puis le rapport d'un scénario" width="720">
</p>

<h1 align="center">xenmc-playtest-mcp</h1>

<p align="center">
  <b>Claude teste ton serveur Minecraft à ta place.</b><br>
  De vrais bots se connectent, cliquent dans les menus, se battent, lisent le chat et le scoreboard, rejouent des scénarios et vérifient les logs : tu testes une modification de plugin en quelques minutes, sans attendre que des amis se connectent.
</p>

<p align="center"><a href="README.md">Read in English</a></p>

---

## Ce que c'est

Un serveur [MCP](https://modelcontextprotocol.io) pour **Claude Code** (ou tout client MCP) qui pilote un **serveur de test local** :

- démarre, arrête et redémarre le serveur, lance des commandes console par RCON, lit les erreurs des logs ;
- connecte **plusieurs bots [Mineflayer](https://github.com/PrismarineJS/mineflayer)** qui se déplacent, parlent, cliquent dans les inventaires, utilisent des objets, frappent et mesurent le recul ;
- rejoue des **scénarios JSON** (étapes + attentes) et répond en une ligne quand tout passe ;
- en option, teste le **vocal Mumble** et prend des **captures d'un vrai client vanilla** (HUD, menus, titres).

Une session type :

> **Toi :** j'ai changé le menu des kits de mon plugin, vérifie.
> **Claude :** `server_deploy` → `bot_connect` → `bot_chat /kit` → `bot_window` (lit les 3 kits et leur description) → `bot_click 13` → `bot_inventory` (le kit fer est là) → `server_log errors_only` (aucune exception).
> « Le menu s'ouvre, le kit fer est donné, aucune erreur dans les logs. La description du kit diamant annonce encore 5 minutes de délai alors que la config dit 10. »

Les bots ne sont pas des joueurs : voir [Limites](#9-limites-honnêtes).

## 2. Prérequis et installation

- **Node.js 22+**
- **Java** adapté au serveur (8 pour 1.8–1.16, 17 pour 1.17–1.20.4, 21 pour 1.20.5–1.21.x, 25 pour 26.x)
- **Un serveur de test local** (Spigot, Paper, PandaSpigot, Purpur...) dans son propre dossier, en `online-mode=false`. Jamais ton serveur de production : voir [Sécurité](#10-sécurité).

```bash
git clone https://github.com/Xenolevrai/xenmc-playtest-mcp
cd xenmc-playtest-mcp
npm install          # canvas et prismarine-viewer sont facultatifs : leur échec ne bloque pas l'installation
npm run build
cp xenmc.config.example.jsonc xenmc.config.json   # puis l'adapter (section 3)
```

Branchement à Claude Code (depuis le dossier de ton projet) :

```bash
claude mcp add xenmc -- node /chemin/absolu/vers/xenmc-playtest-mcp/dist/index.js
```

ou dans le `.mcp.json` du projet (même forme pour les autres clients MCP) :

```json
{
  "mcpServers": {
    "xenmc": {
      "command": "node",
      "args": ["/chemin/absolu/vers/xenmc-playtest-mcp/dist/index.js"],
      "env": { "XEN_RCON_PASSWORD": "un-mot-de-passe-de-test-local" }
    }
  }
}
```

Relance Claude Code, puis demande : *« démarre le serveur de test et connecte un bot »*.

**Ou laisse Claude Code tout faire.** Colle ceci dans Claude Code, depuis le projet de ton plugin :

> Installe le serveur MCP https://github.com/Xenolevrai/xenmc-playtest-mcp en suivant son README : clone-le à côté de ce projet, compile-le, écris son `xenmc.config.json` pour mon serveur de TEST local (crée-en un avec Paper si je n'en ai pas), enregistre-le avec `claude mcp add`, puis dis-moi de relancer Claude Code.

Après la relance : *« Teste la fonctionnalité que je viens de modifier »*. Claude lit ton code, compile et déploie le plugin, et le joue avec des bots.

> Pas de serveur pour essayer ? Télécharge [Paper](https://papermc.io/downloads/paper) dans `test-server/`, lance-le une fois (`java -jar paper.jar nogui`), mets `eula=true` dans `eula.txt`, et indique `server.dir`/`server.jar`. L'outil règle lui-même `online-mode=false`, `server-ip=127.0.0.1` et RCON.

## 3. Configuration

`xenmc.config.json` se place à côté de `package.json` (ou ailleurs avec `XEN_TESTER_CONFIG=/chemin`). Tout est facultatif ; [`xenmc.config.example.jsonc`](xenmc.config.example.jsonc) explique chaque champ :

| Champ | Rôle | Défaut |
|---|---|---|
| `toolGroups` | Groupes d'outils déclarés au client (section 4) | core, server, bots, scenarios, deploy |
| `server.dir`, `server.jar` | Dossier et jar du serveur de test | `./test-server`, `server.jar` |
| `server.java`, `server.memory` | Java, mémoire max | `java`, 3G ou 1536M selon la RAM libre |
| `server.jvmArgs`, `server.args` | Options JVM, arguments du serveur | aucune, `nogui` |
| `server.properties` | Lignes imposées dans `server.properties` à chaque démarrage | `online-mode=false` |
| `rcon.host/port/password` | RCON ; mot de passe plutôt dans `XEN_RCON_PASSWORD` | 127.0.0.1:25575 |
| `bots.version` | Version des bots | 1.8.8 |
| `bots.defaultName` | Pseudo du premier bot (`XEN_BOT_NAME`) | TestBot |
| `bots.onJoin` | Commande à l'arrivée, renvoyée tant que la réponse contient `retryWhile` (ex. `/login`) | aucune |
| `bots.joinWaitMs` | Pause après l'arrivée | 1000 |
| `deploy.modules` | Plugins à compiler et copier (`dir`, `build`, `jar`) | aucun |
| `scenariosDir`, `reportsDir` | Dossiers des scénarios et des rapports | `scenarios`, `reports` |
| `logIgnore` | Avertissements sans intérêt masqués par `server_log errors_only` | avertissements du mode hors ligne |
| `logCheckIgnore` | Erreurs ignorées par l'attente `log_sans_erreur` | vérif de mise à jour de packetevents |
| `db` | Commande de la base de test pour `test_db` | aucune |
| `mumble`, `client` | Vocal et vrai client (section 8) | coupés |

Variables d'environnement : `XEN_TESTER_CONFIG`, `XEN_TEST_SERVER_DIR`, `XEN_RCON_HOST`, `XEN_RCON_PORT`, `XEN_RCON_PASSWORD`, `XEN_SERVER_MEMORY`, `XEN_BOT_NAME`, `XEN_SCENARIOS_DIR`, `XEN_TESTER_OWNERS` et `XEN_TESTER_SECRET` (demandes en jeu).

**Serveurs pris en charge.** Côté serveur, ce n'est qu'un processus Java et RCON : toute la famille Bukkit marche (Spigot, Paper, PandaSpigot, Purpur ; Folia non testé). Les bots parlent les versions que [Mineflayer gère](https://github.com/PrismarineJS/mineflayer#readme) : Java Edition **1.8 à 26.1** avec Mineflayer 4.39 (sa liste testée s'arrête à 26.1). Testé ici : PandaSpigot 1.8.8 (bots 1.8.8, et 1.20.4/1.21 par ViaVersion), Paper 1.21.4 (bots 1.21.4) et Paper 26.1.2 (bots 26.1, Java 25). **26.2 à 26.4 ne sont pas encore gérés** : un serveur 26.4 refuse les bots 26.1, même avec ViaVersion/ViaBackwards 5.12.3 ; `bot_connect` le dit clairement. Ça marchera dès que Mineflayer les ajoutera (`npm update mineflayer`).

## 4. Outils, groupes et coût en tokens

Chaque outil répond en texte court. Un groupe coupé n'est pas déclaré du tout : **zéro token**. Avec les groupes par défaut, la liste d'outils coûte environ **3 700 tokens**, une fois par session.

| Groupe | Outils | Réponse type |
|---|---|---|
| **core** (actif) | `server_status`, `server_log` (`errors_only`), `rcon`, `wait` | 50–500 tokens |
| **server** (actif) | `server_start`, `server_stop`, `server_restart` | ~50 |
| **bots** (actif) | `bot_connect`, `bot_disconnect`, `bot_select`, `bot_state`, `bot_inventory`, `bot_chat`, `bot_messages`, `bot_goto`, `bot_look`, `bot_hold`, `bot_use`, `bot_swing`, `bot_attack` (`track_ms` mesure le recul), `bot_drop`, `bot_dig`, `bot_place_block`, `bot_window`, `bot_click`, `bot_close_window`, `bot_entities`, `bot_block`, `bot_hud` (scoreboard, tab, barre de boss), `bot_fx` (particules, sons), `bot_control` | 30–600 |
| **scenarios** (actif) | `scenario_list`, `scenario_run` | **une ligne** si tout passe |
| **deploy** (actif) | `server_deploy` | ~100 |
| **db** (coupé) | `test_db` | selon la requête |
| **ingame** (coupé) | `ingame_requests` : les propriétaires tapent `!claude ...` en jeu | ~300 |
| **mumble** (coupé) | `mumble_start`, `mumble_stop`, `mumble_connect`, `mumble_state`, `mumble_speak`, `mumble_cut`, `mumble_disconnect` | ~50 |
| **visual** (coupé) | `bot_view`, `client_start`, `client_stop`, `client_screenshot`, `client_camera` | **une image = 500 à 1 000 tokens** |

Pour couper un groupe, retire-le de `toolGroups` ; `npm run tools-size` donne le coût de ta liste.

## 5. Format des scénarios

Un scénario est un fichier JSON dans `scenarios/`. Chaque étape appelle un outil (mêmes noms et arguments) et peut vérifier des attentes. Le scénario s'arrête à la première étape en échec.

```jsonc
{
  "name": "menu_kits",
  "description": "Le menu /kit donne le kit fer",
  "steps": [
    { "outil": "server_restart" },
    { "outil": "bot_connect", "arguments": { "username": "Alice" } },
    { "outil": "bot_chat", "arguments": { "message": "/kit" },
      "attentes": { "fenetre_titre": "Kits" } },                    // une fenêtre de ce titre est ouverte
    { "outil": "bot_click", "arguments": { "slot": 13 },
      "attentes": { "message_contient": "Tu as reçu le kit Fer" } }, // chat/barre d'action/titre reçu pendant l'étape
    { "outil": "bot_inventory",
      "attentes": { "sortie_contient": "Iron Sword" } },            // texte dans la réponse de l'outil
    { "outil": "server_log", "arguments": { "errors_only": true },
      "attentes": { "log_sans_erreur": true } }                     // aucune exception dans latest.log
  ]
}
```

Attentes (`attentes`) :

| Clé | Vérifie |
|---|---|
| `message_contient` / `message_ne_contient_pas` | texte (ou liste) reçu en chat, barre d'action, titre ou sous-titre pendant l'étape |
| `action_bar_contient` | texte dans la barre d'action |
| `sortie_contient` / `sortie_ne_contient_pas` | texte dans la réponse de l'outil |
| `fenetre_titre` | titre de la fenêtre ouverte |
| `case_nom` | `{ "slot": 13, "nom": "Fer" }` : nom d'un objet de la fenêtre ouverte |
| `inventaire_contient` | nom d'objet dans l'inventaire du bot |
| `pv_min` | PV du bot au moins égaux à N |
| `pas_de_message` | rien reçu pendant l'étape |
| `log_sans_erreur` | aucune erreur ni exception dans les logs du serveur |
| `mumble_contient` | texte dans `mumble_state` (réessayé 8 s) |
| `capture` | `true` ou une zone : capture du vrai client enregistrée dans `reports/` (jamais envoyée au modèle) |

Les codes couleur (`§a`) sont ignorés à la comparaison. `scenario_run` répond `SUCCÈS 6/6 (41 s)` ou, en cas d'échec, l'étape fautive, l'attente manquée, ce qui a été vu, les 10 derniers messages et le chemin du rapport complet (`reports/<nom>.txt`). `node run-all.mjs` joue tous les scénarios sur un serveur neuf et finit par `== FIN : X verts / Y`.

## 6. Exemples complets

Dans [`examples/`](examples) (une config et des scénarios par cas) :

- **UHC / jeu PvP** ([`examples/uhc`](examples/uhc)) : cinq bots rejoignent une partie par la boussole du lobby, l'host ouvre le menu de config (`bot_window`), la partie commence, deux bots se battent (`bot_attack` avec `track_ms` donne le recul de chaque coup), une mort est annoncée, le gagnant est vérifié dans le chat.
- **Skyblock** ([`examples/skyblock`](examples/skyblock), Paper 1.21.4 + BentoBox + BSkyBlock + EssentialsX, joué vert 19/19) : l'île est supprimée par la console, `/island create` ouvre le choix (`fenetre_titre`, `case_nom`), un clic construit l'île et y téléporte le bot (vérifié dans le chat et par `bot_block` : herbe sous les pieds), `/balance` montre la somme posée par la console, et un second bot, rendu non-OP, ne peut pas casser un bloc de l'île (`bot_dig`, puis `bot_block` le voit toujours).
- **Plugin de connexion (AuthMe)** ([`examples/authme`](examples/authme)) : `bots.onJoin` envoie `/login <mot de passe>` tant que le serveur répond « Please login » ; un scénario inscrit un nouveau bot avec `/register`.
- **Mini-jeu** ([`examples/minigame`](examples/minigame)) : les bots entrent dans la file, le compte à rebours démarre à N joueurs (`message_contient`), la partie téléporte tout le monde (`bot_state`), le dernier survivant gagne, tous reviennent au lobby.

## 7. Économiser les tokens

- Garder seulement les groupes utiles dans `toolGroups`.
- Préférer `scenario_run` pour tout ce qu'on teste deux fois : un passage vert tient en une ligne.
- `server_log` avec `errors_only: true` masque les avertissements connus (`logIgnore`) sans jamais raccourcir une pile d'appels.
- `bot_window` est compact (une ligne par case, décor regroupé) ; `detail: true` seulement pour le lore brut.
- Les barres d'action (jauges, minuteries) sont regroupées : une ligne, la dernière valeur et le nombre de mises à jour. Les outils qui renvoient les « nouveaux messages » ne la remontrent que si son texte change vraiment, pas quand un chiffre bouge.
- Lire le texte avec les outils texte (`bot_messages`, `bot_hud`, `bot_window`) ; `client_screenshot` seulement pour ce qui n'existe pas en texte (particules, rendu, mise en page).

## 8. Mumble et visuel

**Mumble** (groupe `mumble`, Linux ou WSL avec `mumble-server` et Python `pymumble`) : `mumble_start` lance un **Murmur de test séparé** (port 64800, ICE 6503, sa base, son certificat et son secret ICE ; le port 6502 est refusé pour ne jamais toucher un Murmur en service), y branche ton plugin vocal si configuré, et `mumble_connect` attache un client vocal au bot du même nom (position recopiée chaque seconde pour l'audio de proximité). `mumble_speak` envoie un son de test, `mumble_cut` simule une proximité perdue, `mumble_state` montre les salons et les états muet/sourd. Coût : ~35 Mo et quelques pour cent d'un cœur ; arrêt seul après 10 minutes sans appel.

**Visuel** (groupe `visual`) : `client_start` lance le **vrai client vanilla** installé par le lanceur officiel (`.minecraft/versions/<version>`), en compte hors ligne, droit vers le serveur de test ; les bibliothèques manquantes sont prises chez Mojang et vérifiées (SHA-1). `client_camera` le place par RCON (téléportation, spectateur), `client_screenshot` capture sa fenêtre (854 px de large, zones `barre_action`, `scoreboard`, `centre`, `menu`, `titre`). Coût : ~600 Mo de RAM tant qu'il tourne (arrêt seul après 10 minutes sans capture) et **500 à 1 000 tokens par image** : capture seulement sur demande. `bot_view` (prismarine-viewer) donne une vue 3D approchée plus légère, sans interface.

## 9. Limites honnêtes

- Les bots ne ressentent rien : le plaisir, l'équilibrage, la lisibilité et le lag restent à juger par toi.
- Les bots ne sont pas des clients moddés : rendus OptiFine, Lunar ou Badlion, mods et packs de textures ne sont pas testés.
- Les bots sont OP (posé par RCON à la connexion) : permissions, protections et anticheats ignorent les OP, donc `deop` un bot pour le tester en joueur normal.
- Les mouvements Mineflayer ne sont pas humains : un anticheat peut signaler les bots (les exempter ou ignorer leurs alertes).
- Le vrai client est vanilla et hors ligne ; il lui faut une session de bureau (capture Windows par `PrintWindow`).
- Le groupe Mumble demande Linux ou WSL.

## 10. Sécurité

- **Serveur de TEST local uniquement.** Les bots passent OP par RCON, l'outil réécrit `server.properties` (adresse locale, RCON, mode hors ligne), compile et copie les plugins, et redémarre le serveur tout seul.
- RCON écoute sur `127.0.0.1` ; mettre `XEN_RCON_PASSWORD` plutôt qu'un mot de passe dans un fichier. `xenmc.config.json` est ignoré par git.
- Les demandes en jeu (`!claude`) ne sont acceptées que des UUID de `XEN_TESTER_OWNERS` et sont encadrées par des balises pour qu'un joueur ne puisse pas injecter d'instructions ; `XEN_TESTER_SECRET` ajoute une défense en profondeur.
- `npm run check-secrets` cherche clés, mots de passe, IP, chemins personnels et e-mails dans le dépôt ; la CI le lance à chaque push.

### Dépannage

| Problème | Solution |
|---|---|
| Bot expulsé juste après l'arrivée | Lire `server_log` ; un plugin de connexion demande `bots.onJoin` ; une liste blanche demande le pseudo du bot. |
| Erreurs `RCON` | Même mot de passe dans `xenmc.config.json`/`XEN_RCON_PASSWORD` et `server.properties` (l'outil le réécrit à `server_start` : redémarrer une fois). |
| « This server is version X, you are using version Y » | Mettre `bots.version` à la version du serveur (1.8 à 26.1), ou installer ViaVersion sur un serveur de test plus ancien. |
| Serveur tué / machine à court de mémoire | Baisser `server.memory`, fermer le vrai client, rester sous ~30 bots. |
| `client_start` échoue | Installer la version une fois avec le lanceur officiel ; pointer `client.java` vers un Java qui la lance. |

### Licence et contributions

Copyright (C) 2026 Xenolevrai. Sous licence [GNU AGPL-3.0](LICENSE) : tu peux l'utiliser, l'étudier, le modifier et le partager, mais toute version modifiée que tu distribues **ou fais tourner pour d'autres en réseau** doit être publiée sous la même licence, en gardant cette mention. Pour une autre licence (ex. produit commercial fermé), contacter l'auteur. Tickets et pull requests bienvenus : voir [CONTRIBUTING.md](CONTRIBUTING.md). Fait par Xenolevrai, né de mois de tests d'un serveur UHC moddé avec Claude Code (plus de 80 scénarios rejoués à chaque modification).
