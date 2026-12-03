#define _DARWIN_C_SOURCE
#define _POSIX_C_SOURCE 200809L
#ifndef _QNX_SOURCE
#define _QNX_SOURCE
#endif
#include "robot.h"
#include <unistd.h>
#ifdef __QNXNTO__
#include <sys/neutrino.h>
#else
#include <sys/socket.h>
#endif

void robot_service(int fd) {
#ifdef __QNXNTO__
    /* A channel without UNBLOCK notification allows a timed-out client to return directly. */
    int channel = ChannelCreate(0);
    if (channel < 0 || write(fd, &channel, sizeof channel) != sizeof channel) _exit(1);
    close(fd);
#endif
    for (;;) {
        RobotRequest request;
#ifdef __QNXNTO__
        int sender = MsgReceive(channel, &request, sizeof request, NULL);
        if (sender < 0) _exit(1);
        if (sender == 0) continue;
#else
        if (recv(fd, &request, sizeof request, 0) != sizeof request) _exit(0);
#endif
        sleep_ms(request.delay_ms);
        RobotReply reply = {request.request_id, 100u - request.position};
#ifdef __QNXNTO__
        MsgReply(sender, 0, &reply, sizeof reply);
#else
        if (send(fd, &reply, sizeof reply, 0) != sizeof reply) _exit(0);
#endif
    }
}
