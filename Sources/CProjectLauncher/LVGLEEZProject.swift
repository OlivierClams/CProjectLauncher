import Foundation

/// Projet EEZ Studio (`<nom>.eez-project`) prêt pour la STM32F746G-DISCO :
/// LVGL 9.5, écran 480 x 272 en 16 bits, code généré dans `eez/` avec
/// `#include <lvgl.h>` (forme attendue par le pack LVGL), images et polices
/// dans `eez/images` et `eez/fonts`. L'écran « Main » contient un titre, un
/// bouton « LED LD1 » relié à l'action native `toggle_led` (définie dans
/// ui_actions.c) et un texte d'aide : les mêmes que les fichiers provisoires
/// de eez/, pour que le premier Build ne change rien à l'écran.
enum LVGLEEZProject {

    /// Version de LVGL déclarée dans le projet EEZ : la plus récente que
    /// connaît EEZ Studio 0.29 (le projet utilise LVGL 9.6, compatible).
    static let lvglVersion = "9.5.0"

    /// Dossier du code généré, relatif au fichier .eez-project.
    static let destinationFolder = "eez"

    static func fileName(projectName: String) -> String { "\(projectName).eez-project" }

    static func json(projectName: String) -> String {
        guard let data = EEZProjectTemplate.lvgl9.data(using: .utf8),
              var root = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else {
            return EEZProjectTemplate.lvgl9
        }

        // Réglages généraux et de génération
        var settings = root["settings"] as? [String: Any] ?? [:]
        var general = settings["general"] as? [String: Any] ?? [:]
        general["lvglVersion"] = lvglVersion
        general["displayWidth"] = 480
        general["displayHeight"] = 272
        general["colorBpp"] = "16"
        general["description"] = "\(projectName) : STM32F746G-DISCO, LVGL 9 sous FreeRTOS (CProjectLauncher)"
        settings["general"] = general

        var build = settings["build"] as? [String: Any] ?? [:]
        build["destinationFolder"] = destinationFolder
        build["lvglInclude"] = "lvgl.h"
        build["separateFolderForImagesAndFonts"] = true
        build["imageExportMode"] = "source"
        build["fontExportMode"] = "source"
        settings["build"] = build
        root["settings"] = settings

        // Action native appelée par le bouton
        root["actions"] = [[
            "objID": newID(),
            "components": [Any](),
            "connectionLines": [Any](),
            "localVariables": [Any](),
            "componentGroups": [Any](),
            "userProperties": [Any](),
            "name": "toggle_led",
            "implementationType": "native"
        ] as [String: Any]]

        // Écran « Main » : 480 x 272 et ses widgets
        if var pages = root["userPages"] as? [[String: Any]], var page = pages.first {
            page["width"] = 480
            page["height"] = 272
            if var components = page["components"] as? [[String: Any]], var screen = components.first {
                screen["width"] = 480
                screen["height"] = 272
                screen["children"] = [
                    label(identifier: "title", text: projectName, left: 20, top: 20, font: "MONTSERRAT_28"),
                    ledButton(),
                    label(identifier: "hint",
                          text: "Ecran dessine dans EEZ Studio : ouvre \(projectName).eez-project, modifie-le, puis Build et Load & Run.",
                          left: 20, top: 170, width: 440, font: nil)
                ]
                components[0] = screen
                page["components"] = components
            }
            pages[0] = page
            root["userPages"] = pages
        }

        var options: JSONSerialization.WritingOptions = [.prettyPrinted, .sortedKeys]
        options.insert(.withoutEscapingSlashes)
        guard let out = try? JSONSerialization.data(withJSONObject: root, options: options),
              let text = String(data: out, encoding: .utf8) else {
            return EEZProjectTemplate.lvgl9
        }
        return text + "\n"
    }

    // MARK: - Widgets

    private static func newID() -> String { UUID().uuidString.lowercased() }

    /// Propriétés communes à tous les widgets LVGL d'EEZ Studio.
    private static func widget(type: String, identifier: String?, left: Int, top: Int,
                               width: Int, height: Int, widthUnit: String, heightUnit: String,
                               flags: String, clickable: Bool,
                               styles: [String: Any]?, children: [[String: Any]],
                               eventHandlers: [[String: Any]]) -> [String: Any] {
        var localStyles: [String: Any] = ["objID": newID()]
        if let styles = styles { localStyles["definition"] = ["MAIN": ["DEFAULT": styles]] }
        var w: [String: Any] = [
            "objID": newID(),
            "type": type,
            "left": left, "top": top, "width": width, "height": height,
            "leftUnit": "px", "topUnit": "px", "widthUnit": widthUnit, "heightUnit": heightUnit,
            "customInputs": [Any](), "customOutputs": [Any](),
            "style": ["objID": newID(), "useStyle": "default",
                      "conditionalStyles": [Any](), "childStyles": [Any]()] as [String: Any],
            "timeline": [Any](),
            "eventHandlers": eventHandlers,
            "children": children,
            "widgetFlags": flags,
            "hiddenFlagType": "literal",
            "clickableFlag": clickable,
            "clickableFlagType": "literal",
            "checkedStateType": "literal",
            "disabledStateType": "literal",
            "states": "",
            "localStyles": localStyles,
            "groupIndex": 0
        ]
        if let identifier = identifier { w["identifier"] = identifier }
        return w
    }

    private static let labelFlags =
        "CLICK_FOCUSABLE|GESTURE_BUBBLE|PRESS_LOCK|SCROLLABLE|SCROLL_CHAIN_HOR|SCROLL_CHAIN_VER|SCROLL_ELASTIC|SCROLL_MOMENTUM|SCROLL_WITH_ARROW|SNAPPABLE"
    private static let buttonFlags =
        "CLICKABLE|CLICK_FOCUSABLE|GESTURE_BUBBLE|PRESS_LOCK|SCROLLABLE|SCROLL_CHAIN_HOR|SCROLL_CHAIN_VER|SCROLL_ELASTIC|SCROLL_MOMENTUM|SCROLL_WITH_ARROW|SNAPPABLE"

    /// Étiquette ; `width` nil = largeur ajustée au texte, sinon texte replié.
    private static func label(identifier: String?, text: String, left: Int, top: Int,
                              width: Int? = nil, font: String?, align: String? = nil) -> [String: Any] {
        var styles: [String: Any] = [:]
        if let font = font { styles["text_font"] = font }
        if let align = align { styles["align"] = align }
        var w = widget(type: "LVGLLabelWidget", identifier: identifier, left: left, top: top,
                       width: width ?? 100, height: 20,
                       widthUnit: width == nil ? "content" : "px", heightUnit: "content",
                       flags: labelFlags, clickable: false,
                       styles: styles.isEmpty ? nil : styles, children: [], eventHandlers: [])
        w["text"] = text
        w["textType"] = "literal"
        w["longMode"] = "WRAP"
        w["recolor"] = false
        return w
    }

    /// Bouton « LED LD1 » : CLICKED → action toggle_led.
    private static func ledButton() -> [String: Any] {
        let caption = label(identifier: nil, text: "LED LD1", left: 0, top: 0,
                            font: "MONTSERRAT_20", align: "CENTER")
        let handler: [String: Any] = [
            "objID": newID(),
            "eventName": "CLICKED",
            "handlerType": "action",
            "action": "toggle_led",
            "userData": 0
        ]
        return widget(type: "LVGLButtonWidget", identifier: "led_button", left: 20, top: 80,
                      width: 200, height: 60, widthUnit: "px", heightUnit: "px",
                      flags: buttonFlags, clickable: true,
                      styles: nil, children: [caption], eventHandlers: [handler])
    }
}
