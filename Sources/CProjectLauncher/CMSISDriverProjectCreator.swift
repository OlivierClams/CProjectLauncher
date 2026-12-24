import Foundation

/// Crée un projet csolution qui utilise les composants CMSIS-Driver du DFP
/// Keil (framework Classic) : composants dans le cproject.yml, update-rte,
/// réglage de RTE_Device.h, main.c de démonstration.
enum CMSISDriverProjectCreator {

    static func create(
        projectName: String,
        device: STM32PackDevice,
        selection: Set<String>,
        rtos: RTOSChoice = .none,
        gpioStarter: Bool = false,
        in directory: URL,
        progress: @escaping (String) -> Void
    ) throws -> CSolutionCreationResult {
        let name = projectName.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !name.isEmpty else { throw CSolutionProjectError.emptyName }
        guard CSolutionProjectCreator.isValidName(name) else { throw CSolutionProjectError.invalidName(name) }
        guard let board = DriverBoard.forDevice(device) else {
            throw CSolutionProjectError.fileSystem("CMSIS-Driver n'est proposé que pour la F4 et la F7.")
        }
        // Base « GPIO seule » : pas de drivers CMSIS ni de réglage RTE_Device.h,
        // juste la HAL (toujours présente) et un main.c mono-broche.
        let options = gpioStarter ? [] : board.selected(selection)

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

        let solution = CSolutionProjectCreator.solutionFile(forProjectNamed: name)
        let script = CSolutionProjectCreator.linkerScript
        var files: [(String, String)] = [
            (solution, CSolutionTemplates.csolution(device: device, projectName: name)),
            ("\(name).cproject.yml", CMSISDriverTemplates.cproject(projectName: name, options: options, rtos: rtos)),
            ("main.c", (gpioStarter
                        ? CMSISDriverTemplates.gpioStarterMainC(projectName: name, device: device, rtos: rtos)
                        : CMSISDriverTemplates.mainC(projectName: name, device: device, board: board, options: options, rtos: rtos)) + "\n"),
            ("syscalls.c", CSolutionTemplates.syscallsC),
            (".gitignore", CSolutionTemplates.gitignore),
            (script, CSolutionTemplates.patchLinkerScript),
            ("README.md", CMSISDriverTemplates.readme(projectName: name, device: device, board: board, options: options, rtos: rtos))
        ]
        // FreeRTOS : base de temps HAL sur TIM6 (le SysTick revient au noyau).
        if rtos.isOn {
            files.append(("stm32_hal_timebase_tim6.c",
                          CMSISDriverTemplates.timebaseTIM6C(halHeader: "stm32\(device.family.lowercased())xx_hal.h") + "\n"))
            files.append(("freertos_hooks.c", CMSISDriverTemplates.freeRTOSHooksC() + "\n"))
        }
        for (file, content) in files {
            do {
                try content.write(to: root.appendingPathComponent(file), atomically: true, encoding: .utf8)
            } catch {
                try? FileManager.default.removeItem(at: root)
                throw CSolutionProjectError.fileSystem("\(file) : \(error.localizedDescription)")
            }
        }
        try? FileManager.default.setAttributes([.posixPermissions: 0o755],
                                               ofItemAtPath: root.appendingPathComponent(script).path)

        // 1. update-rte + correctif du script de lien (comme l'onglet CMSIS-Toolbox).
        let preparation = CSolutionProjectCreator.prepare(solutionFile: solution, root: root, progress: progress)
        guard preparation.success else {
            return CSolutionCreationResult(projectURL: root, preparation: preparation)
        }
        var log = [preparation.log]

        // 2. RTE_Device.h : périphériques, broches, DMA désactivé.
        var rteOK = true
        if options.contains(where: { $0.kind != .adc }) {
            progress("Réglage de RTE_Device.h…")
            let rteURL = root.appendingPathComponent("RTE/Device/\(device.deviceDirName)/RTE_Device.h")
            let outcome = RTEDeviceConfigurator.configure(fileAt: rteURL, options: options)
            rteOK = outcome.success
            log.append("# RTE/Device/\(device.deviceDirName)/RTE_Device.h")
            log += outcome.log
        }

        // 2b. FreeRTOS natif : le template générique du pack est incomplet pour
        // Cortex-M (priorités à 0, handlers non routés, tas 4096) → la démo ne
        // démarre pas (seule la bannière sort). On corrige le fichier RTE (déjà
        // copié, non réécrit par update-rte). La variante CMSIS-RTOS2 a une config
        // correcte d'origine : on n'y touche pas.
        if rtos == .freertosNative {
            progress("Correction de FreeRTOSConfig.h (natif)…")
            // Fréquence réelle du cœur après system_clock_config() : F7 → 216 MHz,
            // F4 → 168 MHz. Le template fige configCPU_CLOCK_HZ à 20 MHz, ce qui
            // rend le SysTick ~10× trop rapide (LD1 et vTaskDelay faux).
            let cpuHz = device.family == "F7" ? 216_000_000 : 168_000_000
            // 12 Ko : jusqu'à 6 tâches (battement + une par périphérique) + idle + timer.
            patchNativeFreeRTOSConfig(root: root, heapBytes: 12288, cpuHz: cpuHz, log: &log)
        }

        // 3. Dépendances non résolues (composant HAL manquant…) : simple rapport.
        progress("Vérification des dépendances…")
        let deps = ToolchainRunner.run("csolution list dependencies \(ToolchainRunner.shellQuote(solution))", in: root)
        let depsText = deps.output.trimmingCharacters(in: .whitespacesAndNewlines)
        let depsOK = deps.success && !depsText.contains("MISSING") && !depsText.contains("SELECTABLE")
        log += ["$ csolution list dependencies \(solution)", depsText.isEmpty ? "(aucune dépendance manquante)" : depsText]

        let summary: String
        switch (rteOK, depsOK) {
        case (true, true):
            summary = "RTE, script de lien et RTE_Device.h prêts."
        case (false, _):
            summary = "RTE prêt, mais RTE_Device.h n'a pas pu être entièrement réglé : voir le journal, puis règle-le à la main (assistant de configuration de VS Code)."
        case (true, false):
            summary = "RTE_Device.h réglé, mais csolution signale des composants manquants : ajoute-les au cproject.yml (voir le journal) puis clique Préparer."
        }
        return CSolutionCreationResult(
            projectURL: root,
            preparation: CSolutionPreparationResult(success: rteOK && depsOK, summary: summary,
                                                    log: log.joined(separator: "\n"))
        )
    }

    /// Corrige le `FreeRTOSConfig.h` **natif** copié sous RTE/. Le template
    /// générique du pack est incomplet pour Cortex-M :
    ///   1. `configTOTAL_HEAP_SIZE` = 4096 → trop petit (3 tâches + idle + timer) ;
    ///   2. `configKERNEL/MAX_SYSCALL_INTERRUPT_PRIORITY` = 0 → valeurs invalides,
    ///      le `configASSERT` du port boucle à l'infini ;
    ///   3. les handlers SVC/PendSV/SysTick ne sont pas routés sur les vecteurs.
    /// Sans ces 3 corrections, la démo ne démarre pas (seule la bannière sort).
    /// Le fichier n'est pas réécrit par update-rte, donc l'édition est conservée.
    /// STM32F4 et F7 ont 4 bits de priorité NVIC : (15<<4) et (5<<4) conviennent.
    private static func patchNativeFreeRTOSConfig(root: URL, heapBytes: Int, cpuHz: Int, log: inout [String]) {
        let rteDir = root.appendingPathComponent("RTE")
        guard let en = FileManager.default.enumerator(at: rteDir, includingPropertiesForKeys: nil) else {
            log.append("# FreeRTOSConfig.h introuvable (config non corrigée)"); return
        }
        var target: URL?
        for case let u as URL in en where u.lastPathComponent == "FreeRTOSConfig.h" { target = u; break }
        guard let url = target, let data = try? Data(contentsOf: url) else {
            log.append("# FreeRTOSConfig.h introuvable (config non corrigée)"); return
        }
        let enc: String.Encoding = String(data: data, encoding: .utf8) != nil ? .utf8 : .isoLatin1
        guard var text = String(data: data, encoding: enc) else { return }
        var notes: [String] = []

        // Remplace la valeur d'un #define si une condition sur la valeur actuelle est remplie.
        func setDefine(_ name: String, to newValue: String, when predicate: (String) -> Bool, label: String) {
            guard let re = try? NSRegularExpression(pattern: "(#define\\s+\(name)\\s+)([^\\r\\n]*)") else { return }
            let range = NSRange(text.startIndex..., in: text)
            guard let m = re.firstMatch(in: text, range: range),
                  let whole = Range(m.range, in: text),
                  let headRange = Range(m.range(at: 1), in: text),
                  let valRange = Range(m.range(at: 2), in: text) else { return }
            let current = String(text[valRange]).trimmingCharacters(in: .whitespaces)
            guard predicate(current) else { return }
            text.replaceSubrange(whole, with: String(text[headRange]) + newValue)
            notes.append(label)
        }

        // 1. Tas : remonte si strictement inférieur.
        setDefine("configTOTAL_HEAP_SIZE", to: "((size_t)\(heapBytes))",
                  when: { (Int($0.filter { $0.isNumber }) ?? 0) < heapBytes },
                  label: "tas -> \(heapBytes) o")
        // 1b. Fréquence CPU : le template fige 20 MHz → SysTick ~10× trop rapide.
        // On met la fréquence réelle (seulement si une mauvaise valeur numérique est
        // figée ; on laisse une expression comme (SystemCoreClock) intacte).
        setDefine("configCPU_CLOCK_HZ", to: "( \(cpuHz)UL )",
                  when: { let v = Int($0.filter { $0.isNumber }) ?? 0; return v != 0 && v != cpuHz },
                  label: "CPU \(cpuHz / 1_000_000) MHz")
        // 2. Priorités : corrige la valeur placeholder 0 (laisse une valeur déjà réglée).
        setDefine("configKERNEL_INTERRUPT_PRIORITY", to: "(15 << 4)",
                  when: { (Int($0.filter { $0.isNumber }) ?? 0) == 0 }, label: "KERNEL prio")
        setDefine("configMAX_SYSCALL_INTERRUPT_PRIORITY", to: "(5 << 4)",
                  when: { (Int($0.filter { $0.isNumber }) ?? 0) == 0 }, label: "MAX_SYSCALL prio")

        // 3. Routage des handlers Cortex-M vers les fonctions du port (absent du
        // template). Attention : le template MENTIONNE « vPortSVCHandler » dans un
        // commentaire, donc on cherche le #define, pas juste le mot.
        if text.range(of: "#define\\s+vPortSVCHandler", options: .regularExpression) == nil {
            let mapping = """

            /* Routage des handlers Cortex-M (ajouté par CProjectLauncher ;
             * le template natif du pack ne le fait pas). */
            #define vPortSVCHandler     SVC_Handler
            #define xPortPendSVHandler  PendSV_Handler
            #define xPortSysTickHandler SysTick_Handler

            """
            if let endif = text.range(of: "#endif", options: .backwards) {
                text.replaceSubrange(endif.lowerBound..<endif.lowerBound, with: mapping)
                notes.append("handlers SVC/PendSV/SysTick")
            }
        }

        if notes.isEmpty {
            log.append("# FreeRTOSConfig.h : déjà conforme, rien à corriger")
        } else if let out = text.data(using: enc) {
            try? out.write(to: url, options: .atomic)
            log.append("# FreeRTOSConfig.h corrigé (\(url.lastPathComponent)) : " + notes.joined(separator: ", "))
        }
    }
}
