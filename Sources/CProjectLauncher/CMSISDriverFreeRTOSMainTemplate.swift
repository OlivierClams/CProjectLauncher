// Modèle du main.c de l'onglet STM32 · CMSIS-Driver quand l'option FreeRTOS est
// cochée. Deux API au choix (tag RTOS2 = CMSIS-RTOS2, NATIVE = FreeRTOS natif).
// Mêmes balises //@EXPR et mêmes substitutions {{…}} que CMSISDriverMainTemplate
// (voir CMSISDriverTemplates.render). Une tâche de démonstration par périphérique
// coché (UART, SPI, I2C, CAN, ADC) + le battement de cœur sur la LED. Les deux API
// partagent le même code de tâche (signature void(void*)) ; seules la macro de
// délai (DELAY_MS) et les appels de création (osThreadNew / xTaskCreate) diffèrent.
//
// Intégration noyau : le SysTick appartient à FreeRTOS ; le temps système HAL
// (HAL_GetTick / HAL_Delay) vient de TIM6 (stm32_hal_timebase_tim6.c). On ne
// définit donc PAS SysTick_Handler ici — c'est le conflit HAL/FreeRTOS classique.
enum CMSISDriverFreeRTOSMainTemplate {
    static let text = #"""
/*
 * {{PROJECT}} — démo CMSIS-Driver + FreeRTOS sur {{BOARD}} ({{CHIP}}).
 * Généré par CProjectLauncher (onglet STM32 · CMSIS-Driver, option FreeRTOS).
 *
 * Périphériques : {{FEATURES}}.
//@RTOS2
 * API temps réel : CMSIS-RTOS2 (osThreadNew, osDelay…) au-dessus de FreeRTOS.
//@NATIVE
 * API temps réel : FreeRTOS natif (xTaskCreate, vTaskDelay…).
//@END
 * Une tâche de démonstration par périphérique coché, plus le battement de cœur.
 * Noyau et sources FreeRTOS : pack ARM::CMSIS-FreeRTOS ; FreeRTOSConfig.h dans
 * RTE/ (corrigé par CProjectLauncher : priorités, handlers, tas, horloge).
 *
 * Temps système : le SysTick appartient au noyau FreeRTOS ; HAL_GetTick/HAL_Delay
 * viennent de TIM6 (stm32_hal_timebase_tim6.c), ce qui évite le conflit classique
 * HAL/FreeRTOS sur le SysTick.
 *
 * Note : printf est partagé par toutes les tâches via la console UART. Les tâches
 * impriment à des périodes différentes ; en cas de rare entrelacement, décale les
 * périodes ou protège la console par un mutex.
 *
 * Broches
{{PINS}}
 */
#include <stdio.h>
#include "RTE_Components.h"
#include CMSIS_device_header
#include "{{HAL_HEADER}}"
//@RTOS2
#include "cmsis_os2.h"
//@NATIVE
#include "FreeRTOS.h"
#include "task.h"
//@END
//@UART
#include "Driver_USART.h"
//@SPI
#include "Driver_SPI.h"
//@I2C
#include "Driver_I2C.h"
//@CAN
#include "Driver_CAN.h"
//@END

/* Délai dans une tâche : même code de tâche pour les deux API. */
//@RTOS2
#define DELAY_MS(ms)   osDelay(ms)
//@NATIVE
#define DELAY_MS(ms)   vTaskDelay(pdMS_TO_TICKS(ms))
//@END

/* ------------------------------------------------------------------------ */
/* Réglages                                                                  */
/* ------------------------------------------------------------------------ */
//@UART|SPI|I2C|CAN
#define TIMEOUT_MS          20u
//@CAN
#define CAN_LOOPBACK        1u       /* 1 : boucle interne (sans transceiver) */
#define CAN_TX_ID           0x123u   /* identifiant standard (11 bits) émis */
//@SPI
#define SPI_BAUDRATE        1000000u /* 1 MHz, mode 0, 8 bits */
//@F4+ADC

/* Valeurs de calibration usine (datasheet STM32F407, VDDA = 3,3 V) */
#define VREFINT_CAL         (*(const uint16_t *)0x1FFF7A2Au)   /* VREFINT à 30 °C */
#define TS_CAL1             (*(const uint16_t *)0x1FFF7A2Cu)   /* capteur à 30 °C */
#define TS_CAL2             (*(const uint16_t *)0x1FFF7A2Eu)   /* capteur à 110 °C */
//@F7+ADC

/* Valeurs de calibration usine (adresses fournies par le header CMSIS ST) */
#define VREFINT_CAL         (*VREFINT_CAL_ADDR_CMSIS)          /* VREFINT à 30 °C */
#define TS_CAL1             (*TEMPSENSOR_CAL1_ADDR_CMSIS)      /* capteur à 30 °C */
#define TS_CAL2             (*TEMPSENSOR_CAL2_ADDR_CMSIS)      /* capteur à 110 °C */
//@ADC
#define ADC_IN_A            {{ADC_CH_A}}                       /* {{ADC_NAME_A}} */
#define REPORT_PERIOD_MS    500u
//@END

/* ------------------------------------------------------------------------ */
/* Drivers CMSIS (composants Keil::CMSIS Driver, broches dans RTE_Device.h)   */
/* ------------------------------------------------------------------------ */
//@UART
extern ARM_DRIVER_USART {{UART_DRV}};
//@SPI
extern ARM_DRIVER_SPI   {{SPI_DRV}};
static ARM_DRIVER_SPI   *const spi = &{{SPI_DRV}};
//@I2C
extern ARM_DRIVER_I2C   {{I2C_DRV}};
static ARM_DRIVER_I2C   *const i2c = &{{I2C_DRV}};
//@CAN
extern ARM_DRIVER_CAN   {{CAN_DRV}};
static ARM_DRIVER_CAN   *const can = &{{CAN_DRV}};
//@END
//@UART|SPI|I2C|CAN

static int timed_out(uint32_t start) { return (HAL_GetTick() - start) > TIMEOUT_MS; }
//@END

/* ------------------------------------------------------------------------ */
/* GPIO (HAL) : LED et bouton                                                */
/* ------------------------------------------------------------------------ */
//@F4
#define LED_PORT    GPIOD
#define LED_GREEN   GPIO_PIN_12
#define BUTTON_PORT GPIOA
#define BUTTON_PIN  GPIO_PIN_0

static void gpio_init(void) {
    __HAL_RCC_GPIOA_CLK_ENABLE();
    __HAL_RCC_GPIOD_CLK_ENABLE();

    GPIO_InitTypeDef io = {0};
    io.Pin   = LED_GREEN;
    io.Mode  = GPIO_MODE_OUTPUT_PP;
    io.Pull  = GPIO_NOPULL;
    io.Speed = GPIO_SPEED_FREQ_LOW;
    HAL_GPIO_Init(LED_PORT, &io);
    HAL_GPIO_WritePin(LED_PORT, LED_GREEN, GPIO_PIN_RESET);

    io.Pin  = BUTTON_PIN;                                      /* bouton bleu */
    io.Mode = GPIO_MODE_INPUT;
    HAL_GPIO_Init(BUTTON_PORT, &io);
}
//@F7
#define LED_PORT    GPIOI
#define LED_GREEN   GPIO_PIN_1
#define BUTTON_PORT GPIOI
#define BUTTON_PIN  GPIO_PIN_11

static void gpio_init(void) {
    __HAL_RCC_GPIOI_CLK_ENABLE();

    GPIO_InitTypeDef io = {0};
    io.Pin   = LED_GREEN;
    io.Mode  = GPIO_MODE_OUTPUT_PP;
    io.Pull  = GPIO_NOPULL;
    io.Speed = GPIO_SPEED_FREQ_LOW;
    HAL_GPIO_Init(LED_PORT, &io);
    HAL_GPIO_WritePin(LED_PORT, LED_GREEN, GPIO_PIN_RESET);

    io.Pin  = BUTTON_PIN;                                      /* bouton bleu */
    io.Mode = GPIO_MODE_INPUT;
    HAL_GPIO_Init(BUTTON_PORT, &io);
}
//@END
//@UART

/* ------------------------------------------------------------------------ */
/* UART : 115200 8N1, un caractère par interruption (console printf)          */
/* ------------------------------------------------------------------------ */
typedef struct {
    ARM_DRIVER_USART *drv;
    volatile uint8_t  tx_done;
    uint8_t           rx_char;             /* octet en cours de réception (1 par Receive) */
    volatile uint16_t rx_head, rx_tail;    /* tampon circulaire rempli en interruption */
    uint8_t           rx_buf[64];
} uart_port_t;

/* Réception robuste : on réarme Receive() AUSSITÔT dans l'interruption et on empile
 * l'octet dans un tampon circulaire. La réception reste donc toujours active, ce qui
 * évite les pertes par dépassement (overrun) quand plusieurs octets arrivent en rafale
 * (collage, envoi groupé) alors que la tâche ne lit que de temps en temps. */
static void uart_on_event(uart_port_t *u, uint32_t event) {     /* appelée en interruption */
    if (event & ARM_USART_EVENT_SEND_COMPLETE)    { u->tx_done = 1; }
    if (event & ARM_USART_EVENT_RECEIVE_COMPLETE) {
        uint16_t next = (uint16_t)((u->rx_head + 1u) % sizeof(u->rx_buf));
        if (next != u->rx_tail) { u->rx_buf[u->rx_head] = u->rx_char; u->rx_head = next; }  /* empile (ignore si plein) */
        u->drv->Receive(&u->rx_char, 1);    /* réarme immédiatement */
    }
}

static uart_port_t s_con = { &{{UART_DRV}}, 0 };              /* console : printf */
static void con_event(uint32_t event) { uart_on_event(&s_con, event); }

static int uart_open(uart_port_t *u, ARM_USART_SignalEvent_t cb) {
    if (u->drv->Initialize(cb) != ARM_DRIVER_OK) { return -1; }
    if (u->drv->PowerControl(ARM_POWER_FULL) != ARM_DRIVER_OK) { return -1; }
    if (u->drv->Control(ARM_USART_MODE_ASYNCHRONOUS | ARM_USART_DATA_BITS_8 | ARM_USART_PARITY_NONE
                      | ARM_USART_STOP_BITS_1 | ARM_USART_FLOW_CONTROL_NONE, 115200) != ARM_DRIVER_OK) { return -1; }
    u->drv->Control(ARM_USART_CONTROL_TX, 1);
    u->drv->Control(ARM_USART_CONTROL_RX, 1);
    u->drv->Receive(&u->rx_char, 1);
    return 0;
}

static void uart_write(uart_port_t *u, const void *data, uint32_t len) {
    if (len == 0u) { return; }
    u->tx_done = 0;
    if (u->drv->Send(data, len) == ARM_DRIVER_OK) {
        uint32_t start = HAL_GetTick();
        while (!u->tx_done && !timed_out(start)) { }
    }
}

/* Lecture non bloquante : -1 si le tampon de réception est vide. */
static int uart_getc(uart_port_t *u) {
    if (u->rx_tail == u->rx_head) { return -1; }
    int c = u->rx_buf[u->rx_tail];
    u->rx_tail = (uint16_t)((u->rx_tail + 1u) % sizeof(u->rx_buf));
    return c;
}

/* printf : _write() de syscalls.c appelle syscalls_putchar(). */
static char s_txbuf[128];
static uint32_t s_txlen;

int syscalls_putchar(int c) {
    if (c == '\n') { s_txbuf[s_txlen++] = '\r'; }
    s_txbuf[s_txlen++] = (char)c;
    if (c == '\n' || s_txlen >= sizeof(s_txbuf) - 2u) {
        uart_write(&s_con, s_txbuf, s_txlen);
        s_txlen = 0;
    }
    return c;
}
//@SPI

/* ------------------------------------------------------------------------ */
/* SPI : {{SPI_DRV}} maître, mode 0, 1 MHz                                    */
/* ------------------------------------------------------------------------ */
static volatile uint32_t s_spi_event;
static void spi_event(uint32_t event) { s_spi_event = event; } /* appelée en interruption */

static int spi_init(void) {
    if (spi->Initialize(spi_event) != ARM_DRIVER_OK) { return -1; }
    if (spi->PowerControl(ARM_POWER_FULL) != ARM_DRIVER_OK) { return -1; }
    /* SS_MASTER_UNUSED : pas de broche NSS matérielle (le CS Arduino = D10/PA8 est
     * un GPIO piloté par logiciel). HW_OUTPUT échouerait faute de broche NSS câblée. */
    return (spi->Control(ARM_SPI_MODE_MASTER | ARM_SPI_CPOL0_CPHA0 | ARM_SPI_MSB_LSB
                       | ARM_SPI_SS_MASTER_UNUSED | ARM_SPI_DATA_BITS(8), SPI_BAUDRATE) == ARM_DRIVER_OK) ? 0 : -1;
}

static int spi_transfer(const uint8_t *tx, uint8_t *rx, uint32_t len) {
    s_spi_event = 0;
    if (spi->Transfer(tx, rx, len) != ARM_DRIVER_OK) { return -1; }
    uint32_t start = HAL_GetTick();
    while (!(s_spi_event & ARM_SPI_EVENT_TRANSFER_COMPLETE)) {
        if (timed_out(start)) { spi->Control(ARM_SPI_ABORT_TRANSFER, 0); return -1; }
    }
    return 0;
}

/* Test en boucle : relier MISO à MOSI ; les octets reçus doivent être ceux envoyés. */
static int spi_loopback_test(void) {
    static const uint8_t tx[4] = { 0xA5u, 0x5Au, 0x3Cu, 0xC3u };
    uint8_t rx[4] = { 0 };
    if (spi_transfer(tx, rx, sizeof(tx)) != 0) { printf("SPI : transfert non termine\n"); return -1; }
    int same = 1;
    for (uint32_t i = 0; i < sizeof(tx); i++) { if (rx[i] != tx[i]) { same = 0; } }
    printf("SPI : envoye A5 5A 3C C3, recu %02X %02X %02X %02X -> %s\n", rx[0], rx[1], rx[2], rx[3],
           same ? "boucle OK" : "{{SPI_LOOP_HINT}}");
    return 0;
}
//@I2C

/* ------------------------------------------------------------------------ */
/* I2C : {{I2C_DRV}}, 100 kHz                                                 */
/* ------------------------------------------------------------------------ */
static volatile uint32_t s_i2c_event;
static void i2c_event(uint32_t event) { s_i2c_event = event; } /* appelée en interruption */

static int i2c_init(void) {
    if (i2c->Initialize(i2c_event) != ARM_DRIVER_OK) { return -1; }
    if (i2c->PowerControl(ARM_POWER_FULL) != ARM_DRIVER_OK) { return -1; }
    i2c->Control(ARM_I2C_BUS_SPEED, ARM_I2C_BUS_SPEED_STANDARD);   /* 100 kHz */
    i2c->Control(ARM_I2C_BUS_CLEAR, 0);
    return 0;
}

static int i2c_wait(void) {
    uint32_t start = HAL_GetTick();
    while (s_i2c_event == 0u) {
        if (timed_out(start)) { i2c->Control(ARM_I2C_ABORT_TRANSFER, 0); return -1; }
    }
    uint32_t ev = s_i2c_event;
    return ((ev & ARM_I2C_EVENT_TRANSFER_DONE) && !(ev & ARM_I2C_EVENT_TRANSFER_INCOMPLETE)) ? 0 : -1;
}

/* Cherche les composants présents : lecture d'un octet à chaque adresse 7 bits. */
static int i2c_scan(void) {
    int found = 0;
    printf("I2C : recherche sur le bus...");
    for (uint8_t addr = 0x08u; addr < 0x78u; addr++) {
        uint8_t dummy;
        s_i2c_event = 0;
        if (i2c->MasterReceive(addr, &dummy, 1, false) != ARM_DRIVER_OK) { continue; }
        if (i2c_wait() == 0) { printf(" 0x%02X", addr); found++; }
    }
    printf("%s", found ? "\n" : " aucun composant (pull-up presents ?)\n");
    return found;
}
//@CAN

/* ------------------------------------------------------------------------ */
/* CAN : {{CAN_DRV}}, 500 kbit/s                                             */
/* ------------------------------------------------------------------------ */
static uint32_t s_tx_obj = 0xFFu, s_rx_obj = 0xFFu;
static ARM_CAN_MSG_INFO s_rx_info;
static uint8_t s_rx_data[8];
static volatile int32_t s_rx_len = -1;

static void can_unit_event(uint32_t event) { (void)event; }

static void can_object_event(uint32_t obj_idx, uint32_t event) {   /* appelée en interruption */
    if ((event & ARM_CAN_EVENT_RECEIVE) && obj_idx == s_rx_obj) {
        s_rx_len = can->MessageRead(s_rx_obj, &s_rx_info, s_rx_data, 8);
    }
}

static int can_init(void) {
    if (can->Initialize(can_unit_event, can_object_event) != ARM_DRIVER_OK) { return -1; }
    if (can->PowerControl(ARM_POWER_FULL) != ARM_DRIVER_OK) { return -1; }
    if (can->SetMode(ARM_CAN_MODE_INITIALIZATION) != ARM_DRIVER_OK) { return -1; }
    if (can->SetBitrate(ARM_CAN_BITRATE_NOMINAL, 500000u,
                        ARM_CAN_BIT_PROP_SEG(5u) | ARM_CAN_BIT_PHASE_SEG1(8u) |
                        ARM_CAN_BIT_PHASE_SEG2(2u) | ARM_CAN_BIT_SJW(1u)) != ARM_DRIVER_OK) { return -1; }

    ARM_CAN_CAPABILITIES caps = can->GetCapabilities();
    for (uint32_t i = 0; i < caps.num_objects; i++) {
        ARM_CAN_OBJ_CAPABILITIES oc = can->ObjectGetCapabilities(i);
        if (oc.tx && s_tx_obj == 0xFFu)      { s_tx_obj = i; }
        else if (oc.rx && s_rx_obj == 0xFFu) { s_rx_obj = i; }
    }
    if (s_tx_obj == 0xFFu || s_rx_obj == 0xFFu) { return -1; }

    if (can->ObjectSetFilter(s_rx_obj, ARM_CAN_FILTER_ID_EXACT_ADD,
                             ARM_CAN_STANDARD_ID(CAN_TX_ID), 0) != ARM_DRIVER_OK) { return -1; }
    if (can->ObjectConfigure(s_tx_obj, ARM_CAN_OBJ_TX) != ARM_DRIVER_OK) { return -1; }
    if (can->ObjectConfigure(s_rx_obj, ARM_CAN_OBJ_RX) != ARM_DRIVER_OK) { return -1; }

#if CAN_LOOPBACK
    if (!caps.internal_loopback) { return -1; }
    return (can->SetMode(ARM_CAN_MODE_LOOPBACK_INTERNAL) == ARM_DRIVER_OK) ? 0 : -1;
#else
    return (can->SetMode(ARM_CAN_MODE_NORMAL) == ARM_DRIVER_OK) ? 0 : -1;
#endif
}

static int can_send(uint32_t id, const uint8_t *data, uint8_t len) {
    ARM_CAN_MSG_INFO info = {0};
    info.id = ARM_CAN_STANDARD_ID(id);
    return (can->MessageSend(s_tx_obj, &info, data, len) == (int32_t)len) ? 0 : -1;
}
//@ADC

/* ------------------------------------------------------------------------ */
/* ADC (HAL) : ADC1, conversions uniques, 12 bits                            */
/* ------------------------------------------------------------------------ */
static ADC_HandleTypeDef s_adc;

void HAL_ADC_MspInit(ADC_HandleTypeDef *hadc) {
    (void)hadc;
    __HAL_RCC_ADC1_CLK_ENABLE();
    GPIO_InitTypeDef io = {0};
    io.Mode = GPIO_MODE_ANALOG;
    io.Pull = GPIO_NOPULL;
{{ADC_PINS_INIT}}
}

static int adc_init(void) {
    s_adc.Instance                   = ADC1;
    s_adc.Init.ClockPrescaler        = ADC_CLOCKPRESCALER_PCLK_DIV2;
    s_adc.Init.Resolution            = ADC_RESOLUTION_12B;
    s_adc.Init.DataAlign             = ADC_DATAALIGN_RIGHT;
    s_adc.Init.ScanConvMode          = DISABLE;
    s_adc.Init.ContinuousConvMode    = DISABLE;
    s_adc.Init.DiscontinuousConvMode = DISABLE;
    s_adc.Init.NbrOfConversion       = 1;
    s_adc.Init.ExternalTrigConv      = ADC_SOFTWARE_START;
    s_adc.Init.ExternalTrigConvEdge  = ADC_EXTERNALTRIGCONVEDGE_NONE;
    s_adc.Init.DMAContinuousRequests = DISABLE;
    s_adc.Init.EOCSelection          = ADC_EOC_SINGLE_CONV;
    return (HAL_ADC_Init(&s_adc) == HAL_OK) ? 0 : -1;
}

static uint32_t adc_read(uint32_t channel) {
    ADC_ChannelConfTypeDef ch = {0};
    ch.Channel      = channel;
    ch.Rank         = 1;
    ch.SamplingTime = ADC_SAMPLETIME_480CYCLES;
    HAL_ADC_ConfigChannel(&s_adc, &ch);
    HAL_ADC_Start(&s_adc);
    HAL_ADC_PollForConversion(&s_adc, 20u);
    return HAL_ADC_GetValue(&s_adc);
}

static void report_once(void) {
    uint32_t vref_raw = adc_read(ADC_CHANNEL_VREFINT);
    uint32_t vdda_mv  = 3300u * VREFINT_CAL / vref_raw;
    uint32_t a_mv     = adc_read(ADC_IN_A) * vdda_mv / 4095u;
    int32_t  ts_raw33 = (int32_t)(adc_read(ADC_CHANNEL_TEMPSENSOR) * vdda_mv / 3300u);
    int32_t  t_dc     = 300 + (ts_raw33 - (int32_t)TS_CAL1) * 800
                            / ((int32_t)TS_CAL2 - (int32_t)TS_CAL1);
    printf("ADC : VDDA %lu mV | {{ADC_NAME_A}} %lu mV | temp %ld.%ld C\r",
           (unsigned long)vdda_mv, (unsigned long)a_mv,
           (long)(t_dc / 10), (long)((t_dc < 0 ? -t_dc : t_dc) % 10));
}
//@END

/* ------------------------------------------------------------------------ */
/* Tâches (une par périphérique) — code commun aux deux API via DELAY_MS      */
/* ------------------------------------------------------------------------ */
static void task_heartbeat(void *arg) {
    (void)arg;
    for (;;) { HAL_GPIO_TogglePin(LED_PORT, LED_GREEN); DELAY_MS(500); }   /* 1 Hz */
}
//@UART
static void task_console(void *arg) {                                     /* écho des touches */
    (void)arg;
    for (;;) {
        int c = uart_getc(&s_con);
        if (c >= 0) { printf("Recu : '%c' (0x%02X)\n", (c >= 32 && c < 127) ? c : '.', (unsigned)c); }
        DELAY_MS(10);
    }
}
//@SPI
static void task_spi(void *arg) {                                         /* test en boucle périodique */
    (void)arg;
    for (;;) { spi_loopback_test(); DELAY_MS(1000); }
}
//@I2C
static void task_i2c(void *arg) {                                         /* scan du bus périodique */
    (void)arg;
    for (;;) { i2c_scan(); DELAY_MS(2000); }
}
//@CAN
static void task_can(void *arg) {                                         /* émission + réception */
    (void)arg;
    static const uint8_t frame[8] = { 0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77, 0x88 };
    for (;;) {
        s_rx_len = -1;
        if (can_send(CAN_TX_ID, frame, 8) == 0) {
            DELAY_MS(5);
            if (s_rx_len >= 0) { printf("CAN : emis 0x%03lX, recu %ld octets id=0x%03lX\n",
                                        (unsigned long)CAN_TX_ID, (long)s_rx_len,
                                        (unsigned long)(s_rx_info.id & 0x7FFu)); }
            else               { printf("CAN : emis 0x%03lX, pas de reception\n", (unsigned long)CAN_TX_ID); }
        } else { printf("CAN : echec emission\n"); }
        DELAY_MS(1000);
    }
}
//@ADC
static void task_report(void *arg) {                                      /* mesures ADC */
    (void)arg;
    for (;;) { report_once(); DELAY_MS(REPORT_PERIOD_MS); }
}
//@END

/* ------------------------------------------------------------------------ */
/* Programme principal                                                       */
/* ------------------------------------------------------------------------ */
{{CLOCK_CONFIG}}

int main(void) {
    HAL_Init();                       /* tick HAL sur TIM6 (voir stm32_hal_timebase_tim6.c) */
    system_clock_config();            /* HSE + PLL : sans ça, on reste sur HSI 16 MHz */
    SystemCoreClockUpdate();
    setvbuf(stdout, NULL, _IONBF, 0);

    gpio_init();
//@UART
    (void)uart_open(&s_con, con_event);
//@END
    printf("\n{{PROJECT}} FreeRTOS - {{CHIP}} a %lu Hz\n", (unsigned long)SystemCoreClock);
//@SPI
    printf("SPI : %s\n", spi_init() == 0 ? "pret" : "ECHEC init");
//@I2C
    printf("I2C : %s\n", i2c_init() == 0 ? "pret" : "ECHEC init");
//@CAN
    printf("CAN : %s (%s)\n", can_init() == 0 ? "pret" : "ECHEC init", CAN_LOOPBACK ? "boucle interne" : "bus reel");
//@ADC
    printf("ADC : %s\n", adc_init() == 0 ? "pret" : "ECHEC init");
//@END

//@RTOS2
    osKernelInitialize();
    (void)osThreadNew(task_heartbeat, NULL, NULL);
//@RTOS2+UART
    (void)osThreadNew(task_console, NULL, NULL);
//@RTOS2+SPI
    (void)osThreadNew(task_spi, NULL, NULL);
//@RTOS2+I2C
    (void)osThreadNew(task_i2c, NULL, NULL);
//@RTOS2+CAN
    (void)osThreadNew(task_can, NULL, NULL);
//@RTOS2+ADC
    (void)osThreadNew(task_report, NULL, NULL);
//@RTOS2
    osKernelStart();                  /* ne revient pas si le noyau démarre */
//@NATIVE
    (void)xTaskCreate(task_heartbeat, "hb",  192, NULL, 2, NULL);
//@NATIVE+UART
    (void)xTaskCreate(task_console,   "con", 256, NULL, 2, NULL);
//@NATIVE+SPI
    (void)xTaskCreate(task_spi,       "spi", 256, NULL, 2, NULL);
//@NATIVE+I2C
    (void)xTaskCreate(task_i2c,       "i2c", 256, NULL, 2, NULL);
//@NATIVE+CAN
    (void)xTaskCreate(task_can,       "can", 256, NULL, 2, NULL);
//@NATIVE+ADC
    (void)xTaskCreate(task_report,    "rep", 256, NULL, 2, NULL);
//@NATIVE
    vTaskStartScheduler();            /* ne revient pas si le noyau démarre */
//@END

    for (;;) { }                      /* atteint seulement si le noyau n'a pas pu démarrer */
}
"""#
}
