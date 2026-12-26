/* Exemple 14 : sockets UDP et TCP (FreeRTOS + lwIP) sur l'Ethernet de la STM32F746G-DISCO.
   - UDP, port 5000        : renvoie chaque datagramme à son expéditeur (écho)
   - Serveur TCP, port 5001 : commandes en texte, une par ligne : LED ON, LED OFF, ETAT, QUIT (2 clients au plus)
   - Client TCP            : un appui sur le bouton bleu ouvre une connexion vers le PC, port 6000, envoie
                             une ligne et affiche la réponse
   L'adresse vient du DHCP ; sans réponse après 5 s, on prend l'adresse fixe 192.168.0.10. */
#include "board.h"
#include "FreeRTOS.h"
#include "task.h"
#include "ethernetif.h"
#include "lwip/tcpip.h"
#include "lwip/dhcp.h"
#include "lwip/sockets.h"
#include <string.h>

static struct netif nif;
static volatile uint32_t nb_udp, nb_tcp;

/* FreeRTOS et HAL partagent SysTick */
extern void xPortSysTickHandler(void);
void SysTick_Handler(void) {
  HAL_IncTick();
  if (xTaskGetSchedulerState() != taskSCHEDULER_NOT_STARTED) xPortSysTickHandler();
}

/* ---------------------------------------------------------------- UDP : écho */
static void udp_task(void *arg) {
  static char buf[1472];
  struct sockaddr_in me = {0}, from;
  (void)arg;
  int s = socket(AF_INET, SOCK_DGRAM, 0);
  me.sin_family = AF_INET; me.sin_port = htons(5000); me.sin_addr.s_addr = INADDR_ANY;
  if (s < 0 || bind(s, (struct sockaddr *)&me, sizeof me) < 0) { printf("UDP : erreur %d\r\n", errno); vTaskDelete(NULL); }
  printf("UDP : echo sur le port 5000\r\n");
  for (;;) {
    socklen_t l = sizeof from;
    int n = recvfrom(s, buf, sizeof buf, 0, (struct sockaddr *)&from, &l);
    if (n < 0) continue;
    nb_udp++;
    printf("UDP : %d octets de %s:%u\r\n", n, inet_ntoa(from.sin_addr), ntohs(from.sin_port));
    sendto(s, buf, n, 0, (struct sockaddr *)&from, l);
  }
}

/* ---------------------------------------------------------------- TCP : serveur de commandes */
static int repondre(int s, const char *t) { return send(s, t, strlen(t), 0); }

static int commande(int s, const char *c) {
  char rep[96];
  if (!strcmp(c, "LED ON")) { HAL_GPIO_WritePin(LED1_PORT, LED1_PIN, GPIO_PIN_SET); repondre(s, "OK\r\n"); }
  else if (!strcmp(c, "LED OFF")) { HAL_GPIO_WritePin(LED1_PORT, LED1_PIN, GPIO_PIN_RESET); repondre(s, "OK\r\n"); }
  else if (!strcmp(c, "ETAT")) {
    snprintf(rep, sizeof rep, "led=%d t=%lu ms udp=%lu tcp=%lu\r\n", HAL_GPIO_ReadPin(LED1_PORT, LED1_PIN) == GPIO_PIN_SET, HAL_GetTick(), nb_udp, nb_tcp);
    repondre(s, rep);
  }
  else if (!strcmp(c, "QUIT")) { repondre(s, "Au revoir\r\n"); return 0; }
  else if (*c) repondre(s, "ERREUR : commandes LED ON, LED OFF, ETAT, QUIT\r\n");
  return 1;
}

static void client_task(void *arg) {
  int s = (int)(intptr_t)arg, n, len = 0, ouvert = 1;
  char rx[128], ligne[64];
  repondre(s, "STM32F746G-DISCO. Commandes : LED ON, LED OFF, ETAT, QUIT\r\n");
  while (ouvert && (n = recv(s, rx, sizeof rx, 0)) > 0) {      /* TCP est un flux : on reconstitue les lignes */
    for (int i = 0; i < n && ouvert; i++) {
      if (rx[i] == '\r' || rx[i] == '\n') { ligne[len] = 0; if (len) { nb_tcp++; ouvert = commande(s, ligne); } len = 0; }
      else if (len < (int)sizeof ligne - 1) ligne[len++] = rx[i];
    }
  }
  close(s);
  printf("TCP : client deconnecte\r\n");
  vTaskDelete(NULL);
}

static void tcp_server_task(void *arg) {
  struct sockaddr_in me = {0}, from;
  (void)arg;
  int s = socket(AF_INET, SOCK_STREAM, 0);
  me.sin_family = AF_INET; me.sin_port = htons(5001); me.sin_addr.s_addr = INADDR_ANY;
  if (s < 0 || bind(s, (struct sockaddr *)&me, sizeof me) < 0 || listen(s, 2) < 0) { printf("TCP : erreur %d\r\n", errno); vTaskDelete(NULL); }
  printf("TCP : serveur sur le port 5001\r\n");
  for (;;) {
    socklen_t l = sizeof from;
    int c = accept(s, (struct sockaddr *)&from, &l);
    if (c < 0) continue;
    printf("TCP : client %s:%u\r\n", inet_ntoa(from.sin_addr), ntohs(from.sin_port));
    if (xTaskCreate(client_task, "client", 768, (void *)(intptr_t)c, 3, NULL) != pdPASS) { repondre(c, "Serveur occupe\r\n"); close(c); }
  }
}

/* ---------------------------------------------------------------- TCP : client, sur appui du bouton bleu */
static void tcp_client_task(void *arg) {
  struct sockaddr_in pc = {0};
  char rep[128];
  uint32_t essai = 0;
  (void)arg;
  for (;;) {
    while (HAL_GPIO_ReadPin(BTN_PORT, BTN_PIN) == GPIO_PIN_RESET) vTaskDelay(20);
    int s = socket(AF_INET, SOCK_STREAM, 0);
    struct timeval to = { .tv_sec = 3 };
    setsockopt(s, SOL_SOCKET, SO_RCVTIMEO, &to, sizeof to);
    pc.sin_family = AF_INET; pc.sin_port = htons(6000); pc.sin_addr.s_addr = netif_ip4_gw(&nif)->addr;   /* le PC est la passerelle */
    printf("Client TCP : connexion a %s:6000\r\n", inet_ntoa(pc.sin_addr));
    if (connect(s, (struct sockaddr *)&pc, sizeof pc) < 0) printf("Client TCP : echec (%d), un serveur ecoute-t-il sur le port 6000 ?\r\n", errno);
    else {
      int n = snprintf(rep, sizeof rep, "Bonjour du STM32, appui n %lu\r\n", ++essai);
      send(s, rep, n, 0);
      n = recv(s, rep, sizeof rep - 1, 0);
      if (n > 0) { rep[n] = 0; printf("Client TCP : reponse : %s\r\n", rep); } else printf("Client TCP : pas de reponse\r\n");
    }
    close(s);
    while (HAL_GPIO_ReadPin(BTN_PORT, BTN_PIN) != GPIO_PIN_RESET) vTaskDelay(20);
    vTaskDelay(50);
  }
}

/* ---------------------------------------------------------------- démarrage du réseau */
static void net_task(void *arg) {
  ip4_addr_t ip, masque, gw;
  (void)arg;
  tcpip_init(NULL, NULL);
  ip4_addr_set_zero(&ip); ip4_addr_set_zero(&masque); ip4_addr_set_zero(&gw);
  LOCK_TCPIP_CORE();
  netif_add(&nif, &ip, &masque, &gw, NULL, ethernetif_init, tcpip_input);
  netif_set_default(&nif);
  netif_set_up(&nif);
  UNLOCK_TCPIP_CORE();
  printf("Attente du lien Ethernet...\r\n");
  while (!netif_is_link_up(&nif)) { ethernetif_check_link(&nif); vTaskDelay(100); }
  LOCK_TCPIP_CORE(); dhcp_start(&nif); UNLOCK_TCPIP_CORE();
  for (int i = 0; i < 50 && !dhcp_supplied_address(&nif); i++) vTaskDelay(100);
  if (!dhcp_supplied_address(&nif)) {
    IP4_ADDR(&ip, 192, 168, 0, 10); IP4_ADDR(&masque, 255, 255, 255, 0); IP4_ADDR(&gw, 192, 168, 0, 1);
    LOCK_TCPIP_CORE(); dhcp_stop(&nif); netif_set_addr(&nif, &ip, &masque, &gw); UNLOCK_TCPIP_CORE();
    printf("Pas de DHCP : adresse fixe\r\n");
  }
  printf("Adresse IP : %s\r\n", ip4addr_ntoa(netif_ip4_addr(&nif)));
  xTaskCreate(udp_task, "udp", 768, NULL, 3, NULL);
  xTaskCreate(tcp_server_task, "tcp", 768, NULL, 3, NULL);
  xTaskCreate(tcp_client_task, "client", 768, NULL, 2, NULL);
  for (;;) { ethernetif_check_link(&nif); vTaskDelay(250); }      /* suit le débranchement du câble */
}

void vApplicationStackOverflowHook(TaskHandle_t t, char *name) { (void)t; printf("Debordement de pile : %s\r\n", name); for (;;); }
void vApplicationMallocFailedHook(void) { printf("Memoire FreeRTOS insuffisante\r\n"); for (;;); }

int main(void) {
  Board_Init();
  SCB_DisableDCache();      /* le DMA Ethernet et le CPU partagent la SRAM : sans cache de données, pas d'incohérence */
  printf("\r\nExemple 14 : sockets UDP et TCP\r\n");
  xTaskCreate(net_task, "net", 768, NULL, 2, NULL);
  vTaskStartScheduler();
  for (;;) {}
}
