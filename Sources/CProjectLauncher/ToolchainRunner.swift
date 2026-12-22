import Foundation

struct ToolCommandResult {
    let command: String
    let success: Bool
    let status: Int32
    let output: String
}

enum ToolchainRunner {

    // MARK: - Recherche des outils hors du PATH

    /// Outils dont on cherche le dossier `bin` hors du PATH du shell.
    private static let wantedTools = ["csolution", "cbuild", "cpackget", "arm-none-eabi-gcc"]

    /// Dossiers `bin` contenant CMSIS-Toolbox ou la chaîne GCC Arm, trouvés hors
    /// du PATH : outils installés par l'extension Arm de VS Code (vcpkg,
    /// ~/.vcpkg/artifacts), Homebrew, MacPorts ou archive décompressée à la main.
    /// Ils sont ajoutés en tête du PATH de chaque commande lancée par le lanceur.
    static let extraToolDirectories: [String] = {
        let fm = FileManager.default
        let home = NSHomeDirectory()
        var dirs: [String] = []

        func addIfHasTool(_ dir: String) {
            guard !dirs.contains(dir) else { return }
            if wantedTools.contains(where: { fm.isExecutableFile(atPath: dir + "/" + $0) }) {
                dirs.append(dir)
            }
        }
        func subdirectories(_ path: String) -> [String] {
            ((try? fm.contentsOfDirectory(atPath: path)) ?? [])
                .filter { !$0.hasPrefix(".") }
                .map { path + "/" + $0 }
                .filter { var d: ObjCBool = false; return fm.fileExists(atPath: $0, isDirectory: &d) && d.boolValue }
        }

        // 1. Artefacts vcpkg (Keil Studio Pack / Arm Environment Manager) :
        //    ~/.vcpkg/artifacts/<empreinte>/<artefact>/<version>/bin, version la plus récente d'abord.
        for hashDir in subdirectories(home + "/.vcpkg/artifacts") {
            for artifactDir in subdirectories(hashDir) {
                let versions = subdirectories(artifactDir).sorted {
                    $0.compare($1, options: .numeric) == .orderedDescending
                }
                for versionDir in versions {
                    addIfHasTool(versionDir + "/bin")
                }
            }
        }

        // 2. Emplacements classiques d'installation manuelle ou par gestionnaire de paquets.
        for dir in ["/opt/homebrew/bin", "/usr/local/bin", "/opt/local/bin",
                    "/Applications/ArmGNUToolchain/bin"] {
            addIfHasTool(dir)
        }
        for parent in [home, home + "/Applications", "/Applications", "/opt"] {
            for dir in subdirectories(parent) {
                let name = (dir as NSString).lastPathComponent.lowercased()
                if name.hasPrefix("cmsis-toolbox") || name.hasPrefix("arm-gnu-toolchain")
                    || name.hasPrefix("gcc-arm-none-eabi") {
                    addIfHasTool(dir + "/bin")
                }
            }
        }
        return dirs
    }()

    /// Préfixe ajouté à chaque commande pour rendre ces dossiers visibles.
    private static var pathPrefix: String {
        guard !extraToolDirectories.isEmpty else { return "" }
        let joined = extraToolDirectories.map { shellQuote($0) }.joined(separator: ":")
        return "export PATH=\(joined):\"$PATH\"; "
    }

    /// Chemin complet d'un outil : PATH du shell (avec les dossiers ci-dessus),
    /// nil s'il reste introuvable.
    static func resolve(_ command: String) -> String? {
        let result = run("command -v \(shellQuote(command))", in: nil)
        if result.success {
            // Un shell interactif peut afficher des messages parasites (.zshrc) :
            // on garde la dernière ligne qui ressemble à un chemin.
            let path = result.output
                .split(whereSeparator: \.isNewline)
                .map { $0.trimmingCharacters(in: .whitespaces) }
                .last { $0.hasPrefix("/") }
            if let path = path { return path }
        }
        // Repli sans shell : recherche directe dans les dossiers connus.
        return extraToolDirectories
            .map { $0 + "/" + command }
            .first { FileManager.default.isExecutableFile(atPath: $0) }
    }

    /// Message d'aide quand un outil reste introuvable.
    static func notFoundHelp(for tool: String) -> String {
        """
        « \(tool) » est introuvable : ni dans le PATH de ton shell (zsh), ni dans \
        ~/.vcpkg/artifacts (outils installés par l'extension Arm de VS Code), \
        /opt/homebrew/bin, /usr/local/bin, /opt/local/bin ou un dossier cmsis-toolbox-*.
        Ouvre une fois un projet CMSIS dans VS Code pour que l'extension Arm installe \
        CMSIS-Toolbox, ou installe-le à la main puis ajoute son dossier bin au PATH dans ~/.zprofile.
        """
    }

    // MARK: - Exécution

    @discardableResult
    static func run(_ commandLine: String, in directory: URL?) -> ToolCommandResult {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/bin/zsh")
        // -l -i : charge .zprofile et .zshrc pour retrouver le PATH de
        // l'utilisateur, comme dans Terminal ; les dossiers trouvés plus haut
        // sont ajoutés en tête.
        process.arguments = ["-li", "-c", pathPrefix + commandLine]
        process.currentDirectoryURL = directory
        // Pas d'entrée standard : un .zshrc qui attendrait une saisie ne doit
        // pas bloquer le lanceur.
        process.standardInput = FileHandle.nullDevice

        let pipe = Pipe()
        process.standardOutput = pipe
        process.standardError = pipe

        do {
            try process.run()
            // Lire AVANT d'attendre la fin : le tampon d'un pipe est limité
            // (~64 Ko). Si on attend d'abord, une sortie volumineuse bloque le
            // processus en écriture et le lanceur fige.
            let data = pipe.fileHandleForReading.readDataToEndOfFile()
            process.waitUntilExit()
            let output = String(decoding: data, as: UTF8.self)
            return ToolCommandResult(
                command: commandLine,
                success: process.terminationStatus == 0,
                status: process.terminationStatus,
                output: output
            )
        } catch {
            return ToolCommandResult(command: commandLine, success: false, status: -1, output: error.localizedDescription)
        }
    }

    static func shellQuote(_ value: String) -> String {
        "'" + value.replacingOccurrences(of: "'", with: "'\\''") + "'"
    }
}
