import SwiftUI
import AppKit

/// Mode « STM32 · CMSIS-Driver » : projet csolution avec les drivers CMSIS du
/// DFP Keil (framework Classic, RTE_Device.h réglé par le lanceur).
struct NewCMSISDriverProjectView: View {
    @Binding var directoryPath: String
    @State private var projectName: String = ""
    @State private var selectedDeviceID: String = NewCMSISDriverProjectView.devices.first!.id
    /// Options cochées (identifiants DriverOption) ; toutes par défaut.
    @State private var selection: Set<String> =
        Set(DriverBoard.forDevice(NewCMSISDriverProjectView.devices[0])?.options.map { $0.id } ?? [])
    /// Noyau temps réel : aucun (super-boucle), CMSIS-RTOS2 ou FreeRTOS natif.
    @State private var rtos: RTOSChoice = .none
    /// Base « GPIO seule » : main.c mono-broche en HAL, sans démo périphériques.
    @State private var gpioStarter: Bool = false
    @State private var projectURL: URL?
    @State private var statusMessage: String = ""
    @State private var log: String = ""
    @State private var isError: Bool = false
    @State private var isWorking: Bool = false

    /// F4 et F7 seulement : sur H7, les drivers CMSIS du DFP 2.x exigent CubeMX.
    static let devices = STM32PackCatalog.devices.filter { DriverBoard.forDevice($0) != nil }

    private var trimmedName: String { projectName.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var nameIsValid: Bool { CSolutionProjectCreator.isValidName(trimmedName) }

    private var selectedDevice: STM32PackDevice {
        Self.devices.first { $0.id == selectedDeviceID } ?? Self.devices[0]
    }

    /// Remarque sous les cases à cocher.
    private var optionsNote: String {
        guard let board = DriverBoard.forDevice(selectedDevice) else { return "" }
        let uartCount = board.options.filter { $0.kind == .uart }.count
        let uartNote = uartCount > 1 ? "Premier UART coché = console printf, second = écho. " : ""
        return uartNote + "Toujours inclus : " + board.ledSummary + ", temps système 1 ms (HAL)."
    }

    private func binding(for id: String) -> Binding<Bool> {
        Binding(get: { selection.contains(id) },
                set: { on in if on { selection.insert(id) } else { selection.remove(id) } })
    }

    var body: some View {
        let board = DriverBoard.forDevice(selectedDevice)
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                VStack(alignment: .leading, spacing: 5) {
                    Text("Nom du projet")
                    TextField("demo_drivers", text: $projectName)
                        .textFieldStyle(.roundedBorder)
                }
                VStack(alignment: .leading, spacing: 5) {
                    Text("Cible")
                    Picker("", selection: $selectedDeviceID) {
                        ForEach(Self.devices) { device in
                            Text(device.displayName).tag(device.id)
                        }
                    }
                    .labelsHidden()
                    .pickerStyle(.menu)
                }
            }

            if !trimmedName.isEmpty && !nameIsValid {
                Text(CSolutionProjectCreator.nameRule)
                    .font(.caption)
                    .foregroundColor(.orange)
                    .fixedSize(horizontal: false, vertical: true)
            }

            VStack(alignment: .leading, spacing: 4) {
                Text("Périphériques de la démo")
                ForEach(board?.options ?? []) { option in
                    featureToggle(option.title, isOn: binding(for: option.id),
                                  detail: option.detail + (option.kind == .adc ? "  (HAL)" : ""))
                }
                Text(optionsNote)
                    .font(.caption)
                    .foregroundColor(.secondary)
            }
            .disabled(gpioStarter)
            .opacity(gpioStarter ? 0.45 : 1)

            VStack(alignment: .leading, spacing: 4) {
                Toggle("Base GPIO seule (1 broche, HAL)", isOn: $gpioStarter)
                    .disabled(isWorking || projectURL != nil)
                if gpioStarter {
                    Text("Projet minimal : aucun driver CMSIS ni réglage RTE_Device.h, juste la HAL GPIO (toujours incluse) et le stm32\(selectedDevice.family.lowercased())xx_hal_conf.h fourni. Le main.c configure une sortie TOR et la fait clignoter (PI1/LD1 sur F7, PD12 sur F4), à adapter. Les périphériques cochés ci-dessus sont ignorés ; le noyau temps réel choisi s'applique.")
                        .font(.caption)
                        .foregroundColor(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }

            VStack(alignment: .leading, spacing: 4) {
                Picker("Noyau temps réel", selection: $rtos) {
                    ForEach(RTOSChoice.allCases) { choice in
                        Text(choice.label).tag(choice)
                    }
                }
                .pickerStyle(.menu)
                .disabled(isWorking || projectURL != nil)
                if rtos.isOn {
                    Text("Pack ARM::CMSIS-FreeRTOS : noyau, heap_4, configuration (\(rtos.label)) et TIM6 pour le temps système HAL (le SysTick revient au noyau). La démo crée des tâches LED/UART/ADC puis démarre l'ordonnanceur ; FreeRTOSConfig.h réglable dans RTE/.")
                        .font(.caption)
                        .foregroundColor(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }

            Text("Composants Keil::CMSIS Driver et STM32Cube HAL ajoutés au cproject.yml, update-rte, puis périphériques et broches activés dans RTE_Device.h (DMA désactivé). Framework Classic, sans CubeMX. DFP : \(selectedDevice.pinnedPack).")
                .font(.caption)
                .foregroundColor(.secondary)
                .fixedSize(horizontal: false, vertical: true)

            if !statusMessage.isEmpty {
                Text(statusMessage)
                    .foregroundColor(isError ? .red : .green)
                    .font(.callout)
                    .fixedSize(horizontal: false, vertical: true)
            }

            if !log.isEmpty {
                TextEditor(text: .constant(log))
                    .font(.system(.caption, design: .monospaced))
                    .frame(minHeight: 160, maxHeight: .infinity)
                    .overlay(RoundedRectangle(cornerRadius: 5).stroke(Color.secondary.opacity(0.25)))
            }

            HStack {
                if let url = projectURL {
                    Button("Nouveau projet") { reset() }
                    Spacer()
                    Button("Ouvrir le dossier") { NSWorkspace.shared.open(url) }
                    Button("Ouvrir dans VS Code") { openProject(url) }
                        .keyboardShortcut(.defaultAction)
                } else {
                    Spacer()
                    Button(isWorking ? "Création…" : "Créer et préparer") { create() }
                        .keyboardShortcut(.defaultAction)
                        .disabled(isWorking || !nameIsValid)
                }
                if isWorking { ProgressView().controlSize(.small) }
            }
        }
        .onValueChange(of: selectedDeviceID) {
            reset()
            selection = Set(DriverBoard.forDevice(selectedDevice)?.options.map { $0.id } ?? [])
        }
    }

    private func featureToggle(_ title: String, isOn: Binding<Bool>, detail: String?) -> some View {
        HStack(spacing: 8) {
            Toggle(title, isOn: isOn)
                .frame(width: 120, alignment: .leading)
            Text(detail ?? "")
                .font(.caption)
                .foregroundColor(.secondary)
        }
        .disabled(isWorking || projectURL != nil)
    }

    private func reset() {
        projectURL = nil
        log = ""
        statusMessage = ""
        isError = false
    }

    private func create() {
        let name = trimmedName
        guard nameIsValid else { return }
        isWorking = true
        isError = false
        log = ""
        statusMessage = "Création du projet…"

        let device = selectedDevice
        let chosen = selection
        let chosenRTOS = rtos
        let gpioOnly = gpioStarter
        let directoryURL = URL(fileURLWithPath: directoryPath, isDirectory: true)
        DispatchQueue.global(qos: .userInitiated).async {
            do {
                let result = try CMSISDriverProjectCreator.create(projectName: name, device: device, selection: chosen,
                                                                  rtos: chosenRTOS, gpioStarter: gpioOnly, in: directoryURL) { step in
                    DispatchQueue.main.async { statusMessage = step }
                }
                DispatchQueue.main.async {
                    projectURL = result.projectURL
                    isWorking = false
                    isError = !result.preparation.success
                    log = result.preparation.log
                    if result.preparation.success {
                        statusMessage = "✅ Projet créé. " + result.preparation.summary
                            + " Ouvre-le dans VS Code pour compiler et flasher."
                    } else {
                        statusMessage = "Projet créé, mais préparation incomplète : " + result.preparation.summary
                    }
                }
            } catch {
                DispatchQueue.main.async {
                    isWorking = false
                    isError = true
                    statusMessage = error.localizedDescription
                }
            }
        }
    }

    private func openProject(_ url: URL) {
        if !LauncherActions.openInVSCode(url) {
            isError = true
            statusMessage = LauncherActions.vscodeMissingMessage
        }
    }
}
