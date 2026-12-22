import AppKit

/// Ouvre un dossier dans Visual Studio Code.
///
/// - VS Code fermé : il est lancé avec `--disable-workspace-trust`, ce qui évite
///   la question « Faites-vous confiance aux auteurs… ? » pendant cette
///   session de VS Code.
/// - VS Code déjà ouvert : les arguments de lancement ne seraient pas transmis
///   (c'est le défaut de `open -a … --args`), donc le dossier est passé comme
///   document à ouvrir. La confiance suit alors les réglages de VS Code :
///   déclare le dossier des projets comme dossier de confiance une fois pour toutes.
enum VSCodeLauncher {
    private static let bundleIdentifiers = [
        "com.microsoft.VSCode",
        "com.microsoft.VSCodeInsiders",
        "com.visualstudio.code"
    ]

    @discardableResult
    static func open(folder: URL) -> Bool {
        guard FileManager.default.fileExists(atPath: folder.path) else { return false }
        guard let appURL = applicationURL() else { return false }

        let configuration = NSWorkspace.OpenConfiguration()
        configuration.activates = true

        let bundleID = Bundle(url: appURL)?.bundleIdentifier ?? "com.microsoft.VSCode"
        let isRunning = !NSRunningApplication.runningApplications(withBundleIdentifier: bundleID).isEmpty

        if isRunning {
            NSWorkspace.shared.open([folder], withApplicationAt: appURL, configuration: configuration) { _, error in
                if let error = error { NSLog("Ouverture VS Code échouée : \(error.localizedDescription)") }
            }
        } else {
            configuration.arguments = ["--disable-workspace-trust", folder.path]
            NSWorkspace.shared.openApplication(at: appURL, configuration: configuration) { _, error in
                if let error = error { NSLog("Lancement VS Code échoué : \(error.localizedDescription)") }
            }
        }
        return true
    }

    static func isInstalled() -> Bool {
        applicationURL() != nil
    }

    private static func applicationURL() -> URL? {
        for bundleIdentifier in bundleIdentifiers {
            if let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: bundleIdentifier) {
                return url
            }
        }
        let candidates = [
            "/Applications/Visual Studio Code.app",
            NSHomeDirectory() + "/Applications/Visual Studio Code.app"
        ]
        return candidates
            .map { URL(fileURLWithPath: $0) }
            .first { FileManager.default.fileExists(atPath: $0.path) }
    }
}
