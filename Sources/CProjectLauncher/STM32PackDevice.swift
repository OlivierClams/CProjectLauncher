import Foundation

/// LED d'une carte de développement, pilotée directement par un GPIO.
struct BoardLED: Hashable {
    let port: String     // "B" pour GPIOB
    let pin: Int         // numéro de broche 0…15
    let label: String    // ex. "LD1 verte"
}

/// Carte supposée pour l'exemple de test des LED généré dans main.c.
struct LEDBoard: Hashable {
    let name: String
    let leds: [BoardLED]
    let activeLow: Bool
    let notes: [String]

    var summary: String {
        name + " : " + leds.map { "P\($0.port)\($0.pin)" }.joined(separator: ", ")
    }
}

/// Décrit un microcontrôleur STM32 pour un projet csolution/cproject (CMSIS-Toolbox).
struct STM32PackDevice: Identifiable, Hashable {
    let id: String              // "STM32F407VG" — affiché dans l'UI
    let family: String           // "F4", "F7" ou "H7"
    let fullDeviceName: String   // ex. "STMicroelectronics::STM32F407VGTx" — valeur du champ device:
    let cmsisDefine: String      // macro attendue par stm32xxxx.h, ex. "STM32F407xx"
    let board: LEDBoard          // carte utilisée par l'exemple LED de main.c

    /// Registre d'activation des horloges GPIO : AHB4ENR sur H7, AHB1ENR sur F4/F7.
    var gpioClockRegister: String { family == "H7" ? "AHB4ENR" : "AHB1ENR" }

    /// Nom du device sans le préfixe fabricant, tel qu'utilisé par
    /// CMSIS-Toolbox pour le dossier RTE/Device/<nom>/.
    var deviceDirName: String {
        if let range = fullDeviceName.range(of: "::") {
            return String(fullDeviceName[range.upperBound...])
        }
        return fullDeviceName
    }

    /// Header CMSIS de la famille (stm32f4xx.h, stm32f7xx.h, stm32h7xx.h).
    var familyHeader: String { "stm32\(family.lowercased())xx.h" }

    /// Header du cœur Cortex-M, utilisé pour retrouver le dossier CMSIS Core.
    var coreHeader: String { family == "F4" ? "core_cm4.h" : "core_cm7.h" }

    /// Identifiant du pack DFP, épinglé à une version antérieure à la
    /// restructuration "CubeMX-only" de 2024+ (voir README pour le contexte).
    /// Versions alignées sur la matrix d'outils de référence : F4 et F7 = 2.16.0.
    var pinnedPack: String {
        switch family {
        case "F4": return "Keil::STM32F4xx_DFP@2.16.0"
        case "F7": return "Keil::STM32F7xx_DFP@2.16.0"
        case "H7": return "Keil::STM32H7xx_DFP@2.5.0"
        default: fatalError("Famille STM32 inconnue: \(family)")
        }
    }

    /// Pack BSP de la carte à ajouter à la solution.
    ///
    /// Volontairement vide : Keil::STM32H7B3I-EVAL_BSP@1.1.0 exige
    /// Keil::STM32H7xx_DFP >= 4.0.0 (DFP restructuré "CubeMX-only"), ce qui est
    /// incompatible avec le DFP 2.5.0 épinglé ici (avertissement csolution
    /// "pack ... required by pack ... is not specified"). Le BSP n'est de toute
    /// façon pas utilisé par le squelette CMSIS minimal.
    var boardPack: String? { nil }

    /// Libellé du menu : puce + carte associée, ex. "STM32F746NG — STM32F746G-DISCO".
    var displayName: String {
        let boardName = board.name.components(separatedBy: " (").first ?? board.name
        return "\(id) — \(boardName)"
    }
}

/// Cibles proposées par le launcher : uniquement les cartes disponibles.
enum STM32PackCatalog {
    private static let discoveryF4 = LEDBoard(
        name: "STM32F4DISCOVERY (MB997)",
        leds: [
            BoardLED(port: "D", pin: 12, label: "LD4 verte"),
            BoardLED(port: "D", pin: 13, label: "LD3 orange"),
            BoardLED(port: "D", pin: 14, label: "LD5 rouge"),
            BoardLED(port: "D", pin: 15, label: "LD6 bleue")
        ],
        activeLow: false,
        notes: ["Les 4 LED utilisateur sont reliées à PD12…PD15, actives à l'état haut."]
    )

    private static let discoveryF746 = LEDBoard(
        name: "STM32F746G-DISCO (MB1191)",
        leds: [BoardLED(port: "I", pin: 1, label: "LD1 verte")],
        activeLow: false,
        notes: ["LED utilisateur LD1 (verte) reliée à PI1, active à l'état haut",
                "(BSP ST stm32746g_discovery.c : LED allumée = GPIO_PIN_SET)."]
    )

    private static let evalH7B3 = LEDBoard(
        name: "STM32H7B3I-EVAL (MB1331)",
        leds: [BoardLED(port: "G", pin: 13, label: "LED1 verte")],
        activeLow: true,
        notes: ["LED1 (verte) est reliée directement à PG13, active à l'état BAS",
                "(BSP ST : LED allumée = GPIO_PIN_RESET). LED2 à LED4 passent par",
                "l'expandeur d'E/S MFX : non pilotées ici.",
                "On ne touche pas à PWR->CR3 (configuration SMPS/LDO, écriture unique",
                "jusqu'au prochain reset)."]
    )

    static let devices: [STM32PackDevice] = [
        STM32PackDevice(id: "STM32F407VG", family: "F4", fullDeviceName: "STMicroelectronics::STM32F407VGTx", cmsisDefine: "STM32F407xx",
                        board: discoveryF4),
        STM32PackDevice(id: "STM32F746NG", family: "F7", fullDeviceName: "STMicroelectronics::STM32F746NGHx", cmsisDefine: "STM32F746xx",
                        board: discoveryF746),
        STM32PackDevice(id: "STM32H7B3LI", family: "H7", fullDeviceName: "STMicroelectronics::STM32H7B3LIHxQ", cmsisDefine: "STM32H7B3xxQ",
                        board: evalH7B3)
    ]
}
