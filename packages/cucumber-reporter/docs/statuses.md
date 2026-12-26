# Statuses

The formatter sends every result as `passed`, `failed` or `skipped`. Any other status comes from
[status mapping](#status-mapping-and-filter) or from a tag of the scenario
([your organization's statuses](#your-organizations-statuses)).

## Step statuses

| Cucumber's status                            | Probara's status | Why                                                                       |
| -------------------------------------------- | ---------------- | ------------------------------------------------------------------------- |
| `passed`                                     | `passed`         | The step ran and passed.                                                  |
| `failed`                                     | `failed`         | The step ran and failed. Its message is the step's error.                 |
| `ambiguous`                                  | `failed`         | More than one definition matches the step. Its message says so.           |
| `skipped`, `pending`, `undefined`, `unknown` | `skipped`        | The step did not run: it is skipped, or has no definition, or is pending. |

Cucumber's report spells these in lowercase (its JSON report) or in uppercase (its Messages); the
formatter reads both.

## Scenario statuses

A scenario, or one row of an outline, is:

1. `failed` when any of its steps failed, or any of its `Before` or `After` hooks failed;
2. otherwise `skipped` when any of its steps did not run;
3. otherwise `passed`.

## Status mapping and filter

`statusMapping` sends a status as another, and `statusFilter` leaves results with those statuses out
of the report, after the mapping. For example, `PROBARA_STATUS_MAPPING=failed=blocked` and
`PROBARA_STATUS_FILTER=skipped` send every failed scenario as blocked and send no skipped one.

## Your organization's statuses

Besides `passed`, `failed`, `skipped`, `blocked` and `invalid`, an organization can have result
statuses of its own. Each has a slug (`known_issue`) and an outcome: a success, a failure or neither.
Use the slug wherever a status goes.

**With `statusMapping`**, for every scenario: `{ failed: 'known_issue' }`, or
`PROBARA_STATUS_MAPPING=failed=known_issue`. The status on the left can also be Cucumber's own, in any
case, which wins over the one it becomes. With `{ failed: 'blocked', undefined: 'not_written' }`, a result
Cucumber calls `undefined` is sent as `not_written`. These are the ones it has:

- `undefined`: a step has no definition.
- `pending`: a step returned `pending`.
- `ambiguous`: more than one definition matches a step.
- `unknown`: a step has no result.

**From a scenario**, for its own result, whatever Cucumber says: it wins over the mapping.
A `@probara_status:<slug>` tag sets it. A scenario takes the tag of its Feature, its Rule or its
Examples too, and the closest one wins:

```gherkin
@probara_status:known_issue
Scenario: Pay with an expired card
```

- The reporter asks Probara for the statuses once per report, and only to send one that is not built
  in. A slug the organization does not have is named in one warning, with the ones it has, and its
  results keep their original status.
- A hidden status is recorded, with a warning.
- When the statuses cannot be read (a pull request from a fork cannot read them), the results keep
  their original status, with one warning.
- What a status means is its outcome, never its name: a result sent as a success, or as neither, has
  no error in its notes. The exit code does not change, and a quarantined scenario is excused only when
  its failure is recorded as a failure.

## Durations

A step's duration is its own. A scenario's duration is the sum of its steps and hooks, in
milliseconds. The start of each attempt is sent as its `executedAt`.
