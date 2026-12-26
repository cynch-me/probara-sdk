---
'@probara/core': minor
'@probara/cli': minor
---

`probara snap finalize` without a build name finalizes every build of the CI run, and logs each one. Before, it only
finalized the one named `default`. A build it cannot finalize makes it exit 1, after the others are done, and so does a
list of the builds it cannot read.
