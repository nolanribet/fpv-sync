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

## Prérequis

- **Windows 10 ou 11**, **DaVinci Resolve 18.5 ou plus récent** (gratuit ou Studio)
- **Python 3.10+ 64 bits** : <https://www.python.org/downloads/> — cochez **« Add python.exe to PATH »** et gardez
  **« tcl/tk and IDLE »** coché (c'est la fenêtre de la version gratuite)
- **ffmpeg** : dans un terminal, `winget install Gyan.FFmpeg`
- La **police OSD Betaflight par défaut** pour la détection d'ARMED : voir [Analog OSD font](README.md#analog-osd-font)

NumPy est la seule bibliothèque Python nécessaire (pas d'OpenCV) : l'installeur s'en occupe.

## Installation

1. Téléchargez la dernière release et dézippez-la n'importe où.
2. Installez Python et ffmpeg si besoin (ci-dessus).
3. Double-cliquez **`install_resolve.bat`**. Il :
   - trouve Python, vérifie la version (3.10+, 64 bits) et installe `numpy` (`requirements.txt`) ;
   - copie FPV Sync dans `%APPDATA%\FPV Sync\` (moteur d'analyse, module Resolve, et un dossier `data\` pour le
     cache et vos réglages) ;
   - reprend, si le panneau Premiere est installé, ce qu'il a appris (caméras, presets PiP, cache d'analyse) ;
   - ajoute l'entrée de menu dans
     `%APPDATA%\Blackmagic Design\DaVinci Resolve\Support\Fusion\Scripts\Utility\FPV Sync.py` ;
   - vérifie ffmpeg.

   Lisez ce qu'il affiche : une ligne **[!!]** dit ce qui manque.
   Pour tous les utilisateurs du PC : `install_resolve.bat -AllUsers` en administrateur (menu dans
   `%PROGRAMDATA%\Blackmagic Design\DaVinci Resolve\Fusion\Scripts\Utility\`).
4. Redémarrez DaVinci Resolve.

**Mise à jour** : relancez `install_resolve.bat` avec la nouvelle release (réglages et cache gardés).
**Désinstallation** : `uninstall_resolve.bat` (garde `data\`), ou `uninstall_resolve.bat purge` pour tout effacer.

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
