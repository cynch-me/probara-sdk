---
'@probara/browser': minor
'@probara/angular': minor
'@probara/node': minor
---

Continuous profiling: `nodeProfilingIntegration` in `@probara/node` samples the CPU of the process with the profiler built into Node, without a native addon, and `browserProfilingIntegration` in `@probara/browser` and `@probara/angular` samples the page in Chromium. `profileSessionSampleRate` sets the share of sessions profiled, and `profileLifecycle` whether they record while a trace is open or between `startProfiler()` and `stopProfiler()` of `profiler` (Node) or `uiProfiler` (browser). Spans and errors link to the profile they happened in. An app that does not import the browser integration does not carry its code.
