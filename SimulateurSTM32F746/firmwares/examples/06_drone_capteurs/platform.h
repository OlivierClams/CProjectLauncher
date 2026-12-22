/* Couche « plateforme » du pilote ST VL53L5CX ULD, pour la HAL STM32 (I2C1). */
#ifndef _PLATFORM_H_
#define _PLATFORM_H_
#include <stdint.h>
#include <string.h>
typedef struct { uint16_t address; } VL53L5CX_Platform;   /* adresse 8 bits (0x52) */
#define VL53L5CX_NB_TARGET_PER_ZONE (1U)
#define VL53L5CX_DISABLE_MOTION_INDICATOR
uint8_t VL53L5CX_RdByte(VL53L5CX_Platform *p, uint16_t reg, uint8_t *v);
uint8_t VL53L5CX_WrByte(VL53L5CX_Platform *p, uint16_t reg, uint8_t v);
uint8_t VL53L5CX_RdMulti(VL53L5CX_Platform *p, uint16_t reg, uint8_t *v, uint32_t n);
uint8_t VL53L5CX_WrMulti(VL53L5CX_Platform *p, uint16_t reg, uint8_t *v, uint32_t n);
void VL53L5CX_SwapBuffer(uint8_t *buf, uint16_t size);
uint8_t VL53L5CX_WaitMs(VL53L5CX_Platform *p, uint32_t ms);
#endif
