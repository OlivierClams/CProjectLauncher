import SwiftUI
import AppKit

/// Mode « STM32 · CMSIS-Toolbox » : projet csolution/cproject pour Keil Studio.
struct NewCSolutionProjectView: View {
    @Binding var directoryPath: String
    @State private var projectName: String = ""
    @State private var selectedDeviceID: String = STM32PackCatalog.devices.first!.id
    @State private var projectURL: URL?
    @State private var statusMessage: String = ""
    @State private var log: String = ""
    @State private var isError: Bool = false
    @State private var isWorking: Bool = false

    private var trimmedName: String {
        projectName.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private var nameIsValid: Bool {
        CSolutionProjectCreator.isValidName(trimmedName)
    }

    private var selectedDevice: STM32PackDevice {
        STM32PackCatalog.devices.first { $0.id == selectedDeviceID } ?? STM32PackCatalog.devices[0]
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                VStack(alignment: .leading, spacing: 5) {
                    Text("Nom du projet")
                    TextField("mon_projet_stm32", text: $projectName)
                        .textFieldStyle(.roundedBorder)
                }

                VStack(alignment: .leading, spacing: 5) {
                    Text("Cible")
                    Picker("", selection: $selectedDeviceID) {
                        ForEach(STM32PackCatalog.devices) { device in
                            Text(device.displayName).tag(device.id)
                        }
                    }
                    .labelsHidden()
                    .pickerStyle(.menu)
                }
            }

            if !trimmedName.isEmpty && !nameIsValid {
                Text(CSolutionProjectCreator.nameRule)
                    .font(.caption)
                    .foregroundColor(.orange)
                    .fixedSize(horizontal: false, vertical: true)
            }

            Text("Projet csolution/cproject pour l'extension Arm CMSIS Solution, DFP Keil épinglé, sans CubeMX.")
                .font(.caption)
                .foregroundColor(.secondary)
                .fixedSize(horizontal: false, vertical: true)

            Text("Exemple LED : \(selectedDevice.board.summary)   •   Debug : ST-Link@pyOCD")
                .font(.caption)
                .foregroundColor(.secondary)

            Text("DFP : \(selectedDevice.pinnedPack)" +
                 (selectedDevice.boardPack.map { "   •   BSP : \($0)" } ?? ""))
                .font(.caption)
                .foregroundColor(.secondary)

            if !statusMessage.isEmpty {
                Text(statusMessage)
                    .foregroundColor(isError ? .red : .green)
                    .font(.callout)
                    .fixedSize(horizontal: false, vertical: true)
            }

            if !log.isEmpty {
                TextEditor(text: .constant(log))
                    .font(.system(.caption, design: .monospaced))
                    .frame(minHeight: 160, maxHeight: .infinity)
                    .overlay(RoundedRectangle(cornerRadius: 5).stroke(Color.secondary.opacity(0.25)))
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
                    Button(isWorking ? "Création…" : "Créer et préparer") { create() }
                        .keyboardShortcut(.defaultAction)
                        .disabled(isWorking || !nameIsValid)
                }
                if isWorking { ProgressView().controlSize(.small) }
            }
        }
        .onValueChange(of: selectedDeviceID) { reset() }
    }

    /// Revient au formulaire de création (le projet créé reste sur le disque).
    private func reset() {
        projectURL = nil
        log = ""
        statusMessage = ""
        isError = false
    }

    private func create() {
        let name = trimmedName
        guard nameIsValid else { return }
        isWorking = true
        isError = false
        log = ""
        statusMessage = "Création du projet…"

        let device = selectedDevice
        let directoryURL = URL(fileURLWithPath: directoryPath, isDirectory: true)
        DispatchQueue.global(qos: .userInitiated).async {
            do {
                let result = try CSolutionProjectCreator.create(projectName: name, device: device, in: directoryURL) { step in
                    DispatchQueue.main.async { statusMessage = step }
                }
                DispatchQueue.main.async {
                    projectURL = result.projectURL
                    isWorking = false
                    isError = !result.preparation.success
                    if result.preparation.success {
                        statusMessage = "✅ Projet créé. " + result.preparation.summary
                            + " Ouvre-le dans VS Code pour compiler et déboguer."
                    } else {
                        statusMessage = "Projet créé, mais préparation incomplète : " + result.preparation.summary
                        log = result.preparation.log
                    }
                }
            } catch {
                DispatchQueue.main.async {
                    isWorking = false
                    isError = true
                    statusMessage = error.localizedDescription
                }
            }
        }
    }

    private func openProject(_ url: URL) {
        if !LauncherActions.openInVSCode(url) {
            isError = true
            statusMessage = LauncherActions.vscodeMissingMessage
        }
    }
}
