---
'@probara/core': patch
'@probara/cli': patch
---

`probara snap wait` says which scope the token lacks when Probara answers 403. An upload no longer keeps
every PNG in memory when it reads them from files, refuses a file that changed while it was sent, and
ignores a `concurrency` that would upload nothing.
