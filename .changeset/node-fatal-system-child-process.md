---
'@probara/node': minor
---

`onFatalError` replaces the exit after an uncaught exception or a strict unhandled rejection. Node system errors carry `contexts.node_system_error` (`code`, `errno`, `syscall`; paths only with `sendDefaultPii`), and child processes that fail leave a `child_process` breadcrumb.
