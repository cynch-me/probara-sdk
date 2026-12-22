---
'@probara/browser': patch
'@probara/angular': patch
---

An app built with webpack 5.114 in production mode sends its errors again: webpack's own minifier dropped a function of the SDK, which then reported every error as an internal one of its own.
