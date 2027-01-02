# QWS Monitor for the Nintendo Switch.   make        -> qws-monitor.nro (needs devkitPro: switch-dev,
#                                                       switch-sdl2, switch-sdl2_ttf, switch-sdl2_image,
#                                                       switch-mbedtls, switch-jansson)
#                                        make pc     -> the same app for Linux, for tests
TITLE   := QWS Monitor
AUTHOR  := Qwen Workspace
VERSION := $(shell sed -n 's/^  "version": "\(.*\)",/\1/p' ../package.json)
ARCH := -march=armv8-a+crc+crypto -mtune=cortex-a57 -mtp=soft -fPIE
DKA  := $(DEVKITPRO)/devkitA64/bin/aarch64-none-elf-
LIBNX := $(DEVKITPRO)/libnx
PORT := $(DEVKITPRO)/portlibs/switch
TOOLS := $(DEVKITPRO)/tools/bin
WARN := -O2 -Wall -Wextra -Wno-format-truncation -DAPP_VERSION='"$(VERSION)"'

qws-monitor.nro: build/app.elf build/app.nacp icon.jpg
	$(TOOLS)/elf2nro build/app.elf $@ --icon=icon.jpg --nacp=build/app.nacp
build/app.elf: build/main.o
	$(DKA)g++ -specs=$(LIBNX)/switch.specs $(ARCH) -g $< -L$(PORT)/lib -L$(LIBNX)/lib \
	  $$(PKG_CONFIG_LIBDIR=$(PORT)/lib/pkgconfig pkg-config --static --libs SDL2_ttf SDL2_image sdl2 jansson) -lmbedcrypto -lnx -lm -o $@
build/main.o: source/main.c ../package.json
	mkdir -p build
	$(DKA)gcc $(ARCH) -g -ffunction-sections -D__SWITCH__ -D_GNU_SOURCE $(WARN) -I$(PORT)/include -I$(LIBNX)/include -c $< -o $@
build/app.nacp: ../package.json
	mkdir -p build
	$(TOOLS)/nacptool --create "$(TITLE)" "$(AUTHOR)" "$(VERSION)" $@
pc: build/qws-monitor
build/qws-monitor: source/main.c ../package.json
	mkdir -p build
	gcc -g -fsanitize=address,undefined $(WARN) source/main.c $$(pkg-config --cflags --libs sdl2 SDL2_ttf SDL2_image jansson) -lmbedcrypto -o $@
clean:
	rm -rf build qws-monitor.nro
.PHONY: pc clean
