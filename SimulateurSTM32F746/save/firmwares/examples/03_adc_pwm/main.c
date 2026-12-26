/* Exemple 3 : potentiomètre sur A0 (PA0 = ADC3_IN0) et LED en PWM sur D9 (PA15 = TIM2_CH1).
   La luminosité de la LED suit la position du potentiomètre. */
#include "board.h"

ADC_HandleTypeDef hadc3;
TIM_HandleTypeDef htim2;

static void ADC3_Init(void) {
  __HAL_RCC_ADC3_CLK_ENABLE();
  __HAL_RCC_GPIOA_CLK_ENABLE();
  GPIO_InitTypeDef g = {0};
  g.Pin = GPIO_PIN_0; g.Mode = GPIO_MODE_ANALOG; g.Pull = GPIO_NOPULL;
  HAL_GPIO_Init(GPIOA, &g);
  hadc3.Instance = ADC3;
  hadc3.Init.ClockPrescaler = ADC_CLOCK_SYNC_PCLK_DIV4;
  hadc3.Init.Resolution = ADC_RESOLUTION_12B;
  hadc3.Init.ScanConvMode = DISABLE;
  hadc3.Init.ContinuousConvMode = DISABLE;
  hadc3.Init.ExternalTrigConvEdge = ADC_EXTERNALTRIGCONVEDGE_NONE;
  hadc3.Init.DataAlign = ADC_DATAALIGN_RIGHT;
  hadc3.Init.NbrOfConversion = 1;
  hadc3.Init.EOCSelection = ADC_EOC_SINGLE_CONV;
  HAL_ADC_Init(&hadc3);
  ADC_ChannelConfTypeDef c = {0};
  c.Channel = ADC_CHANNEL_0; c.Rank = ADC_REGULAR_RANK_1; c.SamplingTime = ADC_SAMPLETIME_56CYCLES;
  HAL_ADC_ConfigChannel(&hadc3, &c);
}

static void PWM_Init(void) {
  __HAL_RCC_TIM2_CLK_ENABLE();
  GPIO_InitTypeDef g = {0};
  g.Pin = GPIO_PIN_15; g.Mode = GPIO_MODE_AF_PP; g.Pull = GPIO_NOPULL; g.Speed = GPIO_SPEED_FREQ_LOW; g.Alternate = GPIO_AF1_TIM2;
  HAL_GPIO_Init(GPIOA, &g);
  htim2.Instance = TIM2;
  htim2.Init.Prescaler = 108 - 1;        /* 1 MHz */
  htim2.Init.Period = 1000 - 1;          /* PWM à 1 kHz */
  htim2.Init.CounterMode = TIM_COUNTERMODE_UP;
  HAL_TIM_PWM_Init(&htim2);
  TIM_OC_InitTypeDef oc = {0};
  oc.OCMode = TIM_OCMODE_PWM1; oc.Pulse = 0; oc.OCPolarity = TIM_OCPOLARITY_HIGH;
  HAL_TIM_PWM_ConfigChannel(&htim2, &oc, TIM_CHANNEL_1);
  HAL_TIM_PWM_Start(&htim2, TIM_CHANNEL_1);
}

int main(void) {
  Board_Init();
  ADC3_Init();
  PWM_Init();
  printf("Potentiometre (A0) -> LED PWM (D9)\r\n");
  for (;;) {
    HAL_ADC_Start(&hadc3);
    HAL_ADC_PollForConversion(&hadc3, 10);
    uint32_t v = HAL_ADC_GetValue(&hadc3);
    __HAL_TIM_SET_COMPARE(&htim2, TIM_CHANNEL_1, v * 1000 / 4095);
    printf("ADC = %4lu  (%.2f V)  rapport cyclique = %3lu %%\r\n", v, v * 3.3f / 4095, v * 100 / 4095);
    HAL_Delay(250);
  }
}
