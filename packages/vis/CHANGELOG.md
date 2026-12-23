# @probara/vis

## 0.8.5

### Patch Changes

- Updated dependencies [[`bdb8d9e`](https://github.com/cynch-me/probara-sdk/commit/bdb8d9effac4752fe42339edbf14310457525f50), [`37d7964`](https://github.com/cynch-me/probara-sdk/commit/37d79647c337847157c1d42115234ad57450391e), [`8206487`](https://github.com/cynch-me/probara-sdk/commit/82064877c0dea63a9e2ee07bfbdc9a0d2abbc01f)]:
  - @probara/vis-capture@0.9.0

## 0.8.4

### Patch Changes

- Updated dependencies [[`ec7c286`](https://github.com/cynch-me/probara-sdk/commit/ec7c286f8a529314732c9300b96a1b313a710490)]:
  - @probara/vis-capture@0.8.0

## 0.8.3

### Patch Changes

- Updated dependencies [[`9b81373`](https://github.com/cynch-me/probara-sdk/commit/9b8137328262b8cfe1b4b691b9bf6222a4ac59f1)]:
  - @probara/vis-capture@0.7.0

## 0.8.2

### Patch Changes

- Updated dependencies [[`1d38120`](https://github.com/cynch-me/probara-sdk/commit/1d38120efb4f751999ea6d89778253ace002bf93)]:
  - @probara/vis-capture@0.6.1

## 0.8.1

### Patch Changes

- [#45](https://github.com/cynch-me/probara-sdk/pull/45) [`acc7102`](https://github.com/cynch-me/probara-sdk/commit/acc710214547017b51549095c760eaef92f990c3) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - Publishes `propagateHeader` in `@probara/vis-capture`. `@probara/browser` 0.3.0 imports it, but `@probara/vis-capture` was not released with the server error replay link, so `@probara/browser` and `@probara/angular` 0.3.0 failed to build against the published 0.5.0 (`No matching export in "@probara/vis-capture" for import "propagateHeader"`). `@probara/browser`, `@probara/angular` and `@probara/vis` are released on the new `@probara/vis-capture`, so an app with both Vis and error monitoring still loads one capture engine.
- Updated dependencies [[`acc7102`](https://github.com/cynch-me/probara-sdk/commit/acc710214547017b51549095c760eaef92f990c3)]:
  - @probara/vis-capture@0.6.0

## 0.8.0

### Minor Changes

- [#39](https://github.com/cynch-me/probara-sdk/pull/39) [`8d12fbf`](https://github.com/cynch-me/probara-sdk/commit/8d12fbfd80fa7877cb8146ddebbfa52bcef0c842) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - One capture for every Probara SDK on a page. `attachSharedCapture()` in `@probara/vis-capture`
  starts one set of console, network, WebSocket and user event interceptors and at most one DOM
  replay, registered under `Symbol.for('probara.capture')`, which `@probara/vis` and
  `@probara/browser` attach to, so a page running both records everything once. Reads are
  non-destructive (`snapshot()`), and every attached SDK's sanitizers, ignored URLs and blur apply.
  `startPageCaptures`, `applyAutoBlur`, `PRIVACY_SELECTORS` and `BLUR_META_NAME` move to
  `@probara/vis-capture` (`@probara/vis` still exports the last two), and the replay recorder gains
  `checkout()`, which starts a new segment from a full snapshot.

### Patch Changes

- [#39](https://github.com/cynch-me/probara-sdk/pull/39) [`2acc72a`](https://github.com/cynch-me/probara-sdk/commit/2acc72aa1d1cfe6e23b4bc474171b7c8772138e3) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - The shared capture keeps only what the attached SDKs need. An SDK that attaches with
  `retention: 'errors'` (as `@probara/browser` does) gets a one-minute window, small console,
  network and user event buffers (`ERROR_CAPTURE_LIMITS`) and no request or response bodies; as soon
  as an SDK that needs the full window attaches (Probara Vis), the capture grows to
  `SHARED_CAPTURE_LIMITS` with bodies, keeping what it held, and shrinks back once it leaves. The
  replay recorder gains `setLookback()`, recording sessions `setLimits()`, and the network capture a
  `captureBodies` option. In `@probara/vis`, recording from the start (and recording links) now
  record through the page's shared capture instead of patching the console and network a second time.
- Updated dependencies [[`740baeb`](https://github.com/cynch-me/probara-sdk/commit/740baeb7d1a466650ba4ad837048467cf6a3f791), [`2acc72a`](https://github.com/cynch-me/probara-sdk/commit/2acc72aa1d1cfe6e23b4bc474171b7c8772138e3), [`8d12fbf`](https://github.com/cynch-me/probara-sdk/commit/8d12fbfd80fa7877cb8146ddebbfa52bcef0c842)]:
  - @probara/vis-capture@0.5.0

## 0.7.0

### Minor Changes

- [#35](https://github.com/cynch-me/probara-sdk/pull/35) [`62c36c3`](https://github.com/cynch-me/probara-sdk/commit/62c36c39eb178e256670bd10feba9e966f3bbbcb) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - A replay keeps only the address of a linked stylesheet the Probara servers can download, instead of
  inlining its CSS into every full snapshot: about 40 ms of main-thread time and 1.3 MB less per
  snapshot for a typical Angular app. It still inlines them on a page the servers never reach
  (`localhost`, private hosts and addresses, other ports) and when a stylesheet is larger than the
  2 MiB they keep. `inlineStylesheets` overrides the choice, for example for stylesheets behind a
  sign-in.

- [#35](https://github.com/cynch-me/probara-sdk/pull/35) [`ed77755`](https://github.com/cynch-me/probara-sdk/commit/ed77755f5e91d8471d8586f58eed1193d0c09205) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - The instant replay no longer pauses on the burst of a navigation. A replay budget now pauses only
  once the page stayed busy for `busyWindows` windows in a row (`REPLAY_BUDGET`: three windows of
  2 s over 100 ms each), no longer compares against the longest full snapshot so far, and resumes at
  the end of the first window whose changes fit the budget again, with `pauseMs` as the longest
  wait. BREAKING: `ReplayBudget` requires `busyWindows`, and the `probara/replay-paused` payload
  carries `busyWindows` and `resumeWithinMs` (the longest wait) in place of `resumeInMs`.

### Patch Changes

- Updated dependencies [[`62c36c3`](https://github.com/cynch-me/probara-sdk/commit/62c36c39eb178e256670bd10feba9e966f3bbbcb), [`ed77755`](https://github.com/cynch-me/probara-sdk/commit/ed77755f5e91d8471d8586f58eed1193d0c09205)]:
  - @probara/vis-capture@0.4.0

## 0.6.0

### Minor Changes

- [#33](https://github.com/cynch-me/probara-sdk/pull/33) [`8e11ce4`](https://github.com/cynch-me/probara-sdk/commit/8e11ce485d78532abbf5404f87f876be39564211) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - A DOM replay on a busy page pauses instead of stopping for the rest of the session. `budget`
  (`REPLAY_BUDGET`, 100 ms of main-thread time on DOM changes in any 2 s, for the instant replay of
  `@probara/vis`) replaces `mutationLimit`: once the changes cost more than it and than a full
  snapshot, the replay marks a `probara/replay-paused` event, records nothing for 10 s, and resumes
  from a new full snapshot, waiting twice as long after each pause that follows, up to the checkout
  interval. `paused` and `health.pauses` tell it.
  `mutationLimit`, `REPLAY_MUTATION_LIMIT`, `REPLAY_STOPPED_TAG`, `ReplayStopReason` and
  `stopReason` are removed. An Angular table re-render that stopped the instant replay at once now
  records through.

- [#33](https://github.com/cynch-me/probara-sdk/pull/33) [`7b95bf2`](https://github.com/cynch-me/probara-sdk/commit/7b95bf2d4828bba777dd591b864e69a726732765) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - The DOM replay measures its own health: `health` reports why it stopped, its checkouts, the size
  held and recorded, its largest mutation batch and the main-thread time rrweb and the recorder spent,
  and `coverage` gives the span held without reading the events. `replayHealthEvent` turns the
  health into a `probara/replay-health` custom event, which `@probara/vis` adds at the end of every
  instant replay it sends. Held events are kept as JSON text.

- [#33](https://github.com/cynch-me/probara-sdk/pull/33) [`35f39d9`](https://github.com/cynch-me/probara-sdk/commit/35f39d933d76db26292fe7628ed093649a12327d) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - An instant replay keeps about the last five minutes of the page, the same window as its console,
  network and user events, and ends at the moment it was taken. Its length is the replay's own, from
  its first event, instead of starting at the oldest console or network entry, and every entry is
  timed from that first event, so the player shows each one where it happened; entries older than the
  replay are left out.

### Patch Changes

- [#33](https://github.com/cynch-me/probara-sdk/pull/33) [`e3a8073`](https://github.com/cynch-me/probara-sdk/commit/e3a807381a8d891b3847b1a9786b1a577ada54d1) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - A recording whose first video frame came late now plays with its duration known at once: the
  duration is written into the WebM header even when `MediaRecorder` split the header across
  chunks, as it does on a busy machine.
- Updated dependencies [[`8e11ce4`](https://github.com/cynch-me/probara-sdk/commit/8e11ce485d78532abbf5404f87f876be39564211), [`05a7b0c`](https://github.com/cynch-me/probara-sdk/commit/05a7b0cdaaef5d8345f5e3d086ecb1f154d09b72), [`7b95bf2`](https://github.com/cynch-me/probara-sdk/commit/7b95bf2d4828bba777dd591b864e69a726732765), [`668f113`](https://github.com/cynch-me/probara-sdk/commit/668f1138c0dfa70d5f2dbd82239d5090d0569396)]:
  - @probara/vis-capture@0.3.0

## 0.5.0

### Minor Changes

- [#29](https://github.com/cynch-me/probara-sdk/pull/29) [`1972701`](https://github.com/cynch-me/probara-sdk/commit/197270143e01e7768bcc965a9bbb9ca8c664b267) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - The reporter sends the instant replay without its panel: `reporter.sendInstantReplay({ description })`
  sends what happened up to the call in the background, with the description as its **What
  happened?**, and resolves how it ended (`sent` with the Vis's `visUlid` and `url`, `no-replay`,
  `busy`, `unavailable`, `failed` or `cancelled`); it never rejects. After a screen recording, it
  also sends what happened before that recording. The new `onReport` option is called for every report
  Probara receives, screen recordings sent from the panel included. The panel is unchanged.

## 0.4.1

### Patch Changes

- [#27](https://github.com/cynch-me/probara-sdk/pull/27) [`d434013`](https://github.com/cynch-me/probara-sdk/commit/d434013ee55b307a3ea3f2f2a09704f69a008d08) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - The instant replay keeps buffering when the review of **Send what just happened** is closed: the
  next time the panel opens, the review shows what happened up to then, with the current time, as
  the first one did. In 0.4.0 the panel's **Close** froze the instant replay and showed the same one
  again, however long the page was used meanwhile. What was typed in **What happened?** is no longer
  kept once the review is closed. `reporter.close()` in the review now does the same as **Close**.

## 0.4.0

### Minor Changes

- [#25](https://github.com/cynch-me/probara-sdk/pull/25) [`31017ef`](https://github.com/cynch-me/probara-sdk/commit/31017ef8d3303050ae1a04666d6db080ce0df18d) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - Redesign the Vis panel and launcher in the look of Probara's recording page: the Probara mark and
  link at the top, a Microphone switch, whether it is recording or paused with the time against the
  limit and a progress bar, an icon beside each message, and the confirmations in place of the
  review. The panel and the launcher follow the page's `color-scheme` (dark on a dark page); the
  launcher's default colours are now the panel's card colours; `--probara-vis-accent` and
  `--probara-vis-accent-contrast` still override them, and are set together (the text no longer
  defaults to white). The review of an instant replay no longer shows counts of console errors and
  failed requests, which still reach Probara, nor a hint under **What happened?**; its **Close**
  keeps the instant replay and what was typed for the next time the panel opens. The recording link's messages now carry a
  title and what to do next.

## 0.3.0

### Minor Changes

- [#23](https://github.com/cynch-me/probara-sdk/pull/23) [`f7c0004`](https://github.com/cynch-me/probara-sdk/commit/f7c00042ae7ccbd4d0177435f4cd74f2aac12439) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - In-app reporting: `createReporter` starts Probara Vis in your own app with a widget key, so your
  users report a bug from whatever page they are on. The panel offers **Send what just happened**,
  an instant replay of the last minutes (a rolling DOM replay with the console, network and user
  events of the last five minutes, buffered in memory and sent only when the user sends it), and
  **Record from the start**, the screen recording of recording links. Open it from your own button
  (`reporter.open()`) or an optional floating launcher coloured by `--probara-vis-accent` and
  `--probara-vis-accent-contrast`; the script tag reads `data-widget-key` and `data-launcher`. The
  replay recorder loads lazily, after the page is idle, and only for a widget that keeps an instant
  replay. Verified reporters: `signReporterToken` from `@probara/vis/reporter-token` signs the
  reporter's token on your backend (Web Crypto only), and the panel tells each refusal of the widget
  intake in English and Spanish. Recording links work as before.

  `@probara/vis-capture`: the session's buffer limits take a time window (`maxAgeMs`); the replay
  recorder takes a `mutationLimit` and says why it stopped (`stopReason`, `REPLAY_MUTATION_LIMIT`);
  `createBlurController({ render: false })` tracks what is blurred without changing how the page looks.

### Patch Changes

- Updated dependencies [[`f7c0004`](https://github.com/cynch-me/probara-sdk/commit/f7c00042ae7ccbd4d0177435f4cd74f2aac12439)]:
  - @probara/vis-capture@0.2.0

## 0.2.0

### Minor Changes

- [#21](https://github.com/cynch-me/probara-sdk/pull/21) [`03ff7e1`](https://github.com/cynch-me/probara-sdk/commit/03ff7e13035fa29aaf99523e0c7ba59bd4de6343) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - **Breaking:** the recorder now requires the `organizations` option (`data-organizations` on the
  script tag, separated by spaces or commas): the IDs of the Probara organizations the page serves,
  1 to 20, shown in Probara under Vis settings next to the recording domains. Without valid
  organizations, `startRecorder` and `startRecorderFromUrl` return `null` and log one console
  warning, and `startRecorderFromUrl` leaves the token in the address. Every intake request names
  them in the `probara-organizations` header, and the intake serves a link only for one of them, so
  another organization cannot record visitors through your page. Recording domains are declared in
  Probara with no DNS record, and the panel's refusal message names both causes: the page's domain
  must be a recording domain of the organization, and the page must name the organization.

## 0.1.0

### Minor Changes

- [#18](https://github.com/cynch-me/probara-sdk/pull/18) [`4e43265`](https://github.com/cynch-me/probara-sdk/commit/4e432652767a7ba58e8038288945919c43adfd3b) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - New package: the browser SDK of Probara Vis for a customer's own site. `startRecorderFromUrl()`
  opens an in-page recorder when a visitor arrives through a recording link
  (`?probara-recording=<token>`, taken out of the address bar at once): a "Ready to record?" card
  with Start recording and a microphone toggle; the visitor records the current tab with pause,
  resume, stop and discard, then watches the recording in the panel, which can be scrubbed at once,
  and chooses Send, Record again or Discard (both confirmed); a recording the panel cannot play
  offers Record again and Discard only. Only on Send are the video (uploaded in parts while it records), the
  console, network and user events and the environment finalized as a Vis under the link's title,
  never longer than the plan's limit. A recording about to outgrow the largest upload stops by
  itself, and the panel says which limit stopped it.
  Every intake request has a time limit; the finalize's grows with the size of the video. Every ending but a finished one aborts the submission. A
  browser that cannot record the screen gets a panel that says so, and nothing is sent. `metadata(provider)` registers custom metadata for the Vises
  captured on the page, read by the recorder and by the extension. Elements marked with
  `data-probara-blur`, the privacy markers of other session replay tools, `probara:blur` meta tags
  and the `blur` option are blurred while recording; the site's sanitizers pass to the capture
  engine. It ships as an ES module and as a script-tag build that sets the global `ProbaraVis`. It
  sends to `https://app.probara.net` unless `apiOrigin` names another API, which accepts pages on
  the organization's verified recording domains; a page on another domain is told so.

### Patch Changes

- [#18](https://github.com/cynch-me/probara-sdk/pull/18) [`cd981b6`](https://github.com/cynch-me/probara-sdk/commit/cd981b6ab9f3be7d38a7c4475a2a976f6f594490) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - Custom metadata keeps the server's depth limit too: `normalizeMetadata` refuses metadata nested
  more than `MAX_METADATA_DEPTH` (32) levels deep, the root object being level 1 and every object or
  array inside another adding one, as Probara counts it. The depth is checked with an explicit stack
  before anything serializes the value, so metadata nested thousands of levels deep is refused
  without overflowing the stack of the page. The walk follows what JSON sends, so a property JSON
  leaves out does not count and a top-level `__proto__` key, which Probara drops, is left out. The handshake answers `null` for such metadata, a reader
  ignores it, and a `metadata()` provider of `@probara/vis` that returns it is skipped.
- Updated dependencies [[`b2fc7ff`](https://github.com/cynch-me/probara-sdk/commit/b2fc7ff150dbe217043bee98363930b48c5225ff), [`04b4718`](https://github.com/cynch-me/probara-sdk/commit/04b4718c80e2d87ff7417148792e96ad0eb76e39), [`cd981b6`](https://github.com/cynch-me/probara-sdk/commit/cd981b6ab9f3be7d38a7c4475a2a976f6f594490)]:
  - @probara/vis-capture@0.1.0
