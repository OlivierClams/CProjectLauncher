/* Commandes texte sur USART6 -> LED LD1 (PI1).
 * Reçoit des lignes terminées par Entrée et pilote la LED de la carte :
 *   ON      allume
 *   OFF     éteint
 *   TOGGLE  bascule
 * Toute autre entrée affiche l'aide. Port « USART6 · D0/D1 » dans le moniteur.
 */
#include <stdint.h>

#define REG(a) (*(volatile uint32_t *)(a))
#define RCC_AHB1ENR REG(0x40023830)
#define RCC_APB2ENR REG(0x40023844)
#define GPIOC_MODER REG(0x40020800)
#define GPIOC_AFRL  REG(0x40020820)
#define GPIOI_MODER REG(0x40022000)
#define GPIOI_ODR   REG(0x40022014)
#define GPIOI_BSRR  REG(0x40022018)   /* set : bits 0..15, reset : bits 16..31 */
#define USART6_CR1  REG(0x40011400)
#define USART6_BRR  REG(0x4001140C)
#define USART6_ISR  REG(0x4001141C)
#define USART6_RDR  REG(0x40011424)
#define USART6_TDR  REG(0x40011428)

#define LED (1u << 1)                 /* PI1 */
#define ISR_RXNE (1u << 5)
#define ISR_TXE  (1u << 7)

static void putc6(char c) { while (!(USART6_ISR & ISR_TXE)) { } USART6_TDR = (uint8_t)c; }
static void puts6(const char *s) { while (*s) putc6(*s++); }
static int streq(const char *a, const char *b) { while (*a && *b) { if (*a != *b) return 0; a++; b++; } return *a == *b; }

static void led_set(int on) { GPIOI_BSRR = on ? LED : (LED << 16); }

static void process(char *cmd) {
  if (streq(cmd, "ON")) { led_set(1); puts6("LED ON\r\n"); }
  else if (streq(cmd, "OFF")) { led_set(0); puts6("LED OFF\r\n"); }
  else if (streq(cmd, "TOGGLE")) { led_set(!(GPIOI_ODR & LED)); puts6((GPIOI_ODR & LED) ? "LED ON\r\n" : "LED OFF\r\n"); }
  else if (cmd[0]) puts6("Commandes : ON  OFF  TOGGLE\r\n");
}

int main(void) {
  RCC_AHB1ENR |= (1u << 2) | (1u << 8);     /* GPIOC + GPIOI */
  RCC_APB2ENR |= (1u << 5);                 /* USART6 */
  GPIOC_MODER = (GPIOC_MODER & ~((3u << 12) | (3u << 14))) | ((2u << 12) | (2u << 14));
  GPIOC_AFRL  = (GPIOC_AFRL  & ~((0xFu << 24) | (0xFu << 28))) | ((8u << 24) | (8u << 28));
  GPIOI_MODER = (GPIOI_MODER & ~(3u << 2)) | (1u << 2);   /* PI1 en sortie */

  USART6_BRR = 139;
  USART6_CR1 = 1u | (1u << 2) | (1u << 3);  /* UE | RE | TE */

  puts6("\r\nLED par USART6. Commandes : ON  OFF  TOGGLE\r\n");

  char buf[16]; unsigned n = 0;
  for (;;) {
    if (USART6_ISR & ISR_RXNE) {
      char c = (char)USART6_RDR;
      if (c == '\r' || c == '\n') {
        buf[n] = 0; process(buf); n = 0;
      } else if (n < sizeof(buf) - 1) {
        if (c >= 'a' && c <= 'z') c -= 32;   /* majuscules */
        buf[n++] = c;
      }
    }
  }
}
