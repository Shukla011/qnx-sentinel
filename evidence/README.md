# Portable validation evidence

Ten paired trials ran on Darwin 25.6.0 arm64 with the C portable agent built from source revision `6e87744`. Raw reports are in [portable/](portable/). The revision is the local source commit recorded during measurement. These measurements describe the portable environment.

The presets use a 100 ms request period, a 50 ms deadline, a 320 ms programmed fault duration, a 500 ms recovery budget and seed 42. Fault transitions occur at request boundaries, so observed recovery includes time to the next request. Each pair used the same settings and a new service child.

| Scenario | Passing pairs | Baseline misses per run | Expected fault misses per run | Fault timeouts per run | Recovery range |
| --- | ---: | ---: | ---: | ---: | ---: |
| Service crash | 5 of 5 | 0 | 4 | 0 | 401.1–406.3 ms |
| Delayed reply | 5 of 5 | 0 | 4 | 4 | 400.8–401.7 ms |

The crash reports record the requests as unavailable during the fault. The delayed-reply reports record request timeouts. The automated tests also verify an intentionally failing 50 ms recovery budget and an inconclusive cancellation followed by a successful restart.
