import Foundation

enum ESP32ProjectError: LocalizedError {
    case invalidGPIO(Int, Int)
    case missingSSID

    var errorDescription: String? {
        switch self {
        case .invalidGPIO(let gpio, let max):
            return "GPIO \(gpio) invalide pour cette carte (0 à \(max))."
        case .missingSSID:
            return "Indique le nom du réseau Wi-Fi (SSID), ou décoche Wi-Fi."
        }
    }
}

/// Mode « ESP32 · PlatformIO » : projet ESP-IDF ou Arduino 3 compilé par PlatformIO
/// (extension PlatformIO IDE de VS Code). Rien n'est téléchargé ici : PlatformIO
/// installe la plateforme et le framework au premier build.
enum ESP32ProjectCreator {

    /// Fichiers du projet (chemin relatif, contenu).
    static func files(projectName: String, options: ESP32Options) -> [(String, String)] {
        if options.framework == .arduino {
            return ESP32ArduinoTemplates.files(projectName: projectName, options: options)
        }
        var files: [(String, String)] = [
            ("platformio.ini", ESP32Templates.platformioIni(projectName: projectName, options: options)),
            ("CMakeLists.txt", ESP32Templates.rootCMakeLists(projectName: projectName)),
            ("sdkconfig.defaults", ESP32Templates.sdkconfigDefaults(options: options)),
            (".gitignore", ESP32Templates.gitignore(options: options)),
            (".vscode/extensions.json", ESP32Templates.extensionsJSON),
            ("README.md", ESP32Templates.readme(projectName: projectName, options: options))
        ]
        files += ESP32Templates.sources(projectName: projectName, options: options)
        return files
    }

    static func create(projectName: String, options: ESP32Options, in directory: URL) throws -> URL {
        let name = projectName.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !name.isEmpty else { throw ProjectCreationError.emptyName }
        guard LauncherActions.isValidName(name) else { throw ProjectCreationError.invalidName(name) }
        guard (0...options.board.maxOutputGPIO).contains(options.ledGPIO) else {
            throw ESP32ProjectError.invalidGPIO(options.ledGPIO, options.board.maxOutputGPIO)
        }
        if options.framework == .espidf && options.wifi && options.wifiSSID.trimmingCharacters(in: .whitespaces).isEmpty {
            throw ESP32ProjectError.missingSSID
        }

        var isDir: ObjCBool = false
        guard FileManager.default.fileExists(atPath: directory.path, isDirectory: &isDir), isDir.boolValue else {
            throw ProjectCreationError.invalidDirectory
        }
        let root = directory.appendingPathComponent(name, isDirectory: true)
        guard !FileManager.default.fileExists(atPath: root.path) else {
            throw ProjectCreationError.alreadyExists(root.path)
        }

        for (file, content) in files(projectName: name, options: options) {
            do {
                let url = root.appendingPathComponent(file)
                try FileManager.default.createDirectory(at: url.deletingLastPathComponent(),
                                                        withIntermediateDirectories: true)
                try content.write(to: url, atomically: true, encoding: .utf8)
            } catch {
                try? FileManager.default.removeItem(at: root)
                throw ProjectCreationError.fileSystem("\(file) : \(error.localizedDescription)")
            }
        }
        return root
    }
}
