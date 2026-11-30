---
'@probara/cli': minor
---

`probara releases gate <version>` checks a release against the gate of its project: it prints each criterion (crash-free users and sessions, new issues, unresolved high-priority issues, the pass rate of the linked test runs) with its status and reason, and exits 0 when the release passes, 1 when a criterion fails and 2 when Probara refuses the evaluation or cannot be reached. `-e, --environment` and `--period` narrow the crash-free rates it evaluates; with `--json` and retries on 408, 429 and 5xx.
