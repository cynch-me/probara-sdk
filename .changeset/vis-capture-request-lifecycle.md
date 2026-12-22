---
'@probara/vis-capture': minor
---

`propagateHeader` can follow the requests it adds headers to: its `headers` callback also receives the request (its kind, method and URL), and `onEnd` is called once for each one with its status or its error, also when it is aborted, times out or fails. It never reads the response.
