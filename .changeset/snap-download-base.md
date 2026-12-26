---
'@probara/core': minor
'@probara/cli': minor
---

**Breaking:** a Snap build no longer has `baseBuildUlid`. It says which build it was compared with in `base`, which
holds its ULID, number, commit and branch: read `base?.ulid` in its place. `probara snap download --diffs` names it, and `--json` writes it.
