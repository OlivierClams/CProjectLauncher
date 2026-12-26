/* Écho sur USART6 — l'UART du connecteur Arduino de la STM32F746G-DISCO.
 *   D1 = PC6 = USART6_TX, D0 = PC7 = USART6_RX, fonction alternative AF8.
 * Le programme renvoie (écho) chaque caractère reçu. Dans le simulateur,
 * choisir le port « USART6 · D0/D1 » dans le moniteur série, puis taper.
 *
 * Accès direct aux registres (pas de HAL) : volontairement minimal et
 * autonome. Horloge laissée au reset (HSI 16 MHz) ; BRR réglé pour ~115200.
 * Se construit aussi avec le Makefile du projet (SystemInit vient alors de
 * common/system_stm32f7xx.c).
 */
#include <stdint.h>

#define REG(a) (*(volatile uint32_t *)(a))

/* RCC */
#define RCC_AHB1ENR REG(0x40023830)   /* GPIOx clock enable */
#define RCC_APB2ENR REG(0x40023844)   /* USART6 clock enable */
/* GPIOC */
#define GPIOC_MODER REG(0x40020800)
#define GPIOC_AFRL  REG(0x40020820)
/* USART6 */
#define USART6_CR1  REG(0x40011400)
#define USART6_BRR  REG(0x4001140C)
#define USART6_ISR  REG(0x4001141C)
#define USART6_RDR  REG(0x40011424)
#define USART6_TDR  REG(0x40011428)

#define CR1_UE (1u << 0)
#define CR1_RE (1u << 2)
#define CR1_TE (1u << 3)
#define ISR_RXNE (1u << 5)
#define ISR_TXE  (1u << 7)

static void uart_putc(char c) {
  while (!(USART6_ISR & ISR_TXE)) { }
  USART6_TDR = (uint8_t)c;
}

static void uart_puts(const char *s) {
  while (*s) uart_putc(*s++);
}

int main(void) {
  /* horloges GPIOC et USART6 */
  RCC_AHB1ENR |= (1u << 2);   /* GPIOCEN */
  RCC_APB2ENR |= (1u << 5);   /* USART6EN */

  /* PC6 (TX) et PC7 (RX) en fonction alternative AF8 */
  GPIOC_MODER = (GPIOC_MODER & ~((3u << 12) | (3u << 14))) | ((2u << 12) | (2u << 14));
  GPIOC_AFRL  = (GPIOC_AFRL  & ~((0xFu << 24) | (0xFu << 28))) | ((8u << 24) | (8u << 28));

  /* 115200 bauds @ 16 MHz (HSI) : BRR = 16000000 / 115200 ≈ 139 */
  USART6_BRR = 139;
  USART6_CR1 = CR1_UE | CR1_TE | CR1_RE;

  uart_puts("\r\nEcho USART6 pret - D1=TX (PC6), D0=RX (PC7), 115200 bauds.\r\n");
  uart_puts("Tapez du texte : chaque caractere est renvoye.\r\n");

  for (;;) {
    if (USART6_ISR & ISR_RXNE) {
      char c = (char)USART6_RDR;   /* la lecture de RDR efface RXNE */
      uart_putc(c);                /* écho */
    }
  }
}
