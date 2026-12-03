# QNX Sentinel

**Break it before the real world does.**

QNX Sentinel makes the recovery behavior of a simulated robot controller reproducible. Run a baseline and a bounded service fault under the same scenario settings, compare their timing, and export the raw events and deterministic verdict as JSON.

## Run the portable demo

Requires Node.js 22.12+, a C11 compiler and Make on macOS or Linux.

```sh
npm ci
npm run build:portable
npm run build
npm start
```

Open `http://127.0.0.1:4173`. Choose **Service crash** or **Delayed reply**, then select **Run baseline + fault**. View the service transition, missed deadlines, first successful reply, and five-request recovery window. Select **Export evidence** to download both traces and their assertions. The agent session uses a random token and cleans up its own service at the end of each run or on control disconnect.

## Target QNX 8.0

The QNX target uses native message passing. `demo/service.c` creates a channel, receives a robot request and replies. `demo/controller.c` connects to the child’s channel and calls `TimerTimeout` immediately before `MsgSend`. `agent/sentinel.c` supervises the owned child, records guest monotonic timestamps and runs each scenario.

Build for an x86-64 QEMU guest with the licensed QNX SDP 8.0 on a supported x86-64 development host. The web console can run separately on macOS. See the [QNX setup and codelab](docs/qnx-codelab.md) for build, guest transfer and evidence collection.

**Verification status.** The portable runner uses POSIX datagram sockets to exercise the same scenario lifecycle, event schema and verdict logic. QNX source and build files are included. The native build and execution still require a licensed QNX 8.0 environment. Portable measurements characterize the host shown in the report. Timing thresholds are demo parameters.

## Reproduce evidence

```sh
npm test
npm run evidence -- 5
```

The second command runs both fault scenarios five times, with a fresh baseline per pair. Raw reports are written to `evidence/runs/`. See [Evidence](evidence/README.md) for archived portable results and interpretation.

| Assertion | Evidence used |
| --- | --- |
| Complete run | Contiguous sequence, request IDs, reported misses, and clean final event |
| Fault exercised | Expected misses during the marked fault window and a safe-state event |
| Bounded recovery | Time from fault start to the first on-time reply after the fault |
| Stable recovery | Five consecutive on-time requests after the recovery event |
| Regression-free | Zero deadline misses outside the observed fault window |

The timeline resets elapsed time for each run. Percentiles use nearest-rank over successful replies. The report counts timeouts, unavailable service, and other failed requests in the deadline-miss total. Missing telemetry, canceled runs, and incomplete cleanup are inconclusive. An agent session expects one bounded scenario and has no shell, PID, or external-target input.

## Repository

- `agent/` contains the C supervisor and build targets.
- `demo/` contains the simulated robot IPC service and controller.
- `host/` contains API, Socket.io telemetry, validation, metrics, and evidence collection.
- `web/` contains the React and Recharts dashboard.
- `scenarios/` contains versionable JSON presets.

MIT licensed. See [LICENSE](LICENSE).
