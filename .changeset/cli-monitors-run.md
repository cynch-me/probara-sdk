---
'@probara/cli': minor
---

`probara monitors run <slug> [options] -- <command...>` runs a cron job between an `in_progress` check-in and an `ok` or `error` one with its duration, and exits with the command's exit code. `--dsn` (`PROBARA_DSN`) names the project; `-e/--environment` (production unless given); `-s/--schedule` or `--interval`, with `--check-in-margin`, `--max-runtime`, `--timezone`, `--failure-issue-threshold` and `--recovery-threshold`, create or update the monitor.
