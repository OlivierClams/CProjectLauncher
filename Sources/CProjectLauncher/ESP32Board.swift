import Foundation

/// Type de LED utilisateur d'une carte ESP32.
enum ESP32LEDKind: String, CaseIterable, Identifiable {
    /// LED simple sur une broche (allumée au niveau haut).
    case gpio
    /// LED RGB adressable WS2812, pilotée par le périphérique RMT.
    case ws2812

    var id: String { rawValue }
}

/// Framework du projet ESP32 généré.
enum ESP32Framework: String, CaseIterable, Identifiable {
    /// ESP-IDF (C, app_main, composants), plateforme PlatformIO officielle.
    case espidf
    /// Cœur Arduino 3 (C++, setup()/loop()), plateforme pioarduino.
    case arduino

    var id: String { rawValue }
}

/// Carte ESP32 proposée par l'onglet « ESP32 · PlatformIO ».
struct ESP32Board: Identifiable, Hashable {
    /// Identifiant de carte PlatformIO (board = …), sert aussi de nom d'environnement.
    let id: String
    /// Nom affiché.
    let name: String
    /// Puce, telle que CONFIG_IDF_TARGET (esp32, esp32s3…).
    let chip: String
    /// Nom commercial de la puce.
    let chipName: String
    /// Taille de la flash de la carte (Mo), comme dans la définition PlatformIO.
    let flashMB: Int
    let ledKind: ESP32LEDKind
    let ledGPIO: Int
    /// Plus haut numéro de GPIO utilisable en sortie.
    let maxOutputGPIO: Int
    /// Remarque sur la LED, affichée dans le lanceur et le README.
    let ledNote: String

    var displayName: String { "\(name) — \(chipName)" }
}

enum ESP32Catalog {
    /// Plateforme PlatformIO épinglée : ESP-IDF 6.1, GCC 15.2 (esp-15.2.0_20251204).
    /// C'est la version avec laquelle les projets générés ont été compilés.
    static let platform = "espressif32@8.0.0"
    static let idfVersion = "6.1"

    /// Arduino 3 : la plateforme officielle de PlatformIO s'est arrêtée au cœur
    /// Arduino 2.x. Le cœur 3.x passe par la plateforme communautaire pioarduino,
    /// épinglée ici : 55.03.39 = Arduino 3.3.9 sur ESP-IDF 5.5.4.
    static let arduinoPlatform =
        "https://github.com/pioarduino/platform-espressif32/releases/download/55.03.39/platform-espressif32.zip"
    static let arduinoPlatformVersion = "55.03.39"
    static let arduinoCoreVersion = "3.3.9"
    static let arduinoIDFVersion = "5.5.4"

    static let boards: [ESP32Board] = [
        ESP32Board(id: "esp32dev", name: "ESP32 DevKit", chip: "esp32", chipName: "ESP32",
                   flashMB: 4, ledKind: .gpio, ledGPIO: 2, maxOutputGPIO: 33,
                   ledNote: "LED bleue sur GPIO 2 sur la plupart des cartes « ESP32 DevKit » ; l'ESP32-DevKitC d'Espressif n'a pas de LED utilisateur (branche une LED et une résistance)."),
        ESP32Board(id: "esp32-s3-devkitc-1", name: "ESP32-S3-DevKitC-1", chip: "esp32s3", chipName: "ESP32-S3",
                   flashMB: 8, ledKind: .ws2812, ledGPIO: 38, maxOutputGPIO: 48,
                   ledNote: "LED RGB sur GPIO 38 (carte v1.1) ; GPIO 48 sur la v1.0."),
        ESP32Board(id: "esp32-c3-devkitm-1", name: "ESP32-C3-DevKitM-1", chip: "esp32c3", chipName: "ESP32-C3",
                   flashMB: 4, ledKind: .ws2812, ledGPIO: 8, maxOutputGPIO: 21,
                   ledNote: "LED RGB sur GPIO 8."),
        ESP32Board(id: "esp32-c6-devkitc-1", name: "ESP32-C6-DevKitC-1", chip: "esp32c6", chipName: "ESP32-C6",
                   flashMB: 8, ledKind: .ws2812, ledGPIO: 8, maxOutputGPIO: 30,
                   ledNote: "LED RGB sur GPIO 8.")
    ]

    static func board(id: String) -> ESP32Board {
        boards.first { $0.id == id } ?? boards[0]
    }
}

/// Options de l'onglet « ESP32 · PlatformIO ».
struct ESP32Options {
    var framework: ESP32Framework = .espidf
    var board: ESP32Board = ESP32Catalog.boards[0]
    var ledKind: ESP32LEDKind = .gpio
    var ledGPIO: Int = 2
    var wifi = false
    var wifiSSID = ""
    var wifiPassword = ""
    var ble = false

    /// Étiquettes des blocs //@… des modèles C.
    var tags: Set<String> {
        var tags: Set<String> = []
        if ledKind == .ws2812 { tags.insert("STRIP") }
        if wifi { tags.insert("WIFI") }
        if ble { tags.insert("BLE") }
        return tags
    }
}
