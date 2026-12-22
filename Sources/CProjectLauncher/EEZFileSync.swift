import Foundation

/// Tient à jour le groupe « UI (EEZ Studio) » du cproject.yml : csolution
/// n'accepte pas de jokers dans les listes de fichiers, et EEZ Studio écrit un
/// fichier .c par image (eez/images) et par police (eez/fonts). Appelé par
/// « Préparer » pour les projets LVGL qui ont un dossier eez/.
enum EEZFileSync {

    /// Fichiers .c de eez/, eez/images et eez/fonts, chemins relatifs au
    /// projet (« eez/ui.c »…), triés.
    static func generatedSources(root: URL) -> [String] {
        let fm = FileManager.default
        var files: [String] = []
        for folder in ["eez", "eez/images", "eez/fonts"] {
            let names = (try? fm.contentsOfDirectory(atPath: root.appendingPathComponent(folder).path)) ?? []
            files += names.filter { $0.hasSuffix(".c") && !$0.hasPrefix(".") }.map { "\(folder)/\($0)" }
        }
        return files.sorted()
    }

    /// cproject.yml du projet : celui qui porte le nom du dossier, sinon le premier.
    static func cprojectURL(root: URL) -> URL? {
        let names = ((try? FileManager.default.contentsOfDirectory(atPath: root.path)) ?? [])
            .filter { $0.hasSuffix(".cproject.yml") }
            .sorted()
        let preferred = "\(root.lastPathComponent).cproject.yml"
        guard let name = names.contains(preferred) ? preferred : names.first else { return nil }
        return root.appendingPathComponent(name)
    }

    /// Met à jour le groupe entre les repères. Renvoie les lignes du journal.
    static func sync(root: URL) -> [String] {
        guard let url = cprojectURL(root: root),
              let text = try? String(contentsOf: url, encoding: .utf8) else {
            return ["⚠️ EEZ Studio : cproject.yml introuvable"]
        }
        var lines = text.components(separatedBy: "\n")
        let start = LVGLTemplates.eezGroupStart.trimmingCharacters(in: .whitespaces)
        let end = LVGLTemplates.eezGroupEnd.trimmingCharacters(in: .whitespaces)
        guard let first = lines.firstIndex(where: { $0.trimmingCharacters(in: .whitespaces) == start }),
              let last = lines[first...].firstIndex(where: { $0.trimmingCharacters(in: .whitespaces) == end }) else {
            return ["⚠️ EEZ Studio : repères « >>> EEZ Studio » / « <<< EEZ Studio » absents de \(url.lastPathComponent) : "
                    + "ajoute à la main les fichiers .c de eez/ au cproject.yml."]
        }

        let files = generatedSources(root: root)
        let block = LVGLTemplates.eezGroupLines(files: files)
        let current = Array(lines[first...last])
        let previous = Set(current.compactMap { line -> String? in
            let trimmed = line.trimmingCharacters(in: .whitespaces)
            return trimmed.hasPrefix("- file: ./") ? String(trimmed.dropFirst("- file: ./".count)) : nil
        })

        var log = ["# \(url.lastPathComponent) : groupe UI (EEZ Studio)"]
        if current == block {
            log.append("\(files.count) fichiers de eez/ (déjà à jour)")
            return log
        }
        lines.replaceSubrange(first...last, with: block)
        do {
            try lines.joined(separator: "\n").write(to: url, atomically: true, encoding: .utf8)
        } catch {
            return log + ["⚠️ écriture impossible : \(error.localizedDescription)"]
        }
        let added = files.filter { !previous.contains($0) }
        let removed = previous.subtracting(files).sorted()
        if !added.isEmpty { log.append("ajoutés : " + added.joined(separator: ", ")) }
        if !removed.isEmpty { log.append("retirés (absents du disque) : " + removed.joined(separator: ", ")) }
        log.append("\(files.count) fichiers de eez/ dans le groupe")
        return log
    }
}
