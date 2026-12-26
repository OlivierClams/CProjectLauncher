/* Moteur full-duplex sur USART6.
 *   Réception : commande P<-100..100> (ex. P50, P-30, P0) -> rapport cyclique
 *               et sens du hacheur (PWM 20 kHz sur D10 = PA8/TIM1_CH1, sens sur
 *               D7 = PI3).
 *   Émission  : toutes les 500 ms, la carte renvoie son état sur USART6 :
 *               duty appliqué, sens, et tension de la génératrice tachymétrique
 *               lue sur A1 (PF10 = ADC3_IN8) — un vrai retour de vitesse.
 *
 * D0/D1 (USART6) occupant les broches du codeur (TIM3), on utilise la tachy
 * analogique (A1) comme retour, ce qui ne crée aucun conflit.
 *
 * Dans le simulateur : le composant « Hacheur + moteur » est ajouté
 * automatiquement ; choisir le port « USART6 · D0/D1 » dans le moniteur.
 * Base de temps horloge laissée au reset (HSI) ; SysTick réglé pour ~1 ms.
 */
#include <stdint.h>

#define REG(a) (*(volatile uint32_t *)(a))
#define RCC_AHB1ENR REG(0x40023830)
#define RCC_APB2ENR REG(0x40023844)
#define GPIOA_MODER REG(0x40020000)
#define GPIOA_AFRH  REG(0x40020024)
#define GPIOC_MODER REG(0x40020800)
#define GPIOC_AFRL  REG(0x40020820)
#define GPIOF_MODER REG(0x40021400)
#define GPIOI_MODER REG(0x40022000)
#define GPIOI_BSRR  REG(0x40022018)
#define TIM1_CR1    REG(0x40010000)
#define TIM1_CCMR1  REG(0x40010018)
#define TIM1_CCER   REG(0x40010020)
#define TIM1_PSC    REG(0x40010028)
#define TIM1_ARR    REG(0x4001002C)
#define TIM1_CCR1   REG(0x40010034)
#define TIM1_BDTR   REG(0x40010044)
#define ADC3_SR     REG(0x40012200)
#define ADC3_CR2    REG(0x40012208)
#define ADC3_SQR3   REG(0x40012234)
#define ADC3_DR     REG(0x4001224C)
#define USART6_CR1  REG(0x40011400)
#define USART6_BRR  REG(0x4001140C)
#define USART6_ISR  REG(0x4001141C)
#define USART6_RDR  REG(0x40011424)
#define USART6_TDR  REG(0x40011428)
#define STK_CTRL    REG(0xE000E010)
#define STK_LOAD    REG(0xE000E014)
#define STK_VAL     REG(0xE000E018)

#define DIR (1u << 3)                 /* PI3 */
#define ARR 10800u
#define ISR_RXNE (1u << 5)
#define ISR_TXE  (1u << 7)

static void putc6(char c) { while (!(USART6_ISR & ISR_TXE)) { } USART6_TDR = (uint8_t)c; }
static void puts6(const char *s) { while (*s) putc6(*s++); }
static void put_uint(unsigned v) { char t[6]; int i = 0; if (!v) { putc6('0'); return; } while (v) { t[i++] = '0' + v % 10; v /= 10; } while (i) putc6(t[--i]); }
static void put_cv(unsigned cv) { put_uint(cv / 100); putc6('.'); putc6('0' + (cv / 10) % 10); putc6('0' + cv % 10); }

/* --- base de temps SysTick (1 ms) --- */
static volatile uint32_t ms = 0;
void SysTick_Handler(void) { ms++; }

static int cur_pct = 0;

static void set_motor(int pct) {
  if (pct > 100) pct = 100;
  if (pct < -100) pct = -100;
  cur_pct = pct;
  unsigned a = pct < 0 ? -pct : pct;
  TIM1_CCR1 = a * (ARR / 100);
  GPIOI_BSRR = (pct < 0) ? DIR : (DIR << 16);
}

static unsigned adc_read(void) {
  ADC3_CR2 = 1u | (1u << 30);          /* ADON + SWSTART : lance une conversion */
  while (!(ADC3_SR & 2)) { }           /* attend EOC */
  return ADC3_DR & 0xFFF;              /* 12 bits */
}

static void send_state(void) {
  unsigned cv = adc_read() * 330u / 4095u;   /* centièmes de volt (0..330) */
  puts6("etat: duty=");
  put_uint(cur_pct < 0 ? -cur_pct : cur_pct);
  puts6("% sens=");
  puts6(cur_pct < 0 ? "AR" : "AV");
  puts6(" tachy=");
  put_cv(cv);
  puts6("V\r\n");
}

int main(void) {
  /* horloges */
  RCC_AHB1ENR |= (1u << 0) | (1u << 2) | (1u << 5) | (1u << 8);  /* GPIOA, C, F, I */
  RCC_APB2ENR |= (1u << 0) | (1u << 5) | (1u << 10);            /* TIM1, USART6, ADC3 */

  /* USART6 sur PC6/PC7 (AF8) */
  GPIOC_MODER = (GPIOC_MODER & ~((3u << 12) | (3u << 14))) | ((2u << 12) | (2u << 14));
  GPIOC_AFRL  = (GPIOC_AFRL  & ~((0xFu << 24) | (0xFu << 28))) | ((8u << 24) | (8u << 28));
  USART6_BRR = 139;
  USART6_CR1 = 1u | (1u << 2) | (1u << 3);

  /* PWM TIM1_CH1 sur PA8 (AF1), sens sur PI3 */
  GPIOA_MODER = (GPIOA_MODER & ~(3u << 16)) | (2u << 16);
  GPIOA_AFRH  = (GPIOA_AFRH & ~(0xFu << 0)) | (1u << 0);
  GPIOI_MODER = (GPIOI_MODER & ~(3u << 6)) | (1u << 6);
  TIM1_PSC = 0; TIM1_ARR = ARR - 1; TIM1_CCR1 = 0;
  TIM1_CCMR1 = (6u << 4); TIM1_CCER = 1u; TIM1_BDTR = (1u << 15); TIM1_CR1 = 1u;

  /* ADC3 voie 8 (A1 = PF10) en mode analogique */
  GPIOF_MODER |= (3u << 20);           /* PF10 analogique */
  ADC3_SQR3 = 8u;                      /* 1re conversion = voie 8 */
  ADC3_CR2 = 1u;                       /* ADON */

  /* SysTick ~1 ms (HSI 16 MHz) */
  STK_LOAD = 16000u - 1u; STK_VAL = 0; STK_CTRL = 7u;   /* ENABLE | TICKINT | CLKSOURCE */

  puts6("\r\nMoteur full-duplex USART6. Commande P<-100..100> ; etat toutes les 500 ms.\r\n");

  char buf[16]; unsigned n = 0; uint32_t last = 0;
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
          puts6("ok\r\n");
        } else if (buf[0]) {
          puts6("Commande : P<-100..100>\r\n");
        }
        n = 0;
      } else if (n < sizeof(buf) - 1) {
        buf[n++] = c;
      }
    }
    if (ms - last >= 500u) { last = ms; send_state(); }
  }
}
