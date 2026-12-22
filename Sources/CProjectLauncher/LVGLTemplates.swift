import Foundation

/// Fichiers générés par l'onglet « STM32 · LVGL » : STM32F746G-DISCO,
/// FreeRTOS (CMSIS-FreeRTOS, API CMSIS-RTOS2) et LVGL 9.
enum LVGLTemplates {

    /// Composants du cproject.yml. La HAL ST sert aux horloges, aux GPIO et
    /// au temps système ; SDRAM, LTDC, I2C et USART sont pilotés par leurs
    /// registres (board.c) : aucun autre composant HAL n'est nécessaire.
    static func components(options: LVGLOptions) -> [String] {
        var list = [
            "ARM::CMSIS:CORE",
            "ARM::CMSIS:OS Tick:SysTick",
            "ARM::CMSIS:RTOS2:FreeRTOS&Cortex-M",
            "ARM::RTOS&FreeRTOS:Config&CMSIS RTOS2",
            "ARM::RTOS&FreeRTOS:Core&Cortex-M",
            "ARM::RTOS&FreeRTOS:Event Groups",
            "ARM::RTOS&FreeRTOS:Heap&Heap_4",
            "ARM::RTOS&FreeRTOS:Timers",
            "Device:Startup",
            "Device:STM32Cube Framework:Classic",
            "Device:STM32Cube HAL:Common",
            "Device:STM32Cube HAL:Cortex",
            "Device:STM32Cube HAL:RCC",
            "Device:STM32Cube HAL:PWR",
            "Device:STM32Cube HAL:GPIO",
            "Device:STM32Cube HAL:DMA",
            "LVGL::LVGL&LVGL9:Essential",
            // Couche OS FreeRTOS native : la variante CMSIS-RTOS2 de LVGL
            // demande des mutex « robustes » et osThreadDetach(), que
            // CMSIS-FreeRTOS ne fournit pas.
            "LVGL::LVGL&LVGL9:OS Abstraction Layer&FreeRTOS"
        ]
        if options.widgetsDemo {
            list += ["LVGL::LVGL&LVGL9:Demos:Assets", "LVGL::LVGL&LVGL9:Demos:Widgets"]
        }
        return list
    }

    // MARK: - Fichiers générés par EEZ Studio dans le cproject.yml

    /// Repères du groupe tenu à jour par « Préparer » (csolution n'accepte pas
    /// de jokers, et EEZ Studio crée un fichier .c par image et par police).
    static let eezGroupStart = "    # >>> EEZ Studio : fichiers de eez/, liste tenue à jour par « Préparer » du lanceur"
    static let eezGroupEnd = "    # <<< EEZ Studio"

    /// Fichiers .c de eez/ présents à la création (fichiers provisoires).
    static let eezInitialFiles = ["eez/images.c", "eez/screens.c", "eez/styles.c", "eez/ui.c"]

    /// Groupe « UI (EEZ Studio) », repères compris.
    static func eezGroupLines(files: [String]) -> [String] {
        [eezGroupStart,
         "    - group: UI (EEZ Studio)",
         "      files:"]
            + files.map { "        - file: ./\($0)" }
            + [eezGroupEnd]
    }

    static func cproject(projectName: String, options: LVGLOptions) -> String {
        let componentLines = components(options: options)
            .map { "    - component: \($0)" }
            .joined(separator: "\n")
        return "project:\n"
            + "  packs:\n"
            + "    - pack: ARM::CMSIS@6.3.0\n"
            + "\n"
            + "  groups:\n"
            + "    - group: App\n"
            + "      files:\n"
            + "        - file: ./main.c\n"
            + (options.eez ? "        - file: ./ui_actions.c\n" : "        - file: ./ui.c\n")
            + "    - group: Board\n"
            + "      files:\n"
            + "        - file: ./board.c\n"
            + "        - file: ./lv_port.c\n"
            + "        - file: ./syscalls.c\n"
            + (options.eez ? eezGroupLines(files: eezInitialFiles).joined(separator: "\n") + "\n" : "")
            + "\n"
            + "  # Composants ajoutés par l'onglet STM32 · LVGL du lanceur.\n"
            + "  # Si csolution signale MISSING ou SELECTABLE, ajoute le composant cité.\n"
            + "  components:\n"
            + componentLines + "\n"
            + "\n"
            + "  output:\n"
            + "    type:\n"
            + "      - elf\n"
            + "      - hex\n"
            + "      - map\n"
    }

    /// Fichiers C : seuls les blocs des options cochées sont gardés.
    static func sources(projectName: String, device: STM32PackDevice, options: LVGLOptions) -> [(String, String)] {
        let substitutions: [String: String] = [
            "PROJECT": projectName,
            "DFP": device.pinnedPack,
            "FREERTOS_PACK": LVGLProjectCreator.freeRTOSPack,
            "LVGL_PACK": LVGLProjectCreator.lvglPack,
            "CONSOLE_NOTE": options.console ? ", console série" : ""
        ]
        var files: [(String, String)] = [
            ("main.c", LVGLSourceTemplates.mainC),
            ("board.h", LVGLSourceTemplates.boardH),
            ("board.c", LVGLSourceTemplates.boardC),
            ("lv_port.h", LVGLSourceTemplates.lvPortH),
            ("lv_port.c", LVGLSourceTemplates.lvPortC)
        ]
        if options.eez {
            // Interface EEZ Studio : ui_actions.c (à toi) et fichiers provisoires
            // de eez/, remplacés par EEZ Studio au premier Build.
            files += [
                ("ui_actions.c", LVGLSourceTemplates.uiActionsC),
                ("eez/ui.h", LVGLSourceTemplates.eezUiH),
                ("eez/ui.c", LVGLSourceTemplates.eezUiC),
                ("eez/screens.h", LVGLSourceTemplates.eezScreensH),
                ("eez/screens.c", LVGLSourceTemplates.eezScreensC),
                ("eez/actions.h", LVGLSourceTemplates.eezActionsH),
                ("eez/vars.h", LVGLSourceTemplates.eezVarsH),
                ("eez/structs.h", LVGLSourceTemplates.eezStructsH),
                ("eez/images.h", LVGLSourceTemplates.eezImagesH),
                ("eez/images.c", LVGLSourceTemplates.eezImagesC),
                ("eez/fonts.h", LVGLSourceTemplates.eezFontsH),
                ("eez/styles.h", LVGLSourceTemplates.eezStylesH),
                ("eez/styles.c", LVGLSourceTemplates.eezStylesC)
            ]
        } else {
            files += [("ui.h", LVGLSourceTemplates.uiH), ("ui.c", LVGLSourceTemplates.uiC)]
        }
        return files.map { file in
            (file.0, CMSISDriverTemplates.render(file.1, tags: options.tags, substitutions: substitutions) + "\n")
        }
    }

    static func readme(projectName: String, device: STM32PackDevice, options: LVGLOptions) -> String {
        let screen: String
        switch options.screen {
        case .widgets:
            screen = "la démo officielle LVGL « widgets » (`lv_demo_widgets()`, composants Demos:Widgets et Demos:Assets)"
        case .eez:
            screen = "l'interface dessinée dans **EEZ Studio** (`\(LVGLEEZProject.fileName(projectName: projectName))`) : au départ, un titre et un bouton « LED LD1 » qui allume la LED verte (voir *Interface EEZ Studio* plus bas)"
        case .example:
            screen = "un écran d'exemple : interrupteur de la LED LD1, compteur d'appuis, jauge réglable au doigt et ligne d'état mise à jour par une autre tâche"
        }
        var extras: [String] = []
        if options.console {
            extras.append("- **Console** : `printf` sur USART1 (PA9/PB7), relié au port COM virtuel du ST-LINK, 115200 bauds 8N1.")
        }
        if options.perfMonitor {
            extras.append("- **Moniteur de performances** : images par seconde et charge processeur en bas à droite de l'écran (`LV_USE_PERF_MONITOR`). La charge est mesurée par le crochet Idle de FreeRTOS (`lv_port.c`).")
        }
        let extraText = extras.isEmpty ? "" : "\n" + extras.joined(separator: "\n") + "\n"
        var perfSettings = options.perfMonitor
            ? "\n| `RTE/RTOS/FreeRTOSConfig.h` | `configUSE_IDLE_HOOK` | `1` | mesure de la charge |\n| `RTE/LVGL/lv_conf_cmsis.h` | `LV_USE_SYSMON`, `LV_USE_PERF_MONITOR`, `LV_OS_IDLE_PERCENT_CUSTOM` | `1` | moniteur de performances |"
            : ""
        if options.eez {
            perfSettings += "\n| `RTE/LVGL/lv_conf_cmsis.h` | `LV_USE_PRIVATE_API` | `1` | le code d'EEZ Studio accède à certaines structures internes de LVGL |"
                + "\n| `RTE/LVGL/lv_conf_cmsis.h` | `LV_FONT_MONTSERRAT_8` à `_48` | `1` | toutes les tailles proposées par EEZ Studio ; seules celles utilisées occupent la flash |"
        }
        let organisation = options.eez
            ? "| `\(LVGLEEZProject.fileName(projectName: projectName))` | **ton interface**, à ouvrir dans EEZ Studio |\n| `eez/` | code généré par EEZ Studio (ne pas modifier : réécrit à chaque Build) |\n| `ui_actions.c` | **ton code** appelé par l'interface (actions des widgets) |"
            : "| `ui.c` | **ton interface** : écrans, widgets, fonctions de rappel |"
        let fonts = options.eez
            ? "Les polices Montserrat intégrées à LVGL (tailles 8 à 48, toutes activées pour EEZ Studio)"
            : "Les polices Montserrat intégrées à LVGL (12, 14, 16, 20, 24, 26)"
        let appTask = options.eez
            ? "exemple de tâche métier, à compléter (le\n  commentaire montre comment modifier un widget EEZ depuis cette tâche)."
            : "exemple de tâche métier, qui lit le\n  bouton bleu et met la ligne d'état à jour deux fois par seconde."
        let eezSection = options.eez ? eezReadme(projectName: projectName) : ""
        return """
        # \(projectName)

        Application graphique LVGL 9 sous FreeRTOS pour la **STM32F746G-DISCO**
        (\(device.id), écran tactile 4,3" 480 x 272), générée par CProjectLauncher
        (onglet STM32 · LVGL). Projet CMSIS-Toolbox (csolution/cproject), sans CubeMX.

        | Pack | Rôle |
        |---|---|
        | `\(device.pinnedPack)` | démarrage, HAL ST (horloges, GPIO) |
        | `\(LVGLProjectCreator.freeRTOSPack)` | FreeRTOS 11 et API CMSIS-RTOS2 |
        | `\(LVGLProjectCreator.lvglPack)` | LVGL 9 et sa couche OS FreeRTOS |

        Au démarrage, l'écran affiche \(screen).
        \(extraText)
        ## Compiler et flasher

        Dans VS Code, vue CMSIS : **Build**, puis **Load & Run** (ST-Link@pyOCD).
        La première compilation est longue : LVGL compte environ 300 fichiers.

        ## Organisation

        | Fichier | Contenu |
        |---|---|
        \(organisation)
        | `main.c` | tâches FreeRTOS (`gui`, `app`), base de temps de la HAL |
        | `lv_port.c` | raccordement LVGL : écran double tampon, tactile, tick |
        | `board.c` | horloge 200 MHz, MPU et caches, SDRAM, LTDC, FT5336, LED, bouton |

        ### Tâches

        - **gui** (`osPriorityNormal`, 6 Ko de pile) : `lv_port_init()`, `ui_init()`,
          puis `lv_timer_handler()` en boucle.
        - **app** (`osPriorityBelowNormal`, 1 Ko) : \(appTask)
        - **swdraw** : tâche de dessin créée par LVGL (8 Ko), même priorité que gui.

        **Règle d'or** : seule la tâche gui appelle LVGL librement (les fonctions de
        rappel des widgets s'y exécutent). Toute autre tâche encadre ses appels LVGL
        par `lv_lock()` et `lv_unlock()`, comme `app_thread()` dans `main.c`.

        Les piles des tâches viennent du tas FreeRTOS (`configTOTAL_HEAP_SIZE`, 32 Ko).
        L'API CMSIS-RTOS2 (`osThreadNew`, `osDelay`…) et l'API FreeRTOS native
        (`xTaskCreate`, `xQueueSend`…) sont toutes deux disponibles.

        ### Mémoire

        | Adresse | Contenu |
        |---|---|
        | `0xC0000000` | image 0 de l'écran (RGB565, 255 Ko) |
        | `0xC0040000` | image 1 (double tampon) |
        | `0xC0100000` | tas LVGL, 1 Mo (`LV_MEM_ADR`, `LV_MEM_SIZE`) |
        | `0xC0200000` | 6 Mo libres pour l'application (`SDRAM_APP_ADDR`) |

        La SDRAM est déclarée dans le MPU en mémoire normale, cache en écriture
        immédiate : le LTDC lit toujours des images à jour, sans maintenance de cache.

        ### Écran

        LVGL dessine en mode direct dans l'image cachée ; le LTDC bascule dessus au
        retour de trame (pas de déchirure), puis LVGL recopie les zones modifiées dans
        l'autre image.

        \(fonts) ne contiennent que
        l'ASCII et les symboles `LV_SYMBOL_…` : **pas d'accents** dans les textes
        affichés, ou génère une police avec le convertisseur de polices LVGL.

        \(eezSection)## Réglages faits par le lanceur

        Après `csolution update-rte`, le lanceur a modifié ces fichiers de
        configuration copiés par les packs (ils t'appartiennent : `update-rte` ne les
        écrase plus) :

        | Fichier | Réglage | Valeur | Pourquoi |
        |---|---|---|---|
        | `RTE/RTOS/FreeRTOSConfig.h` | `configTOTAL_HEAP_SIZE` | `((size_t)32768)` | piles des tâches |
        | `RTE/LVGL/lv_conf_cmsis.h` | `LV_MEM_SIZE` | `(1024*1024ul)` | tas LVGL de 1 Mo |
        | `RTE/LVGL/lv_conf_cmsis.h` | `LV_MEM_ADR` | `0xC0100000` | tas LVGL en SDRAM |
        | `RTE/LVGL/lv_conf_cmsis.h` | `LV_DRAW_THREAD_PRIO` | `24` | dessin à la priorité de gui |
        | `RTE/Device/\(device.deviceDirName)/regions_\(device.deviceDirName).h` | `__STACK_SIZE` | `0x00000800` | pile de main() et des interruptions |\(perfSettings)

        Si tu supprimes `RTE/`, clique **Préparer** dans l'onglet *Projets existants* :
        les packs manquants sont installés, `update-rte` relancé, et ces réglages
        rétablis là où le fichier a encore sa valeur d'origine.

        ## En cas de problème

        - **LED LD1 qui clignote très vite** : erreur fatale (`board_fatal()`) :
          oscillateur, SDRAM, défaut matériel, pile de tâche débordée ou tas FreeRTOS
          épuisé. En débogage, la pile d'appels montre la cause.
        - **Écran resté noir** : le programme n'a pas démarré. Si Load & Run échoue
          (« No cores were discovered », « AP wait »…), suis la section *Carte qui
          refuse la connexion* du README de CProjectLauncher (effacement complet
          avec STM32CubeProgrammer).
        - **Tactile « en attente »** : le contrôleur FT5336 n'a pas encore répondu sur
          I2C3. À la mise sous tension, il lui faut quelques centaines de ms ; le
          programme lui laisse 1 s au démarrage, puis réessaie toutes les 0,5 s. S'il
          reste en attente, vérifie la nappe de la dalle tactile.
        - **Avertissement « LV_MEM_ADR = 0 »** à la compilation : `lv_conf_cmsis.h` a
          été recréé sans les réglages ci-dessus (clique **Préparer**).
        """
    }

    /// Section « Interface EEZ Studio » du README du projet.
    static func eezReadme(projectName: String) -> String {
        let file = LVGLEEZProject.fileName(projectName: projectName)
        return """
        ## Interface EEZ Studio

        L'interface se dessine dans **EEZ Studio** (gratuit, envox.eu/studio) :

        1. Ouvre `\(file)` dans EEZ Studio (réglé pour cette carte : LVGL
           \(LVGLEEZProject.lvglVersion), écran 480 x 272, code généré dans `eez/`).
        2. Dessine tes écrans. Pour réagir à un widget : onglet **User Actions**, crée
           une action (ex. `regler_vitesse`), puis dans le panneau **Events** du widget,
           associe-la à un événement (`CLICKED`, `VALUE_CHANGED`…).
        3. **Build** dans EEZ Studio : il réécrit les fichiers de `eez/`.
        4. Écris chaque nouvelle action dans `ui_actions.c` :
           `void action_regler_vitesse(lv_event_t *e) { … }` (le nom exact est dans
           `eez/actions.h`). Elle s'exécute dans la tâche gui : appelle LVGL
           directement. Un widget avec un *Identifier* est accessible par
           `objects.<identifiant>` (`eez/screens.h`).
        5. **Si le Build a ajouté une image ou une police**, clique **Préparer** dans
           l'onglet *Projets existants* du lanceur : il ajoute les nouveaux fichiers
           `eez/images/*.c` et `eez/fonts/*.c` au groupe *UI (EEZ Studio)* du
           `cproject.yml` (csolution n'accepte pas de jokers).
        6. Dans VS Code : **Build**, puis **Load & Run**.

        Au départ, `eez/` contient des fichiers provisoires écrits par le lanceur, qui
        reproduisent l'écran du projet EEZ : le projet compile avant le premier Build
        d'EEZ Studio, qui les remplace.

        À savoir :
        - `ui_init()` crée les écrans ; `ui_tick()`, appelée par la tâche gui après
          `lv_timer_handler()`, fait les mises à jour prévues par EEZ Studio.
        - EEZ Studio connaît LVGL jusqu'à la \(LVGLEEZProject.lvglVersion) ; le projet utilise la
          9.6, qui accepte ce code (au pire des avertissements de fonctions dépréciées).
        - Les options *EEZ Flow* d'EEZ Studio ne sont pas prises en charge : laisse
          le projet en LVGL simple (sans Flow).


        """
    }
}
