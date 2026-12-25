---
'@probara/core': minor
'@probara/cli': minor
'@probara/playwright-reporter': minor
'@probara/vitest-reporter': minor
'@probara/cypress-reporter': minor
---

A nonce that was set (`PROBARA_SNAP_NONCE`, `snapNonce`, `--nonce`) without a shard no longer completes
the Probara Snap build at the first job. The jobs join one build, which waits for `probara snap
finalize`: add that command after them, or remove the nonce from a run of a single job, which is a build
of its own.
