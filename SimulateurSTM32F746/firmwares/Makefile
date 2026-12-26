# Firmwares d'exemple du simulateur STM32F746G-DISCO
TC   ?= $(abspath ../tools/xpack-arm-none-eabi-gcc-14.2.1-1.1/bin)/arm-none-eabi-
EXT  := $(abspath ../ext)
HAL  := $(EXT)/stm32f7xx_hal_driver
CPU  := -mcpu=cortex-m7 -mthumb -mfpu=fpv5-sp-d16 -mfloat-abi=hard
INC  := -Icommon -I$(HAL)/Inc -I$(EXT)/cmsis_device_f7/Include -I$(EXT)/cmsis_core/CMSIS/Core/Include
CFLAGS := $(CPU) -DSTM32F746xx -DUSE_HAL_DRIVER -O2 -g -ffunction-sections -fdata-sections -Wall $(INC)
LDFLAGS := $(CPU) -T common/STM32F746NGHx_FLASH.ld -Wl,--gc-sections -Wl,--no-warn-rwx-segments --specs=nano.specs -u _printf_float
HALSRC := $(addprefix $(HAL)/Src/stm32f7xx_hal, .c _cortex.c _rcc.c _rcc_ex.c _pwr.c _pwr_ex.c _gpio.c _uart.c _uart_ex.c _dma.c _flash.c _flash_ex.c _tim.c _tim_ex.c _adc.c _adc_ex.c _i2c.c _i2c_ex.c _ltdc.c _ltdc_ex.c _dma2d.c _sdram.c _rng.c _crc.c _crc_ex.c _iwdg.c _exti.c) $(HAL)/Src/stm32f7xx_ll_fmc.c
COMMON := common/startup_stm32f746xx.s common/system_stm32f7xx.c common/board.c

build/%.elf: examples/%/*.c $(COMMON)
	@mkdir -p build
	@echo "  CC $@"; $(TC)gcc $(CFLAGS) -Iexamples/$* $(EXTRA_$*) $(filter %.c %.s,$^) $(HALSRC) $(SRC_$*) $(LDFLAGS) -lm -o $@
	$(TC)size $@

BSPD := bsp/Drivers/BSP
BSPINC := -I$(BSPD)/STM32746G-Discovery -I$(BSPD)/Components/ft5336
EXTRA_04_lcd_tactile := $(BSPINC)
SRC_04_lcd_tactile := $(BSPD)/STM32746G-Discovery/stm32746g_discovery.c $(BSPD)/STM32746G-Discovery/stm32746g_discovery_lcd.c $(BSPD)/STM32746G-Discovery/stm32746g_discovery_sdram.c $(BSPD)/STM32746G-Discovery/stm32746g_discovery_ts.c $(BSPD)/Components/ft5336/ft5336.c

LVGL := $(EXT)/lvgl
RTOS := $(EXT)/FreeRTOS-Kernel
EXTRA_05_lvgl := -DBOARD_NO_SYSTICK_HANDLER $(BSPINC) -I$(LVGL) -I$(LVGL)/.. -I$(RTOS)/include -I$(RTOS)/portable/GCC/ARM_CM7/r0p1 -DLV_CONF_INCLUDE_SIMPLE -DLV_LVGL_H_INCLUDE_SIMPLE
SRC_05_lvgl := $(SRC_04_lcd_tactile) $(shell find $(LVGL)/src $(LVGL)/demos/widgets -name '*.c') $(addprefix $(RTOS)/, tasks.c queue.c list.c timers.c event_groups.c portable/MemMang/heap_4.c portable/GCC/ARM_CM7/r0p1/port.c)

ULD := $(EXT)/xcube/Drivers/BSP/Components/vl53l5cx/modules
EXTRA_06_drone_capteurs := -I$(ULD)
SRC_06_drone_capteurs := $(ULD)/vl53l5cx_api.c

# lwIP 2.2 dans ../ext/lwip (https://github.com/lwip-tcpip/lwip)
LWIP := $(EXT)/lwip
EXTRA_14_sockets_udp_tcp := -DHAL_ETH_MODULE_ENABLED -DBOARD_NO_SYSTICK_HANDLER -I$(LWIP)/src/include -I$(LWIP)/contrib/ports/freertos/include -I$(RTOS)/include -I$(RTOS)/portable/GCC/ARM_CM7/r0p1
SRC_14_sockets_udp_tcp := $(HAL)/Src/stm32f7xx_hal_eth.c $(wildcard $(LWIP)/src/core/*.c $(LWIP)/src/core/ipv4/*.c $(LWIP)/src/api/*.c) $(LWIP)/src/netif/ethernet.c $(LWIP)/contrib/ports/freertos/sys_arch.c $(addprefix $(RTOS)/, tasks.c queue.c list.c timers.c event_groups.c portable/MemMang/heap_4.c portable/GCC/ARM_CM7/r0p1/port.c)
