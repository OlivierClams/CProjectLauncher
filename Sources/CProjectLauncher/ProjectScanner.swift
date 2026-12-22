import Foundation

/// Type d'un projet détecté dans le dossier parcouru.
enum ProjectKind: String {
    case plainC = "C (Mac)"
    case stm32Makefile = "STM32 · Makefile"
    case stm32CSolution = "STM32 · CMSIS-Toolbox"
    case stm32CMSISDriver = "STM32 · CMSIS-Driver"
    case stm32LVGL = "STM32 · LVGL"
    case esp32PlatformIO = "ESP32 · PlatformIO"
    case esp32Arduino = "ESP32 · Arduino"
}

/// Un projet existant détecté dans le dossier parcouru.
struct ExistingProject: Identifiable, Hashable {
    let id: String           // chemin complet, unique
    let name: String
    let url: URL
    let kind: ProjectKind
    /// Nom réel du *.csolution.yml (projets CMSIS-Toolbox uniquement).
    let solutionFile: String?
    let lastModified: Date?
}

enum ProjectScanner {

    /// Liste les sous-dossiers immédiats de `directory` qui ressemblent à un
    /// projet : *.csolution.yml (CMSIS-Toolbox), Drivers/CMSIS ou Core/Src/main.c
    /// (STM32 Makefile), platformio.ini (ESP32), main.c, Makefile ou .vscode (C pour Mac).
    static func scan(directory: URL) -> [ExistingProject] {
        let fm = FileManager.default
        guard let entries = try? fm.contentsOfDirectory(
            at: directory,
            includingPropertiesForKeys: [.isDirectoryKey, .contentModificationDateKey],
            options: [.skipsHiddenFiles]
        ) else { return [] }

        var results: [ExistingProject] = []

        for entry in entries {
            guard (try? entry.resourceValues(forKeys: [.isDirectoryKey]))?.isDirectory == true else { continue }
            let contents = (try? fm.contentsOfDirectory(atPath: entry.path)) ?? []
            let has = { (path: String) in fm.fileExists(atPath: entry.appendingPathComponent(path).path) }

            let solutions = contents.filter { $0.hasSuffix(".csolution.yml") }.sorted()
            let kind: ProjectKind
            var solutionFile: String? = nil

            if !solutions.isEmpty {
                // Projet LVGL : un cproject.yml qui déclare un composant LVGL ;
                // projet CMSIS-Driver : un composant « CMSIS Driver ».
                let cprojects = contents.filter { $0.hasSuffix(".cproject.yml") }.map { file in
                    (try? String(contentsOf: entry.appendingPathComponent(file), encoding: .utf8)) ?? ""
                }
                if cprojects.contains(where: { $0.contains("LVGL::") }) {
                    kind = .stm32LVGL
                } else if cprojects.contains(where: { $0.contains("CMSIS Driver:") }) {
                    kind = .stm32CMSISDriver
                } else {
                    kind = .stm32CSolution
                }
                // S'il y en a plusieurs, on préfère celui qui porte le nom du dossier.
                let preferred = "\(entry.lastPathComponent).csolution.yml"
                solutionFile = solutions.contains(preferred) ? preferred : solutions[0]
            } else if has("platformio.ini") {
                // Avant « C (Mac) » : il a aussi un .vscode.
                let ini = (try? String(contentsOf: entry.appendingPathComponent("platformio.ini"),
                                       encoding: .utf8)) ?? ""
                let arduino = ini.range(of: #"(?m)^\s*framework\s*=\s*arduino"#,
                                        options: .regularExpression) != nil
                kind = arduino ? .esp32Arduino : .esp32PlatformIO
            } else if has("Drivers/CMSIS") || has("Core/Src/main.c") {
                kind = .stm32Makefile
            } else if has(".vscode") || has("main.c") || has("Makefile") {
                kind = .plainC
            } else {
                continue
            }

            let modified = (try? entry.resourceValues(forKeys: [.contentModificationDateKey]))?.contentModificationDate
            results.append(ExistingProject(
                id: entry.path,
                name: entry.lastPathComponent,
                url: entry,
                kind: kind,
                solutionFile: solutionFile,
                lastModified: modified
            ))
        }

        return results.sorted {
            ($0.lastModified ?? .distantPast) > ($1.lastModified ?? .distantPast)
        }
    }
}
