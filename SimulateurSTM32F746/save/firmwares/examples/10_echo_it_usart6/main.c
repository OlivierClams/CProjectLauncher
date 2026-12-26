/* Écho sur USART6 PAR INTERRUPTION (D1=TX PC6, D0=RX PC7, AF8).
 * On active RXNEIE et l'interruption USART6 dans le NVIC ; le traitement
 * (lecture + renvoi) se fait dans USART6_IRQHandler. Le programme principal
 * dort (WFI). Dans le simulateur, choisir le port « USART6 · D0/D1 ».
 */
#include <stdint.h>

#define REG(a) (*(volatile uint32_t *)(a))
#define RCC_AHB1ENR REG(0x40023830)
#define RCC_APB2ENR REG(0x40023844)
#define GPIOC_MODER REG(0x40020800)
#define GPIOC_AFRL  REG(0x40020820)
#define USART6_CR1  REG(0x40011400)
#define USART6_BRR  REG(0x4001140C)
#define USART6_ISR  REG(0x4001141C)
#define USART6_RDR  REG(0x40011424)
#define USART6_TDR  REG(0x40011428)
#define NVIC_ISER2  REG(0xE000E108)   /* IRQ 64..95 */
#define USART6_IRQn 71

#define CR1_UE (1u << 0)
#define CR1_RE (1u << 2)
#define CR1_TE (1u << 3)
#define CR1_RXNEIE (1u << 5)
#define ISR_RXNE (1u << 5)
#define ISR_TXE  (1u << 7)

static void putc6(char c) { while (!(USART6_ISR & ISR_TXE)) { } USART6_TDR = (uint8_t)c; }
static void puts6(const char *s) { while (*s) putc6(*s++); }

/* Interruption de réception : relit l'octet et le renvoie (écho). */
void USART6_IRQHandler(void) {
  if (USART6_ISR & ISR_RXNE) {
    char c = (char)USART6_RDR;   /* la lecture de RDR efface RXNE */
    putc6(c);
  }
}

int main(void) {
  RCC_AHB1ENR |= (1u << 2);     /* GPIOC */
  RCC_APB2ENR |= (1u << 5);     /* USART6 */
  GPIOC_MODER = (GPIOC_MODER & ~((3u << 12) | (3u << 14))) | ((2u << 12) | (2u << 14));
  GPIOC_AFRL  = (GPIOC_AFRL  & ~((0xFu << 24) | (0xFu << 28))) | ((8u << 24) | (8u << 28));

  USART6_BRR = 139;             /* ~115200 @ 16 MHz */
  USART6_CR1 = CR1_UE | CR1_TE | CR1_RE | CR1_RXNEIE;
  NVIC_ISER2 = (1u << (USART6_IRQn - 64));   /* autorise l'IT USART6 dans le NVIC */

  puts6("\r\nEcho USART6 par interruption pret. Tapez : l'IT renvoie chaque octet.\r\n");
  for (;;) { __asm__ volatile ("wfi"); }     /* le travail se fait dans l'IT */
}
