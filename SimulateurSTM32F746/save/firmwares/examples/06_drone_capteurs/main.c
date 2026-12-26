/* Exemple 6 : capteurs du TP « assistance à l'atterrissage d'un drone ».
   - VL53L5CX (pilote officiel ST ULD) sur I2C1 (D14/D15), matrice 4x4 à 60 Hz
   - LSM6DSO (accéléromètre + gyroscope) sur le même bus, adresse 0x6A
   Affiche sur le port série, une ligne par mesure, au format du traceur :
     h_c:<hauteur zones centrales en mm>  az:<accélération verticale en m/s²>
   La fusion (filtre complémentaire) est laissée aux étudiants. */
#include "board.h"
#include "vl53l5cx_api.h"

I2C_HandleTypeDef hi2c1;
static VL53L5CX_Configuration tof;
static VL53L5CX_ResultsData res;

static void I2C1_Init(void) {
  GPIO_InitTypeDef g = {0};
  __HAL_RCC_GPIOB_CLK_ENABLE();
  g.Pin = GPIO_PIN_8 | GPIO_PIN_9; g.Mode = GPIO_MODE_AF_OD; g.Pull = GPIO_PULLUP;
  g.Speed = GPIO_SPEED_FREQ_VERY_HIGH; g.Alternate = GPIO_AF4_I2C1;
  HAL_GPIO_Init(GPIOB, &g);
  __HAL_RCC_I2C1_CLK_ENABLE();
  hi2c1.Instance = I2C1;
  hi2c1.Init.Timing = 0x00A0A3F7;            /* ~400 kHz avec PCLK1 = 54 MHz */
  hi2c1.Init.AddressingMode = I2C_ADDRESSINGMODE_7BIT;
  hi2c1.Init.DualAddressMode = I2C_DUALADDRESS_DISABLE;
  hi2c1.Init.GeneralCallMode = I2C_GENERALCALL_DISABLE;
  hi2c1.Init.NoStretchMode = I2C_NOSTRETCH_DISABLE;
  if (HAL_I2C_Init(&hi2c1) != HAL_OK) Error_Handler();
}

#define IMU_ADDR (0x6A << 1)
static uint8_t imu_rd(uint8_t reg) { uint8_t v = 0; HAL_I2C_Mem_Read(&hi2c1, IMU_ADDR, reg, 1, &v, 1, 10); return v; }
static void imu_wr(uint8_t reg, uint8_t v) { HAL_I2C_Mem_Write(&hi2c1, IMU_ADDR, reg, 1, &v, 1, 10); }
static void imu_accel(float a[3]) {
  int16_t raw[3];
  HAL_I2C_Mem_Read(&hi2c1, IMU_ADDR, 0x28, 1, (uint8_t *)raw, 6, 10);   /* OUTX_L_A .. OUTZ_H_A */
  for (int i = 0; i < 3; i++) a[i] = raw[i] * 0.061e-3f * 9.80665f;    /* ±2 g : 0,061 mg/LSB */
}

int main(void) {
  Board_Init();
  I2C1_Init();
  printf("\r\n--- Capteurs du drone ---\r\n");

  uint8_t who = imu_rd(0x0F);
  printf("LSM6DSO WHO_AM_I = 0x%02X %s\r\n", who, who == 0x6C ? "(ok)" : "(absent ?)");
  imu_wr(0x12, 0x44);   /* CTRL3_C : BDU, auto-incrément */
  imu_wr(0x10, 0x50);   /* CTRL1_XL : 208 Hz, ±2 g */
  imu_wr(0x11, 0x50);   /* CTRL2_G : 208 Hz, 250 °/s */

  tof.platform.address = VL53L5CX_DEFAULT_I2C_ADDRESS;
  uint8_t alive = 0, st;
  st = vl53l5cx_is_alive(&tof, &alive);
  printf("VL53L5CX %s (st=%u)\r\n", alive ? "detecte" : "absent", st);
  if (!alive) Error_Handler();
  uint32_t t0 = HAL_GetTick();
  st = vl53l5cx_init(&tof);
  printf("vl53l5cx_init : %s (%lu ms), ULD %s\r\n", st ? "ERREUR" : "ok", HAL_GetTick() - t0, VL53L5CX_API_REVISION);
  st |= vl53l5cx_set_resolution(&tof, VL53L5CX_RESOLUTION_4X4);
  st |= vl53l5cx_set_ranging_frequency_hz(&tof, 60);
  uint8_t f = 0, r = 0;
  vl53l5cx_get_ranging_frequency_hz(&tof, &f);
  vl53l5cx_get_resolution(&tof, &r);
  printf("resolution %u zones, %u Hz\r\n", r, f);
  st |= vl53l5cx_start_ranging(&tof);
  printf("start_ranging : %s\r\n", st ? "ERREUR" : "ok");

  uint32_t n = 0;
  for (;;) {
    uint8_t ready = 0;
    vl53l5cx_check_data_ready(&tof, &ready);
    if (!ready) continue;
    vl53l5cx_get_ranging_data(&tof, &res);
    /* zones centrales de la matrice 4x4 : 5, 6, 9, 10 */
    static const uint8_t c[4] = {5, 6, 9, 10};
    float s = 0; int nv = 0;
    for (int i = 0; i < 4; i++) if (res.target_status[c[i]] == 5) { s += res.distance_mm[c[i]]; nv++; }
    float a[3]; imu_accel(a);
    if (nv) printf("h_c:%.1f az:%.3f\r\n", s / nv, a[2]);
    if (++n % 60 == 0) {
      printf("# matrice (mm) :");
      for (int i = 0; i < 16; i++) printf("%s%4d", i % 4 ? " " : " | ", res.distance_mm[i]);
      printf("\r\n");
      HAL_GPIO_TogglePin(LED1_PORT, LED1_PIN);
    }
  }
}
