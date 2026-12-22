import Foundation

/// Fichiers d'un projet « ESP32 · PlatformIO » en Arduino 3 (framework arduino,
/// plateforme pioarduino) : un seul src/main.cpp avec setup() et loop().
enum ESP32ArduinoTemplates {

    static func files(projectName: String, options: ESP32Options) -> [(String, String)] {
        [
            ("platformio.ini", platformioIni(projectName: projectName, options: options)),
            ("src/main.cpp", mainCpp(projectName: projectName, options: options)),
            ("include/README", includeReadme),
            ("lib/README", libReadme),
            (".gitignore", ESP32Templates.gitignore(options: options)),
            (".vscode/extensions.json", ESP32Templates.extensionsJSON),
            ("README.md", readme(projectName: projectName, options: options))
        ]
    }

    // MARK: - platformio.ini

    static func platformioIni(projectName: String, options: ESP32Options) -> String {
        var s = """
        ; \(projectName) — \(options.board.name) (\(options.board.chipName)), Arduino 3 sous PlatformIO.
        ; Généré par CProjectLauncher (onglet ESP32 · PlatformIO).
        ; Documentation : https://docs.platformio.org/page/projectconf.html

        [platformio]
        default_envs = \(options.board.id)

        [env:\(options.board.id)]
        ; Le cœur Arduino 3.x n'est pas dans la plateforme officielle « espressif32 »
        ; (arrêtée à Arduino 2.x) : plateforme communautaire pioarduino, version
        ; épinglée \(ESP32Catalog.arduinoPlatformVersion) = Arduino \(ESP32Catalog.arduinoCoreVersion), ESP-IDF \(ESP32Catalog.arduinoIDFVersion).
        ; Autres versions : https://github.com/pioarduino/platform-espressif32/releases
        platform = \(ESP32Catalog.arduinoPlatform)
        framework = arduino
        board = \(options.board.id)

        ; Moniteur série (icône « prise » de la barre PlatformIO)
        monitor_speed = 115200
        ; Décode les adresses d'un plantage (« Guru Meditation ») en noms de fonctions
        monitor_filters = esp32_exception_decoder

        ; Bibliothèques du registre PlatformIO, téléchargées au Build. Exemple :
        ; lib_deps =
        ;     bblanchon/ArduinoJson @ ^7

        """
        if options.board.id == "esp32dev" {
            s += """

            ; Si le téléversement échoue (« Failed to connect »), maintiens le
            ; bouton BOOT de la carte pendant « Connecting... ».

            """
        }
        return s
    }

    // MARK: - src/main.cpp

    static func mainCpp(projectName: String, options: ESP32Options) -> String {
        let subs = ESP32Templates.substitutions(projectName: projectName, options: options)
        return CMSISDriverTemplates.render(mainTemplate, tags: options.tags, substitutions: subs) + "\n"
    }

    static let mainTemplate = #"""
/*
 * {{PROJECT}} — {{BOARD_NAME}} ({{CHIP_NAME}}), Arduino 3 sous PlatformIO.
 * Généré par CProjectLauncher (onglet ESP32 · PlatformIO).
 *
 * setup() s'exécute une fois au démarrage, puis loop() en boucle :
 *   - la LED clignote à 1 Hz ;
 *   - la console série (115200 bauds, « Monitor » de PlatformIO) affiche
 *     chaque seconde le temps écoulé, l'état de la LED et la mémoire libre.
 *
 * loop() ne bloque jamais (pas de delay()) : les deux actions sont cadencées
 * par millis(), ce qui laisse la place pour en ajouter d'autres.
 */
#include <Arduino.h>

//@STRIP
// LED RGB adressable (WS2812) sur GPIO {{LED_GPIO}} : rgbLedWrite() du cœur
// Arduino 3 la pilote par le périphérique RMT.
static const uint8_t LED_PIN = {{LED_GPIO}};
static const uint8_t LED_BRIGHTNESS = 32;      // 0 à 255 (255 éblouit)
//@!STRIP
// LED simple sur GPIO {{LED_GPIO}}, allumée au niveau haut (mets LED_ACTIVE_LOW
// à true si ta carte l'allume au niveau bas).
static const uint8_t LED_PIN = {{LED_GPIO}};
static const bool LED_ACTIVE_LOW = false;
//@END

static const unsigned long BLINK_MS = 500;     // demi-période : 1 Hz
static const unsigned long REPORT_MS = 1000;   // une ligne de console par seconde

static bool ledOn = false;
static unsigned long lastBlink = 0;
static unsigned long lastReport = 0;

static void ledWrite(bool on) {
    ledOn = on;
//@STRIP
    const uint8_t level = on ? LED_BRIGHTNESS : 0;
    rgbLedWrite(LED_PIN, level, level, level);  // rouge, vert, bleu : blanc
//@!STRIP
    digitalWrite(LED_PIN, (on != LED_ACTIVE_LOW) ? HIGH : LOW);
//@END
}

void setup() {
    Serial.begin(115200);
//@!STRIP
    pinMode(LED_PIN, OUTPUT);
//@END
    ledWrite(false);

    Serial.printf("\n{{PROJECT}} - %s rev %u, %u coeur(s), %lu MHz, flash %lu Mo\n",
                  ESP.getChipModel(), (unsigned)ESP.getChipRevision(), (unsigned)ESP.getChipCores(),
                  (unsigned long)ESP.getCpuFreqMHz(),
                  (unsigned long)(ESP.getFlashChipSize() / (1024 * 1024)));
    Serial.printf("Arduino %d.%d.%d, ESP-IDF %s\n",
                  ESP_ARDUINO_VERSION_MAJOR, ESP_ARDUINO_VERSION_MINOR, ESP_ARDUINO_VERSION_PATCH,
                  ESP.getSdkVersion());
}

void loop() {
    const unsigned long now = millis();

    if (now - lastBlink >= BLINK_MS) {
        lastBlink += BLINK_MS;
        ledWrite(!ledOn);
    }

    if (now - lastReport >= REPORT_MS) {
        lastReport += REPORT_MS;
        Serial.printf("[%lu s] LED %s, memoire libre : %lu octets\n",
                      now / 1000, ledOn ? "allumee" : "eteinte",
                      (unsigned long)ESP.getFreeHeap());
    }
}
"""#

    // MARK: - Dossiers include/ et lib/

    static let includeReadme = """
    En-têtes du projet (.h), visibles depuis src/ :  #include "mon_module.h"

    """

    static let libReadme = """
    Bibliothèques privées du projet, une par sous-dossier :

        lib/MaLib/src/MaLib.h
        lib/MaLib/src/MaLib.cpp

    PlatformIO les compile et les lie dès qu'un fichier de src/ inclut leur en-tête.
    Pour une bibliothèque publiée, préfère « lib_deps » dans platformio.ini.

    """

    // MARK: - README

    static func readme(projectName: String, options: ESP32Options) -> String {
        let board = options.board
        let led = options.ledKind == .ws2812
            ? "LED RGB WS2812 sur GPIO \(options.ledGPIO) (`rgbLedWrite()`, périphérique RMT)"
            : "LED simple sur GPIO \(options.ledGPIO) (allumée au niveau haut)"
        return """
        # \(projectName)

        Projet **Arduino \(ESP32Catalog.arduinoCoreVersion)** pour **\(board.name)** (\(board.chipName)), compilé par
        PlatformIO avec la plateforme pioarduino `\(ESP32Catalog.arduinoPlatformVersion)` (ESP-IDF \(ESP32Catalog.arduinoIDFVersion) en dessous),
        généré par CProjectLauncher.

        ## Contenu

        - \(led) : clignote à 1 Hz. \(board.ledNote)
        - Console série à 115200 bauds : chaque seconde, temps écoulé, état de la LED
          et mémoire libre.

        Tout est dans `src/main.cpp` : `setup()` une fois, puis `loop()` en boucle,
        cadencée par `millis()` (pas de `delay()`).

        ## Prérequis

        - VS Code et l'extension **PlatformIO IDE** (proposée à l'ouverture du dossier).
        - Au premier « Build », PlatformIO télécharge la plateforme pioarduino, le cœur
          Arduino et la chaîne de compilation (environ 1 Go, plusieurs minutes) : c'est normal.

        ## Utilisation

        Barre d'état de VS Code (en bas), boutons PlatformIO :

        | Bouton | Action | Ligne de commande |
        | --- | --- | --- |
        | ✓ | Compiler | `pio run` |
        | → | Compiler et téléverser par USB | `pio run -t upload` |
        | 🔌 | Moniteur série (Ctrl+C pour quitter) | `pio device monitor` |
        | 🗑 | Nettoyer | `pio run -t clean` |

        ## Fichiers

        | Fichier | Rôle |
        | --- | --- |
        | `platformio.ini` | carte, plateforme, vitesse du moniteur, bibliothèques (`lib_deps`) |
        | `src/main.cpp` | `setup()` et `loop()` |
        | `include/` | en-têtes du projet |
        | `lib/` | bibliothèques privées du projet |

        ## Aller plus loin

        - Bibliothèques : `lib_deps = …` dans `platformio.ini` (recherche : `pio pkg search`).
          Les bibliothèques du cœur (`WiFi.h`, `WebServer.h`, `BLEDevice.h`, `Preferences.h`…)
          s'incluent directement, sans `lib_deps`.
        - Broche de la LED : `LED_PIN` dans `src/main.cpp`.
        - Autre carte : `board = …` dans `platformio.ini` (liste : `pio boards espressif32`).
        - Version du cœur : change l'URL `platform = …` (liste des versions dans le commentaire).
        - Sur une carte à deux ports USB (S3, C6), branche le port « UART » (ou « COM ») :
          c'est lui qui porte `Serial`.

        """
    }
}
