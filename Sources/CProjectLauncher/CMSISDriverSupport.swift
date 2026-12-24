import Foundation

/// Type de périphérique d'une option de l'onglet « STM32 · CMSIS-Driver ».
enum DriverKind: String {
    case uart = "UART"
    case spi = "SPI"
    case i2c = "I2C"
    case can = "CAN"
    case adc = "ADC"

    /// Composant CMSIS-Driver du DFP Keil (nil : périphérique géré par la HAL).
    /// Le préfixe Keil:: évite l'ambiguïté avec les modèles vides
    /// ARM::CMSIS Driver:…:Custom du pack CMSIS.
    var driverComponent: String? {
        switch self {
        case .uart: return "Keil::CMSIS Driver:USART"
        case .spi: return "Keil::CMSIS Driver:SPI"
        case .i2c: return "Keil::CMSIS Driver:I2C"
        case .can: return "Keil::CMSIS Driver:CAN"
        case .adc: return nil
        }
    }

    /// Module HAL dont le driver CMSIS du DFP Keil dépend (`<require>` du PDSC).
    /// C'est ce module que le gestionnaire RTE de µVision propose d'ajouter via
    /// « Resolve » ; en le listant d'emblée, le composant est déjà résolu.
    var halModule: String? {
        switch self {
        case .uart: return "Device:STM32Cube HAL:UART"
        case .spi:  return "Device:STM32Cube HAL:SPI"
        case .i2c:  return "Device:STM32Cube HAL:I2C"
        case .can:  return "Device:STM32Cube HAL:CAN"
        case .adc:  return "Device:STM32Cube HAL:ADC"
        }
    }
}

/// Réglage d'une broche dans RTE_Device.h : signal (TX, SCL…) et broche (PA2…).
struct DriverPin {
    let signal: String
    let pin: String
}

/// Une case à cocher de l'onglet : un périphérique CMSIS-Driver (USART2…) ou
/// une entrée analogique lue par la HAL (PA1…).
struct DriverOption: Identifiable {
    let id: String
    let kind: DriverKind
    let peripheral: String   // nom dans RTE_Device.h (USART2…) ; "ADC1" pour les entrées analogiques
    let driver: String       // Driver_USART2… ; vide pour l'ADC
    let pins: [DriverPin]    // broches à régler dans RTE_Device.h
    let detail: String       // affiché dans le lanceur et dans l'en-tête de main.c
    let adcChannel: String   // ADC_CHANNEL_1… (entrées analogiques)
    let adcPin: String       // PA1… (entrées analogiques)

    var title: String { kind == .adc ? "ADC · \(adcPin)" : peripheral }

    /// Périphérique CMSIS-Driver : le driver s'appelle Driver_<périphérique>
    /// (Driver_USART2, Driver_SPI1, Driver_I2C1, Driver_CAN2).
    static func bus(_ id: String, _ kind: DriverKind, _ peripheral: String, pins: [(String, String)], detail: String) -> DriverOption {
        DriverOption(id: id, kind: kind, peripheral: peripheral, driver: "Driver_" + peripheral,
                     pins: pins.map { DriverPin(signal: $0.0, pin: $0.1) }, detail: detail, adcChannel: "", adcPin: "")
    }

    static func analog(_ pin: String, channel: Int, detail: String) -> DriverOption {
        DriverOption(id: "adc_" + pin.lowercased(), kind: .adc, peripheral: "ADC1", driver: "", pins: [],
                     detail: detail, adcChannel: "ADC_CHANNEL_\(channel)", adcPin: pin)
    }
}

/// Ce que l'onglet propose pour une carte.
struct DriverBoard {
    let family: String
    let options: [DriverOption]
    let ledLines: [String]      // en-tête de main.c
    let ledSummary: String      // affiché dans le lanceur
    let spiLoopHint: String

    static func forDevice(_ device: STM32PackDevice) -> DriverBoard? {
        switch device.family {
        case "F4":
            return DriverBoard(
                family: "F4",
                options: [
                    .bus("usart2", .uart, "USART2", pins: [("TX", "PA2"), ("RX", "PA3")], detail: "PA2 = TX, PA3 = RX"),
                    .bus("usart3", .uart, "USART3", pins: [("TX", "PD8"), ("RX", "PD9")], detail: "PD8 = TX, PD9 = RX"),
                    .bus("spi1", .spi, "SPI1", pins: [("NSS", "PA4"), ("SCK", "PA5"), ("MISO", "PA6"), ("MOSI", "PA7")],
                            detail: "PA4 = NSS, PA5 = SCK, PA6 = MISO, PA7 = MOSI"),
                    .bus("i2c1", .i2c, "I2C1", pins: [("SCL", "PB8"), ("SDA", "PB7")], detail: "PB8 = SCL, PB7 = SDA"),
                    .bus("can2", .can, "CAN2", pins: [("RX", "PB12"), ("TX", "PB13")], detail: "PB12 = RX, PB13 = TX, 500 kbit/s"),
                    .analog("PA1", channel: 1, detail: "PA1 = ADC1_IN1"),
                    .analog("PB0", channel: 8, detail: "PB0 = ADC1_IN8")
                ],
                ledLines: [" *   LED       PD12 verte, PD13 orange, PD14 rouge, PD15 bleue (actives à 1)",
                           " *   Bouton    PA0 (bouton bleu B1, actif à 1)"],
                ledSummary: "LED PD12–PD15, bouton PA0 (HAL)",
                spiLoopHint: "relie PA6 (MISO) a PA7 (MOSI) pour le test en boucle")
        case "F7":
            // Périphériques réellement câblés sur le connecteur Arduino Uno V3 de
            // la STM32F746G-DISCO (UM1907) : USART6 (D0/D1), I2C1 (D14/D15),
            // SPI2 (D11/D12/D13). USART1 = VCP du ST-LINK (hors Arduino) gardé
            // comme console pratique. L'I2C3/PH7-PH8 est interne (tactile/audio).
            return DriverBoard(
                family: "F7",
                options: [
                    .bus("usart1", .uart, "USART1", pins: [("TX", "PA9"), ("RX", "PB7")],
                            detail: "PA9 = TX, PB7 = RX → VCP du ST-LINK (USB), hors connecteur Arduino"),
                    .bus("usart6", .uart, "USART6", pins: [("TX", "PC6"), ("RX", "PC7")],
                            detail: "PC6 = TX (D1), PC7 = RX (D0) → UART du connecteur Arduino"),
                    .bus("i2c1", .i2c, "I2C1", pins: [("SCL", "PB8"), ("SDA", "PB9")],
                            detail: "PB8 = SCL (D15), PB9 = SDA (D14) → I2C du connecteur Arduino"),
                    .bus("spi2", .spi, "SPI2", pins: [("SCK", "PI1"), ("MISO", "PB14"), ("MOSI", "PB15")],
                            detail: "PI1 = SCK (D13, aussi LD1), PB14 = MISO (D12), PB15 = MOSI (D11) ; CS logiciel sur PA8 (D10)"),
                    .analog("PA0", channel: 0, detail: "PA0 = ADC1_IN0 (Arduino A0). A1–A5 = PF10/PF9/PF8/PF7/PF6 sont sur ADC3, hors de cette démo ADC1.")
                ],
                ledLines: [" *   LED       PI1 = LD1 verte (active à 1 ; partagée avec SPI2_SCK / D13)",
                           " *   Bouton    PI11 = bouton bleu B1 (actif à 1)"],
                ledSummary: "LED PI1, bouton PI11 (HAL)",
                spiLoopHint: "relie PB14 (MISO) à PB15 (MOSI) pour le test en boucle")
        default:
            // H7 : les drivers CMSIS du DFP 2.x passent par CubeMX (pas de
            // framework Classic ni de RTE_Device.h) : non proposé.
            return nil
        }
    }

    /// Options cochées, dans l'ordre de la carte.
    func selected(_ ids: Set<String>) -> [DriverOption] {
        options.filter { ids.contains($0.id) }
    }
}

/// Option FreeRTOS de l'onglet. Noyau et sources fournis par le pack
/// ARM::CMSIS-FreeRTOS (composants RTOS2) ; deux API au choix.
enum RTOSChoice: String, CaseIterable, Identifiable {
    case none             // super-boucle (pas de FreeRTOS)
    case cmsisRTOS2       // API CMSIS-RTOS2 (osThreadNew, osDelay…)
    case freertosNative   // API FreeRTOS native (xTaskCreate, vTaskDelay…)

    var id: String { rawValue }
    var isOn: Bool { self != .none }

    var label: String {
        switch self {
        case .none:           return "Aucun (super-boucle)"
        case .cmsisRTOS2:     return "CMSIS-RTOS2"
        case .freertosNative: return "FreeRTOS natif"
        }
    }

    /// Balise du modèle de main.c (voir CMSISDriverFreeRTOSMainTemplate).
    var templateTag: String? {
        switch self {
        case .none:           return nil
        case .cmsisRTOS2:     return "RTOS2"
        case .freertosNative: return "NATIVE"
        }
    }

    /// Variante du composant de configuration du pack CMSIS-FreeRTOS :
    /// « CMSIS RTOS2 » active la couche cmsis_os2, « FreeRTOS » l'API native.
    private var configVariant: String { self == .cmsisRTOS2 ? "Config&CMSIS RTOS2" : "Config&FreeRTOS" }

    /// Composants ajoutés au cproject.yml. Identifiants pris du .pdsc du pack
    /// ARM::CMSIS-FreeRTOS : le noyau est un bundle Cclass="RTOS" Cbundle="FreeRTOS"
    /// (d'où « RTOS&FreeRTOS:… »), et l'API CMSIS-RTOS2 est le composant distinct
    /// CMSIS:RTOS2:FreeRTOS (implémentation cmsis_os2).
    var components: [String] {
        guard isOn else { return [] }
        var list = [
            "ARM::RTOS&FreeRTOS:Core&Cortex-M",
            "ARM::RTOS&FreeRTOS:Heap&Heap_4",
            "ARM::RTOS&FreeRTOS:\(configVariant)",
            "ARM::RTOS&FreeRTOS:Event Groups",
            "ARM::RTOS&FreeRTOS:Timers"
        ]
        if self == .cmsisRTOS2 { list.insert("ARM::CMSIS:RTOS2:FreeRTOS&Cortex-M", at: 0) }
        return list
    }
}

enum CMSISDriverTemplates {

    /// Composants du cproject.yml. La HAL est toujours présente : elle sert au
    /// temps système, aux LED et au bouton, et les drivers Keil en dépendent.
    static func components(for options: [DriverOption], rtos: RTOSChoice = .none) -> [String] {
        var list = [
            "ARM::CMSIS:CORE",
            "Device:Startup",
            "Device:STM32Cube Framework:Classic",
            "Device:STM32Cube HAL:Common",
            "Device:STM32Cube HAL:Cortex",
            "Device:STM32Cube HAL:RCC",
            "Device:STM32Cube HAL:PWR",
            "Device:STM32Cube HAL:GPIO",
            "Device:STM32Cube HAL:DMA"
        ]
        if options.contains(where: { $0.kind == .adc }) { list.append("Device:STM32Cube HAL:ADC") }
        // FreeRTOS : le tick HAL passe sur TIM6 (le SysTick revient au noyau).
        if rtos.isOn { list.append("Device:STM32Cube HAL:TIM"); list += rtos.components }
        // Les drivers CMSIS du DFP (USART, SPI…) s'appuient sur le bas niveau LL.
        // LL:RCC exige lui-même LL:Common, LL:PWR et LL:UTILS : on les liste tous
        // pour que le gestionnaire RTE n'ait plus rien à résoudre.
        if options.contains(where: { [.uart, .spi, .i2c, .can].contains($0.kind) }) {
            list += ["Device:STM32Cube LL:Common",
                     "Device:STM32Cube LL:PWR",
                     "Device:STM32Cube LL:RCC",
                     "Device:STM32Cube LL:UTILS"]
        }
        // Pour chaque driver coché : son module HAL requis (ce que « Resolve »
        // ajouterait) PUIS le composant driver lui-même. En listant le module HAL
        // d'emblée, le gestionnaire RTE n'a plus rien à résoudre ni à sauvegarder.
        for kind in [DriverKind.uart, .spi, .i2c, .can] where options.contains(where: { $0.kind == kind }) {
            if let hal = kind.halModule { list.append(hal) }
            if let component = kind.driverComponent { list.append(component) }
        }
        // Dédoublonnage en conservant l'ordre (un module HAL peut déjà figurer).
        var seen = Set<String>()
        return list.filter { seen.insert($0).inserted }
    }

    static func cproject(projectName: String, options: [DriverOption], rtos: RTOSChoice = .none) -> String {
        let componentLines = components(for: options, rtos: rtos)
            .map { "    - component: \($0)" }
            .joined(separator: "\n")
        // Versions épinglées sur la matrice d'outils de référence. CMSIS-FreeRTOS
        // 11.3.3 = la plus récente compatible CMSIS 6.3.0 (exige seulement CMSIS
        // >= 6.0.0, API RTOS2 2.3.0) ; elle corrige aussi le défaut du template
        // natif <= 11.3.0 (tick 64 bits refusé sur Cortex-M).
        let packLines = "    - pack: ARM::CMSIS@6.3.0\n" + (rtos.isOn ? "    - pack: ARM::CMSIS-FreeRTOS@11.3.3\n" : "")
        let timebaseFile = rtos.isOn ? "        - file: ./stm32_hal_timebase_tim6.c\n        - file: ./freertos_hooks.c\n" : ""
        return "project:\n"
            + "  packs:\n"
            + packLines
            + "\n"
            + "  groups:\n"
            + "    - group: App\n"
            + "      files:\n"
            + "        - file: ./main.c\n"
            + "        - file: ./syscalls.c\n"
            + timebaseFile
            + "\n"
            + "  # Composants ajoutés par l'onglet STM32 · CMSIS-Driver du lanceur.\n"
            + "  # Si csolution signale MISSING ou SELECTABLE, ajoute le composant cité.\n"
            + "  components:\n"
            + componentLines + "\n"
            + "\n"
            + "  output:\n"
            + "    type:\n"
            + "      - elf\n"
            + "      - hex\n"
            + "      - map\n"
    }

    /// Base de temps HAL sur TIM6 : libère le SysTick pour le noyau FreeRTOS, et
    /// garde HAL_GetTick/HAL_Delay opérationnels avant et pendant l'ordonnanceur.
    static func timebaseTIM6C(halHeader: String) -> String {
        """
        /* Base de temps du HAL sur TIM6 (projet FreeRTOS).
         * Le SysTick appartient au noyau FreeRTOS ; on donne au HAL son propre
         * compteur 1 ms sur TIM6 pour éviter le conflit sur SysTick_Handler.
         * Généré par CProjectLauncher (option FreeRTOS).
         */
        #include "\(halHeader)"

        static TIM_HandleTypeDef s_htim6;

        HAL_StatusTypeDef HAL_InitTick(uint32_t TickPriority) {
            RCC_ClkInitTypeDef clk; uint32_t flashLatency;
            HAL_RCC_GetClockConfig(&clk, &flashLatency);
            uint32_t pclk1 = HAL_RCC_GetPCLK1Freq();
            /* si APB1 est prédivisé, l'horloge des timers est doublée */
            uint32_t timClk = (clk.APB1CLKDivider == RCC_HCLK_DIV1) ? pclk1 : pclk1 * 2u;

            __HAL_RCC_TIM6_CLK_ENABLE();
            s_htim6.Instance           = TIM6;
            s_htim6.Init.Prescaler     = (timClk / 1000000u) - 1u;   /* compteur à 1 MHz */
            s_htim6.Init.CounterMode   = TIM_COUNTERMODE_UP;
            s_htim6.Init.Period        = (1000000u / 1000u) - 1u;    /* interruption toutes les 1 ms */
            s_htim6.Init.ClockDivision = 0u;
            if (HAL_TIM_Base_Init(&s_htim6) != HAL_OK) { return HAL_ERROR; }

            HAL_NVIC_SetPriority(TIM6_DAC_IRQn, TickPriority, 0u);
            HAL_NVIC_EnableIRQ(TIM6_DAC_IRQn);
            uwTickPrio = TickPriority;
            return HAL_TIM_Base_Start_IT(&s_htim6);
        }

        void HAL_SuspendTick(void) { __HAL_TIM_DISABLE_IT(&s_htim6, TIM_IT_UPDATE); }
        void HAL_ResumeTick(void)  { __HAL_TIM_ENABLE_IT(&s_htim6, TIM_IT_UPDATE); }

        void TIM6_DAC_IRQHandler(void) { HAL_TIM_IRQHandler(&s_htim6); }

        void HAL_TIM_PeriodElapsedCallback(TIM_HandleTypeDef *htim) {
            if (htim->Instance == TIM6) { HAL_IncTick(); }
        }
        """
    }

    /// Hooks applicatifs exigés par la configuration FreeRTOS du pack. Les configs
    /// 11.3.3 (native comme CMSIS-RTOS2) activent configCHECK_FOR_STACK_OVERFLOW,
    /// donc le noyau appelle vApplicationStackOverflowHook : sans définition, le
    /// lien échoue (undefined reference). Chaque hook est gardé par sa macro, donc
    /// seul ce qui est réellement activé dans FreeRTOSConfig.h est défini.
    static func freeRTOSHooksC() -> String {
        """
        /* Hooks FreeRTOS requis par FreeRTOSConfig.h (généré par CProjectLauncher).
         * configCHECK_FOR_STACK_OVERFLOW est activé par la config du pack ; les
         * autres hooks n'apparaissent que si tu les actives toi-même.
         */
        #include "FreeRTOS.h"
        #include "task.h"

        #if (configCHECK_FOR_STACK_OVERFLOW > 0)
        void vApplicationStackOverflowHook(TaskHandle_t xTask, char *pcTaskName) {
            (void)xTask; (void)pcTaskName;
            /* Débordement de pile d'une tâche : on fige pour inspection au debugger.
             * Augmente la pile de la tâche fautive (osThreadNew / xTaskCreate). */
            taskDISABLE_INTERRUPTS();
            for (;;) { }
        }
        #endif

        #if (configUSE_MALLOC_FAILED_HOOK == 1)
        void vApplicationMallocFailedHook(void) {
            /* pvPortMalloc a échoué : configTOTAL_HEAP_SIZE trop petit. */
            taskDISABLE_INTERRUPTS();
            for (;;) { }
        }
        #endif

        #if (configUSE_IDLE_HOOK == 1)
        void vApplicationIdleHook(void) { }
        #endif

        #if (configUSE_TICK_HOOK == 1)
        void vApplicationTickHook(void) { }
        #endif
        """
    }

    /// Configuration de l'horloge système (HSE + PLL). Sans cet appel, le MCU
    /// reste sur HSI 16 MHz. Valeurs STM32F746G-DISCO (HSE 25 MHz → 216 MHz) et
    /// STM32F4-DISCO (HSE 8 MHz → 168 MHz).
    static func clockConfigC(family: String) -> String {
        let f7 = family == "F7"
        let m = f7 ? 25 : 8, n = f7 ? 432 : 336, q = f7 ? 9 : 7
        let latency = f7 ? "FLASH_LATENCY_7" : "FLASH_LATENCY_5"
        let overdrive = f7 ? "\n            if (HAL_PWREx_EnableOverDrive() != HAL_OK) { return; }" : ""
        let hse = f7 ? "25" : "8", hz = f7 ? "216" : "168"
        let board = f7 ? "STM32F746G-DISCO" : "STM32F4-DISCO"
        return """
        /* Horloge système : HSE \(hse) MHz + PLL -> \(hz) MHz (\(board)).
         * Sans cet appel, le MCU resterait sur HSI 16 MHz. Généré par CProjectLauncher. */
        static void system_clock_config(void) {
            RCC_OscInitTypeDef osc = {0};
            RCC_ClkInitTypeDef clk = {0};
            __HAL_RCC_PWR_CLK_ENABLE();
            __HAL_PWR_VOLTAGESCALING_CONFIG(PWR_REGULATOR_VOLTAGE_SCALE1);
            osc.OscillatorType = RCC_OSCILLATORTYPE_HSE;
            osc.HSEState       = RCC_HSE_ON;
            osc.PLL.PLLState   = RCC_PLL_ON;
            osc.PLL.PLLSource  = RCC_PLLSOURCE_HSE;
            osc.PLL.PLLM = \(m); osc.PLL.PLLN = \(n); osc.PLL.PLLP = RCC_PLLP_DIV2; osc.PLL.PLLQ = \(q);
            if (HAL_RCC_OscConfig(&osc) != HAL_OK) { return; }\(overdrive)
            clk.ClockType      = RCC_CLOCKTYPE_HCLK | RCC_CLOCKTYPE_SYSCLK
                               | RCC_CLOCKTYPE_PCLK1 | RCC_CLOCKTYPE_PCLK2;
            clk.SYSCLKSource   = RCC_SYSCLKSOURCE_PLLCLK;
            clk.AHBCLKDivider  = RCC_SYSCLK_DIV1;
            clk.APB1CLKDivider = RCC_HCLK_DIV4;
            clk.APB2CLKDivider = RCC_HCLK_DIV2;
            (void)HAL_RCC_ClockConfig(&clk, \(latency));
        }
        """
    }

    /// Base « GPIO (sortie TOR) en HAL », une seule broche. main.c minimal et
    /// autonome, calqué sur une démo GPIO HAL classique : horloge système (PLL),
    /// une broche configurée en sortie push-pull, clignotement. Variante selon le
    /// noyau (super-boucle, CMSIS-RTOS2, FreeRTOS natif). Les composants HAL
    /// Common/Cortex/RCC/PWR/GPIO et le stm32f<..>xx_hal_conf.h sont déjà fournis
    /// à tout projet CMSIS-Driver (voir `components`), donc rien à cocher en plus.
    /// En FreeRTOS, le temps système HAL est sur TIM6 (fichier timebase ajouté par
    /// le créateur) : HAL_Init() ne touche donc pas au SysTick du noyau.
    static func gpioStarterMainC(projectName: String, device: STM32PackDevice, rtos: RTOSChoice = .none) -> String {
        let f7 = device.family == "F7"
        let port = f7 ? "I" : "D"
        let bit  = f7 ? "1" : "12"
        let pinComment = f7 ? "PI1 = LD1 (LED verte, aussi D13)" : "PD12 = LED verte"
        let halHeader = "stm32\(device.family.lowercased())xx_hal.h"
        let clock = clockConfigC(family: device.family)   // définit system_clock_config()

        let header = """
        /* \(projectName) — base GPIO (sortie TOR) en HAL, une seule broche.
         * Généré par CProjectLauncher. Broche de démo : \(pinComment).
         * Pour une autre sortie : change GPIO_PORT, GPIO_PIN et GPIO_CLOCK().
         */
        #include "\(halHeader)"
        """

        let defines = """
        #define GPIO_PORT     GPIO\(port)
        #define GPIO_PIN      GPIO_PIN_\(bit)
        #define GPIO_CLOCK()  __HAL_RCC_GPIO\(port)_CLK_ENABLE()

        static void gpio_init(void) {
            GPIO_CLOCK();
            GPIO_InitTypeDef io = {0};
            io.Pin   = GPIO_PIN;
            io.Mode  = GPIO_MODE_OUTPUT_PP;
            io.Pull  = GPIO_NOPULL;
            io.Speed = GPIO_SPEED_FREQ_LOW;
            HAL_GPIO_Init(GPIO_PORT, &io);
            HAL_GPIO_WritePin(GPIO_PORT, GPIO_PIN, GPIO_PIN_RESET);
        }
        """

        switch rtos {
        case .none:
            return """
            \(header)

            \(clock)

            \(defines)

            int main(void) {
                HAL_Init();                /* NVIC, base de temps (SysTick) */
                system_clock_config();     /* PLL : passe à la pleine fréquence */
                SystemCoreClockUpdate();
                gpio_init();
                for (;;) {
                    HAL_GPIO_TogglePin(GPIO_PORT, GPIO_PIN);
                    HAL_Delay(500);
                }
            }
            """
        case .cmsisRTOS2:
            return """
            \(header)
            #include "cmsis_os2.h"

            \(clock)

            \(defines)

            static void blink_task(void *arg) {
                (void)arg;
                gpio_init();
                for (;;) {
                    HAL_GPIO_TogglePin(GPIO_PORT, GPIO_PIN);
                    osDelay(500);
                }
            }

            int main(void) {
                HAL_Init();                /* temps système HAL sur TIM6 (projet FreeRTOS) */
                system_clock_config();
                SystemCoreClockUpdate();
                osKernelInitialize();
                osThreadNew(blink_task, NULL, NULL);
                osKernelStart();
                for (;;) { }
            }
            """
        case .freertosNative:
            return """
            \(header)
            #include "FreeRTOS.h"
            #include "task.h"

            \(clock)

            \(defines)

            static void blink_task(void *arg) {
                (void)arg;
                gpio_init();
                for (;;) {
                    HAL_GPIO_TogglePin(GPIO_PORT, GPIO_PIN);
                    vTaskDelay(pdMS_TO_TICKS(500));
                }
            }

            int main(void) {
                HAL_Init();                /* temps système HAL sur TIM6 (projet FreeRTOS) */
                system_clock_config();
                SystemCoreClockUpdate();
                (void)xTaskCreate(blink_task, "blink", 192, NULL, 2, NULL);
                vTaskStartScheduler();
                for (;;) { }           /* atteint seulement si l'ordonnanceur ne démarre pas */
            }
            """
        }
    }

    /// main.c de démonstration : seuls les blocs des options cochées sont
    /// gardés (voir CMSISDriverMainTemplate). Le premier UART coché sert de
    /// console (printf), le second renvoie en écho ce qu'il reçoit.
    static func mainC(projectName: String, device: STM32PackDevice, board: DriverBoard, options: [DriverOption], rtos: RTOSChoice = .none) -> String {
        func of(_ kind: DriverKind) -> [DriverOption] { options.filter { $0.kind == kind } }
        let uarts = of(.uart), spis = of(.spi), i2cs = of(.i2c), cans = of(.can), adcs = of(.adc)

        var tags: Set<String> = [device.family]
        if !uarts.isEmpty { tags.insert("UART") }
        if uarts.count > 1 { tags.insert("UARTB") }
        if !spis.isEmpty { tags.insert("SPI") }
        if !i2cs.isEmpty { tags.insert("I2C") }
        if !cans.isEmpty { tags.insert("CAN") }
        if !adcs.isEmpty { tags.insert("ADC") }
        if adcs.count > 1 { tags.insert("ADCB") }

        var pinLines = board.ledLines
        for option in options where option.kind != .adc {
            var role = ""
            if option.kind == .uart {
                role = ", 115200 8N1" + (option.id == uarts.first?.id ? " (console printf)" : " (echo)")
            }
            if option.kind == .can { role = ", boucle interne par defaut" }
            pinLines.append(" *   " + pad(option.kind.rawValue, 9) + " \(option.peripheral) : \(option.detail)\(role)")
        }
        if !adcs.isEmpty {
            pinLines.append(" *   " + pad("ADC", 9) + " ADC1 : " + adcs.map { $0.detail }.joined(separator: ", ")
                            + ", temperature, VREFINT")
        }

        var adcInit: [String] = []
        for adc in adcs {
            let port = String(adc.adcPin.dropFirst().prefix(1))
            let number = String(adc.adcPin.dropFirst(2))
            adcInit += ["    __HAL_RCC_GPIO\(port)_CLK_ENABLE();",
                        "    io.Pin = GPIO_PIN_\(number);                                      /* \(adc.adcPin) */",
                        "    HAL_GPIO_Init(GPIO\(port), &io);"]
        }

        let firstADC = adcs.first?.adcPin ?? ""
        let mode1: String
        switch (device.family, adcs.isEmpty) {
        case ("F4", false): mode1 = "bargraphe " + firstADC
        case ("F4", true): mode1 = "chenillard"
        case (_, false): mode1 = "seuil " + firstADC
        default: mode1 = "clignotement rapide"
        }

        let features = options.map { $0.kind == .adc ? "ADC \($0.adcPin)" : $0.peripheral }
        let boardName = device.board.name.components(separatedBy: " (").first ?? device.board.name
        let substitutions: [String: String] = [
            "PROJECT": projectName,
            "BOARD": boardName,
            "CHIP": device.id,
            "FEATURES": features.isEmpty ? "aucun (LED et bouton seulement)" : features.joined(separator: ", "),
            "DFP": device.pinnedPack,
            "DEVDIR": device.deviceDirName,
            "ADC_NOTE": adcs.isEmpty ? "" : ", ADC",
            "HAL_HEADER": "stm32\(device.family.lowercased())xx_hal.h",
            "PINS": pinLines.joined(separator: "\n"),
            "UART_DRV": uarts.first?.driver ?? "",
            "UARTB_DRV": uarts.count > 1 ? uarts[1].driver : "",
            "UARTB_NAME": uarts.count > 1 ? uarts[1].peripheral : "",
            "SPI_DRV": spis.first?.driver ?? "",
            "SPI_LOOP_HINT": board.spiLoopHint,
            "I2C_DRV": i2cs.first?.driver ?? "",
            "CAN_DRV": cans.first?.driver ?? "",
            "ADC_CH_A": adcs.first?.adcChannel ?? "",
            "ADC_NAME_A": firstADC,
            "ADC_CH_B": adcs.count > 1 ? adcs[1].adcChannel : "",
            "ADC_NAME_B": adcs.count > 1 ? adcs[1].adcPin : "",
            "ADC_PINS_INIT": adcInit.joined(separator: "\n"),
            "MODE1_NAME": mode1,
            "CLOCK_CONFIG": clockConfigC(family: device.family)
        ]
        if let tag = rtos.templateTag {
            tags.insert(tag)
            return render(CMSISDriverFreeRTOSMainTemplate.text, tags: tags, substitutions: substitutions)
        }
        return render(CMSISDriverMainTemplate.text, tags: tags, substitutions: substitutions)
    }

    private static func pad(_ text: String, _ width: Int) -> String {
        text.count >= width ? text : text + String(repeating: " ", count: width - text.count)
    }

    /// Garde les lignes dont le bloc est actif. Une ligne `//@EXPR` ouvre un
    /// bloc (remplace le précédent), `//@END` revient au texte commun.
    /// EXPR : termes séparés par `|` (OU), facteurs par `+` (ET), `!` = NON.
    static func render(_ template: String, tags: Set<String>, substitutions: [String: String]) -> String {
        var output: [String] = []
        var active = true
        for line in template.components(separatedBy: "\n") {
            let trimmed = line.trimmingCharacters(in: .whitespaces)
            if trimmed.hasPrefix("//@") {
                let expression = String(trimmed.dropFirst(3))
                active = expression == "END" ? true : evaluate(expression, tags: tags)
                continue
            }
            if active { output.append(line) }
        }
        var text = output.joined(separator: "\n")
        for (key, value) in substitutions {
            text = text.replacingOccurrences(of: "{{\(key)}}", with: value)
        }
        return text
    }

    private static func evaluate(_ expression: String, tags: Set<String>) -> Bool {
        expression.components(separatedBy: "|").contains { term in
            term.components(separatedBy: "+").allSatisfy { factor in
                factor.hasPrefix("!") ? !tags.contains(String(factor.dropFirst())) : tags.contains(factor)
            }
        }
    }

    static func readme(projectName: String, device: STM32PackDevice, board: DriverBoard, options: [DriverOption], rtos: RTOSChoice = .none) -> String {
        let lines = options.map { "- **\($0.title)** : \($0.detail)" }
        let boardName = device.board.name.components(separatedBy: " (").first ?? device.board.name
        let uarts = options.filter { $0.kind == .uart }
        let console = uarts.first.map { "Console `printf` : \($0.peripheral), 115200 bauds." } ?? "Pas d'UART : `printf` ne sort nulle part."
        let rtosSection = rtos.isOn ? """


        ## FreeRTOS (\(rtos.label))

        Noyau fourni par le pack `ARM::CMSIS-FreeRTOS@11.3.3` (composants
        `RTOS&FreeRTOS:*` + `CMSIS:RTOS2:FreeRTOS&Cortex-M` pour l'API CMSIS-RTOS2).
        Le `main.c` crée **une tâche de démonstration par périphérique coché**
        (battement de cœur sur la LED ; console UART ; test en boucle SPI ; scan I2C ;
        émission/réception CAN ; mesures ADC) puis démarre l'ordonnanceur. Le code des
        tâches est commun aux deux API (macro `DELAY_MS`) ; seuls `osThreadNew` /
        `xTaskCreate` diffèrent. 11.3.3 est la version la plus récente compatible
        CMSIS 6.3.0 (le pack exige seulement CMSIS >= 6.0.0).

        Si le pack n'est pas installé : `cpackget add ARM::CMSIS-FreeRTOS@11.3.3`,
        puis le bouton **Préparer** du lanceur (ou `csolution update-rte`).

        Intégration du temps système : le **SysTick appartient au noyau FreeRTOS** ;
        le temps HAL (`HAL_GetTick`/`HAL_Delay`) vient de **TIM6**
        (`stm32_hal_timebase_tim6.c`). C'est le point qui évite le conflit classique
        HAL/FreeRTOS sur `SysTick_Handler`.

        `FreeRTOSConfig.h` se trouve dans `RTE/RTOS/` après `update-rte` : règle-y
        l'horloge, la taille du tas et les priorités. Ce fichier est à toi.

        > **Largeur du tick (Cortex-M).** Avec le pack 11.3.3 épinglé, rien à faire.
        > Si tu rétrogrades sous 11.3.3, le template natif met par défaut
        > `configTICK_TYPE_WIDTH_IN_BITS` sur `TICK_TYPE_WIDTH_64_BITS`, que le port
        > Cortex-M refuse (`#error ... unsupported tick type width`, puis `TickType_t`
        > indéfini en cascade) : ouvre alors `RTE/RTOS/FreeRTOSConfig.h` et mets la
        > valeur à `TICK_TYPE_WIDTH_32_BITS`. La variante CMSIS-RTOS2 n'est pas
        > concernée (elle utilise `configUSE_16_BIT_TICKS 0`).

        > **FreeRTOS natif : config corrigée automatiquement.** Le template *générique*
        > du pack est incomplet pour Cortex-M et, tel quel, la démo ne démarre pas
        > (seule la bannière sort, aucune tâche). CProjectLauncher corrige donc
        > `RTE/RTOS/FreeRTOSConfig.h` après `update-rte` (voir le journal) :
        > 1. **priorités** `configKERNEL_INTERRUPT_PRIORITY` et
        >    `configMAX_SYSCALL_INTERRUPT_PRIORITY` passées de `0` (placeholder invalide,
        >    le `configASSERT` du port boucle) à `(15<<4)` et `(5<<4)` (4 bits NVIC) ;
        > 2. **routage des handlers** : `#define vPortSVCHandler SVC_Handler`,
        >    `xPortPendSVHandler PendSV_Handler`, `xPortSysTickHandler SysTick_Handler` ;
        > 3. **tas** `configTOTAL_HEAP_SIZE` 4096 → 12288 (jusqu'à 6 tâches + idle +
        >    timer ne tiennent pas dans 4096, `vTaskStartScheduler` échoue en silence) ;
        > 4. **horloge** `configCPU_CLOCK_HZ` 20 MHz (figé par le template) → fréquence
        >    réelle du cœur, sinon le SysTick est ~10× trop rapide (LD1 et `vTaskDelay`
        >    faux : LD1 clignoterait à ~10 Hz au lieu de 1 Hz).
        >
        > Si tu régénères le RTE ou repars d'un vieux projet, réapplique ces 3 points
        > à la main. La variante CMSIS-RTOS2 a une config correcte d'origine (non touchée).
        """ : ""
        return """
        # \(projectName)

        Démo CMSIS-Driver\(rtos.isOn ? " + FreeRTOS" : "") pour \(boardName) (\(device.id)), générée par
        CProjectLauncher (onglet STM32 · CMSIS-Driver). DFP : `\(device.pinnedPack)`,
        framework Classic (configuration dans `RTE_Device.h`, sans CubeMX).\(rtosSection)

        ## Périphériques

        - **LED et bouton** : \(board.ledSummary)
        \(lines.isEmpty ? "- aucun autre périphérique" : lines.joined(separator: "\n"))

        \(console)

        Le lanceur a ajouté les composants dans `\(projectName).cproject.yml`, lancé
        `csolution update-rte`, puis activé les périphériques et leurs broches dans
        `RTE/Device/\(device.deviceDirName)/RTE_Device.h` (DMA désactivé). Ce fichier
        est à toi : `update-rte` ne l'écrase pas.

        ## Compiler et flasher

        Dans VS Code, vue CMSIS : **Build**, puis **Load & Run** (ST-Link@pyOCD).

        ## Ajouter un périphérique plus tard

        1. Ajoute le composant (`Keil::CMSIS Driver:SPI`…) dans le `cproject.yml`.
        2. `csolution list dependencies \(projectName).csolution.yml` : ajoute ce qui est signalé MISSING.
        3. Bouton **Préparer** du lanceur (ou `csolution update-rte`).
        4. Active le périphérique et ses broches dans `RTE_Device.h`.
        """
    }
}

/// Modifie RTE_Device.h (framework Classic des DFP Keil 2.x) : active un
/// périphérique, choisit ses broches et désactive son DMA.
///
/// Le fichier est annoté pour l'assistant de configuration (Configuration
/// Wizard) et le lanceur suit les mêmes règles que lui :
/// - `// <o> SPI1_SCK Pin <0=>PA5 <1=>PB3` règle le `#define` qui suit
///   (dont le nom peut différer de l'étiquette : RTE_SPI1_SCL_PORT_ID) ;
/// - `// <oN> …` dans un bloc `<e>` règle le N-ième `#define` après celui du bloc ;
/// - `// <e> SPI1_NSS Pin` + Port + Bit : broche libre (NSS des SPI).
/// Le choix ne dépend donc pas de la numérotation propre à chaque version du pack.
enum RTEDeviceConfigurator {

    struct Outcome {
        let success: Bool
        let log: [String]
    }

    static func configure(fileAt url: URL, options: [DriverOption]) -> Outcome {
        guard let data = try? Data(contentsOf: url) else {
            return Outcome(success: false, log: ["RTE_Device.h introuvable : \(url.path)"])
        }
        // Les fichiers des packs Keil sont souvent en Latin-1 (caractères
        // spéciaux dans les commentaires) : on réécrit dans le même encodage.
        let encoding: String.Encoding = String(data: data, encoding: .utf8) != nil ? .utf8 : .isoLatin1
        guard let text = String(data: data, encoding: encoding) else {
            return Outcome(success: false, log: ["RTE_Device.h illisible"])
        }

        var editor = WizardEditor(text: text)
        var log: [String] = []
        var success = true

        for option in options where option.kind != .adc {
            let p = option.peripheral
            guard editor.enable(peripheral: p) else {
                log.append("⚠️ \(p) : section absente de RTE_Device.h")
                success = false
                continue
            }
            var done: [String] = []
            for pin in option.pins {
                if let problem = editor.selectPin(label: "\(p)_\(pin.signal)", pin: pin.pin) {
                    log.append("⚠️ \(p)_\(pin.signal) = \(pin.pin) : \(problem)")
                    success = false
                } else {
                    done.append("\(pin.signal) = \(pin.pin)")
                }
            }
            let dma = editor.disableDMA(peripheral: p)
            log.append("\(p) activé" + (done.isEmpty ? "" : " : " + done.joined(separator: ", "))
                       + (dma.isEmpty ? "" : " (DMA désactivé : \(dma.joined(separator: ", ")))"))
        }

        do {
            guard let out = editor.text.data(using: encoding) else { throw CocoaError(.fileWriteInapplicableStringEncoding) }
            try out.write(to: url, options: .atomic)
        } catch {
            return Outcome(success: false, log: log + ["Écriture de RTE_Device.h impossible : \(error.localizedDescription)"])
        }
        return Outcome(success: success, log: log)
    }

    /// Édition ligne par ligne, en conservant les fins de ligne (CRLF ou LF).
    private struct WizardEditor {
        private var lines: [String]
        private let crlf: Bool
        private let defineRegex = try! NSRegularExpression(pattern: "^(\\s*#define\\s+(\\w+)\\s+)(\\S+)(.*)$")

        init(text: String) {
            crlf = text.contains("\r\n")
            lines = text.components(separatedBy: crlf ? "\r\n" : "\n")
        }

        var text: String { lines.joined(separator: crlf ? "\r\n" : "\n") }

        // MARK: Outils

        private func firstMatch(_ regex: NSRegularExpression, _ line: String) -> NSTextCheckingResult? {
            regex.firstMatch(in: line, range: NSRange(line.startIndex..., in: line))
        }

        private func group(_ match: NSTextCheckingResult, _ index: Int, in line: String) -> String? {
            guard match.range(at: index).location != NSNotFound,
                  let range = Range(match.range(at: index), in: line) else { return nil }
            return String(line[range])
        }

        private func isDefine(_ index: Int) -> Bool { firstMatch(defineRegex, lines[index]) != nil }

        /// Indice du N-ième `#define` (0 = le premier) après la ligne `start`.
        private func define(after start: Int, skipping n: Int = 0) -> Int? {
            var count = -1
            var index = start + 1
            while index < lines.count {
                if isDefine(index) {
                    count += 1
                    if count == n { return index }
                }
                index += 1
            }
            return nil
        }

        private func value(at index: Int) -> String {
            guard let match = firstMatch(defineRegex, lines[index]) else { return "" }
            return group(match, 3, in: lines[index]) ?? ""
        }

        @discardableResult
        private mutating func setValue(at index: Int, to value: String) -> String {
            let line = lines[index]
            guard let match = firstMatch(defineRegex, line),
                  let head = group(match, 1, in: line),
                  let name = group(match, 2, in: line) else { return "" }
            lines[index] = head + value + (group(match, 4, in: line) ?? "")
            return name
        }

        private func lineIndex(matching pattern: String) -> (index: Int, match: NSTextCheckingResult, line: String)? {
            guard let regex = try? NSRegularExpression(pattern: pattern) else { return nil }
            for (index, line) in lines.enumerated() {
                if let match = firstMatch(regex, line) { return (index: index, match: match, line: line) }
            }
            return nil
        }

        // MARK: Opérations

        /// `// <e> USART2 (…)` → le `#define` qui suit passe à 1 ; à défaut, `#define RTE_USART2`.
        mutating func enable(peripheral p: String) -> Bool {
            let escaped = NSRegularExpression.escapedPattern(for: p)
            if let found = lineIndex(matching: "^\\s*//\\s*<e>\\s*" + escaped + "\\s*\\("),
               let target = define(after: found.index) {
                setValue(at: target, to: "1")
                return true
            }
            for index in lines.indices where isDefine(index) {
                if let match = firstMatch(defineRegex, lines[index]), group(match, 2, in: lines[index]) == "RTE_" + p {
                    setValue(at: index, to: "1")
                    return true
                }
            }
            return false
        }

        /// Choisit la broche `pin` pour le signal `label` (ex. SPI1_SCK). nil si réussi, sinon la raison.
        mutating func selectPin(label: String, pin: String) -> String? {
            let escaped = NSRegularExpression.escapedPattern(for: label)

            // 1. Liste de broches : // <o> LABEL Pin <0=>PA5 <1=>PB3
            if let found = lineIndex(matching: "^\\s*//\\s*<o(\\d*)(?:\\.\\d+)?>\\s*" + escaped + "\\s+Pin\\b(.*)$") {
                let index = found.index, match = found.match, line = found.line
                let options = group(match, 2, in: line) ?? ""
                guard let choice = optionValue(in: options, named: pin) else {
                    return "broche non proposée par RTE_Device.h"
                }
                let offset = Int(group(match, 1, in: line) ?? "") ?? -1
                let target: Int?
                if offset < 0 {
                    target = define(after: index)
                } else {
                    // <oN> : N-ième #define après celui du bloc <e> englobant.
                    let blockStart = (0..<index).last { lines[$0].range(of: "^\\s*//\\s*<e", options: .regularExpression) != nil }
                    target = blockStart.flatMap { define(after: $0, skipping: offset) }
                }
                guard let t = target else { return "#define associé introuvable" }
                setValue(at: t, to: choice)
                return nil
            }

            // 2. Broche libre : // <e> LABEL Pin, puis Port (<o1>) et Bit (<o2>)
            if let found = lineIndex(matching: "^\\s*//\\s*<e\\d*>\\s*" + escaped + "\\s+Pin\\b") {
                let index = found.index
                let chars = Array(pin)
                guard chars.count >= 3, chars[0] == "P",
                      let portIndex = Array("ABCDEFGHIJK").firstIndex(of: chars[1]),
                      let enableLine = define(after: index),
                      let portLine = define(after: index, skipping: 1),
                      let bitLine = define(after: index, skipping: 2) else {
                    return "réglage port/bit introuvable"
                }
                let bit = String(chars[2...])
                let current = value(at: portLine)
                let port: String
                if current.hasPrefix("GPIO_PORT(") {
                    port = "GPIO_PORT(\(portIndex))"
                } else if current.hasPrefix("GPIO") {
                    port = "GPIO\(chars[1])"
                } else {
                    port = String(portIndex)
                }
                setValue(at: enableLine, to: "1")
                setValue(at: portLine, to: port)
                setValue(at: bitLine, to: bit)
                return nil
            }
            return "réglage absent de RTE_Device.h"
        }

        /// Valeur de l'option `name` dans « <0=>PA5 <1=>PB3 ».
        private func optionValue(in options: String, named name: String) -> String? {
            guard let regex = try? NSRegularExpression(pattern: "<(\\d+)=>\\s*([A-Za-z0-9_]+)") else { return nil }
            for match in regex.matches(in: options, range: NSRange(options.startIndex..., in: options)) {
                if group(match, 2, in: options) == name { return group(match, 1, in: options) }
            }
            return nil
        }

        /// Met à 0 les `#define RTE_<p>_…DMA 1` (DMA Rx/Tx) : les drivers
        /// fonctionnent alors par interruptions.
        mutating func disableDMA(peripheral p: String) -> [String] {
            var names: [String] = []
            let prefix = "RTE_\(p)_"
            for index in lines.indices {
                guard let match = firstMatch(defineRegex, lines[index]),
                      let name = group(match, 2, in: lines[index]),
                      name.hasPrefix(prefix), name.hasSuffix("DMA"),
                      value(at: index) == "1" else { continue }
                setValue(at: index, to: "0")
                names.append(String(name.dropFirst(prefix.count)))
            }
            return names
        }
    }
}
