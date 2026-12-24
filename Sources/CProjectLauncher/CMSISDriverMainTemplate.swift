// Généré à partir de driver_main.tpl.c : modèle du main.c de l'onglet
// STM32 · CMSIS-Driver. Lignes //@EXPR : voir CMSISDriverTemplates.render.
// Les 144 combinaisons (F4 : 7 options, F7 : 4 options) compilent et se lient
// sans avertissement avec -Wall -Wextra -Wconversion -Wshadow -Werror.
enum CMSISDriverMainTemplate {
    static let text = #"""
/*
 * {{PROJECT}} — démo CMSIS-Driver sur {{BOARD}} ({{CHIP}}).
 * Généré par CProjectLauncher (onglet STM32 · CMSIS-Driver).
 *
 * Périphériques choisis : {{FEATURES}}.
//@UART|SPI|I2C|CAN
 * Les drivers CMSIS (Driver_xxx) viennent du pack {{DFP}} ; leurs
 * broches sont réglées dans RTE/Device/{{DEVDIR}}/RTE_Device.h (framework
 * Classic, sans CubeMX), DMA désactivé : les drivers fonctionnent par
 * interruptions et signalent la fin de chaque opération par une fonction de
 * rappel (callback).
//@END
 * LED, bouton{{ADC_NOTE}} et temps système : HAL ST.
 * Horloge : HSI 16 MHz, sans PLL → AHB = APB1 = APB2 = 16 MHz.
 *
 * Broches
{{PINS}}
 *
 * Bouton bleu : change le mode des LED.
 */
#include <stdio.h>
#include "RTE_Components.h"
#include CMSIS_device_header
#include "{{HAL_HEADER}}"
//@UART
#include "Driver_USART.h"
//@SPI
#include "Driver_SPI.h"
//@I2C
#include "Driver_I2C.h"
//@CAN
#include "Driver_CAN.h"
//@END

/* ------------------------------------------------------------------------ */
/* Réglages                                                                  */
/* ------------------------------------------------------------------------ */
#define REPORT_PERIOD_MS    500u
#define TIMEOUT_MS          20u
//@CAN
#define CAN_LOOPBACK        1u      /* 1 : boucle interne (sans transceiver), 0 : vrai bus */
#define CAN_TX_ID           0x123u  /* identifiant standard (11 bits) émis */
//@SPI
#define SPI_BAUDRATE        1000000u /* 1 MHz, mode 0 (CPOL = 0, CPHA = 0), 8 bits */
//@F4+ADC

/* Valeurs de calibration usine (datasheet STM32F407, mesurées à VDDA = 3,3 V) */
#define VREFINT_CAL         (*(const uint16_t *)0x1FFF7A2Au)   /* VREFINT à 30 °C */
#define TS_CAL1             (*(const uint16_t *)0x1FFF7A2Cu)   /* capteur à 30 °C */
#define TS_CAL2             (*(const uint16_t *)0x1FFF7A2Eu)   /* capteur à 110 °C */
//@F7+ADC

/* Valeurs de calibration usine (adresses fournies par le header CMSIS ST) */
#define VREFINT_CAL         (*VREFINT_CAL_ADDR_CMSIS)          /* VREFINT à 30 °C, VDDA = 3,3 V */
#define TS_CAL1             (*TEMPSENSOR_CAL1_ADDR_CMSIS)      /* capteur à 30 °C */
#define TS_CAL2             (*TEMPSENSOR_CAL2_ADDR_CMSIS)      /* capteur à 110 °C */
//@ADC
#define ADC_IN_A            {{ADC_CH_A}}                      /* {{ADC_NAME_A}} */
//@ADCB
#define ADC_IN_B            {{ADC_CH_B}}                      /* {{ADC_NAME_B}} */
//@UART|SPI|I2C|CAN

/* Drivers fournis par les composants Keil::CMSIS Driver (RTE_Device.h) */
//@UART
extern ARM_DRIVER_USART {{UART_DRV}};
//@UARTB
extern ARM_DRIVER_USART {{UARTB_DRV}};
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

/* ------------------------------------------------------------------------ */
/* Temps : SysTick 1 ms géré par la HAL                                      */
/* ------------------------------------------------------------------------ */
void SysTick_Handler(void) { HAL_IncTick(); }
//@UART|SPI|I2C

static int timed_out(uint32_t start) { return (HAL_GetTick() - start) > TIMEOUT_MS; }
//@END

/* ------------------------------------------------------------------------ */
/* GPIO (HAL) : LED et bouton                                                */
/* ------------------------------------------------------------------------ */
//@F4
#define LED_PORT    GPIOD
#define LED_GREEN   GPIO_PIN_12
#define LED_ORANGE  GPIO_PIN_13
#define LED_RED     GPIO_PIN_14
#define LED_BLUE    GPIO_PIN_15
#define LED_ALL     (LED_GREEN | LED_ORANGE | LED_RED | LED_BLUE)
#define BUTTON_PORT GPIOA
#define BUTTON_PIN  GPIO_PIN_0

static void gpio_init(void) {
    __HAL_RCC_GPIOA_CLK_ENABLE();
    __HAL_RCC_GPIOD_CLK_ENABLE();

    GPIO_InitTypeDef io = {0};
    io.Pin   = LED_ALL;
    io.Mode  = GPIO_MODE_OUTPUT_PP;
    io.Pull  = GPIO_NOPULL;
    io.Speed = GPIO_SPEED_FREQ_LOW;
    HAL_GPIO_Init(LED_PORT, &io);
    HAL_GPIO_WritePin(LED_PORT, LED_ALL, GPIO_PIN_RESET);
//@F4+SPI

    /* PA5/PA6/PA7 sont aussi reliés à l'accéléromètre de la carte (SPI1) :
       son chip select PE3 reste à 1 pour qu'il laisse MISO libre. */
    __HAL_RCC_GPIOE_CLK_ENABLE();
    io.Pin = GPIO_PIN_3;
    HAL_GPIO_WritePin(GPIOE, GPIO_PIN_3, GPIO_PIN_SET);
    HAL_GPIO_Init(GPIOE, &io);
//@F4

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

static void led(uint16_t pin, int on) { HAL_GPIO_WritePin(LED_PORT, pin, on ? GPIO_PIN_SET : GPIO_PIN_RESET); }
static int button_pressed(void) { return HAL_GPIO_ReadPin(BUTTON_PORT, BUTTON_PIN) == GPIO_PIN_SET; }
//@UART

/* ------------------------------------------------------------------------ */
/* UART : 115200 8N1, envoi et réception d'un caractère par interruptions   */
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
 * (collage, envoi groupé) alors que la boucle ne lit que de temps en temps. */
static void uart_on_event(uart_port_t *u, uint32_t event) {     /* appelée en interruption */
    if (event & ARM_USART_EVENT_SEND_COMPLETE)    { u->tx_done = 1; }
    if (event & ARM_USART_EVENT_RECEIVE_COMPLETE) {
        uint16_t next = (uint16_t)((u->rx_head + 1u) % sizeof(u->rx_buf));
        if (next != u->rx_tail) { u->rx_buf[u->rx_head] = u->rx_char; u->rx_head = next; }  /* empile (ignore si plein) */
        u->drv->Receive(&u->rx_char, 1);    /* réarme immédiatement */
    }
}

/* Le driver n'accepte qu'une fonction de rappel sans contexte : une petite
   fonction par port relaie l'événement vers sa structure. */
static uart_port_t s_con = { &{{UART_DRV}}, 0 };              /* console : printf */
static void con_event(uint32_t event) { uart_on_event(&s_con, event); }
//@UARTB
static uart_port_t s_aux = { &{{UARTB_DRV}}, 0 };              /* second port : écho */
static void aux_event(uint32_t event) { uart_on_event(&s_aux, event); }
//@UART

static int uart_open(uart_port_t *u, ARM_USART_SignalEvent_t cb) {
    if (u->drv->Initialize(cb) != ARM_DRIVER_OK) { return -1; }
    if (u->drv->PowerControl(ARM_POWER_FULL) != ARM_DRIVER_OK) { return -1; }
    if (u->drv->Control(ARM_USART_MODE_ASYNCHRONOUS | ARM_USART_DATA_BITS_8 | ARM_USART_PARITY_NONE
                      | ARM_USART_STOP_BITS_1 | ARM_USART_FLOW_CONTROL_NONE, 115200) != ARM_DRIVER_OK) { return -1; }
    u->drv->Control(ARM_USART_CONTROL_TX, 1);
    u->drv->Control(ARM_USART_CONTROL_RX, 1);
    u->drv->Receive(&u->rx_char, 1);                           /* réception d'un caractère */
    return 0;
}

/* Envoie et attend la fin (les données doivent rester valides pendant l'envoi). */
static void uart_write(uart_port_t *u, const void *data, uint32_t len) {
    if (len == 0u) { return; }
    u->tx_done = 0;
    if (u->drv->Send(data, len) == ARM_DRIVER_OK) {
        uint32_t start = HAL_GetTick();
        while (!u->tx_done && !timed_out(start)) { }
    }
}

/* Lecture non bloquante : -1 si aucun caractère reçu. */
static int uart_getc(uart_port_t *u) {
    if (u->rx_tail == u->rx_head) { return -1; }               /* tampon vide */
    int c = u->rx_buf[u->rx_tail];
    u->rx_tail = (uint16_t)((u->rx_tail + 1u) % sizeof(u->rx_buf));
    return c;
}

/* printf : _write() de syscalls.c appelle syscalls_putchar() ; les
   caractères sont envoyés par ligne sur la console. */
static char s_txbuf[128];
static uint32_t s_txlen;

int syscalls_putchar(int c) {
    if (c == '\n') { s_txbuf[s_txlen++] = '\r'; }               /* fin de ligne CRLF */
    s_txbuf[s_txlen++] = (char)c;
    if (c == '\n' || s_txlen >= sizeof(s_txbuf) - 2u) {
        uart_write(&s_con, s_txbuf, s_txlen);
        s_txlen = 0;
    }
    return c;
}
//@SPI

/* ------------------------------------------------------------------------ */
/* SPI : {{SPI_DRV}} maître, NSS piloté par le périphérique                  */
/* ------------------------------------------------------------------------ */
static volatile uint32_t s_spi_event;

static void spi_event(uint32_t event) { s_spi_event = event; }  /* appelée en interruption */

static int spi_init(void) {
    if (spi->Initialize(spi_event) != ARM_DRIVER_OK) { return -1; }
    if (spi->PowerControl(ARM_POWER_FULL) != ARM_DRIVER_OK) { return -1; }
    /* SS_MASTER_UNUSED : pas de broche NSS matérielle (le CS Arduino = D10/PA8 est
     * un GPIO piloté par logiciel). HW_OUTPUT échouerait faute de broche NSS câblée. */
    return (spi->Control(ARM_SPI_MODE_MASTER | ARM_SPI_CPOL0_CPHA0 | ARM_SPI_MSB_LSB
                       | ARM_SPI_SS_MASTER_UNUSED | ARM_SPI_DATA_BITS(8), SPI_BAUDRATE) == ARM_DRIVER_OK) ? 0 : -1;
}

/* Échange `len` octets (envoi et réception simultanés) ; 0 si terminé. */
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
    if (spi_transfer(tx, rx, sizeof(tx)) != 0) {
        printf("SPI : transfert non termine\n");
        return -1;
    }
    int same = 1;
    for (uint32_t i = 0; i < sizeof(tx); i++) { if (rx[i] != tx[i]) { same = 0; } }
    printf("SPI : envoye A5 5A 3C C3, recu %02X %02X %02X %02X -> %s\n", rx[0], rx[1], rx[2], rx[3],
           same ? "boucle OK" : "{{SPI_LOOP_HINT}}");
    return 0;
}
//@I2C

/* ------------------------------------------------------------------------ */
/* I2C : {{I2C_DRV}}, 100 kHz                                                */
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

/* Attend la fin d'un transfert ; 0 si terminé sans erreur (pas de NACK). */
static int i2c_wait(void) {
    uint32_t start = HAL_GetTick();
    while (s_i2c_event == 0u) {
        if (timed_out(start)) { i2c->Control(ARM_I2C_ABORT_TRANSFER, 0); return -1; }
    }
    uint32_t ev = s_i2c_event;
    return ((ev & ARM_I2C_EVENT_TRANSFER_DONE) && !(ev & ARM_I2C_EVENT_TRANSFER_INCOMPLETE)) ? 0 : -1;
}

//@F7+I2C
/* Lit un octet dans le registre `reg` : écriture du registre, restart, lecture. */
static int i2c_read_reg(uint8_t addr7, uint8_t reg, uint8_t *value) {
    s_i2c_event = 0;
    if (i2c->MasterTransmit(addr7, &reg, 1, true) != ARM_DRIVER_OK) { return -1; }  /* true : pas de STOP */
    if (i2c_wait() != 0) { return -1; }
    s_i2c_event = 0;
    if (i2c->MasterReceive(addr7, value, 1, false) != ARM_DRIVER_OK) { return -1; }
    return i2c_wait();
}

//@I2C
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
//@F7+I2C

/* Contrôleur tactile FT5336 de la carte : registre 0xA8 = identifiant 0x51. */
static void ft5336_check(void) {
    uint8_t id = 0;
    if (i2c_read_reg(0x38u, 0xA8u, &id) == 0) { printf("I2C : FT5336 id = 0x%02X (attendu 0x51)\n", id); }
    else                                      { printf("I2C : pas de reponse du FT5336\n"); }
}
//@CAN

/* ------------------------------------------------------------------------ */
/* CAN : {{CAN_DRV}}, 500 kbit/s                                             */
/* ------------------------------------------------------------------------ */
static uint32_t s_tx_obj = 0xFFu, s_rx_obj = 0xFFu;
static ARM_CAN_MSG_INFO s_rx_info;
static uint8_t s_rx_data[8];
static volatile int32_t s_rx_len = -1;

static void can_unit_event(uint32_t event) { (void)event; }    /* changements d'état du bus */

static void can_object_event(uint32_t obj_idx, uint32_t event) {   /* appelée en interruption */
    if ((event & ARM_CAN_EVENT_RECEIVE) && obj_idx == s_rx_obj) {
        s_rx_len = can->MessageRead(s_rx_obj, &s_rx_info, s_rx_data, 8);
    }
}

static int can_init(void) {
    if (can->Initialize(can_unit_event, can_object_event) != ARM_DRIVER_OK) { return -1; }
    if (can->PowerControl(ARM_POWER_FULL) != ARM_DRIVER_OK) { return -1; }
    if (can->SetMode(ARM_CAN_MODE_INITIALIZATION) != ARM_DRIVER_OK) { return -1; }

    /* 1 (synchro) + 5 (propagation) + 8 (phase 1) + 2 (phase 2) = 16 quanta par bit,
       16 MHz / (500 kbit/s × 16) = prédiviseur 2, échantillon à 87,5 % */
    if (can->SetBitrate(ARM_CAN_BITRATE_NOMINAL, 500000u,
                        ARM_CAN_BIT_PROP_SEG(5u) | ARM_CAN_BIT_PHASE_SEG1(8u) |
                        ARM_CAN_BIT_PHASE_SEG2(2u) | ARM_CAN_BIT_SJW(1u)) != ARM_DRIVER_OK) { return -1; }

    /* Choisir un objet (boîte aux lettres) d'émission et un de réception */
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

/* Appelée par HAL_ADC_Init() : horloge ADC1 et entrées en mode analogique. */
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
    s_adc.Init.ClockPrescaler        = ADC_CLOCKPRESCALER_PCLK_DIV2;   /* 8 MHz */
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

/* Une conversion ; la HAL active le capteur de température et VREFINT (TSVREFE). */
static uint32_t adc_read(uint32_t channel) {
    ADC_ChannelConfTypeDef ch = {0};
    ch.Channel      = channel;
    ch.Rank         = 1;
    ch.SamplingTime = ADC_SAMPLETIME_480CYCLES;                /* 60 µs, ≥ 10 µs exigés */
    HAL_ADC_ConfigChannel(&s_adc, &ch);
    HAL_ADC_Start(&s_adc);
    HAL_ADC_PollForConversion(&s_adc, TIMEOUT_MS);
    return HAL_ADC_GetValue(&s_adc);
}
//@END

/* ------------------------------------------------------------------------ */
/* Programme principal                                                       */
/* ------------------------------------------------------------------------ */
volatile const char *g_state = "init";                         /* visible dans Watch */

{{CLOCK_CONFIG}}

int main(void) {
    HAL_Init();                                                /* SysTick 1 ms, priorités NVIC */
    system_clock_config();                                     /* HSE + PLL : sinon HSI 16 MHz */
    SystemCoreClockUpdate();
    setvbuf(stdout, NULL, _IONBF, 0);                          /* printf sans tampon ni malloc */

    gpio_init();
    int all_ok = 1;                                            /* LED d'erreur si un init échoue */
//@UART
    int uart_ok = (uart_open(&s_con, con_event) == 0);
    all_ok = all_ok && uart_ok;
//@END
    printf("\n{{PROJECT}} CMSIS-Driver - {{CHIP}} a %lu Hz\n", (unsigned long)SystemCoreClock);
//@UARTB

    int aux_ok = (uart_open(&s_aux, aux_event) == 0);
    printf("{{UARTB_NAME}} : %s (echo des caracteres recus)\n", aux_ok ? "pret" : "ECHEC init");
    all_ok = all_ok && aux_ok;
    static const char aux_hello[] = "\r\n{{PROJECT}} : {{UARTB_NAME}} pret, tape des caracteres.\r\n";
    if (aux_ok) { uart_write(&s_aux, aux_hello, sizeof(aux_hello) - 1u); }
//@SPI

    int spi_ok = (spi_init() == 0);
    printf("SPI : %s\n", spi_ok ? "pret" : "ECHEC init");
    if (spi_ok) { spi_ok = (spi_loopback_test() == 0); }
    all_ok = all_ok && spi_ok;
//@I2C

    int i2c_ok = (i2c_init() == 0);
    if (i2c_ok) { i2c_scan(); } else { printf("I2C : ECHEC init\n"); }
//@F7+I2C
    if (i2c_ok) { ft5336_check(); }
//@I2C
    all_ok = all_ok && i2c_ok;
//@CAN

    int can_ok = (can_init() == 0);
    printf("CAN : %s, %s\n", can_ok ? "pret" : "ECHEC init",
           CAN_LOOPBACK ? "boucle interne" : "bus reel");
    all_ok = all_ok && can_ok;
//@ADC

    int adc_ok = (adc_init() == 0);
    printf("ADC : %s\n", adc_ok ? "pret" : "ECHEC init");
    all_ok = all_ok && adc_ok;
    uint32_t pot_raw = 0;
//@UART+I2C
    printf("Touche 'i' : relance la recherche I2C.\n");
//@UART+SPI
    printf("Touche 's' : relance le test SPI.\n");
//@END
    printf("Bouton bleu : change le mode des LED.\n\n");

    int mode = 0, last_button = 0;
    uint32_t next_report = HAL_GetTick(), next_button = HAL_GetTick(), counter = 0;

    while (1) {
        uint32_t now = HAL_GetTick();

        /* GPIO : bouton lu toutes les 20 ms (anti-rebond simple) */
        if ((int32_t)(now - next_button) >= 0) {
            next_button += 20u;
            int b = button_pressed();
            if (b && !last_button) {
                mode = !mode;
                printf("Mode LED : %s\n", mode ? "{{MODE1_NAME}}" : "etat");
            }
            last_button = b;
        }
//@UART

        /* UART : commandes clavier sur la console */
        int c = uart_getc(&s_con);
//@UART+I2C
        if (c == 'i' && i2c_ok) { i2c_scan(); c = -1; }
//@UART+SPI
        if (c == 's' && spi_ok) { spi_loopback_test(); c = -1; }
//@UART
        if (c >= 0) { printf("Recu : '%c' (0x%02X)\n", (c >= 32 && c < 127) ? c : '.', (unsigned)c); }
//@UARTB

        /* Second port : renvoie chaque caractère reçu */
        int a = uart_getc(&s_aux);
        if (a >= 0) {
            uint8_t ch = (uint8_t)a;
            uart_write(&s_aux, &ch, 1);
            printf("{{UARTB_NAME}} recu : '%c' (0x%02X)\n", (a >= 32 && a < 127) ? a : '.', (unsigned)a);
        }
//@CAN

        /* CAN : trame reçue par le callback */
        if (s_rx_len >= 0) {
            printf("CAN rx id 0x%03lX dlc %ld : compteur %u\n",
                   (unsigned long)(s_rx_info.id & 0x7FFu), (long)s_rx_len,
                   (unsigned)(s_rx_data[0] | (s_rx_data[1] << 8)));
            s_rx_len = -1;
//@F4+CAN
            if (!mode) { HAL_GPIO_TogglePin(LED_PORT, LED_ORANGE); }
//@CAN
        }
//@END

        /* Rapport périodique */
        if ((int32_t)(now - next_report) >= 0) {
            next_report += REPORT_PERIOD_MS;
            g_state = "mesure";
//@ADC

            if (adc_ok) {
                uint32_t vref_raw = adc_read(ADC_CHANNEL_VREFINT);
                uint32_t vdda_mv  = 3300u * VREFINT_CAL / vref_raw;
                pot_raw           = adc_read(ADC_IN_A);
                uint32_t a_mv     = pot_raw * vdda_mv / 4095u;
//@ADCB
                uint32_t b_mv     = adc_read(ADC_IN_B) * vdda_mv / 4095u;
//@ADC
                int32_t  ts_raw33 = (int32_t)(adc_read(ADC_CHANNEL_TEMPSENSOR) * vdda_mv / 3300u);
                int32_t  t_dc     = 300 + (ts_raw33 - (int32_t)TS_CAL1) * 800
                                        / ((int32_t)TS_CAL2 - (int32_t)TS_CAL1);   /* dixièmes de °C */
//@ADC+!ADCB
                printf("ADC : VDDA %lu mV | {{ADC_NAME_A}} %lu mV | temp %ld.%ld C\n",
                       (unsigned long)vdda_mv, (unsigned long)a_mv,
                       (long)(t_dc / 10), (long)((t_dc < 0 ? -t_dc : t_dc) % 10));
//@ADCB
                printf("ADC : VDDA %lu mV | {{ADC_NAME_A}} %lu mV | {{ADC_NAME_B}} %lu mV | temp %ld.%ld C\n",
                       (unsigned long)vdda_mv, (unsigned long)a_mv, (unsigned long)b_mv,
                       (long)(t_dc / 10), (long)((t_dc < 0 ? -t_dc : t_dc) % 10));
//@ADC
            }
//@CAN

            if (can_ok) {
                uint8_t tx[8] = { (uint8_t)counter, (uint8_t)(counter >> 8), 0, 0, 0, 0, 0, 0 };
                if (can_send(CAN_TX_ID, tx, 8) != 0) { printf("CAN : emission refusee (occupe)\n"); }
            }
//@!CAN
            (void)counter;
//@END
            counter++;
//@F4

            if (!mode) {
                HAL_GPIO_TogglePin(LED_PORT, LED_GREEN);           /* battement de cœur */
                led(LED_RED, !all_ok);
//@F4+ADC
                led(LED_BLUE, pot_raw > 2048u);
//@F4
            }
//@F7

            if (!mode) {
                if (all_ok) { HAL_GPIO_TogglePin(LED_PORT, LED_GREEN); }   /* battement de cœur */
                else        { led(LED_GREEN, 1); }                         /* fixe : un init a échoué */
            }
//@END
            g_state = "attente";
        }
//@F4+ADC

        /* Mode bargraphe : 0 à 4 LED selon la première entrée analogique */
        if (mode) {
            uint32_t n = (pot_raw * 5u) / 4096u;
            led(LED_GREEN,  n >= 1u);
            led(LED_ORANGE, n >= 2u);
            led(LED_RED,    n >= 3u);
            led(LED_BLUE,   n >= 4u);
        }
//@F4+!ADC

        /* Mode chenillard : une LED à la fois, 125 ms chacune */
        if (mode) {
            static const uint16_t ring[4] = { LED_GREEN, LED_ORANGE, LED_RED, LED_BLUE };
            uint32_t step = (now / 125u) % 4u;
            for (uint32_t i = 0; i < 4u; i++) { led(ring[i], i == step); }
        }
//@F7+ADC

        /* Mode seuil : LED allumée si l'entrée analogique dépasse la moitié */
        if (mode) { led(LED_GREEN, pot_raw > 2048u); }
//@F7+!ADC

        /* Mode rapide : clignotement à 4 Hz */
        if (mode) { led(LED_GREEN, ((now / 125u) & 1u) != 0u); }
//@END
    }
}
"""#
}
