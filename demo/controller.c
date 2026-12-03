#define _DARWIN_C_SOURCE
#define _POSIX_C_SOURCE 200809L
#ifndef _QNX_SOURCE
#define _QNX_SOURCE
#endif
#include "robot.h"
#include <errno.h>
#include <poll.h>
#include <signal.h>
#include <time.h>
#include <unistd.h>
#include <sys/socket.h>
#include <sys/wait.h>
#ifdef __QNXNTO__
#include <sys/neutrino.h>
#endif

uint64_t monotonic_ns(void) {
    struct timespec now;
    clock_gettime(CLOCK_MONOTONIC, &now);
    return (uint64_t)now.tv_sec * 1000000000 + now.tv_nsec;
}

void sleep_ms(unsigned ms) {
    struct timespec remaining = {ms / 1000, (long)(ms % 1000) * 1000000};
    while (nanosleep(&remaining, &remaining) < 0 && errno == EINTR) {}
}

int robot_start(RobotService *service, int listener, int control) {
    int ends[2];
#ifdef __QNXNTO__
    if (pipe(ends) < 0) return -1;
#else
    if (socketpair(AF_UNIX, SOCK_DGRAM, 0, ends) < 0) return -1;
#endif
    pid_t child = fork();
    if (child == 0) {
        close(ends[0]);
        close(listener);
        close(control);
        robot_service(ends[1]);
        _exit(1);
    }
    close(ends[1]);
    if (child < 0) {
        close(ends[0]);
        return -1;
    }
    service->pid = child;
#ifdef __QNXNTO__
    int channel;
    struct pollfd ready = {ends[0], POLLIN, 0};
    int ok = poll(&ready, 1, 300) > 0 && read(ends[0], &channel, sizeof channel) == sizeof channel;
    close(ends[0]);
    service->endpoint = ok ? ConnectAttach(0, child, channel, _NTO_SIDE_CHANNEL, 0) : -1;
    if (service->endpoint < 0) {
        robot_stop(service);
        return -1;
    }
#else
    service->endpoint = ends[0];
#endif
    return 0;
}

int robot_stop(RobotService *service) {
    if (service->endpoint >= 0) {
#ifdef __QNXNTO__
        ConnectDetach(service->endpoint);
#else
        close(service->endpoint);
#endif
        service->endpoint = -1;
    }
    if (service->pid <= 0) return 0;
    if (kill(service->pid, SIGKILL) < 0 && errno != ESRCH) return -1;
    pid_t result;
    do { result = waitpid(service->pid, NULL, 0); } while (result < 0 && errno == EINTR);
    if (result < 0) return -1;
    service->pid = -1;
    return 0;
}

const char *robot_request(const RobotService *service, const RobotRequest *request, unsigned deadline_ms) {
    if (service->endpoint < 0) return "unavailable";
    RobotReply reply;
#ifdef __QNXNTO__
    uint64_t timeout = (uint64_t)deadline_ms * 1000000;
    if (TimerTimeout(CLOCK_MONOTONIC, _NTO_TIMEOUT_SEND | _NTO_TIMEOUT_REPLY,
                     NULL, &timeout, NULL) < 0) return "ipc_error";
    if (MsgSend(service->endpoint, request, sizeof *request, &reply, sizeof reply) < 0)
        return errno == ETIMEDOUT ? "timeout" : "ipc_error";
#else
    uint64_t end = monotonic_ns() + (uint64_t)deadline_ms * 1000000;
    if (send(service->endpoint, request, sizeof *request, MSG_DONTWAIT) != sizeof *request)
        return "ipc_error";
    for (;;) {
        uint64_t now = monotonic_ns();
        if (now >= end) return "timeout";
        int remaining = (int)((end - now + 999999) / 1000000);
        struct pollfd item = {service->endpoint, POLLIN, 0};
        int result = poll(&item, 1, remaining);
        if (result == 0) return "timeout";
        if (result < 0 && errno == EINTR) continue;
        if (result < 0 || recv(service->endpoint, &reply, sizeof reply, 0) != sizeof reply)
            return "ipc_error";
        if (reply.request_id == request->request_id) break;
    }
#endif
    return reply.request_id == request->request_id && reply.output == 100u - request->position
        ? "ok" : "ipc_error";
}
