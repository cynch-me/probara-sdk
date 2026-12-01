---
'@probara/vis-capture': patch
'@probara/browser': patch
'@probara/angular': patch
---

An Angular app on zone.js no longer freezes with the replay on. The replay recorder watched the page's DOM changes through zone.js's `MutationObserver`, so a replay started inside Angular's zone ran change detection after every DOM change, and a template that touches the DOM while it is checked never let the page rest. The recorder now uses the browser's own `MutationObserver`, as rrweb does, and `provideProbara` starts `@probara/browser` outside Angular's zone, so its listeners, timers and replay never run change detection. The replay link also no longer makes Chrome log `Refused to get unsafe header "probara-replay-event"` for each XHR to a cross-origin target whose response does not expose that header: it reads only the headers the response exposes.
