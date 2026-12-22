import AppKit

/// Réglages du lanceur, mémorisés d'un lancement à l'autre.
enum LauncherDefaults {
    static let directoryKey = "projectsDirectory"
    static let closeAfterOpenKey = "closeAfterOpeningVSCode"

    /// Dossier de projets par défaut : ~/Projets.
    ///
    /// Volontairement hors de ~/Documents : une application signée ad hoc
    /// change d'identité à chaque recompilation, et macOS redemande alors
    /// l'accès au dossier Documents. Un dossier dédié sert aussi de dossier
    /// « de confiance » unique pour VS Code.
    static var defaultProjectsDirectory: String {
        NSHomeDirectory() + "/Projets"
    }

    /// Fermer le lanceur après avoir ouvert VS Code (oui par défaut).
    static var closeAfterOpen: Bool {
        UserDefaults.standard.object(forKey: closeAfterOpenKey) as? Bool ?? true
    }

    /// Crée ~/Projets au premier lancement s'il n'existe pas (sans toucher à
    /// un dossier choisi par l'utilisateur).
    static func ensureProjectsDirectoryExists() {
        let stored = UserDefaults.standard.string(forKey: directoryKey)
        guard stored == nil || stored == defaultProjectsDirectory else { return }
        try? FileManager.default.createDirectory(
            atPath: defaultProjectsDirectory,
            withIntermediateDirectories: true
        )
    }
}

/// Actions communes à tous les modes.
enum LauncherActions {
    /// Ouvre le dossier dans VS Code, puis ferme le lanceur si l'option est
    /// active. Renvoie false si VS Code est introuvable.
    @discardableResult
    static func openInVSCode(_ folder: URL) -> Bool {
        guard VSCodeLauncher.open(folder: folder) else { return false }
        if LauncherDefaults.closeAfterOpen {
            DispatchQueue.main.asyncAfter(deadline: .now() + 1.2) {
                NSApplication.shared.terminate(nil)
            }
        }
        return true
    }

    static let vscodeMissingMessage =
        "Visual Studio Code est introuvable sur ce Mac. Installe-le depuis code.visualstudio.com, ou ouvre le dossier manuellement."

    /// Règle de nom commune à tous les types de projet.
    static let nameRule = "Utilise uniquement lettres, chiffres, « _ » et « - », en commençant par une lettre (pas d'espace ni d'accent)."

    static func isValidName(_ name: String) -> Bool {
        name.range(of: "^[A-Za-z][A-Za-z0-9_-]*$", options: .regularExpression) != nil
    }
}

/// Version du lanceur et version de macOS détectée au lancement.
enum LauncherInfo {
    static var version: String {
        Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "?"
    }

    /// Nom commercial de la version de macOS en cours d'exécution.
    static var macOSName: String {
        let v = ProcessInfo.processInfo.operatingSystemVersion
        let names: [Int: String] = [
            12: "Monterey", 13: "Ventura", 14: "Sonoma", 15: "Sequoia",
            26: "Tahoe", 27: "Golden Gate"
        ]
        let number = "macOS \(v.majorVersion).\(v.minorVersion)"
        if let name = names[v.majorVersion] { return "\(number) \(name)" }
        return number
    }

    /// Mode d'adaptation choisi selon le système.
    static var compatibilityMode: String {
        MacOSCompat.isModernMacOS ? "API macOS 14+" : "API macOS 12"
    }

    /// Ligne affichée sous le titre, ex. « Version 3.4 · macOS 27.0 Golden Gate · API macOS 14+ ».
    static var summary: String { "Version \(version) · \(macOSName) · \(compatibilityMode)" }
}
