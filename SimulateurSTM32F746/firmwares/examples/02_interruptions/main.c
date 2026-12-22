/* Exemple 2 : interruptions.
   - bouton bleu (PI11) sur EXTI15_10 : compte les appuis
   - TIM6 à 10 Hz : fait clignoter LD1
   - réception USART1 par interruption : renvoie (écho) chaque caractère tapé */
#include "board.h"

TIM_HandleTypeDef htim6;
static volatile uint32_t appuis, ticks;
static uint8_t rx;

void EXTI15_10_IRQHandler(void) { HAL_GPIO_EXTI_IRQHandler(BTN_PIN); }
void TIM6_DAC_IRQHandler(void) { HAL_TIM_IRQHandler(&htim6); }
void USART1_IRQHandler(void) { HAL_UART_IRQHandler(&huart1); }

void HAL_GPIO_EXTI_Callback(uint16_t pin) { if (pin == BTN_PIN) appuis++; }
void HAL_TIM_PeriodElapsedCallback(TIM_HandleTypeDef *h) {
  if (h->Instance == TIM6) { ticks++; HAL_GPIO_TogglePin(LED1_PORT, LED1_PIN); }
}
void HAL_UART_RxCpltCallback(UART_HandleTypeDef *h) {
  uint8_t c = rx;
  if (c == '\r') HAL_UART_Transmit(h, (uint8_t *)"\r\n", 2, 10);
  else HAL_UART_Transmit(h, &c, 1, 10);
  HAL_UART_Receive_IT(h, &rx, 1);
}

int main(void) {
  Board_Init();
  /* bouton : interruption sur front montant */
  GPIO_InitTypeDef g = {0};
  g.Pin = BTN_PIN; g.Mode = GPIO_MODE_IT_RISING; g.Pull = GPIO_NOPULL;
  HAL_GPIO_Init(BTN_PORT, &g);
  HAL_NVIC_SetPriority(EXTI15_10_IRQn, 5, 0);
  HAL_NVIC_EnableIRQ(EXTI15_10_IRQn);
  /* TIM6 : 108 MHz / 10800 = 10 kHz, période 1000 -> 10 Hz */
  __HAL_RCC_TIM6_CLK_ENABLE();
  htim6.Instance = TIM6;
  htim6.Init.Prescaler = 10800 - 1;
  htim6.Init.Period = 1000 - 1;
  htim6.Init.CounterMode = TIM_COUNTERMODE_UP;
  HAL_TIM_Base_Init(&htim6);
  HAL_NVIC_SetPriority(TIM6_DAC_IRQn, 6, 0);
  HAL_NVIC_EnableIRQ(TIM6_DAC_IRQn);
  HAL_TIM_Base_Start_IT(&htim6);
  /* réception série */
  HAL_NVIC_SetPriority(USART1_IRQn, 7, 0);
  HAL_NVIC_EnableIRQ(USART1_IRQn);
  HAL_UART_Receive_IT(&huart1, &rx, 1);

  printf("Interruptions : appuyez sur le bouton bleu, tapez du texte.\r\n");
  uint32_t vus = 0, t = HAL_GetTick();
  for (;;) {
    if (appuis != vus) { vus = appuis; printf("[EXTI] appui n. %lu (TIM6 : %lu ticks)\r\n", vus, ticks); }
    if (HAL_GetTick() - t >= 1000) { t += 1000; printf("[%lu s] ticks TIM6 = %lu\r\n", HAL_GetTick() / 1000, ticks); }
    __WFI();
  }
}
