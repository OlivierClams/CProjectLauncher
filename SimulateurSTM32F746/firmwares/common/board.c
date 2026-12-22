#include "board.h"
#include <errno.h>
#include <stdint.h>
#include <sys/stat.h>
UART_HandleTypeDef huart1;

void Error_Handler(void) { __disable_irq(); for (;;) {} }

void SystemClock_Config(void) {
  RCC_OscInitTypeDef osc = {0};
  RCC_ClkInitTypeDef clk = {0};
  __HAL_RCC_PWR_CLK_ENABLE();
  __HAL_PWR_VOLTAGESCALING_CONFIG(PWR_REGULATOR_VOLTAGE_SCALE1);
  osc.OscillatorType = RCC_OSCILLATORTYPE_HSE;
  osc.HSEState = RCC_HSE_ON;
  osc.PLL.PLLState = RCC_PLL_ON;
  osc.PLL.PLLSource = RCC_PLLSOURCE_HSE;
  osc.PLL.PLLM = 25; osc.PLL.PLLN = 432; osc.PLL.PLLP = RCC_PLLP_DIV2; osc.PLL.PLLQ = 9;
  if (HAL_RCC_OscConfig(&osc) != HAL_OK) Error_Handler();
  if (HAL_PWREx_EnableOverDrive() != HAL_OK) Error_Handler();
  clk.ClockType = RCC_CLOCKTYPE_HCLK | RCC_CLOCKTYPE_SYSCLK | RCC_CLOCKTYPE_PCLK1 | RCC_CLOCKTYPE_PCLK2;
  clk.SYSCLKSource = RCC_SYSCLKSOURCE_PLLCLK;
  clk.AHBCLKDivider = RCC_SYSCLK_DIV1;
  clk.APB1CLKDivider = RCC_HCLK_DIV4;
  clk.APB2CLKDivider = RCC_HCLK_DIV2;
  if (HAL_RCC_ClockConfig(&clk, FLASH_LATENCY_7) != HAL_OK) Error_Handler();
}

static void UART1_Init(void) {
  GPIO_InitTypeDef g = {0};
  __HAL_RCC_USART1_CLK_ENABLE();
  __HAL_RCC_GPIOA_CLK_ENABLE();
  __HAL_RCC_GPIOB_CLK_ENABLE();
  g.Pin = GPIO_PIN_9; g.Mode = GPIO_MODE_AF_PP; g.Pull = GPIO_NOPULL; g.Speed = GPIO_SPEED_FREQ_VERY_HIGH; g.Alternate = GPIO_AF7_USART1;
  HAL_GPIO_Init(GPIOA, &g);
  g.Pin = GPIO_PIN_7; HAL_GPIO_Init(GPIOB, &g);
  huart1.Instance = USART1;
  huart1.Init.BaudRate = 115200;
  huart1.Init.WordLength = UART_WORDLENGTH_8B;
  huart1.Init.StopBits = UART_STOPBITS_1;
  huart1.Init.Parity = UART_PARITY_NONE;
  huart1.Init.Mode = UART_MODE_TX_RX;
  huart1.Init.HwFlowCtl = UART_HWCONTROL_NONE;
  huart1.Init.OverSampling = UART_OVERSAMPLING_16;
  if (HAL_UART_Init(&huart1) != HAL_OK) Error_Handler();
}

void Board_Init(void) {
  SCB_EnableICache();
  SCB_EnableDCache();
  HAL_Init();
  SystemClock_Config();
  GPIO_InitTypeDef g = {0};
  __HAL_RCC_GPIOI_CLK_ENABLE();
  g.Pin = LED1_PIN; g.Mode = GPIO_MODE_OUTPUT_PP; g.Pull = GPIO_NOPULL; g.Speed = GPIO_SPEED_FREQ_LOW;
  HAL_GPIO_Init(LED1_PORT, &g);
  g.Pin = BTN_PIN; g.Mode = GPIO_MODE_INPUT; g.Pull = GPIO_NOPULL;
  HAL_GPIO_Init(BTN_PORT, &g);
  UART1_Init();
}

/* printf -> USART1 (ST-LINK VCP) */
int _write(int fd, char *p, int n) { (void)fd; HAL_UART_Transmit(&huart1, (uint8_t *)p, n, HAL_MAX_DELAY); return n; }
int _read(int fd, char *p, int n) { (void)fd; (void)n; if (HAL_UART_Receive(&huart1, (uint8_t *)p, 1, HAL_MAX_DELAY) == HAL_OK) return 1; return 0; }
extern char end;
static char *heap_end;
void *_sbrk(int incr) { extern char _estack; if (!heap_end) heap_end = &end; char *prev = heap_end; if ((uintptr_t)(heap_end + incr) > (uintptr_t)&_estack - 0x1000u) { errno = ENOMEM; return (void *)-1; } heap_end += incr; return prev; }
int _close(int f) { (void)f; return -1; }
int _fstat(int f, struct stat *st) { (void)f; st->st_mode = S_IFCHR; return 0; }
int _isatty(int f) { (void)f; return 1; }
int _lseek(int f, int p, int d) { (void)f; (void)p; (void)d; return 0; }
void _exit(int s) { (void)s; for (;;) {} }
int _kill(int p, int s) { (void)p; (void)s; return -1; }
int _getpid(void) { return 1; }

#ifndef BOARD_NO_SYSTICK_HANDLER   /* FreeRTOS fournit son propre SysTick_Handler */
void SysTick_Handler(void) { HAL_IncTick(); }
#endif
void HardFault_Handler(void) { for (;;) {} }
