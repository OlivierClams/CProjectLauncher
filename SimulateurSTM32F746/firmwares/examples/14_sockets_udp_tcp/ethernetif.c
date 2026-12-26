/* Liaison lwIP <-> HAL Ethernet (STM32F746G-DISCO : RMII, PHY LAN8742A à l'adresse 0) */
#include "board.h"
#include "ethernetif.h"
#include "FreeRTOS.h"
#include "task.h"
#include "semphr.h"
#include "lwip/etharp.h"
#include "lwip/tcpip.h"
#include <string.h>

#define PHY_ADDR   0
#define PHY_SCSR   31
#define RX_BUF     1536
#define NB_RX_BUF  (ETH_RX_DESC_CNT + 4)

static ETH_HandleTypeDef heth;
static ETH_DMADescTypeDef rx_desc[ETH_RX_DESC_CNT] __attribute__((aligned(32))), tx_desc[ETH_TX_DESC_CNT] __attribute__((aligned(32)));
typedef struct { uint8_t data[RX_BUF]; uint16_t len; volatile uint8_t used; } rxbuf_t;
static rxbuf_t rx_buf[NB_RX_BUF] __attribute__((aligned(32)));
static uint8_t tx_buf[RX_BUF] __attribute__((aligned(32)));
static ETH_TxPacketConfigTypeDef tx_cfg;
static SemaphoreHandle_t rx_sem;

/* ---- appelées par la HAL */
void HAL_ETH_MspInit(ETH_HandleTypeDef *h) {
  GPIO_InitTypeDef g = {0};
  (void)h;
  __HAL_RCC_GPIOA_CLK_ENABLE(); __HAL_RCC_GPIOC_CLK_ENABLE(); __HAL_RCC_GPIOG_CLK_ENABLE();
  g.Mode = GPIO_MODE_AF_PP; g.Pull = GPIO_NOPULL; g.Speed = GPIO_SPEED_FREQ_VERY_HIGH; g.Alternate = GPIO_AF11_ETH;
  g.Pin = GPIO_PIN_1 | GPIO_PIN_2 | GPIO_PIN_7; HAL_GPIO_Init(GPIOA, &g);                    /* REF_CLK, MDIO, CRS_DV */
  g.Pin = GPIO_PIN_1 | GPIO_PIN_4 | GPIO_PIN_5; HAL_GPIO_Init(GPIOC, &g);                    /* MDC, RXD0, RXD1 */
  g.Pin = GPIO_PIN_2 | GPIO_PIN_11 | GPIO_PIN_13 | GPIO_PIN_14; HAL_GPIO_Init(GPIOG, &g);    /* RXER, TX_EN, TXD0, TXD1 */
  __HAL_RCC_ETH_CLK_ENABLE();
  HAL_NVIC_SetPriority(ETH_IRQn, 7, 0);     /* >= configLIBRARY_MAX_SYSCALL_INTERRUPT_PRIORITY */
  HAL_NVIC_EnableIRQ(ETH_IRQn);
}
void ETH_IRQHandler(void) { HAL_ETH_IRQHandler(&heth); }
static void rx_signal(void) { BaseType_t w = pdFALSE; xSemaphoreGiveFromISR(rx_sem, &w); portYIELD_FROM_ISR(w); }
void HAL_ETH_RxCpltCallback(ETH_HandleTypeDef *h) { (void)h; rx_signal(); }
void HAL_ETH_ErrorCallback(ETH_HandleTypeDef *h) { (void)h; rx_signal(); }      /* plus de descripteur libre : on vide la réception */

void HAL_ETH_RxAllocateCallback(uint8_t **buff) {
  *buff = NULL;
  for (int i = 0; i < NB_RX_BUF; i++) if (!rx_buf[i].used) { rx_buf[i].used = 1; *buff = rx_buf[i].data; return; }
}
void HAL_ETH_RxLinkCallback(void **start, void **end, uint8_t *buff, uint16_t len) {
  rxbuf_t *b = (rxbuf_t *)buff;      /* une trame tient toujours dans un seul tampon */
  b->len = len; *start = b; *end = b;
}

/* ---- réception */
static void rx_task(void *arg) {
  struct netif *netif = arg;
  void *p;
  for (;;) {
    xSemaphoreTake(rx_sem, pdMS_TO_TICKS(100));
    while (HAL_ETH_ReadData(&heth, &p) == HAL_OK) {
      rxbuf_t *b = p;
      struct pbuf *q = pbuf_alloc(PBUF_RAW, b->len, PBUF_POOL);
      if (q) { pbuf_take(q, b->data, b->len); if (netif->input(q, netif) != ERR_OK) pbuf_free(q); }
      b->used = 0;
    }
  }
}

/* ---- émission (toujours appelée avec le verrou de lwIP) */
static err_t low_level_output(struct netif *netif, struct pbuf *p) {
  ETH_BufferTypeDef b = {0};
  (void)netif;
  if (p->tot_len > sizeof tx_buf) return ERR_BUF;
  b.buffer = tx_buf; b.len = pbuf_copy_partial(p, tx_buf, p->tot_len, 0);
  tx_cfg.Length = b.len; tx_cfg.TxBuffer = &b;
  return HAL_ETH_Transmit(&heth, &tx_cfg, 20) == HAL_OK ? ERR_OK : ERR_IF;
}

/* ---- lien */
void ethernetif_check_link(struct netif *netif) {
  uint32_t bsr = 0, scsr = 0;
  ETH_MACConfigTypeDef mac;
  HAL_ETH_ReadPHYRegister(&heth, PHY_ADDR, PHY_BSR, &bsr);
  int up = (bsr & 0x0004) && (bsr & 0x0020);      /* lien établi et négociation terminée */
  if (up == !!netif_is_link_up(netif)) return;
  if (up) {
    HAL_ETH_ReadPHYRegister(&heth, PHY_ADDR, PHY_SCSR, &scsr);
    HAL_ETH_GetMACConfig(&heth, &mac);
    mac.Speed = (scsr & 0x08) ? ETH_SPEED_100M : ETH_SPEED_10M;
    mac.DuplexMode = (scsr & 0x10) ? ETH_FULLDUPLEX_MODE : ETH_HALFDUPLEX_MODE;
    HAL_ETH_SetMACConfig(&heth, &mac);
    HAL_ETH_Start_IT(&heth);
    printf("Lien Ethernet : %s Mbit/s\r\n", (scsr & 0x08) ? "100" : "10");
  } else {
    HAL_ETH_Stop_IT(&heth);
    printf("Lien Ethernet perdu\r\n");
  }
  LOCK_TCPIP_CORE();
  if (up) netif_set_link_up(netif); else netif_set_link_down(netif);
  UNLOCK_TCPIP_CORE();
}

err_t ethernetif_init(struct netif *netif) {
  static uint8_t mac[6] = { 0x00, 0x80, 0xE1, 0x00, 0x07, 0x46 };
  netif->name[0] = 's'; netif->name[1] = 't';
  netif->output = etharp_output; netif->linkoutput = low_level_output;
  netif->mtu = 1500; netif->hwaddr_len = 6; memcpy(netif->hwaddr, mac, 6);
  netif->flags = NETIF_FLAG_BROADCAST | NETIF_FLAG_ETHARP | NETIF_FLAG_ETHERNET;
  heth.Instance = ETH; heth.Init.MACAddr = mac; heth.Init.MediaInterface = HAL_ETH_RMII_MODE;
  heth.Init.TxDesc = tx_desc; heth.Init.RxDesc = rx_desc; heth.Init.RxBuffLen = RX_BUF;
  if (HAL_ETH_Init(&heth) != HAL_OK) { printf("HAL_ETH_Init : echec\r\n"); return ERR_IF; }
  tx_cfg.Attributes = ETH_TX_PACKETS_FEATURES_CSUM | ETH_TX_PACKETS_FEATURES_CRCPAD;
  tx_cfg.ChecksumCtrl = ETH_CHECKSUM_IPHDR_PAYLOAD_INSERT_PHDR_CALC;      /* sommes de contrôle par le matériel */
  tx_cfg.CRCPadCtrl = ETH_CRC_PAD_INSERT;
  rx_sem = xSemaphoreCreateBinary();
  HAL_ETH_WritePHYRegister(&heth, PHY_ADDR, PHY_BCR, 0x1200);             /* lance l'auto-négociation */
  xTaskCreate(rx_task, "eth_rx", 512, netif, 5, NULL);
  return ERR_OK;
}
