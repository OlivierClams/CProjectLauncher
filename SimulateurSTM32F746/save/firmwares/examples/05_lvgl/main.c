/* Exemple 5 : LVGL 8.3 + FreeRTOS sur l'écran tactile (démo « widgets »).
   - base de temps HAL sur TIM6 (SysTick est utilisé par FreeRTOS)
   - écran RGB565 dans la SDRAM, tampon LVGL partiel en SRAM, copie par DMA2D
   - lecture du tactile FT5336 par le BSP */
#include "board.h"
#include "stm32746g_discovery_lcd.h"
#include "stm32746g_discovery_ts.h"
#include "FreeRTOS.h"
#include "task.h"
#include "lvgl.h"
#include "demos/widgets/lv_demo_widgets.h"

#define FB ((uint16_t *)0xC0000000)
static TIM_HandleTypeDef htim6;
static DMA2D_HandleTypeDef hdma2d;
static lv_disp_drv_t disp_drv;
static lv_color_t buf1[480 * 40];

/* ---- base de temps HAL sur TIM6 (comme STM32CubeMX avec FreeRTOS) */
HAL_StatusTypeDef HAL_InitTick(uint32_t prio) {
  __HAL_RCC_TIM6_CLK_ENABLE();
  uint32_t clk = 2 * HAL_RCC_GetPCLK1Freq();
  htim6.Instance = TIM6;
  htim6.Init.Period = 1000000 / 1000 - 1;
  htim6.Init.Prescaler = clk / 1000000 - 1;
  htim6.Init.CounterMode = TIM_COUNTERMODE_UP;
  if (HAL_TIM_Base_Init(&htim6) != HAL_OK) return HAL_ERROR;
  HAL_NVIC_SetPriority(TIM6_DAC_IRQn, prio, 0);
  HAL_NVIC_EnableIRQ(TIM6_DAC_IRQn);
  uwTickPrio = prio;
  return HAL_TIM_Base_Start_IT(&htim6);
}
void TIM6_DAC_IRQHandler(void) { HAL_TIM_IRQHandler(&htim6); }
void HAL_TIM_PeriodElapsedCallback(TIM_HandleTypeDef *h) { if (h->Instance == TIM6) HAL_IncTick(); }

/* ---- affichage */
static void dma2d_done(DMA2D_HandleTypeDef *h) { (void)h; lv_disp_flush_ready(&disp_drv); }
void DMA2D_IRQHandler(void) { HAL_DMA2D_IRQHandler(&hdma2d); }
static void flush_cb(lv_disp_drv_t *drv, const lv_area_t *a, lv_color_t *px) {
  int32_t w = a->x2 - a->x1 + 1, h = a->y2 - a->y1 + 1;
  SCB_CleanDCache_by_Addr((uint32_t *)px, w * h * 2);
  hdma2d.Init.OutputOffset = 480 - w;
  HAL_DMA2D_Init(&hdma2d);
  HAL_DMA2D_ConfigLayer(&hdma2d, 1);
  HAL_DMA2D_Start_IT(&hdma2d, (uint32_t)px, (uint32_t)&FB[a->y1 * 480 + a->x1], w, h);
}
static void touch_cb(lv_indev_drv_t *drv, lv_indev_data_t *data) {
  (void)drv;
  static TS_StateTypeDef ts;
  BSP_TS_GetState(&ts);
  if (ts.touchDetected) { data->point.x = ts.touchX[0]; data->point.y = ts.touchY[0]; data->state = LV_INDEV_STATE_PRESSED; }
  else data->state = LV_INDEV_STATE_RELEASED;
}

static void lcd_init(void) {
  BSP_LCD_Init();
  BSP_LCD_LayerRgb565Init(0, (uint32_t)FB);
  BSP_LCD_SelectLayer(0);
  BSP_LCD_DisplayOn();
  BSP_LCD_Clear(LCD_COLOR_BLACK);
  __HAL_RCC_DMA2D_CLK_ENABLE();
  hdma2d.Instance = DMA2D;
  hdma2d.Init.Mode = DMA2D_M2M;
  hdma2d.Init.ColorMode = DMA2D_OUTPUT_RGB565;
  hdma2d.LayerCfg[1].InputColorMode = DMA2D_INPUT_RGB565;
  hdma2d.LayerCfg[1].AlphaMode = DMA2D_NO_MODIF_ALPHA;
  hdma2d.LayerCfg[1].InputAlpha = 0xFF;
  hdma2d.XferCpltCallback = dma2d_done;
  HAL_NVIC_SetPriority(DMA2D_IRQn, 6, 0);
  HAL_NVIC_EnableIRQ(DMA2D_IRQn);
  BSP_TS_Init(480, 272);
}

static void gui_task(void *arg) {
  (void)arg;
  lv_init();
  static lv_disp_draw_buf_t db;
  lv_disp_draw_buf_init(&db, buf1, NULL, 480 * 40);
  lv_disp_drv_init(&disp_drv);
  disp_drv.hor_res = 480; disp_drv.ver_res = 272;
  disp_drv.flush_cb = flush_cb; disp_drv.draw_buf = &db;
  lv_disp_drv_register(&disp_drv);
  static lv_indev_drv_t indev;
  lv_indev_drv_init(&indev);
  indev.type = LV_INDEV_TYPE_POINTER; indev.read_cb = touch_cb;
  lv_indev_drv_register(&indev);
  lv_demo_widgets();
  printf("LVGL demarre\r\n");
  for (;;) { lv_timer_handler(); vTaskDelay(5); }
}

static void blink_task(void *arg) {
  (void)arg;
  for (;;) { HAL_GPIO_TogglePin(LED1_PORT, LED1_PIN); vTaskDelay(500); }
}

void vApplicationStackOverflowHook(TaskHandle_t t, char *name) { (void)t; printf("Debordement de pile : %s\r\n", name); for (;;); }
void vApplicationMallocFailedHook(void) { printf("malloc FreeRTOS en echec\r\n"); for (;;); }

int main(void) {
  Board_Init();
  printf("\r\nLVGL %d.%d + FreeRTOS %s\r\n", LVGL_VERSION_MAJOR, LVGL_VERSION_MINOR, tskKERNEL_VERSION_NUMBER);
  lcd_init();
  xTaskCreate(gui_task, "gui", 2048, NULL, 3, NULL);
  xTaskCreate(blink_task, "blink", 256, NULL, 1, NULL);
  vTaskStartScheduler();
  for (;;);
}
