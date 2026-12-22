// Généré à partir des modèles C de l'onglet STM32 · LVGL (main.c, board.c,
// lv_port.c, ui.c…). Lignes //@EXPR : voir CMSISDriverTemplates.render.
// Les 12 combinaisons d'options (CONSOLE, PERF ; écran : exemple, WIDGETS, EEZ)
// compilent et se lient
// sans avertissement avec -Wall -Wextra -Wconversion -Wshadow -Werror
// (HAL ST F7, CMSIS 6, CMSIS-FreeRTOS 11.3.0, LVGL 9.6.0), à -Og (et -O2 pour celles essayées),
// y compris avec seulement 64 Ko de RAM interne en RAM0.
enum LVGLSourceTemplates {
    static let mainC = #"""
/*
 * {{PROJECT}} — IHM LVGL 9 sous FreeRTOS, STM32F746G-DISCO (STM32F746NG).
 * Généré par CProjectLauncher (onglet STM32 · LVGL).
 *
 * Packs : {{DFP}}, {{FREERTOS_PACK}}, {{LVGL_PACK}}.
 *
 * Tâches (API CMSIS-RTOS2 ; l'API FreeRTOS native reste utilisable) :
 *   gui  priorité normale  LVGL : lv_timer_handler() en boucle, écran, tactile
//@!EEZ
 *   app  sous la normale   exemple de tâche métier qui met l'écran à jour
//@EEZ
 *   app  sous la normale   exemple de tâche métier, à compléter
 *
 * Interface : dessinée dans EEZ Studio ({{PROJECT}}.eez-project), code généré
 * dans eez/. Les actions des widgets s'écrivent dans ui_actions.c.
//@END
 * LVGL crée aussi sa tâche de dessin (LV_DRAW_THREAD_STACK_SIZE, 8 Ko).
 *
 * Règle d'or : seule la tâche gui appelle LVGL librement. Toute autre tâche
 * encadre ses appels LVGL par lv_lock() / lv_unlock().
 *
 * Mémoire : images et tas LVGL en SDRAM (voir board.h), piles des tâches dans
 * le tas FreeRTOS (configTOTAL_HEAP_SIZE, RTE/RTOS/FreeRTOSConfig.h).
 */
#include <stdio.h>
#include "RTE_Components.h"
#include CMSIS_device_header
#include "stm32f7xx_hal.h"
#include "cmsis_os2.h"
#include "FreeRTOS.h"
#include "task.h"
#include "lvgl.h"
#include "board.h"
#include "lv_port.h"
//@!EEZ
#include "ui.h"
//@EEZ
#include "eez/ui.h"                     /* interface générée par EEZ Studio */
//@END

/* ------------------------------------------------------------------------ */
/* Base de temps de la HAL sur le tick du noyau                              */
/* ------------------------------------------------------------------------ */
/* Le SysTick appartient à FreeRTOS. HAL_GetTick() renvoie donc le tick du
   noyau ; avant son démarrage, une attente active d'environ 1 ms par appel
   suffit aux temporisations de la HAL (oscillateurs, SDRAM). */
uint32_t HAL_GetTick(void) {
    static uint32_t ticks;
    if (osKernelGetState() == osKernelRunning) {
        return osKernelGetTickCount();
    }
    for (uint32_t i = SystemCoreClock >> 14; i > 0u; i--) {
        __NOP();
        __NOP();
    }
    return ++ticks;
}

/* La HAL ne doit pas reprogrammer le SysTick. */
HAL_StatusTypeDef HAL_InitTick(uint32_t TickPriority) {
    (void)TickPriority;
    return HAL_OK;
}

/* ------------------------------------------------------------------------ */
/* Erreurs détectées par FreeRTOS (configCHECK_FOR_STACK_OVERFLOW = 2)       */
/* ------------------------------------------------------------------------ */
void vApplicationStackOverflowHook(TaskHandle_t task, char *name) {
    (void)task;
    (void)name;                         /* nom de la tâche fautive : visible au débogueur */
    board_fatal();
}

void vApplicationMallocFailedHook(void) {
    board_fatal();                      /* tas FreeRTOS épuisé : augmente configTOTAL_HEAP_SIZE */
}

/* ------------------------------------------------------------------------ */
/* Tâches                                                                    */
/* ------------------------------------------------------------------------ */
static void gui_thread(void *argument) {
    (void)argument;
//@CONSOLE
    console_init();
    printf("\n{{PROJECT}} - STM32F746G-DISCO a %lu MHz, FreeRTOS + LVGL %d.%d.%d\n",
           (unsigned long)(SystemCoreClock / 1000000u), LVGL_VERSION_MAJOR, LVGL_VERSION_MINOR, LVGL_VERSION_PATCH);
//@END
    bool touch_ok = lv_port_init();
//@CONSOLE
    printf("Ecran 480x272 pret, tactile FT5336 : %s\n",
           touch_ok ? "OK" : "pas encore pret (nouvel essai toutes les 0,5 s)");
//@EEZ+!CONSOLE
    (void)touch_ok;                                       /* l'écran fonctionne aussi sans tactile */
//@END

//@!EEZ
    lv_lock();
    ui_init(touch_ok);
    lv_unlock();
//@EEZ
    lv_lock();
    ui_init();                                            /* écrans dessinés dans EEZ Studio */
    lv_unlock();
//@END

    for (;;) {
        uint32_t wait_ms = lv_timer_handler();             /* prend lv_lock() lui-même */
//@EEZ
        lv_lock();
        ui_tick();                                        /* mises à jour des écrans EEZ */
        lv_unlock();
//@END
        if (wait_ms > LV_DEF_REFR_PERIOD) { wait_ms = LV_DEF_REFR_PERIOD; }
        if (wait_ms == 0u) { wait_ms = 1u; }
        osDelay(wait_ms);
    }
}

//@!EEZ
/* Exemple de tâche métier : lit le bouton et publie un état deux fois par
   seconde. Remplace son contenu par ta logique (capteurs, communication…). */
static void app_thread(void *argument) {
    (void)argument;
    uint32_t next = osKernelGetTickCount();
    for (;;) {
        next += 500u;
        osDelayUntil(next);

        uint32_t uptime_s  = osKernelGetTickCount() / osKernelGetTickFreq();
        uint32_t free_heap = (uint32_t)xPortGetFreeHeapSize();       /* API FreeRTOS native */
        bool     pressed   = board_button_pressed();

        lv_lock();                                                  /* accès LVGL hors tâche gui */
        ui_update_status(uptime_s, free_heap, pressed);
        lv_unlock();
    }
}
//@EEZ
/* Tâche métier : remplace son contenu par ta logique (capteurs,
   communication…). Pour modifier l'interface depuis cette tâche, encadre les
   appels LVGL par lv_lock() / lv_unlock(), avec les widgets nommés dans EEZ
   Studio (champ « Identifier », déclarés dans eez/screens.h) :

       lv_lock();
       lv_label_set_text(objects.title, "Nouveau texte");
       lv_unlock();
*/
static void app_thread(void *argument) {
    (void)argument;
    for (;;) {
        osDelay(1000u);
    }
}
//@END

static const osThreadAttr_t gui_attr = {
    .name       = "gui",
    .stack_size = 6u * 1024u,
    .priority   = osPriorityNormal,
};

static const osThreadAttr_t app_attr = {
    .name       = "app",
    .stack_size = 1024u,
    .priority   = osPriorityBelowNormal,
};

int main(void) {
    board_init();                       /* HAL, 200 MHz, caches, MPU, SDRAM, LED, bouton */

    osKernelInitialize();
    if (osThreadNew(gui_thread, NULL, &gui_attr) == NULL) { board_fatal(); }
    if (osThreadNew(app_thread, NULL, &app_attr) == NULL) { board_fatal(); }
    osKernelStart();                    /* ne revient pas */

    for (;;) { }
}
"""#

    static let boardH = #"""
/*
 * board.h — matériel de la STM32F746G-DISCO utilisé par {{PROJECT}}.
 * Généré par CProjectLauncher (onglet STM32 · LVGL).
 *
 * Tout ce qui touche aux registres est dans board.c : horloges, caches, MPU,
 * SDRAM, écran LTDC, dalle tactile FT5336, LED, bouton{{CONSOLE_NOTE}}.
 */
#ifndef BOARD_H
#define BOARD_H

#include <stdbool.h>
#include <stdint.h>

/* Écran RK043FN48H : 480 x 272, RGB565 (2 octets par pixel) */
#define LCD_WIDTH           480u
#define LCD_HEIGHT          272u
#define LCD_FB_SIZE         (LCD_WIDTH * LCD_HEIGHT * 2u)       /* 261 120 octets */

/* SDRAM externe MT48LC4M32B2 : 8 Mo à partir de 0xC0000000.
 *
 *   0xC0000000  image 0 (LTDC / LVGL)          255 Ko
 *   0xC0040000  image 1 (double tampon)        255 Ko
 *   0xC0100000  tas LVGL (LV_MEM_ADR)          1 Mo
 *   0xC0200000  libre pour l'application       6 Mo
 *
 * Le tas LVGL est réglé dans RTE/LVGL/lv_conf_cmsis.h : LV_MEM_ADR et
 * LV_MEM_SIZE doivent rester cohérents avec LVGL_HEAP_ADDR et LVGL_HEAP_SIZE.
 */
#define SDRAM_BASE          0xC0000000u
#define SDRAM_SIZE          0x00800000u
#define LCD_FB0_ADDR        (SDRAM_BASE + 0x00000000u)
#define LCD_FB1_ADDR        (SDRAM_BASE + 0x00040000u)
#define LVGL_HEAP_ADDR      (SDRAM_BASE + 0x00100000u)
#define LVGL_HEAP_SIZE      0x00100000u
#define SDRAM_APP_ADDR      (SDRAM_BASE + 0x00200000u)
#define SDRAM_APP_SIZE      (SDRAM_SIZE - 0x00200000u)

/* Priorité des interruptions qui appellent l'API RTOS (…FromISR, osXxx) :
   numériquement >= configMAX_SYSCALL_INTERRUPT_PRIORITY >> 4 = 8. */
#define BOARD_IRQ_PRIO_RTOS 10u

/* Démarrage : HAL, horloge 200 MHz (HSE 25 MHz + PLL), caches, MPU, SDRAM,
   LED et bouton. À appeler en premier dans main(), avant le noyau. */
void board_init(void);

/* Erreur fatale : interruptions coupées, LED qui clignote vite. */
void board_fatal(void);

/* LED verte LD1 (PI1) et bouton bleu B1 (PI11) */
void board_led(bool on);
void board_led_toggle(void);
bool board_button_pressed(void);

/* Écran : LTDC, couche 1 en RGB565 sur l'image `framebuffer`, rétroéclairage. */
void lcd_init(uint32_t framebuffer);

/* Change l'image affichée au prochain retour de trame (pas de déchirure).
   lcd_reload_callback() est appelée en interruption une fois le changement fait. */
void lcd_set_framebuffer(uint32_t framebuffer);
void lcd_reload_callback(void);        /* à définir par l'application (lv_port.c) */

/* Dalle tactile FT5336 (I2C3, PH7 = SCL, PH8 = SDA), lue par scrutation.
   Le contrôleur n'est prêt que quelques centaines de ms après la mise sous
   tension : touch_init() configure l'I2C et fait un premier essai,
   touch_probe() réessaie (un essai dure moins d'une ms). */
bool touch_init(void);                 /* false : contrôleur pas (encore) prêt */
bool touch_probe(void);
bool touch_read(int16_t *x, int16_t *y);  /* true si un doigt est posé */
//@CONSOLE

/* Console série : USART1 (PA9 = TX, PB7 = RX) relié au port COM virtuel du
   ST-LINK, 115200 bauds 8N1. printf() y est redirigé (syscalls_putchar). */
void console_init(void);
//@END

#endif /* BOARD_H */
"""#

    static let boardC = #"""
/*
 * board.c — démarrage et pilotes minimaux de la STM32F746G-DISCO.
 * Généré par CProjectLauncher (onglet STM32 · LVGL).
 *
 * Horloges, LED et bouton passent par la HAL ST (composants du DFP déjà
 * utilisés par les autres onglets). SDRAM, écran, tactile{{CONSOLE_NOTE}} sont
 * pilotés directement par leurs registres : pas de composant HAL
 * supplémentaire à ajouter, et chaque réglage est visible ici.
 * Valeurs reprises du BSP ST de la carte (stm32746g_discovery_*.c).
 */
#include "RTE_Components.h"
#include CMSIS_device_header
#include "stm32f7xx_hal.h"
#include "board.h"

/* Quartz HSE de 25 MHz sur cette carte. HSE_VALUE contient un transtypage
   dans le stm32f7xx_hal_conf.h du pack Keil, interdit dans un #if : on le
   vérifie à la compilation (C11). */
_Static_assert(HSE_VALUE == 25000000U,
               "Quartz HSE de 25 MHz sur la STM32F746G-DISCO : regle HSE_VALUE a 25000000 dans RTE/Device/STM32F746NGHx/stm32f7xx_hal_conf.h");

/* ------------------------------------------------------------------------ */
/* Erreur fatale, LED et bouton                                              */
/* ------------------------------------------------------------------------ */
void board_fatal(void) {
    __disable_irq();
    RCC->AHB1ENR |= RCC_AHB1ENR_GPIOIEN;
    GPIOI->MODER = (GPIOI->MODER & ~GPIO_MODER_MODER1) | GPIO_MODER_MODER1_0;   /* PI1 en sortie */
    for (;;) {
        GPIOI->ODR ^= GPIO_ODR_OD1;
        for (volatile uint32_t i = 0; i < 1000000u; i++) { }
    }
}

/* Défaut matériel (accès invalide…) : LED rapide. Le débogueur montre l'endroit. */
void HardFault_Handler(void) { board_fatal(); }

void board_led(bool on) { HAL_GPIO_WritePin(GPIOI, GPIO_PIN_1, on ? GPIO_PIN_SET : GPIO_PIN_RESET); }
void board_led_toggle(void) { HAL_GPIO_TogglePin(GPIOI, GPIO_PIN_1); }
bool board_button_pressed(void) { return HAL_GPIO_ReadPin(GPIOI, GPIO_PIN_11) == GPIO_PIN_SET; }

static void led_button_init(void) {
    GPIO_InitTypeDef io = {0};
    __HAL_RCC_GPIOI_CLK_ENABLE();
    io.Pin   = GPIO_PIN_1;                                   /* LD1 verte, active à 1 */
    io.Mode  = GPIO_MODE_OUTPUT_PP;
    io.Pull  = GPIO_NOPULL;
    io.Speed = GPIO_SPEED_FREQ_LOW;
    HAL_GPIO_Init(GPIOI, &io);
    io.Pin   = GPIO_PIN_11;                                  /* B1 bleu, actif à 1 */
    io.Mode  = GPIO_MODE_INPUT;
    HAL_GPIO_Init(GPIOI, &io);
}

/* ------------------------------------------------------------------------ */
/* Horloges : HSE 25 MHz → PLL → 200 MHz ; PLLSAI → pixel 9,6 MHz            */
/* ------------------------------------------------------------------------ */
static void clock_init(void) {
    RCC_OscInitTypeDef       osc = {0};
    RCC_ClkInitTypeDef       clk = {0};
    RCC_PeriphCLKInitTypeDef lcd = {0};

    __HAL_RCC_PWR_CLK_ENABLE();
    __HAL_PWR_VOLTAGESCALING_CONFIG(PWR_REGULATOR_VOLTAGE_SCALE1);

    osc.OscillatorType = RCC_OSCILLATORTYPE_HSE;
    osc.HSEState       = RCC_HSE_ON;
    osc.PLL.PLLState   = RCC_PLL_ON;
    osc.PLL.PLLSource  = RCC_PLLSOURCE_HSE;
    osc.PLL.PLLM       = 25u;                                /* 25 MHz / 25 = 1 MHz */
    osc.PLL.PLLN       = 400u;                               /* VCO 400 MHz */
    osc.PLL.PLLP       = RCC_PLLP_DIV2;                      /* SYSCLK 200 MHz */
    osc.PLL.PLLQ       = 8u;
    if (HAL_RCC_OscConfig(&osc) != HAL_OK) { board_fatal(); }
    if (HAL_PWREx_EnableOverDrive() != HAL_OK) { board_fatal(); }   /* requis au-delà de 180 MHz */

    clk.ClockType      = RCC_CLOCKTYPE_SYSCLK | RCC_CLOCKTYPE_HCLK | RCC_CLOCKTYPE_PCLK1 | RCC_CLOCKTYPE_PCLK2;
    clk.SYSCLKSource   = RCC_SYSCLKSOURCE_PLLCLK;
    clk.AHBCLKDivider  = RCC_SYSCLK_DIV1;                    /* HCLK 200 MHz (SDRAM : 100 MHz) */
    clk.APB1CLKDivider = RCC_HCLK_DIV4;                      /* PCLK1 50 MHz (I2C3) */
    clk.APB2CLKDivider = RCC_HCLK_DIV2;                      /* PCLK2 100 MHz (USART1) */
    if (HAL_RCC_ClockConfig(&clk, FLASH_LATENCY_6) != HAL_OK) { board_fatal(); }
    FLASH->ACR |= FLASH_ACR_ARTEN | FLASH_ACR_PRFTEN;        /* accélérateur ART + préchargement */

    /* LTDC : 1 MHz x 192 / 5 / 4 = 9,6 MHz (valeurs du BSP ST) */
    lcd.PeriphClockSelection = RCC_PERIPHCLK_LTDC;
    lcd.PLLSAI.PLLSAIN       = 192u;
    lcd.PLLSAI.PLLSAIR       = 5u;
    lcd.PLLSAIDivR           = RCC_PLLSAIDIVR_4;
    if (HAL_RCCEx_PeriphCLKConfig(&lcd) != HAL_OK) { board_fatal(); }
}

/* ------------------------------------------------------------------------ */
/* MPU et caches                                                             */
/* ------------------------------------------------------------------------ */
/* Par défaut, 0xC0000000 est une zone « Device » : pas de cache et accès non
   alignés interdits (LVGL en fait). On déclare la SDRAM en mémoire normale,
   cache en écriture immédiate (write-through) : le LTDC lit toujours des
   images à jour, sans maintenance de cache. */
static void mpu_init(void) {
    ARM_MPU_Disable();
    ARM_MPU_SetRegionEx(0u, SDRAM_BASE,
                        ARM_MPU_RASR(1u,                     /* pas d'exécution */
                                     ARM_MPU_AP_FULL,
                                     0u, 0u,                 /* TEX = 0, non partagée */
                                     1u, 0u,                 /* C = 1, B = 0 : write-through */
                                     0x00u, ARM_MPU_REGION_SIZE_8MB));
    ARM_MPU_Enable(MPU_CTRL_PRIVDEFENA_Msk);
}

/* ------------------------------------------------------------------------ */
/* SDRAM : FMC banque 1, 16 bits, horloge HCLK / 2 = 100 MHz                 */
/* ------------------------------------------------------------------------ */
static void gpio_alternate(GPIO_TypeDef *port, uint32_t pins, uint32_t af, uint32_t pull, uint32_t speed) {
    GPIO_InitTypeDef io = {0};
    io.Pin       = pins;
    io.Mode      = GPIO_MODE_AF_PP;
    io.Pull      = pull;
    io.Speed     = speed;
    io.Alternate = af;
    HAL_GPIO_Init(port, &io);
}

static void sdram_command(uint32_t mode, uint32_t refresh_count, uint32_t mode_register) {
    while (FMC_Bank5_6->SDSR & FMC_SDSR_BUSY) { }
    FMC_Bank5_6->SDCMR = mode | FMC_SDCMR_CTB1
                       | ((refresh_count - 1u) << FMC_SDCMR_NRFS_Pos)
                       | (mode_register << FMC_SDCMR_MRD_Pos);
    while (FMC_Bank5_6->SDSR & FMC_SDSR_BUSY) { }
}

static void sdram_init(void) {
    __HAL_RCC_FMC_CLK_ENABLE();
    __HAL_RCC_GPIOC_CLK_ENABLE();
    __HAL_RCC_GPIOD_CLK_ENABLE();
    __HAL_RCC_GPIOE_CLK_ENABLE();
    __HAL_RCC_GPIOF_CLK_ENABLE();
    __HAL_RCC_GPIOG_CLK_ENABLE();
    __HAL_RCC_GPIOH_CLK_ENABLE();

    const uint32_t fmc = GPIO_AF12_FMC, up = GPIO_PULLUP, fast = GPIO_SPEED_FREQ_VERY_HIGH;
    gpio_alternate(GPIOC, GPIO_PIN_3, fmc, up, fast);                                   /* SDCKE0 */
    gpio_alternate(GPIOD, GPIO_PIN_0 | GPIO_PIN_1 | GPIO_PIN_8 | GPIO_PIN_9 | GPIO_PIN_10
                        | GPIO_PIN_14 | GPIO_PIN_15, fmc, up, fast);
    gpio_alternate(GPIOE, GPIO_PIN_0 | GPIO_PIN_1 | GPIO_PIN_7 | GPIO_PIN_8 | GPIO_PIN_9
                        | GPIO_PIN_10 | GPIO_PIN_11 | GPIO_PIN_12 | GPIO_PIN_13 | GPIO_PIN_14
                        | GPIO_PIN_15, fmc, up, fast);
    gpio_alternate(GPIOF, GPIO_PIN_0 | GPIO_PIN_1 | GPIO_PIN_2 | GPIO_PIN_3 | GPIO_PIN_4
                        | GPIO_PIN_5 | GPIO_PIN_11 | GPIO_PIN_12 | GPIO_PIN_13 | GPIO_PIN_14
                        | GPIO_PIN_15, fmc, up, fast);
    gpio_alternate(GPIOG, GPIO_PIN_0 | GPIO_PIN_1 | GPIO_PIN_4 | GPIO_PIN_5 | GPIO_PIN_8
                        | GPIO_PIN_15, fmc, up, fast);
    gpio_alternate(GPIOH, GPIO_PIN_3 | GPIO_PIN_5, fmc, up, fast);                      /* SDNE0, SDNWE */

    /* 8 bits de colonne, 12 de ligne, bus 16 bits, 4 banques internes, CAS 2,
       SDCLK = HCLK / 2, rafales en lecture */
    FMC_Bank5_6->SDCR[0] = FMC_SDCR1_NR_0 | FMC_SDCR1_MWID_0 | FMC_SDCR1_NB | FMC_SDCR1_CAS_1
                         | FMC_SDCR1_SDCLK_1 | FMC_SDCR1_RBURST;
    /* Temps en cycles SDCLK (valeur - 1) : TMRD 2, TXSR 7, TRAS 4, TRC 7, TWR 2, TRP 2, TRCD 2 */
    FMC_Bank5_6->SDTR[0] = ((2u - 1u) << FMC_SDTR1_TMRD_Pos) | ((7u - 1u) << FMC_SDTR1_TXSR_Pos)
                         | ((4u - 1u) << FMC_SDTR1_TRAS_Pos) | ((7u - 1u) << FMC_SDTR1_TRC_Pos)
                         | ((2u - 1u) << FMC_SDTR1_TWR_Pos)  | ((2u - 1u) << FMC_SDTR1_TRP_Pos)
                         | ((2u - 1u) << FMC_SDTR1_TRCD_Pos);

    sdram_command(1u, 1u, 0u);          /* horloge SDRAM active */
    HAL_Delay(1u);                      /* au moins 100 µs */
    sdram_command(2u, 1u, 0u);          /* précharge de toutes les banques */
    sdram_command(3u, 8u, 0u);          /* 8 cycles d'auto-refresh */
    sdram_command(4u, 1u, 0x0220u);     /* registre de mode : rafale 1, CAS 2, écriture simple */
    /* 64 ms / 4096 lignes = 15,6 µs → 15,6 µs x 100 MHz - 20 ≈ 0x0603 */
    FMC_Bank5_6->SDRTR = 0x0603u << FMC_SDRTR_COUNT_Pos;
}

/* Écriture puis relecture à quelques adresses (lignes d'adresse et de données). */
static bool sdram_test(void) {
    static const uint32_t offsets[] = { 0x0u, 0x4u, 0x400u, 0x8000u, 0x40000u, 0x200000u, SDRAM_SIZE - 4u };
    volatile uint32_t *const mem = (volatile uint32_t *)SDRAM_BASE;
    for (uint32_t i = 0; i < sizeof(offsets) / sizeof(offsets[0]); i++) {
        mem[offsets[i] / 4u] = 0xA5A50000u ^ offsets[i];
    }
    for (uint32_t i = 0; i < sizeof(offsets) / sizeof(offsets[0]); i++) {
        if (mem[offsets[i] / 4u] != (0xA5A50000u ^ offsets[i])) { return false; }
    }
    return true;
}

void board_init(void) {
    /* Sonde toujours joignable, même si le cœur dort (__WFI, mode basse
       consommation de FreeRTOS) : sans cela, pyOCD ne peut plus se connecter
       (« Not a genuine ST Device! », « No cores were discovered! »). */
    DBGMCU->CR |= DBGMCU_CR_DBG_SLEEP | DBGMCU_CR_DBG_STOP | DBGMCU_CR_DBG_STANDBY;
    mpu_init();
    SCB_EnableICache();
    SCB_EnableDCache();
    HAL_Init();                         /* priorités NVIC (4 bits de préemption) */
    clock_init();
    led_button_init();
    sdram_init();
    if (!sdram_test()) { board_fatal(); }
}

/* ------------------------------------------------------------------------ */
/* Écran : LTDC, RK043FN48H 480 x 272                                        */
/* ------------------------------------------------------------------------ */
#define LCD_HSYNC   41u
#define LCD_HBP     13u
#define LCD_HFP     32u
#define LCD_VSYNC   10u
#define LCD_VBP      2u
#define LCD_VFP      2u

void lcd_init(uint32_t framebuffer) {
    __HAL_RCC_LTDC_CLK_ENABLE();
    __HAL_RCC_GPIOE_CLK_ENABLE();
    __HAL_RCC_GPIOG_CLK_ENABLE();
    __HAL_RCC_GPIOI_CLK_ENABLE();
    __HAL_RCC_GPIOJ_CLK_ENABLE();
    __HAL_RCC_GPIOK_CLK_ENABLE();

    const uint32_t af = GPIO_AF14_LTDC, none = GPIO_NOPULL, fast = GPIO_SPEED_FREQ_HIGH;
    gpio_alternate(GPIOE, GPIO_PIN_4, af, none, fast);                                  /* B0 */
    gpio_alternate(GPIOG, GPIO_PIN_12, GPIO_AF9_LTDC, none, fast);                      /* B4 */
    gpio_alternate(GPIOI, GPIO_PIN_9 | GPIO_PIN_10 | GPIO_PIN_14 | GPIO_PIN_15, af, none, fast); /* VSYNC HSYNC CLK R0 */
    gpio_alternate(GPIOJ, GPIO_PIN_0 | GPIO_PIN_1 | GPIO_PIN_2 | GPIO_PIN_3 | GPIO_PIN_4
                        | GPIO_PIN_5 | GPIO_PIN_6 | GPIO_PIN_7 | GPIO_PIN_8 | GPIO_PIN_9
                        | GPIO_PIN_10 | GPIO_PIN_11 | GPIO_PIN_13 | GPIO_PIN_14 | GPIO_PIN_15,
                   af, none, fast);
    gpio_alternate(GPIOK, GPIO_PIN_0 | GPIO_PIN_1 | GPIO_PIN_2 | GPIO_PIN_4 | GPIO_PIN_5
                        | GPIO_PIN_6 | GPIO_PIN_7, af, none, fast);

    GPIO_InitTypeDef io = {0};                               /* LCD_DISP (PI12), rétroéclairage (PK3) */
    io.Mode  = GPIO_MODE_OUTPUT_PP;
    io.Pull  = GPIO_NOPULL;
    io.Speed = GPIO_SPEED_FREQ_LOW;
    io.Pin   = GPIO_PIN_12;
    HAL_GPIO_Init(GPIOI, &io);
    io.Pin   = GPIO_PIN_3;
    HAL_GPIO_Init(GPIOK, &io);

    /* Synchronisations (valeurs cumulées - 1) */
    LTDC->SSCR = ((LCD_HSYNC - 1u) << LTDC_SSCR_HSW_Pos) | (LCD_VSYNC - 1u);
    LTDC->BPCR = ((LCD_HSYNC + LCD_HBP - 1u) << LTDC_BPCR_AHBP_Pos) | (LCD_VSYNC + LCD_VBP - 1u);
    LTDC->AWCR = ((LCD_HSYNC + LCD_HBP + LCD_WIDTH - 1u) << LTDC_AWCR_AAW_Pos)
               | (LCD_VSYNC + LCD_VBP + LCD_HEIGHT - 1u);
    LTDC->TWCR = ((LCD_HSYNC + LCD_HBP + LCD_WIDTH + LCD_HFP - 1u) << LTDC_TWCR_TOTALW_Pos)
               | (LCD_VSYNC + LCD_VBP + LCD_HEIGHT + LCD_VFP - 1u);
    LTDC->GCR  = 0u;                                         /* HSYNC, VSYNC, DE actifs à 0 */
    LTDC->BCCR = 0u;                                         /* fond noir */

    /* Couche 1 : plein écran, RGB565, opaque */
    LTDC_Layer1->WHPCR = ((LCD_HSYNC + LCD_HBP + LCD_WIDTH - 1u) << LTDC_LxWHPCR_WHSPPOS_Pos)
                       | (LCD_HSYNC + LCD_HBP);
    LTDC_Layer1->WVPCR = ((LCD_VSYNC + LCD_VBP + LCD_HEIGHT - 1u) << LTDC_LxWVPCR_WVSPPOS_Pos)
                       | (LCD_VSYNC + LCD_VBP);
    LTDC_Layer1->PFCR   = 2u;                                /* RGB565 */
    LTDC_Layer1->CACR   = 255u;
    LTDC_Layer1->DCCR   = 0u;
    LTDC_Layer1->BFCR   = (4u << LTDC_LxBFCR_BF1_Pos) | 5u;  /* alpha constant */
    LTDC_Layer1->CFBAR  = framebuffer;
    LTDC_Layer1->CFBLR  = ((LCD_WIDTH * 2u) << LTDC_LxCFBLR_CFBP_Pos) | (LCD_WIDTH * 2u + 3u);
    LTDC_Layer1->CFBLNR = LCD_HEIGHT;
    LTDC_Layer1->CR     = LTDC_LxCR_LEN;
    LTDC->SRCR = LTDC_SRCR_IMR;
    LTDC->GCR |= LTDC_GCR_LTDCEN;

    NVIC_SetPriority(LTDC_IRQn, BOARD_IRQ_PRIO_RTOS);
    NVIC_EnableIRQ(LTDC_IRQn);

    HAL_GPIO_WritePin(GPIOI, GPIO_PIN_12, GPIO_PIN_SET);     /* écran actif */
    HAL_GPIO_WritePin(GPIOK, GPIO_PIN_3, GPIO_PIN_SET);      /* rétroéclairage */
}

void lcd_set_framebuffer(uint32_t framebuffer) {
    __DSB();                                                 /* écritures du CPU terminées */
    LTDC_Layer1->CFBAR = framebuffer;
    LTDC->ICR  = LTDC_ICR_CRRIF;
    LTDC->IER |= LTDC_IER_RRIE;
    LTDC->SRCR = LTDC_SRCR_VBR;                              /* prise en compte au retour de trame */
}

__WEAK void lcd_reload_callback(void) { }

void LTDC_IRQHandler(void) {
    if (LTDC->ISR & LTDC_ISR_RRIF) {
        LTDC->ICR  = LTDC_ICR_CRRIF;
        LTDC->IER &= ~LTDC_IER_RRIE;
        lcd_reload_callback();
    }
}

/* ------------------------------------------------------------------------ */
/* Tactile : FT5336 sur I2C3 (100 kHz), lu par scrutation                    */
/* ------------------------------------------------------------------------ */
#define TOUCH_ADDR          0x38u       /* adresse 7 bits (0x70 en notation 8 bits) */
#define TOUCH_REG_STATUS    0x02u       /* TD_STATUS : nombre de points (0 à 5) */
#define TOUCH_REG_P1_XH     0x03u       /* P1_XH, P1_XL, P1_YH, P1_YL */
#define TOUCH_REG_CHIP_ID   0xA8u
#define TOUCH_CHIP_ID       0x51u
#define I2C_TIMEOUT         200000u

static bool i2c_wait(uint32_t flag) {
    for (uint32_t n = I2C_TIMEOUT; n > 0u; n--) {
        uint32_t isr = I2C3->ISR;
        if (isr & flag) { return true; }
        if (isr & I2C_ISR_NACKF) { return false; }
    }
    return false;
}

/* PE = 0 remet le contrôleur I2C dans son état initial (bus libéré). */
static void i2c_recover(void) {
    I2C3->CR1 &= ~I2C_CR1_PE;
    (void)I2C3->CR1;
    (void)I2C3->CR1;
    (void)I2C3->CR1;
    I2C3->CR1 |= I2C_CR1_PE;
}

static bool i2c_transfer(uint8_t reg, uint8_t *data, uint32_t len) {
    I2C3->ICR = I2C_ICR_NACKCF | I2C_ICR_STOPCF;
    /* Écriture du numéro de registre, sans STOP… */
    I2C3->CR2 = (TOUCH_ADDR << 1) | (1u << I2C_CR2_NBYTES_Pos) | I2C_CR2_START;
    if (!i2c_wait(I2C_ISR_TXIS)) { return false; }
    I2C3->TXDR = reg;
    if (!i2c_wait(I2C_ISR_TC)) { return false; }
    /* …puis lecture de `len` octets, avec STOP automatique */
    I2C3->CR2 = (TOUCH_ADDR << 1) | I2C_CR2_RD_WRN | (len << I2C_CR2_NBYTES_Pos) | I2C_CR2_AUTOEND | I2C_CR2_START;
    for (uint32_t i = 0; i < len; i++) {
        if (!i2c_wait(I2C_ISR_RXNE)) { return false; }
        data[i] = (uint8_t)I2C3->RXDR;
    }
    if (!i2c_wait(I2C_ISR_STOPF)) { return false; }
    I2C3->ICR = I2C_ICR_STOPCF;
    return true;
}

static bool touch_read_registers(uint8_t reg, uint8_t *data, uint32_t len) {
    if (i2c_transfer(reg, data, len)) { return true; }
    i2c_recover();
    return false;
}

bool touch_init(void) {
    __HAL_RCC_GPIOH_CLK_ENABLE();
    __HAL_RCC_I2C3_CLK_ENABLE();
    GPIO_InitTypeDef io = {0};
    io.Pin       = GPIO_PIN_7 | GPIO_PIN_8;                  /* SCL, SDA (pull-up sur la carte) */
    io.Mode      = GPIO_MODE_AF_OD;
    io.Pull      = GPIO_NOPULL;
    io.Speed     = GPIO_SPEED_FREQ_HIGH;
    io.Alternate = GPIO_AF4_I2C3;
    HAL_GPIO_Init(GPIOH, &io);

    I2C3->CR1     = 0u;
    I2C3->TIMINGR = 0x40912732u;                             /* 100 kHz avec PCLK1 = 50 MHz (BSP ST) */
    I2C3->CR1     = I2C_CR1_PE;

    return touch_probe();
}

/* Le FT5336 ne répond que quelques centaines de millisecondes après la mise
   sous tension (après un simple reset du microcontrôleur, il est déjà prêt) :
   l'appelant réessaie (voir lv_port.c). Un essai dure moins d'une ms. */
bool touch_probe(void) {
    uint8_t id = 0;
    return touch_read_registers(TOUCH_REG_CHIP_ID, &id, 1u) && id == TOUCH_CHIP_ID;
}

bool touch_read(int16_t *x, int16_t *y) {
    /* Même séquence que le pilote ST : nombre de points, puis le point 1. */
    uint8_t status = 0;
    if (!touch_read_registers(TOUCH_REG_STATUS, &status, 1u)) { return false; }
    uint32_t touches = status & 0x0Fu;
    if (touches == 0u || touches > 5u) { return false; }
    uint8_t d[4];                                            /* P1_XH, P1_XL, P1_YH, P1_YL */
    if (!touch_read_registers(TOUCH_REG_P1_XH, d, sizeof(d))) { return false; }
    /* Axes croisés sur cette carte (BSP ST : TS_SWAP_XY) */
    uint32_t px = ((uint32_t)(d[2] & 0x0Fu) << 8) | d[3];
    uint32_t py = ((uint32_t)(d[0] & 0x0Fu) << 8) | d[1];
    if (px >= LCD_WIDTH)  { px = LCD_WIDTH - 1u; }
    if (py >= LCD_HEIGHT) { py = LCD_HEIGHT - 1u; }
    *x = (int16_t)px;
    *y = (int16_t)py;
    return true;
}
//@CONSOLE

/* ------------------------------------------------------------------------ */
/* Console : USART1 → port COM virtuel du ST-LINK, 115200 8N1                */
/* ------------------------------------------------------------------------ */
void console_init(void) {
    __HAL_RCC_GPIOA_CLK_ENABLE();
    __HAL_RCC_GPIOB_CLK_ENABLE();
    __HAL_RCC_USART1_CLK_ENABLE();
    gpio_alternate(GPIOA, GPIO_PIN_9, GPIO_AF7_USART1, GPIO_PULLUP, GPIO_SPEED_FREQ_HIGH);   /* TX */
    gpio_alternate(GPIOB, GPIO_PIN_7, GPIO_AF7_USART1, GPIO_PULLUP, GPIO_SPEED_FREQ_HIGH);   /* RX */

    USART1->CR1 = 0u;
    USART1->BRR = (HAL_RCC_GetPCLK2Freq() + 115200u / 2u) / 115200u;
    USART1->CR1 = USART_CR1_TE | USART_CR1_RE | USART_CR1_UE;
}

static void console_put(uint8_t c) {
    while ((USART1->ISR & USART_ISR_TXE) == 0u) { }
    USART1->TDR = c;
}

/* Appelées par printf() / getchar() (voir syscalls.c) */
int syscalls_putchar(int c) {
    if (c == '\n') { console_put('\r'); }
    console_put((uint8_t)c);
    return c;
}

int syscalls_getchar(void) {
    if (USART1->ISR & USART_ISR_ORE) { USART1->ICR = USART_ICR_ORECF; }
    if (USART1->ISR & USART_ISR_RXNE) { return (int)(USART1->RDR & 0xFFu); }
    return -1;
}
//@END
"""#

    static let lvPortH = #"""
/*
 * lv_port.h — raccordement de LVGL à la STM32F746G-DISCO.
 * Généré par CProjectLauncher (onglet STM32 · LVGL).
 */
#ifndef LV_PORT_H
#define LV_PORT_H

#include <stdbool.h>

/* Initialise LVGL, l'écran (double tampon en SDRAM, échange au retour de
   trame) et la dalle tactile. À appeler une fois, depuis la tâche IHM.
   Renvoie false si la dalle tactile ne répond pas (l'écran fonctionne). */
bool lv_port_init(void);

/* true dès que la dalle tactile a répondu (elle peut répondre après
   lv_port_init() : nouvel essai toutes les 500 ms). */
bool lv_port_touch_ok(void);

#endif /* LV_PORT_H */
"""#

    static let lvPortC = #"""
/*
 * lv_port.c — LVGL sur la STM32F746G-DISCO : écran LTDC et dalle tactile.
 * Généré par CProjectLauncher (onglet STM32 · LVGL).
 *
 * Écran : mode « direct » de LVGL avec deux images complètes en SDRAM. LVGL
 * ne redessine que les zones modifiées dans l'image cachée, puis le LTDC
 * bascule dessus au retour de trame (pas de déchirure) ; LVGL recopie
 * ensuite ces zones dans l'autre image. Aucune copie DMA2D n'est nécessaire.
 *
 * Tactile : FT5336 lu par scrutation à chaque passage de LVGL (33 ms).
 */
#include <string.h>
#include "RTE_Components.h"
#include CMSIS_device_header
#include "cmsis_os2.h"
#include "lvgl.h"
#include "board.h"
#include "lv_port.h"

#if !defined(LV_MEM_ADR) || (LV_MEM_ADR == 0)
#warning "LV_MEM_ADR = 0 : le tas LVGL (LV_MEM_SIZE) est en RAM interne. Pour le placer en SDRAM, règle LV_MEM_ADR = LVGL_HEAP_ADDR dans RTE/LVGL/lv_conf_cmsis.h (voir README)."
#elif (LV_MEM_ADR != LVGL_HEAP_ADDR) || (LV_MEM_SIZE > LVGL_HEAP_SIZE)
#warning "LV_MEM_ADR / LV_MEM_SIZE (lv_conf_cmsis.h) ne correspondent pas à la zone LVGL_HEAP_ADDR / LVGL_HEAP_SIZE de board.h."
#endif

static osSemaphoreId_t s_frame_swapped;     /* donné par l'interruption LTDC */
static bool     s_touch_ok;                 /* le FT5336 a répondu */
static uint32_t s_next_touch_probe;         /* prochain essai s'il n'a pas répondu */

/* Appelée en interruption quand le LTDC affiche la nouvelle image. */
void lcd_reload_callback(void) {
    (void)osSemaphoreRelease(s_frame_swapped);
}

/* LVGL a fini de dessiner une zone. En mode direct, on n'échange les images
   qu'après la dernière zone de la trame. */
static void flush_cb(lv_display_t *disp, const lv_area_t *area, uint8_t *px_map) {
    (void)area;
    if (!lv_display_flush_is_last(disp)) {
        lv_display_flush_ready(disp);
        return;
    }
    (void)osSemaphoreAcquire(s_frame_swapped, 0u);           /* jeton éventuellement resté */
    lcd_set_framebuffer((uint32_t)px_map);
}

/* LVGL attend l'échange avant de dessiner à nouveau : la tâche IHM dort au
   lieu de boucler, le temps processeur va aux autres tâches. */
static void flush_wait_cb(lv_display_t *disp) {
    (void)disp;
    (void)osSemaphoreAcquire(s_frame_swapped, 100u);         /* 100 ms : jamais bloqué */
}

static void touch_read_cb(lv_indev_t *indev, lv_indev_data_t *data) {
    (void)indev;
    if (!s_touch_ok) {
        /* Dalle pas prête au démarrage : nouvel essai toutes les 500 ms. */
        uint32_t now = osKernelGetTickCount();
        if ((int32_t)(now - s_next_touch_probe) >= 0) {
            s_next_touch_probe = now + 500u;
            s_touch_ok = touch_probe();
        }
        data->state = LV_INDEV_STATE_RELEASED;
        return;
    }
    int16_t x, y;
    if (touch_read(&x, &y)) {
        data->point.x = x;
        data->point.y = y;
        data->state   = LV_INDEV_STATE_PRESSED;
    } else {
        data->state   = LV_INDEV_STATE_RELEASED;             /* LVGL garde le dernier point */
    }
}

//@PERF
/* Charge processeur affichée par le moniteur de performances LVGL.
   La tâche Idle de FreeRTOS appelle ce crochet en boucle quand aucune autre
   tâche n'est prête : on additionne les intervalles courts entre deux appels
   (compteur de cycles DWT). Réglages : configUSE_IDLE_HOOK = 1
   (FreeRTOSConfig.h) et LV_OS_IDLE_PERCENT_CUSTOM = 1 (lv_conf_cmsis.h). */
static volatile uint32_t s_idle_cycles;
static uint32_t s_idle_last;
static uint32_t s_window_start;

void vApplicationIdleHook(void) {
    uint32_t now = DWT->CYCCNT;
    uint32_t gap = now - s_idle_last;
    if (gap < 2000u) { s_idle_cycles += gap; }                /* < 10 µs : Idle n'a pas été interrompue */
    s_idle_last = now;
}

#if !LV_OS_IDLE_PERCENT_CUSTOM
#error "Moniteur de performances : règle LV_OS_IDLE_PERCENT_CUSTOM à 1 dans RTE/LVGL/lv_conf_cmsis.h (voir README)."
#endif
uint32_t lv_os_get_idle_percent(void) {
    uint32_t now    = DWT->CYCCNT;
    uint32_t window = now - s_window_start;
    uint32_t idle   = s_idle_cycles;
    s_idle_cycles  = 0u;
    s_window_start = now;
    if (window == 0u) { return 0u; }
    uint64_t pct = ((uint64_t)idle * 100u) / window;
    return pct > 100u ? 100u : (uint32_t)pct;
}

static void cycle_counter_init(void) {
#if defined(DCB)
    DCB->DEMCR |= DCB_DEMCR_TRCENA_Msk;
#else
    CoreDebug->DEMCR |= CoreDebug_DEMCR_TRCENA_Msk;
#endif
    DWT->LAR    = 0xC5ACCE55u;                               /* déverrouillage (Cortex-M7) */
    DWT->CYCCNT = 0u;
    DWT->CTRL  |= DWT_CTRL_CYCCNTENA_Msk;
}
//@END

static uint32_t tick_ms(void) {
    return osKernelGetTickCount();                           /* tick FreeRTOS à 1 kHz */
}

static void delay_ms(uint32_t ms) {
    (void)osDelay(ms);
}

bool lv_port_init(void) {
    s_frame_swapped = osSemaphoreNew(1u, 0u, NULL);
//@PERF
    cycle_counter_init();
//@END

    memset((void *)LCD_FB0_ADDR, 0, LCD_FB_SIZE);
    memset((void *)LCD_FB1_ADDR, 0, LCD_FB_SIZE);
    lcd_init(LCD_FB0_ADDR);

    lv_init();
    lv_tick_set_cb(tick_ms);
    lv_delay_set_cb(delay_ms);

    lv_display_t *disp = lv_display_create((int32_t)LCD_WIDTH, (int32_t)LCD_HEIGHT);
    lv_display_set_color_format(disp, LV_COLOR_FORMAT_RGB565);
    lv_display_set_buffers(disp, (void *)LCD_FB0_ADDR, (void *)LCD_FB1_ADDR, LCD_FB_SIZE,
                           LV_DISPLAY_RENDER_MODE_DIRECT);
    lv_display_set_flush_cb(disp, flush_cb);
    lv_display_set_flush_wait_cb(disp, flush_wait_cb);

    /* À la mise sous tension, le FT5336 met quelques centaines de ms à
       répondre : on lui laisse jusqu'à 1 s ici, puis touch_read_cb()
       réessaie toutes les 500 ms. L'entrée tactile est créée dans tous les
       cas, pour que la dalle fonctionne dès qu'elle répond. */
    s_touch_ok = touch_init();
    for (uint32_t i = 0; i < 20u && !s_touch_ok; i++) {
        osDelay(50u);
        s_touch_ok = touch_probe();
    }
    s_next_touch_probe = osKernelGetTickCount();

    lv_indev_t *indev = lv_indev_create();
    lv_indev_set_type(indev, LV_INDEV_TYPE_POINTER);
    lv_indev_set_read_cb(indev, touch_read_cb);
    return s_touch_ok;
}

bool lv_port_touch_ok(void) {
    return s_touch_ok;
}
"""#

    static let uiH = #"""
/*
 * ui.h — interface graphique de {{PROJECT}} (LVGL 9).
 * Généré par CProjectLauncher (onglet STM32 · LVGL).
 */
#ifndef UI_H
#define UI_H

#include <stdbool.h>
#include <stdint.h>

/* Crée l'écran. Appelée une fois par la tâche IHM, après lv_port_init(). */
void ui_init(bool touch_ok);

/* Met à jour la ligne d'état. Depuis une autre tâche que la tâche IHM,
   appeler entre lv_lock() et lv_unlock() (voir app_thread dans main.c). */
void ui_update_status(uint32_t uptime_s, uint32_t free_heap, bool button_pressed);

#endif /* UI_H */
"""#

    static let uiC = #"""
/*
 * ui.c — interface graphique de {{PROJECT}} (LVGL 9).
 * Généré par CProjectLauncher (onglet STM32 · LVGL).
 *
//@!WIDGETS
 * Écran d'exemple : interrupteur de la LED LD1, compteur d'appuis, jauge
 * réglable au doigt et ligne d'état mise à jour par une autre tâche.
 * C'est ici que tu construis ton application.
 *
 * Les polices Montserrat intégrées à LVGL ne contiennent que l'ASCII (plus
 * quelques symboles LV_SYMBOL_…) : pas d'accents dans les textes affichés,
 * ou ajoute une police générée avec le convertisseur de polices LVGL.
 */
#include "lvgl.h"
#include "board.h"
#include "lv_port.h"
#include "ui.h"

static lv_obj_t *s_status;
static lv_obj_t *s_button_led;
static lv_obj_t *s_count_label;
static lv_obj_t *s_gauge_label;
static uint32_t  s_count;

/* Les fonctions de rappel s'exécutent dans la tâche IHM : pas de lv_lock(). */
static void led_switch_cb(lv_event_t *e) {
    lv_obj_t *sw = lv_event_get_target_obj(e);
    board_led(lv_obj_has_state(sw, LV_STATE_CHECKED));
}

static void count_cb(lv_event_t *e) {
    (void)e;
    s_count++;
    lv_label_set_text_fmt(s_count_label, "%" LV_PRIu32 " appui%s", s_count, s_count > 1u ? "s" : "");
}

static void gauge_cb(lv_event_t *e) {
    lv_obj_t *arc = lv_event_get_target_obj(e);
    lv_label_set_text_fmt(s_gauge_label, "%" LV_PRId32 " %%", lv_arc_get_value(arc));
}

/* Carte arrondie qui empile son contenu verticalement. */
static lv_obj_t *card_create(lv_obj_t *parent, const char *title) {
    lv_obj_t *card = lv_obj_create(parent);
    lv_obj_set_height(card, LV_PCT(100));
    lv_obj_set_flex_grow(card, 1);
    lv_obj_set_flex_flow(card, LV_FLEX_FLOW_COLUMN);
    lv_obj_set_flex_align(card, LV_FLEX_ALIGN_SPACE_EVENLY, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER);
    lv_obj_set_style_pad_all(card, 10, 0);
    lv_obj_set_scrollable(card, false);

    lv_obj_t *label = lv_label_create(card);
    lv_label_set_text(label, title);
    lv_obj_set_style_text_color(label, lv_palette_lighten(LV_PALETTE_GREY, 1), 0);
    return card;
}

/* Ligne « texte ……… widget » dans une carte. */
static lv_obj_t *row_create(lv_obj_t *card, const char *text) {
    lv_obj_t *row = lv_obj_create(card);
    lv_obj_remove_style_all(row);
    lv_obj_set_size(row, LV_PCT(100), LV_SIZE_CONTENT);
    lv_obj_set_flex_flow(row, LV_FLEX_FLOW_ROW);
    lv_obj_set_flex_align(row, LV_FLEX_ALIGN_SPACE_BETWEEN, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER);
    lv_obj_t *label = lv_label_create(row);
    lv_label_set_text(label, text);
    return row;
}

void ui_init(bool touch_ok) {
    (void)touch_ok;                     /* état lu à chaque mise à jour : lv_port_touch_ok() */

    /* Thème sombre, plus lisible sur cet écran */
    lv_display_t *disp = lv_display_get_default();
    lv_theme_t *theme = lv_theme_default_init(disp, lv_palette_main(LV_PALETTE_BLUE),
                                              lv_palette_main(LV_PALETTE_CYAN), true, LV_FONT_DEFAULT);
    lv_display_set_theme(disp, theme);

    lv_obj_t *scr = lv_screen_active();
    lv_obj_set_flex_flow(scr, LV_FLEX_FLOW_COLUMN);
    lv_obj_set_style_pad_all(scr, 8, 0);
    lv_obj_set_style_pad_row(scr, 6, 0);
    lv_obj_set_scrollable(scr, false);

    /* Titre */
    lv_obj_t *title = lv_label_create(scr);
    lv_label_set_text(title, LV_SYMBOL_HOME "  {{PROJECT}}");
    lv_obj_set_style_text_font(title, &lv_font_montserrat_20, 0);

    /* Deux cartes côte à côte */
    lv_obj_t *body = lv_obj_create(scr);
    lv_obj_remove_style_all(body);
    lv_obj_set_width(body, LV_PCT(100));
    lv_obj_set_flex_grow(body, 1);
    lv_obj_set_flex_flow(body, LV_FLEX_FLOW_ROW);
    lv_obj_set_style_pad_column(body, 8, 0);

    lv_obj_t *left = card_create(body, "Commandes");

    lv_obj_t *row = row_create(left, "LED LD1");
    lv_obj_t *sw = lv_switch_create(row);
    lv_obj_add_event_cb(sw, led_switch_cb, LV_EVENT_VALUE_CHANGED, NULL);

    row = row_create(left, "Bouton bleu");
    s_button_led = lv_led_create(row);
    lv_obj_set_size(s_button_led, 18, 18);
    lv_led_set_color(s_button_led, lv_palette_main(LV_PALETTE_CYAN));
    lv_led_off(s_button_led);

    row = row_create(left, "0 appui");
    s_count_label = lv_obj_get_child(row, 0);                /* le texte de la ligne */
    lv_obj_t *btn = lv_button_create(row);
    lv_obj_add_event_cb(btn, count_cb, LV_EVENT_CLICKED, NULL);
    lv_obj_t *btn_label = lv_label_create(btn);
    lv_label_set_text(btn_label, LV_SYMBOL_PLUS "  Appuyer");

    lv_obj_t *right = card_create(body, "Jauge");
    lv_obj_t *arc = lv_arc_create(right);
    lv_obj_set_size(arc, 130, 130);
    lv_arc_set_value(arc, 40);
    lv_obj_add_event_cb(arc, gauge_cb, LV_EVENT_VALUE_CHANGED, NULL);
    s_gauge_label = lv_label_create(arc);
    lv_obj_set_style_text_font(s_gauge_label, &lv_font_montserrat_24, 0);
    lv_label_set_text(s_gauge_label, "40 %");
    lv_obj_center(s_gauge_label);

    /* Ligne d'état, mise à jour par app_thread (main.c) */
    s_status = lv_label_create(scr);
    lv_obj_set_style_text_color(s_status, lv_palette_lighten(LV_PALETTE_GREY, 1), 0);
    ui_update_status(0u, 0u, false);
}

void ui_update_status(uint32_t uptime_s, uint32_t free_heap, bool button_pressed) {
    if (s_status == NULL) { return; }
    lv_label_set_text_fmt(s_status, LV_SYMBOL_REFRESH " %02" LV_PRIu32 ":%02" LV_PRIu32 ":%02" LV_PRIu32
                          "    Tas libre : %" LV_PRIu32 " octets    Tactile : %s",
                          uptime_s / 3600u, (uptime_s / 60u) % 60u, uptime_s % 60u,
                          free_heap, lv_port_touch_ok() ? "OK" : "en attente");
    if (button_pressed) { lv_led_on(s_button_led); } else { lv_led_off(s_button_led); }
}
//@WIDGETS
 * Démo officielle LVGL « widgets » (composants LVGL::Demos:Widgets et
 * Demos:Assets). Remplace lv_demo_widgets() par ton propre écran : vois
 * l'onglet « Écran d'exemple » du lanceur pour un point de départ.
 */
#include "lvgl.h"
#include "demos/lv_demos.h"
#include "ui.h"

void ui_init(bool touch_ok) {
    (void)touch_ok;
    lv_demo_widgets();
}

void ui_update_status(uint32_t uptime_s, uint32_t free_heap, bool button_pressed) {
    (void)uptime_s;
    (void)free_heap;
    (void)button_pressed;
}
//@END
"""#

    static let uiActionsC = #"""
/*
 * ui_actions.c — code appelé par l'interface EEZ Studio de {{PROJECT}}.
 * Généré par CProjectLauncher (onglet STM32 · LVGL). Ce fichier est à toi :
 * EEZ Studio n'y touche pas (il n'écrit que dans eez/).
 *
 * Actions : dans EEZ Studio, onglet « User Actions », crée une action (ex.
 * « toggle_led »), puis associe-la à un événement d'un widget (panneau
 * « Events » : CLICKED, VALUE_CHANGED…). Au Build, eez/actions.h déclare
 *     void action_toggle_led(lv_event_t *e);
 * que tu définis ici. Les actions s'exécutent dans la tâche gui, LVGL déjà
 * verrouillée : appelle LVGL directement, sans lv_lock().
 *
 * Widgets : donne un « Identifier » à un widget dans EEZ Studio pour y accéder
 * ici par objects.<identifiant> (eez/screens.h). Changer d'écran :
 * loadScreen(SCREEN_ID_<NOM>).
 *
 * Après un Build qui ajoute une image ou une police, clique « Préparer » dans
 * le lanceur (onglet Projets existants) : il ajoute les nouveaux fichiers de
 * eez/ au cproject.yml.
 */
#include "eez/actions.h"
#include "eez/screens.h"
#include "eez/ui.h"
#include "board.h"

/* Bouton « LED LD1 » de l'écran Main. */
void action_toggle_led(lv_event_t *e) {
    (void)e;
    board_led_toggle();
}
"""#

    static let eezUiH = #"""
/* Fichier provisoire écrit par CProjectLauncher : remplacé par EEZ Studio au
   premier « Build » de {{PROJECT}}.eez-project. Même interface que le fichier
   généré, pour que le projet compile dès sa création. */
#ifndef EEZ_LVGL_UI_GUI_H
#define EEZ_LVGL_UI_GUI_H

#include <lvgl.h>

#include "screens.h"

#ifdef __cplusplus
extern "C" {
#endif

void ui_init(void);
void ui_tick(void);

void loadScreen(enum ScreensEnum screenId);

#ifdef __cplusplus
}
#endif

#endif // EEZ_LVGL_UI_GUI_H
"""#

    static let eezUiC = #"""
/* Fichier provisoire écrit par CProjectLauncher : remplacé par EEZ Studio au
   premier « Build » de {{PROJECT}}.eez-project. */
#include "ui.h"
#include "screens.h"
#include "images.h"
#include "actions.h"
#include "vars.h"

static int16_t currentScreen = -1;

static lv_obj_t *getLvglObjectFromIndex(int32_t index) {
    if (index == -1) {
        return 0;
    }
    return ((lv_obj_t **)&objects)[index];
}

void loadScreen(enum ScreensEnum screenId) {
    currentScreen = (int16_t)(screenId - 1);
    lv_obj_t *screen = getLvglObjectFromIndex(currentScreen);
    lv_screen_load_anim(screen, LV_SCREEN_LOAD_ANIM_FADE_IN, 200, 0, false);
}

void ui_init(void) {
    create_screens();
    loadScreen(SCREEN_ID_MAIN);
}

void ui_tick(void) {
    tick_screen(currentScreen);
}
"""#

    static let eezScreensH = #"""
/* Fichier provisoire écrit par CProjectLauncher : remplacé par EEZ Studio au
   premier « Build » de {{PROJECT}}.eez-project. */
#ifndef EEZ_LVGL_UI_SCREENS_H
#define EEZ_LVGL_UI_SCREENS_H

#include <lvgl.h>

#ifdef __cplusplus
extern "C" {
#endif

// Screens

enum ScreensEnum {
    _SCREEN_ID_FIRST = 1,
    SCREEN_ID_MAIN = 1,
    _SCREEN_ID_LAST = 1
};

typedef struct _objects_t {
    lv_obj_t *main;
    lv_obj_t *title;
    lv_obj_t *led_button;
    lv_obj_t *obj0;
    lv_obj_t *hint;
} objects_t;

extern objects_t objects;

void create_screen_main(void);
void tick_screen_main(void);

void tick_screen_by_id(enum ScreensEnum screenId);
void tick_screen(int screen_index);

void create_screens(void);

#ifdef __cplusplus
}
#endif

#endif /*EEZ_LVGL_UI_SCREENS_H*/
"""#

    static let eezScreensC = #"""
/* Fichier provisoire écrit par CProjectLauncher : remplacé par EEZ Studio au
   premier « Build » de {{PROJECT}}.eez-project. Reproduit l'écran « Main » de
   ce projet : titre, bouton « LED LD1 » (action toggle_led) et texte d'aide. */
#include <string.h>

#include "screens.h"
#include "images.h"
#include "fonts.h"
#include "actions.h"
#include "vars.h"
#include "styles.h"
#include "ui.h"

objects_t objects;

static void event_handler_cb_main_led_button(lv_event_t *e) {
    lv_event_code_t event = lv_event_get_code(e);
    if (event == LV_EVENT_CLICKED) {
        action_toggle_led(e);
    }
}

void create_screen_main(void) {
    lv_obj_t *screen = lv_obj_create(0);
    objects.main = screen;
    lv_obj_set_pos(screen, 0, 0);
    lv_obj_set_size(screen, 480, 272);

    lv_obj_t *title = lv_label_create(screen);
    objects.title = title;
    lv_obj_set_pos(title, 20, 20);
    lv_obj_set_size(title, LV_SIZE_CONTENT, LV_SIZE_CONTENT);
    lv_obj_set_style_text_font(title, &lv_font_montserrat_28, LV_PART_MAIN | LV_STATE_DEFAULT);
    lv_label_set_text(title, "{{PROJECT}}");

    lv_obj_t *button = lv_button_create(screen);
    objects.led_button = button;
    lv_obj_set_pos(button, 20, 80);
    lv_obj_set_size(button, 200, 60);
    lv_obj_add_event_cb(button, event_handler_cb_main_led_button, LV_EVENT_ALL, 0);

    lv_obj_t *button_label = lv_label_create(button);
    objects.obj0 = button_label;
    lv_obj_set_size(button_label, LV_SIZE_CONTENT, LV_SIZE_CONTENT);
    lv_obj_set_style_align(button_label, LV_ALIGN_CENTER, LV_PART_MAIN | LV_STATE_DEFAULT);
    lv_obj_set_style_text_font(button_label, &lv_font_montserrat_20, LV_PART_MAIN | LV_STATE_DEFAULT);
    lv_label_set_text(button_label, "LED LD1");

    lv_obj_t *hint = lv_label_create(screen);
    objects.hint = hint;
    lv_obj_set_pos(hint, 20, 170);
    lv_obj_set_size(hint, 440, LV_SIZE_CONTENT);
    lv_label_set_long_mode(hint, LV_LABEL_LONG_WRAP);
    lv_label_set_text(hint, "Ecran dessine dans EEZ Studio : ouvre {{PROJECT}}.eez-project, "
                            "modifie-le, puis Build et Load & Run.");
}

void tick_screen_main(void) {
}

typedef void (*tick_screen_func_t)(void);

static tick_screen_func_t tick_screen_funcs[] = {
    tick_screen_main,
};

void tick_screen(int screen_index) {
    if (screen_index >= 0 && screen_index < (int)(sizeof(tick_screen_funcs) / sizeof(tick_screen_funcs[0]))) {
        tick_screen_funcs[screen_index]();
    }
}

void tick_screen_by_id(enum ScreensEnum screenId) {
    tick_screen((int)screenId - 1);
}

void create_screens(void) {
    // Set default LVGL theme
    lv_display_t *dispp = lv_display_get_default();
    lv_theme_t *theme = lv_theme_default_init(dispp, lv_palette_main(LV_PALETTE_BLUE),
                                              lv_palette_main(LV_PALETTE_RED), false, LV_FONT_DEFAULT);
    lv_display_set_theme(dispp, theme);

    // Initialize screens
    create_screen_main();
}
"""#

    static let eezActionsH = #"""
/* Fichier provisoire écrit par CProjectLauncher : remplacé par EEZ Studio au
   premier « Build » de {{PROJECT}}.eez-project. */
#ifndef EEZ_LVGL_UI_EVENTS_H
#define EEZ_LVGL_UI_EVENTS_H

#include <lvgl.h>

#ifdef __cplusplus
extern "C" {
#endif

extern void action_toggle_led(lv_event_t * e);

#ifdef __cplusplus
}
#endif

#endif /*EEZ_LVGL_UI_EVENTS_H*/
"""#

    static let eezVarsH = #"""
/* Fichier provisoire écrit par CProjectLauncher : remplacé par EEZ Studio au
   premier « Build » de {{PROJECT}}.eez-project. */
#ifndef EEZ_LVGL_UI_VARS_H
#define EEZ_LVGL_UI_VARS_H

#include <stdint.h>
#include <stdbool.h>

#ifdef __cplusplus
extern "C" {
#endif

// enum declarations

// Flow global variables

// Native global variables

#ifdef __cplusplus
}
#endif

#endif /*EEZ_LVGL_UI_VARS_H*/
"""#

    static let eezStructsH = #"""
/* Fichier provisoire écrit par CProjectLauncher : remplacé par EEZ Studio au
   premier « Build » de {{PROJECT}}.eez-project. */
#ifndef EEZ_LVGL_UI_STRUCTS_H
#define EEZ_LVGL_UI_STRUCTS_H

#endif /*EEZ_LVGL_UI_STRUCTS_H*/
"""#

    static let eezImagesH = #"""
/* Fichier provisoire écrit par CProjectLauncher : remplacé par EEZ Studio au
   premier « Build » de {{PROJECT}}.eez-project. */
#ifndef EEZ_LVGL_UI_IMAGES_H
#define EEZ_LVGL_UI_IMAGES_H

#include <lvgl.h>

#ifdef __cplusplus
extern "C" {
#endif

#ifndef EXT_IMG_DESC_T
#define EXT_IMG_DESC_T
typedef struct _ext_img_desc_t {
    const char *name;
    const lv_image_dsc_t *img_dsc;
} ext_img_desc_t;
#endif

extern const ext_img_desc_t images[1];

#ifdef __cplusplus
}
#endif

#endif /*EEZ_LVGL_UI_IMAGES_H*/
"""#

    static let eezImagesC = #"""
/* Fichier provisoire écrit par CProjectLauncher : remplacé par EEZ Studio au
   premier « Build » de {{PROJECT}}.eez-project. */
#include "images.h"

const ext_img_desc_t images[1] = { { 0, 0 } };
"""#

    static let eezFontsH = #"""
/* Fichier provisoire écrit par CProjectLauncher : remplacé par EEZ Studio au
   premier « Build » de {{PROJECT}}.eez-project. */
#ifndef EEZ_LVGL_UI_FONTS_H
#define EEZ_LVGL_UI_FONTS_H

#include <lvgl.h>

#ifdef __cplusplus
extern "C" {
#endif

#ifdef __cplusplus
}
#endif

#endif /*EEZ_LVGL_UI_FONTS_H*/
"""#

    static let eezStylesH = #"""
/* Fichier provisoire écrit par CProjectLauncher : remplacé par EEZ Studio au
   premier « Build » de {{PROJECT}}.eez-project. */
#ifndef EEZ_LVGL_UI_STYLES_H
#define EEZ_LVGL_UI_STYLES_H

#include <lvgl.h>

#ifdef __cplusplus
extern "C" {
#endif

#ifdef __cplusplus
}
#endif

#endif /*EEZ_LVGL_UI_STYLES_H*/
"""#

    static let eezStylesC = #"""
/* Fichier provisoire écrit par CProjectLauncher : remplacé par EEZ Studio au
   premier « Build » de {{PROJECT}}.eez-project. */
#include "styles.h"
#include "images.h"
#include "fonts.h"

/* (aucun style partagé pour l'instant) */
typedef int eez_styles_placeholder_t;    /* unité de compilation non vide */
"""#
}
