---
'@probara/cypress-reporter': minor
---

`cy.probaraSnap` captures the element of the command it is chained to, so `cy.get('button').click().probaraSnap()`
now takes the button: start from `cy` to capture the page. Masks are `#FF00FF` instead of black (`maskColor`), a
page taller than the browser window is captured whole, and `onBeforeScreenshot` and `onAfterScreenshot` are
called. `snapScreenshots` (`PROBARA_SNAP_SCREENSHOTS`) sends the screenshots of `cy.screenshot` too.
