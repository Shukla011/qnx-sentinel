#define _DARWIN_C_SOURCE
#define _POSIX_C_SOURCE 200809L
#ifndef _QNX_SOURCE
#define _QNX_SOURCE
#endif
#include "../demo/robot.h"
#include <arpa/inet.h>
#include <errno.h>
#include <inttypes.h>
#include <poll.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/utsname.h>
#include <unistd.h>

#define NS_PER_MS UINT64_C(1000000)
#define POST_WINDOW 5
#ifdef __QNXNTO__
#define TARGET_MODE "qnx"
#else
#define TARGET_MODE "portable"
#endif

typedef struct {
    char run[37], fault[16];
    unsigned start, duration, period, deadline, budget, seed;
} Scenario;

typedef struct { int listener, fd; unsigned seq; Scenario scenario; } Session;
static volatile sig_atomic_t stopping;

static void stop_signal(int signal_number) {
    (void)signal_number;
    stopping = 1;
}

static int emit(Session *session, const char *type, const char *status, unsigned request, double latency) {
    char line[512];
    int length = snprintf(line, sizeof line,
        "{\"runId\":\"%s\",\"seq\":%u,\"guestMonoNs\":\"%" PRIu64
        "\",\"type\":\"%s\",\"requestId\":%u,\"latencyMs\":%.3f,\"status\":\"%s\"}\n",
        session->scenario.run, ++session->seq, monotonic_ns(), type, request, latency, status);
    int sent = 0;
    while (sent < length) {
        ssize_t n = send(session->fd, line + sent, (size_t)(length - sent), MSG_DONTWAIT);
        if (n <= 0) return -1;
        sent += (int)n;
    }
    return 0;
}

static int active(int fd, int wait_ms) {
    struct pollfd event = {fd, POLLIN, 0};
    return !stopping && poll(&event, 1, wait_ms) == 0;
}

static int read_command(int fd, char *line, size_t capacity) {
    uint64_t end = monotonic_ns() + 2000 * NS_PER_MS;
    for (size_t i = 0; i + 1 < capacity; i++) {
        uint64_t now = monotonic_ns();
        struct pollfd ready = {fd, POLLIN, 0};
        if (stopping || now >= end || poll(&ready, 1, (int)((end - now) / NS_PER_MS) + 1) <= 0 ||
            recv(fd, &line[i], 1, 0) != 1) return -1;
        if (line[i] == '\n') {
            line[i] = '\0';
            return 0;
        }
        if (line[i] < 32 || line[i] > 126) return -1;
    }
    return -1;
}

static int safe_token(const char *value) {
    return value && strlen(value) >= 16 && strlen(value) <= 64 &&
        strspn(value, "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-") == strlen(value);
}

static int parse(Scenario *scenario, const char *line, const char *token) {
    char provided[65], extra;
    if (sscanf(line, "START %64s %36s %15s %3u %3u %3u %3u %4u %6u %c",
               provided, scenario->run, scenario->fault, &scenario->start, &scenario->duration,
               &scenario->period, &scenario->deadline, &scenario->budget, &scenario->seed, &extra) != 9)
        return 0;
    return !strcmp(provided, token) && strlen(scenario->run) == 36 &&
        strspn(scenario->run, "0123456789abcdef-") == 36 &&
        (!strcmp(scenario->fault, "baseline") || !strcmp(scenario->fault, "crash") ||
         !strcmp(scenario->fault, "delay")) &&
        scenario->start >= 100 && scenario->start <= 900 &&
        scenario->duration >= 100 && scenario->duration <= 900 &&
        scenario->period >= 40 && scenario->period <= 250 &&
        scenario->deadline >= 5 && scenario->deadline < scenario->period &&
        scenario->budget >= 50 && scenario->budget <= 2000 && scenario->seed <= 999999;
}

static int step_fault(Session *session, RobotService *robot, int crash, int ending) {
    if (!ending) {
        if (emit(session, "fault_started", session->scenario.fault, 0, 0) < 0) return -1;
        if (!crash) return 0;
        if (robot_stop(robot) < 0) return -1;
        return emit(session, "service_exit", "owned_child_reaped", 0, 0);
    }
    if (emit(session, "fault_ended", session->scenario.fault, 0, 0) < 0) return -1;
    if (!crash) return 0;
    if (robot_start(robot, session->listener, session->fd) < 0) return -1;
    return emit(session, "service_ready", "reconnected", 0, 0);
}

static void run(Session *session) {
    const Scenario *scenario = &session->scenario;
    RobotService robot = {-1, -1};
    int fault = strcmp(scenario->fault, "baseline") != 0;
    int crash = !strcmp(scenario->fault, "crash");
    int started = 0, ended = 0, recovered = 0, safe_state = 0, complete = 0;
    const char *finish = "error";
    if (emit(session, "run_started", TARGET_MODE, 0, 0) < 0 ||
        robot_start(&robot, session->listener, session->fd) < 0 ||
        emit(session, "service_ready", "ok", 0, 0) < 0) goto cleanup;

    uint64_t origin = monotonic_ns();
    uint64_t next = origin;
    unsigned total_ms = scenario->start + scenario->duration + (POST_WINDOW + 3) * scenario->period;
    unsigned request = 0, fault_started_at = 0;
    for (; next < origin + total_ms * NS_PER_MS; next += scenario->period * NS_PER_MS) {
        uint64_t now = monotonic_ns();
        int wait = next > now ? (int)((next - now + NS_PER_MS - 1) / NS_PER_MS) : 0;
        if (!active(session->fd, wait)) goto cleanup;
        unsigned elapsed = (unsigned)((monotonic_ns() - origin) / NS_PER_MS);
        if (fault && !started && elapsed >= scenario->start) {
            started = 1;
            fault_started_at = elapsed;
            if (step_fault(session, &robot, crash, 0) < 0) goto cleanup;
        }
        if (started && !ended && elapsed >= fault_started_at + scenario->duration) {
            ended = 1;
            if (step_fault(session, &robot, crash, 1) < 0) goto cleanup;
        }
        request++;
        RobotRequest message = {request, (scenario->seed + request * 17) % 101, 1};
        if (!crash && started && !ended)
            message.delay_ms = scenario->deadline + 8 + (scenario->seed + request) % 9;
        uint64_t sent = monotonic_ns();
        const char *status = robot_request(&robot, &message, scenario->deadline);
        double latency = (monotonic_ns() - sent) / 1000000.0;
        int ok = !strcmp(status, "ok");
        if (emit(session, "request_completed", status, request, latency) < 0) goto cleanup;
        if (!ok || latency > scenario->deadline) {
            if (emit(session, "deadline_missed", status, request, latency) < 0) goto cleanup;
            if (!safe_state) {
                safe_state = 1;
                if (emit(session, "safe_state", "output_zero", request, 0) < 0) goto cleanup;
            }
        } else if (ended && !recovered) {
            recovered = 1;
            safe_state = 0;
            if (emit(session, "recovered", "ok", request, latency) < 0) goto cleanup;
        }
    }
    complete = 1;
cleanup:
    if (robot_stop(&robot) == 0 && complete) finish = "clean";
    emit(session, "run_finished", finish, 0, 0);
}

int main(int argc, char **argv) {
    if (argc == 2 && !strcmp(argv[1], "--version")) {
        struct utsname system;
        if (uname(&system) < 0) return 1;
        printf("%s %s %s\n", system.sysname, system.release, system.machine);
        return 0;
    }
    const char *token = getenv("SENTINEL_TOKEN");
    const char *port_text = getenv("SENTINEL_AGENT_PORT");
    unsigned port = 7612;
    char extra;
    if (!safe_token(token) || (port_text && (sscanf(port_text, "%u%c", &port, &extra) != 1 ||
                                             port < 1024 || port > 65535))) {
        fputs("Set SENTINEL_TOKEN (16–64 URL-safe characters) and an optional valid agent port.\n", stderr);
        return 2;
    }
    signal(SIGPIPE, SIG_IGN);
    struct sigaction action = {0};
    action.sa_handler = stop_signal;
    sigemptyset(&action.sa_mask);
    sigaction(SIGTERM, &action, NULL);
    sigaction(SIGINT, &action, NULL);
    int listener = socket(AF_INET, SOCK_STREAM, 0);
    if (listener < 0) { perror("socket"); return 1; }
    int reuse = 1;
    setsockopt(listener, SOL_SOCKET, SO_REUSEADDR, &reuse, sizeof reuse);
    struct sockaddr_in address = {0};
    address.sin_family = AF_INET;
    address.sin_port = htons((uint16_t)port);
    address.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    if (bind(listener, (struct sockaddr *)&address, sizeof address) < 0 || listen(listener, 4) < 0) {
        perror("listen");
        close(listener);
        return 1;
    }
    printf("Sentinel agent on 127.0.0.1:%u\n", port);
    fflush(stdout);
    while (!stopping) {
        struct pollfd ready = {listener, POLLIN, 0};
        if (poll(&ready, 1, 250) <= 0) continue;
        int client = accept(listener, NULL, NULL);
        if (client < 0) continue;
        Session session = {.listener = listener, .fd = client};
        char command[256];
        if (read_command(client, command, sizeof command) == 0 && parse(&session.scenario, command, token))
            run(&session);
        close(client);
    }
    close(listener);
    return 0;
}
