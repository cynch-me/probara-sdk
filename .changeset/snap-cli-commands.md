---
'@probara/cli': minor
---

`probara snap upload` picks files with `--files` and `--ignore`, reads the data of a screenshot from the
`<file>.probara.json` next to it, and takes the mode, the subset, the reference and the base name of the build.
`--dry-run` lists what it would send, and `--ignore-upload-failures` keeps the job green when an upload fails.

New commands: `probara snap skip` passes the build of a commit without screenshots, and `probara snap download`
writes the screenshots of a build, or its diffs, to a folder. `probara snap finalize` takes `--skip-if-empty`, and
says how many screenshots the machines sent, ARIA snapshots included.
