---
'@probara/node': minor
---

`Probara.cron.instrumentCron`, `instrumentNodeCron` and `instrumentNodeSchedule` send cron monitoring check-ins for each run of a `cron`, `node-cron` or `node-schedule` job, with the job's schedule converted to a five-field crontab and time zone as the monitor config.
