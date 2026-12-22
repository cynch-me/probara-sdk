# DOM replay

The replay lives in its own entry, so a page that records no replay never loads
the recorder of [rrweb](https://github.com/rrweb-io/rrweb) (`@rrweb/record`, MIT) it is built on:

```ts
import { createReplayRecorder } from '@probara/vis-capture/replay';
```

```html
<!-- Sets the global ProbaraVisCaptureReplay; the rrweb recorder is bundled in. -->
<script src="https://cdn.jsdelivr.net/npm/@probara/vis-capture/dist/vis-capture-replay.iife.js"></script>
```

## Record

```ts
const replay = createReplayRecorder({ mode: 'rolling', blur });
replay.start();
// ... later, when the user reports the bug:
const events = replay.events(); // rrweb events, oldest first
replay.stop();
```

| Option              | Default      | Meaning                                                                                  |
| ------------------- | ------------ | ---------------------------------------------------------------------------------------- |
| `mode`              | required     | `rolling`: an instant replay of the last minutes; `full`: everything from `start()`      |
| `checkoutMs`        | `120000`     | Rolling mode only: the length of a segment (`REPLAY_CHECKOUT_MS`).                       |
| `lookbackMs`        | `checkoutMs` | Rolling mode only: how far back the replay reaches at least, within `maxSize`.           |
| `maxSize`           | 16 MiB       | Rolling mode only: the most the replay holds, in characters of JSON (`REPLAY_MAX_SIZE`). |
| `blur`              | none         | A blur controller ([recording.md](recording.md)): what it blurs is blocked.              |
| `budget`            | none         | Pauses while the page stays busy for the replay ([below](#pause-on-a-busy-page)).        |
| `inlineStylesheets` | by page      | Records linked stylesheets, or only their addresses ([below](#linked-stylesheets)).      |

In `rolling` mode a new segment starts with a full snapshot every `checkoutMs`, and the replay
keeps the newest segments that reach back `lookbackMs`: `events()` always starts with a full
snapshot and covers from `lookbackMs` to `lookbackMs` plus one segment, so two to four minutes by
default. A busy page can fill `maxSize` sooner: the oldest segments are then dropped, and a segment
that holds more than half of `maxSize`, more changes than snapshot, starts a new one early, so the
replay holds between half of `maxSize` and all of it. `events()` stays readable after `stop()`;
`start()` again begins a new recording with an empty buffer.

To upload a replay piece by piece, read only what is new: every event recorded gets the next
`sequence` number, and `eventsSince(sequence)` returns the events held after it (parsing only
those), the `sequence` to read from next, and `gap` when some of them were dropped (by `maxSize`
or a change of what is blurred), in which case what it returns starts with a full snapshot.
`checkout()` takes a full snapshot now, so a reader that lost a piece can start over from it.

```ts
let read = replay.eventsSince(0);
// ... upload read.events, then later:
read = replay.eventsSince(read.sequence);
```

To store the events, write them as NDJSON and gzip them, as the diagnostics are.

## Linked stylesheets

Inlining a page's linked stylesheets into each full snapshot costs rrweb about 40 ms of main-thread
time and as many bytes as the CSS, per snapshot: 1.3 MB for a typical Angular app. The Probara
servers download the stylesheets, fonts and images a replay references once it arrives, so a replay
keeps only the address of a linked stylesheet when they can download it.

With `inlineStylesheets` unset, the replay decides at `start()` and at each resume: it inlines the
linked stylesheets, as rrweb does by default, when the page or one of its stylesheets is on an
address the servers never download (`localhost`, a host without a dot, `.local`, `.internal`,
`.home.arpa`, `.lan`, a private IP address, a port other than 80 or 443, credentials in the URL, a
`blob:` or `data:` URL, or Probara's own hosts), or when a stylesheet is larger than the 2 MiB they
keep (its size from Resource Timing); otherwise it keeps the addresses. A stylesheet behind a
sign-in, or one deleted before the servers download it, then shows the replay without its styles;
a recorder created with `inlineStylesheets: true` inlines them on every page. `<style>` elements and rules added through the CSSOM
are always recorded.

## Pause on a busy page

A replay that runs all the time can pause on a page that keeps it busy, instead of stopping. A
pause only pays while the page stays busy: resuming costs a full snapshot, about 190 ms for a
35,000-node table, and the burst of a navigation is over before a pause would save anything.

With `budget`, `{ windowMs, mainThreadMs, busyWindows, pauseMs }`, the replay counts its
main-thread time on DOM changes (rrweb's work on each mutation batch and its own serialization, as
in [health](#health)) in consecutive windows of `windowMs`, full snapshots left out. Once it spent
more than `mainThreadMs` in each of `busyWindows` windows in a row, it pauses: `paused` turns
`true` (`active` stays `true`), the events go on with a custom event,
`{ tag: 'probara/replay-paused', payload: { reason: 'busy', windowMs, busyWindows, mainThreadMs, resumeWithinMs } }`
(`REPLAY_PAUSED_TAG`, `ReplayPause`), and nothing is recorded until the replay resumes from a new
full snapshot.

While paused, the replay still weighs the page's changes by the nodes they add or remove, which
costs it next to nothing, and prices them at what it spent per node while busy. It resumes at the
end of the first window whose changes fit `mainThreadMs`, or `resumeWithinMs` after the pause at
the latest: `pauseMs` for the first pause, twice as long for each pause that follows, up to
`checkoutMs`; a whole `checkoutMs` recorded without a pause starts over from `pauseMs`. So a page
that is always busy costs at most one full snapshot per checkout interval, and the replay never
turns off. A player shows the page as it was when the replay paused until the full snapshot it
resumes from.

`REPLAY_BUDGET` (three windows of 2 s in a row over 100 ms each, then a pause of 10 s at most) is
the budget `@probara/vis` uses for its instant replay. Opening a 200-row Angular order list cost
rrweb 87 ms once, and opening a 35,000-node asset list a few seconds later never pauses it; a page
re-rendering a 6,000-cell table every 400 ms costs it about 60 ms each time, and pauses it in its
third window, about 4.5 s in.

```ts
const replay = createReplayRecorder({ mode: 'rolling', blur, budget: REPLAY_BUDGET });
```

## Health

A replay measures itself from `start()`. `health` is a copy of what it measured, and `coverage`
gives the timestamps of the first and the last event held without reading the events (`null`
before the first full snapshot):

| Field               | Meaning                                                                                   |
| ------------------- | ----------------------------------------------------------------------------------------- |
| `pauses`            | How many times it paused on a busy page                                                   |
| `checkouts`         | Full snapshots taken, the first one included                                              |
| `size`              | The size of the events held                                                               |
| `recordedSize`      | The size of every event recorded, the dropped ones included                               |
| `largestBatch`      | The largest DOM mutation batch: `records`, `size` and `ms`, rrweb's time on it, or `null` |
| `longestSnapshotMs` | The longest full snapshot                                                                 |
| `mainThreadMs`      | rrweb's time on every mutation batch and full snapshot, plus the recorder's own           |

Sizes are lengths of the events' JSON text, in characters (bytes for ASCII). Times are
main-thread milliseconds. `replayHealthEvent(health, timestamp)` turns it into a custom event,
`{ tag: 'probara/replay-health', payload: health }` (`REPLAY_HEALTH_TAG`); `@probara/vis` ends
every instant replay it sends with one, stamped at the moment the replay was taken, so the console
and network entries logged after the last change still fall inside what plays.

```ts
const events = [
  ...replay.events(),
  replayHealthEvent(replay.health, replay.coverage?.to ?? Date.now()),
];
```

## What is never recorded

- every input value is masked (`*`), including what is typed after the start;
- the text of editable elements (`contenteditable`) and of everything inside them is masked
  (`*`), from the first snapshot on and including what is typed into them later;
- password fields are blocked whole: neither their value nor its length is recorded;
- elements blurred with the blur controller are blocked: the replay shows an empty box of their
  size. rrweb reads what to block when it starts, so when the blur changes during a recording the
  recorder starts over from a new full snapshot that blocks it; what the earlier events already
  held before the element was blurred stays in them;
- HTML comments, such as the anchors frameworks leave around templates: a node inserted next to
  one still replays in its place.

## Hide more of a replay

`createReplayPrivacy(options, nodes)` hides what a reader of the shared capture may not send, without
changing what the others read. `nodes` is what `watchReplay` hands over
([the shared capture](../README.md#the-shared-capture)).

- `event(event)` returns the event with its texts, inputs and media masked or blocked, or `null` when
  it must be left out;
- `describe(node)` describes an element with its text masked as in the replay, for a click on it;
- `hides(element)` tells whether an element is blocked, or inside one that is.

`maskAllText`, `maskAllInputs` and `blockAllMedia` are required. `mask`, `unmask`, `block`, `unblock`
and `ignore` are CSS selectors, `maskAttributes` names the attributes masked, and `maskFn` masks a
text its own way.
