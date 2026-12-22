#ifndef BOARD_H
#define BOARD_H
#include "stm32f7xx_hal.h"
#include <stdio.h>
extern UART_HandleTypeDef huart1;
void SystemClock_Config(void);   /* 216 MHz depuis le quartz HSE 25 MHz */
void Board_Init(void);           /* HAL, horloge, cache, LED LD1, bouton bleu, USART1 (115200) */
void Error_Handler(void);
#define LED1_PORT GPIOI
#define LED1_PIN  GPIO_PIN_1
#define BTN_PORT  GPIOI
#define BTN_PIN   GPIO_PIN_11
#endif
