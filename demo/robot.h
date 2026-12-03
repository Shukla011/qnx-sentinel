#ifndef SENTINEL_ROBOT_H
#define SENTINEL_ROBOT_H
#include <stdint.h>
#include <sys/types.h>

typedef struct { uint32_t request_id, position, delay_ms; } RobotRequest;
typedef struct { uint32_t request_id, output; } RobotReply;
typedef struct { pid_t pid; int endpoint; } RobotService;

uint64_t monotonic_ns(void);
void sleep_ms(unsigned ms);
void robot_service(int fd);
int robot_start(RobotService *service, int listener, int control);
int robot_stop(RobotService *service);
const char *robot_request(const RobotService *service, const RobotRequest *request, unsigned deadline_ms);
#endif
