# Développement de HQminiMap

**Prérequis** :
- [Node.js](https://nodejs.org) 22 ;
- [Rust](https://rustup.rs) stable ;
- les [dépendances Tauri](https://tauri.app/start/prerequisites/) de ton système (WebView2 sous Windows ; `libwebkit2gtk-4.1-dev` et compagnie sous Linux) ;
- pour les simulations du mod, Python 3 avec `pip install lupa`.

```bash
cd app && npm install
npm run tauri dev          # l'app en mode développement
npm test                   # tests (vitest)
npm run check              # svelte-check / TypeScript
npm run tauri build        # installeurs locaux
```

Outils (depuis la racine du dépôt) :

```bash
node tools/deploy-dev.mjs                 # copie mod/ dans <userdata>/staging_area/hqminimap
python tools/sim_live.py                  # simulation hors jeu des données en direct
python tools/sim_mod.py                   # simulation hors jeu : éclairage du scan, export
node tools/pack-mod.mjs                   # dist/hqminimap-mod-<version>.zip
node tools/bump-version.mjs <x.y.z>       # même version partout (app, Tauri, Cargo)
```

**Structure du dépôt** :

| Chemin | Contenu |
|---|---|
| `mod/` | le mod Transport Fever 3 (Lua) : export, éclairage du scan, données en direct |
| `hqminimap.tfui.json` | l'interface du mod, éditable avec TFUI |
| `app/` | l'application Tauri 2 + SvelteKit (Svelte 5, TypeScript, OpenLayers) |
| `app/src/lib/core/` | logique pure et testée : grille, ortho, données en direct, filtres, tracés, contours |
| `tools/` | déploiement, simulations, packaging, version |
| `docs/` | traduction, notes de version |

## Publier une version
1. `node tools/bump-version.mjs 0.2.0`, puis commit.
2. `git tag v0.2.0 && git push origin main v0.2.0`.
3. La CI (`.github/workflows/release.yml`) construit les installeurs Windows, Linux et macOS et le zip du mod, dans une **release brouillon**.
4. Relis la release sur GitHub, puis publie-la. Tant qu'elle reste en brouillon (ou en pré-release), les apps installées ne la voient pas.

### Après une mise à jour du jeu
Teste l'export, les données en direct et un scan (Camera Tool : chargement de `hqminimap_scan`, enregistrement, images reprises par l'app), puis ajoute la build (`Starting up build version` dans `<UD>/crash_dump/stdout.txt`) à `TESTED_BUILDS` dans `app/src/lib/core/gamebuild.ts`. Pour toute autre build, l'app affiche une note discrète dans Options. Depuis la build 40423, un mod ne peut lire et écrire que `towns_industries`, `heightmaps` et `mod_presets` : les fichiers échangés entre l'app et le mod sont `towns_industries/hqminimap_*.lua`.

### Publier le mod sur le Mod Hub (mod.io)
1. Augmente `revision` dans `mod/mod.json`, puis `node tools/deploy-dev.mjs` : le mod part dans `staging_area`.
2. Redémarre le jeu, « Préparer le scan » dans l'app, puis enregistre `hqminimap_scan` dans la Camera Tool : toutes les images doivent arriver.
3. Dans le jeu : **Mod Hub** → **My Mods** → HQminiMap. Vérifie que le message en bas à gauche dit « The existing mod on mod.io will be updated », écris le message de version, puis **Update**.

`mod/_content.json` liste les fichiers de `content/`. Le jeu ne voit **que** les fichiers listés : `deploy-dev.mjs` et `pack-mod.mjs` le régénèrent (`node tools/content-list.mjs`), et la CI vérifie qu'il est à jour. Depuis le scan par la Camera Tool (HQ-053), l'app n'écrit plus rien dans le mod.

### Le scan (Camera Tool)
- GridLab écrit la trajectoire dans `<UD>/keyframes/hqminimap_scan.lua` (format de sauvegarde de la Camera Tool, une image par tuile à 30 FPS, 299 images au plus : l'outil enregistre 300 images au plus par trajectoire) et le plan dans `<UD>/hqminimap/capture_plan.lua`, crée le run, puis demande au mod l'éclairage du scan (commande `lighting`).
- Le joueur charge et enregistre la trajectoire. La Camera Tool écrit `<UD>/recordings/<nom>_<AAAAMMJJ_HHMMSS>/<nom>_img-N.<tga|png>` ; l'outil n'écrit jamais l'image de t = 0, donc l'image N montre t = (N+1)/30 et la tuile k est placée à cet instant.
- L'app copie l'image N en tuile `N + 1` du run, supprime l'enregistrement, puis rend l'éclairage au jeu (`lighting off` ; le mod le rend seul au bout de 15 min).
- Aucune API Lua ne pilote la Camera Tool (vérifié sur la build 40423) : les deux gestes du joueur (Load, Start Recording) restent nécessaires.
- Coutures de l'ortho : `cd app && npx tsx test/tools/seam-check.mts <dossier du run>` mesure, couture par couture, l'écart entre deux images voisines, en px et en hauteur implicite. Un écart corrélé à l'altitude indique une heightmap qui ne correspond pas au terrain : il faut ré-exporter la carte. L'app bloque déjà le scan quand l'empreinte de terrain de l'export diffère de celle de la partie.

`mod/_metadata/mod.io_fileid.txt` relie le mod à sa page mod.io (ID `6484598`). Il est versionné et copié par `deploy-dev.mjs` : sans lui, l'envoi créerait un nouveau mod. Il n'entre pas dans le zip de la release.

### Clé de mise à jour (une fois)
Les mises à jour automatiques (`tauri-plugin-updater`) exigent des paquets signés. La clé publique est
dans `app/src-tauri/tauri.conf.json` (`plugins.updater.pubkey`), la clé privée dans les secrets du dépôt.

```powershell
# PowerShell : ~ n'est pas développé pour un programme externe, d'où $env:USERPROFILE
npx tauri signer generate -w "$env:USERPROFILE\.tauri\hqminimap.key"   # choisir un mot de passe
Get-Content "$env:USERPROFILE\.tauri\hqminimap.key" -Raw | gh secret set TAURI_SIGNING_PRIVATE_KEY
gh secret set TAURI_SIGNING_PRIVATE_KEY_PASSWORD                        # colle le mot de passe
```

Copie le contenu de `~/.tauri/hqminimap.key.pub` dans `pubkey`. **Garde la clé privée** (sauvegarde) :
si elle est perdue, les apps déjà installées ne pourront plus se mettre à jour toutes seules.
`npm run tauri build` en local demande aussi ces deux variables (`TAURI_SIGNING_PRIVATE_KEY`, `…_PASSWORD`).
