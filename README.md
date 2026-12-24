# CProjectLauncher 4.1

> **Une seule version, de macOS 12 Monterey à macOS 27 Golden Gate.** Le lanceur détecte la version de macOS au démarrage et l'affiche sous son titre (ex. « Version 4.1 · macOS 27.0 Golden Gate · API macOS 14+ »). Il utilise les API récentes sur macOS 14 et plus, les anciennes sur macOS 12 et 13 (`MacOSCompat.swift`). Il se compile aussi bien avec les outils de Monterey (Swift 5.7) qu'avec ceux de Golden Gate.

Lanceur macOS (SwiftUI) qui crée des projets prêts à ouvrir dans VS Code : programmes C pour le Mac, projets STM32 sans CubeMX et projets ESP32 (PlatformIO). Il réunit l'ancien **CProjectLauncher** et **STM32KeilStudioLauncher**.

## Nouveautés de la 4.1

- **Base « GPIO seule » dans l'onglet STM32 · CMSIS-Driver** : case « Base GPIO seule (1 broche, HAL) » qui génère un projet minimal, sans driver CMSIS ni réglage `RTE_Device.h`. Le `main.c` configure une sortie TOR en HAL (`HAL_GPIO_Init` / `HAL_GPIO_TogglePin`) et la fait clignoter — PI1/LD1 sur F7, PD12 sur F4, broche paramétrable par `GPIO_PORT`/`GPIO_PIN`/`GPIO_CLOCK()`.
- **Trois variantes de noyau** pour cette base : super-boucle (`HAL_Delay`), CMSIS-RTOS2 (`osDelay`) et FreeRTOS natif (`vTaskDelay`). En FreeRTOS, le temps système HAL reste sur TIM6, donc `HAL_Init()` ne touche pas au SysTick du noyau.
- La HAL GPIO (Common/Cortex/RCC/PWR/GPIO) et le `stm32f<..>xx_hal_conf.h` étant déjà fournis à tout projet CMSIS-Driver, l'option s'appuie dessus : rien à cocher ni à configurer en plus.

## Nouveautés de la 4.0

- **FreeRTOS dans l'onglet STM32 · CMSIS-Driver** : option « Noyau temps réel » avec deux API au choix (CMSIS-RTOS2 ou FreeRTOS natif), pack `ARM::CMSIS-FreeRTOS@11.3.3`, base de temps HAL déportée sur TIM6, et hooks requis.
- **Une tâche de démonstration par périphérique coché** (UART, SPI, I2C, CAN, ADC) + battement de cœur, dans les trois modes (super-boucle, CMSIS-RTOS2, FreeRTOS natif). Code de tâche commun aux deux API via `DELAY_MS`.
- **`FreeRTOSConfig.h` natif corrigé automatiquement** après `update-rte` : priorités NVIC (0 → `(15<<4)`/`(5<<4)`), routage des handlers SVC/PendSV/SysTick, tas (4096 → 12288) et horloge (`configCPU_CLOCK_HZ` → fréquence réelle). Sans ces corrections, le template générique du pack ne démarre pas.
- **`SystemClock_Config()` généré** dans `main.c` (216 MHz sur F7, 168 MHz sur F4) au lieu de rester sur HSI 16 MHz.
- **Périphériques CMSIS-Driver F7 réalignés sur le connecteur Arduino** de la STM32F746G-DISCO (UM1907) : USART6 (D0/D1), I2C1 (D14/D15), SPI2 (D11-D13), ADC A0 — au lieu de I2C3/PH7-PH8.

## Les six onglets

| Onglet | Ce qui est créé | Compilation et débogage dans VS Code |
|---|---|---|
| **Projet C (Mac)** | `main.c`, `Makefile` (clang), `.vscode/` (IntelliSense, tâche de build, lldb) | ⇧⌘B pour compiler, F5 pour déboguer (extension C/C++ de Microsoft) |
| **STM32 · CMSIS-Toolbox** | `*.csolution.yml`, `*.cproject.yml`, `main.c` (test LED), `syscalls.c`, correctif du script de lien ; `update-rte` lancé à la création | Extension **Arm CMSIS Solution** : Build, Load & Run, Debug via ST-Link@pyOCD |
| **STM32 · CMSIS-Driver** (F4, F7) | Même base que CMSIS-Toolbox, plus les composants **Keil::CMSIS Driver** (USART, SPI, I2C, CAN) et **STM32Cube HAL** cochés ; `RTE_Device.h` réglé automatiquement ; `main.c` de démonstration limité aux périphériques cochés | Comme CMSIS-Toolbox ; `printf` sur l'UART à 115200 bauds |
| **STM32 · LVGL** (F746G-DISCO) | Application graphique **LVGL 9 sous FreeRTOS** : `main.c` (tâches), `ui.c` (interface), `lv_port.c` (écran et tactile), `board.c` (200 MHz, SDRAM, LTDC, FT5336) ; packs CMSIS-FreeRTOS et LVGL installés par cpackget s'ils manquent | Comme CMSIS-Toolbox ; écran tactile 480 x 272 prêt à l'emploi |
| **ESP32 · PlatformIO** (ESP32, S3, C3, C6) | Projet **ESP-IDF 6.1** pour PlatformIO : `platformio.ini`, `src/main.c`, `src/led.c` (LED simple ou RGB WS2812), et au choix `src/wifi_app.c` (Wi-Fi + page web) et `src/ble_app.c` (Bluetooth LE NimBLE). Ou projet simple **Arduino 3** : `platformio.ini` et `src/main.cpp` (`setup()`/`loop()`) | Extension **PlatformIO IDE** : ✓ Build, → Upload, 🔌 moniteur série |
| **Projets existants** | Liste les projets du dossier avec leur type | « Ouvrir dans VS Code » pour tous ; « Préparer » (update-rte + script de lien) pour les projets CMSIS-Toolbox, CMSIS-Driver et LVGL (plus packs manquants et réglages FreeRTOS/LVGL pour ces derniers) |

Le nom de projet doit commencer par une lettre et ne contenir que lettres, chiffres, `_` et `-` (il sert de nom de dossier, de fichiers YAML et de `target-type`).

La fenêtre est redimensionnable (taille minimale : celle de l'onglet affiché) ; sa taille et sa position sont mémorisées. L'espace gagné en hauteur agrandit le journal de création et la liste des projets existants.

L'option **Fermer le lanceur après l'ouverture de VS Code** (cochée par défaut) reprend le comportement de l'ancien CProjectLauncher.

## Cartes STM32

| Carte | Puce | DFP (CMSIS-Toolbox) | LED du test |
|---|---|---|---|
| STM32F4DISCOVERY | STM32F407VG | `Keil::STM32F4xx_DFP@2.17.1` | PD12, PD13, PD14, PD15 |
| STM32F746G-DISCO | STM32F746NG | `Keil::STM32F7xx_DFP@2.16.0` | PI1 |
| STM32H7B3I-EVAL | STM32H7B3LIH6Q | `Keil::STM32H7xx_DFP@2.5.0` | PG13 (active à l'état bas) |

## Onglet STM32 · CMSIS-Driver (3.7, broches F4 revues en 3.8)

Automatise les étapes 2 et 3 de la notice « STM32F4DISCOVERY avec CMSIS-Driver » et l'étend à la F746G-DISCO. Une case par périphérique :

**STM32F4DISCOVERY**

| Case | Broches | Démo |
|---|---|---|
| USART2 | PA2 = TX, PA3 = RX | console `printf` (adaptateur USB-série), touches `i` et `s` |
| USART3 | PD8 = TX, PD9 = RX | console si USART2 décoché, sinon écho des caractères reçus |
| SPI1 | PA4 = NSS, PA5 = SCK, PA6 = MISO, PA7 = MOSI | maître 1 MHz mode 0, NSS matériel ; test en boucle (relier PA6–PA7) ; PE3 mis à 1 pour écarter l'accéléromètre de la carte |
| I2C1 | PB8 = SCL, PB7 = SDA | recherche des composants présents sur le bus (pull-up externes nécessaires) |
| CAN2 | PB12 = RX, PB13 = TX | 500 kbit/s, boucle interne |
| ADC · PA1 | ADC1_IN1 | mesure en mV, bargraphe des LED |
| ADC · PB0 | ADC1_IN8 | mesure en mV |

**STM32F746G-DISCO**

| Case | Broches | Démo |
|---|---|---|
| USART1 | PA9 = TX, PB7 = RX | console `printf` sur le port série du ST-LINK (USB) |
| I2C3 | PH7 = SCL, PH8 = SDA | recherche sur le bus + identifiant du FT5336 (0x51) |
| CAN1 | PB8 = RX, PB9 = TX (D15/D14) | 500 kbit/s, boucle interne |
| ADC · PA0 | ADC1_IN0 (A0) | mesure en mV, LED en mode seuil |

Les mesures ADC ajoutent toujours VDDA (VREFINT) et la température interne.

LED, bouton bleu et temps système (SysTick 1 ms) passent toujours par la HAL ST. Horloge : HSI 16 MHz.

À la création, le lanceur :
1. écrit le `cproject.yml` avec les composants nécessaires (préfixe `Keil::` pour les drivers) ;
2. lance `csolution update-rte` et le correctif du script de lien ;
3. règle `RTE/Device/<puce>/RTE_Device.h` comme le ferait l'assistant de configuration : active chaque périphérique coché, choisit ses broches d'après les annotations du fichier (`// <o> SPI1_SCK Pin <0=>PA5 <1=>PB3` règle le `#define` qui suit, même s'il s'appelle `RTE_SPI1_SCL_PORT_ID` ; NSS du SPI par port et numéro de bit) et désactive son DMA ; le fichier garde son encodage et ses fins de ligne ;
4. lance `csolution list dependencies` et affiche ce qui manquerait.

Le journal de création montre chaque réglage. Si une broche n'est pas trouvée (version de pack différente), le lanceur le signale : règle-la dans VS Code avec l'assistant de configuration de `RTE_Device.h`.

Le `main.c` est assemblé à partir d'un modèle unique : seuls les blocs des périphériques cochés sont gardés. Les 144 combinaisons (F4 : 7 cases, F7 : 4 cases) compilent et se lient sans avertissement avec `-Wall -Wextra -Wconversion -Wshadow -Werror` (HAL ST, en-têtes CMSIS-Driver ; les drivers Keil eux-mêmes ne sont disponibles que dans le pack installé sur ton Mac).

La STM32H7B3I-EVAL n'est pas proposée : dans le DFP H7 2.x, les drivers CMSIS passent par CubeMX (pas de framework Classic ni de `RTE_Device.h`).

## Onglet STM32 · LVGL (3.9)

Crée une application graphique pour la **STM32F746G-DISCO** (seule des trois cartes à avoir un écran) : LVGL 9 sous FreeRTOS, sans CubeMX.

| Pack | Rôle |
|---|---|
| `Keil::STM32F7xx_DFP@2.16.0` | démarrage, HAL ST (horloges, GPIO), comme les autres onglets |
| `ARM::CMSIS-FreeRTOS@11.3.0` | FreeRTOS 11, API CMSIS-RTOS2 (`osThreadNew`…) et API native |
| `LVGL::lvgl@9.6.0` | LVGL 9, couche OS FreeRTOS native |

Options :

| Option | Effet |
|---|---|
| Écran d'exemple / Démo LVGL « widgets » / EEZ Studio | `ui.c` construit un écran de départ (interrupteur de LD1, compteur, jauge, ligne d'état mise à jour par une tâche), ou lance `lv_demo_widgets()` (environ 550 Ko de flash), ou l'interface est **dessinée dans EEZ Studio** (voir plus bas) |
| Console | `printf` sur USART1 (PA9/PB7) → port série du ST-LINK, 115200 bauds |
| Performances | images/s et charge processeur affichées par LVGL (charge mesurée par le crochet Idle de FreeRTOS et le compteur de cycles DWT) |

Ce que fait le programme généré :

- horloge 200 MHz (HSE 25 MHz + PLL), caches activés ; la SDRAM (8 Mo) est déclarée dans le MPU en mémoire normale write-through ;
- écran LTDC en **double tampon** dans la SDRAM : LVGL dessine en mode direct dans l'image cachée, le LTDC bascule au retour de trame (pas de déchirure, pas de copie DMA2D) ;
- dalle tactile FT5336 lue sur I2C3 ;
- tâches `gui` (LVGL), `app` (exemple de tâche métier qui met l'écran à jour sous `lv_lock()`) et tâche de dessin de LVGL ; tas LVGL de 1 Mo en SDRAM, 6 Mo de SDRAM libres pour l'application.

SDRAM, LTDC, I2C et USART sont pilotés par leurs registres (`board.c`, valeurs du BSP ST) : seuls les composants HAL déjà utilisés par l'onglet CMSIS-Driver (Common, Cortex, RCC, PWR, GPIO, DMA) sont nécessaires.

À la création, le lanceur :
1. écrit la solution (packs épinglés), le `cproject.yml` et les sources ;
2. installe avec `cpackget add` les packs absents du cache (`csolution list packs -m`), en mettant à jour l'index des packs si une version est inconnue ;
3. lance `csolution update-rte` et le correctif du script de lien ;
4. règle les fichiers de configuration copiés par les packs : `configTOTAL_HEAP_SIZE` (32 Ko) dans `RTE/RTOS/FreeRTOSConfig.h` ; `LV_MEM_SIZE` (1 Mo), `LV_MEM_ADR` (SDRAM) et `LV_DRAW_THREAD_PRIO` dans `RTE/LVGL/lv_conf_cmsis.h` ; `__STACK_SIZE` (2 Ko) dans `regions_STM32F746NGHx.h` ; plus le moniteur de performances si l'option est cochée ;
5. lance `csolution list dependencies` et affiche ce qui manquerait.

**Préparer** (onglet *Projets existants*) refait les étapes 2 à 5 ; un réglage n'est rétabli que si le fichier a encore la valeur d'origine du pack, jamais par-dessus une valeur modifiée à la main.

La couche OS **FreeRTOS** de LVGL est utilisée, et non sa variante CMSIS-RTOS2 : celle-ci demande des mutex « robustes » et `osThreadDetach()`, que CMSIS-FreeRTOS ne fournit pas (le verrou de LVGL serait inopérant).

Les 12 combinaisons d'options (console, performances × écran d'exemple, démo, EEZ Studio) compilent et se lient sans avertissement avec `-Wall -Wextra -Wconversion -Wshadow -Werror` (HAL ST F7, CMSIS 6, CMSIS-FreeRTOS 11.3.0, LVGL 9.6.0), à `-Og` (et à `-O2` pour celles essayées), et tiennent dans 64 Ko de RAM interne. Le programme a été exécuté dans l'émulateur Renode (modèle STM32F746G-DISCO) : démarrage à 200 MHz, affichage, tactile (interrupteur et bouton), bouton bleu et console.

Les polices intégrées à LVGL ne contiennent que l'ASCII : pas d'accents dans les textes affichés (voir le README du projet).

### Option EEZ Studio (3.9)

[EEZ Studio](https://www.envox.eu/studio/) (gratuit, open source) dessine l'interface et génère le code LVGL. Avec cette option, le lanceur crée en plus :

- `<projet>.eez-project`, réglé pour la carte : LVGL 9.5 (la plus récente que connaît EEZ Studio 0.29 ; le projet utilise la 9.6, qui accepte ce code), écran 480 x 272 en 16 bits, code généré dans `eez/` avec `#include <lvgl.h>`, images et polices dans `eez/images` et `eez/fonts`. Il part du modèle « LVGL 9 » de l'assistant d'EEZ Studio (dépôt eez-project-templates, MIT). L'écran *Main* contient un titre, un bouton « LED LD1 » relié à l'action native `toggle_led`, et un texte d'aide ;
- `eez/` avec des fichiers provisoires qui reproduisent cet écran : le projet compile et tourne avant le premier Build d'EEZ Studio, qui les remplace ;
- `ui_actions.c`, où s'écrivent les actions (`action_toggle_led()` allume la LED) ; il remplace `ui.c` ;
- dans `main.c`, la tâche gui appelle `ui_init()` puis `ui_tick()` après chaque `lv_timer_handler()`, sous `lv_lock()` ;
- dans `lv_conf_cmsis.h`, `LV_USE_PRIVATE_API = 1` (le code d'EEZ accède à des structures internes, par ex. la couleur du widget LED) et toutes les tailles de Montserrat (8 à 48), puisque EEZ Studio les propose : une police non utilisée est retirée à l'édition de liens.

Le bouton **Ouvrir dans EEZ Studio** apparaît après la création.

csolution n'accepte pas de jokers dans les listes de fichiers, et EEZ Studio écrit un fichier .c par image et par police : **après un Build EEZ qui ajoute une image ou une police, clique Préparer** (onglet *Projets existants*). Le groupe *UI (EEZ Studio)* du `cproject.yml`, entre les repères `# >>> EEZ Studio` et `# <<< EEZ Studio`, est alors réécrit avec tous les `.c` de `eez/`, `eez/images` et `eez/fonts`.

Vérifié : les 4 combinaisons avec EEZ Studio compilent sans avertissement. Le programme tourne dans Renode (écran de départ, bouton qui allume la LED). Du code au format exact d'EEZ Studio (image issue de son convertisseur LVGL 9, écran avec image, curseur et LED) compile contre LVGL 9.6. Je n'ai pas pu lancer EEZ Studio lui-même : le chargement du `.eez-project` et un vrai Build restent à confirmer sur ton Mac.

L'onglet **STM32 · Makefile** des versions précédentes a été retiré : il faisait double emploi avec l'onglet CMSIS-Toolbox. Les anciens projets Makefile restent listés dans **Projets existants** et s'ouvrent toujours dans VS Code.

## Onglet ESP32 · PlatformIO (3.10)

Projet ESP-IDF (framework `espidf`, pas Arduino) compilé par l'extension **PlatformIO IDE** de VS Code. Plateforme épinglée : `espressif32@8.0.0`, soit ESP-IDF 6.1 et GCC 15.2. Le lanceur ne télécharge rien : PlatformIO installe la plateforme, ESP-IDF et la chaîne de compilation au premier Build (environ 1,5 Go, plusieurs minutes).

| Carte (`board`) | Puce | Flash | LED proposée |
|---|---|---|---|
| ESP32 DevKit (`esp32dev`) | ESP32 | 4 Mo | LED simple, GPIO 2 (absente sur l'ESP32-DevKitC d'Espressif) |
| ESP32-S3-DevKitC-1 | ESP32-S3 | 8 Mo | RGB WS2812, GPIO 38 (48 sur la v1.0) |
| ESP32-C3-DevKitM-1 | ESP32-C3 | 4 Mo | RGB WS2812, GPIO 8 |
| ESP32-C6-DevKitC-1 | ESP32-C6 | 8 Mo | RGB WS2812, GPIO 8 |

Le type de LED et la broche se changent dans l'onglet ; ils reprennent les valeurs de la carte quand on change de carte. Options :

- **LED et console série** (toujours) : la LED clignote ; la console (115200 bauds) affiche chaque seconde le temps écoulé, l'état de la LED et la mémoire libre.
- **Wi-Fi** : nom et mot de passe du réseau (2,4 GHz) saisis dans l'onglet et écrits dans `src/wifi_config.h`, exclu de git (`.gitignore` ; modèle : `wifi_config.example.h`). Reconnexion automatique, puis page web `http://<IP>/` qui affiche l'état et commande la LED (`/led?mode=on|off|blink`).
- **Bluetooth LE** (NimBLE) : annonce sous le nom du projet. Une caractéristique LED (écriture de 0, 1 ou 2) et une caractéristique « temps de fonctionnement » notifiée chaque seconde. À essayer avec nRF Connect ou LightBlue.

Avec le Wi-Fi ou le Bluetooth, la table de partitions passe à une application de 1,5 Mo (`partitions_singleapp_large.csv`). Les réglages ESP-IDF de départ sont dans `sdkconfig.defaults`.

Vérifié : 10 projets générés (les 4 puces ; LED seule, Wi-Fi seul, BLE seul, Wi-Fi + BLE ; LED simple et WS2812) compilent sans avertissement avec ESP-IDF 6.1 et GCC 15.2, les versions qu'installe `espressif32@8.0.0`. Dans l'émulateur QEMU d'Espressif (ESP32 et ESP32-C3), le programme démarre et la console affiche bien une ligne par seconde. Non vérifié : PlatformIO lui-même (son registre de paquets était inaccessible depuis mon environnement de test), et le Wi-Fi et le Bluetooth en vrai, que QEMU n'émule pas. Taille avec Wi-Fi + BLE : de 1,0 Mo (ESP32, S3) à 1,3 Mo (C6, 11 % de marge dans la partition de 1,5 Mo). Si un gros ajout ne tient plus, passe à une table à 2 partitions de 3 Mo sur les cartes de 8 Mo (`board_build.partitions` dans `platformio.ini`).

### Option Arduino 3 (3.11)

Le choix **Framework** de l'onglet propose **ESP-IDF 6.1** (par défaut, tout ce qui précède) ou **Arduino 3**. En Arduino, le projet est volontairement simple :

| Fichier | Contenu |
|---|---|
| `platformio.ini` | `framework = arduino`, carte choisie, moniteur à 115200 bauds avec décodeur de plantage, exemple de `lib_deps` en commentaire |
| `src/main.cpp` | `setup()` et `loop()` : LED qui clignote à 1 Hz (`digitalWrite`, ou `rgbLedWrite()` pour une WS2812), une ligne de console par seconde (temps, LED, mémoire libre). Cadencé par `millis()`, sans `delay()` |
| `include/`, `lib/` | dossiers habituels de PlatformIO, avec un README |

Les cartes, le type de LED et la broche sont les mêmes qu'en ESP-IDF. Les options Wi-Fi et Bluetooth LE sont masquées : en Arduino, `WiFi.h`, `WebServer.h` ou `BLEDevice.h` s'incluent directement dans `main.cpp`.

La plateforme officielle `espressif32` de PlatformIO s'est arrêtée au cœur Arduino 2.x. Le cœur 3.x passe par la plateforme communautaire **pioarduino**, épinglée par son URL : `55.03.39`, soit Arduino 3.3.9 sur ESP-IDF 5.5.4. L'extension PlatformIO IDE habituelle suffit ; au premier Build, elle télécharge la plateforme, le cœur et la chaîne de compilation (environ 1 Go).

Vérifié : les 8 projets possibles (les 4 cartes, LED simple et WS2812) compilent sans avertissement (`-Wall -Wextra -Werror` sur `src/`) avec la plateforme pioarduino 55.03.39. Taille : de 0,28 Mo (C6) à 0,33 Mo (S3). Non vérifié : le téléversement et l'exécution sur une vraie carte.

Dans **Projets existants**, un projet dont le `platformio.ini` contient `framework = arduino` apparaît comme « ESP32 · Arduino ».

## Dossier des projets et VS Code

- Dossier par défaut : `~/Projets`, créé au premier lancement. Le dossier choisi est mémorisé.
- Si VS Code n'est pas déjà ouvert, il est lancé avec `--disable-workspace-trust` : pas de question de confiance pendant cette session. S'il est déjà ouvert, le dossier lui est simplement transmis (les options de lancement ne peuvent plus l'être) : déclare `~/Projets` comme dossier de confiance une fois pour toutes (palette de commandes > **Workspaces: Manage Workspace Trust** > **Add Folder**).

## Prérequis

- macOS 12 Monterey ou plus récent, Mac Intel ou Apple Silicon (macOS 27 Golden Gate : Apple Silicon uniquement).
- Command Line Tools : `xcode-select --install` (swiftc pour compiler le lanceur, clang/make pour les projets C).
- VS Code, avec selon l'onglet : extension **C/C++** (Microsoft), **Arm Keil Studio Pack** ou **PlatformIO IDE**.
- Onglets STM32 : CMSIS-Toolbox 2.9 ou plus récent (`csolution`, `cbuild`) et `arm-none-eabi-gcc`.
- Onglet ESP32 · PlatformIO : extension **PlatformIO IDE** de VS Code (rien d'autre : elle installe ESP-IDF et les compilateurs) et un câble USB de données.
- Onglet STM32 · LVGL : `cpackget` (fourni avec CMSIS-Toolbox) et une connexion Internet à la première création, pour télécharger les packs CMSIS-FreeRTOS et LVGL.

## Où le lanceur cherche les outils

`csolution`, `cbuild`, `cpackget` et `arm-none-eabi-gcc` sont cherchés dans le PATH de ton shell (zsh, avec `~/.zprofile` et `~/.zshrc`), puis dans :

- `~/.vcpkg/artifacts/…/bin` : outils installés par l'extension Arm de VS Code (Keil Studio Pack), qui ne sont normalement visibles que dans VS Code ;
- `/opt/homebrew/bin`, `/usr/local/bin`, `/opt/local/bin` (MacPorts) ;
- les dossiers `cmsis-toolbox-*`, `arm-gnu-toolchain-*` ou `gcc-arm-none-eabi-*` de ton dossier personnel, `~/Applications`, `/Applications` et `/opt`.

Le chemin de `csolution` utilisé est indiqué en première ligne du journal de préparation.

## Compiler le lanceur

```bash
./build.sh               # app pour l'architecture de ce Mac
./build.sh --universal   # app Apple Silicon + Intel, à copier sur un Mac Intel
```

Le résultat est `CProjectLauncher.app`. Compilé sur ton Mac, il s'ouvre par double-clic. Si macOS le bloque : sur macOS 15 et plus, Réglages Système > Confidentialité et sécurité > « Ouvrir quand même » ; sur macOS 12 à 14, clic droit > Ouvrir.

Le plus sûr reste de compiler sur chaque Mac. `--universal` dépend du SDK : si celui de Golden Gate ne produit plus de binaire Intel ou ne vise plus macOS 12, le script le signale ; compile alors directement sur le Mac Monterey.

## Carte qui refuse la connexion (Load & Run ou Debug)

Messages typiques de pyOCD : « Not a genuine ST Device! », « No cores were discovered! », « AP wait », « Memory transfer fault ». La sonde atteint la puce mais le programme présent en flash l'en empêche (ancien programme sans table des vecteurs, démo d'usine…).

**Cause principale, corrigée en 3.9** : un STM32 dont le cœur dort (`__WFI()`, comme le test LED de l'onglet CMSIS-Toolbox entre deux ticks) ne répond plus à la sonde, sauf si le registre `DBGMCU_CR` l'y autorise. Les programmes générés écrivent désormais ce registre au démarrage (`DBGMCU->CR |= DBGMCU_CR_DBG_SLEEP | DBGMCU_CR_DBG_STOP | DBGMCU_CR_DBG_STANDBY;`, première ligne de `main()` du test LED, début de `board_init()` du projet LVGL). Pour un projet créé avant, ajoute cette ligne au début de `main()`.

La connexion « sous reset » (`connect: under-reset`) n'est **pas** une solution avec pyOCD sur STM32F7 : avec une cible décrite par le pack, pyOCD fait sa découverte pendant le reset et échoue (« Memory transfer fault (read) @ 0xe000ed78 », « register xpsr not available »). Une version intermédiaire de la 3.9 l'ajoutait ; **Préparer** retire cette ligne.

Une carte qui contient déjà un programme qui dort sans ce réglage doit être effacée une fois. Remède avec **STM32CubeProgrammer** (gratuit sur st.com) :

1. Fermer VS Code, lancer `pkill -f pyocd`, débrancher puis rebrancher la carte.
2. Dans CubeProgrammer, panneau **ST-LINK** : Mode `Under reset`, Reset mode `Hardware reset`, Frequency la plus basse.
3. **Connect** (si échec : maintenir le bouton RESET de la carte, cliquer Connect, relâcher une demi-seconde après).
4. **Full chip erase** (icône gomme).
5. **Disconnect**.
6. **Firmware upgrade** (mise à jour de la sonde ST-Link, uniquement une fois déconnecté).
7. Dans VS Code : Load & Run.

Autres messages :
- « Access denied (insufficient permissions) » : la sonde est déjà utilisée (session de débogage restée ouverte, autre pyOCD, OpenOCD, CubeProgrammer). Arrêter la session, `pkill -f pyocd`, rebrancher la carte.
- STM32F4DISCOVERY : les deux cavaliers **CN3** doivent être en place.
- pyOCD en ligne de commande avec la F7 ou la H7 : ajouter le pack, par ex. `-t stm32f746nghx --pack ~/.cache/arm/packs/.Download/Keil.STM32F7xx_DFP.2.16.0.pack`.

## Correction 3.2 : la carte ne démarrait pas (onglet CMSIS-Toolbox)

Le fichier de démarrage ST range la table des vecteurs dans la section `.isr_vector`, mais le script de lien CMSIS du pack ne garde que `.vectors`. La table était supprimée au link : rien à 0x08000000, aucune LED, alors que le flash réussissait. `patch-linker-script.sh` ajoute désormais `KEEP(*(.isr_vector))`. **Préparer** met aussi à jour ce script dans les projets créés avec une version précédente, puis l'applique.

## Corrections apportées à l'ancien CProjectLauncher

- **Script de lien du mode Makefile** : il manquait `__bss_start__`, `__bss_end__` et `end`, exigés par la bibliothèque C et `_sbrk` ; l'édition de liens échouait. Le nouveau script ajoute aussi les tableaux d'initialisation et une réserve vérifiée de tas et de pile.
- **F746** : compilée avec le FPU simple précision (`fpv5-sp-d16`) qu'elle possède réellement, au lieu de `fpv5-d16` (double précision, absent sur F746).
- **Cortex-M7** : téléchargement de `cachel1_armv7.h`, inclus par `core_cm7.h`.
- **main.c STM32** : ne rappelle plus `SystemInit()`, déjà appelé par le fichier de démarrage ST ; remplacé par le test des LED de la carte.
- **VS Code déjà ouvert** : le dossier est maintenant bien ouvert (`open -a … --args` ignorait les arguments).
- **Apple Silicon** : IntelliSense `macos-clang-arm64` pour les projets C, et chemin réel de `arm-none-eabi-gcc` (Homebrew l'installe dans `/opt/homebrew/bin`, pas `/usr/local/bin`).
- **Validation du nom de projet** dans tous les onglets.

## Icône (3.6)

`Resources/AppIcon.icns` (généré depuis `AppIcon.svg`, source modifiable) est copié dans l'application par `build.sh`. Une puce marquée « STM32 » portant un « C », et la LED verte du programme de test. Si le Finder ou le Dock affiche encore l'ancienne icône après recompilation : `touch CProjectLauncher.app && killall Dock`.
