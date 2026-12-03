QCC ?= qcc
QNX_VARIANT ?= gcc_ntox86_64
CFLAGS ?= -std=c11 -O2 -Wall -Wextra -Werror
sources = sentinel.c ../demo/controller.c ../demo/service.c
headers = ../demo/robot.h

.PHONY: qnx portable clean
qnx: build/sentinel-qnx
portable: build/sentinel-portable

build/sentinel-qnx: $(sources) $(headers)
	mkdir -p build
	$(QCC) -V$(QNX_VARIANT) $(CFLAGS) $(sources) -lsocket -o $@

build/sentinel-portable: $(sources) $(headers)
	mkdir -p build
	$(CC) $(CFLAGS) $(sources) -o $@

clean:
	rm -rf build
