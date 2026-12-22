import Foundation

enum CSolutionProjectError: LocalizedError {
    case emptyName
    case invalidName(String)
    case invalidDirectory
    case alreadyExists(String)
    case fileSystem(String)

    var errorDescription: String? {
        switch self {
        case .emptyName: return "Le nom du projet ne peut pas être vide."
        case .invalidName(let name): return "Nom de projet invalide : « \(name) ».\n\(CSolutionProjectCreator.nameRule)"
        case .invalidDirectory: return "Le dossier choisi n'existe pas ou n'est pas accessible."
        case .alreadyExists(let path): return "Un dossier existe déjà à cet emplacement :\n\(path)"
        case .fileSystem(let msg): return "Erreur lors de l'écriture des fichiers : \(msg)"
        }
    }
}

struct CSolutionCreationResult {
    let projectURL: URL
    let preparation: CSolutionPreparationResult
}

/// Résultat de la préparation : RTE à jour et script de lien corrigé.
struct CSolutionPreparationResult {
    let success: Bool
    let summary: String
    let log: String
}

/// Crée et prépare des projets csolution. La compilation, le flash et le
/// débogage sont laissés à VS Code (extension Arm CMSIS Solution), qui lance
/// lui-même cbuild et génère sa base de compilation pour IntelliSense.
enum CSolutionProjectCreator {

    static let linkerScript = "patch-linker-script.sh"

    static var nameRule: String { LauncherActions.nameRule }

    /// Le nom sert de nom de dossier, de fichiers YAML et de `target-type`
    /// csolution : on le restreint à un jeu de caractères sûr partout.
    static func isValidName(_ name: String) -> Bool { LauncherActions.isValidName(name) }

    static func solutionFile(forProjectNamed name: String) -> String {
        "\(name).csolution.yml"
    }

    static func create(
        projectName: String,
        device: STM32PackDevice,
        in directory: URL,
        progress: @escaping (String) -> Void
    ) throws -> CSolutionCreationResult {
        let root = try createFiles(projectName: projectName, device: device, in: directory)
        let name = root.lastPathComponent
        let preparation = prepare(solutionFile: solutionFile(forProjectNamed: name), root: root, progress: progress)
        return CSolutionCreationResult(projectURL: root, preparation: preparation)
    }

    /// Prépare un projet : `csolution update-rte` puis correctif du script de
    /// lien (s'il existe). Idempotent : peut être relancé sans risque, par
    /// exemple après un changement de version de DFP ou la suppression de RTE/.
    static func prepare(
        solutionFile: String,
        root: URL,
        progress: @escaping (String) -> Void
    ) -> CSolutionPreparationResult {
        progress("Recherche de csolution…")
        guard let csolutionPath = ToolchainRunner.resolve("csolution") else {
            return CSolutionPreparationResult(
                success: false,
                summary: "csolution introuvable : fichiers créés, préparation non faite.",
                log: ToolchainRunner.notFoundHelp(for: "csolution")
            )
        }

        var log: [String] = ["# csolution : \(csolutionPath)"]

        if removeConnectUnderReset(solutionFile: solutionFile, root: root) {
            log.append("# \(solutionFile) : connect: under-reset retiré (incompatible avec pyOCD sur STM32F7)")
        }

        progress("Mise à jour du RTE…")
        let update = ToolchainRunner.run("csolution update-rte \(ToolchainRunner.shellQuote(solutionFile))", in: root)
        log += ["$ csolution update-rte \(solutionFile)", update.output]
        guard update.success else {
            return CSolutionPreparationResult(success: false,
                                              summary: "Échec de update-rte (code \(update.status)).",
                                              log: log.joined(separator: "\n"))
        }

        refreshLinkerScriptIfGenerated(in: root)
        if let patch = runScriptIfPresent(linkerScript, in: root, progress: "Correction du script de lien…", reporter: progress) {
            log += ["$ ./\(linkerScript)", patch.output]
            guard patch.success else {
                return CSolutionPreparationResult(success: false,
                                                  summary: "update-rte OK, mais correction du script de lien échouée (code \(patch.status)).",
                                                  log: log.joined(separator: "\n"))
            }
        }

        return CSolutionPreparationResult(success: true,
                                          summary: "RTE et script de lien prêts.",
                                          log: log.joined(separator: "\n"))
    }

    /// Retire `connect: under-reset`, ajouté par une version intermédiaire du
    /// lanceur : avec une cible décrite par le pack, pyOCD fait sa découverte
    /// pendant le reset, ce qui échoue sur STM32F7 (« Memory transfer fault
    /// … 0xe000ed78 »). Seules les solutions générées par le lanceur sont
    /// touchées. Renvoie true si le fichier a été modifié.
    @discardableResult
    static func removeConnectUnderReset(solutionFile: String, root: URL) -> Bool {
        let url = root.appendingPathComponent(solutionFile)
        guard let text = try? String(contentsOf: url, encoding: .utf8),
              text.contains("Généré par CProjectLauncher"),
              text.contains("connect: under-reset") else { return false }
        let removable: Set<String> = [
            "connect: under-reset",
            "# Connexion avec la puce maintenue en reset : le programme",
            "# présent en flash ne peut pas bloquer la sonde."
        ]
        let lines = text.components(separatedBy: "\n")
            .filter { !removable.contains($0.trimmingCharacters(in: .whitespaces)) }
        do {
            try lines.joined(separator: "\n").write(to: url, atomically: true, encoding: .utf8)
            return true
        } catch {
            return false
        }
    }

    /// Remplace le script de correction d'un projet créé par le launcher par la
    /// version courante (les anciennes versions ne gardaient pas la table des
    /// vecteurs). Un script écrit par l'utilisateur n'est jamais touché.
    private static func refreshLinkerScriptIfGenerated(in root: URL) {
        let url = root.appendingPathComponent(linkerScript)
        guard let current = try? String(contentsOf: url, encoding: .utf8),
              current.contains("Relancé automatiquement par le launcher"),
              current != CSolutionTemplates.patchLinkerScript else { return }
        try? CSolutionTemplates.patchLinkerScript.write(to: url, atomically: true, encoding: .utf8)
        try? FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: url.path)
    }

    /// Exécute un script du projet s'il existe (les projets non créés par le
    /// launcher n'en ont pas). Retourne nil si le script est absent.
    private static func runScriptIfPresent(
        _ script: String,
        in root: URL,
        progress message: String,
        reporter: (String) -> Void
    ) -> ToolCommandResult? {
        let url = root.appendingPathComponent(script)
        guard FileManager.default.fileExists(atPath: url.path) else { return nil }
        reporter(message)
        return ToolchainRunner.run("/bin/bash \(ToolchainRunner.shellQuote("./" + script))", in: root)
    }

    private static func createFiles(projectName: String, device: STM32PackDevice, in directory: URL) throws -> URL {
        let name = projectName.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !name.isEmpty else { throw CSolutionProjectError.emptyName }
        guard isValidName(name) else { throw CSolutionProjectError.invalidName(name) }

        var isDir: ObjCBool = false
        guard FileManager.default.fileExists(atPath: directory.path, isDirectory: &isDir), isDir.boolValue else {
            throw CSolutionProjectError.invalidDirectory
        }

        let root = directory.appendingPathComponent(name, isDirectory: true)
        guard !FileManager.default.fileExists(atPath: root.path) else {
            throw CSolutionProjectError.alreadyExists(root.path)
        }

        do {
            try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        } catch {
            throw CSolutionProjectError.fileSystem(error.localizedDescription)
        }

        let files: [(URL, String)] = [
            (root.appendingPathComponent(solutionFile(forProjectNamed: name)), CSolutionTemplates.csolution(device: device, projectName: name)),
            (root.appendingPathComponent("\(name).cproject.yml"), CSolutionTemplates.cproject(projectName: name)),
            (root.appendingPathComponent("main.c"), CSolutionTemplates.mainC(device: device)),
            (root.appendingPathComponent("syscalls.c"), CSolutionTemplates.syscallsC),
            (root.appendingPathComponent(".gitignore"), CSolutionTemplates.gitignore),
            (root.appendingPathComponent(linkerScript), CSolutionTemplates.patchLinkerScript),
            (root.appendingPathComponent("README.md"), CSolutionTemplates.readme(device: device, projectName: name))
        ]

        for (url, content) in files {
            do {
                try content.write(to: url, atomically: true, encoding: .utf8)
            } catch {
                try? FileManager.default.removeItem(at: root)
                throw CSolutionProjectError.fileSystem("\(url.lastPathComponent) : \(error.localizedDescription)")
            }
        }

        let scriptURL = root.appendingPathComponent(linkerScript)
        try? FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: scriptURL.path)
        return root
    }
}
