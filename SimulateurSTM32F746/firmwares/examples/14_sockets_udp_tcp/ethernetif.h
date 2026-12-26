#ifndef ETHERNETIF_H
#define ETHERNETIF_H
#include "lwip/netif.h"
err_t ethernetif_init(struct netif *netif);
void ethernetif_check_link(struct netif *netif);   /* à appeler régulièrement : lit l'état du PHY */
#endif
