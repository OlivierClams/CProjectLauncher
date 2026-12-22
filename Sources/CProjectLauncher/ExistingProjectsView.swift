import SwiftUI
import AppKit

/// Liste des projets du dossier, tous types confondus.
/// « Préparer » n'apparaît que pour les projets csolution (CMSIS-Toolbox, CMSIS-Driver, LVGL).
struct ExistingProjectsView: View {
    @Binding var directoryPath: String

    @State private var projects: [ExistingProject] = []
    @State private var statusMessage: String = ""
    @State private var isError: Bool = false
    @State private var preparingID: String?
    @State private var log: String = ""

    private let dateFormatter: DateFormatter = {
        let f = DateFormatter()
        f.dateStyle = .medium
        f.timeStyle = .short
        return f
    }()

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text("Projets trouvés dans ce dossier :")
                    .foregroundColor(.secondary)
                    .font(.callout)
                Spacer()
                Button("Rafraîchir") { refresh() }
            }

            if !statusMessage.isEmpty {
                Text(statusMessage)
                    .foregroundColor(isError ? .red : .secondary)
                    .font(.callout)
                    .fixedSize(horizontal: false, vertical: true)
            }

            if !log.isEmpty {
                TextEditor(text: .constant(log))
                    .font(.system(.caption, design: .monospaced))
                    .frame(minHeight: 140, maxHeight: .infinity)
                    .overlay(RoundedRectangle(cornerRadius: 5).stroke(Color.secondary.opacity(0.25)))
            }

            if projects.isEmpty {
                Text("Aucun projet détecté directement dans ce dossier (recherche des sous-dossiers contenant un *.csolution.yml, un platformio.ini, un main.c, un Makefile ou un dossier .vscode).")
                    .foregroundColor(.secondary)
                    .font(.callout)
                    .fixedSize(horizontal: false, vertical: true)
            } else {
                List(projects) { project in
                    HStack {
                        VStack(alignment: .leading, spacing: 2) {
                            HStack(spacing: 6) {
                                Text(project.name).font(.body)
                                Text(project.kind.rawValue)
                                    .font(.caption2)
                                    .padding(.horizontal, 6)
                                    .padding(.vertical, 1)
                                    .background(Color.secondary.opacity(0.15))
                                    .clipShape(Capsule())
                            }
                            if let file = project.solutionFile, file != "\(project.name).csolution.yml" {
                                Text(file).font(.caption2).foregroundColor(.secondary)
                            }
                            if let date = project.lastModified {
                                Text("Modifié le \(dateFormatter.string(from: date))")
                                    .font(.caption2)
                                    .foregroundColor(.secondary)
                            }
                        }
                        Spacer()
                        if let solutionFile = project.solutionFile {
                            Button(preparingID == project.id ? "Préparation…" : "Préparer") {
                                prepare(project, solutionFile: solutionFile)
                            }
                            .help(project.kind == .stm32LVGL
                                  ? "Installe les packs manquants, relance csolution update-rte, corrige le script de lien et rétablit les réglages FreeRTOS/LVGL"
                                  : "Relance csolution update-rte et la correction du script de lien")
                            .disabled(preparingID != nil)
                        }
                        Button("Ouvrir dans VS Code") { open(project) }
                    }
                    .padding(.vertical, 2)
                }
                // Hauteur minimale explicite (une List n'a pas de hauteur
                // naturelle) ; elle s'allonge quand on agrandit la fenêtre.
                .frame(minHeight: min(max(CGFloat(projects.count), 2), 7) * 52, maxHeight: .infinity)
            }
        }
        .onAppear { refresh() }
        .onValueChange(of: directoryPath) { refresh() }
    }

    private func refresh() {
        isError = false
        let directoryURL = URL(fileURLWithPath: directoryPath, isDirectory: true)
        var isDir: ObjCBool = false
        guard FileManager.default.fileExists(atPath: directoryURL.path, isDirectory: &isDir), isDir.boolValue else {
            projects = []
            isError = true
            statusMessage = "Ce dossier n'existe pas ou n'est pas accessible."
            return
        }
        statusMessage = ""
        projects = ProjectScanner.scan(directory: directoryURL)
    }

    private func prepare(_ project: ExistingProject, solutionFile: String) {
        preparingID = project.id
        isError = false
        log = ""
        statusMessage = "Préparation de \(project.name)…"
        DispatchQueue.global(qos: .userInitiated).async {
            let report: (String) -> Void = { step in
                DispatchQueue.main.async { statusMessage = step }
            }
            // Projet LVGL : packs manquants et réglages FreeRTOS/LVGL en plus.
            let result = project.kind == .stm32LVGL
                ? LVGLProjectCreator.prepare(solutionFile: solutionFile, root: project.url, progress: report)
                : CSolutionProjectCreator.prepare(solutionFile: solutionFile, root: project.url, progress: report)
            DispatchQueue.main.async {
                preparingID = nil
                isError = !result.success
                log = result.log
                statusMessage = (result.success ? "✅ " : "❌ ") + "\(project.name) : " + result.summary
            }
        }
    }

    private func open(_ project: ExistingProject) {
        if LauncherActions.openInVSCode(project.url) {
            isError = false
            statusMessage = "Ouverture de VS Code…"
        } else {
            isError = true
            statusMessage = LauncherActions.vscodeMissingMessage
        }
    }
}
