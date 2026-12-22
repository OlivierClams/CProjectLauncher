import Foundation

/// Écran de départ du projet LVGL.
enum LVGLScreen: String, CaseIterable, Identifiable {
    /// Écran d'exemple écrit en C (ui.c).
    case example
    /// Démo officielle LVGL « widgets ».
    case widgets
    /// Interface dessinée dans EEZ Studio (<nom>.eez-project, code dans eez/).
    case eez

    var id: String { rawValue }
}

/// Options de l'onglet « STM32 · LVGL ».
struct LVGLOptions {
    /// printf() sur USART1 (port COM virtuel du ST-LINK).
    var console = true
    /// Moniteur de performances LVGL (images/s et charge processeur).
    var perfMonitor = false
    /// Écran de départ.
    var screen: LVGLScreen = .example

    var widgetsDemo: Bool { screen == .widgets }
    var eez: Bool { screen == .eez }

    /// Étiquettes des blocs //@… des modèles C.
    var tags: Set<String> {
        var tags: Set<String> = []
        if console { tags.insert("CONSOLE") }
        if perfMonitor { tags.insert("PERF") }
        if widgetsDemo { tags.insert("WIDGETS") }
        if eez { tags.insert("EEZ") }
        return tags
    }
}

/// Crée un projet csolution pour la STM32F746G-DISCO avec FreeRTOS
/// (CMSIS-FreeRTOS, API CMSIS-RTOS2) et LVGL 9 (pack LVGL::lvgl) :
/// packs manquants installés par cpackget, update-rte, script de lien corrigé,
/// puis réglage des fichiers de configuration copiés par les packs.
enum LVGLProjectCreator {

    static let freeRTOSPack = "ARM::CMSIS-FreeRTOS@11.3.3"
    static let lvglPack = "LVGL::lvgl@9.6.0"

    /// Seule carte proposée : la seule des trois à avoir un écran.
    static var device: STM32PackDevice {
        STM32PackCatalog.devices.first { $0.family == "F7" } ?? STM32PackCatalog.devices[0]
    }

    static func create(
        projectName: String,
        options: LVGLOptions,
        in directory: URL,
        progress: @escaping (String) -> Void
    ) throws -> CSolutionCreationResult {
        let name = projectName.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !name.isEmpty else { throw CSolutionProjectError.emptyName }
        guard CSolutionProjectCreator.isValidName(name) else { throw CSolutionProjectError.invalidName(name) }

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

        let device = Self.device
        let solution = CSolutionProjectCreator.solutionFile(forProjectNamed: name)
        let script = CSolutionProjectCreator.linkerScript
        var files: [(String, String)] = [
            (solution, CSolutionTemplates.csolution(device: device, projectName: name,
                                                    extraPacks: [freeRTOSPack, lvglPack])),
            ("\(name).cproject.yml", LVGLTemplates.cproject(projectName: name, options: options)),
            ("syscalls.c", CSolutionTemplates.syscallsC),
            (".gitignore", CSolutionTemplates.gitignore),
            (script, CSolutionTemplates.patchLinkerScript),
            ("README.md", LVGLTemplates.readme(projectName: name, device: device, options: options))
        ]
        files += LVGLTemplates.sources(projectName: name, device: device, options: options)
        if options.eez {
            files.append((LVGLEEZProject.fileName(projectName: name), LVGLEEZProject.json(projectName: name)))
            // Dossiers des images et polices exportées par EEZ Studio.
            for folder in ["eez/images", "eez/fonts"] {
                try? FileManager.default.createDirectory(at: root.appendingPathComponent(folder),
                                                         withIntermediateDirectories: true)
            }
        }
        for (file, content) in files {
            do {
                let url = root.appendingPathComponent(file)
                try FileManager.default.createDirectory(at: url.deletingLastPathComponent(),
                                                        withIntermediateDirectories: true)
                try content.write(to: url, atomically: true, encoding: .utf8)
            } catch {
                try? FileManager.default.removeItem(at: root)
                throw CSolutionProjectError.fileSystem("\(file) : \(error.localizedDescription)")
            }
        }
        try? FileManager.default.setAttributes([.posixPermissions: 0o755],
                                               ofItemAtPath: root.appendingPathComponent(script).path)

        let preparation = prepare(solutionFile: solution, root: root, options: options, forceSettings: true,
                                  progress: progress)
        return CSolutionCreationResult(projectURL: root, preparation: preparation)
    }

    /// Prépare un projet LVGL : packs manquants, update-rte, script de lien,
    /// réglages des fichiers de configuration, puis vérification des
    /// dépendances. Utilisé à la création et par le bouton « Préparer ».
    ///
    /// `forceSettings` : à la création, tous les réglages sont appliqués ; pour
    /// un projet existant, un réglage n'est appliqué que si le fichier a encore
    /// la valeur d'origine du pack (fichier recréé après suppression de RTE/,
    /// par exemple) : une valeur modifiée à la main n'est jamais écrasée.
    static func prepare(
        solutionFile: String,
        root: URL,
        options: LVGLOptions = LVGLOptions(),
        forceSettings: Bool = false,
        progress: @escaping (String) -> Void
    ) -> CSolutionPreparationResult {
        var log: [String] = []

        // 1. Packs CMSIS-FreeRTOS et LVGL (et DFP) absents du cache local.
        let packs = PackInstaller.installMissing(solutionFile: solutionFile, root: root, progress: progress)
        log += packs.log
        guard packs.success else {
            return CSolutionPreparationResult(success: false, summary: packs.summary, log: log.joined(separator: "\n"))
        }

        // 2. update-rte + correctif du script de lien (comme les autres onglets).
        let base = CSolutionProjectCreator.prepare(solutionFile: solutionFile, root: root, progress: progress)
        log.append(base.log)
        guard base.success else {
            return CSolutionPreparationResult(success: false, summary: base.summary, log: log.joined(separator: "\n"))
        }

        // 3. Fichiers de configuration copiés par les packs dans RTE/.
        progress("Réglage de FreeRTOSConfig.h, lv_conf_cmsis.h et de la pile…")
        var settingsOK = true
        let effective = forceSettings ? options : detectedOptions(in: root)
        for group in settings(options: effective) {
            let outcome = group.apply(in: root, force: forceSettings)
            settingsOK = settingsOK && outcome.success
            log += outcome.log
        }
        log += ramReport(in: root)
        if effective.eez {
            log += EEZFileSync.sync(root: root)
        }

        // 4. Dépendances non résolues : simple rapport.
        progress("Vérification des dépendances…")
        let deps = ToolchainRunner.run("csolution list dependencies \(ToolchainRunner.shellQuote(solutionFile))", in: root)
        let depsText = deps.output.trimmingCharacters(in: .whitespacesAndNewlines)
        let depsOK = deps.success && !depsText.contains("MISSING") && !depsText.contains("SELECTABLE")
        log += ["$ csolution list dependencies \(solutionFile)", depsText.isEmpty ? "(aucune dépendance manquante)" : depsText]

        let summary: String
        switch (settingsOK, depsOK) {
        case (true, true):
            summary = "Packs, RTE, script de lien et configuration FreeRTOS/LVGL prêts."
        case (false, _):
            summary = "RTE prêt, mais certains réglages n'ont pas pu être faits : voir le journal et le README du projet."
        case (true, false):
            summary = "Configuration prête, mais csolution signale des composants manquants : voir le journal, puis clique Préparer."
        }
        return CSolutionPreparationResult(success: settingsOK && depsOK, summary: summary,
                                          log: log.joined(separator: "\n"))
    }

    /// Options d'un projet existant, déduites de ses fichiers : seul le
    /// moniteur de performances demande des réglages particuliers.
    static func detectedOptions(in root: URL) -> LVGLOptions {
        let lvPort = (try? String(contentsOf: root.appendingPathComponent("lv_port.c"), encoding: .utf8)) ?? ""
        let usesEEZ = FileManager.default.fileExists(atPath: root.appendingPathComponent("eez").path)
        return LVGLOptions(console: false, perfMonitor: lvPort.contains("vApplicationIdleHook"),
                           screen: usesEEZ ? .eez : .example)
    }

    /// Réglages des fichiers de configuration pour ces options.
    static func settings(options: LVGLOptions) -> [ConfigFileSettings] {
        var freeRTOS = [
            ConfigSetting(name: "configTOTAL_HEAP_SIZE", value: "((size_t)32768)", packDefault: "((size_t)8192)",
                          reason: "piles des tâches gui, app et dessin LVGL")
        ]
        var lvgl = [
            ConfigSetting(name: "LV_MEM_SIZE", value: "(1024*1024ul)", packDefault: "(128*1024ul)",
                          reason: "tas LVGL de 1 Mo"),
            ConfigSetting(name: "LV_MEM_ADR", value: "0xC0100000", packDefault: "0x0",
                          reason: "tas LVGL en SDRAM (LVGL_HEAP_ADDR de board.h)"),
            ConfigSetting(name: "LV_DRAW_THREAD_PRIO", value: "24", packDefault: "3",
                          reason: "tâche de dessin à la priorité de la tâche gui (osPriorityNormal)")
        ]
        if options.eez {
            lvgl.append(ConfigSetting(name: "LV_USE_PRIVATE_API", value: "1", packDefault: "0",
                                      reason: "structures internes utilisées par le code d'EEZ Studio"))
            // Toutes les tailles de Montserrat proposées par EEZ Studio : une
            // police non utilisée est retirée à l'édition de liens.
            for size in [8, 10, 12, 16, 18, 22, 28, 30, 32, 34, 36, 38, 40, 42, 44, 46, 48] {
                lvgl.append(ConfigSetting(name: "LV_FONT_MONTSERRAT_\(size)", value: "1", packDefault: "0",
                                          reason: "police proposée par EEZ Studio"))
            }
        }
        if options.perfMonitor {
            freeRTOS.append(ConfigSetting(name: "configUSE_IDLE_HOOK", value: "1", packDefault: "0",
                                          reason: "mesure de la charge processeur"))
            lvgl += [
                ConfigSetting(name: "LV_USE_SYSMON", value: "1", packDefault: "0", reason: "moniteur système"),
                ConfigSetting(name: "LV_USE_PERF_MONITOR", value: "1", packDefault: "0", reason: "images/s et charge"),
                ConfigSetting(name: "LV_OS_IDLE_PERCENT_CUSTOM", value: "1", packDefault: "0",
                              reason: "charge mesurée par lv_port.c")
            ]
        }
        return [
            ConfigFileSettings(fileName: "FreeRTOSConfig.h", settings: freeRTOS),
            ConfigFileSettings(fileName: "lv_conf_cmsis.h", settings: lvgl),
            ConfigFileSettings(fileName: "regions_\(device.deviceDirName).h", settings: [
                ConfigSetting(name: "__STACK_SIZE", value: "0x00000800", packDefault: "0x00000200",
                              reason: "pile principale : main() puis interruptions")
            ])
        ]
    }

    /// Taille de RAM0 (pile, tas C, variables) lue dans le fichier regions.
    private static func ramReport(in root: URL) -> [String] {
        let fileName = "regions_\(device.deviceDirName).h"
        guard let url = ConfigFileSettings.find(fileName, in: root),
              let editor = ConfigHeaderEditor(url: url),
              let size = editor.value(of: "__RAM0_SIZE"),
              let bytes = UInt64(size.replacingOccurrences(of: "0x", with: ""), radix: 16) else {
            return []
        }
        let base = editor.value(of: "__RAM0_BASE") ?? "?"
        var lines = ["RAM0 : \(base), \(bytes / 1024) Ko (variables, tas FreeRTOS de 32 Ko, pile et tas C)"]
        if bytes < 0x10000 {
            lines.append("⚠️ RAM0 < 64 Ko : réduis configTOTAL_HEAP_SIZE ou agrandis RAM0 dans \(fileName).")
        }
        return lines
    }
}

/// Une valeur à donner à un `#define` d'un fichier de configuration.
struct ConfigSetting {
    let name: String
    let value: String
    /// Valeur d'origine dans le fichier du pack.
    let packDefault: String
    /// Affiché dans le journal.
    let reason: String
}

/// Réglages d'un fichier de configuration copié par un pack dans RTE/.
struct ConfigFileSettings {
    let fileName: String
    let settings: [ConfigSetting]

    struct Outcome {
        let success: Bool
        let log: [String]
    }

    /// Cherche le fichier sous RTE/ (RTE/RTOS, RTE/LVGL, RTE/Device/<puce>…).
    /// Pour regions_<…>.h, tout fichier regions_*.h convient (son nom suit
    /// celui de la carte quand la solution en déclare une).
    static func find(_ fileName: String, in root: URL) -> URL? {
        let rte = root.appendingPathComponent("RTE", isDirectory: true)
        guard let enumerator = FileManager.default.enumerator(at: rte, includingPropertiesForKeys: nil) else {
            return nil
        }
        var fallback: URL?
        for case let url as URL in enumerator {
            let candidate = url.lastPathComponent
            if candidate == fileName { return url }
            if fallback == nil, fileName.hasPrefix("regions_"),
               candidate.hasPrefix("regions_"), candidate.hasSuffix(".h") {
                fallback = url
            }
        }
        return fallback
    }

    func apply(in root: URL, force: Bool) -> Outcome {
        guard let url = Self.find(fileName, in: root) else {
            return Outcome(success: false, log: ["⚠️ \(fileName) introuvable sous RTE/ (update-rte a-t-il réussi ?)"])
        }
        guard var editor = ConfigHeaderEditor(url: url) else {
            return Outcome(success: false, log: ["⚠️ \(fileName) illisible"])
        }
        let relative = url.path.replacingOccurrences(of: root.path + "/", with: "")
        var log = ["# \(relative)"]
        var success = true
        for setting in settings {
            guard let current = editor.value(of: setting.name) else {
                log.append("⚠️ \(setting.name) absent : à régler à la main (\(setting.value))")
                success = false
                continue
            }
            if ConfigHeaderEditor.same(current, setting.value) {
                log.append("\(setting.name) = \(setting.value) (déjà réglé)")
            } else if force || ConfigHeaderEditor.same(current, setting.packDefault) {
                editor.set(setting.name, to: setting.value)
                log.append("\(setting.name) = \(setting.value) : \(setting.reason)")
            } else {
                log.append("\(setting.name) laissé à \(current) (modifié à la main)")
            }
        }
        if editor.modified {
            do {
                try editor.write(to: url)
            } catch {
                return Outcome(success: false, log: log + ["Écriture de \(fileName) impossible : \(error.localizedDescription)"])
            }
        }
        return Outcome(success: success, log: log)
    }
}

/// Lit et modifie les `#define NOM valeur` d'un fichier d'en-tête, en
/// gardant l'encodage, les fins de ligne, l'indentation et un commentaire de
/// fin de ligne (les fichiers des packs sont souvent en CRLF ou Latin-1).
struct ConfigHeaderEditor {
    private var lines: [String]
    private let crlf: Bool
    private let encoding: String.Encoding
    private(set) var modified = false

    init?(url: URL) {
        guard let data = try? Data(contentsOf: url) else { return nil }
        let fileEncoding: String.Encoding = String(data: data, encoding: .utf8) != nil ? .utf8 : .isoLatin1
        guard let text = String(data: data, encoding: fileEncoding) else { return nil }
        let usesCRLF = text.contains("\r\n")
        encoding = fileEncoding
        crlf = usesCRLF
        lines = text.components(separatedBy: usesCRLF ? "\r\n" : "\n")
    }

    /// Indice, début (« #define NOM » + espaces), valeur et commentaire de la
    /// première ligne qui définit `name`.
    private func find(_ name: String) -> (index: Int, head: String, value: String, comment: String)? {
        let pattern = "^(\\s*#\\s*define\\s+" + NSRegularExpression.escapedPattern(for: name) + "\\s+)(.*)$"
        guard let regex = try? NSRegularExpression(pattern: pattern) else { return nil }
        for (index, line) in lines.enumerated() {
            let range = NSRange(line.startIndex..., in: line)
            guard let match = regex.firstMatch(in: line, range: range),
                  let headRange = Range(match.range(at: 1), in: line),
                  let restRange = Range(match.range(at: 2), in: line) else { continue }
            var rest = String(line[restRange])
            var comment = ""
            let markers = ["//", "/*"].compactMap { rest.range(of: $0)?.lowerBound }
            if let start = markers.min() {
                comment = String(rest[start...])
                rest = String(rest[..<start])
            }
            return (index, String(line[headRange]), rest.trimmingCharacters(in: .whitespaces), comment)
        }
        return nil
    }

    func value(of name: String) -> String? { find(name)?.value }

    mutating func set(_ name: String, to value: String) {
        guard let found = find(name) else { return }
        lines[found.index] = found.head + value + (found.comment.isEmpty ? "" : " " + found.comment)
        modified = true
    }

    func write(to url: URL) throws {
        let text = lines.joined(separator: crlf ? "\r\n" : "\n")
        guard let data = text.data(using: encoding) else { throw CocoaError(.fileWriteInapplicableStringEncoding) }
        try data.write(to: url, options: .atomic)
    }

    /// Compare deux valeurs sans tenir compte des espaces ni de la casse.
    static func same(_ a: String, _ b: String) -> Bool {
        func normalize(_ s: String) -> String { s.filter { !$0.isWhitespace }.lowercased() }
        return normalize(a) == normalize(b)
    }
}

/// Installe avec cpackget les packs de la solution absents du cache local
/// (CMSIS-FreeRTOS et LVGL ne sont pas installés par défaut).
enum PackInstaller {

    struct Result {
        let success: Bool
        let summary: String
        let log: [String]
    }

    static func installMissing(solutionFile: String, root: URL, progress: @escaping (String) -> Void) -> Result {
        progress("Recherche des packs manquants…")
        guard ToolchainRunner.resolve("csolution") != nil else {
            return Result(success: false, summary: "csolution introuvable : fichiers créés, préparation non faite.",
                          log: [ToolchainRunner.notFoundHelp(for: "csolution")])
        }
        let list = ToolchainRunner.run("csolution list packs \(ToolchainRunner.shellQuote(solutionFile)) -m", in: root)
        var log = ["$ csolution list packs \(solutionFile) -m", list.output.trimmingCharacters(in: .whitespacesAndNewlines)]
        let missing = packIDs(in: list.output)
        guard !missing.isEmpty else {
            log.append("(tous les packs sont installés)")
            return Result(success: true, summary: "Packs présents.", log: log)
        }

        guard let cpackget = ToolchainRunner.resolve("cpackget") else {
            return Result(success: false,
                          summary: "Packs manquants (\(missing.joined(separator: ", "))) et cpackget introuvable.",
                          log: log + [ToolchainRunner.notFoundHelp(for: "cpackget")])
        }
        log.append("# cpackget : \(cpackget)")

        var indexUpdated = false
        for pack in missing {
            progress("Téléchargement de \(pack)…")
            var result = add(pack, log: &log)
            if !result.success && !indexUpdated {
                // Index local trop ancien pour une version récente du pack.
                progress("Mise à jour de l'index des packs…")
                let update = ToolchainRunner.run("cpackget update-index", in: root)
                log += ["$ cpackget update-index", update.output.trimmingCharacters(in: .whitespacesAndNewlines)]
                indexUpdated = true
                progress("Téléchargement de \(pack)…")
                result = add(pack, log: &log)
            }
            guard result.success else {
                return Result(success: false,
                              summary: "Échec du téléchargement de \(pack) (code \(result.status)) : vérifie la connexion, ou installe-le avec « cpackget add \(pack) ».",
                              log: log)
            }
        }
        return Result(success: true, summary: "Packs installés.", log: log)
    }

    private static func add(_ pack: String, log: inout [String]) -> ToolCommandResult {
        // -a : accepte la licence incluse dans le pack (MIT pour LVGL et FreeRTOS).
        let result = ToolchainRunner.run("cpackget add -a \(ToolchainRunner.shellQuote(pack))", in: nil)
        log += ["$ cpackget add -a \(pack)", result.output.trimmingCharacters(in: .whitespacesAndNewlines)]
        return result
    }

    /// Identifiants de pack (« Vendeur::Nom@version ») en début de ligne.
    static func packIDs(in output: String) -> [String] {
        guard let regex = try? NSRegularExpression(pattern: "^\\s*([A-Za-z0-9_.-]+::[A-Za-z0-9_.-]+(@[^\\s()]+)?)") else {
            return []
        }
        var ids: [String] = []
        for line in output.components(separatedBy: .newlines) {
            let range = NSRange(line.startIndex..., in: line)
            if let match = regex.firstMatch(in: line, range: range),
               let idRange = Range(match.range(at: 1), in: line) {
                let id = String(line[idRange])
                if !ids.contains(id) { ids.append(id) }
            }
        }
        return ids
    }
}
