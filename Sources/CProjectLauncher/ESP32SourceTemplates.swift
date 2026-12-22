// Généré à partir des modèles C de l'onglet ESP32 · PlatformIO (src/*.c).
// Lignes //@EXPR : voir CMSISDriverTemplates.render. Toutes les combinaisons
// (LED simple ou WS2812, Wi-Fi, Bluetooth LE) compilent avec ESP-IDF 6.1
// (plateforme PlatformIO espressif32@8.0.0) pour ESP32, S3, C3 et C6.
enum ESP32SourceTemplates {
    static let mainC = #"""
/*
 * {{PROJECT}} — {{BOARD_NAME}} ({{CHIP_NAME}}), ESP-IDF sous PlatformIO.
 * Généré par CProjectLauncher (onglet ESP32 · PlatformIO).
 *
 * Au démarrage :
 *   - la LED clignote (led.c){{FEATURES_NOTE}}
 *   - la console série (115200 bauds, « Monitor » de PlatformIO) affiche
 *     chaque seconde le temps écoulé, l'état de la LED et la mémoire libre.
 *
 * app_main() s'exécute dans une tâche FreeRTOS : elle peut boucler et
 * attendre (vTaskDelay) sans bloquer le reste du système.
 */
#include <inttypes.h>
#include <stdio.h>

#include "esp_chip_info.h"
#include "sdkconfig.h"
#include "esp_flash.h"
#include "esp_log.h"
#include "esp_system.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
//@WIFI|BLE
#include "nvs_flash.h"
//@END

#include "led.h"
//@WIFI
#include "wifi_app.h"
//@BLE
#include "ble_app.h"
//@END

static void print_banner(void) {
    esp_chip_info_t chip;
    esp_chip_info(&chip);
    uint32_t flash_size = 0;
    esp_flash_get_size(NULL, &flash_size);
    printf("\n{{PROJECT}} - %s rev %d.%d, %d coeur(s), flash %" PRIu32 " Mo, ESP-IDF %s\n",
           CONFIG_IDF_TARGET, chip.revision / 100, chip.revision % 100, chip.cores,
           flash_size / (1024 * 1024), esp_get_idf_version());
}
//@WIFI|BLE

/* Mémoire non volatile : le Wi-Fi et le Bluetooth y rangent leur calibration
   et leurs appairages. Effacée si son format a changé. */
static void nvs_init(void) {
    esp_err_t err = nvs_flash_init();
    if (err == ESP_ERR_NVS_NO_FREE_PAGES || err == ESP_ERR_NVS_NEW_VERSION_FOUND) {
        ESP_ERROR_CHECK(nvs_flash_erase());
        err = nvs_flash_init();
    }
    ESP_ERROR_CHECK(err);
}
//@END

void app_main(void) {
    print_banner();
    led_init();
//@WIFI|BLE
    nvs_init();
//@WIFI
    wifi_app_start();
//@BLE
    ble_app_start();
//@END

    uint32_t seconds = 0;
    for (;;) {
        vTaskDelay(pdMS_TO_TICKS(1000));
        seconds++;
//@WIFI
        char ip[16];
        bool online = wifi_app_get_ip(ip, sizeof(ip));
        printf("[%5" PRIu32 " s] LED %s, mémoire libre %" PRIu32 " octets, Wi-Fi %s%s\n",
               seconds, led_mode_name(led_get_mode()), esp_get_free_heap_size(),
               online ? "http://" : "non connecté", online ? ip : "");
//@!WIFI
        printf("[%5" PRIu32 " s] LED %s, mémoire libre %" PRIu32 " octets\n",
               seconds, led_mode_name(led_get_mode()), esp_get_free_heap_size());
//@BLE
        ble_app_notify_uptime(seconds);
//@END
    }
}
"""#

    static let ledH = #"""
/*
 * led.h — LED de la carte {{BOARD_NAME}} ({{PROJECT}}).
 * Généré par CProjectLauncher (onglet ESP32 · PlatformIO).
 */
#pragma once

#include <stdbool.h>

typedef enum {
    LED_MODE_OFF = 0,
    LED_MODE_ON = 1,
    LED_MODE_BLINK = 2,
} led_mode_t;

/* Configure la LED et démarre la tâche de clignotement. */
void led_init(void);

/* Utilisables depuis n'importe quelle tâche (protégées par un mutex). */
void led_set_mode(led_mode_t mode);
led_mode_t led_get_mode(void);

/* Texte du mode, pour la console et la page web : « éteinte »… */
const char *led_mode_name(led_mode_t mode);
"""#

    static let ledC = #"""
/*
 * led.c — LED de la carte {{BOARD_NAME}} ({{PROJECT}}).
 * Généré par CProjectLauncher (onglet ESP32 · PlatformIO).
 *
//@STRIP
 * LED RGB adressable (WS2812) sur GPIO {{LED_GPIO}}, pilotée par le
 * périphérique RMT : 24 bits par mise à jour (vert, rouge, bleu).
//@!STRIP
 * LED simple sur GPIO {{LED_GPIO}} (allumée au niveau haut ; mets
 * LED_ACTIVE_LOW à 1 si ta carte l'allume au niveau bas).
//@END
 * Une tâche fait clignoter la LED à 1 Hz en mode LED_MODE_BLINK.
 */
#include "led.h"

#include "esp_check.h"
#include "esp_log.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"
#include "freertos/task.h"
//@STRIP
#include "driver/rmt_tx.h"
//@!STRIP
#include "driver/gpio.h"
//@END

#define LED_GPIO            {{LED_GPIO}}
#define LED_BLINK_PERIOD_MS 500
//@STRIP
#define LED_COLOR_R         0x00    /* couleur « allumée », 0 à 255 : */
#define LED_COLOR_G         0x30    /* vert discret (la LED éblouit vite) */
#define LED_COLOR_B         0x00
#define RMT_RESOLUTION_HZ   10000000u   /* 10 MHz : 1 tick = 0,1 µs */
//@!STRIP
#define LED_ACTIVE_LOW      0
//@END

static const char *TAG = "led";

static SemaphoreHandle_t s_lock;
static led_mode_t s_mode = LED_MODE_BLINK;
static bool s_blink_state;
//@STRIP

/* WS2812 : bit 0 = 0,3 µs haut + 0,9 µs bas, bit 1 = 0,9 µs + 0,3 µs,
   puis au moins 50 µs au niveau bas pour valider la couleur. */
static const rmt_symbol_word_t ws2812_zero = {
    .level0 = 1, .duration0 = 3, .level1 = 0, .duration1 = 9,
};
static const rmt_symbol_word_t ws2812_one = {
    .level0 = 1, .duration0 = 9, .level1 = 0, .duration1 = 3,
};
static const rmt_symbol_word_t ws2812_reset = {
    .level0 = 0, .duration0 = 250, .level1 = 0, .duration1 = 250,
};

static rmt_channel_handle_t s_channel;
static rmt_encoder_handle_t s_encoder;

/* Encodeur RMT : 8 symboles par octet, puis le symbole de fin. */
static size_t ws2812_encode(const void *data, size_t data_size, size_t symbols_written,
                            size_t symbols_free, rmt_symbol_word_t *symbols, bool *done, void *arg) {
    (void)arg;
    if (symbols_free < 8) {
        return 0;
    }
    size_t index = symbols_written / 8;
    const uint8_t *bytes = data;
    if (index < data_size) {
        for (int bit = 7; bit >= 0; bit--) {
            symbols[7 - bit] = (bytes[index] >> bit) & 1 ? ws2812_one : ws2812_zero;
        }
        return 8;
    }
    symbols[0] = ws2812_reset;
    *done = true;
    return 1;
}

static bool s_rmt_ok = true;

static void led_write(bool on) {
    static uint8_t grb[3];
    if (!s_rmt_ok) {
        return;
    }
    grb[0] = on ? LED_COLOR_G : 0;
    grb[1] = on ? LED_COLOR_R : 0;
    grb[2] = on ? LED_COLOR_B : 0;
    const rmt_transmit_config_t config = { .loop_count = 0 };
    esp_err_t err = rmt_transmit(s_channel, s_encoder, grb, sizeof(grb), &config);
    if (err == ESP_OK) {
        /* 3 octets = 0,1 ms : 50 ms de marge. Délai borné pour que la tâche
           LED (et le verrou qu'elle tient) ne reste jamais bloquée. */
        err = rmt_tx_wait_all_done(s_channel, pdMS_TO_TICKS(50));
    }
    if (err != ESP_OK) {
        s_rmt_ok = false;
        ESP_LOGE(TAG, "envoi WS2812 impossible (%s) : LED désactivée", esp_err_to_name(err));
    }
}

static void led_hw_init(void) {
    const rmt_tx_channel_config_t channel_config = {
        .clk_src = RMT_CLK_SRC_DEFAULT,
        .gpio_num = LED_GPIO,
        .mem_block_symbols = 64,
        .resolution_hz = RMT_RESOLUTION_HZ,
        .trans_queue_depth = 1,
    };
    ESP_ERROR_CHECK(rmt_new_tx_channel(&channel_config, &s_channel));
    const rmt_simple_encoder_config_t encoder_config = { .callback = ws2812_encode };
    ESP_ERROR_CHECK(rmt_new_simple_encoder(&encoder_config, &s_encoder));
    ESP_ERROR_CHECK(rmt_enable(s_channel));
    ESP_LOGI(TAG, "LED RGB WS2812 sur GPIO %d", LED_GPIO);
}
//@!STRIP

static void led_write(bool on) {
    gpio_set_level(LED_GPIO, on != LED_ACTIVE_LOW);
}

static void led_hw_init(void) {
    const gpio_config_t config = {
        .pin_bit_mask = 1ULL << LED_GPIO,
        .mode = GPIO_MODE_OUTPUT,
    };
    ESP_ERROR_CHECK(gpio_config(&config));
    ESP_LOGI(TAG, "LED sur GPIO %d", LED_GPIO);
}
//@END

static void led_apply(void) {
    led_write(s_mode == LED_MODE_ON || (s_mode == LED_MODE_BLINK && s_blink_state));
}

static void led_task(void *arg) {
    (void)arg;
    for (;;) {
        vTaskDelay(pdMS_TO_TICKS(LED_BLINK_PERIOD_MS));
        xSemaphoreTake(s_lock, portMAX_DELAY);
        s_blink_state = !s_blink_state;
        if (s_mode == LED_MODE_BLINK) {
            led_apply();
        }
        xSemaphoreGive(s_lock);
    }
}

void led_init(void) {
    s_lock = xSemaphoreCreateMutex();
    led_hw_init();
    led_apply();
    xTaskCreate(led_task, "led", 3072, NULL, 3, NULL);
}

void led_set_mode(led_mode_t mode) {
    xSemaphoreTake(s_lock, portMAX_DELAY);
    s_mode = mode;
    led_apply();
    xSemaphoreGive(s_lock);
    ESP_LOGI(TAG, "LED %s", led_mode_name(mode));
}

led_mode_t led_get_mode(void) {
    return s_mode;
}

const char *led_mode_name(led_mode_t mode) {
    switch (mode) {
    case LED_MODE_OFF:   return "éteinte";
    case LED_MODE_ON:    return "allumée";
    case LED_MODE_BLINK: return "clignote";
    }
    return "?";
}
"""#

    static let wifiAppH = #"""
/*
 * wifi_app.h — connexion Wi-Fi et page web de {{PROJECT}}.
 * Généré par CProjectLauncher (onglet ESP32 · PlatformIO).
 */
#pragma once

#include <stdbool.h>

/* Se connecte au réseau de wifi_config.h (reconnexion automatique), puis
   démarre le serveur web sur le port 80. Rend la main tout de suite. */
void wifi_app_start(void);

/* true quand l'ESP32 a une adresse IP ; ip reçoit « 192.168.1.42 ». */
bool wifi_app_get_ip(char *ip, unsigned size);
"""#

    static let wifiAppC = #"""
/*
 * wifi_app.c — connexion Wi-Fi (station) et page web de {{PROJECT}}.
 * Généré par CProjectLauncher (onglet ESP32 · PlatformIO).
 *
 * Une fois connecté, ouvre http://<adresse IP affichée dans la console>/ :
 * la page montre l'état de la carte et commande la LED.
 */
#include "wifi_app.h"

#include <stdio.h>
#include <string.h>

#include "esp_event.h"
#include "esp_http_server.h"
#include "esp_log.h"
#include "esp_netif.h"
#include "esp_system.h"
#include "esp_timer.h"
#include "esp_wifi.h"

#include "led.h"
#include "wifi_config.h"

static const char *TAG = "wifi";

static esp_netif_t *s_netif;
static httpd_handle_t s_server;
static volatile bool s_connected;
static unsigned s_retry_delay_s = 1;

/* ------------------------------------------------------------------------ */
/* Page web                                                                  */
/* ------------------------------------------------------------------------ */
static esp_err_t page_get(httpd_req_t *req) {
    char ip[16] = "?";
    wifi_app_get_ip(ip, sizeof(ip));
    unsigned long uptime_s = (unsigned long)(esp_timer_get_time() / 1000000);

    char html[1400];
    snprintf(html, sizeof(html),
             "<!doctype html><html lang=\"fr\"><head><meta charset=\"utf-8\">"
             "<meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">"
             "<title>{{PROJECT}}</title><style>"
             "body{font-family:-apple-system,sans-serif;max-width:28em;margin:2em auto;padding:0 1em}"
             "a.b{display:inline-block;margin:.3em;padding:.7em 1.2em;border-radius:.5em;"
             "background:#2563eb;color:#fff;text-decoration:none}"
             "td{padding:.2em .8em .2em 0}</style></head><body>"
             "<h1>{{PROJECT}}</h1>"
             "<table><tr><td>Carte</td><td>{{BOARD_NAME}}</td></tr>"
             "<tr><td>Adresse IP</td><td>%s</td></tr>"
             "<tr><td>En marche depuis</td><td>%lu s</td></tr>"
             "<tr><td>Mémoire libre</td><td>%lu octets</td></tr>"
             "<tr><td>LED</td><td><b>%s</b></td></tr></table>"
             "<p><a class=\"b\" href=\"/led?mode=on\">Allumer</a>"
             "<a class=\"b\" href=\"/led?mode=off\">Éteindre</a>"
             "<a class=\"b\" href=\"/led?mode=blink\">Clignoter</a></p>"
             "</body></html>",
             ip, uptime_s, (unsigned long)esp_get_free_heap_size(), led_mode_name(led_get_mode()));
    httpd_resp_set_type(req, "text/html; charset=utf-8");
    return httpd_resp_sendstr(req, html);
}

/* /led?mode=on|off|blink, puis retour à la page */
static esp_err_t led_get(httpd_req_t *req) {
    char query[32], mode[8];
    if (httpd_req_get_url_query_str(req, query, sizeof(query)) == ESP_OK &&
        httpd_query_key_value(query, "mode", mode, sizeof(mode)) == ESP_OK) {
        if (strcmp(mode, "on") == 0) {
            led_set_mode(LED_MODE_ON);
        } else if (strcmp(mode, "off") == 0) {
            led_set_mode(LED_MODE_OFF);
        } else if (strcmp(mode, "blink") == 0) {
            led_set_mode(LED_MODE_BLINK);
        }
    }
    httpd_resp_set_status(req, "303 See Other");
    httpd_resp_set_hdr(req, "Location", "/");
    return httpd_resp_send(req, NULL, 0);
}

static void web_server_start(void) {
    if (s_server != NULL) {
        return;
    }
    httpd_config_t config = HTTPD_DEFAULT_CONFIG();
    config.stack_size = 6144;           /* la page est construite sur la pile */
    if (httpd_start(&s_server, &config) != ESP_OK) {
        ESP_LOGE(TAG, "serveur web : démarrage impossible");
        return;
    }
    const httpd_uri_t page = { .uri = "/", .method = HTTP_GET, .handler = page_get };
    const httpd_uri_t led = { .uri = "/led", .method = HTTP_GET, .handler = led_get };
    httpd_register_uri_handler(s_server, &page);
    httpd_register_uri_handler(s_server, &led);
}

/* ------------------------------------------------------------------------ */
/* Connexion                                                                 */
/* ------------------------------------------------------------------------ */
static void reconnect_cb(void *arg) {
    (void)arg;
    esp_wifi_connect();
}

static void on_wifi_event(void *arg, esp_event_base_t base, int32_t id, void *data) {
    (void)arg;
    (void)base;
    static esp_timer_handle_t retry_timer;
    if (id == WIFI_EVENT_STA_START) {
        ESP_LOGI(TAG, "connexion à « %s »…", WIFI_SSID);
        esp_wifi_connect();
    } else if (id == WIFI_EVENT_STA_DISCONNECTED) {
        const wifi_event_sta_disconnected_t *event = data;
        s_connected = false;
        ESP_LOGW(TAG, "déconnecté (raison %d), nouvel essai dans %u s", event->reason, s_retry_delay_s);
        if (retry_timer == NULL) {
            const esp_timer_create_args_t args = { .callback = reconnect_cb, .name = "wifi_retry" };
            esp_timer_create(&args, &retry_timer);
        }
        esp_timer_start_once(retry_timer, (uint64_t)s_retry_delay_s * 1000000u);
        if (s_retry_delay_s < 30) {
            s_retry_delay_s *= 2;       /* 1, 2, 4… jusqu'à 32 s */
        }
    }
}

static void on_ip_event(void *arg, esp_event_base_t base, int32_t id, void *data) {
    (void)arg;
    (void)base;
    (void)id;
    const ip_event_got_ip_t *event = data;
    s_connected = true;
    s_retry_delay_s = 1;
    ESP_LOGI(TAG, "connecté : page web sur http://" IPSTR "/", IP2STR(&event->ip_info.ip));
    web_server_start();
}

void wifi_app_start(void) {
    ESP_ERROR_CHECK(esp_netif_init());
    ESP_ERROR_CHECK(esp_event_loop_create_default());
    s_netif = esp_netif_create_default_wifi_sta();
    esp_netif_set_hostname(s_netif, "{{HOSTNAME}}");

    const wifi_init_config_t init = WIFI_INIT_CONFIG_DEFAULT();
    ESP_ERROR_CHECK(esp_wifi_init(&init));
    ESP_ERROR_CHECK(esp_event_handler_register(WIFI_EVENT, ESP_EVENT_ANY_ID, on_wifi_event, NULL));
    ESP_ERROR_CHECK(esp_event_handler_register(IP_EVENT, IP_EVENT_STA_GOT_IP, on_ip_event, NULL));

    wifi_config_t config = { 0 };
    strlcpy((char *)config.sta.ssid, WIFI_SSID, sizeof(config.sta.ssid));
    strlcpy((char *)config.sta.password, WIFI_PASSWORD, sizeof(config.sta.password));
    config.sta.threshold.authmode = strlen(WIFI_PASSWORD) ? WIFI_AUTH_WPA2_PSK : WIFI_AUTH_OPEN;
    config.sta.sae_pwe_h2e = WPA3_SAE_PWE_BOTH;     /* accepte aussi les réseaux WPA3 */
    ESP_ERROR_CHECK(esp_wifi_set_mode(WIFI_MODE_STA));
    ESP_ERROR_CHECK(esp_wifi_set_config(WIFI_IF_STA, &config));
    ESP_ERROR_CHECK(esp_wifi_start());
}

bool wifi_app_get_ip(char *ip, unsigned size) {
    esp_netif_ip_info_t info;
    if (!s_connected || s_netif == NULL || esp_netif_get_ip_info(s_netif, &info) != ESP_OK) {
        return false;
    }
    snprintf(ip, size, IPSTR, IP2STR(&info.ip));
    return true;
}
"""#

    static let wifiConfigH = #"""
/*
 * wifi_config.h — réseau Wi-Fi de {{PROJECT}}.
 * Généré par CProjectLauncher (onglet ESP32 · PlatformIO).
 *
 * Mot de passe en clair : ne publie pas ce fichier (il est dans .gitignore ;
 * wifi_config.example.h sert de modèle).
 * Seuls les réseaux 2,4 GHz sont accessibles (ces puces n'ont pas de 5 GHz).
 */
#pragma once

#define WIFI_SSID     "{{WIFI_SSID}}"
#define WIFI_PASSWORD "{{WIFI_PASSWORD}}"
"""#

    static let bleAppH = #"""
/*
 * ble_app.h — périphérique Bluetooth LE de {{PROJECT}} (pile NimBLE).
 * Généré par CProjectLauncher (onglet ESP32 · PlatformIO).
 */
#pragma once

#include <stdint.h>

/* Démarre la pile NimBLE et l'annonce sous le nom « {{BLE_NAME}} ». */
void ble_app_start(void);

/* Met à jour la caractéristique « temps de fonctionnement » et la notifie
   au téléphone connecté s'il s'y est abonné. */
void ble_app_notify_uptime(uint32_t seconds);
"""#

    static let bleAppC = #"""
/*
 * ble_app.c — périphérique Bluetooth LE de {{PROJECT}} (pile NimBLE).
 * Généré par CProjectLauncher (onglet ESP32 · PlatformIO).
 *
 * Nom annoncé : « {{BLE_NAME}} ». Un service, deux caractéristiques :
 *
 *   Service      6e400001-0000-4c3a-9f1a-c9b5d1e2a301
 *   LED          6e400002-…  lecture / écriture, 1 octet :
 *                0 = éteinte, 1 = allumée, 2 = clignote
 *   Fonctionnement 6e400003-…  lecture / notification, uint32 petit-boutiste :
 *                secondes depuis le démarrage, notifiée chaque seconde
 *
 * Pour essayer : application « nRF Connect » ou « LightBlue » sur téléphone
 * (ou Mac), connexion à « {{BLE_NAME}} », écriture de 00, 01 ou 02 dans la
 * caractéristique LED.
 */
#include "ble_app.h"

#include <string.h>

#include "esp_log.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "host/ble_hs.h"
#include "host/util/util.h"
#include "nimble/nimble_port.h"
#include "nimble/nimble_port_freertos.h"
#include "services/gap/ble_svc_gap.h"
#include "services/gatt/ble_svc_gatt.h"

#include "led.h"

#define BLE_NAME "{{BLE_NAME}}"

static const char *TAG = "ble";

void ble_store_config_init(void);       /* fourni par NimBLE */

/* UUID 128 bits, écrits à l'envers (petit-boutiste) comme le veut NimBLE */
#define APP_UUID(n) BLE_UUID128_INIT(0x01, 0xa3, 0xe2, 0xd1, 0xb5, 0xc9, 0x1a, 0x9f, \
                                     0x3a, 0x4c, 0x00, 0x00, (n), 0x00, 0x40, 0x6e)
static const ble_uuid128_t s_service_uuid = APP_UUID(0x01);
static const ble_uuid128_t s_led_uuid = APP_UUID(0x02);
static const ble_uuid128_t s_uptime_uuid = APP_UUID(0x03);

static uint16_t s_uptime_handle;
static uint32_t s_uptime;
static uint8_t s_own_addr_type;

static int led_access(uint16_t conn, uint16_t attr, struct ble_gatt_access_ctxt *ctxt, void *arg) {
    (void)conn;
    (void)attr;
    (void)arg;
    if (ctxt->op == BLE_GATT_ACCESS_OP_READ_CHR) {
        uint8_t mode = (uint8_t)led_get_mode();
        return os_mbuf_append(ctxt->om, &mode, 1) == 0 ? 0 : BLE_ATT_ERR_INSUFFICIENT_RES;
    }
    if (ctxt->op == BLE_GATT_ACCESS_OP_WRITE_CHR) {
        uint8_t mode;
        if (OS_MBUF_PKTLEN(ctxt->om) != 1 || ble_hs_mbuf_to_flat(ctxt->om, &mode, 1, NULL) != 0) {
            return BLE_ATT_ERR_INVALID_ATTR_VALUE_LEN;
        }
        if (mode > LED_MODE_BLINK) {
            return BLE_ATT_ERR_VALUE_NOT_ALLOWED;
        }
        led_set_mode((led_mode_t)mode);
        return 0;
    }
    return BLE_ATT_ERR_UNLIKELY;
}

static int uptime_access(uint16_t conn, uint16_t attr, struct ble_gatt_access_ctxt *ctxt, void *arg) {
    (void)conn;
    (void)attr;
    (void)arg;
    if (ctxt->op == BLE_GATT_ACCESS_OP_READ_CHR) {
        return os_mbuf_append(ctxt->om, &s_uptime, sizeof(s_uptime)) == 0 ? 0 : BLE_ATT_ERR_INSUFFICIENT_RES;
    }
    return BLE_ATT_ERR_UNLIKELY;
}

static const struct ble_gatt_svc_def s_services[] = {
    {
        .type = BLE_GATT_SVC_TYPE_PRIMARY,
        .uuid = &s_service_uuid.u,
        .characteristics = (struct ble_gatt_chr_def[]) {
            {
                .uuid = &s_led_uuid.u,
                .access_cb = led_access,
                .flags = BLE_GATT_CHR_F_READ | BLE_GATT_CHR_F_WRITE,
            },
            {
                .uuid = &s_uptime_uuid.u,
                .access_cb = uptime_access,
                .flags = BLE_GATT_CHR_F_READ | BLE_GATT_CHR_F_NOTIFY,
                .val_handle = &s_uptime_handle,
            },
            { 0 },
        },
    },
    { 0 },
};

static void advertise(void);

static int gap_event(struct ble_gap_event *event, void *arg) {
    (void)arg;
    switch (event->type) {
    case BLE_GAP_EVENT_CONNECT:
        ESP_LOGI(TAG, "connexion %s", event->connect.status == 0 ? "établie" : "échouée");
        if (event->connect.status != 0) {
            advertise();
        }
        break;
    case BLE_GAP_EVENT_DISCONNECT:
        ESP_LOGI(TAG, "déconnecté (raison %d)", event->disconnect.reason);
        advertise();
        break;
    case BLE_GAP_EVENT_ADV_COMPLETE:
        advertise();
        break;
    case BLE_GAP_EVENT_SUBSCRIBE:
        if (event->subscribe.attr_handle == s_uptime_handle) {
            ESP_LOGI(TAG, "notifications %s", event->subscribe.cur_notify ? "activées" : "désactivées");
        }
        break;
    default:
        break;
    }
    return 0;
}

static void advertise(void) {
    struct ble_hs_adv_fields fields = { 0 };
    fields.flags = BLE_HS_ADV_F_DISC_GEN | BLE_HS_ADV_F_BREDR_UNSUP;
    fields.name = (const uint8_t *)BLE_NAME;
    fields.name_len = strlen(BLE_NAME);
    fields.name_is_complete = 1;
    int rc = ble_gap_adv_set_fields(&fields);
    if (rc != 0) {
        ESP_LOGE(TAG, "données d'annonce refusées (%d)", rc);
        return;
    }

    struct ble_hs_adv_fields response = { 0 };
    response.uuids128 = &s_service_uuid;
    response.num_uuids128 = 1;
    response.uuids128_is_complete = 1;
    ble_gap_adv_rsp_set_fields(&response);

    struct ble_gap_adv_params params = { 0 };
    params.conn_mode = BLE_GAP_CONN_MODE_UND;
    params.disc_mode = BLE_GAP_DISC_MODE_GEN;
    rc = ble_gap_adv_start(s_own_addr_type, NULL, BLE_HS_FOREVER, &params, gap_event, NULL);
    if (rc != 0 && rc != BLE_HS_EALREADY) {
        ESP_LOGE(TAG, "annonce impossible (%d)", rc);
    }
}

static void on_sync(void) {
    ble_hs_util_ensure_addr(0);
    ble_hs_id_infer_auto(0, &s_own_addr_type);
    ESP_LOGI(TAG, "annonce sous le nom « %s »", BLE_NAME);
    advertise();
}

static void on_reset(int reason) {
    ESP_LOGW(TAG, "pile NimBLE réinitialisée (raison %d)", reason);
}

static void host_task(void *param) {
    (void)param;
    nimble_port_run();                  /* ne revient qu'à l'arrêt de la pile */
    nimble_port_freertos_deinit();
}

void ble_app_start(void) {
    ESP_ERROR_CHECK(nimble_port_init());
    ble_hs_cfg.sync_cb = on_sync;
    ble_hs_cfg.reset_cb = on_reset;
    ble_hs_cfg.store_status_cb = ble_store_util_status_rr;

    ble_svc_gap_init();
    ble_svc_gatt_init();
    ESP_ERROR_CHECK(ble_gatts_count_cfg(s_services));
    ESP_ERROR_CHECK(ble_gatts_add_svcs(s_services));
    ESP_ERROR_CHECK(ble_svc_gap_device_name_set(BLE_NAME));
    ble_store_config_init();

    nimble_port_freertos_init(host_task);
}

void ble_app_notify_uptime(uint32_t seconds) {
    s_uptime = seconds;
    if (s_uptime_handle != 0) {
        ble_gatts_chr_updated(s_uptime_handle);     /* notifie les abonnés */
    }
}
"""#
}
