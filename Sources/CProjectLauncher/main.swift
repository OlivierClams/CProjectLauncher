import Cocoa
import SwiftUI

final class AppDelegate: NSObject, NSApplicationDelegate {
    private var window: NSWindow!
    private static let frameName = "CProjectLauncherMainWindow"

    func applicationDidFinishLaunching(_ notification: Notification) {
        LauncherDefaults.ensureProjectsDirectoryExists()
        let hosting = NSHostingController(rootView: ContentView())
        MacOSCompat.allowWindowResizing(hosting)
        let w = NSWindow(contentViewController: hosting)
        w.title = "CProjectLauncher"
        w.styleMask = [.titled, .closable, .miniaturizable, .resizable]
        // Taille de départ : 920 points de large, hauteur du contenu. La taille
        // minimale (celle du contenu de l'onglet) est imposée par SwiftUI.
        let fitting = hosting.view.fittingSize
        w.setContentSize(NSSize(width: max(920, fitting.width), height: fitting.height))
        // Taille et position mémorisées d'un lancement à l'autre.
        if !w.setFrameUsingName(Self.frameName) { w.center() }
        w.setFrameAutosaveName(Self.frameName)
        window = w
        window.makeKeyAndOrderFront(nil)
        MacOSCompat.activateApp()
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
