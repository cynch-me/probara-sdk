---
'@probara/cli': patch
---

A parent test of Go that failed by itself is a failure of its own although a subtest failed too, so the
quarantine of the subtest no longer hides it.
