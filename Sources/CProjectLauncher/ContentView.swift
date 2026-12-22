import SwiftUI
import AppKit

private enum Mode: String, CaseIterable, Identifiable {
    case plainC = "Projet C (Mac)"
    case csolution = "STM32 · CMSIS-Toolbox"
    case cmsisDriver = "STM32 · CMSIS-Driver"
    case lvgl = "STM32 · LVGL"
    case esp32 = "ESP32 · PlatformIO"
    case existing = "Projets existants"
    var id: String { rawValue }
}

struct ContentView: View {
    @AppStorage("launcherMode") private var modeRaw: String = Mode.csolution.rawValue
    /// Dossier des projets, mémorisé d'un lancement à l'autre.
    @AppStorage(LauncherDefaults.directoryKey) private var directoryPath: String =
        LauncherDefaults.defaultProjectsDirectory
    @AppStorage(LauncherDefaults.closeAfterOpenKey) private var closeAfterOpen: Bool = true

    private var mode: Binding<Mode> {
        Binding(get: { Mode(rawValue: modeRaw) ?? .csolution }, set: { modeRaw = $0.rawValue })
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            VStack(alignment: .leading, spacing: 2) {
                Text("Projets C, STM32 et ESP32 pour VS Code")
                    .font(.title2).bold()
                Text(LauncherInfo.summary)
                    .font(.caption)
                    .foregroundColor(.secondary)
            }

            VStack(alignment: .leading, spacing: 6) {
                Text("Dossier")
                HStack {
                    TextField("Chemin du dossier", text: $directoryPath)
                        .textFieldStyle(.roundedBorder)
                    Button("Choisir…") { chooseDirectory() }
                }
            }

            Picker("", selection: mode) {
                ForEach(Mode.allCases) { Text($0.rawValue).tag($0) }
            }
            .pickerStyle(.segmented)
            .labelsHidden()

            switch mode.wrappedValue {
            case .plainC:
                NewProjectView(directoryPath: $directoryPath)
            case .csolution:
                NewCSolutionProjectView(directoryPath: $directoryPath)
            case .cmsisDriver:
                NewCMSISDriverProjectView(directoryPath: $directoryPath)
            case .lvgl:
                NewLVGLProjectView(directoryPath: $directoryPath)
            case .esp32:
                NewESP32ProjectView(directoryPath: $directoryPath)
            case .existing:
                ExistingProjectsView(directoryPath: $directoryPath)
            }

            Spacer(minLength: 0)    // option toujours en bas de la fenêtre

            Toggle("Fermer le lanceur après l'ouverture de VS Code", isOn: $closeAfterOpen)
                .font(.caption)
        }
        .padding(24)
        // Fenêtre redimensionnable. Taille minimale : 880 points de large (six onglets) et la
        // hauteur du contenu de l'onglet (la fenêtre s'agrandit d'elle-même si
        // l'onglet choisi ne tient pas). L'espace gagné va au journal et à la
        // liste des projets existants.
        .frame(minWidth: 880, maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }

    private func chooseDirectory() {
        let panel = NSOpenPanel()
        panel.canChooseFiles = false
        panel.canChooseDirectories = true
        panel.canCreateDirectories = true
        panel.allowsMultipleSelection = false
        panel.prompt = "Choisir"
        panel.directoryURL = URL(fileURLWithPath: directoryPath, isDirectory: true)
        if panel.runModal() == .OK, let url = panel.url { directoryPath = url.path }
    }
}
