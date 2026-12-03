# Run a resilience regression on QNX 8.0

## Prepare the target

Use a supported x86-64 development host with a licensed QNX SDP 8.0 and an x86-64 QEMU guest. The [QNX installation guide](https://www.qnx.com/developers/docs/8.0/com.qnx.doc.qnxsdp.quickstart/topic/install_host.html) covers the SDK, and the [QNX Everywhere guide](https://qnx.com/developers/docs/qnxeverywhere/introduction.html) covers access to guest images. Enable SSH on the guest through a private connection. Run the test agent under a dedicated account with permission to create a channel and supervise its own child. QNX SDK and guest images are obtained separately under their respective licenses.

On the build host, source the SDK environment script, check the toolchain variant and build:

```sh
. /path/to/qnxsdp-env.sh
qcc -V
make -C agent qnx QNX_VARIANT=gcc_ntox86_64
scp agent/build/sentinel-qnx <guest-user>@<guest-address>:sentinel-qnx
```

If your guest SSH server requires legacy SCP, use `scp -O`. On the guest, confirm the OS and architecture and start the agent:

```sh
chmod +x ~/sentinel-qnx
uname -a
~/sentinel-qnx --version
export SENTINEL_TOKEN=<random-16-to-64-character-url-safe-secret>
~/sentinel-qnx
```

Use the same secret for the host process. Keep it out of reports and source control.

## Run the service crash test

On the dashboard host, keep the tunnel open in a separate terminal:

```sh
ssh -N -o ExitOnForwardFailure=yes -L 127.0.0.1:7612:127.0.0.1:7612 <guest-user>@<guest-address>
```

On the same host, build and launch the dashboard:

```sh
npm ci
npm run build
export SENTINEL_TARGET=qnx
export SENTINEL_TOKEN=<the-same-secret>
export SENTINEL_TARGET_INFO='QNX 8.0 x86_64 QEMU'
export SENTINEL_GUEST_CPUS=2
export SENTINEL_GUEST_MEMORY_MIB=2048
npm start
```

Replace the identity and resources with your observed configuration. Run **Service crash**. In the fault lane, verify `fault_started`, `service_exit`, deadline misses, `fault_ended`, `service_ready`, and `recovered`. The service exit happens only for the child created by the supervisor. The first in-budget response after restart maps to the recovery marker. Download the evidence JSON and check the five post-recovery replies.

## Verify the delayed-reply bound

Select **Delayed reply**. A correctly operating target should show `timeout` statuses during the fault, with a transition back to on-time replies. On QNX, `TimerTimeout(CLOCK_MONOTONIC, _NTO_TIMEOUT_SEND | _NTO_TIMEOUT_REPLY, ...)` bounds both waiting to send and waiting for the reply. The service uses `ChannelCreate(0)`, omitting the flag that would defer the unblock until a server response. See the [QNX TimerTimeout reference](https://qnx.com/developers/docs/8.0/com.qnx.doc.neutrino.lib_ref/topic/t/timertimeout.html).

With the dashboard stopped or idle, use `npm run evidence -- 5` with the same target configuration. Keep the source revision and guest configuration constant. Archive the raw logs, QNX release, CPU and RAM settings, toolchain variant and build revision. As a negative control, lower the recovery budget below the deliberate fault window and confirm a failing verdict.

Guest VM timing characterizes that guest configuration. Hardware timing claims require measurements on the intended hardware.
