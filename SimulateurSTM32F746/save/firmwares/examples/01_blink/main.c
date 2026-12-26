/* Exemple 1 : LED LD1 qui clignote, printf sur le port série (USART1, 115200 bauds)
   et lecture du bouton bleu (PI11). */
#include "board.h"

int main(void) {
  Board_Init();
  printf("\r\nSTM32F746G-DISCO : SYSCLK = %lu MHz\r\n", HAL_RCC_GetSysClockFreq() / 1000000);
  uint32_t n = 0, t_led = HAL_GetTick();
  int last = 0;
  for (;;) {
    if (HAL_GetTick() - t_led >= 500) {
      t_led += 500;
      HAL_GPIO_TogglePin(LED1_PORT, LED1_PIN);
      printf("t = %6.1f s  LED %s  (n = %lu)\r\n", HAL_GetTick() / 1000.0f,
             HAL_GPIO_ReadPin(LED1_PORT, LED1_PIN) ? "allumee" : "eteinte", n++);
    }
    int b = HAL_GPIO_ReadPin(BTN_PORT, BTN_PIN);
    if (b != last) { last = b; printf("Bouton bleu %s\r\n", b ? "appuye" : "relache"); }
  }
}
