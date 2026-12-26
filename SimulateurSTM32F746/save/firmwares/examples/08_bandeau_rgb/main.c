/* Exemple 8 : bandeau de 3 LED RGB à cathode commune, 9 voies PWM à 1 kHz.
     LED 1 : R = D5 (PI0, TIM5_CH4)   V = D6 (PH6, TIM12_CH1)  B = D9 (PA15, TIM2_CH1)
     LED 2 : R = D11 (PB15, TIM12_CH2) V = D8 (PI2, TIM8_CH4)  B = A3 (PF8, TIM13_CH1)
     LED 3 : R = A2 (PF9, TIM14_CH1)  V = A4 (PF7, TIM11_CH1)  B = A5 (PF6, TIM10_CH1)
   Arc-en-ciel décalé d'une LED à l'autre ; le bouton bleu passe en respiration blanche. */
#include "board.h"
#include <math.h>

typedef struct { TIM_TypeDef *tim; uint32_t ch; GPIO_TypeDef *port; uint16_t pin; uint8_t af; } Voie;
static const Voie V[9] = {
  {TIM5, TIM_CHANNEL_4, GPIOI, GPIO_PIN_0, GPIO_AF2_TIM5},  {TIM12, TIM_CHANNEL_1, GPIOH, GPIO_PIN_6, GPIO_AF9_TIM12}, {TIM2, TIM_CHANNEL_1, GPIOA, GPIO_PIN_15, GPIO_AF1_TIM2},
  {TIM12, TIM_CHANNEL_2, GPIOB, GPIO_PIN_15, GPIO_AF9_TIM12}, {TIM8, TIM_CHANNEL_4, GPIOI, GPIO_PIN_2, GPIO_AF3_TIM8}, {TIM13, TIM_CHANNEL_1, GPIOF, GPIO_PIN_8, GPIO_AF9_TIM13},
  {TIM14, TIM_CHANNEL_1, GPIOF, GPIO_PIN_9, GPIO_AF9_TIM14}, {TIM11, TIM_CHANNEL_1, GPIOF, GPIO_PIN_7, GPIO_AF3_TIM11}, {TIM10, TIM_CHANNEL_1, GPIOF, GPIO_PIN_6, GPIO_AF3_TIM10},
};
static TIM_HandleTypeDef h[9];

static void pwm_init(void) {
  __HAL_RCC_GPIOA_CLK_ENABLE(); __HAL_RCC_GPIOB_CLK_ENABLE(); __HAL_RCC_GPIOF_CLK_ENABLE();
  __HAL_RCC_GPIOH_CLK_ENABLE(); __HAL_RCC_GPIOI_CLK_ENABLE();
  __HAL_RCC_TIM2_CLK_ENABLE(); __HAL_RCC_TIM5_CLK_ENABLE(); __HAL_RCC_TIM8_CLK_ENABLE(); __HAL_RCC_TIM10_CLK_ENABLE();
  __HAL_RCC_TIM11_CLK_ENABLE(); __HAL_RCC_TIM12_CLK_ENABLE(); __HAL_RCC_TIM13_CLK_ENABLE(); __HAL_RCC_TIM14_CLK_ENABLE();
  for (int i = 0; i < 9; i++) {
    GPIO_InitTypeDef g = {0};
    g.Pin = V[i].pin; g.Mode = GPIO_MODE_AF_PP; g.Speed = GPIO_SPEED_FREQ_LOW; g.Alternate = V[i].af;
    HAL_GPIO_Init(V[i].port, &g);
    /* TIM8, TIM10, TIM11 sur APB2 (216 MHz), les autres sur APB1 (108 MHz) */
    int apb2 = V[i].tim == TIM8 || V[i].tim == TIM10 || V[i].tim == TIM11;
    h[i].Instance = V[i].tim;
    h[i].Init.Prescaler = (apb2 ? 216 : 108) - 1;   /* 1 MHz */
    h[i].Init.Period = 1000 - 1;                     /* 1 kHz, rapport cyclique en ‰ */
    h[i].Init.CounterMode = TIM_COUNTERMODE_UP;
    if (i == 0 || h[i].Instance != h[i - 1].Instance) HAL_TIM_PWM_Init(&h[i]);
    else h[i] = h[i - 1];
    TIM_OC_InitTypeDef oc = {0};
    oc.OCMode = TIM_OCMODE_PWM1; oc.OCPolarity = TIM_OCPOLARITY_HIGH;
    HAL_TIM_PWM_ConfigChannel(&h[i], &oc, V[i].ch);
    HAL_TIM_PWM_Start(&h[i], V[i].ch);
  }
}
static void set(int led, float r, float g, float b) {
  float c[3] = {r, g, b};
  for (int k = 0; k < 3; k++) {
    float x = c[k] < 0 ? 0 : c[k] > 1 ? 1 : c[k];
    __HAL_TIM_SET_COMPARE(&h[3 * led + k], V[3 * led + k].ch, (uint32_t)(x * x * 1000));   /* correction gamma ≈ 2 */
  }
}

int main(void) {
  Board_Init();
  pwm_init();
  printf("\r\nBandeau RGB : bouton bleu = changer d'effet\r\n");
  int mode = 0, last = 0;
  for (;;) {
    float t = HAL_GetTick() / 1000.0f;
    int b = HAL_GPIO_ReadPin(BTN_PORT, BTN_PIN);
    if (b && !last) { mode ^= 1; printf("effet : %s\r\n", mode ? "respiration blanche" : "arc-en-ciel"); }
    last = b;
    for (int i = 0; i < 3; i++) {
      if (mode) { float v = 0.5f - 0.5f * cosf(2 * 3.14159f * 0.5f * t); set(i, v, v, v); }
      else {
        float p = 2 * 3.14159f * (0.25f * t + i / 3.0f);
        set(i, 0.5f + 0.5f * cosf(p), 0.5f + 0.5f * cosf(p - 2.0944f), 0.5f + 0.5f * cosf(p + 2.0944f));
      }
    }
    HAL_Delay(20);
  }
}
