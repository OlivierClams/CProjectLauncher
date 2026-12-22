/* Exemple 7 : hacheur (pont en H) et moteur à courant continu.
   - PWM 20 kHz sur D10 (PA8 = TIM1_CH1), sens de rotation sur D7 (PI3)
   - codeur incrémental 48 impulsions/tour sur D1/D0 (PC6/PC7 = TIM3_CH1/CH2, mode codeur x4)
   - consigne au potentiomètre sur A0 : milieu = arrêt, en haut = pleine vitesse avant, en bas = arrière
   Affiche toutes les 50 ms :  alpha:<rapport cyclique signé>  vitesse:<tr/min> */
#include "board.h"

ADC_HandleTypeDef hadc3;
TIM_HandleTypeDef htim1, htim3;
#define PPR 48

static void pwm_init(void) {
  __HAL_RCC_TIM1_CLK_ENABLE(); __HAL_RCC_GPIOA_CLK_ENABLE(); __HAL_RCC_GPIOI_CLK_ENABLE();
  GPIO_InitTypeDef g = {0};
  g.Pin = GPIO_PIN_8; g.Mode = GPIO_MODE_AF_PP; g.Speed = GPIO_SPEED_FREQ_HIGH; g.Alternate = GPIO_AF1_TIM1;
  HAL_GPIO_Init(GPIOA, &g);
  g.Pin = GPIO_PIN_3; g.Mode = GPIO_MODE_OUTPUT_PP; g.Alternate = 0;      /* sens */
  HAL_GPIO_Init(GPIOI, &g);
  htim1.Instance = TIM1;                       /* horloge TIM1 = 216 MHz */
  htim1.Init.Prescaler = 0;
  htim1.Init.Period = 10800 - 1;               /* 20 kHz */
  htim1.Init.CounterMode = TIM_COUNTERMODE_UP;
  HAL_TIM_PWM_Init(&htim1);
  TIM_OC_InitTypeDef oc = {0};
  oc.OCMode = TIM_OCMODE_PWM1; oc.Pulse = 0; oc.OCPolarity = TIM_OCPOLARITY_HIGH;
  HAL_TIM_PWM_ConfigChannel(&htim1, &oc, TIM_CHANNEL_1);
  HAL_TIM_PWM_Start(&htim1, TIM_CHANNEL_1);   /* active aussi MOE (timer avancé) */
}

static void encoder_init(void) {
  __HAL_RCC_TIM3_CLK_ENABLE(); __HAL_RCC_GPIOC_CLK_ENABLE();
  GPIO_InitTypeDef g = {0};
  g.Pin = GPIO_PIN_6 | GPIO_PIN_7; g.Mode = GPIO_MODE_AF_PP; g.Pull = GPIO_PULLUP; g.Alternate = GPIO_AF2_TIM3;
  HAL_GPIO_Init(GPIOC, &g);
  htim3.Instance = TIM3;
  htim3.Init.Prescaler = 0;
  htim3.Init.Period = 0xFFFF;
  htim3.Init.CounterMode = TIM_COUNTERMODE_UP;
  TIM_Encoder_InitTypeDef e = {0};
  e.EncoderMode = TIM_ENCODERMODE_TI12;        /* x4 : 192 points par tour */
  e.IC1Polarity = TIM_ICPOLARITY_RISING; e.IC1Selection = TIM_ICSELECTION_DIRECTTI; e.IC1Filter = 4;
  e.IC2Polarity = TIM_ICPOLARITY_RISING; e.IC2Selection = TIM_ICSELECTION_DIRECTTI; e.IC2Filter = 4;
  HAL_TIM_Encoder_Init(&htim3, &e);
  HAL_TIM_Encoder_Start(&htim3, TIM_CHANNEL_ALL);
}

static void adc_init(void) {
  __HAL_RCC_ADC3_CLK_ENABLE();
  GPIO_InitTypeDef g = {0};
  g.Pin = GPIO_PIN_0; g.Mode = GPIO_MODE_ANALOG;
  HAL_GPIO_Init(GPIOA, &g);
  hadc3.Instance = ADC3;
  hadc3.Init.ClockPrescaler = ADC_CLOCK_SYNC_PCLK_DIV4;
  hadc3.Init.Resolution = ADC_RESOLUTION_12B;
  hadc3.Init.DataAlign = ADC_DATAALIGN_RIGHT;
  hadc3.Init.NbrOfConversion = 1;
  hadc3.Init.EOCSelection = ADC_EOC_SINGLE_CONV;
  HAL_ADC_Init(&hadc3);
  ADC_ChannelConfTypeDef c = {0};
  c.Channel = ADC_CHANNEL_0; c.Rank = ADC_REGULAR_RANK_1; c.SamplingTime = ADC_SAMPLETIME_56CYCLES;
  HAL_ADC_ConfigChannel(&hadc3, &c);
}

int main(void) {
  Board_Init();
  pwm_init(); encoder_init(); adc_init();
  printf("\r\nHacheur + moteur : potentiometre A0 = consigne, codeur sur TIM3\r\n");
  uint16_t last = __HAL_TIM_GET_COUNTER(&htim3);
  uint32_t t = HAL_GetTick();
  for (;;) {
    HAL_ADC_Start(&hadc3); HAL_ADC_PollForConversion(&hadc3, 10);
    float alpha = ((int)HAL_ADC_GetValue(&hadc3) - 2048) / 2048.0f;   /* -1 .. +1 */
    if (alpha > -0.03f && alpha < 0.03f) alpha = 0;              /* zone morte */
    HAL_GPIO_WritePin(GPIOI, GPIO_PIN_3, alpha < 0 ? GPIO_PIN_SET : GPIO_PIN_RESET);
    float m = alpha < 0 ? -alpha : alpha; if (m > 1) m = 1;
    __HAL_TIM_SET_COMPARE(&htim1, TIM_CHANNEL_1, (uint32_t)(m * 10800));
    if (HAL_GetTick() - t >= 50) {
      t += 50;
      uint16_t now = __HAL_TIM_GET_COUNTER(&htim3);
      int16_t d = (int16_t)(now - last); last = now;             /* gère le débordement 16 bits */
      float rpm = d / (4.0f * PPR) / 0.05f * 60.0f;
      printf("alpha:%.2f vitesse:%.0f\r\n", alpha, rpm);
      HAL_GPIO_TogglePin(LED1_PORT, LED1_PIN);
    }
  }
}
