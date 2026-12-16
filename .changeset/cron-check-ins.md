---
'@probara/node': minor
'@probara/browser': minor
---

Cron monitoring: `captureCheckIn(checkIn, monitorConfig?)` sends a check-in (`in_progress`, `ok` or `error`) and returns its `check_in_id`, and `withMonitor(slug, callback, monitorConfig?)` wraps a sync or async job between an `in_progress` check-in and an `ok` or `error` one with its duration. `monitorConfig` creates or updates the monitor (crontab or interval schedule, check-in margin, max runtime, time zone, failure and recovery thresholds). Check-ins honor the `monitor` rate-limit category.
