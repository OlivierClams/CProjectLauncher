import Foundation

/// Fichiers d'un projet « ESP32 · PlatformIO » (framework ESP-IDF).
enum ESP32Templates {

    // MARK: - Substitutions

    /// Chaîne C : échappe \ et " (et retire les retours à la ligne).
    static func cString(_ s: String) -> String {
        var out = ""
        for ch in s {
            switch ch {
            case "\\": out += "\\\\"
            case "\"": out += "\\\""
            case "\n", "\r": continue
            default: out.append(ch)
            }
        }
        return out
    }

    /// Nom annoncé en Bluetooth LE : 26 caractères au plus (tient dans
    /// l'annonce de 31 octets avec les indicateurs).
    static func bleName(projectName: String) -> String {
        String(projectName.prefix(26))
    }

    /// Nom d'hôte DHCP : minuscules, lettres, chiffres et tirets, 32 caractères au plus.
    static func hostname(projectName: String) -> String {
        let mapped = projectName.lowercased().map { ch -> Character in
            (ch.isASCII && (ch.isLetter || ch.isNumber)) ? ch : "-"
        }
        var name = String(String(mapped).prefix(32))
        while name.hasPrefix("-") { name.removeFirst() }
        while name.hasSuffix("-") { name.removeLast() }
        return name.isEmpty ? "esp32" : name
    }

    static func featuresNote(_ options: ESP32Options, bleName: String) -> String {
        var note = ""
        if options.wifi {
            note += "\n *   - le Wi-Fi se connecte au réseau de wifi_config.h et sert une page\n"
                + " *     web (http://<adresse IP>/) qui affiche l'état et commande la LED"
        }
        if options.ble {
            note += "\n *   - le Bluetooth LE s'annonce sous le nom « \(bleName) » :\n"
                + " *     une caractéristique commande la LED (ble_app.c)"
        }
        return note
    }

    static func substitutions(projectName: String, options: ESP32Options) -> [String: String] {
        [
            "PROJECT": projectName,
            "BOARD_NAME": options.board.name,
            "CHIP_NAME": options.board.chipName,
            "LED_GPIO": String(options.ledGPIO),
            "WIFI_SSID": cString(options.wifiSSID),
            "WIFI_PASSWORD": cString(options.wifiPassword),
            "BLE_NAME": cString(bleName(projectName: projectName)),
            "HOSTNAME": hostname(projectName: projectName),
            "FEATURES_NOTE": featuresNote(options, bleName: bleName(projectName: projectName))
        ]
    }

    // MARK: - Sources

    /// Fichiers de src/ (chemin relatif, contenu).
    static func sources(projectName: String, options: ESP32Options) -> [(String, String)] {
        let subs = substitutions(projectName: projectName, options: options)
        let tags = options.tags
        func render(_ t: String) -> String {
            CMSISDriverTemplates.render(t, tags: tags, substitutions: subs) + "\n"
        }
        var files: [(String, String)] = [
            ("src/CMakeLists.txt", srcCMakeLists(options: options)),
            ("src/main.c", render(ESP32SourceTemplates.mainC)),
            ("src/led.h", render(ESP32SourceTemplates.ledH)),
            ("src/led.c", render(ESP32SourceTemplates.ledC))
        ]
        if options.wifi {
            files += [
                ("src/wifi_app.h", render(ESP32SourceTemplates.wifiAppH)),
                ("src/wifi_app.c", render(ESP32SourceTemplates.wifiAppC)),
                ("src/wifi_config.h", render(ESP32SourceTemplates.wifiConfigH)),
                ("src/wifi_config.example.h",
                 CMSISDriverTemplates.render(ESP32SourceTemplates.wifiConfigH, tags: tags,
                                           substitutions: subs.merging(["WIFI_SSID": "MonReseau",
                                                                        "WIFI_PASSWORD": "MonMotDePasse"]) { $1 })
                    .replacingOccurrences(of: "wifi_config.h — ", with: "wifi_config.example.h — modèle de wifi_config.h, ")
                 + "\n")
            ]
        }
        if options.ble {
            files += [
                ("src/ble_app.h", render(ESP32SourceTemplates.bleAppH)),
                ("src/ble_app.c", render(ESP32SourceTemplates.bleAppC))
            ]
        }
        return files
    }

    // MARK: - Fichiers de projet

    static func platformioIni(projectName: String, options: ESP32Options) -> String {
        var s = """
        ; \(projectName) — \(options.board.name) (\(options.board.chipName)), ESP-IDF sous PlatformIO.
        ; Généré par CProjectLauncher (onglet ESP32 · PlatformIO).
        ; Documentation : https://docs.platformio.org/page/projectconf.html

        [platformio]
        default_envs = \(options.board.id)

        [env:\(options.board.id)]
        ; Version épinglée de la plateforme : ESP-IDF \(ESP32Catalog.idfVersion), GCC 15.2.
        platform = \(ESP32Catalog.platform)
        framework = espidf
        board = \(options.board.id)

        ; Moniteur série (icône « prise » de la barre PlatformIO)
        monitor_speed = 115200
        ; Décode les adresses d'un plantage (« Guru Meditation ») en noms de fonctions
        monitor_filters = esp32_exception_decoder

        """
        if options.wifi || options.ble {
            s += """

            ; Une seule application de 1,5 Mo (au lieu de 1 Mo) : le Wi-Fi et le
            ; Bluetooth prennent de la place. Table fournie par ESP-IDF.
            board_build.partitions = partitions_singleapp_large.csv

            """
        }
        if options.board.id == "esp32dev" {
            s += """

            ; Si le téléversement échoue (« Failed to connect »), maintiens le
            ; bouton BOOT de la carte pendant « Connecting... ».

            """
        }
        return s
    }

    static func rootCMakeLists(projectName: String) -> String {
        """
        # Projet ESP-IDF utilisé par PlatformIO (framework = espidf).
        cmake_minimum_required(VERSION 3.16.0)
        include($ENV{IDF_PATH}/tools/cmake/project.cmake)
        project(\(projectName))

        """
    }

    /// Composants ESP-IDF dont dépend src/ (PlatformIO l'ajoute comme composant « src »).
    static func requirements(options: ESP32Options) -> [String] {
        var reqs = ["esp_driver_gpio", "esp_timer", "spi_flash"]
        if options.ledKind == .ws2812 { reqs.append("esp_driver_rmt") }
        if options.wifi || options.ble { reqs.append("nvs_flash") }
        if options.wifi { reqs += ["esp_wifi", "esp_netif", "esp_event", "esp_http_server"] }
        if options.ble { reqs.append("bt") }
        return reqs
    }

    static func srcCMakeLists(options: ESP32Options) -> String {
        """
        # Composant « src » : tous les .c du dossier sont compilés (après l'ajout
        # d'un fichier .c, fais « Clean » puis « Build » pour qu'il soit vu).
        # Nouvelle dépendance ESP-IDF (driver, protocole…) : ajoute son nom à PRIV_REQUIRES.
        file(GLOB SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/*.c)

        idf_component_register(
            SRCS ${SOURCES}
            INCLUDE_DIRS "."
            PRIV_REQUIRES \(requirements(options: options).joined(separator: " "))
        )

        """
    }

    static func sdkconfigDefaults(options: ESP32Options) -> String {
        var s = """
        # Réglages ESP-IDF de départ (menuconfig : « pio run -t menuconfig »).
        # Ils s'appliquent quand PlatformIO crée sdkconfig.\(options.board.id) :
        # après une modification ici, supprime ce fichier pour qu'il soit recréé.

        CONFIG_ESPTOOLPY_FLASHSIZE_\(options.board.flashMB)MB=y

        """
        if options.wifi || options.ble {
            s += """

            # Application de 1,5 Mo (voir board_build.partitions dans platformio.ini)
            CONFIG_PARTITION_TABLE_SINGLE_APP_LARGE=y

            """
        }
        if options.ble {
            s += """

            # Bluetooth LE avec la pile NimBLE (plus légère que Bluedroid)
            CONFIG_BT_ENABLED=y
            CONFIG_BT_NIMBLE_ENABLED=y
            CONFIG_BT_NIMBLE_50_FEATURE_SUPPORT=n

            """
            if options.board.chip == "esp32" {
                s += "CONFIG_BTDM_CTRL_MODE_BLE_ONLY=y\n"
            }
        }
        return s
    }

    static func gitignore(options: ESP32Options) -> String {
        var s = """
        # PlatformIO
        .pio/
        .vscode/c_cpp_properties.json
        .vscode/launch.json
        .vscode/ipch
        .DS_Store

        """
        if options.wifi {
            s += """

            # Mot de passe Wi-Fi (modèle : src/wifi_config.example.h)
            src/wifi_config.h

            """
        }
        return s
    }

    static let extensionsJSON = """
    {
        "recommendations": [
            "platformio.platformio-ide"
        ],
        "unwantedRecommendations": [
            "ms-vscode.cpptools-extension-pack"
        ]
    }

    """

    // MARK: - README

    static func readme(projectName: String, options: ESP32Options) -> String {
        let board = options.board
        let led = options.ledKind == .ws2812
            ? "LED RGB WS2812 sur GPIO \(options.ledGPIO) (pilotée par le périphérique RMT)"
            : "LED simple sur GPIO \(options.ledGPIO) (allumée au niveau haut)"
        var s = """
        # \(projectName)

        Projet ESP-IDF \(ESP32Catalog.idfVersion) pour **\(board.name)** (\(board.chipName)), compilé par
        PlatformIO (plateforme `\(ESP32Catalog.platform)`), généré par CProjectLauncher.

        ## Contenu

        - \(led) : clignote au démarrage. \(board.ledNote)
        - Console série à 115200 bauds : chaque seconde, temps écoulé, état de la LED
          et mémoire libre.

        """
        if options.wifi {
            s += """
            - **Wi-Fi** : connexion au réseau de `src/wifi_config.h` (2,4 GHz uniquement),
              reconnexion automatique, puis page web sur `http://<adresse IP>/` (adresse
              affichée dans la console) qui montre l'état et commande la LED :
              `http://<IP>/led?mode=on`, `off` ou `blink`. Nom d'hôte : `\(hostname(projectName: projectName))`.

            """
        }
        if options.ble {
            s += """
            - **Bluetooth LE** (NimBLE) : annonce sous le nom « \(bleName(projectName: projectName)) ».
              Service `6e400001-0000-4c3a-9f1a-c9b5d1e2a301` :
              - `6e400002-…` LED, lecture/écriture d'un octet : 0 éteinte, 1 allumée, 2 clignote ;
              - `6e400003-…` temps de fonctionnement en secondes (uint32), lecture/notification.

              Pour essayer : application **nRF Connect** ou **LightBlue** sur téléphone.

            """
        }
        s += """

        ## Prérequis

        - VS Code et l'extension **PlatformIO IDE** (proposée à l'ouverture du dossier).
        - Au premier « Build », PlatformIO télécharge la plateforme, ESP-IDF et la
          chaîne de compilation (environ 1,5 Go, plusieurs minutes) : c'est normal.

        ## Utilisation

        Barre d'état de VS Code (en bas), boutons PlatformIO :

        | Bouton | Action | Ligne de commande |
        | --- | --- | --- |
        | ✓ | Compiler | `pio run` |
        | → | Compiler et téléverser par USB | `pio run -t upload` |
        | 🔌 | Moniteur série (Ctrl+C pour quitter) | `pio device monitor` |
        | 🗑 | Nettoyer | `pio run -t clean` |

        Réglages ESP-IDF : `pio run -t menuconfig` (ou « Run Menuconfig » dans la vue
        PlatformIO). Les valeurs de départ sont dans `sdkconfig.defaults`.

        ## Fichiers

        | Fichier | Rôle |
        | --- | --- |
        | `platformio.ini` | carte, plateforme, vitesse du moniteur |
        | `CMakeLists.txt`, `src/CMakeLists.txt` | projet et composant ESP-IDF (ajoute les dépendances dans `PRIV_REQUIRES`) |
        | `sdkconfig.defaults` | réglages ESP-IDF de départ |
        | `src/main.c` | `app_main()` : démarrage et boucle principale |
        | `src/led.c` | LED (modes éteinte, allumée, clignote) |

        """
        if options.wifi {
            s += """
            | `src/wifi_app.c` | Wi-Fi et serveur web |
            | `src/wifi_config.h` | nom et mot de passe du réseau (**ignoré par git**) |

            """
        }
        if options.ble {
            s += "| `src/ble_app.c` | service Bluetooth LE |\n"
        }
        s += """

        ## Changer de broche ou de carte

        - Broche de la LED : `LED_GPIO` dans `src/led.c`.
        - Autre carte : `board = …` dans `platformio.ini` (liste : `pio boards espidf`),
          puis supprime `sdkconfig.*` pour qu'il soit recréé.

        """
        if options.wifi {
            s += """

            ## Wi-Fi

            Si la console affiche « non connecté » en boucle : vérifie le nom et le mot de
            passe dans `src/wifi_config.h` et que le réseau est en 2,4 GHz. Les ESP32 ne
            voient pas les réseaux 5 GHz.

            """
        }
        return s
    }
}
