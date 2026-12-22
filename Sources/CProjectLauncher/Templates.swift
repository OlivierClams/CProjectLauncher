import Foundation

/// Contenu de tous les fichiers générés pour un nouveau projet C + VS Code (Mac).
enum Templates {

    /// Mode IntelliSense selon l'architecture du Mac qui a compilé le lanceur.
    #if arch(arm64)
    static let intelliSenseMode = "macos-clang-arm64"
    #else
    static let intelliSenseMode = "macos-clang-x64"
    #endif

    static let mainC = """
    #include <stdio.h>

    int main(int argc, char *argv[]) {
        printf("Hello, world!\\n");
        return 0;
    }
    """

    static func makefile(projectName: String) -> String {
        """
        CC = clang
        CFLAGS = -Wall -Wextra -std=c11 -g

        TARGET = \(projectName)
        SRC = main.c

        all: $(TARGET)

        $(TARGET): $(SRC)
        \t$(CC) $(CFLAGS) -o $(TARGET) $(SRC)

        run: all
        \t./$(TARGET)

        clean:
        \trm -f $(TARGET)

        .PHONY: all run clean
        """
    }

    static func gitignore(projectName: String) -> String {
        """
        \(projectName)
        *.o
        *.dSYM/
        """
    }

    static func readme(projectName: String) -> String {
        """
        # \(projectName)

        Projet C pour Mac généré automatiquement par CProjectLauncher.

        ## Compiler et lancer en ligne de commande

        ```bash
        make run
        ```

        ## Dans VS Code

        - Installe l'extension **C/C++** (Microsoft, id `ms-vscode.cpptools`) si ce n'est pas déjà fait.
        - **⇧⌘B** (ou Terminal > Exécuter la tâche de génération) pour compiler.
        - **F5** pour compiler puis déboguer avec lldb.
        """
    }

    static var cCppProperties: String { """
    {
        "configurations": [
            {
                "name": "Mac",
                "includePath": [
                    "${workspaceFolder}/**"
                ],
                "defines": [],
                "macFrameworkPath": [
                    "/System/Library/Frameworks",
                    "/Library/Frameworks"
                ],
                "compilerPath": "/usr/bin/clang",
                "cStandard": "c11",
                "cppStandard": "c++17",
                "intelliSenseMode": "\(intelliSenseMode)"
            }
        ],
        "version": 4
    }
    """ }

    static let tasks = """
    {
        "version": "2.0.0",
        "tasks": [
            {
                "label": "build",
                "type": "shell",
                "command": "make",
                "group": {
                    "kind": "build",
                    "isDefault": true
                },
                "problemMatcher": ["$gcc"]
            }
        ]
    }
    """

    /// Force ce workspace à utiliser bash plutôt que zsh dans le terminal intégré.
    /// Certaines extensions (ex. C/C++ Runner, ou le bouton ▷ de l'extension C/C++)
    /// génèrent des commandes de build avec un motif "**" dans les -I : zsh
    /// refuse d'exécuter la commande si ce motif ne correspond à rien
    /// ("no matches found"), alors que bash le laisse passer tel quel sans
    /// planter. Ce réglage ne s'applique qu'à ce dossier, pas à tout VS Code.
    static let settingsJson = """
    {
        "terminal.integrated.defaultProfile.osx": "bash"
    }
    """

    static func launch(projectName: String) -> String {
        """
        {
            "version": "0.2.0",
            "configurations": [
                {
                    "name": "Debug (lldb)",
                    "type": "cppdbg",
                    "request": "launch",
                    "program": "${workspaceFolder}/\(projectName)",
                    "args": [],
                    "stopAtEntry": false,
                    "cwd": "${workspaceFolder}",
                    "externalConsole": false,
                    "MIMode": "lldb",
                    "preLaunchTask": "build"
                }
            ]
        }
        """
    }
}
