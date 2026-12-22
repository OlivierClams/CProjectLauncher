/* Commandes texte sur USART6 -> hacheur + moteur.
 *   PWM 20 kHz sur D10 (PA8 = TIM1_CH1, AF1), sens sur D7 (PI3).
 * Commande : P<valeur>  avec valeur de -100 à 100 (%).
 *   ex. "P50" = 50 % en marche avant, "P-30" = 30 % en marche arrière, "P0" = arrêt.
 * La carte renvoie le rapport cyclique et le sens appliqués.
 *
 * Remarque : sur cette carte, D0/D1 (USART6) et le codeur du TP (PC6/PC7 = TIM3)
 * partagent les mêmes broches ; cet exemple pilote donc le moteur en boucle
 * ouverte (pas de retour codeur) puisque l'UART occupe D0/D1.
 *
 * Dans le simulateur : ajouter le composant « Hacheur + moteur » câblé sur
 * D10 (PWM) et D7 (sens) — fait automatiquement au chargement de l'exemple —,
 * puis choisir le port « USART6 · D0/D1 » dans le moniteur.
 */
#include <stdint.h>

#define REG(a) (*(volatile uint32_t *)(a))
#define RCC_AHB1ENR REG(0x40023830)
#define RCC_APB2ENR REG(0x40023844)
#define GPIOA_MODER REG(0x40020000)
#define GPIOA_AFRH  REG(0x40020024)
#define GPIOC_MODER REG(0x40020800)
#define GPIOC_AFRL  REG(0x40020820)
#define GPIOI_MODER REG(0x40022000)
#define GPIOI_BSRR  REG(0x40022018)
#define TIM1_CR1    REG(0x40010000)
#define TIM1_CCMR1  REG(0x40010018)
#define TIM1_CCER   REG(0x40010020)
#define TIM1_PSC    REG(0x40010028)
#define TIM1_ARR    REG(0x4001002C)
#define TIM1_CCR1   REG(0x40010034)
#define TIM1_BDTR   REG(0x40010044)
#define USART6_CR1  REG(0x40011400)
#define USART6_BRR  REG(0x4001140C)
#define USART6_ISR  REG(0x4001141C)
#define USART6_RDR  REG(0x40011424)
#define USART6_TDR  REG(0x40011428)

#define DIR (1u << 3)                 /* PI3 */
#define ARR 10800u                    /* 216 MHz / 10800 = 20 kHz (ou HSI : fréquence proportionnelle) */
#define ISR_RXNE (1u << 5)
#define ISR_TXE  (1u << 7)

static void putc6(char c) { while (!(USART6_ISR & ISR_TXE)) { } USART6_TDR = (uint8_t)c; }
static void puts6(const char *s) { while (*s) putc6(*s++); }
static void put_uint(unsigned v) { char t[4]; int i = 0; if (!v) { putc6('0'); return; } while (v) { t[i++] = '0' + v % 10; v /= 10; } while (i) putc6(t[--i]); }

static void motor_init(void) {
  RCC_AHB1ENR |= (1u << 0) | (1u << 8);     /* GPIOA + GPIOI */
  RCC_APB2ENR |= (1u << 0);                 /* TIM1 */
  GPIOA_MODER = (GPIOA_MODER & ~(3u << 16)) | (2u << 16);     /* PA8 en fonction alternative */
  GPIOA_AFRH  = (GPIOA_AFRH & ~(0xFu << 0)) | (1u << 0);      /* PA8 = AF1 (TIM1_CH1) */
  GPIOI_MODER = (GPIOI_MODER & ~(3u << 6)) | (1u << 6);       /* PI3 en sortie (sens) */
  TIM1_PSC = 0; TIM1_ARR = ARR - 1; TIM1_CCR1 = 0;
  TIM1_CCMR1 = (6u << 4);                   /* OC1M = PWM mode 1 */
  TIM1_CCER = 1u;                           /* CC1E */
  TIM1_BDTR = (1u << 15);                   /* MOE (timer avancé) */
  TIM1_CR1 = 1u;                            /* CEN */
}

static void set_motor(int pct) {
  if (pct > 100) pct = 100; if (pct < -100) pct = -100;
  int a = pct < 0 ? -pct : pct;
  TIM1_CCR1 = (uint32_t)a * (ARR / 100);
  GPIOI_BSRR = (pct < 0) ? DIR : (DIR << 16);   /* sens */
  puts6("duty="); put_uint(a); puts6("% sens="); puts6(pct < 0 ? "AR" : "AV"); puts6("\r\n");
}

int main(void) {
  RCC_AHB1ENR |= (1u << 2);                 /* GPIOC (USART6) */
  RCC_APB2ENR |= (1u << 5);                 /* USART6 */
  GPIOC_MODER = (GPIOC_MODER & ~((3u << 12) | (3u << 14))) | ((2u << 12) | (2u << 14));
  GPIOC_AFRL  = (GPIOC_AFRL  & ~((0xFu << 24) | (0xFu << 28))) | ((8u << 24) | (8u << 28));
  USART6_BRR = 139;
  USART6_CR1 = 1u | (1u << 2) | (1u << 3);  /* UE | RE | TE */

  motor_init();
  puts6("\r\nMoteur par USART6. Commande : P<-100..100>  (ex. P50, P-30, P0)\r\n");

  char buf[16]; unsigned n = 0;
  for (;;) {
    if (USART6_ISR & ISR_RXNE) {
      char c = (char)USART6_RDR;
      if (c == '\r' || c == '\n') {
        buf[n] = 0;
        if (buf[0] == 'P' || buf[0] == 'p') {
          int i = 1, sign = 1, val = 0;
          if (buf[i] == '-') { sign = -1; i++; } else if (buf[i] == '+') i++;
          while (buf[i] >= '0' && buf[i] <= '9') { val = val * 10 + (buf[i] - '0'); i++; }
          set_motor(sign * val);
        } else if (buf[0]) {
          puts6("Commande : P<-100..100>\r\n");
        }
        n = 0;
      } else if (n < sizeof(buf) - 1) {
        buf[n++] = c;
      }
    }
  }
}
