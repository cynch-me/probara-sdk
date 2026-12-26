---
'@probara/core': minor
'@probara/cli': minor
---

A Snap build says which build it was compared with: `base` holds its ULID, number, commit and branch, in place of
`baseBuildUlid`. `probara snap download --diffs` names it, and `--json` writes it.
