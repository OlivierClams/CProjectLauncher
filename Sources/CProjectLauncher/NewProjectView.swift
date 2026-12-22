import SwiftUI
import AppKit

/// Mode « Projet C » : programme C pour le Mac (make + clang, débogage lldb).
struct NewProjectView: View {
    @Binding var directoryPath: String

    @State private var projectName: String = ""
    @State private var statusMessage: String = ""
    @State private var isError: Bool = false
    @State private var isWorking: Bool = false

    private var trimmedName: String { projectName.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var nameIsValid: Bool { LauncherActions.isValidName(trimmedName) }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            VStack(alignment: .leading, spacing: 5) {
                Text("Nom du projet")
                TextField("mon_projet", text: $projectName)
                    .textFieldStyle(.roundedBorder)
                    .onSubmit { createAndOpen() }
            }

            if !trimmedName.isEmpty && !nameIsValid {
                Text(LauncherActions.nameRule)
                    .font(.caption)
                    .foregroundColor(.orange)
                    .fixedSize(horizontal: false, vertical: true)
            }

            Text("Programme C pour ce Mac : main.c, Makefile (clang), compilation ⇧⌘B et débogage F5 (lldb) dans VS Code.")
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
                Spacer()
                if isWorking { ProgressView().controlSize(.small).padding(.trailing, 6) }
                Button(isWorking ? "Création…" : "Créer et ouvrir dans VS Code") { createAndOpen() }
                    .keyboardShortcut(.defaultAction)
                    .disabled(isWorking || !nameIsValid)
            }
        }
    }

    private func createAndOpen() {
        guard nameIsValid else { return }
        isWorking = true
        statusMessage = ""
        isError = false

        let directoryURL = URL(fileURLWithPath: directoryPath, isDirectory: true)
        do {
            let projectURL = try ProjectCreator.create(projectName: trimmedName, in: directoryURL)
            if LauncherActions.openInVSCode(projectURL) {
                statusMessage = "Projet créé. Ouverture de VS Code…"
                isWorking = false
            } else {
                isError = true
                isWorking = false
                statusMessage = "Projet créé dans :\n\(projectURL.path)\n\n" + LauncherActions.vscodeMissingMessage
            }
        } catch {
            isError = true
            isWorking = false
            statusMessage = error.localizedDescription
        }
    }
}
