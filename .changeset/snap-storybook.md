---
'@probara/storybook': minor
---

Visual tests of a Storybook without writing a test: a Vitest plugin for the Vitest addon of Storybook, and hooks
and a reporter for `@storybook/test-runner`. Each story is captured after its play function, once in each of its
`modes`, and sent to Probara Snap. The `probara` parameters of a story, a component or the preview say how. A story
that fails sends its page as the failure of its test. `@probara/storybook/portable` captures the stories a test composes itself.
