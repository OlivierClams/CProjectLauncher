#include "platform.h"
#include "stm32f7xx_hal.h"
extern I2C_HandleTypeDef hi2c1;
uint8_t VL53L5CX_RdByte(VL53L5CX_Platform *p, uint16_t reg, uint8_t *v) {
  return HAL_I2C_Mem_Read(&hi2c1, p->address, reg, I2C_MEMADD_SIZE_16BIT, v, 1, 100) != HAL_OK;
}
uint8_t VL53L5CX_WrByte(VL53L5CX_Platform *p, uint16_t reg, uint8_t v) {
  return HAL_I2C_Mem_Write(&hi2c1, p->address, reg, I2C_MEMADD_SIZE_16BIT, &v, 1, 100) != HAL_OK;
}
uint8_t VL53L5CX_RdMulti(VL53L5CX_Platform *p, uint16_t reg, uint8_t *v, uint32_t n) {
  return HAL_I2C_Mem_Read(&hi2c1, p->address, reg, I2C_MEMADD_SIZE_16BIT, v, n, 1000) != HAL_OK;
}
uint8_t VL53L5CX_WrMulti(VL53L5CX_Platform *p, uint16_t reg, uint8_t *v, uint32_t n) {
  return HAL_I2C_Mem_Write(&hi2c1, p->address, reg, I2C_MEMADD_SIZE_16BIT, v, n, 1000) != HAL_OK;
}
void VL53L5CX_SwapBuffer(uint8_t *buf, uint16_t size) {
  for (uint32_t i = 0; i < size; i += 4) {
    uint32_t t = (buf[i] << 24) | (buf[i + 1] << 16) | (buf[i + 2] << 8) | buf[i + 3];
    memcpy(&buf[i], &t, 4);
  }
}
uint8_t VL53L5CX_WaitMs(VL53L5CX_Platform *p, uint32_t ms) { (void)p; HAL_Delay(ms); return 0; }
