import SwiftUI
import AppKit

/// Mode « ESP32 · PlatformIO » : projet ESP-IDF ou Arduino 3 pour ESP32, S3, C3
/// ou C6, compilé et téléversé par l'extension PlatformIO IDE de VS Code.
struct NewESP32ProjectView: View {
    @Binding var directoryPath: String
    @State private var projectName: String = ""
    @State private var framework: ESP32Framework = .espidf
    @State private var boardID: String = ESP32Catalog.boards[0].id
    @State private var ledKind: ESP32LEDKind = ESP32Catalog.boards[0].ledKind
    @State private var ledGPIOText: String = String(ESP32Catalog.boards[0].ledGPIO)
    @State private var wifi: Bool = false
    @State private var wifiSSID: String = ""
    @State private var wifiPassword: String = ""
    @State private var ble: Bool = false
    @State private var projectURL: URL?
    @State private var statusMessage: String = ""
    @State private var isError: Bool = false

    private var trimmedName: String { projectName.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var nameIsValid: Bool { LauncherActions.isValidName(trimmedName) }
    private var board: ESP32Board { ESP32Catalog.board(id: boardID) }

    private var ledGPIO: Int? {
        guard let n = Int(ledGPIOText.trimmingCharacters(in: .whitespaces)),
              (0...board.maxOutputGPIO).contains(n) else { return nil }
        return n
    }
    private var isArduino: Bool { framework == .arduino }
    private var ssidMissing: Bool { !isArduino && wifi && wifiSSID.trimmingCharacters(in: .whitespaces).isEmpty }
    private var canCreate: Bool { nameIsValid && ledGPIO != nil && !ssidMissing }

    private var options: ESP32Options {
        var o = ESP32Options()
        o.framework = framework
        o.board = board
        o.ledKind = ledKind
        o.ledGPIO = ledGPIO ?? board.ledGPIO
        // Arduino : projet simple, sans Wi-Fi ni Bluetooth générés.
        o.wifi = wifi && !isArduino
        o.wifiSSID = wifiSSID
        o.wifiPassword = wifiPassword
        o.ble = ble && !isArduino
        return o
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .top) {
                VStack(alignment: .leading, spacing: 5) {
                    Text("Nom du projet")
                    TextField("mon_esp32", text: $projectName)
                        .textFieldStyle(.roundedBorder)
                }
                VStack(alignment: .leading, spacing: 5) {
                    Text("Carte")
                    Picker("", selection: $boardID) {
                        ForEach(ESP32Catalog.boards) { Text($0.displayName).tag($0.id) }
                    }
                    .labelsHidden()
                    .frame(minWidth: 260)
                }
            }

            if !trimmedName.isEmpty && !nameIsValid {
                Text(LauncherActions.nameRule)
                    .font(.caption)
                    .foregroundColor(.orange)
                    .fixedSize(horizontal: false, vertical: true)
            }

            VStack(alignment: .leading, spacing: 6) {
                HStack(spacing: 8) {
                    Text("Framework")
                        .frame(width: 120, alignment: .leading)
                    Picker("", selection: $framework) {
                        Text("ESP-IDF \(ESP32Catalog.idfVersion)").tag(ESP32Framework.espidf)
                        Text("Arduino 3").tag(ESP32Framework.arduino)
                    }
                    .labelsHidden()
                    .pickerStyle(.radioGroup)
                    .horizontalRadioGroupLayout()
                    Text(isArduino ? "projet simple : setup() et loop() dans src/main.cpp"
                                   : "C, app_main() et composants ESP-IDF")
                        .font(.caption)
                        .foregroundColor(.secondary)
                }

                HStack(spacing: 8) {
                    Text("LED")
                        .frame(width: 120, alignment: .leading)
                    Picker("", selection: $ledKind) {
                        Text("Simple").tag(ESP32LEDKind.gpio)
                        Text("RGB WS2812").tag(ESP32LEDKind.ws2812)
                    }
                    .labelsHidden()
                    .pickerStyle(.radioGroup)
                    .horizontalRadioGroupLayout()
                    Text("GPIO")
                    TextField("", text: $ledGPIOText)
                        .textFieldStyle(.roundedBorder)
                        .frame(width: 50)
                    if ledGPIO == nil {
                        Text("0 à \(board.maxOutputGPIO)")
                            .font(.caption)
                            .foregroundColor(.orange)
                    }
                }
                Text(board.ledNote)
                    .font(.caption)
                    .foregroundColor(.secondary)
                    .fixedSize(horizontal: false, vertical: true)

                if !isArduino {
                    HStack(spacing: 8) {
                        Toggle("Wi-Fi", isOn: $wifi)
                            .frame(width: 120, alignment: .leading)
                        Text("connexion au réseau et page web qui commande la LED")
                            .font(.caption)
                            .foregroundColor(.secondary)
                    }
                    if wifi {
                        HStack(spacing: 8) {
                            Spacer().frame(width: 120)
                            TextField("Nom du réseau (SSID)", text: $wifiSSID)
                                .textFieldStyle(.roundedBorder)
                            SecureField("Mot de passe", text: $wifiPassword)
                                .textFieldStyle(.roundedBorder)
                        }
                        Text("Réseau 2,4 GHz uniquement. Le mot de passe est écrit dans src/wifi_config.h, exclu de git (.gitignore).")
                            .font(.caption)
                            .foregroundColor(ssidMissing ? .orange : .secondary)
                            .padding(.leading, 128)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    HStack(spacing: 8) {
                        Toggle("Bluetooth LE", isOn: $ble)
                            .frame(width: 120, alignment: .leading)
                        Text("service NimBLE : LED en écriture, temps de fonctionnement notifié (nRF Connect, LightBlue)")
                            .font(.caption)
                            .foregroundColor(.secondary)
                    }
                }
            }
            .disabled(projectURL != nil)

            Text(isArduino
                 ? "Arduino \(ESP32Catalog.arduinoCoreVersion) avec PlatformIO (plateforme communautaire pioarduino \(ESP32Catalog.arduinoPlatformVersion), ESP-IDF \(ESP32Catalog.arduinoIDFVersion) en dessous : la plateforme officielle s'arrête à Arduino 2). Il faut l'extension PlatformIO IDE dans VS Code : au premier build, elle télécharge le cœur Arduino et la chaîne de compilation (environ 1 Go, plusieurs minutes)."
                 : "ESP-IDF \(ESP32Catalog.idfVersion) avec PlatformIO (plateforme \(ESP32Catalog.platform)). Il faut l'extension PlatformIO IDE dans VS Code : au premier build, elle télécharge ESP-IDF et la chaîne de compilation (environ 1,5 Go, plusieurs minutes).")
                .font(.caption)
                .foregroundColor(.secondary)
                .fixedSize(horizontal: false, vertical: true)

            if !statusMessage.isEmpty {
                Text(statusMessage)
                    .foregroundColor(isError ? .red : .green)
                    .font(.callout)
                    .fixedSize(horizontal: false, vertical: true)
            }

            HStack {
                if let url = projectURL {
                    Button("Nouveau projet") { reset() }
                    Spacer()
                    Button("Ouvrir le dossier") { NSWorkspace.shared.open(url) }
                    Button("Ouvrir dans VS Code") { openProject(url) }
                        .keyboardShortcut(.defaultAction)
                } else {
                    Spacer()
                    Button("Créer le projet") { create() }
                        .keyboardShortcut(.defaultAction)
                        .disabled(!canCreate)
                }
            }
        }
        .onValueChange(of: boardID) {
            // Nouvelle carte : LED et broche de cette carte.
            ledKind = board.ledKind
            ledGPIOText = String(board.ledGPIO)
        }
    }

    private func reset() {
        projectURL = nil
        statusMessage = ""
        isError = false
    }

    private func create() {
        guard canCreate else { return }
        do {
            let url = try ESP32ProjectCreator.create(projectName: trimmedName, options: options,
                                                     in: URL(fileURLWithPath: directoryPath, isDirectory: true))
            projectURL = url
            isError = false
            statusMessage = "✅ Projet créé. Ouvre-le dans VS Code : PlatformIO le reconnaît (platformio.ini), puis ✓ pour compiler, → pour téléverser, 🔌 pour la console série."
        } catch {
            isError = true
            statusMessage = error.localizedDescription
        }
    }

    private func openProject(_ url: URL) {
        if !LauncherActions.openInVSCode(url) {
            isError = true
            statusMessage = LauncherActions.vscodeMissingMessage
        }
    }
}
