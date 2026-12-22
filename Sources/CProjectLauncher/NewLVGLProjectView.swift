import SwiftUI
import AppKit

/// Mode « STM32 · LVGL » : application graphique LVGL 9 sous FreeRTOS pour la
/// STM32F746G-DISCO (écran tactile 480 x 272), projet csolution sans CubeMX.
struct NewLVGLProjectView: View {
    @Binding var directoryPath: String
    @State private var projectName: String = ""
    @State private var console: Bool = true
    @State private var perfMonitor: Bool = false
    @State private var screen: LVGLScreen = .example
    @State private var projectURL: URL?
    @State private var statusMessage: String = ""
    @State private var log: String = ""
    @State private var isError: Bool = false
    @State private var isWorking: Bool = false

    private var trimmedName: String { projectName.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var nameIsValid: Bool { CSolutionProjectCreator.isValidName(trimmedName) }
    private var device: STM32PackDevice { LVGLProjectCreator.device }

    private var options: LVGLOptions {
        LVGLOptions(console: console, perfMonitor: perfMonitor, screen: screen)
    }

    /// Description sous les options, selon l'écran de départ.
    private var screenNote: String {
        switch screen {
        case .example:
            return "Interrupteur de la LED LD1, compteur, jauge au doigt, ligne d'état mise à jour par une tâche FreeRTOS : point de départ de ton interface (ui.c)."
        case .widgets:
            return "Démo officielle LVGL (onglets Profil, Analyse, Boutique) : environ 550 Ko de flash."
        case .eez:
            return "Interface à dessiner dans EEZ Studio : fichier .eez-project réglé pour la carte (LVGL \(LVGLEEZProject.lvglVersion), 480 x 272, code dans eez/), écran de départ avec un bouton qui allume la LED, actions à écrire dans ui_actions.c."
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .top) {
                VStack(alignment: .leading, spacing: 5) {
                    Text("Nom du projet")
                    TextField("mon_ihm", text: $projectName)
                        .textFieldStyle(.roundedBorder)
                }
                VStack(alignment: .leading, spacing: 5) {
                    Text("Cible")
                    Text(device.displayName)
                        .foregroundColor(.secondary)
                        .padding(.top, 3)
                }
            }

            if !trimmedName.isEmpty && !nameIsValid {
                Text(CSolutionProjectCreator.nameRule)
                    .font(.caption)
                    .foregroundColor(.orange)
                    .fixedSize(horizontal: false, vertical: true)
            }

            VStack(alignment: .leading, spacing: 6) {
                HStack(spacing: 8) {
                    Text("Écran de départ")
                        .frame(width: 120, alignment: .leading)
                    Picker("", selection: $screen) {
                        Text("Écran d'exemple").tag(LVGLScreen.example)
                        Text("Démo LVGL « widgets »").tag(LVGLScreen.widgets)
                        Text("EEZ Studio").tag(LVGLScreen.eez)
                    }
                    .labelsHidden()
                    .pickerStyle(.radioGroup)
                    .horizontalRadioGroupLayout()
                }
                featureToggle("Console", isOn: $console,
                              detail: "printf sur USART1 (PA9/PB7) → port série du ST-LINK, 115200 bauds")
                featureToggle("Performances", isOn: $perfMonitor,
                              detail: "images/s et charge processeur affichées par LVGL")
                Text(screenNote)
                    .font(.caption)
                    .foregroundColor(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .disabled(isWorking || projectURL != nil)

            Text("FreeRTOS (API CMSIS-RTOS2) et LVGL 9 : écran LTDC en double tampon dans la SDRAM, dalle tactile FT5336, horloge 200 MHz. Packs : \(device.pinnedPack), \(LVGLProjectCreator.freeRTOSPack), \(LVGLProjectCreator.lvglPack) (téléchargés par cpackget s'ils manquent).")
                .font(.caption)
                .foregroundColor(.secondary)
                .fixedSize(horizontal: false, vertical: true)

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
                    if screen == .eez {
                        Button("Ouvrir dans EEZ Studio") { openInEEZStudio(url) }
                    }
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
    }

    /// Ouvre le .eez-project avec l'application associée (EEZ Studio).
    private func openInEEZStudio(_ projectURL: URL) {
        let file = projectURL.appendingPathComponent(LVGLEEZProject.fileName(projectName: projectURL.lastPathComponent))
        if NSWorkspace.shared.urlForApplication(toOpen: file) == nil {
            isError = true
            statusMessage = "Aucune application n'ouvre les fichiers .eez-project : installe EEZ Studio (envox.eu/studio), puis ouvre \(file.lastPathComponent) depuis EEZ Studio."
            return
        }
        NSWorkspace.shared.open(file)
    }

    private func featureToggle(_ title: String, isOn: Binding<Bool>, detail: String) -> some View {
        HStack(spacing: 8) {
            Toggle(title, isOn: isOn)
                .frame(width: 120, alignment: .leading)
            Text(detail)
                .font(.caption)
                .foregroundColor(.secondary)
        }
    }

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

        let chosen = options
        let directoryURL = URL(fileURLWithPath: directoryPath, isDirectory: true)
        DispatchQueue.global(qos: .userInitiated).async {
            do {
                let result = try LVGLProjectCreator.create(projectName: name, options: chosen, in: directoryURL) { step in
                    DispatchQueue.main.async { statusMessage = step }
                }
                DispatchQueue.main.async {
                    projectURL = result.projectURL
                    isWorking = false
                    isError = !result.preparation.success
                    log = result.preparation.log
                    if result.preparation.success {
                        statusMessage = "✅ Projet créé. " + result.preparation.summary
                            + " Ouvre-le dans VS Code pour compiler et flasher."
                    } else {
                        statusMessage = "Projet créé, mais préparation incomplète : " + result.preparation.summary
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
