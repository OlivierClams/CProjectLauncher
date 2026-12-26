#ifndef LWIPOPTS_H
#define LWIPOPTS_H
#define NO_SYS                     0
#define LWIP_SOCKET                1
#define LWIP_NETCONN               1
#define LWIP_TCPIP_CORE_LOCKING    1
#define LWIP_SO_RCVTIMEO           1
#define SO_REUSE                   1
#define LWIP_DHCP                  1
#define LWIP_DHCP_DOES_ACD_CHECK    0      /* pas de recherche de conflit : adresse immédiate */
#define LWIP_DNS                   1
#define LWIP_ICMP                  1
#define LWIP_RAW                   0
#define LWIP_IPV6                  0
#define MEM_ALIGNMENT              4
#define MEM_SIZE                   (16 * 1024)
#define MEMP_NUM_NETCONN           10
#define MEMP_NUM_SYS_TIMEOUT       12
#define PBUF_POOL_SIZE             16
#define TCP_MSS                    1460
#define TCP_WND                    (4 * TCP_MSS)
#define TCP_SND_BUF                (4 * TCP_MSS)
#define TCP_LISTEN_BACKLOG         1
#define TCPIP_THREAD_STACKSIZE     1024
#define TCPIP_THREAD_PRIO          4
#define TCPIP_MBOX_SIZE            16
#define DEFAULT_UDP_RECVMBOX_SIZE  8
#define DEFAULT_TCP_RECVMBOX_SIZE  8
#define DEFAULT_ACCEPTMBOX_SIZE    4
#define DEFAULT_THREAD_STACKSIZE   512
/* Sommes de contrôle calculées et vérifiées par le contrôleur Ethernet */
#define CHECKSUM_GEN_IP            0
#define CHECKSUM_GEN_UDP           0
#define CHECKSUM_GEN_TCP           0
#define CHECKSUM_GEN_ICMP          0
#define CHECKSUM_CHECK_IP          0
#define CHECKSUM_CHECK_UDP         0
#define CHECKSUM_CHECK_TCP         0
#define CHECKSUM_CHECK_ICMP        0
#endif
