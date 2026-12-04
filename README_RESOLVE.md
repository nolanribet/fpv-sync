# FPV Sync pour DaVinci Resolve (Windows)

La même analyse que le panneau Premiere Pro (voir le [README](README.md)) : les rushs **HD**, **stickcam** et
**DVR analogique** d'une session sont appariés vol par vol, synchronisés à l'image près (ARMED dans l'OSD + bruit des
hélices, mouvement, horloges, micro des lunettes), puis posés dans une **nouvelle timeline** avec le
picture-in-picture.

Ça marche avec **DaVinci Resolve gratuit et Studio** :

| | Resolve Studio | Resolve gratuit |
|---|---|---|
| Lancement depuis **Workspace → Scripts → FPV Sync** | oui | oui |
| Fenêtre | celle de Resolve (UIManager) | celle de Resolve si UIManager est là, sinon une fenêtre tkinter (le gratuit n'a plus UIManager depuis 19.1) |
| Timeline construite directement dans le projet | oui | oui, depuis le menu Scripts |
| Fichier **FCPXML** à importer (**File → Import → Timeline**) | oui | oui |
| Ligne de commande hors Resolve | FCPXML, ou directement dans le projet ouvert | FCPXML |

## Ce qui change par rapport à Premiere

- **On part de dossiers, pas de la timeline.** L'API de Resolve ne sait pas déplacer un clip déjà posé : FPV Sync
  crée donc une timeline neuve (« FPV Sync 2026-12-05 14.30 ») et range les fichiers dans un chutier
  **FPV Sync / <date>** du Media Pool. Vos timelines existantes ne sont jamais modifiées.
- **Match & Sync** uniquement : l'action *Sync* (recaler des clips déjà posés à la main) n'existe pas dans Resolve.
- **Les rushs sont posés entiers**, comme dans Premiere : aucune découpe des vols.
- **PiP** : mêmes modes (Fill frame, Fit frame, Free + emplacement, recadrage, rotation par quart de tour) et mêmes
  presets que le panneau Premiere (le fichier de réglages est le même format, et l'installeur reprend vos presets).
  Pas d'éditeur glisser-déposer : on règle les valeurs dans la fenêtre.

## Installation pas à pas (Windows)

Comptez 10 à 15 minutes la première fois. Toutes les commandes se tapent dans l'**Invite de commandes** : touche
Windows, tapez `cmd`, Entrée.

### Étape 0 — Ce qu'il vous faut

- **Windows 10 ou 11** (64 bits)
- **DaVinci Resolve 18.5 ou plus récent**, gratuit ou Studio, déjà installé
- Pour que l'ARMED soit détecté : la **police OSD Betaflight par défaut** (voir [Analog OSD font](README.md#analog-osd-font))

### Étape 1 — Récupérer FPV Sync

La version Resolve est sur la branche **`resolve-port`** du dépôt (la page d'accueil GitHub montre la branche `main`,
qui ne l'a pas encore).

- **Sans git** : téléchargez
  <https://github.com/nolanribet/fpv-sync/archive/refs/heads/resolve-port.zip>, puis clic droit sur le ZIP →
  **Extraire tout…**, n'importe où (par exemple `Documents\fpv-sync`).
- **Avec git** :
  ```bat
  git clone -b resolve-port https://github.com/nolanribet/fpv-sync.git
  ```

Le dossier obtenu doit contenir `install_resolve.bat`, et les dossiers `fpvsync` et `resolve`.

### Étape 2 — Installer Python

1. Téléchargez **Python 3.12** (ou toute version 3.10+) **64 bits** : <https://www.python.org/downloads/windows/>
   → *Windows installer (64-bit)*.
2. Lancez l'installeur. **Avant de cliquer sur Install Now**, cochez en bas **« Add python.exe to PATH »**.
3. Si vous passez par *Customize installation*, gardez **« tcl/tk and IDLE »** coché : c'est ce qui affiche la fenêtre
   FPV Sync dans Resolve gratuit.
4. Vérifiez dans l'Invite de commandes :
   ```bat
   python --version
   ```
   Doit afficher `Python 3.1x.x`. Si Windows ouvre le Microsoft Store à la place, Python n'est pas dans le PATH :
   relancez l'installeur Python → *Modify* → cochez *Add Python to environment variables*.

Inutile d'installer NumPy à la main (pas d'OpenCV non plus) : l'installeur s'en charge à l'étape 4.

### Étape 3 — Installer ffmpeg

```bat
winget install Gyan.FFmpeg
```

Fermez puis rouvrez l'Invite de commandes et vérifiez :

```bat
ffmpeg -version
```

Si la commande est inconnue, redémarrez le PC (Windows ne relit le PATH qu'au redémarrage de session).

### Étape 4 — Lancer l'installeur FPV Sync

1. **Fermez DaVinci Resolve.**
2. Dans le dossier de l'étape 1, double-cliquez **`install_resolve.bat`**.
   Si Windows affiche « Windows a protégé votre ordinateur » : **Informations complémentaires → Exécuter quand même**.
3. Lisez ce qui s'affiche. Tout doit être en **[ok]** :
   ```
   [ok] Python 3.12.x with numpy: C:\Users\...\python.exe
   [ok] FPV Sync copied to C:\Users\...\AppData\Roaming\FPV Sync
   [ok] Menu entry added: ...\Fusion\Scripts\Utility\FPV Sync.py
   [ok] ffmpeg found: ...
   ```
   Une ligne **[!!]** dit ce qui manque : corrigez-le (étapes 2 ou 3) et relancez `install_resolve.bat`.

Ce que fait l'installeur :
- installe `numpy` pour votre Python (`requirements.txt`) et note le chemin de ce Python ;
- copie FPV Sync dans `%APPDATA%\FPV Sync\` : `engine\` (l'analyse), `fpvsync_resolve\` (le module Resolve),
  `data\` (cache d'analyse, caméras mémorisées, presets PiP, journaux) ;
- reprend ce que le panneau Premiere a déjà appris, s'il est installé (caméras, presets, cache) ;
- ajoute le script de menu dans
  `%APPDATA%\Blackmagic Design\DaVinci Resolve\Support\Fusion\Scripts\Utility\FPV Sync.py`.

Pour tous les comptes Windows du PC : clic droit sur l'Invite de commandes → *Exécuter en tant qu'administrateur*,
allez dans le dossier, puis `install_resolve.bat -AllUsers`.

### Étape 5 — Vérifier dans Resolve

1. Ouvrez DaVinci Resolve et un projet (un projet vide suffit).
2. Menu du haut : **Workspace → Console**, onglet **Py3**. Si un message dit que Python n'est pas installé, voir
   [Dépannage](#dépannage).
3. Menu du haut : **Workspace → Scripts → FPV Sync**. La fenêtre FPV Sync s'ouvre (celle de Resolve, ou une fenêtre
   Windows séparée en version gratuite).
4. Si un message parle de Python ou de ffmpeg en bas de la fenêtre, reprenez l'étape 2 ou 3.

C'est installé. Passez à [Utilisation](#utilisation), puis faites une fois la
[calibration du PiP](#vérification-de-la-première-installation-calibration-du-pip).

### Sans passer par le menu de Resolve

Utile si le menu Scripts ne marche pas : la fenêtre seule, qui écrit un fichier FCPXML à importer.

```bat
cd /d "%APPDATA%\FPV Sync"
python -m fpvsync_resolve --gui
```

### Mise à jour et désinstallation

- **Mettre à jour** : récupérez la nouvelle version (étape 1), relancez `install_resolve.bat`. Réglages et cache sont
  gardés.
- **Désinstaller** : `uninstall_resolve.bat` (garde `%APPDATA%\FPV Sync\data`), ou `uninstall_resolve.bat purge`
  pour tout effacer.

## Utilisation

1. Ouvrez (ou créez) un projet, puis **Workspace → Scripts → FPV Sync**.
2. **Dossiers** : *Add folder…* pour chaque dossier de la session (HD, stickcam, DVR ; les sous-dossiers sont
   inclus). Les fichiers `.LRV` et les images sont ignorés.
3. **Caméras** : FPV Sync regroupe les fichiers par modèle et résolution (*Orqa DVR*, *DJI Action 2*, *GoPro HERO5
   Session*…). Donnez à chacune son rôle **HD**, **Stickcam**, **DVR** ou **None**, et dites si son **son** reste dans
   la timeline (celui du DVR est retiré par défaut ; l'analyse utilise les sons dans tous les cas). Les rôles sont
   mémorisés pour la prochaine fois.
4. **Timeline** :
   - *Build it in this project* : la timeline est créée dans le projet ouvert, à la cadence et la taille du projet ;
   - *Write an FCPXML file* : choisissez le dossier (par défaut, à côté des rushs) ; cadence et taille sont celles
     de la caméra HD, modifiables.
   - *Gap between flights* : secondes entre deux vols (30 par défaut).
5. **Picture-in-picture** : cochez la case, choisissez un preset (*Default* = HD plein cadre, DVR en bas à droite,
   stickcam en bas à gauche).
6. **Match & Sync**. Le premier passage sur une session lit toute la vidéo (quelques minutes sur disque dur) ;
   ensuite le cache rend les relances quasi instantanées. **Stop** une fois : FPV Sync arrête de lire et pose ce
   qu'il a déjà analysé ; une deuxième fois : tout est annulé, rien n'est créé.
7. Avec un FCPXML : **File → Import → Timeline…** et choisissez le fichier. Si Resolve demande de garder les
   réglages du fichier ou du projet, gardez ceux du fichier.

Le rapport en bas de la fenêtre liste chaque vol : *matched* (synchronisé), *check* (à vérifier à l'œil : apparié
par l'ordre ou le mouvement seulement), *no match* (laissé dans l'ordre d'enregistrement).

### Hors de Resolve (ligne de commande)

Depuis `%APPDATA%\FPV Sync` :

```bat
python -m fpvsync_resolve --hd D:\Session\GoPro --dvr D:\Session\DVR --stick D:\Session\Stick --out D:\Session\synced.fcpxml
```

Options : `--resolve` (Studio : timeline directement dans le projet ouvert, avec *Preferences → System → General →
External scripting using : Local*), `--fps 59.94`, `--size 1920x1080`, `--gap 30`, `--no-pip`, `--preset NOM`,
`--mute stick`, `--keep-dvr-sound`, `--folder DIR` (caméras aux rôles déjà mémorisés), `--gui` (la fenêtre).

## Réglage projet à connaître

Le PiP est calculé pour le réglage par défaut de Resolve **Project Settings → Image Scaling → Mismatched resolution
files : Scale entire image to fit**. FPV Sync lit ce réglage et compense, mais *Stretch* donne des PiP déformés.

## Vérification de la première installation (calibration du PiP)

Quelques conventions de l'API de Resolve et de l'import FCPXML n'ont pas pu être vérifiées sans machine Windows ;
elles sont regroupées dans `fpvsync_resolve\transforms.py` (`CALIBRATION`). Sur une session de test avec le preset
*Default* :

1. **Position** : le DVR doit toucher les bords **bas et droit** de l'image. S'il est en haut à droite :
   `resolve_tilt_sign` (API) ou `fcpxml_y_sign` (FCPXML) passe de `-1` à `1`.
2. **Recadrage** : le haut du DVR est rogné de 0,6 % (la ligne parasite de l'Orqa) et le DVR reste collé au bord.
   S'il est rogné beaucoup trop ou pas assez : `resolve_crop_unit` passe de `"fitted"` à `"source"`.
3. **Rotation** (preset avec une stickcam tournée de 90°) : si elle tourne dans le mauvais sens,
   `resolve_rot_sign` / `fcpxml_rot_sign` passe de `-1` à `1`.
4. **Synchro** : sur un vol *matched*, l'ARMED du DVR tombe sur le démarrage des hélices dans le son HD.

Merci de remonter le résultat (issue GitHub) pour que les valeurs par défaut soient fixées.

## Dépannage

- **FPV Sync n'est pas dans Workspace → Scripts** : relancez `install_resolve.bat`, redémarrez Resolve. Vérifiez que
  `FPV Sync.py` est bien dans le dossier `…\Fusion\Scripts\Utility\` indiqué par l'installeur.
- **Rien ne s'ouvre (version gratuite)** : le Python utilisé par Resolve n'a pas tkinter. Réinstallez Python avec
  *tcl/tk* coché. Le journal `%APPDATA%\FPV Sync\data\resolve_log.txt` dit ce qui s'est passé. En attendant :
  `python -m fpvsync_resolve --gui` depuis `%APPDATA%\FPV Sync` (sortie FCPXML).
- **Resolve ne trouve pas Python** (*Workspace → Console* : « Python is not installed ») : installez Python 3.10+
  64 bits pour tous les utilisateurs ou ajoutez-le au PATH, puis redémarrez Resolve.
- **Erreurs « python » ou « ffmpeg »** : installez-les, relancez `install_resolve.bat`, redémarrez le PC.
- **Clips « offline » après l'import FCPXML** : les rushs ont été déplacés depuis l'analyse ; *Relink* dans le Media
  Pool, ou relancez Match & Sync (le cache le rend rapide).
- **La timeline n'a pas la cadence voulue** : un projet qui a déjà des timelines garde sa cadence ; FPV Sync convertit
  les positions et le signale dans le rapport. Pour une cadence exacte, partez d'un projet vide ou utilisez le FCPXML.
- **Pas d'ARMED détecté, vol non apparié** : voir le [Dépannage du README](README.md#troubleshooting).
- Journaux : `%APPDATA%\FPV Sync\data\resolve_log.txt` (ce que la fenêtre a fait) et `timing_log.jsonl` (chaque
  analyse).
