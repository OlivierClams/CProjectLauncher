import AppKit
import SwiftUI

/// Adaptation à la version de macOS : un seul lanceur de macOS 12 Monterey à
/// macOS 27 Golden Gate.
///
/// - `#available` choisit à l'exécution l'API récente (macOS 14+) ou l'ancienne.
/// - `#if compiler(>=5.9)` permet aussi de compiler avec les outils de Monterey
///   (Swift 5.7, SDK macOS 12), qui ne connaissent pas encore les API macOS 14.
enum MacOSCompat {
    /// true sur macOS 14 Sonoma ou plus récent (dont Golden Gate).
    static var isModernMacOS: Bool {
        ProcessInfo.processInfo.isOperatingSystemAtLeast(
            OperatingSystemVersion(majorVersion: 14, minorVersion: 0, patchVersion: 0))
    }

    /// Fenêtre redimensionnable : sur macOS 13+, SwiftUI n'impose à la fenêtre
    /// que la taille minimale du contenu (par défaut il imposerait aussi sa
    /// taille idéale, et la fenêtre reprendrait sa taille après chaque
    /// redimensionnement). Sur macOS 12, les limites min/max du `.frame` de
    /// ContentView suffisent.
    static func allowWindowResizing<Content: View>(_ hosting: NSHostingController<Content>) {
        #if compiler(>=5.9)
        if #available(macOS 13.0, *) {
            hosting.sizingOptions = [.minSize]
        }
        #endif
    }

    /// Met le lanceur au premier plan.
    static func activateApp() {
        #if compiler(>=5.9)
        if #available(macOS 14.0, *) {
            NSApp.activate()
        } else {
            NSApp.activate(ignoringOtherApps: true)
        }
        #else
        NSApp.activate(ignoringOtherApps: true)
        #endif
    }
}

extension View {
    /// `.onChange` adapté au système : forme sans paramètre sur macOS 14+,
    /// forme historique `{ _ in }` sur macOS 12 et 13.
    @ViewBuilder
    func onValueChange<V: Equatable>(of value: V, perform action: @escaping () -> Void) -> some View {
        #if compiler(>=5.9)
        if #available(macOS 14.0, *) {
            self.onChange(of: value) { action() }
        } else {
            self.onChange(of: value) { _ in action() }
        }
        #else
        self.onChange(of: value) { _ in action() }
        #endif
    }
}
