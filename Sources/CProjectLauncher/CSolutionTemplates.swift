import Foundation

enum CSolutionTemplates {

    /// `extraPacks` : packs supplémentaires épinglés dans la solution (onglet
    /// STM32 · LVGL : CMSIS-FreeRTOS et LVGL).
    static func csolution(device: STM32PackDevice, projectName: String, extraPacks: [String] = []) -> String {
        // Important : l'indentation d'une interpolation Swift dans une chaîne
        // multilignes n'est pas normalisée comme celle du texte littéral.
        // Les packs ajoutés doivent donc être fournis avec exactement 4 espaces.
        let boardPackLine = ([device.boardPack].compactMap { $0 } + extraPacks)
            .map { "    - pack: \($0)" }
            .joined(separator: "\n")

        return """
        # Généré par CProjectLauncher. Épingle une version du DFP antérieure
        # à sa restructuration "CubeMX-only" pour conserver un composant
        # Device:Startup classique (voir README.md de ce projet pour le contexte
        # et la marche à suivre si cette version ne fonctionne pas chez toi).
        solution:
          cdefault:
          compiler: GCC

          packs:
            - pack: \(device.pinnedPack)
            - pack: ARM::CMSIS@6.3.0
        \(boardPackLine)
          target-types:
            - type: \(projectName)
              device: \(device.fullDeviceName)
              # Debug Adapter (CMSIS-Toolbox >= 2.9) : ST-Link via pyOCD, utilisé
              # par l'extension Arm CMSIS Solution pour Load / Run / Debug.
              target-set:
                - set:
                  debugger:
                    name: ST-Link@pyOCD
                    protocol: swd
                    clock: 4000000
                  images:
                    - project-context: \(projectName).Debug

          build-types:
            - type: Debug
              debug: on
              optimize: debug

            - type: Release
              debug: off
              optimize: balanced

          projects:
            - project: ./\(projectName).cproject.yml
        """
    }

    static func cproject(projectName: String) -> String {
        """
        project:
          packs:
            - pack: ARM::CMSIS@6.3.0

          groups:
            - group: App
              files:
                - file: ./main.c
                - file: ./syscalls.c

          components:
            - component: ARM::CMSIS:CORE
            - component: Device:Startup

          output:
            type:
              - elf
              - hex
              - map
        """
    }

    /// main.c généré : test des LED de la carte associée à la cible
    /// (chenillard en accès registres direct, sans HAL).
    static func mainC(device: STM32PackDevice) -> String {
        let board = device.board
        let reg = device.gpioClockRegister
        var ports: [String] = []
        for led in board.leds where !ports.contains(led.port) { ports.append(led.port) }

        let rccEnable = ports.map { "RCC->\(reg) |= RCC_\(reg)_GPIO\($0)EN;" }
            + ["(void)RCC->\(reg);                                  /* attente activation horloge */"]
        let ledTable = board.leds.map {
            "    { GPIO\($0.port), \($0.pin)U, \"\($0.label) (P\($0.port)\($0.pin))\" },"
        }
        let notes = board.notes.map { " * " + $0 }

        return ledTestTemplate
            .replacingOccurrences(of: "{{BOARD}}", with: board.name)
            .replacingOccurrences(of: "{{NOTES}}", with: notes.joined(separator: "\n"))
            .replacingOccurrences(of: "{{LED_TABLE}}", with: ledTable.joined(separator: "\n"))
            .replacingOccurrences(of: "{{ACTIVE_LOW}}", with: board.activeLow ? "1" : "0")
            .replacingOccurrences(of: "{{RCC_ENABLE}}", with: rccEnable.joined(separator: "\n    "))
            .replacingOccurrences(of: "{{DBGMCU_ENABLE}}", with: dbgmcuEnable(family: device.family))
    }

    /// Laisse la sonde accéder à la puce pendant la veille (__WFI) : sans cela,
    /// un STM32 qui dort ne répond plus au débogueur (« Not a genuine ST
    /// Device! », « No cores were discovered! »). Bits 0 à 2 de DBGMCU_CR :
    /// SLEEP, STOP, STANDBY sur F4/F7 ; SLEEPCD, STOPCD, STANDBYCD sur H7B3
    /// (valeur brute : les noms varient selon la version des en-têtes H7).
    static func dbgmcuEnable(family: String) -> String {
        family == "H7"
            ? "DBGMCU->CR |= 0x00000007U;                         /* sonde active pendant la veille (SLEEPCD, STOPCD, STANDBYCD) */"
            : "DBGMCU->CR |= DBGMCU_CR_DBG_SLEEP | DBGMCU_CR_DBG_STOP | DBGMCU_CR_DBG_STANDBY;   /* sonde active pendant la veille */"
    }

    private static let ledTestTemplate = #"""
    /*
     * Test des LED — carte {{BOARD}}.
     *
    {{NOTES}}
     *
     * Chenillard : chaque LED s'allume 250 ms à tour de rôle, puis toutes
     * restent éteintes 250 ms. Avec une seule LED, cela donne un clignotement
     * à 2 Hz.
     *
     * Accès direct aux registres CMSIS, sans HAL. SystemInit() est déjà appelé
     * par le fichier de démarrage avant main() ; le cœur tourne sur l'oscillateur
     * interne HSI (fréquence par défaut, PLL non configurée).
     */
    #include "RTE_Components.h"
    #include CMSIS_device_header

    typedef struct {
        GPIO_TypeDef *port;
        uint32_t      pin;
        const char   *name;     /* pour le débogueur : nom de la LED active */
    } led_t;

    static const led_t s_leds[] = {
    {{LED_TABLE}}
    };

    #define LED_COUNT       (sizeof(s_leds) / sizeof(s_leds[0]))
    #define LED_ACTIVE_LOW  {{ACTIVE_LOW}}   /* 1 : LED allumée quand la broche est à 0 */

    static volatile uint32_t s_ticks_ms;
    volatile const char *g_current_led;     /* visible dans la vue Watch */

    void SysTick_Handler(void) {
        s_ticks_ms++;
    }

    static void delay_ms(uint32_t ms) {
        uint32_t start = s_ticks_ms;
        while ((s_ticks_ms - start) < ms) {
            __WFI();
        }
    }

    static void led_write(const led_t *led, int on) {
        int high = LED_ACTIVE_LOW ? !on : on;
        led->port->BSRR = high ? (1U << led->pin) : (1U << (led->pin + 16U));
    }

    static void led_init(const led_t *led) {
        uint32_t shift = led->pin * 2U;
        led_write(led, 0);                                   /* éteinte avant passage en sortie */
        led->port->OTYPER  &= ~(1U << led->pin);             /* push-pull */
        led->port->OSPEEDR &= ~(3U << shift);                /* vitesse basse */
        led->port->PUPDR   &= ~(3U << shift);                /* sans pull-up/down */
        led->port->MODER    = (led->port->MODER & ~(3U << shift)) | (1U << shift);  /* sortie */
    }

    int main(void) {
        {{DBGMCU_ENABLE}}
        SystemCoreClockUpdate();
        SysTick_Config(SystemCoreClock / 1000U);             /* tick de 1 ms */

        {{RCC_ENABLE}}

        for (uint32_t i = 0; i < LED_COUNT; i++) {
            led_init(&s_leds[i]);
        }

        while (1) {
            for (uint32_t i = 0; i < LED_COUNT; i++) {
                g_current_led = s_leds[i].name;
                led_write(&s_leds[i], 1);
                delay_ms(250U);
                led_write(&s_leds[i], 0);
            }
            g_current_led = 0;
            delay_ms(250U);
        }
    }
    """#

    /// Appels système newlib-nano : supprime les avertissements de libnosys
    /// et prépare la redirection de printf (syscalls_putchar, weak).
    static let syscallsC = #"""
    /*
     * Appels système minimaux pour newlib-nano, sans système d'exploitation.
     *
     * Remplacent les versions de libnosys, qui provoquent au link les
     * avertissements « _close/_lseek/_read/_write is not implemented and will
     * always fail ».
     *
     * Pour rediriger printf() vers une UART ou l'ITM, définis dans ton code :
     *     int syscalls_putchar(int c) { ... envoyer c ... ; return c; }
     * (la version par défaut ci-dessous est « weak » et jette les caractères).
     */
    #include <errno.h>
    #include <stdint.h>
    #include <sys/stat.h>
    #include <sys/types.h>

    __attribute__((weak)) int syscalls_putchar(int c) {
        return c;
    }

    __attribute__((weak)) int syscalls_getchar(void) {
        return -1;
    }

    int _write(int fd, char *ptr, int len) {
        if (fd != 1 && fd != 2) {
            errno = EBADF;
            return -1;
        }
        for (int i = 0; i < len; i++) {
            syscalls_putchar((unsigned char)ptr[i]);
        }
        return len;
    }

    int _read(int fd, char *ptr, int len) {
        if (fd != 0) {
            errno = EBADF;
            return -1;
        }
        int n = 0;
        while (n < len) {
            int c = syscalls_getchar();
            if (c < 0) {
                break;
            }
            ptr[n++] = (char)c;
            if (c == '\n') {
                break;
            }
        }
        return n;
    }

    int _close(int fd) {
        (void)fd;
        errno = EBADF;
        return -1;
    }

    off_t _lseek(int fd, off_t offset, int whence) {
        (void)fd;
        (void)offset;
        (void)whence;
        errno = ESPIPE;
        return (off_t)-1;
    }

    int _fstat(int fd, struct stat *st) {
        (void)fd;
        st->st_mode = S_IFCHR;  /* flux caractère : printf non bufferisé par bloc */
        return 0;
    }

    int _isatty(int fd) {
        return (fd >= 0 && fd <= 2) ? 1 : 0;
    }
    """#

    static let gitignore = """
    out/
    tmp/
    .cmsis/
    *.cbuild*.yml
    """

    /// Adapte le script de lien générique Arm CMSIS du pack au fichier de
    /// démarrage ST : (1) garde la section .isr_vector (table des vecteurs),
    /// sinon supprimée au link et la carte ne démarre pas ; (2) ajoute les alias
    /// _sdata, _edata, _sbss, _ebss, _sidata, _estack. Idempotent.
    ///
    /// Chaîne brute (#"""…"""#) : aucun échappement Swift dans le script.
    static let patchLinkerScript = #"""
    #!/bin/bash
    # Relancé automatiquement par le launcher après chaque `update-rte`.
    # Adapte le script de lien générique CMSIS au fichier de démarrage ST.
    # Deux corrections indépendantes, chacune idempotente.
    set -e
    cd "$(dirname "$0")"

    FILE=$(find RTE/Device -name "gcc_linker_script.ld.src" 2>/dev/null | head -n 1)

    if [ -z "$FILE" ]; then
      echo "gcc_linker_script.ld.src introuvable sous RTE/Device/ — lance d'abord :"
      echo "  csolution update-rte *.csolution.yml"
      exit 1
    fi

    # --- 1. Table des vecteurs -------------------------------------------------
    # Le startup ST place sa table dans la section .isr_vector, alors que le script
    # CMSIS ne garde que .vectors : sans correctif, la table est supprimée au link
    # (--gc-sections) et la carte ne démarre pas (rien à 0x08000000).
    if grep -q 'KEEP(\*(\.isr_vector))' "$FILE"; then
      echo "Table des vecteurs : déjà corrigée."
    elif grep -q 'KEEP(\*(\.vectors))' "$FILE"; then
      TMP="$FILE.tmp.$$"
      awk '!done && /KEEP\(\*\(\.vectors\)\)/ {
             match($0, /^[ \t]*/); indent = substr($0, 1, RLENGTH)
             print indent "KEEP(*(.isr_vector))    /* table des vecteurs du startup ST (ajout STM32 launcher) */"
             done = 1
           }
           { print }' "$FILE" > "$TMP"
      mv "$TMP" "$FILE"
      echo "Table des vecteurs : KEEP(*(.isr_vector)) ajouté."
    else
      echo "KEEP(*(.vectors)) introuvable dans $FILE : ajoute KEEP(*(.isr_vector)) en tête de la section .text à la main."
      exit 1
    fi

    # --- 2. Noms de symboles ---------------------------------------------------
    # Le startup ST attend _sdata, _edata, _sbss, _ebss, _sidata et _estack ; le
    # script CMSIS définit __data_start__, __data_end__, __bss_start__,
    # __bss_end__ et __StackTop.
    if grep -q "_estack = __StackTop" "$FILE"; then
      echo "Alias de symboles : déjà ajoutés."
      exit 0
    fi

    # Insertion avant l'accolade qui ferme SECTIONS : la dernière '}' seule sur
    # sa ligne, en colonne 0 de préférence.
    LAST=$(grep -n '^}[[:space:]]*$' "$FILE" | tail -n 1 | cut -d: -f1)
    if [ -z "$LAST" ]; then
      LAST=$(grep -n '^[[:space:]]*}[[:space:]]*$' "$FILE" | tail -n 1 | cut -d: -f1)
    fi
    if [ -z "$LAST" ]; then
      echo "Impossible de trouver la fin du bloc SECTIONS dans $FILE — alias non ajoutés."
      exit 1
    fi

    TMP="$FILE.tmp.$$"
    head -n $((LAST - 1)) "$FILE" > "$TMP"
    cat >> "$TMP" << 'ALIASES'

      /* --- Alias ajoutés par le launcher STM32 ---
         Fait le pont entre les noms de symboles attendus par le fichier de
         démarrage ST (_sdata, _edata, _sbss, _ebss, _sidata, _estack) et ceux
         définis par ce script de lien générique Arm CMSIS (__data_start__,
         __data_end__, __bss_start__, __bss_end__, __StackTop). */
      PROVIDE(_estack = __StackTop);
      PROVIDE(_sidata  = LOADADDR(.data));
      PROVIDE(_sdata   = __data_start__);
      PROVIDE(_edata   = __data_end__);
      PROVIDE(_sbss    = __bss_start__);
      PROVIDE(_ebss    = __bss_end__);
    ALIASES
    tail -n +"$LAST" "$FILE" >> "$TMP"
    mv "$TMP" "$FILE"

    echo "Alias de symboles : ajoutés dans $FILE"
    """#

    static func readme(device: STM32PackDevice, projectName: String) -> String {
        let ledPins = device.board.leds.map { "P\($0.port)\($0.pin)" }.joined(separator: ", ")
        return """
        # \(projectName)

        Projet CMSIS-Toolbox (csolution/cproject) pour la carte
        **\(device.board.name)**, généré par CProjectLauncher.

        - Cible CMSIS : `\(device.fullDeviceName)`
        - DFP : `\(device.pinnedPack)` (version antérieure à la restructuration
          « CubeMX-only », pour garder un composant `Device:Startup` classique)

        ## Workflow

        Le launcher a créé les fichiers puis préparé le projet :

        1. `csolution update-rte \(projectName).csolution.yml` ;
        2. `./patch-linker-script.sh` (alias de symboles pour le startup ST).

        Ensuite, tout se fait dans VS Code avec l'extension **Arm CMSIS
        Solution** : compilation (cbuild), IntelliSense, chargement et débogage
        via le ST-Link.

        Si tu supprimes le dossier `RTE/` ou changes de version de DFP, relance
        la préparation : bouton **Préparer** du launcher (onglet *Projets
        existants*), ou en ligne de commande :

        ```bash
        csolution update-rte \(projectName).csolution.yml
        ./patch-linker-script.sh
        ```

        ## Exemple LED

        `main.c` teste les LED de la carte (\(ledPins)) : chacune s'allume
        250 ms à tour de rôle, en accès registres direct, sans HAL. Dans le
        débogueur, la variable `g_current_led` indique la LED allumée.

        ## Appels système

        `syscalls.c` fournit les appels système minimaux de newlib-nano (plus
        d'avertissements « is not implemented » au link). Pour envoyer `printf`
        vers une UART ou l'ITM, définis `int syscalls_putchar(int c)` dans ton
        code.

        ## Débogage

        La solution déclare le Debug Adapter `ST-Link@pyOCD` (SWD, 4 MHz) dans
        `target-set:` (CMSIS-Toolbox ≥ 2.9).

        ## Script de lien

        Le DFP fournit un script GCC générique dont les noms de symboles
        diffèrent de ceux attendus par le startup ST. `patch-linker-script.sh`
        ajoute les alias nécessaires ; il est idempotent. Une fois le fichier
        corrigé, CMSIS-Toolbox le conserve : les compilations dans VS Code ne
        l'écrasent pas.

        ## Avertissements connus

        - « RAM0 100 % » dans le récapitulatif mémoire : la pile est placée en
          haut de la première zone RAM et le tas en dessous. Ce n'est pas un
          débordement.
        - Sur H7 : `Device:Startup require Device:STM32Cube HAL:Common`. Le DFP
          déclare cette dépendance, mais le projet n'utilise pas la HAL.
        """
    }
}
