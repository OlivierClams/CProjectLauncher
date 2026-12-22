/* Exemple 4 : écran LCD 480x272 (BSP ST) et dalle tactile FT5336.
   Dessine un fond, du texte, et un point à chaque contact. */
#include "board.h"
#include "stm32746g_discovery_lcd.h"
#include "stm32746g_discovery_ts.h"

int main(void) {
  Board_Init();
  BSP_LCD_Init();
  BSP_LCD_LayerDefaultInit(0, LCD_FB_START_ADDRESS);
  BSP_LCD_SelectLayer(0);
  BSP_LCD_DisplayOn();
  BSP_LCD_Clear(LCD_COLOR_WHITE);
  BSP_LCD_SetTextColor(LCD_COLOR_DARKBLUE);
  BSP_LCD_FillRect(0, 0, 480, 40);
  BSP_LCD_SetBackColor(LCD_COLOR_DARKBLUE);
  BSP_LCD_SetTextColor(LCD_COLOR_WHITE);
  BSP_LCD_SetFont(&Font20);
  BSP_LCD_DisplayStringAt(0, 10, (uint8_t *)"STM32F746G-DISCO", CENTER_MODE);
  BSP_LCD_SetBackColor(LCD_COLOR_WHITE);
  BSP_LCD_SetTextColor(LCD_COLOR_BLACK);
  BSP_LCD_SetFont(&Font16);
  BSP_LCD_DisplayStringAt(0, 60, (uint8_t *)"Touchez l'ecran", CENTER_MODE);
  BSP_LCD_SetTextColor(LCD_COLOR_RED);    BSP_LCD_FillCircle(80, 180, 30);
  BSP_LCD_SetTextColor(LCD_COLOR_GREEN);  BSP_LCD_FillRect(180, 150, 120, 60);
  BSP_LCD_SetTextColor(LCD_COLOR_ORANGE); BSP_LCD_DrawRect(330, 150, 100, 60);
  BSP_LCD_SetTextColor(LCD_COLOR_BLUE);   BSP_LCD_DrawLine(0, 250, 479, 230);

  if (BSP_TS_Init(480, 272) != TS_OK) printf("Erreur : dalle tactile non detectee\r\n");
  else printf("Dalle tactile FT5336 detectee\r\n");
  TS_StateTypeDef ts;
  char txt[40];
  int was = 0;
  for (;;) {
    BSP_TS_GetState(&ts);
    if (ts.touchDetected) {
      uint16_t x = ts.touchX[0], y = ts.touchY[0];
      BSP_LCD_SetTextColor(LCD_COLOR_MAGENTA);
      BSP_LCD_FillCircle(x, y, 4);
      snprintf(txt, sizeof txt, "x=%3u y=%3u", x, y);
      BSP_LCD_SetTextColor(LCD_COLOR_BLACK);
      BSP_LCD_DisplayStringAt(10, 100, (uint8_t *)txt, LEFT_MODE);
      if (!was) printf("contact en (%u, %u)\r\n", x, y);
    }
    was = ts.touchDetected;
    HAL_GPIO_WritePin(LED1_PORT, LED1_PIN, was ? GPIO_PIN_SET : GPIO_PIN_RESET);
    HAL_Delay(20);
  }
}
