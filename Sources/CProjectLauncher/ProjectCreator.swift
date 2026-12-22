import Foundation

enum ProjectCreationError: LocalizedError {
    case emptyName
    case invalidName(String)
    case invalidDirectory
    case alreadyExists(String)
    case fileSystem(String)

    var errorDescription: String? {
        switch self {
        case .emptyName:
            return "Le nom du projet ne peut pas être vide."
        case .invalidName(let name):
            return "Nom de projet invalide : « \(name) ».\n\(LauncherActions.nameRule)"
        case .invalidDirectory:
            return "Le dossier choisi n'existe pas ou n'est pas accessible."
        case .alreadyExists(let path):
            return "Un dossier existe déjà à cet emplacement :\n\(path)"
        case .fileSystem(let msg):
            return "Erreur lors de l'écriture des fichiers : \(msg)"
        }
    }
}

/// Mode « Projet C » : programme C pour le Mac (clang via make, débogage lldb).
enum ProjectCreator {

    /// Crée l'arborescence minimale d'un projet C configuré pour VS Code,
    /// et retourne l'URL du dossier de projet créé.
    static func create(projectName: String, in directory: URL) throws -> URL {
        let name = projectName.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !name.isEmpty else { throw ProjectCreationError.emptyName }
        // Le nom sert de cible au Makefile et de nom d'exécutable : pas d'espace.
        guard LauncherActions.isValidName(name) else { throw ProjectCreationError.invalidName(name) }

        var isDir: ObjCBool = false
        guard FileManager.default.fileExists(atPath: directory.path, isDirectory: &isDir), isDir.boolValue else {
            throw ProjectCreationError.invalidDirectory
        }

        let projectURL = directory.appendingPathComponent(name, isDirectory: true)
        guard !FileManager.default.fileExists(atPath: projectURL.path) else {
            throw ProjectCreationError.alreadyExists(projectURL.path)
        }

        let vscodeURL = projectURL.appendingPathComponent(".vscode", isDirectory: true)
        do {
            try FileManager.default.createDirectory(at: vscodeURL, withIntermediateDirectories: true)
        } catch {
            throw ProjectCreationError.fileSystem(error.localizedDescription)
        }

        let files: [(URL, String)] = [
            (projectURL.appendingPathComponent("main.c"), Templates.mainC),
            (projectURL.appendingPathComponent("Makefile"), Templates.makefile(projectName: name)),
            (projectURL.appendingPathComponent(".gitignore"), Templates.gitignore(projectName: name)),
            (projectURL.appendingPathComponent("README.md"), Templates.readme(projectName: name)),
            (vscodeURL.appendingPathComponent("c_cpp_properties.json"), Templates.cCppProperties),
            (vscodeURL.appendingPathComponent("settings.json"), Templates.settingsJson),
            (vscodeURL.appendingPathComponent("tasks.json"), Templates.tasks),
            (vscodeURL.appendingPathComponent("launch.json"), Templates.launch(projectName: name))
        ]

        for (url, content) in files {
            do {
                try content.write(to: url, atomically: true, encoding: .utf8)
            } catch {
                throw ProjectCreationError.fileSystem("\(url.lastPathComponent) : \(error.localizedDescription)")
            }
        }

        return projectURL
    }
}
